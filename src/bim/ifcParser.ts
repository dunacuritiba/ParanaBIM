import { unzipSync } from 'fflate';
import * as WebIFC from 'web-ifc';
import { extractCreaseEdges } from './clipMath';
import { SECTOR_BY_ID, classifySector } from './sectors';
import type {
  BimBounds,
  BimElement,
  BimLevel,
  BimModelSummary,
  BimPropertyItem,
  BimPropertySet,
  BimTriRange,
  ParsedBimScene,
  SectorId,
  SectorStat,
  WorkerBatchChunk
} from '../types/bim';

export interface ParseIfcOptions {
  blockId: string;
  fileName: string;
  fileSizeBytes: number;
  buffer: ArrayBuffer;
  isDemo?: boolean;
  wasmBaseUrl?: string;
  onProgress?: (percent: number, stage: string) => void;
}

interface RawGeomData {
  pos: Float32Array;
  norm: Float32Array;
  idx: Uint32Array;
}

interface PlacedItem {
  elementId: number;
  geometryExpressID: number;
  m: number[]; // length 16 column-major
  r: number;
  g: number;
  b: number;
  alpha: number;
}

interface MergeItem {
  elementId: number;
  geometryExpressID: number;
  m: number[];
  cr: number;
  cg: number;
  cb: number;
  vCount: number;
  tCount: number;
}

interface MergeBucket {
  key: string;
  sectorId: SectorId;
  alphaBucket: number;
  roughness: number;
  metalness: number;
  defaultBaseColor: string;
  items: MergeItem[];
}

const MAX_MERGED_VERTS_PER_CHUNK = 300_000;
const MAX_EDGE_TRIANGLES_PER_CHUNK = 180_000;
const CREASE_COS_THRESHOLD = Math.cos((28 * Math.PI) / 180);

let sharedApiPromise: Promise<WebIFC.IfcAPI> | null = null;
let sharedWasmKey = '';

async function getIfcApi(wasmBaseUrl?: string): Promise<WebIFC.IfcAPI> {
  const key = wasmBaseUrl || '';
  if (!sharedApiPromise || sharedWasmKey !== key) {
    sharedWasmKey = key;
    sharedApiPromise = (async () => {
      const api = new WebIFC.IfcAPI();
      if (wasmBaseUrl) {
        api.SetWasmPath(wasmBaseUrl, true);
      }
      await api.Init(undefined, true);
      return api;
    })();
  }
  return sharedApiPromise;
}

function readStepString(val: unknown): string {
  if (val == null) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if ('value' in obj) return readStepString(obj.value);
  }
  return '';
}

function readStepNumber(val: unknown): number | null {
  if (val == null) return null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if ('value' in obj) return readStepNumber(obj.value);
  }
  return null;
}

function readRefId(val: unknown): number | null {
  if (val == null) return null;
  if (typeof val === 'number') return val > 0 ? val : null;
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (typeof obj.value === 'number') return obj.value > 0 ? obj.value : null;
  }
  return null;
}

function rgbFloatToHex(r: number, g: number, b: number): string {
  const toByte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  return (
    '#' +
    [toByte(r), toByte(g), toByte(b)]
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('')
  );
}

function defaultMaterialParams(sectorId: SectorId): { roughness: number; metalness: number } {
  switch (sectorId) {
    case 'estrutura':
    case 'hidraulica':
    case 'climatizacao':
      return { roughness: 0.45, metalness: 0.16 };
    case 'esquadrias':
      return { roughness: 0.2, metalness: 0.25 };
    case 'eletrica':
      return { roughness: 0.38, metalness: 0.35 };
    default:
      return { roughness: 0.72, metalness: 0.04 };
  }
}

function extractLinearUnitScale(api: WebIFC.IfcAPI, modelID: number): number {
  try {
    const unitAssignIds = api.GetLineIDsWithType(modelID, WebIFC.IFCUNITASSIGNMENT);
    for (let i = 0; i < unitAssignIds.size(); i++) {
      const assign = api.GetLine(modelID, unitAssignIds.get(i), false);
      const units = Array.isArray(assign?.Units) ? assign.Units : [];
      for (const uRef of units) {
        const uId = readRefId(uRef);
        if (!uId) continue;
        const unit = api.GetLine(modelID, uId, false);
        if (!unit) continue;
        const unitType = readStepString(unit.UnitType).toUpperCase();
        if (unitType !== 'LENGTHUNIT') continue;
        const prefix = readStepString(unit.Prefix).toUpperCase();
        const name = readStepString(unit.Name).toUpperCase();
        if (prefix === 'MILLI') return 0.001;
        if (prefix === 'CENTI') return 0.01;
        if (prefix === 'DECI') return 0.1;
        if (prefix === 'KILO') return 1000;
        if (name === 'METRE' || name === 'METER') return 1.0;
        if (name.includes('FOOT') || name.includes('FEET')) return 0.3048;
        if (name.includes('INCH')) return 0.0254;
      }
    }
  } catch {
    // Fallback to meters if unit assignment cannot be decoded
  }
  return 1.0;
}

function computeNormalMatrix3AndDet(e: number[]): { det: number; nm: number[] } {
  const n11 = e[0], n12 = e[4], n13 = e[8];
  const n21 = e[1], n22 = e[5], n23 = e[9];
  const n31 = e[2], n32 = e[6], n33 = e[10];

  const t11 = n33 * n22 - n32 * n23;
  const t12 = n32 * n13 - n33 * n12;
  const t13 = n23 * n12 - n22 * n13;

  const det = n11 * t11 + n21 * t12 + n31 * t13;
  if (Math.abs(det) < 1e-12) {
    return { det, nm: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
  }

  const invDet = 1.0 / det;
  return {
    det,
    nm: [
      t11 * invDet,
      (n31 * n23 - n33 * n21) * invDet,
      (n32 * n21 - n31 * n22) * invDet,
      t12 * invDet,
      (n33 * n11 - n31 * n13) * invDet,
      (n31 * n12 - n32 * n11) * invDet,
      t13 * invDet,
      (n21 * n13 - n23 * n11) * invDet,
      (n22 * n11 - n21 * n12) * invDet
    ]
  };
}

function mergeBucketChunk(
  bucket: MergeBucket,
  items: MergeItem[],
  geomCache: ReadonlyMap<number, RawGeomData>,
  totalVerts: number,
  totalTris: number,
  shiftX: number,
  shiftY: number,
  shiftZ: number
): WorkerBatchChunk {
  const posOut = new Float32Array(totalVerts * 3);
  const normOut = new Float32Array(totalVerts * 3);
  const colOut = new Float32Array(totalVerts * 3);
  const idxOut = new Uint32Array(totalTris * 3);

  const triRanges: BimTriRange[] = [];
  const elIdxEntries: Array<[number, number, number]> = [];
  const elBoxAccum = new Map<number, [number, number, number, number, number, number]>();

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  let vCursor = 0;
  let iCursor = 0;
  let tCursor = 0;

  for (let itemIdx = 0; itemIdx < items.length; itemIdx++) {
    const item = items[itemIdx];
    const g = geomCache.get(item.geometryExpressID);
    if (!g) continue;

    const posSrc = g.pos;
    const normSrc = g.norm;
    const idxSrc = g.idx;
    const vCount = posSrc.length / 3;
    const tCount = Math.floor(idxSrc.length / 3);
    const e = item.m;
    const { det, nm } = computeNormalMatrix3AndDet(e);
    const detNeg = det < 0;

    const e0 = e[0], e1 = e[1], e2 = e[2];
    const e4 = e[4], e5 = e[5], e6 = e[6];
    const e8 = e[8], e9 = e[9], e10 = e[10];
    const e12 = e[12] + shiftX;
    const e13 = e[13] + shiftY;
    const e14 = e[14] + shiftZ;

    const n0 = nm[0], n1 = nm[1], n2 = nm[2];
    const n3 = nm[3], n4 = nm[4], n5 = nm[5];
    const n6 = nm[6], n7 = nm[7], n8 = nm[8];

    let eb = elBoxAccum.get(item.elementId);
    if (!eb) {
      eb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      elBoxAccum.set(item.elementId, eb);
    }

    for (let i = 0; i < vCount; i++) {
      const si = i * 3;
      const di = (vCursor + i) * 3;
      const px = posSrc[si], py = posSrc[si + 1], pz = posSrc[si + 2];

      const ox = e0 * px + e4 * py + e8 * pz + e12;
      const oy = e1 * px + e5 * py + e9 * pz + e13;
      const oz = e2 * px + e6 * py + e10 * pz + e14;

      posOut[di] = ox;
      posOut[di + 1] = oy;
      posOut[di + 2] = oz;

      if (ox < minX) minX = ox; if (ox > maxX) maxX = ox;
      if (oy < minY) minY = oy; if (oy > maxY) maxY = oy;
      if (oz < minZ) minZ = oz; if (oz > maxZ) maxZ = oz;

      if (ox < eb[0]) eb[0] = ox;
      if (oy < eb[1]) eb[1] = oy;
      if (oz < eb[2]) eb[2] = oz;
      if (ox > eb[3]) eb[3] = ox;
      if (oy > eb[4]) eb[4] = oy;
      if (oz > eb[5]) eb[5] = oz;

      const nx = normSrc[si], ny = normSrc[si + 1], nz = normSrc[si + 2];
      let tx = n0 * nx + n3 * ny + n6 * nz;
      let ty = n1 * nx + n4 * ny + n7 * nz;
      let tz = n2 * nx + n5 * ny + n8 * nz;
      const len = Math.hypot(tx, ty, tz);
      if (len > 1e-8) {
        tx /= len;
        ty /= len;
        tz /= len;
      } else {
        tx = 0;
        ty = 1;
        tz = 0;
      }
      normOut[di] = tx;
      normOut[di + 1] = ty;
      normOut[di + 2] = tz;

      colOut[di] = item.cr;
      colOut[di + 1] = item.cg;
      colOut[di + 2] = item.cb;
    }

    const startTri = tCursor;
    const startIdx = iCursor;
    for (let t = 0; t < tCount; t++) {
      const s = t * 3;
      const d = iCursor + s;
      const a = vCursor + idxSrc[s];
      const bIdx = vCursor + idxSrc[s + 1];
      const cIdx = vCursor + idxSrc[s + 2];
      idxOut[d] = a;
      if (detNeg) {
        idxOut[d + 1] = cIdx;
        idxOut[d + 2] = bIdx;
      } else {
        idxOut[d + 1] = bIdx;
        idxOut[d + 2] = cIdx;
      }
    }

    const countIdx = tCount * 3;
    if (triRanges.length > 0 && triRanges[triRanges.length - 1].elementId === item.elementId) {
      triRanges[triRanges.length - 1].endTri = startTri + tCount;
    } else {
      triRanges.push({ startTri, endTri: startTri + tCount, elementId: item.elementId });
    }
    elIdxEntries.push([item.elementId, startIdx, countIdx]);

    vCursor += vCount;
    iCursor += countIdx;
    tCursor += tCount;
  }

  let sx = 0, sy = 0, sz = 0, maxRadiusSq = 0;
  if (minX !== Infinity) {
    sx = (minX + maxX) * 0.5;
    sy = (minY + maxY) * 0.5;
    sz = (minZ + maxZ) * 0.5;
    for (let i = 0; i < posOut.length; i += 3) {
      const dx = posOut[i] - sx;
      const dy = posOut[i + 1] - sy;
      const dz = posOut[i + 2] - sz;
      const rSq = dx * dx + dy * dy + dz * dz;
      if (rSq > maxRadiusSq) maxRadiusSq = rSq;
    }
  } else {
    minX = minY = minZ = maxX = maxY = maxZ = 0;
  }

  const edgePositions =
    totalTris > 0 && totalTris <= MAX_EDGE_TRIANGLES_PER_CHUNK
      ? extractCreaseEdges(posOut, idxOut, CREASE_COS_THRESHOLD)
      : null;

  return {
    sectorId: bucket.sectorId,
    alphaBucket: bucket.alphaBucket,
    roughness: bucket.roughness,
    metalness: bucket.metalness,
    defaultBaseColor: bucket.defaultBaseColor,
    positions: posOut,
    normals: normOut,
    colors: colOut,
    indices: idxOut,
    edgePositions,
    triRanges,
    elIdxEntries,
    elBoundsEntries: Array.from(elBoxAccum.entries()),
    boxMin: [minX, minY, minZ],
    boxMax: [maxX, maxY, maxZ],
    sphereCenter: [sx, sy, sz],
    sphereRadius: Math.sqrt(maxRadiusSq)
  };
}

export async function parseIfcBuffer(options: ParseIfcOptions): Promise<ParsedBimScene> {
  const { blockId, fileName, fileSizeBytes, buffer, isDemo, wasmBaseUrl, onProgress } = options;
  const lowerName = fileName.toLowerCase();

  if (lowerName.endsWith('.nwc') || lowerName.endsWith('.nwd') || lowerName.endsWith('.nwf')) {
    throw new Error(
      `Arquivos proprietários Navisworks (${fileName}) não possuem parser direto em navegador sem backend .NET. Exporte do Revit/Navisworks para .IFC ou .IFCZIP e carregue aqui.`
    );
  }
  if (!lowerName.endsWith('.ifc') && !lowerName.endsWith('.ifczip')) {
    throw new Error(`Formato inválido (${fileName}). Envie arquivos .ifc ou .ifczip.`);
  }

  onProgress?.(6, 'Preparando runtime Web-IFC...');
  const api = await getIfcApi(wasmBaseUrl);

  let format: BimModelSummary['format'] = isDemo ? 'DEMO' : 'IFC';
  let modelID = -1;
  {
    let ifcBytes: Uint8Array | null = null;
    if (lowerName.endsWith('.ifczip')) {
      format = 'IFCZIP';
      onProgress?.(12, 'Descompactando pacote .ifczip...');
      let entries: Record<string, Uint8Array> | null = unzipSync(new Uint8Array(buffer));
      const ifcKey = Object.keys(entries).find((k) => k.toLowerCase().endsWith('.ifc'));
      if (!ifcKey) {
        entries = null;
        throw new Error(`O arquivo comprimido "${fileName}" não contém nenhum arquivo .ifc.`);
      }
      ifcBytes = entries[ifcKey];
      entries = null;
    } else {
      ifcBytes = new Uint8Array(buffer);
    }

    onProgress?.(18, 'Lendo schema STEP e geometria IFC...');
    modelID = api.OpenModel(ifcBytes, {
      COORDINATE_TO_ORIGIN: false,
      CIRCLE_SEGMENTS: 12
    });
    // Libera imediatamente os bytes brutos do IFC após ingestão para memória WASM
    ifcBytes = null;
  }
  (options as { buffer?: ArrayBuffer }).buffer = undefined;

  if (modelID < 0) {
    throw new Error(`Não foi possível abrir "${fileName}" como arquivo IFC válido.`);
  }

  const warnings: string[] = [];
  let modelClosed = false;

  const closeModelOnce = () => {
    if (modelClosed) return;
    modelClosed = true;
    try {
      api.CloseModel(modelID);
    } catch {
      // Ignore cleanup errors
    }
  };

  try {
    const unitScale = extractLinearUnitScale(api, modelID);

    // 1. Stream all meshes cleanly once, caching unique geometryExpressIDs and tracking raw Y-up bounds
    const geomCache = new Map<number, RawGeomData>();
    const placedItemsByEl = new Map<number, PlacedItem[]>();

    let rawMinX = Infinity, rawMinY = Infinity, rawMinZ = Infinity;
    let rawMaxX = -Infinity, rawMaxY = -Infinity, rawMaxZ = -Infinity;
    let rawTotalTriangles = 0;

    api.StreamAllMeshes(modelID, (flatMesh, index, total) => {
      if (index % 120 === 0 && total > 0) {
        const pct = 20 + Math.round((index / total) * 32);
        onProgress?.(pct, `Tesselando geometria IFC (${index}/${total})...`);
      }

      const geoms = flatMesh.geometries;
      const count = geoms.size();
      if (count === 0) return;

      const list: PlacedItem[] = [];
      for (let i = 0; i < count; i++) {
        const pg = geoms.get(i);
        const gid = pg.geometryExpressID;
        let gData = geomCache.get(gid);
        if (!gData) {
          const ifcGeom = api.GetGeometry(modelID, gid);
          const vFlat = api.GetVertexArray(ifcGeom.GetVertexData(), ifcGeom.GetVertexDataSize());
          const idxArr = api.GetIndexArray(ifcGeom.GetIndexData(), ifcGeom.GetIndexDataSize());
          const vCount = Math.floor(vFlat.length / 6);
          const pos = new Float32Array(vCount * 3);
          const norm = new Float32Array(vCount * 3);
          for (let k = 0; k < vCount; k++) {
            const s = k * 6;
            const d = k * 3;
            pos[d] = vFlat[s];
            pos[d + 1] = vFlat[s + 1];
            pos[d + 2] = vFlat[s + 2];
            norm[d] = vFlat[s + 3];
            norm[d + 1] = vFlat[s + 4];
            norm[d + 2] = vFlat[s + 5];
          }
          const idx = new Uint32Array(idxArr);
          ifcGeom.delete();
          if (pos.length === 0 || idx.length < 3) continue;
          gData = { pos, norm, idx };
          geomCache.set(gid, gData);
        }

        const m = Array.from(pg.flatTransformation);
        const pos = gData.pos;
        const e0 = m[0], e1 = m[1], e2 = m[2];
        const e4 = m[4], e5 = m[5], e6 = m[6];
        const e8 = m[8], e9 = m[9], e10 = m[10];
        const e12 = m[12], e13 = m[13], e14 = m[14];
        for (let k = 0; k < pos.length; k += 3) {
          const px = pos[k], py = pos[k + 1], pz = pos[k + 2];
          const wx = e0 * px + e4 * py + e8 * pz + e12;
          const wy = e1 * px + e5 * py + e9 * pz + e13;
          const wz = e2 * px + e6 * py + e10 * pz + e14;
          if (wx < rawMinX) rawMinX = wx; if (wx > rawMaxX) rawMaxX = wx;
          if (wy < rawMinY) rawMinY = wy; if (wy > rawMaxY) rawMaxY = wy;
          if (wz < rawMinZ) rawMinZ = wz; if (wz > rawMaxZ) rawMaxZ = wz;
        }

        const col = pg.color;
        const hasValidColor = Number.isFinite(col?.x) && Number.isFinite(col?.y) && Number.isFinite(col?.z);
        list.push({
          elementId: flatMesh.expressID,
          geometryExpressID: gid,
          m,
          r: hasValidColor ? col.x : 0.65,
          g: hasValidColor ? col.y : 0.70,
          b: hasValidColor ? col.z : 0.77,
          alpha: hasValidColor && Number.isFinite(col.w) ? Math.max(0.05, Math.min(1, col.w)) : 1
        });
        rawTotalTriangles += Math.floor(gData.idx.length / 3);
      }

      if (list.length > 0) {
        const existing = placedItemsByEl.get(flatMesh.expressID);
        if (existing) {
          existing.push(...list);
        } else {
          placedItemsByEl.set(flatMesh.expressID, list);
        }
      }
    });

    onProgress?.(55, 'Extraindo pavimentos, propriedades e setores...');

    const originOffsetX = rawMinX === Infinity ? 0 : (rawMinX + rawMaxX) * 0.5;
    const originOffsetY = rawMinX === Infinity ? 0 : -((rawMinZ + rawMaxZ) * 0.5); // BIM Y (North)
    const originOffsetZ =
      rawMinX !== Infinity && (Math.abs(rawMinY) > 200 || Math.abs(rawMaxY) > 500)
        ? Math.floor(rawMinY)
        : 0; // BIM Z (Altitude)

    const shiftX = -originOffsetX;
    const shiftY = -originOffsetZ;
    const shiftZ = originOffsetY;

    const bounds: BimBounds =
      rawMinX === Infinity
        ? {
            minX: 0,
            minY: 0,
            minZ: 0,
            maxX: 0,
            maxY: 0,
            maxZ: 0,
            originOffsetX: 0,
            originOffsetY: 0,
            originOffsetZ: 0
          }
        : {
            minX: rawMinX + shiftX,
            minY: rawMinY + shiftY,
            minZ: rawMinZ + shiftZ,
            maxX: rawMaxX + shiftX,
            maxY: rawMaxY + shiftY,
            maxZ: rawMaxZ + shiftZ,
            originOffsetX,
            originOffsetY,
            originOffsetZ
          };

    // 2. Spatial tree & parent/level relations
    const parentOf = new Map<number, number>();
    const childrenOf = new Map<number, number[]>();
    const elementToStorey = new Map<number, number>();

    const addChild = (p: number, c: number) => {
      parentOf.set(c, p);
      let arr = childrenOf.get(p);
      if (!arr) {
        arr = [];
        childrenOf.set(p, arr);
      }
      arr.push(c);
    };

    try {
      const aggIds = api.GetLineIDsWithType(modelID, WebIFC.IFCRELAGGREGATES);
      for (let i = 0; i < aggIds.size(); i++) {
        const rel = api.GetLine(modelID, aggIds.get(i), false);
        const host = readRefId(rel?.RelatingObject);
        const related = Array.isArray(rel?.RelatedObjects) ? rel.RelatedObjects : [];
        if (!host) continue;
        for (const r of related) {
          const cid = readRefId(r);
          if (cid) addChild(host, cid);
        }
      }
    } catch {
      // Ignore partial hierarchy failures
    }

    const levelMap = new Map<number, BimLevel>();
    try {
      const storeyIds = api.GetLineIDsWithType(modelID, WebIFC.IFCBUILDINGSTOREY);
      for (let i = 0; i < storeyIds.size(); i++) {
        const sid = storeyIds.get(i);
        const st = api.GetLine(modelID, sid, false);
        const sName = readStepString(st?.Name) || readStepString(st?.LongName) || `Pavimento #${sid}`;
        const rawElev = readStepNumber(st?.Elevation) ?? 0;
        const elevationMeters = rawElev * unitScale - originOffsetZ;
        levelMap.set(sid, {
          id: sid,
          name: sName,
          elevation: Number(elevationMeters.toFixed(3)),
          elementCount: 0
        });
      }
    } catch {
      // Ignore missing storey metadata
    }

    try {
      const contIds = api.GetLineIDsWithType(modelID, WebIFC.IFCRELCONTAINEDINSPATIALSTRUCTURE);
      for (let i = 0; i < contIds.size(); i++) {
        const rel = api.GetLine(modelID, contIds.get(i), false);
        const structId = readRefId(rel?.RelatingStructure);
        const els = Array.isArray(rel?.RelatedElements) ? rel.RelatedElements : [];
        if (!structId) continue;
        for (const r of els) {
          const eid = readRefId(r);
          if (!eid) continue;
          addChild(structId, eid);
          if (levelMap.has(structId)) {
            elementToStorey.set(eid, structId);
          }
        }
      }
    } catch {
      // Ignore containment errors
    }

    // Propagate level membership down aggregated sub-elements
    const resolveLevelId = (elId: number): number | null => {
      if (elementToStorey.has(elId)) return elementToStorey.get(elId)!;
      let cur = parentOf.get(elId);
      let guard = 0;
      while (cur != null && guard++ < 12) {
        if (levelMap.has(cur)) {
          elementToStorey.set(elId, cur);
          return cur;
        }
        cur = parentOf.get(cur);
      }
      return null;
    };

    // 3. Extract Type names and PropertySets
    const typeNameByEl = new Map<number, string>();
    try {
      const typeRelIds = api.GetLineIDsWithType(modelID, WebIFC.IFCRELDEFINESBYTYPE);
      for (let i = 0; i < typeRelIds.size(); i++) {
        const rel = api.GetLine(modelID, typeRelIds.get(i), false);
        const typeRef = readRefId(rel?.RelatingType);
        if (!typeRef) continue;
        const typeObj = api.GetLine(modelID, typeRef, false);
        const tName = readStepString(typeObj?.Name);
        if (!tName) continue;
        const els = Array.isArray(rel?.RelatedObjects) ? rel.RelatedObjects : [];
        for (const r of els) {
          const eid = readRefId(r);
          if (eid) typeNameByEl.set(eid, tName);
        }
      }
    } catch {
      // Optional
    }

    const psetList: BimPropertySet[] = [];
    const psetLookup = new Map<number, BimPropertySet>();
    const elPsets = new Map<number, number[]>();

    const extractPsetDef = (psetId: number): BimPropertySet | null => {
      const cached = psetLookup.get(psetId);
      if (cached) return cached;
      try {
        const line = api.GetLine(modelID, psetId, false);
        if (!line) return null;
        const setName = readStepString(line.Name) || `Pset #${psetId}`;
        const props: BimPropertyItem[] = [];
        const rawItems = Array.isArray(line.HasProperties)
          ? line.HasProperties
          : Array.isArray(line.Quantities)
            ? line.Quantities
            : [];
        for (const pRef of rawItems) {
          const pid = readRefId(pRef);
          if (!pid) continue;
          const pLine = api.GetLine(modelID, pid, false);
          if (!pLine) continue;
          const pName = readStepString(pLine.Name);
          if (!pName) continue;
          let pVal = '';
          if (pLine.NominalValue !== undefined) pVal = readStepString(pLine.NominalValue);
          else if (pLine.LengthValue !== undefined) pVal = `${readStepNumber(pLine.LengthValue) ?? ''}`;
          else if (pLine.AreaValue !== undefined) pVal = `${readStepNumber(pLine.AreaValue) ?? ''}`;
          else if (pLine.VolumeValue !== undefined) pVal = `${readStepNumber(pLine.VolumeValue) ?? ''}`;
          else if (pLine.WeightValue !== undefined) pVal = `${readStepNumber(pLine.WeightValue) ?? ''}`;
          else if (pLine.CountValue !== undefined) pVal = `${readStepNumber(pLine.CountValue) ?? ''}`;
          if (pVal !== '') {
            props.push({ name: pName, valueText: pVal });
          }
        }
        const ps: BimPropertySet = { id: psetId, name: setName, properties: props };
        psetLookup.set(psetId, ps);
        psetList.push(ps);
        return ps;
      } catch {
        return null;
      }
    };

    try {
      const pRelIds = api.GetLineIDsWithType(modelID, WebIFC.IFCRELDEFINESBYPROPERTIES);
      for (let i = 0; i < pRelIds.size(); i++) {
        const rel = api.GetLine(modelID, pRelIds.get(i), false);
        const defId = readRefId(rel?.RelatingPropertyDefinition);
        if (!defId) continue;
        const ps = extractPsetDef(defId);
        if (!ps || ps.properties.length === 0) continue;
        const related = Array.isArray(rel?.RelatedObjects) ? rel.RelatedObjects : [];
        for (const r of related) {
          const eid = readRefId(r);
          if (!eid) continue;
          let arr = elPsets.get(eid);
          if (!arr) {
            arr = [];
            elPsets.set(eid, arr);
          }
          arr.push(ps.id);
        }
      }
    } catch {
      // Optional
    }

    // 4. Build element records (all placed geometry elements + storeys + structural parents)
    const relevantIds = new Set<number>(placedItemsByEl.keys());
    for (const sid of levelMap.keys()) relevantIds.add(sid);
    for (const eid of Array.from(relevantIds)) {
      let cur = parentOf.get(eid);
      let guard = 0;
      while (cur != null && guard++ < 8) {
        if (!relevantIds.has(cur)) relevantIds.add(cur);
        cur = parentOf.get(cur);
      }
    }

    const elementLookup = new Map<number, BimElement>();
    for (const id of relevantIds) {
      let line: Record<string, unknown> | null = null;
      let category = 'IfcElement';
      try {
        line = api.GetLine(modelID, id, false);
        if (line && typeof line.type === 'number') {
          category = api.GetNameFromTypeCode(line.type) || category;
        }
      } catch {
        // Ignore broken line
      }

      const catUpper = category.toUpperCase();
      const kind: BimElement['kind'] =
        catUpper === 'IFCPROJECT'
          ? 'Model'
          : catUpper === 'IFCBUILDINGSTOREY'
            ? 'Level'
            : placedItemsByEl.has(id)
              ? 'Element'
              : 'Group';

      const name =
        readStepString(line?.Name) ||
        readStepString(line?.LongName) ||
        readStepString(line?.ObjectType) ||
        `${category} #${id}`;
      const ifcGuid = readStepString(line?.GlobalId) || null;
      const typeName =
        typeNameByEl.get(id) ||
        readStepString(line?.ObjectType) ||
        null;
      const levelId = levelMap.has(id) ? id : resolveLevelId(id);

      const el: BimElement = {
        id,
        parentId: parentOf.get(id) ?? null,
        levelId,
        kind,
        name,
        category,
        typeName,
        ifcGuid,
        sectorId: 'outros',
        hasGeometry: placedItemsByEl.has(id),
        childrenIds: (childrenOf.get(id) || []).filter((c) => relevantIds.has(c)),
        propertySetIds: elPsets.get(id) || []
      };
      elementLookup.set(id, el);
    }

    // Toda geometria, árvore espacial e PropertySets foram extraídos: libera o modelo WASM agora
    closeModelOnce();

    // Classify sectors after parent/pset lookup is complete
    const sectorCounts = new Map<SectorId, { elementCount: number; instanceCount: number }>();
    let elementsWithGeometry = 0;

    for (const el of elementLookup.values()) {
      el.sectorId = classifySector(el, elementLookup, psetLookup);
      if (el.hasGeometry) {
        elementsWithGeometry++;
        if (el.levelId != null && levelMap.has(el.levelId)) {
          levelMap.get(el.levelId)!.elementCount++;
        }
        const stat = sectorCounts.get(el.sectorId) ?? { elementCount: 0, instanceCount: 0 };
        stat.elementCount++;
        stat.instanceCount += placedItemsByEl.get(el.id)?.length || 1;
        sectorCounts.set(el.sectorId, stat);
      }
    }

    onProgress?.(74, 'Agrupando geometrias e calculando arestas 3D no worker...');

    // 5. Bucket placed items into merged chunks cleanly inside this worker thread
    const buckets = new Map<string, MergeBucket>();
    for (const [elId, placedList] of placedItemsByEl.entries()) {
      const el = elementLookup.get(elId);
      const sectorId: SectorId = el?.sectorId || 'outros';
      const sectorDef = SECTOR_BY_ID.get(sectorId);
      const { roughness, metalness } = defaultMaterialParams(sectorId);

      for (const p of placedList) {
        const g = geomCache.get(p.geometryExpressID);
        if (!g) continue;
        const alphaBucket = Math.max(0.1, Math.min(1, Math.round(p.alpha * 10) / 10));
        const key = `${sectorId}|${alphaBucket}|${roughness}|${metalness}`;
        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = {
            key,
            sectorId,
            alphaBucket,
            roughness,
            metalness,
            defaultBaseColor: sectorDef?.color || rgbFloatToHex(p.r, p.g, p.b),
            items: []
          };
          buckets.set(key, bucket);
        }
        bucket.items.push({
          elementId: elId,
          geometryExpressID: p.geometryExpressID,
          m: p.m,
          cr: p.r,
          cg: p.g,
          cb: p.b,
          vCount: g.pos.length / 3,
          tCount: Math.floor(g.idx.length / 3)
        });
      }
    }

    const batches: WorkerBatchChunk[] = [];
    const bucketValues = Array.from(buckets.values());
    let processedBuckets = 0;

    for (const bucket of bucketValues) {
      let curItems: MergeItem[] = [];
      let curVerts = 0;
      let curTris = 0;

      for (const item of bucket.items) {
        if (curItems.length > 0 && curVerts + item.vCount > MAX_MERGED_VERTS_PER_CHUNK) {
          batches.push(mergeBucketChunk(bucket, curItems, geomCache, curVerts, curTris, shiftX, shiftY, shiftZ));
          curItems = [];
          curVerts = 0;
          curTris = 0;
        }
        curItems.push(item);
        curVerts += item.vCount;
        curTris += item.tCount;
      }

      if (curItems.length > 0) {
        batches.push(mergeBucketChunk(bucket, curItems, geomCache, curVerts, curTris, shiftX, shiftY, shiftZ));
      }
      bucket.items.length = 0;

      processedBuckets++;
      const pct = 75 + Math.round((processedBuckets / Math.max(1, bucketValues.length)) * 20);
      onProgress?.(pct, `Construindo lotes WebGL (${processedBuckets}/${bucketValues.length})...`);
    }

    buckets.clear();
    geomCache.clear();
    placedItemsByEl.clear();

    if (elementsWithGeometry === 0) {
      warnings.push('Nenhuma geometria sólida 3D encontrada neste arquivo IFC.');
    }

    const sectors: SectorStat[] = Array.from(sectorCounts.entries())
      .map(([secId, c]) => {
        const def = SECTOR_BY_ID.get(secId)!;
        return {
          id: def.id,
          name: def.name,
          description: def.description,
          color: def.color,
          sortOrder: def.sortOrder,
          elementCount: c.elementCount,
          instanceCount: c.instanceCount
        };
      })
      .sort((a, b) => a.sortOrder - b.sortOrder);

    const levels = Array.from(levelMap.values()).sort((a, b) => a.elevation - b.elevation);

    const summary: BimModelSummary = {
      id: blockId,
      fileName,
      format,
      fileSizeBytes,
      elementCount: elementLookup.size,
      elementsWithGeometry,
      triangleCount: rawTotalTriangles,
      bounds,
      levels,
      sectors,
      warnings,
      loadedAtIso: new Date().toISOString()
    };

    onProgress?.(98, 'Finalizando transferência para GPU...');

    return {
      summary,
      elements: Array.from(elementLookup.values()),
      propertySets: psetList,
      batches
    };
  } finally {
    closeModelOnce();
  }
}
