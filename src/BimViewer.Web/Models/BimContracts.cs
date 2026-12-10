namespace BimViewer.Web.Models;

public sealed record SectorDefinition(
    string Id,
    string Name,
    string Description,
    string ColorHex,
    int SortOrder);

public sealed record BimModelSummary(
    string Id,
    string FileName,
    string Format,
    string Title,
    string? Application,
    string? Author,
    string? SourceLengthUnit,
    DateTimeOffset UploadedAt,
    int ElementCount,
    int ElementsWithGeometry,
    int GeometryCount,
    int InstanceCount,
    int TriangleCount,
    BimBoundsDto Bounds,
    IReadOnlyList<SectorCountDto> Sectors,
    IReadOnlyList<BimLevelDto> Levels);

public sealed record DeleteModelsRequest(IReadOnlyList<string> Ids);

public sealed record DeleteModelsResponse(
    IReadOnlyList<string> DeletedIds,
    int RemainingCount);

public sealed record InitChunkedUploadRequest(
    string FileName,
    int TotalChunks,
    long TotalBytes,
    string? CompressedCodec = null);

public sealed record InitChunkedUploadResponse(
    string UploadId,
    int ChunkSizeBytes,
    int TotalChunks);

public sealed record ChunkUploadAck(
    int ChunkIndex,
    long ReceivedBytes);

public sealed record SectorCountDto(
    string Id,
    string Name,
    string Description,
    string ColorHex,
    int ElementCount,
    int InstanceCount);

public sealed record BimLevelDto(
    long Id,
    string Name,
    double Elevation);

public sealed record BimBoundsDto(
    double MinX,
    double MinY,
    double MinZ,
    double MaxX,
    double MaxY,
    double MaxZ,
    double OriginOffsetX,
    double OriginOffsetY,
    double OriginOffsetZ);

public sealed record BimPropertyDto(
    string Name,
    string Value,
    string? Unit);

public sealed record BimPropertySetDto(
    long Id,
    string Name,
    IReadOnlyList<BimPropertyDto> Properties);

public sealed record BimMaterialDto(
    long Id,
    string Name,
    string ColorHex,
    float Alpha,
    float Roughness,
    float Metalness);

public sealed record BimGeometryChunkDto(
    long Id,
    string Topology,
    int VertexCount,
    int IndexCount,
    bool HasNormals,
    int VertexByteOffset,
    int NormalByteOffset,
    int IndexByteOffset);

public sealed record BimInstanceDto(
    long ElementId,
    long GeometryId,
    long? MaterialId,
    string? ColorHexOverride,
    float AlphaOverride,
    float[]? MatrixYup);

public sealed record BimElementDto(
    long Id,
    long? ParentId,
    string Kind,
    string Name,
    string? Category,
    string? TypeName,
    string? SourceId,
    string? IfcGuid,
    long? LevelId,
    string SectorId,
    IReadOnlyList<long> PropertySetIds,
    bool HasGeometry);

public sealed record BimDiagnosticDto(
    string Severity,
    string Code,
    string Message,
    string? SourceId);

public sealed record BimScenePayload(
    BimModelSummary Summary,
    string BuffersUrl,
    IReadOnlyList<BimMaterialDto> Materials,
    IReadOnlyList<BimGeometryChunkDto> Geometries,
    IReadOnlyList<BimInstanceDto> Instances,
    IReadOnlyList<BimElementDto> Elements,
    IReadOnlyList<BimPropertySetDto> PropertySets,
    IReadOnlyList<BimDiagnosticDto> Diagnostics);
