using System.Text.Json;

namespace BimViewer.Web.Models;

public sealed record AssistantStatusDto(
    bool Configured,
    string AuthMode,
    string ConfigSource,
    string? ProjectId,
    string Location,
    string Model,
    bool HasServiceAccount,
    bool HasEnvCredentials,
    bool HasApiKey,
    string HintMessage);

public sealed record UpdateAssistantConfigRequest(
    string? AuthMode,
    string? ProjectId,
    string? Location,
    string? Model,
    string? ServiceAccountJson,
    string? ApiKey,
    bool ClearSavedSecrets = false);

public sealed record AssistantTurnDto(
    string Role,
    string Text);

public sealed record AssistantBlockContextDto(
    string Id,
    string FileName,
    string Format,
    bool Visible,
    bool Ghosted,
    int ElementsCount,
    int TriangleCount);

public sealed record AssistantSectorContextDto(
    string Id,
    string Name,
    int ElementCount,
    bool Visible,
    bool Ghosted,
    bool Isolated);

public sealed record AssistantLevelContextDto(
    string Name,
    double Elevation,
    string? BlockName);

public sealed record AssistantBimContextDto(
    IReadOnlyList<AssistantBlockContextDto>? Blocks,
    IReadOnlyList<AssistantSectorContextDto>? Sectors,
    IReadOnlyList<AssistantLevelContextDto>? Levels,
    string? ViewMode,
    string? ColorMode,
    bool? LightweightMode,
    double? ExplodeFactor,
    JsonElement? Clip,
    JsonElement? SelectedElement,
    JsonElement? ActiveMeasurement);

public sealed record AssistantChatRequest(
    IReadOnlyList<AssistantTurnDto> Messages,
    AssistantBimContextDto? BimContext,
    string? ScreenshotDataUrl);

public sealed record AssistantClientActionDto(
    string Tool,
    Dictionary<string, object?> Args,
    string Summary);

public sealed record AssistantChatResponse(
    string Reply,
    IReadOnlyList<AssistantClientActionDto> Actions,
    string ModelUsed,
    string AuthMode);

public sealed record AssistantTestResponse(
    bool Ok,
    string Message,
    string Model,
    string AuthMode);
