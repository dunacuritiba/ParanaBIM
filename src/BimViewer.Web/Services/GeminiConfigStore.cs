using System.Text.Json;
using BimViewer.Web.Models;
using Google.Apis.Auth.OAuth2;
using Google.GenAI;

namespace BimViewer.Web.Services;

public sealed record ResolvedGeminiSettings(
    bool Configured,
    string AuthMode,
    string ConfigSource,
    string? ProjectId,
    string Location,
    string Model,
    string? ServiceAccountJson,
    string? EnvCredentialsPath,
    string? ApiKey,
    string HintMessage);

public sealed class GeminiConfigStore
{
    public const string DefaultModel = "gemini-3.5-flash-lite";

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true
    };

    private static readonly string[] CloudScopes = ["https://www.googleapis.com/auth/cloud-platform"];

    private readonly string _configPath;
    private readonly IConfiguration _configuration;
    private readonly SemaphoreSlim _lock = new(1, 1);

    private PersistedGeminiConfig _saved = new();

    public GeminiConfigStore(IHostEnvironment env, IConfiguration configuration)
    {
        _configuration = configuration;
        var overridePath = configuration["Gemini:ConfigPath"];
        if (!string.IsNullOrWhiteSpace(overridePath))
        {
            var dir = Path.GetDirectoryName(Path.GetFullPath(overridePath));
            if (!string.IsNullOrWhiteSpace(dir)) Directory.CreateDirectory(dir);
            _configPath = overridePath;
        }
        else
        {
            var appDataDir = Path.Combine(env.ContentRootPath, "App_Data");
            Directory.CreateDirectory(appDataDir);
            _configPath = Path.Combine(appDataDir, "gemini-config.json");
        }
        LoadFromDisk();
    }

    public static string NormalizeModel(string? model)
    {
        if (string.IsNullOrWhiteSpace(model)) return DefaultModel;
        var m = model.Trim();
        if (m.StartsWith("gemini-2.", StringComparison.OrdinalIgnoreCase) ||
            m.StartsWith("gemini-1.", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(m, "gemini-4-argon", StringComparison.OrdinalIgnoreCase))
        {
            return m.Contains("pro", StringComparison.OrdinalIgnoreCase)
                ? "gemini-4-hydrogen"
                : DefaultModel;
        }
        return m;
    }

    public AssistantStatusDto GetPublicStatus()
    {
        var r = Resolve();
        return new AssistantStatusDto(
            Configured: r.Configured,
            AuthMode: r.AuthMode,
            ConfigSource: r.ConfigSource,
            ProjectId: r.ProjectId,
            Location: r.Location,
            Model: r.Model,
            HasServiceAccount: !string.IsNullOrWhiteSpace(r.ServiceAccountJson),
            HasEnvCredentials: !string.IsNullOrWhiteSpace(r.EnvCredentialsPath),
            HasApiKey: !string.IsNullOrWhiteSpace(r.ApiKey),
            HintMessage: r.HintMessage);
    }

    public ResolvedGeminiSettings Resolve()
    {
        var envProject = FirstNonEmpty(
            Environment.GetEnvironmentVariable("GOOGLE_CLOUD_PROJECT"),
            Environment.GetEnvironmentVariable("VERTEX_PROJECT_ID"),
            _configuration["Gemini:ProjectId"]);

        var envLocation = FirstNonEmpty(
            Environment.GetEnvironmentVariable("GOOGLE_CLOUD_LOCATION"),
            Environment.GetEnvironmentVariable("VERTEX_LOCATION"),
            _configuration["Gemini:Location"]);

        var envModel = FirstNonEmpty(
            Environment.GetEnvironmentVariable("GEMINI_MODEL"),
            _configuration["Gemini:Model"]);

        var envGacPath = Environment.GetEnvironmentVariable("GOOGLE_APPLICATION_CREDENTIALS");
        var envGacExists = !string.IsNullOrWhiteSpace(envGacPath) && File.Exists(envGacPath);

        var envApiKey = FirstNonEmpty(
            Environment.GetEnvironmentVariable("GEMINI_API_KEY"),
            Environment.GetEnvironmentVariable("GOOGLE_API_KEY"),
            _configuration["Gemini:ApiKey"]);

        var projectId = FirstNonEmpty(_saved.ProjectId, envProject, TryExtractProjectIdFromSa(_saved.ServiceAccountJson));
        var location = FirstNonEmpty(_saved.Location, envLocation, "us-central1")!;
        var model = NormalizeModel(FirstNonEmpty(_saved.Model, envModel, DefaultModel));
        var saJson = _saved.ServiceAccountJson;
        var apiKey = FirstNonEmpty(_saved.ApiKey, envApiKey);

        var authMode = _saved.AuthMode;
        if (string.IsNullOrWhiteSpace(authMode))
        {
            authMode = !string.IsNullOrWhiteSpace(saJson) || !string.IsNullOrWhiteSpace(projectId) || envGacExists
                ? "vertex"
                : !string.IsNullOrWhiteSpace(apiKey)
                    ? "apikey"
                    : "vertex";
        }

        if (authMode == "apikey")
        {
            var configured = !string.IsNullOrWhiteSpace(apiKey);
            var source = !string.IsNullOrWhiteSpace(_saved.ApiKey) ? "saved" : !string.IsNullOrWhiteSpace(envApiKey) ? "env" : "none";
            var hint = configured
                ? $"Conectado via Interactions API ({model})."
                : "Informe a chave Gemini AI Studio ou altere para Vertex AI da secretaria.";
            return new ResolvedGeminiSettings(
                configured,
                "apikey",
                source,
                projectId,
                location,
                model,
                null,
                null,
                apiKey,
                hint);
        }

        var hasSa = !string.IsNullOrWhiteSpace(saJson);
        var hasEnv = envGacExists;
        var configuredVertex = !string.IsNullOrWhiteSpace(projectId);
        var vertexSource = hasSa || !string.IsNullOrWhiteSpace(_saved.ProjectId)
            ? "saved"
            : hasEnv || !string.IsNullOrWhiteSpace(envProject)
                ? "env"
                : "none";

        var vertexHint = !configuredVertex
            ? "Configure o Project ID do Google Cloud / Vertex AI da secretaria (com Conta de Serviço .json ou ADC)."
            : hasSa
                ? $"Vertex AI pronto • Projeto '{projectId}' ({location}) via Conta de Serviço (.json)."
                : hasEnv
                    ? $"Vertex AI pronto • Projeto '{projectId}' ({location}) via GOOGLE_APPLICATION_CREDENTIALS."
                    : $"Vertex AI configurado • Projeto '{projectId}' ({location}) via Application Default Credentials (gcloud).";

        return new ResolvedGeminiSettings(
            configuredVertex,
            "vertex",
            vertexSource,
            projectId,
            location,
            model,
            saJson,
            hasEnv ? envGacPath : null,
            null,
            vertexHint);
    }

    public async Task<AssistantStatusDto> UpdateAsync(UpdateAssistantConfigRequest req, CancellationToken ct)
    {
        await _lock.WaitAsync(ct);
        try
        {
            if (req.ClearSavedSecrets)
            {
                _saved = new PersistedGeminiConfig();
                if (File.Exists(_configPath))
                    File.Delete(_configPath);
                return GetPublicStatus();
            }

            var mode = req.AuthMode?.Trim().ToLowerInvariant();
            if (mode is "vertex" or "apikey")
                _saved.AuthMode = mode;

            if (req.ProjectId is not null)
                _saved.ProjectId = TrimOrNull(req.ProjectId);

            if (req.Location is not null)
                _saved.Location = TrimOrNull(req.Location);

            if (req.Model is not null)
                _saved.Model = NormalizeModel(req.Model);

            if (!string.IsNullOrWhiteSpace(req.ServiceAccountJson))
            {
                var saText = req.ServiceAccountJson.Trim();
                var extractedProj = ValidateAndExtractServiceAccountProjectId(saText);
                _saved.ServiceAccountJson = saText;
                if (string.IsNullOrWhiteSpace(_saved.ProjectId) && !string.IsNullOrWhiteSpace(extractedProj))
                    _saved.ProjectId = extractedProj;
            }

            if (!string.IsNullOrWhiteSpace(req.ApiKey))
                _saved.ApiKey = req.ApiKey.Trim();

            var json = JsonSerializer.Serialize(_saved, JsonOptions);
            await File.WriteAllTextAsync(_configPath, json, ct);
            return GetPublicStatus();
        }
        finally
        {
            _lock.Release();
        }
    }

    public async Task<(Client Client, ResolvedGeminiSettings Settings)> CreateClientAsync(CancellationToken ct)
    {
        var settings = Resolve();
        if (!settings.Configured)
            throw new InvalidOperationException(settings.HintMessage);

        if (settings.AuthMode == "apikey")
        {
            return (new Client(apiKey: settings.ApiKey), settings);
        }

        GoogleCredential credential;
        if (!string.IsNullOrWhiteSpace(settings.ServiceAccountJson))
        {
            credential = GoogleCredential.FromJson(settings.ServiceAccountJson);
        }
        else if (!string.IsNullOrWhiteSpace(settings.EnvCredentialsPath))
        {
            credential = await GoogleCredential.FromFileAsync(settings.EnvCredentialsPath, ct);
        }
        else
        {
            credential = await GoogleCredential.GetApplicationDefaultAsync(ct);
        }

        if (credential.IsCreateScopedRequired)
        {
            credential = credential.CreateScoped(CloudScopes);
        }

        var client = new Client(
            enterprise: true,
            credential: credential,
            project: settings.ProjectId,
            location: settings.Location);

        return (client, settings);
    }

    private void LoadFromDisk()
    {
        try
        {
            if (!File.Exists(_configPath))
                return;

            var json = File.ReadAllText(_configPath);
            var parsed = JsonSerializer.Deserialize<PersistedGeminiConfig>(json, JsonOptions);
            if (parsed is not null)
                _saved = parsed;
        }
        catch
        {
            _saved = new PersistedGeminiConfig();
        }
    }

    private static string? ValidateAndExtractServiceAccountProjectId(string saJson)
    {
        try
        {
            using var doc = JsonDocument.Parse(saJson);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
                throw new ArgumentException("O JSON da Conta de Serviço deve ser um objeto JSON válido.");

            if (!root.TryGetProperty("client_email", out _) || !root.TryGetProperty("private_key", out _))
                throw new ArgumentException("JSON inválido: campos 'client_email' e 'private_key' de Conta de Serviço GCP não encontrados.");

            return root.TryGetProperty("project_id", out var p) && p.ValueKind == JsonValueKind.String
                ? TrimOrNull(p.GetString())
                : null;
        }
        catch (JsonException ex)
        {
            throw new ArgumentException($"Arquivo JSON inválido: {ex.Message}");
        }
    }

    private static string? TryExtractProjectIdFromSa(string? saJson)
    {
        if (string.IsNullOrWhiteSpace(saJson)) return null;
        try
        {
            using var doc = JsonDocument.Parse(saJson);
            if (doc.RootElement.TryGetProperty("project_id", out var p) && p.ValueKind == JsonValueKind.String)
                return TrimOrNull(p.GetString());
        }
        catch
        {
            // Ignore malformed saved JSON
        }
        return null;
    }

    private static string? FirstNonEmpty(params string?[] candidates) =>
        candidates.FirstOrDefault(c => !string.IsNullOrWhiteSpace(c))?.Trim();

    private static string? TrimOrNull(string? v) =>
        string.IsNullOrWhiteSpace(v) ? null : v.Trim();

    private sealed class PersistedGeminiConfig
    {
        public string? AuthMode { get; set; }
        public string? ProjectId { get; set; }
        public string? Location { get; set; }
        public string? Model { get; set; }
        public string? ServiceAccountJson { get; set; }
        public string? ApiKey { get; set; }
    }
}
