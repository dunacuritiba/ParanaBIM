using System.Collections.Concurrent;
using System.Text.Json;
using BimViewer.Web.Models;

namespace BimViewer.Web.Services;

public sealed class BimStorageService
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    private readonly string _storageRoot;
    private readonly BimSceneAdapter _adapter;
    private readonly ConcurrentDictionary<string, ConvertedBimModel> _cache = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, BimModelSummary> _summaries = new(StringComparer.OrdinalIgnoreCase);

    public BimStorageService(IHostEnvironment env, BimSceneAdapter adapter)
    {
        _adapter = adapter;
        _storageRoot = Path.Combine(env.ContentRootPath, "App_Data", "models");
        Directory.CreateDirectory(_storageRoot);
        LoadPersistedSummaries();
    }

    public IReadOnlyList<BimModelSummary> ListModels() =>
        _summaries.Values
            .OrderByDescending(m => m.UploadedAt)
            .ToList();

    public BimModelSummary? GetModelSummary(string id) =>
        _summaries.TryGetValue(id, out var summary) ? summary : null;

    public DeleteModelsResponse DeleteModelsBatch(IEnumerable<string> ids)
    {
        var deleted = new List<string>();
        foreach (var id in (ids ?? []).Distinct(StringComparer.OrdinalIgnoreCase))
        {
            if (string.IsNullOrWhiteSpace(id)) continue;
            if (DeleteModel(id))
            {
                deleted.Add(id);
            }
        }
        return new DeleteModelsResponse(deleted, _summaries.Count);
    }

    public Task<BimModelSummary> SaveAndParseAsync(string originalFileName, Stream fileStream, CancellationToken ct) =>
        SaveAndParseFromWriterAsync(
            originalFileName,
            async (destPath, innerCt) =>
            {
                await using var fs = File.Create(destPath);
                await fileStream.CopyToAsync(fs, innerCt);
            },
            ct);

    public async Task<BimModelSummary> SaveAndParseFromWriterAsync(
        string originalFileName,
        Func<string, CancellationToken, Task> writeSourceFileAsync,
        CancellationToken ct)
    {
        var safeFileName = Path.GetFileName(originalFileName);
        if (string.IsNullOrWhiteSpace(safeFileName))
            throw new ArgumentException("Nome de arquivo inválido.");

        var id = Guid.NewGuid().ToString("N")[..12];
        var modelDir = Path.Combine(_storageRoot, id);
        Directory.CreateDirectory(modelDir);

        var sourcePath = Path.Combine(modelDir, safeFileName);
        try
        {
            await writeSourceFileAsync(sourcePath, ct);
            var converted = await Task.Run(() => _adapter.ConvertFromFile(id, safeFileName, sourcePath), ct);
            await PersistConvertedAsync(modelDir, converted, ct);

            _cache[id] = converted;
            _summaries[id] = converted.Payload.Summary;
            return converted.Payload.Summary;
        }
        catch
        {
            TryDeleteDirectory(modelDir);
            throw;
        }
    }

    public async Task<ConvertedBimModel?> GetModelAsync(string id, CancellationToken ct)
    {
        if (_cache.TryGetValue(id, out var cached))
            return cached;

        var modelDir = Path.Combine(_storageRoot, Path.GetFileName(id));
        var scenePath = Path.Combine(modelDir, "scene.json");
        var binPath = Path.Combine(modelDir, "buffers.bin");

        if (!File.Exists(scenePath) || !File.Exists(binPath))
            return null;

        var sceneTask = File.ReadAllBytesAsync(scenePath, ct);
        var binTask = File.ReadAllBytesAsync(binPath, ct);
        await Task.WhenAll(sceneTask, binTask);

        var sceneBytes = sceneTask.Result;
        var payload = JsonSerializer.Deserialize<BimScenePayload>(sceneBytes, JsonOptions);
        if (payload is null)
            return null;

        var buffers = binTask.Result;
        var converted = new ConvertedBimModel(payload, buffers, sceneBytes);
        _cache[id] = converted;
        _summaries[id] = payload.Summary;
        return converted;
    }

    public string? GetSourceFilePath(string id, out string? fileName)
    {
        fileName = null;
        if (!_summaries.TryGetValue(id, out var summary))
            return null;

        var modelDir = Path.Combine(_storageRoot, Path.GetFileName(id));
        var candidate = Path.Combine(modelDir, summary.FileName);
        if (!File.Exists(candidate))
            return null;

        fileName = summary.FileName;
        return candidate;
    }

    public bool DeleteModel(string id)
    {
        _cache.TryRemove(id, out _);
        var removed = _summaries.TryRemove(id, out _);
        var modelDir = Path.Combine(_storageRoot, Path.GetFileName(id));
        if (Directory.Exists(modelDir))
        {
            TryDeleteDirectory(modelDir);
            removed = true;
        }
        return removed;
    }

    private async Task PersistConvertedAsync(string modelDir, ConvertedBimModel converted, CancellationToken ct)
    {
        var sceneBytes = converted.SceneJsonBytes
            ?? JsonSerializer.SerializeToUtf8Bytes(converted.Payload, JsonOptions);
        var summaryBytes = JsonSerializer.SerializeToUtf8Bytes(converted.Payload.Summary, JsonOptions);

        await Task.WhenAll(
            File.WriteAllBytesAsync(Path.Combine(modelDir, "buffers.bin"), converted.Buffers, ct),
            File.WriteAllBytesAsync(Path.Combine(modelDir, "scene.json"), sceneBytes, ct),
            File.WriteAllBytesAsync(Path.Combine(modelDir, "summary.json"), summaryBytes, ct)
        );
    }

    private void LoadPersistedSummaries()
    {
        if (!Directory.Exists(_storageRoot))
            return;

        foreach (var dir in Directory.GetDirectories(_storageRoot))
        {
            var summaryPath = Path.Combine(dir, "summary.json");
            if (File.Exists(summaryPath))
            {
                try
                {
                    using var fs = File.OpenRead(summaryPath);
                    var summary = JsonSerializer.Deserialize<BimModelSummary>(fs, JsonOptions);
                    if (summary is not null)
                    {
                        _summaries[summary.Id] = summary;
                        continue;
                    }
                }
                catch
                {
                    // Fall back to scene.json if summary.json is unreadable
                }
            }

            var scenePath = Path.Combine(dir, "scene.json");
            if (!File.Exists(scenePath))
                continue;

            try
            {
                using var fs = File.OpenRead(scenePath);
                var payload = JsonSerializer.Deserialize<BimScenePayload>(fs, JsonOptions);
                if (payload is not null)
                {
                    _summaries[payload.Summary.Id] = payload.Summary;
                    try
                    {
                        File.WriteAllBytes(summaryPath, JsonSerializer.SerializeToUtf8Bytes(payload.Summary, JsonOptions));
                    }
                    catch
                    {
                        // Ignore summary backfill write error on startup
                    }
                }
            }
            catch
            {
                // Ignore corrupted cache entries on startup
            }
        }
    }

    private static void TryDeleteDirectory(string path)
    {
        try
        {
            Directory.Delete(path, recursive: true);
        }
        catch
        {
            // Best-effort cleanup
        }
    }
}
