using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using BimViewer.Web.Models;
using BimViewer.Web.Services;
using IOScene;
using Microsoft.AspNetCore.Mvc.Testing;

namespace BimViewer.Tests;

public class BimParsingAndClassificationTests : IClassFixture<WebApplicationFactory<Program>>
{
    private readonly WebApplicationFactory<Program> _factory;

    public BimParsingAndClassificationTests(WebApplicationFactory<Program> factory)
    {
        _factory = factory;
    }

    [Fact]
    public void SampleIfc_ParsesIntoMultiSectorSceneWithLevelsAndBuffers()
    {
        var generator = new SampleBimGenerator();
        var adapter = new BimSceneAdapter();

        var bytes = generator.GenerateIfcSampleBytes();
        var tempFile = Path.Combine(Path.GetTempPath(), $"bimtest_{Guid.NewGuid():N}.ifc");
        try
        {
            File.WriteAllBytes(tempFile, bytes);
            var result = adapter.ConvertFromFile("test-ifc", "Residencial_Modelo_BIM.ifc", tempFile);

            Assert.Equal("IFC", result.Payload.Summary.Format);
            Assert.True(result.Buffers.Length > 0);
            Assert.NotNull(result.SceneJsonBytes);
            Assert.True(result.SceneJsonBytes!.Length > 0);
            Assert.True(result.Payload.Summary.ElementsWithGeometry >= 25);
            Assert.True(result.Payload.Summary.Levels.Count >= 4);

            var sectorIds = result.Payload.Summary.Sectors.Select(s => s.Id).ToHashSet();
            Assert.Contains("topografia", sectorIds);
            Assert.Contains("fundacao", sectorIds);
            Assert.Contains("estrutura", sectorIds);
            Assert.Contains("alvenaria", sectorIds);
            Assert.Contains("cobertura", sectorIds);
            Assert.Contains("esquadrias", sectorIds);
            Assert.Contains("eletrica", sectorIds);
            Assert.Contains("hidraulica", sectorIds);
            Assert.Contains("climatizacao", sectorIds);

            // Bounds should be in realistic meters (roughly 14x12m footprint, ~10.8m height from piles to ridge)
            var b = result.Payload.Summary.Bounds;
            Assert.InRange(b.MaxX - b.MinX, 12.0, 16.0);
            Assert.InRange(b.MaxZ - b.MinZ, 10.0, 14.0);
            Assert.InRange(b.MaxY - b.MinY, 9.0, 12.0);
        }
        finally
        {
            if (File.Exists(tempFile)) File.Delete(tempFile);
        }
    }

    [Fact]
    public void SampleNwc_ParsesNativeNavisworksCacheWithSectorsAndExactMeters()
    {
        var generator = new SampleBimGenerator();
        var adapter = new BimSceneAdapter();

        var bytes = generator.GenerateNwcSampleBytes();
        var tempFile = Path.Combine(Path.GetTempPath(), $"bimtest_{Guid.NewGuid():N}.nwc");
        try
        {
            File.WriteAllBytes(tempFile, bytes);
            var result = adapter.ConvertFromFile("test-nwc", "Galpao_Industrial_Navisworks.nwc", tempFile);

            Assert.Equal("NWC", result.Payload.Summary.Format);
            Assert.True(result.Buffers.Length > 0);
            Assert.True(result.Payload.Summary.ElementsWithGeometry >= 15);

            var sectorIds = result.Payload.Summary.Sectors.Select(s => s.Id).ToHashSet();
            Assert.Contains("topografia", sectorIds);
            Assert.Contains("fundacao", sectorIds);
            Assert.Contains("estrutura", sectorIds);
            Assert.Contains("alvenaria", sectorIds);
            Assert.Contains("eletrica", sectorIds);
            Assert.Contains("hidraulica", sectorIds);
            Assert.Contains("cobertura", sectorIds);

            // Check metres conversion: terrain is [-9..9] = 18m wide
            var b = result.Payload.Summary.Bounds;
            Assert.InRange(b.MaxX - b.MinX, 16.0, 20.0);
            Assert.InRange(b.MaxZ - b.MinZ, 12.0, 16.0);
        }
        finally
        {
            if (File.Exists(tempFile)) File.Delete(tempFile);
        }
    }

    [Fact]
    public void BuildPayload_RebasesLargeUtmCoordinatesPreservingPrecision()
    {
        var doc = new SceneDocument { Title = "UTM Site" };
        const double utmX = 350_000.0;
        const double utmY = 7_400_000.0;
        const double utmZ = 820.0;

        doc.AddMesh(
            name: "Terreno Topologia UTM",
            vertices:
            [
                new(utmX, utmY, utmZ),
                new(utmX + 10, utmY, utmZ),
                new(utmX + 10, utmY + 10, utmZ)
            ],
            indices: [0, 1, 2],
            color: new RgbaColor(100, 160, 40));

        var adapter = new BimSceneAdapter();
        var converted = adapter.BuildPayload("utm", "utm.ifc", "IFC", doc, []);

        var b = converted.Payload.Summary.Bounds;
        Assert.InRange(b.OriginOffsetX, 350_000.0, 350_010.0);
        Assert.InRange(b.OriginOffsetY, 7_400_000.0, 7_400_010.0);
        Assert.Equal(820.0, b.OriginOffsetZ);
        Assert.InRange(b.MaxX - b.MinX, 9.9, 10.1);
        Assert.InRange(b.MinY, -0.01, 0.01);
    }

    [Theory]
    [InlineData("IFCSITE", "Terreno", "topografia")]
    [InlineData("IFCFOOTING", "Sapata S1", "fundacao")]
    [InlineData("IFCWALL", "Alvenaria Externa", "alvenaria")]
    [InlineData("IFCELECTRICDISTRIBUTIONBOARD", "QDC Geral", "eletrica")]
    [InlineData("IFCPIPESEGMENT", "Tubo Água Fria", "hidraulica")]
    [InlineData("IFCDUCTSEGMENT", "Duto HVAC", "climatizacao")]
    [InlineData("LcRevitElement", "Eletroduto Galvanizado 1\"", "eletrica")]
    [InlineData("LcRevitElement", "Topologia de Rede / Terreno", "topografia")]
    [InlineData("LcRevitElement", "Viga Baldrame B1", "fundacao")]
    [InlineData("LcRevitElement", "Viga Cobertura Longitudinal Sul", "estrutura")]
    [InlineData("LcRevitElement", "Telha Termoacústica Galpão", "cobertura")]
    public void SectorClassifier_MapsIfcAndNwcTerms(string category, string name, string expectedSector)
    {
        var el = new SceneElement
        {
            Id = 1,
            ModelId = 1,
            Kind = SceneNodeKind.Element,
            Category = category,
            Name = name
        };

        var sector = SectorClassifier.Classify(
            el,
            new Dictionary<long, SceneElement> { [1] = el },
            new Dictionary<int, ScenePropertySet>());

        Assert.Equal(expectedSector, sector);
    }

    [Fact]
    public async Task ApiEndpoints_UploadAndFetchSceneAndBuffers_ForIfcAndNwc()
    {
        using var client = _factory.CreateClient();
        var generator = new SampleBimGenerator();

        // Health
        var health = await client.GetAsync("/api/health");
        Assert.Equal(HttpStatusCode.OK, health.StatusCode);

        // Upload IFC via multipart/form-data
        var ifcBytes = generator.GenerateIfcSampleBytes();
        var createdIfcId = await UploadAndVerifyAsync(client, ifcBytes, "teste_upload.ifc", "IFC");

        // Upload NWC via multipart/form-data
        var nwcBytes = generator.GenerateNwcSampleBytes();
        var createdNwcId = await UploadAndVerifyAsync(client, nwcBytes, "teste_upload.nwc", "NWC");

        // Unsupported file extension returns 400
        using var badForm = new MultipartFormDataContent();
        using var badContent = new ByteArrayContent([1, 2, 3]);
        badForm.Add(badContent, "file", "modelo.exe");
        var badRes = await client.PostAsync("/api/models/upload", badForm);
        Assert.Equal(HttpStatusCode.BadRequest, badRes.StatusCode);

        // Cleanup uploaded models
        Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync($"/api/models/{createdIfcId}")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync($"/api/models/{createdNwcId}")).StatusCode);
    }

    private static async Task<string> UploadAndVerifyAsync(HttpClient client, byte[] bytes, string fileName, string expectedFormat)
    {
        using var form = new MultipartFormDataContent();
        using var content = new ByteArrayContent(bytes);
        content.Headers.ContentType = MediaTypeHeaderValue.Parse("application/octet-stream");
        form.Add(content, "file", fileName);

        var uploadRes = await client.PostAsync("/api/models/upload", form);
        uploadRes.EnsureSuccessStatusCode();
        var summary = await uploadRes.Content.ReadFromJsonAsync<BimModelSummary>();
        Assert.NotNull(summary);
        Assert.Equal(expectedFormat, summary!.Format);

        var sceneRes = await client.GetAsync($"/api/models/{summary.Id}/scene");
        sceneRes.EnsureSuccessStatusCode();
        Assert.True(sceneRes.Headers.CacheControl?.Public);
        Assert.True(sceneRes.Headers.CacheControl?.MaxAge >= TimeSpan.FromDays(365));
        var payload = await sceneRes.Content.ReadFromJsonAsync<BimScenePayload>();
        Assert.NotNull(payload);
        Assert.NotEmpty(payload!.Instances);

        var bufRes = await client.GetAsync(payload.BuffersUrl);
        bufRes.EnsureSuccessStatusCode();
        Assert.True(bufRes.Headers.CacheControl?.Public);
        Assert.True(bufRes.Headers.CacheControl?.MaxAge >= TimeSpan.FromDays(365));
        var bufBytes = await bufRes.Content.ReadAsByteArrayAsync();
        Assert.True(bufBytes.Length > 0);

        return summary.Id;
    }
}
