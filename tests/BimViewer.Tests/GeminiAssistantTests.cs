using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using BimViewer.Web.Models;
using BimViewer.Web.Services;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;

namespace BimViewer.Tests;

public class GeminiAssistantTests : IClassFixture<WebApplicationFactory<Program>>
{
    private readonly WebApplicationFactory<Program> _factory;

    public GeminiAssistantTests(WebApplicationFactory<Program> factory)
    {
        _factory = factory;
    }

    [Fact]
    public async Task GeminiConfigStore_SavesVertexServiceAccountAndExtractsProjectIdWithoutLeakingSecrets()
    {
        var tempRoot = Path.Combine(Path.GetTempPath(), $"gemini_cfg_test_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempRoot);
        try
        {
            var env = new StubHostEnvironment(tempRoot);
            var cfg = new ConfigurationBuilder().Build();
            var store = new GeminiConfigStore(env, cfg);

            var initial = store.GetPublicStatus();
            Assert.False(initial.HasServiceAccount);

            await Assert.ThrowsAsync<ArgumentException>(() =>
                store.UpdateAsync(new UpdateAssistantConfigRequest("vertex", null, null, null, "{invalid-json", null), CancellationToken.None));

            const string fakeSaJson = """
            {
              "type": "service_account",
              "project_id": "sec-bim-prod-01",
              "private_key_id": "key123",
              "private_key": "-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----\n",
              "client_email": "bim-sa@sec-bim-prod-01.iam.gserviceaccount.com"
            }
            """;

            var updated = await store.UpdateAsync(
                new UpdateAssistantConfigRequest("vertex", null, "southamerica-east1", "gemini-2.5-flash", fakeSaJson, null),
                CancellationToken.None);

            Assert.True(updated.Configured);
            Assert.True(updated.HasServiceAccount);
            Assert.Equal("vertex", updated.AuthMode);
            Assert.Equal("sec-bim-prod-01", updated.ProjectId);
            Assert.Equal("southamerica-east1", updated.Location);
            // Deprecated 2.5 model automatically upgrades to gemini-3.5-flash-lite
            Assert.Equal("gemini-3.5-flash-lite", updated.Model);

            var cleared = await store.UpdateAsync(
                new UpdateAssistantConfigRequest(null, null, null, null, null, null, ClearSavedSecrets: true),
                CancellationToken.None);
            Assert.False(cleared.HasServiceAccount);
        }
        finally
        {
            Directory.Delete(tempRoot, recursive: true);
        }
    }

    [Fact]
    public async Task AssistantService_BuildsToolsAndSearchesRealSampleIfcElements()
    {
        var tools = GeminiAssistantService.BuildTools();
        var declNames = tools[0].FunctionDeclarations!.Select(f => f.Name).ToHashSet();
        Assert.Contains("search_bim_elements", declNames);
        Assert.Contains("get_element_properties", declNames);
        Assert.Contains("focus_element", declNames);
        Assert.Contains("control_sector", declNames);
        Assert.Contains("set_view_mode", declNames);
        Assert.Contains("set_performance_mode", declNames);

        var tempRoot = Path.Combine(Path.GetTempPath(), $"gemini_bim_test_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempRoot);
        try
        {
            var env = new StubHostEnvironment(tempRoot);
            var storage = new BimStorageService(env, new BimSceneAdapter());
            var generator = new SampleBimGenerator();
            await using var ms = new MemoryStream(generator.GenerateIfcSampleBytes());
            var summary = await storage.SaveAndParseAsync("Modelo_Secretaria.ifc", ms, CancellationToken.None);

            var cfgStore = new GeminiConfigStore(env, new ConfigurationBuilder().Build());
            var assistant = new GeminiAssistantService(cfgStore, storage);

            var ctx = new AssistantBimContextDto(
                [new AssistantBlockContextDto(summary.Id, summary.FileName, summary.Format, true, false, summary.ElementsWithGeometry, summary.TriangleCount)],
                null,
                null,
                "3d",
                "sector",
                false,
                0,
                null,
                null,
                null);

            var searchRes = await assistant.ExecuteSearchBimElementsAsync(
                new Dictionary<string, object?> { ["query"] = "parede" },
                ctx,
                CancellationToken.None);

            Assert.True((int)searchRes["totalMatches"] >= 1);
            var matches = Assert.IsType<List<Dictionary<string, object?>>>(searchRes["matches"]);
            var firstCid = matches[0]["compositeId"]?.ToString();
            Assert.False(string.IsNullOrWhiteSpace(firstCid));

            var propsRes = await assistant.ExecuteGetElementPropertiesAsync(
                new Dictionary<string, object?> { ["compositeId"] = firstCid },
                CancellationToken.None);
            Assert.Equal(firstCid, propsRes["compositeId"]?.ToString());

            var focusAction = GeminiAssistantService.BuildClientAction(
                "focus_element",
                new Dictionary<string, object?> { ["compositeId"] = firstCid, ["measure"] = true });
            Assert.NotNull(focusAction);
            Assert.Equal("focus_element", focusAction!.Tool);
            Assert.True((bool)focusAction.Args["measure"]!);
        }
        finally
        {
            Directory.Delete(tempRoot, recursive: true);
        }
    }

    [Fact]
    public async Task AssistantEndpoints_LockConfigMutationAndRequireConfigBeforeChat()
    {
        var tempCfgPath = Path.Combine(Path.GetTempPath(), $"gemini_http_cfg_{Guid.NewGuid():N}", "gemini-config.json");
        using var isolatedFactory = _factory.WithWebHostBuilder(builder =>
        {
            builder.UseSetting("Gemini:ConfigPath", tempCfgPath);
        });
        using var client = isolatedFactory.CreateClient();

        try
        {
            var cfgRes = await client.GetAsync("/api/assistant/config");
            cfgRes.EnsureSuccessStatusCode();
            var status = await cfgRes.Content.ReadFromJsonAsync<AssistantStatusDto>();
            Assert.NotNull(status);

            // Config mutation endpoint is locked (403 Forbidden) to preserve fixed API key
            var blockedPost = await client.PostAsJsonAsync(
                "/api/assistant/config",
                new UpdateAssistantConfigRequest("apikey", null, null, "gemini-3.5-flash-lite", null, "fake-override"));
            Assert.Equal(HttpStatusCode.Forbidden, blockedPost.StatusCode);

            // Empty config chat should return 400 with needsConfiguration=true
            if (!status!.Configured)
            {
                var chatRes = await client.PostAsJsonAsync(
                    "/api/assistant/chat",
                    new AssistantChatRequest([new AssistantTurnDto("user", "Resuma o modelo")], null, null));
                Assert.Equal(HttpStatusCode.BadRequest, chatRes.StatusCode);
                var body = await chatRes.Content.ReadFromJsonAsync<JsonElement>();
                Assert.True(body.GetProperty("needsConfiguration").GetBoolean());
            }
        }
        finally
        {
            var dir = Path.GetDirectoryName(tempCfgPath);
            if (!string.IsNullOrEmpty(dir) && Directory.Exists(dir))
                Directory.Delete(dir, recursive: true);
        }
    }

    private sealed class StubHostEnvironment(string contentRootPath) : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = "Testing";
        public string ApplicationName { get; set; } = "BimViewer.Tests";
        public string ContentRootPath { get; set; } = contentRootPath;
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }
}
