export type SectorId =
  | 'topografia'
  | 'fundacao'
  | 'estrutura'
  | 'alvenaria'
  | 'cobertura'
  | 'esquadrias'
  | 'eletrica'
  | 'hidraulica'
  | 'climatizacao'
  | 'acabamentos'
  | 'outros';

export interface SectorDefinition {
  id: SectorId;
  name: string;
  description: string;
  color: string;
  sortOrder: number;
}

export interface SectorStat {
  id: SectorId;
  name: string;
  description: string;
  color: string;
  sortOrder: number;
  elementCount: number;
  instanceCount: number;
}

export interface BimBounds {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  originOffsetX: number;
  originOffsetY: number;
  originOffsetZ: number;
}

export interface BimLevel {
  id: number;
  name: string;
  elevation: number;
  elementCount: number;
}

export interface BimPropertyItem {
  name: string;
  valueText: string;
}

export interface BimPropertySet {
  id: number;
  name: string;
  properties: BimPropertyItem[];
}

export interface BimElement {
  id: number;
  parentId: number | null;
  levelId: number | null;
  kind: 'Model' | 'Level' | 'Group' | 'Element';
  name: string;
  category: string;
  typeName: string | null;
  ifcGuid: string | null;
  sectorId: SectorId;
  hasGeometry: boolean;
  childrenIds: number[];
  propertySetIds: number[];
}

export interface BimTriRange {
  startTri: number;
  endTri: number;
  elementId: number;
}

export interface WorkerBatchChunk {
  sectorId: SectorId;
  alphaBucket: number;
  roughness: number;
  metalness: number;
  defaultBaseColor: string;
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
  edgePositions: Float32Array | null;
  triRanges: BimTriRange[];
  elIdxEntries: Array<[number, number, number]>;
  elBoundsEntries: Array<[number, [number, number, number, number, number, number]]>;
  boxMin: [number, number, number];
  boxMax: [number, number, number];
  sphereCenter: [number, number, number];
  sphereRadius: number;
}

export interface BimModelSummary {
  id: string;
  fileName: string;
  format: 'IFC' | 'IFCZIP' | 'DEMO' | 'GLB' | 'GLTF';
  sourceFormat?: string;
  fileSizeBytes: number;
  glbByteLength?: number;
  elementCount: number;
  elementsWithGeometry: number;
  triangleCount: number;
  bounds: BimBounds;
  levels: BimLevel[];
  sectors: SectorStat[];
  warnings: string[];
  loadedAtIso: string;
}

export interface ParsedBimScene {
  summary: BimModelSummary;
  elements: BimElement[];
  propertySets: BimPropertySet[];
  batches: WorkerBatchChunk[];
}

export type BimSceneMetadata = Pick<ParsedBimScene, 'summary' | 'elements' | 'propertySets'>;

export type ViewMode = '3d' | 'plan-3d' | '2d-plan' | '2d-section';
export type CameraPreset = 'fit' | 'iso' | 'top' | 'front' | 'side';
export type ColorMode = 'sector' | 'block' | 'original' | 'technical';
export type MeasureMode = 'off' | 'ruler' | 'element' | 'area' | 'box';
export type BlockAlignMode = 'world' | 'origin';

export interface ClipAxesState {
  rotXDeg: number;
  rotYDeg: number;
  rotZDeg: number;
  sourceElementName: string | null;
}

export interface ClipValues {
  zMax: number;
  zMin: number;
  xMax: number;
  xMin: number;
  yMax: number;
  yMin: number;
}

export interface ClipAxisBounds {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  zMin: number;
  zMax: number;
}

export interface BlockUiInfo {
  id: string;
  fileName: string;
  format: string;
  sourceFormat?: string;
  visible: boolean;
  ghost: boolean;
  alignMode: BlockAlignMode;
  color: string;
  triangleCount: number;
  elementsWithGeometry: number;
  fileSizeBytes: number;
  glbByteLength?: number;
}

export type MeasurementResult =
  | { kind: 'pending'; mode: 'ruler' | 'area' | 'box'; pointCount: number }
  | { kind: 'ruler'; dist: number; dx: number; dy: number; dz: number; horiz: number; angleDeg: number }
  | {
      kind: 'element';
      compositeId: string;
      name: string;
      category: string;
      sectorId: SectorId;
      length: number;
      thickness: number;
      height: number;
      footprintArea: number;
      faceArea: number;
      surfaceArea: number;
      volume: number;
    }
  | { kind: 'area'; pointCount: number; area3d: number; areaHoriz: number; perimeter: number; closed: boolean }
  | {
      kind: 'box';
      pointCount: number;
      width: number;
      depth: number;
      height: number;
      baseArea: number;
      verticalArea: number;
      lateralArea: number;
      volume: number;
    };

export interface SavedMetricItem {
  id: string;
  title: string;
  detail: string;
}

export interface UploadProgressState {
  active: boolean;
  title: string;
  detail: string;
  percent: number;
  fileItems: Array<{
    fileName: string;
    percent: number;
    stage: string;
    done: boolean;
    error?: string;
  }>;
}

export interface CachedModelRecord {
  id: string;
  fileName: string;
  format: string;
  fileSizeBytes: number;
  glbByteLength?: number;
  fingerprint: string;
  savedAtIso: string;
  triangleCount: number;
  elementsWithGeometry: number;
  glbBytes?: ArrayBuffer;
  scene?: ParsedBimScene;
}

export interface ServerModelInfo {
  id: string;
  fileName: string;
  format: string;
  originalBytes: number;
  glbBytes: number;
  savingsPercent: number;
  elementCount: number;
  elementsWithGeometry: number;
  triangleCount: number;
  createdAtIso: string;
  durationMs: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  actionsExecuted?: string[];
  hadScreenshot?: boolean;
}

export interface GeminiClientAction {
  type:
    | 'set_view_mode'
    | 'set_camera_preset'
    | 'control_sector'
    | 'control_block'
    | 'set_floor_cut'
    | 'focus_element'
    | 'set_color_mode'
    | 'set_explode_layers'
    | 'set_performance_mode'
    | 'activate_measurement_tool';
  params: Record<string, unknown>;
}
