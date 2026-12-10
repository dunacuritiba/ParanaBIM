using System.IO.Compression;
using System.Net;
using System.Net.Http.Json;
using BimViewer.Web.Models;
using BimViewer.Web.Services;
using Microsoft.AspNetCore.Mvc.Testing;

namespace BimViewer.Tests;

public class ChunkedUploadTests : IClassFixture<WebApplicationFactory<Program>>
{
    private readonly WebApplicationFactory<Program> _factory;

    public ChunkedUploadTests(WebApplicationFactory<Program> factory)
    {
        _factory = factory;
    }

    [Fact]
    public async Task ChunkedGzipIfcUpload_SlicesAndDecompressesIntoValidModel()
    {
        using var client = _factory.CreateClient();
        var generator = new SampleBimGenerator();
        var rawIfc = generator.GenerateIfcSampleBytes();

        // Simulate CompressionStream('gzip') from browser on .ifc STEP text
        byte[] gzipBytes;
        await using (var ms = new MemoryStream())
        {
            await using (var gz = new GZipStream(ms, CompressionLevel.Optimal, leaveOpen: true))
            {
                await gz.WriteAsync(rawIfc);
            }
            gzipBytes = ms.ToArray();
        }
        Assert.True(gzipBytes.Length < rawIfc.Length);

        // Slice into 3 small parts to exercise multi-chunk parallel upload
        var chunkSize = Math.Max(1, (gzipBytes.Length + 2) / 3);
        var chunks = Enumerable.Range(0, 3)
            .Select(i => gzipBytes.Skip(i * chunkSize).Take(chunkSize).ToArray())
            .Where(arr => arr.Length > 0)
            .ToList();

        var initRes = await client.PostAsJsonAsync("/api/uploads/init", new InitChunkedUploadRequest(
            FileName: "chunk_test.ifc",
            TotalChunks: chunks.Count,
            TotalBytes: gzipBytes.Length,
            CompressedCodec: "gzip"));
        initRes.EnsureSuccessStatusCode();
        var init = await initRes.Content.ReadFromJsonAsync<InitChunkedUploadResponse>();
        Assert.NotNull(init);

        string? createdModelId = null;
        try
        {
            // Upload chunks concurrently (in reverse order to prove index determinism)
            await Task.WhenAll(Enumerable.Range(0, chunks.Count).Reverse().Select(async idx =>
            {
                using var content = new ByteArrayContent(chunks[idx]);
                var putRes = await client.PutAsync($"/api/uploads/{init!.UploadId}/chunks/{idx}", content);
                putRes.EnsureSuccessStatusCode();
                var ack = await putRes.Content.ReadFromJsonAsync<ChunkUploadAck>();
                Assert.NotNull(ack);
                Assert.Equal(idx, ack!.ChunkIndex);
                Assert.Equal(chunks[idx].Length, ack.ReceivedBytes);
            }));

            var completeRes = await client.PostAsync($"/api/uploads/{init!.UploadId}/complete", null);
            completeRes.EnsureSuccessStatusCode();
            var summary = await completeRes.Content.ReadFromJsonAsync<BimModelSummary>();
            Assert.NotNull(summary);
            createdModelId = summary!.Id;

            Assert.Equal("IFC", summary.Format);
            Assert.True(summary.ElementsWithGeometry > 10);
            Assert.True(summary.TriangleCount > 100);

            var sceneRes = await client.GetAsync($"/api/models/{createdModelId}/scene");
            sceneRes.EnsureSuccessStatusCode();
            var bufRes = await client.GetAsync($"/api/models/{createdModelId}/buffers.bin");
            bufRes.EnsureSuccessStatusCode();
        }
        finally
        {
            if (createdModelId is not null)
            {
                await client.DeleteAsync($"/api/models/{createdModelId}");
            }
            else
            {
                await client.DeleteAsync($"/api/uploads/{init!.UploadId}");
            }
        }
    }

    [Fact]
    public async Task ChunkedRawNwcUpload_AndMissingChunkValidation()
    {
        using var client = _factory.CreateClient();
        var generator = new SampleBimGenerator();
        var rawNwc = generator.GenerateNwcSampleBytes();

        // Missing chunk should fail cleanly with 400 BadRequest
        var initMissing = await (await client.PostAsJsonAsync("/api/uploads/init", new InitChunkedUploadRequest(
            FileName: "incomplete.nwc",
            TotalChunks: 2,
            TotalBytes: rawNwc.Length,
            CompressedCodec: null))).Content.ReadFromJsonAsync<InitChunkedUploadResponse>();

        using (var firstPart = new ByteArrayContent(rawNwc.Take(1024).ToArray()))
        {
            (await client.PutAsync($"/api/uploads/{initMissing!.UploadId}/chunks/0", firstPart)).EnsureSuccessStatusCode();
        }
        var badComplete = await client.PostAsync($"/api/uploads/{initMissing.UploadId}/complete", null);
        Assert.Equal(HttpStatusCode.BadRequest, badComplete.StatusCode);
        await client.DeleteAsync($"/api/uploads/{initMissing.UploadId}");

        // Valid 2-chunk raw NWC upload
        var half = rawNwc.Length / 2;
        byte[][] parts = [rawNwc.Take(half).ToArray(), rawNwc.Skip(half).ToArray()];
        var initOk = await (await client.PostAsJsonAsync("/api/uploads/init", new InitChunkedUploadRequest(
            FileName: "galpao_chunks.nwc",
            TotalChunks: parts.Length,
            TotalBytes: rawNwc.Length,
            CompressedCodec: null))).Content.ReadFromJsonAsync<InitChunkedUploadResponse>();

        string? modelId = null;
        try
        {
            for (var i = 0; i < parts.Length; i++)
            {
                using var partContent = new ByteArrayContent(parts[i]);
                var putRes = await client.PutAsync($"/api/uploads/{initOk!.UploadId}/chunks/{i}", partContent);
                putRes.EnsureSuccessStatusCode();
            }

            var completeOk = await client.PostAsync($"/api/uploads/{initOk!.UploadId}/complete", null);
            completeOk.EnsureSuccessStatusCode();
            var summary = await completeOk.Content.ReadFromJsonAsync<BimModelSummary>();
            Assert.NotNull(summary);
            modelId = summary!.Id;
            Assert.Equal("NWC", summary.Format);
            Assert.True(summary.ElementsWithGeometry > 0);
        }
        finally
        {
            if (modelId is not null)
                await client.DeleteAsync($"/api/models/{modelId}");
            else
                await client.DeleteAsync($"/api/uploads/{initOk!.UploadId}");
        }
    }
}
