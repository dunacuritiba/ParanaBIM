using BimViewer.Web.Models;
using BimViewer.Web.Services;
using Microsoft.AspNetCore.Http.Features;

var builder = WebApplication.CreateBuilder(args);

builder.WebHost.ConfigureKestrel(options =>
{
    options.Limits.MaxRequestBodySize = 512L * 1024 * 1024;
});

builder.Services.Configure<FormOptions>(options =>
{
    options.MultipartBodyLengthLimit = 512L * 1024 * 1024;
});

builder.Services.AddHttpClient();
builder.Services.AddResponseCompression(options =>
{
    options.EnableForHttps = true;
    options.MimeTypes = Microsoft.AspNetCore.ResponseCompression.ResponseCompressionDefaults.MimeTypes.Concat(
        ["application/octet-stream", "application/json; charset=utf-8"]);
});
builder.Services.Configure<Microsoft.AspNetCore.ResponseCompression.BrotliCompressionProviderOptions>(options =>
{
    options.Level = System.IO.Compression.CompressionLevel.Fastest;
});
builder.Services.Configure<Microsoft.AspNetCore.ResponseCompression.GzipCompressionProviderOptions>(options =>
{
    options.Level = System.IO.Compression.CompressionLevel.Fastest;
});
builder.Services.AddSingleton<BimSceneAdapter>();
builder.Services.AddSingleton<BimStorageService>();
builder.Services.AddSingleton<ChunkedUploadService>();
builder.Services.AddSingleton<SampleBimGenerator>();
builder.Services.AddSingleton<GeminiConfigStore>();
builder.Services.AddSingleton<GeminiAssistantService>();

var app = builder.Build();

app.UseResponseCompression();
app.UseDefaultFiles();
app.UseStaticFiles(new StaticFileOptions
{
    OnPrepareResponse = ctx =>
    {
        ctx.Context.Response.Headers.CacheControl = "no-cache";
    }
});

app.MapGet("/api/health", () => Results.Ok(new { status = "ok", runtime = Environment.Version.ToString() }));

app.MapGet("/api/models", (BimStorageService storage) => Results.Ok(storage.ListModels()));

app.MapGet("/api/models/{id}/summary", (string id, BimStorageService storage) =>
    storage.GetModelSummary(id) is { } summary ? Results.Ok(summary) : Results.NotFound());

app.MapPost("/api/uploads/init", async (
    InitChunkedUploadRequest request,
    ChunkedUploadService chunks,
    CancellationToken ct) =>
{
    try
    {
        return Results.Ok(await chunks.InitUploadAsync(request, ct));
    }
    catch (NotSupportedException ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
    catch (ArgumentException ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
});

app.MapPut("/api/uploads/{uploadId}/chunks/{chunkIndex:int}", async (
    string uploadId,
    int chunkIndex,
    HttpContext httpContext,
    ChunkedUploadService chunks,
    CancellationToken ct) =>
{
    try
    {
        var ack = await chunks.SaveChunkAsync(uploadId, chunkIndex, httpContext.Request.Body, ct);
        return Results.Ok(ack);
    }
    catch (KeyNotFoundException ex)
    {
        return Results.NotFound(new { error = ex.Message });
    }
    catch (Exception ex) when (ex is ArgumentException or ArgumentOutOfRangeException)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
});

app.MapPost("/api/uploads/{uploadId}/complete", async (
    string uploadId,
    ChunkedUploadService chunks,
    BimStorageService storage,
    CancellationToken ct) =>
{
    try
    {
        var summary = await chunks.CompleteUploadAsync(uploadId, storage, ct);
        return Results.Ok(summary);
    }
    catch (KeyNotFoundException ex)
    {
        return Results.NotFound(new { error = ex.Message });
    }
    catch (InvalidOperationException ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
    catch (NotSupportedException ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
    catch (Exception ex)
    {
        return Results.Problem(
            title: "Erro ao montar e processar arquivo BIM",
            detail: ex.Message,
            statusCode: StatusCodes.Status422UnprocessableEntity);
    }
});

app.MapDelete("/api/uploads/{uploadId}", (string uploadId, ChunkedUploadService chunks) =>
    chunks.AbortUpload(uploadId) ? Results.NoContent() : Results.NotFound());

app.MapPost("/api/models/upload", async (
    IFormFile file,
    BimStorageService storage,
    CancellationToken ct) =>
{
    if (file is null || file.Length == 0)
        return Results.BadRequest(new { error = "Nenhum arquivo enviado." });

    try
    {
        await using var stream = file.OpenReadStream();
        var summary = await storage.SaveAndParseAsync(file.FileName, stream, ct);
        return Results.Ok(summary);
    }
    catch (NotSupportedException ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
    catch (Exception ex)
    {
        return Results.Problem(
            title: "Erro ao processar arquivo BIM",
            detail: ex.Message,
            statusCode: StatusCodes.Status422UnprocessableEntity);
    }
}).DisableAntiforgery();

app.MapPost("/api/models/demo/{format}", async (
    string format,
    BimStorageService storage,
    SampleBimGenerator generator,
    CancellationToken ct) =>
{
    var normalized = format.Trim().ToLowerInvariant();
    byte[] bytes;
    string fileName;

    switch (normalized)
    {
        case "ifc":
            bytes = generator.GenerateIfcSampleBytes();
            fileName = "Residencial_Modelo_BIM.ifc";
            break;
        case "nwc":
            bytes = generator.GenerateNwcSampleBytes();
            fileName = "Galpao_Industrial_Navisworks.nwc";
            break;
        default:
            return Results.BadRequest(new { error = "Formato demo inválido. Use 'ifc' ou 'nwc'." });
    }

    await using var ms = new MemoryStream(bytes);
    var summary = await storage.SaveAndParseAsync(fileName, ms, ct);
    return Results.Ok(summary);
});

app.MapGet("/api/models/{id}/scene", async (string id, HttpContext httpContext, BimStorageService storage, CancellationToken ct) =>
{
    var model = await storage.GetModelAsync(id, ct);
    if (model is null)
        return Results.NotFound();

    httpContext.Response.Headers.CacheControl = "public, max-age=31536000, immutable";
    return model.SceneJsonBytes is { Length: > 0 } preSerialized
        ? Results.Bytes(preSerialized, "application/json; charset=utf-8")
        : Results.Ok(model.Payload);
});

app.MapGet("/api/models/{id}/buffers.bin", async (string id, HttpContext httpContext, BimStorageService storage, CancellationToken ct) =>
{
    var model = await storage.GetModelAsync(id, ct);
    if (model is null)
        return Results.NotFound();

    httpContext.Response.Headers.CacheControl = "public, max-age=31536000, immutable";
    return Results.Bytes(model.Buffers, "application/octet-stream");
});

app.MapGet("/api/models/{id}/download", (string id, BimStorageService storage) =>
{
    var path = storage.GetSourceFilePath(id, out var fileName);
    return path is null || fileName is null
        ? Results.NotFound()
        : Results.File(path, "application/octet-stream", fileName);
});

app.MapDelete("/api/models/{id}", (string id, BimStorageService storage) =>
    storage.DeleteModel(id) ? Results.NoContent() : Results.NotFound());

app.MapPost("/api/models/delete-batch", (DeleteModelsRequest request, BimStorageService storage) =>
{
    if (request.Ids is null || request.Ids.Count == 0)
        return Results.BadRequest(new { error = "Informe ao menos um arquivo para excluir." });

    return Results.Ok(storage.DeleteModelsBatch(request.Ids));
});

// Assistente Gemini (API Key fixa no servidor)
app.MapGet("/api/assistant/config", (GeminiConfigStore configStore) =>
    Results.Ok(configStore.GetPublicStatus()));

app.MapPost("/api/assistant/config", () =>
    Results.Json(
        new { error = "A chave da API Gemini está fixa no servidor e não pode ser alterada pela interface." },
        statusCode: StatusCodes.Status403Forbidden));

app.MapPost("/api/assistant/chat", async (
    AssistantChatRequest request,
    GeminiAssistantService assistant,
    CancellationToken ct) =>
{
    try
    {
        var response = await assistant.ChatAsync(request, ct);
        return Results.Ok(response);
    }
    catch (InvalidOperationException ex)
    {
        return Results.BadRequest(new { needsConfiguration = true, error = ex.Message });
    }
    catch (ArgumentException ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
    catch (Exception ex)
    {
        return Results.Json(
            new { error = $"Erro na resposta do Gemini/Vertex AI: {ex.Message}" },
            statusCode: StatusCodes.Status422UnprocessableEntity);
    }
});

app.Run();

public partial class Program;
