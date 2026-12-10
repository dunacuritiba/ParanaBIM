using System.IO.Compression;
using System.Text.Json;
using BimViewer.Web.Models;

namespace BimViewer.Web.Services;

/// <summary>
/// Manages streaming multipart chunked uploads with optional browser-side Gzip decompression,
/// writing incoming slices directly to disk to keep server RAM flat even for very large BIM files.
/// </summary>
public sealed class ChunkedUploadService
{
    public const int RecommendedChunkSizeBytes = 5 * 1024 * 1024;
    private const int StreamCopyBufferSize = 81920;
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private static readonly HashSet<string> SupportedExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".ifc", ".ifczip", ".nwc", ".nwd", ".nwf"
    };

    private readonly string _uploadsRoot;

    public ChunkedUploadService(IHostEnvironment env)
    {
        _uploadsRoot = Path.Combine(env.ContentRootPath, "App_Data", "uploads");
        Directory.CreateDirectory(_uploadsRoot);
        CleanupStaleUploads();
    }

    public async Task<InitChunkedUploadResponse> InitUploadAsync(InitChunkedUploadRequest request, CancellationToken ct)
    {
        var safeName = Path.GetFileName(request.FileName);
        if (string.IsNullOrWhiteSpace(safeName))
            throw new ArgumentException("Nome de arquivo inválido.");

        var ext = Path.GetExtension(safeName);
        if (!SupportedExtensions.Contains(ext))
        {
            throw new NotSupportedException(
                $"Formato '{ext}' não suportado. Envie um arquivo .ifc, .ifczip, .nwc ou .nwd.");
        }

        if (request.TotalChunks is <= 0 or > 10_000)
            throw new ArgumentException("Quantidade de partes inválida para upload em chunks.");

        if (request.TotalBytes <= 0)
            throw new ArgumentException("Arquivo vazio não pode ser enviado.");

        string? codec = null;
        if (!string.IsNullOrWhiteSpace(request.CompressedCodec))
        {
            if (!string.Equals(request.CompressedCodec, "gzip", StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException($"Codec de compressão '{request.CompressedCodec}' não suportado.");
            codec = "gzip";
        }

        var uploadId = Guid.NewGuid().ToString("N")[..16];
        var uploadDir = GetValidatedUploadDir(uploadId);
        Directory.CreateDirectory(uploadDir);

        var manifest = new ChunkedUploadManifest(
            UploadId: uploadId,
            FileName: safeName,
            TotalChunks: request.TotalChunks,
            TotalBytes: request.TotalBytes,
            CompressedCodec: codec,
            CreatedAtUtc: DateTimeOffset.UtcNow);

        var manifestPath = Path.Combine(uploadDir, "manifest.json");
        await File.WriteAllBytesAsync(manifestPath, JsonSerializer.SerializeToUtf8Bytes(manifest, JsonOptions), ct);

        return new InitChunkedUploadResponse(uploadId, RecommendedChunkSizeBytes, request.TotalChunks);
    }

    public async Task<ChunkUploadAck> SaveChunkAsync(string uploadId, int chunkIndex, Stream body, CancellationToken ct)
    {
        var uploadDir = GetValidatedUploadDir(uploadId);
        var manifest = await ReadManifestAsync(uploadDir, ct)
            ?? throw new KeyNotFoundException("Sessão de upload não encontrada ou expirada.");

        if (chunkIndex < 0 || chunkIndex >= manifest.TotalChunks)
            throw new ArgumentOutOfRangeException(nameof(chunkIndex), $"Índice de chunk {chunkIndex} fora do intervalo.");

        var tempPath = Path.Combine(uploadDir, $"chunk_{chunkIndex:D6}.part.tmp");
        var finalPath = Path.Combine(uploadDir, $"chunk_{chunkIndex:D6}.part");

        long written = 0;
        await using (var fs = new FileStream(tempPath, FileMode.Create, FileAccess.Write, FileShare.None, StreamCopyBufferSize, useAsync: true))
        {
            var buffer = new byte[StreamCopyBufferSize];
            int read;
            while ((read = await body.ReadAsync(buffer, ct)) > 0)
            {
                await fs.WriteAsync(buffer.AsMemory(0, read), ct);
                written += read;
            }
        }

        if (written == 0)
        {
            TryDeleteFile(tempPath);
            throw new ArgumentException($"Chunk {chunkIndex} chegou vazio.");
        }

        File.Move(tempPath, finalPath, overwrite: true);
        return new ChunkUploadAck(chunkIndex, written);
    }

    public async Task<BimModelSummary> CompleteUploadAsync(string uploadId, BimStorageService storage, CancellationToken ct)
    {
        var uploadDir = GetValidatedUploadDir(uploadId);
        var manifest = await ReadManifestAsync(uploadDir, ct)
            ?? throw new KeyNotFoundException("Sessão de upload não encontrada ou expirada.");

        var chunkPaths = new string[manifest.TotalChunks];
        for (var i = 0; i < manifest.TotalChunks; i++)
        {
            var path = Path.Combine(uploadDir, $"chunk_{i:D6}.part");
            if (!File.Exists(path))
                throw new InvalidOperationException($"Upload incompleto: parte {i + 1}/{manifest.TotalChunks} ausente.");
            chunkPaths[i] = path;
        }

        try
        {
            return await storage.SaveAndParseFromWriterAsync(
                manifest.FileName,
                async (destPath, innerCt) =>
                {
                    await using var concat = new ConcatenatedChunkStream(chunkPaths);
                    await using var dest = new FileStream(destPath, FileMode.Create, FileAccess.Write, FileShare.None, StreamCopyBufferSize, useAsync: true);
                    if (string.Equals(manifest.CompressedCodec, "gzip", StringComparison.OrdinalIgnoreCase))
                    {
                        await using var gzip = new GZipStream(concat, CompressionMode.Decompress);
                        await gzip.CopyToAsync(dest, StreamCopyBufferSize, innerCt);
                    }
                    else
                    {
                        await concat.CopyToAsync(dest, StreamCopyBufferSize, innerCt);
                    }
                },
                ct);
        }
        finally
        {
            TryDeleteDirectory(uploadDir);
        }
    }

    public bool AbortUpload(string uploadId)
    {
        var uploadDir = GetValidatedUploadDir(uploadId);
        if (!Directory.Exists(uploadDir))
            return false;
        TryDeleteDirectory(uploadDir);
        return true;
    }

    private string GetValidatedUploadDir(string uploadId)
    {
        var safeId = Path.GetFileName(uploadId);
        if (string.IsNullOrWhiteSpace(safeId) || safeId != uploadId || safeId.Any(c => !char.IsLetterOrDigit(c)))
            throw new ArgumentException("Identificador de upload inválido.");
        return Path.Combine(_uploadsRoot, safeId);
    }

    private static async Task<ChunkedUploadManifest?> ReadManifestAsync(string uploadDir, CancellationToken ct)
    {
        var manifestPath = Path.Combine(uploadDir, "manifest.json");
        if (!File.Exists(manifestPath))
            return null;
        await using var fs = File.OpenRead(manifestPath);
        return await JsonSerializer.DeserializeAsync<ChunkedUploadManifest>(fs, JsonOptions, ct);
    }

    private void CleanupStaleUploads()
    {
        if (!Directory.Exists(_uploadsRoot)) return;
        var cutoff = DateTimeOffset.UtcNow.AddHours(-2);
        foreach (var dir in Directory.GetDirectories(_uploadsRoot))
        {
            try
            {
                if (Directory.GetLastWriteTimeUtc(dir) < cutoff.UtcDateTime)
                    Directory.Delete(dir, recursive: true);
            }
            catch
            {
                // Ignore best-effort cleanup errors
            }
        }
    }

    private static void TryDeleteFile(string path)
    {
        try { if (File.Exists(path)) File.Delete(path); } catch { }
    }

    private static void TryDeleteDirectory(string path)
    {
        try { if (Directory.Exists(path)) Directory.Delete(path, recursive: true); } catch { }
    }

    private sealed record ChunkedUploadManifest(
        string UploadId,
        string FileName,
        int TotalChunks,
        long TotalBytes,
        string? CompressedCodec,
        DateTimeOffset CreatedAtUtc);

    private sealed class ConcatenatedChunkStream(IReadOnlyList<string> paths) : Stream
    {
        private int _index = -1;
        private FileStream? _current;

        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }

        public override int Read(byte[] buffer, int offset, int count) =>
            ReadAsync(buffer.AsMemory(offset, count)).AsTask().GetAwaiter().GetResult();

        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
        {
            while (true)
            {
                if (_current is null)
                {
                    _index++;
                    if (_index >= paths.Count)
                        return 0;

                    _current = new FileStream(
                        paths[_index],
                        FileMode.Open,
                        FileAccess.Read,
                        FileShare.Read,
                        StreamCopyBufferSize,
                        FileOptions.Asynchronous | FileOptions.SequentialScan);
                }

                var n = await _current.ReadAsync(buffer, cancellationToken);
                if (n > 0)
                    return n;

                await _current.DisposeAsync();
                _current = null;
            }
        }

        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _current?.Dispose();
                _current = null;
            }
            base.Dispose(disposing);
        }

        public override async ValueTask DisposeAsync()
        {
            if (_current is not null)
            {
                await _current.DisposeAsync();
                _current = null;
            }
            await base.DisposeAsync();
        }
    }
}
