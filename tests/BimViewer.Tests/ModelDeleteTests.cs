using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using BimViewer.Web.Models;
using BimViewer.Web.Services;
using Microsoft.AspNetCore.Mvc.Testing;

namespace BimViewer.Tests;

public class ModelDeleteTests : IClassFixture<WebApplicationFactory<Program>>
{
    private readonly WebApplicationFactory<Program> _factory;

    public ModelDeleteTests(WebApplicationFactory<Program> factory)
    {
        _factory = factory;
    }

    [Fact]
    public async Task Endpoints_SupportSingleAndBatchDeleteOfUploadedModels()
    {
        using var client = _factory.CreateClient();
        var generator = new SampleBimGenerator();

        var id1 = await UploadModelAsync(client, generator.GenerateIfcSampleBytes(), "modelo_a.ifc");
        var id2 = await UploadModelAsync(client, generator.GenerateNwcSampleBytes(), "modelo_b.nwc");
        var id3 = await UploadModelAsync(client, generator.GenerateIfcSampleBytes(), "modelo_c.ifc");

        try
        {
            var singleDel = await client.DeleteAsync($"/api/models/{id1}");
            Assert.Equal(HttpStatusCode.NoContent, singleDel.StatusCode);
            Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/models/{id1}/scene")).StatusCode);

            var batchRes = await client.PostAsJsonAsync("/api/models/delete-batch", new DeleteModelsRequest([id2, id3]));
            batchRes.EnsureSuccessStatusCode();
            var delPayload = await batchRes.Content.ReadFromJsonAsync<DeleteModelsResponse>();
            Assert.NotNull(delPayload);
            Assert.Equal(2, delPayload!.DeletedIds.Count);

            Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/models/{id2}/scene")).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/models/{id3}/scene")).StatusCode);
        }
        finally
        {
            await client.PostAsJsonAsync("/api/models/delete-batch", new DeleteModelsRequest([id1, id2, id3]));
        }
    }

    private static async Task<string> UploadModelAsync(HttpClient client, byte[] bytes, string fileName)
    {
        using var form = new MultipartFormDataContent();
        using var content = new ByteArrayContent(bytes);
        content.Headers.ContentType = MediaTypeHeaderValue.Parse("application/octet-stream");
        form.Add(content, "file", fileName);
        var res = await client.PostAsync("/api/models/upload", form);
        res.EnsureSuccessStatusCode();
        var summary = await res.Content.ReadFromJsonAsync<BimModelSummary>();
        return summary!.Id;
    }
}
