using System.Globalization;
using BimViewer.Web.Models;
using IfcIO.Scene;
using IOScene;
using NwcIO.Scene;

namespace BimViewer.Web.Services;

public sealed class BimSceneAdapter
{
    public ConvertedBimModel ConvertFromFile(string id, string originalFileName, string storedFilePath)
    {
        var ext = Path.GetExtension(originalFileName).ToLowerInvariant();
        SceneDocument scene;
        IReadOnlyList<SceneDiagnostic> diagnostics;
        string formatLabel;

        switch (ext)
        {
            case ".ifc":
            case ".ifczip":
            {
                var result = IfcSceneReader.Read(storedFilePath, new IfcSceneOptions
                {
                    ModelKey = originalFileName,
                    IncludeSpaces = false
                });
                scene = result.Document;
                diagnostics = result.Diagnostics;
                formatLabel = ext == ".ifczip" ? "IFCZIP" : "IFC";
                break;
            }
            case ".nwc":
            case ".nwd":
            case ".nwf":
            {
                var result = NwcSceneReader.Read(storedFilePath, new NwcSceneOptions
                {
                    ModelKey = originalFileName
                });
                scene = result.Document;
                diagnostics = result.Diagnostics;
                formatLabel = ext.TrimStart('.').ToUpperInvariant();
                break;
            }
            default:
                throw new NotSupportedException(
                    $"Formato '{ext}' não suportado. Envie um arquivo .ifc, .ifczip, .nwc ou .nwd.");
        }

        return BuildPayload(id, originalFileName, formatLabel, scene, diagnostics);
    }

    public ConvertedBimModel BuildPayload(
        string id,
        string fileName,
        string formatLabel,
        SceneDocument scene,
        IReadOnlyList<SceneDiagnostic> sourceDiagnostics)
    {
        var rawBounds = scene.ComputeBounds();
        var offsetX = rawBounds.IsEmpty ? 0.0 : rawBounds.Center.X;
        var offsetY = rawBounds.IsEmpty ? 0.0 : rawBounds.Center.Y;
        var offsetZ = (!rawBounds.IsEmpty && (Math.Abs(rawBounds.Min.Z) > 200.0 || Math.Abs(rawBounds.Max.Z) > 500.0))
            ? Math.Floor(rawBounds.Min.Z)
            : 0.0;

        var elementLookup = scene.Elements.ToDictionary(e => e.Id);
        var psetLookup = scene.PropertySets.ToDictionary(p => p.Id);
        var geometryLookup = scene.Geometries.ToDictionary(g => g.Id);

        // Determine which geometries are actually placed by instances and supported
        var usedGeometryIds = scene.Instances
            .Select(i => i.GeometryId)
            .Distinct()
            .Where(gid => geometryLookup.TryGetValue(gid, out var g)
                && g.Vertices.Count > 0
                && g.Topology is SceneTopology.Triangles or SceneTopology.Lines)
            .ToHashSet();

        var geometryArray = usedGeometryIds.ToArray();
        var geomCount = geometryArray.Length;
        var prepared = new PreparedGeometryChunk[geomCount];
        var geometryChunks = new List<BimGeometryChunkDto>(geomCount);
        var geometryCentroids = new Dictionary<long, IOScene.Vector3d>(geomCount);
        var vertexByteOffsets = new int[geomCount];
        var normalByteOffsets = new int[geomCount];
        var indexByteOffsets = new int[geomCount];

        // Deterministic single-thread pass per file: no intra-file Parallel.For splitting
        var cursorBytes = 0;
        for (var i = 0; i < geomCount; i++)
        {
            var gid = geometryArray[i];
            var geom = geometryLookup[gid];
            var vertices = geom.Vertices;
            var vCount = vertices.Count;

            double sumX = 0, sumY = 0, sumZ = 0;
            for (var vIdx = 0; vIdx < vCount; vIdx++)
            {
                var v = vertices[vIdx];
                sumX += v.X;
                sumY += v.Y;
                sumZ += v.Z;
            }
            var cx = sumX / vCount;
            var cy = sumY / vCount;
            var cz = sumZ / vCount;

            var vertsYup = GC.AllocateUninitializedArray<float>(vCount * 3);
            for (var vIdx = 0; vIdx < vCount; vIdx++)
            {
                var v = vertices[vIdx];
                var baseIdx = vIdx * 3;
                // Z-up -> Y-up right-handed rotation Rx(-90 deg): (x, y, z) -> (x, z, -y)
                vertsYup[baseIdx] = (float)(v.X - cx);
                vertsYup[baseIdx + 1] = (float)(v.Z - cz);
                vertsYup[baseIdx + 2] = (float)(-(v.Y - cy));
            }

            var hasNormals = geom.Normals is not null && geom.Normals.Count == vCount;
            float[]? normsYup = null;
            if (hasNormals)
            {
                var normals = geom.Normals!;
                normsYup = GC.AllocateUninitializedArray<float>(vCount * 3);
                for (var vIdx = 0; vIdx < vCount; vIdx++)
                {
                    var n = normals[vIdx];
                    var baseIdx = vIdx * 3;
                    normsYup[baseIdx] = (float)n.X;
                    normsYup[baseIdx + 1] = (float)n.Z;
                    normsYup[baseIdx + 2] = (float)(-n.Y);
                }
            }

            var validIndices = BuildValidatedIndices(geom);
            uint[]? idxArr = validIndices.Count > 0 ? new uint[validIndices.Count] : null;
            if (idxArr is not null)
            {
                for (var k = 0; k < validIndices.Count; k++)
                    idxArr[k] = (uint)validIndices[k];
            }

            var centroid = new IOScene.Vector3d(cx, cy, cz);
            geometryCentroids[gid] = centroid;

            vertexByteOffsets[i] = cursorBytes;
            cursorBytes = checked(cursorBytes + vertsYup.Length * sizeof(float));

            if (normsYup is not null)
            {
                normalByteOffsets[i] = cursorBytes;
                cursorBytes = checked(cursorBytes + normsYup.Length * sizeof(float));
            }
            else
            {
                normalByteOffsets[i] = -1;
            }

            if (idxArr is not null)
            {
                indexByteOffsets[i] = cursorBytes;
                cursorBytes = checked(cursorBytes + idxArr.Length * sizeof(uint));
            }
            else
            {
                indexByteOffsets[i] = -1;
            }

            var topology = geom.Topology == SceneTopology.Lines ? "lines" : "triangles";
            prepared[i] = new PreparedGeometryChunk(
                Id: gid,
                Topology: topology,
                VertexCount: vCount,
                IndexCount: validIndices.Count,
                HasNormals: hasNormals,
                Centroid: centroid,
                VertsYup: vertsYup,
                NormsYup: normsYup,
                Indices: idxArr);

            geometryChunks.Add(new BimGeometryChunkDto(
                Id: gid,
                Topology: topology,
                VertexCount: vCount,
                IndexCount: validIndices.Count,
                HasNormals: hasNormals,
                VertexByteOffset: vertexByteOffsets[i],
                NormalByteOffset: normalByteOffsets[i],
                IndexByteOffset: indexByteOffsets[i]));
        }

        // Sequential single-allocation buffer assembly for this file
        var buffers = cursorBytes > 0 ? GC.AllocateUninitializedArray<byte>(cursorBytes) : Array.Empty<byte>();
        if (buffers.Length > 0)
        {
            for (var i = 0; i < geomCount; i++)
            {
                var p = prepared[i];
                WriteFloatsLittleEndian(p.VertsYup, buffers.AsSpan(vertexByteOffsets[i], p.VertsYup.Length * 4));
                if (p.NormsYup is not null)
                {
                    WriteFloatsLittleEndian(p.NormsYup, buffers.AsSpan(normalByteOffsets[i], p.NormsYup.Length * 4));
                }
                if (p.Indices is not null)
                {
                    WriteUintsLittleEndian(p.Indices, buffers.AsSpan(indexByteOffsets[i], p.Indices.Length * 4));
                }
            }
        }

        var elementsList = scene.Elements;
        var elementSectorMap = new Dictionary<long, string>(elementsList.Count);
        for (var i = 0; i < elementsList.Count; i++)
        {
            var el = elementsList[i];
            elementSectorMap[el.Id] = SectorClassifier.Classify(el, elementLookup, psetLookup);
        }

        var elementHasGeometry = new HashSet<long>();
        var instancesDto = new List<BimInstanceDto>(scene.Instances.Count);
        var sectorInstanceCounts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        var totalTriangles = 0;

        foreach (var inst in scene.Instances)
        {
            if (!geometryCentroids.TryGetValue(inst.GeometryId, out var geomCenter))
                continue;

            var geom = geometryLookup[inst.GeometryId];
            elementHasGeometry.Add(inst.ElementId);

            if (geom.Topology == IOScene.SceneTopology.Triangles)
            {
                totalTriangles += geom.Indices.Count > 0
                    ? geom.Indices.Count / 3
                    : geom.Vertices.Count / 3;
            }

            var sec = elementSectorMap.GetValueOrDefault(inst.ElementId, "outros");
            sectorInstanceCounts[sec] = sectorInstanceCounts.GetValueOrDefault(sec) + 1;

            var t = inst.Transform ?? IOScene.Transform3d.Identity;
            var worldCenter = t.Apply(geomCenter);
            var rebasedT = new IOScene.Vector3d(
                worldCenter.X - offsetX,
                worldCenter.Y - offsetY,
                worldCenter.Z - offsetZ);

            var matrixYup = BuildYupMatrixOrNull(t, rebasedT);
            var colorOverrideHex = inst.Color.HasValue ? inst.Color.Value.ToHex() : null;
            var alphaOverride = inst.Color.HasValue ? (float)inst.Color.Value.Af : 1.0f;

            instancesDto.Add(new BimInstanceDto(
                ElementId: inst.ElementId,
                GeometryId: inst.GeometryId,
                MaterialId: inst.MaterialId,
                ColorHexOverride: colorOverrideHex,
                AlphaOverride: alphaOverride,
                MatrixYup: matrixYup));
        }

        var sectorElementCounts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        var elementsDto = new List<BimElementDto>(scene.Elements.Count);
        foreach (var el in scene.Elements)
        {
            var hasGeom = elementHasGeometry.Contains(el.Id);
            var sectorId = elementSectorMap[el.Id];

            if (hasGeom || el.Kind == SceneNodeKind.Element)
            {
                sectorElementCounts[sectorId] = sectorElementCounts.GetValueOrDefault(sectorId) + 1;
            }

            elementsDto.Add(new BimElementDto(
                Id: el.Id,
                ParentId: el.ParentId,
                Kind: el.Kind.ToString(),
                Name: string.IsNullOrWhiteSpace(el.Name) ? $"Elemento #{el.Id}" : el.Name,
                Category: el.Category,
                TypeName: el.TypeName,
                SourceId: el.SourceId,
                IfcGuid: el.IfcGuid,
                LevelId: el.LevelId,
                SectorId: sectorId,
                PropertySetIds: el.PropertySetIds.Select(pid => (long)pid).ToList(),
                HasGeometry: hasGeom));
        }

        var sectorsDto = SectorCatalog.All
            .Where(s => sectorElementCounts.GetValueOrDefault(s.Id) > 0
                     || sectorInstanceCounts.GetValueOrDefault(s.Id) > 0)
            .OrderBy(s => s.SortOrder)
            .Select(s => new SectorCountDto(
                Id: s.Id,
                Name: s.Name,
                Description: s.Description,
                ColorHex: s.ColorHex,
                ElementCount: sectorElementCounts.GetValueOrDefault(s.Id),
                InstanceCount: sectorInstanceCounts.GetValueOrDefault(s.Id)))
            .ToList();

        var materialsDto = scene.Materials.Select(m => new BimMaterialDto(
            Id: m.Id,
            Name: string.IsNullOrWhiteSpace(m.Name) ? $"Material #{m.Id}" : m.Name,
            ColorHex: m.Color.ToHex(),
            Alpha: (float)m.Color.Af,
            Roughness: (float)m.Roughness,
            Metalness: (float)m.Metalness)).ToList();

        var propertySetsDto = scene.PropertySets.Select(ps => new BimPropertySetDto(
            Id: ps.Id,
            Name: string.IsNullOrWhiteSpace(ps.Name) ? $"Propriedades #{ps.Id}" : ps.Name,
            Properties: ps.Properties.Select(p => new BimPropertyDto(
                Name: p.Name,
                Value: p.Value.Text,
                Unit: p.Value.Unit)).ToList())).ToList();

        var levelsDto = scene.Levels
            .OrderBy(l => l.Elevation ?? 0)
            .Select(l => new BimLevelDto(
                Id: l.Id,
                Name: string.IsNullOrWhiteSpace(l.Name) ? $"Pavimento #{l.Id}" : l.Name,
                Elevation: (l.Elevation ?? 0.0) - offsetZ))
            .ToList();

        // Bounds in Y-up Three.js coordinates (rebased)
        var boundsDto = rawBounds.IsEmpty
            ? new BimBoundsDto(-5, 0, -5, 5, 5, 5, 0, 0, 0)
            : new BimBoundsDto(
                MinX: rawBounds.Min.X - offsetX,
                MinY: rawBounds.Min.Z - offsetZ,
                MinZ: -(rawBounds.Max.Y - offsetY),
                MaxX: rawBounds.Max.X - offsetX,
                MaxY: rawBounds.Max.Z - offsetZ,
                MaxZ: -(rawBounds.Min.Y - offsetY),
                OriginOffsetX: offsetX,
                OriginOffsetY: offsetY,
                OriginOffsetZ: offsetZ);

        var primaryModel = scene.Models.FirstOrDefault();

        var summary = new BimModelSummary(
            Id: id,
            FileName: fileName,
            Format: formatLabel,
            Title: string.IsNullOrWhiteSpace(scene.Title) ? Path.GetFileNameWithoutExtension(fileName) : scene.Title,
            Application: primaryModel?.Application,
            Author: primaryModel?.Author,
            SourceLengthUnit: primaryModel?.SourceLengthUnit,
            UploadedAt: DateTimeOffset.UtcNow,
            ElementCount: elementsDto.Count,
            ElementsWithGeometry: elementHasGeometry.Count,
            GeometryCount: geometryChunks.Count,
            InstanceCount: instancesDto.Count,
            TriangleCount: totalTriangles,
            Bounds: boundsDto,
            Sectors: sectorsDto,
            Levels: levelsDto);

        var validationIssues = scene.Validate();
        var diagnosticsDto = sourceDiagnostics
            .Concat(validationIssues)
            .Take(100)
            .Select(d => new BimDiagnosticDto(
                Severity: d.Severity.ToString(),
                Code: d.Code,
                Message: d.Message,
                SourceId: d.SourceId))
            .ToList();

        var payload = new BimScenePayload(
            Summary: summary,
            BuffersUrl: $"/api/models/{id}/buffers.bin",
            Materials: materialsDto,
            Geometries: geometryChunks,
            Instances: instancesDto,
            Elements: elementsDto,
            PropertySets: propertySetsDto,
            Diagnostics: diagnosticsDto);

        var sceneJsonBytes = System.Text.Json.JsonSerializer.SerializeToUtf8Bytes(payload, BimSceneJson.Options);
        return new ConvertedBimModel(payload, buffers, sceneJsonBytes);
    }

    [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.AggressiveInlining)]
    private static void WriteFloatsLittleEndian(float[] src, Span<byte> dest)
    {
        if (BitConverter.IsLittleEndian)
        {
            System.Runtime.InteropServices.MemoryMarshal.AsBytes(src.AsSpan()).CopyTo(dest);
            return;
        }
        for (var i = 0; i < src.Length; i++)
            System.Buffers.Binary.BinaryPrimitives.WriteSingleLittleEndian(dest.Slice(i * 4, 4), src[i]);
    }

    [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.AggressiveInlining)]
    private static void WriteUintsLittleEndian(uint[] src, Span<byte> dest)
    {
        if (BitConverter.IsLittleEndian)
        {
            System.Runtime.InteropServices.MemoryMarshal.AsBytes(src.AsSpan()).CopyTo(dest);
            return;
        }
        for (var i = 0; i < src.Length; i++)
            System.Buffers.Binary.BinaryPrimitives.WriteUInt32LittleEndian(dest.Slice(i * 4, 4), src[i]);
    }

    private static List<int> BuildValidatedIndices(SceneGeometry geom)
    {
        if (geom.Indices.Count == 0)
            return [];

        var maxVert = geom.Vertices.Count;
        var step = geom.Topology == SceneTopology.Lines ? 2 : 3;
        var usableCount = (geom.Indices.Count / step) * step;
        var result = new List<int>(usableCount);

        for (var i = 0; i < usableCount; i += step)
        {
            var valid = true;
            for (var k = 0; k < step; k++)
            {
                var idx = geom.Indices[i + k];
                if (idx < 0 || idx >= maxVert)
                {
                    valid = false;
                    break;
                }
            }
            if (valid)
            {
                for (var k = 0; k < step; k++)
                    result.Add(geom.Indices[i + k]);
            }
        }
        return result;
    }

    private static float[]? BuildYupMatrixOrNull(Transform3d t, Vector3d rebasedTranslation)
    {
        // Z-up (x, y, z) -> Y-up (x, z, -y)
        // col 0 = R(XAxis), col 1 = R(ZAxis), col 2 = -R(YAxis), col 3 = R(Translation)
        var m = new float[16]
        {
            (float)t.XAxis.X, (float)t.XAxis.Z, (float)(-t.XAxis.Y), 0f,
            (float)t.ZAxis.X, (float)t.ZAxis.Z, (float)(-t.ZAxis.Y), 0f,
            (float)(-t.YAxis.X), (float)(-t.YAxis.Z), (float)t.YAxis.Y, 0f,
            (float)rebasedTranslation.X, (float)rebasedTranslation.Z, (float)(-rebasedTranslation.Y), 1f
        };

        var isIdentity =
            MathF.Abs(m[0] - 1f) < 1e-6f && MathF.Abs(m[1]) < 1e-6f && MathF.Abs(m[2]) < 1e-6f &&
            MathF.Abs(m[4]) < 1e-6f && MathF.Abs(m[5] - 1f) < 1e-6f && MathF.Abs(m[6]) < 1e-6f &&
            MathF.Abs(m[8]) < 1e-6f && MathF.Abs(m[9]) < 1e-6f && MathF.Abs(m[10] - 1f) < 1e-6f &&
            MathF.Abs(m[12]) < 1e-6f && MathF.Abs(m[13]) < 1e-6f && MathF.Abs(m[14]) < 1e-6f;

        return isIdentity ? null : m;
    }
}

public sealed record ConvertedBimModel(BimScenePayload Payload, byte[] Buffers, byte[]? SceneJsonBytes = null);

file static class BimSceneJson
{
    public static readonly System.Text.Json.JsonSerializerOptions Options =
        new(System.Text.Json.JsonSerializerDefaults.Web);
}

file readonly record struct PreparedGeometryChunk(
    long Id,
    string Topology,
    int VertexCount,
    int IndexCount,
    bool HasNormals,
    IOScene.Vector3d Centroid,
    float[] VertsYup,
    float[]? NormsYup,
    uint[]? Indices);
