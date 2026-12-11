import { useCallback, useEffect, useRef, useState } from 'react';
import { bimCache } from './bim/cache';
import { buildGlbFromParsedScene } from './bim/glbCodec';
import { parseGlbBuffer, type LoadedGlbScene } from './bim/glbLoader';
import { generateAngledAnnexIfcBytes, generateSampleIfcBytes } from './bim/sampleIfc';
import { bimWorkerPool } from './bim/workerPool';
import { CalcToolbox } from './components/CalcToolbox';
import { GeminiDrawer } from './components/GeminiDrawer';
import { HelpModal } from './components/HelpModal';
import { LeftNavigator } from './components/LeftNavigator';
import { LibraryModal } from './components/LibraryModal';
import { RightInspector } from './components/RightInspector';
import { TopHeader } from './components/TopHeader';
import {
  checkBackendHealth,
  deleteServerModel,
  downloadServerGlbBytes,
  listServerModels,
  uploadAndConvertToGlbOnBackend,
  type BackendHealthInfo
} from './services/backendClient';
import { askGeminiAssistant, type GeminiAssistantContext } from './services/geminiService';
import type {
  BlockAlignMode,
  BlockUiInfo,
  CachedModelRecord,
  CameraPreset,
  ChatMessage,
  ClipAxesState,
  ClipAxisBounds,
  ClipValues,
  ColorMode,
  GeminiClientAction,
  MeasureMode,
  MeasurementResult,
  ParsedBimScene,
  SavedMetricItem,
  SectorId,
  ServerModelInfo,
  UploadProgressState,
  ViewMode
} from './types/bim';
import { BimViewerEngine } from './viewer/BimViewerEngine';

const CUSTOM_COLORS_KEY = 'paranabim_custom_colors_v1';

interface StoredCustomColors {
  sectorColors: Partial<Record<SectorId, string>>;
  fileColors: Record<string, string>;
}

function loadStoredCustomColors(): StoredCustomColors {
  try {
    const raw = localStorage.getItem(CUSTOM_COLORS_KEY);
    if (!raw) return { sectorColors: {}, fileColors: {} };
    const parsed = JSON.parse(raw) as Partial<StoredCustomColors>;
    return {
      sectorColors: parsed.sectorColors || {},
      fileColors: parsed.fileColors || {}
    };
  } catch {
    return { sectorColors: {}, fileColors: {} };
  }
}

function createClientId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

function triggerGlbDownload(bytes: ArrayBuffer, originalFileName: string): void {
  const base = originalFileName.replace(/\.[^.]+$/, '') || 'modelo_bim';
  const blob = new Blob([bytes], { type: 'model/gltf-binary' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${base}.glb`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const labelsLayerRef = useRef<HTMLDivElement>(null);
  const compassAxesRef = useRef<SVGGElement>(null);
  const engineRef = useRef<BimViewerEngine | null>(null);

  const [theme, setTheme] = useState<'dark' | 'light'>('light');
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [rightCollapsed, setRightCollapsed] = useState(false);

  const [viewMode, setViewMode] = useState<ViewMode>('3d');
  const [colorMode, setColorMode] = useState<ColorMode>('sector');
  const [explodeFactor, setExplodeFactor] = useState(0);
  const [lightweightMode, setLightweightMode] = useState(false);
  const [shadowsEnabled, setShadowsEnabled] = useState(true);
  const [showEdges, setShowEdges] = useState(true);
  const [showGrid, setShowGrid] = useState(true);
  const [showSectionGuide, setShowSectionGuide] = useState(true);
  const [pickClipFaceMode, setPickClipFaceMode] = useState(false);

  const [blocks, setBlocks] = useState<BlockUiInfo[]>([]);
  const [isolatedBlockId, setIsolatedBlockId] = useState<string | null>(null);
  const [isolatedSector, setIsolatedSector] = useState<SectorId | null>(null);
  const [hiddenSectors, setHiddenSectors] = useState<Set<SectorId>>(new Set());
  const [ghostSectors, setGhostSectors] = useState<Set<SectorId>>(new Set());
  const [mepHighlight, setMepHighlight] = useState(false);
  const [selectedCompositeId, setSelectedCompositeId] = useState<string | null>(null);
  const [hasHiddenElements, setHasHiddenElements] = useState(false);

  const [clipAxes, setClipAxes] = useState<ClipAxesState>({
    rotXDeg: 0,
    rotYDeg: 0,
    rotZDeg: 0,
    sourceElementName: null
  });
  const [clipBounds, setClipBounds] = useState<ClipAxisBounds>({
    xMin: -5,
    xMax: 5,
    yMin: -5,
    yMax: 5,
    zMin: 0,
    zMax: 5
  });
  const [clipValues, setClipValues] = useState<ClipValues>({
    xMin: -5.5,
    xMax: 5.5,
    yMin: -5.5,
    yMax: 5.5,
    zMin: -0.5,
    zMax: 5.5
  });

  const [measureMode, setMeasureMode] = useState<MeasureMode>('off');
  const [latestMeasurement, setLatestMeasurement] = useState<MeasurementResult | null>(null);
  const [metricHistory, setMetricHistory] = useState<SavedMetricItem[]>([]);

  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string>('Pronto para carregar arquivos .IFC / .IFCZIP / .GLB');

  const [cacheRecords, setCacheRecords] = useState<Array<Omit<CachedModelRecord, 'scene' | 'glbBytes'>>>([]);
  const [serverModels, setServerModels] = useState<ServerModelInfo[]>([]);
  const [backendHealth, setBackendHealth] = useState<BackendHealthInfo | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  const [geminiOpen, setGeminiOpen] = useState(false);
  const [geminiBusy, setGeminiBusy] = useState(false);
  const [geminiIncludeShot, setGeminiIncludeShot] = useState(false);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const interactionIdRef = useRef<string | undefined>(undefined);

  const [sceneRev, setSceneRev] = useState(0);
  const [customColors, setCustomColors] = useState<StoredCustomColors>(() => loadStoredCustomColors());

  const persistCustomColors = useCallback(
    (updater: StoredCustomColors | ((prev: StoredCustomColors) => StoredCustomColors)) => {
      setCustomColors((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        try {
          localStorage.setItem(CUSTOM_COLORS_KEY, JSON.stringify(next));
        } catch {
          // Ignore storage quota issues
        }
        return next;
      });
    },
    []
  );

  const refreshCacheList = useCallback(async () => {
    const [list, health] = await Promise.all([bimCache.listRecords(), checkBackendHealth(1200)]);
    setCacheRecords(list);
    setBackendHealth(health);
    if (health) {
      const models = await listServerModels();
      setServerModels(models);
    } else {
      setServerModels([]);
    }
  }, []);

  const syncSectorAndBlockReactState = useCallback(() => {
    const eng = engineRef.current;
    if (!eng) return;
    setBlocks(eng.getBlockUiInfos());
    setIsolatedBlockId(eng.state.isolatedBlockId);
    setIsolatedSector(eng.state.isolatedSector);
    setHiddenSectors(new Set(eng.state.hiddenSectors));
    setGhostSectors(new Set(eng.state.ghostSectors));
    setHasHiddenElements(eng.state.hiddenElements.size > 0);
    setSceneRev((n) => n + 1);
  }, []);

  const handleMeasuredResult = useCallback((res: MeasurementResult) => {
    setLatestMeasurement(res);
    if (res.kind === 'pending') return;

    let title = 'Medição';
    let detail = '';
    if (res.kind === 'ruler') {
      title = 'Trena';
      detail = `${res.dist.toFixed(2)} m (ΔH ${res.horiz.toFixed(2)} m / ΔZ ${res.dz.toFixed(2)} m)`;
    } else if (res.kind === 'element') {
      title = res.name;
      detail = `${res.length.toFixed(2)}×${res.thickness.toFixed(2)}×${res.height.toFixed(2)} m | ${res.footprintArea.toFixed(2)} m² | ${res.volume.toFixed(2)} m³`;
    } else if (res.kind === 'area' && res.closed) {
      title = 'Área Poligonal';
      detail = `${res.area3d.toFixed(2)} m² (Perím ${res.perimeter.toFixed(2)} m)`;
    } else if (res.kind === 'box' && res.pointCount === 3) {
      title = 'Volume / Caixa';
      detail = `${res.volume.toFixed(2)} m³ (${res.width.toFixed(2)}×${res.depth.toFixed(2)}×${res.height.toFixed(2)} m)`;
    }
    if (detail) {
      setMetricHistory((prev) => [{ id: createClientId(), title, detail }, ...prev.slice(0, 29)]);
    }
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const engine = new BimViewerEngine(canvas, labelsLayerRef.current, compassAxesRef.current, {
      onElementSelected: (cid) => {
        setSelectedCompositeId(cid);
      },
      onMeasured: handleMeasuredResult,
      onPerformanceModeChanged: (perf) => {
        setLightweightMode(perf.lightweight);
        setShadowsEnabled(perf.shadows);
        setShowEdges(perf.edges);
      },
      onPickClipPlaneModeChanged: (enabled) => {
        setPickClipFaceMode(enabled);
      },
      onClipAxesChanged: (axes, ab, vals) => {
        setClipAxes(axes);
        setClipBounds(ab);
        setClipValues(vals);
      },
      onBlocksChanged: (list) => {
        setBlocks(list);
        setSceneRev((n) => n + 1);
      }
    });

    engineRef.current = engine;
    const saved = loadStoredCustomColors();
    engine.setCustomColors(saved.sectorColors, saved.fileColors);
    refreshCacheList();

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, [handleMeasuredResult, refreshCacheList]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    engineRef.current?.setTheme(theme);
  }, [theme]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        engineRef.current?.setMeasureMode('off');
        setMeasureMode('off');
        engineRef.current?.setPickClipPlaneMode(false);
        setPickClipFaceMode(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const attachSceneOrGlb = useCallback(
    (payload: { kind: 'scene'; data: ParsedBimScene } | { kind: 'glb'; data: LoadedGlbScene }, fitIfFirst: boolean) => {
      const eng = engineRef.current;
      if (!eng) return;
      const hadBlocks = eng.getBlockCount() > 0;
      if (payload.kind === 'glb') {
        eng.addGlbScene(payload.data, 'world');
      } else {
        eng.addScene(payload.data, 'world');
      }
      eng.resetClipPlanesToBounds();
      if (!hadBlocks || fitIfFirst) {
        eng.fitView();
      }
      syncSectorAndBlockReactState();
    },
    [syncSectorAndBlockReactState]
  );

  const loadFilesConcurrentPerThread = useCallback(
    async (
      inputList: Array<{
        fileName: string;
        fileSizeBytes: number;
        lastModified?: number;
        getBuffer: () => Promise<ArrayBuffer>;
        isDemo?: boolean;
      }>
    ) => {
      if (inputList.length === 0) return;

      const fileStates = inputList.map((f) => ({
        fileName: f.fileName,
        percent: 0,
        stage: 'Aguardando thread dedicada...',
        done: false,
        error: undefined as string | undefined
      }));

      const liveBackend = backendHealth ?? (await checkBackendHealth(1000));
      if (liveBackend) setBackendHealth(liveBackend);

      const publishProgress = () => {
        const avg = Math.round(fileStates.reduce((acc, s) => acc + s.percent, 0) / fileStates.length);
        const parallelThreads = liveBackend
          ? Math.min(fileStates.length, liveBackend.maxWorkers)
          : Math.min(fileStates.length, bimWorkerPool.maxThreads);
        setUploadProgress({
          active: true,
          title:
            fileStates.length > 1
              ? `Processando ${fileStates.length} arquivos (${parallelThreads} thread(s) — 1 por arquivo)`
              : `Carregando ${fileStates[0].fileName}`,
          detail: `${avg}% concluído`,
          percent: avg,
          fileItems: fileStates.map((s) => ({ ...s }))
        });
      };

      publishProgress();

      const errors: string[] = [];
      const glbSummaries: string[] = [];

      // Each file executes sequentially on 1 dedicated worker thread (backend or browser); multiple files run in parallel
      await Promise.all(
        inputList.map(async (item, idx) => {
          const st = fileStates[idx];
          try {
            const lowerName = item.fileName.toLowerCase();
            const isDirectGlb = lowerName.endsWith('.glb') || lowerName.endsWith('.gltf');

            const fingerprint = bimCache.computeFingerprint(
              item.fileName,
              item.fileSizeBytes,
              item.lastModified ?? 0
            );
            st.percent = 4;
            st.stage = 'Verificando cache local (IndexedDB)...';
            publishProgress();

            const cached = await bimCache.findByFingerprint(fingerprint);
            if (cached) {
              if (cached.glbBytes) {
                st.percent = 82;
                st.stage = 'Decodificando GLB Meshopt do cache...';
                publishProgress();
                const glbScene = await parseGlbBuffer(cached.glbBytes.slice(0), {
                  blockId: cached.id,
                  fileName: cached.fileName,
                  fileSizeBytes: cached.fileSizeBytes,
                  originalFormat: cached.format,
                  originalFileSizeBytes: cached.fileSizeBytes
                });
                attachSceneOrGlb({ kind: 'glb', data: glbScene }, idx === 0 && engineRef.current?.getBlockCount() === 0);
                st.percent = 100;
                st.stage = 'Restaurado do cache GLB (GPU)';
                st.done = true;
                publishProgress();
                return;
              }
              if (cached.scene) {
                attachSceneOrGlb({ kind: 'scene', data: cached.scene }, idx === 0 && engineRef.current?.getBlockCount() === 0);
                st.percent = 100;
                st.stage = 'Carregado do cache IndexedDB';
                st.done = true;
                publishProgress();
                return;
              }
            }

            st.percent = 8;
            st.stage = 'Lendo arquivo no navegador...';
            publishProgress();

            const buffer = await item.getBuffer();
            const blockId = `blk_${Date.now().toString(36)}_${idx}_${Math.random().toString(36).slice(2, 6)}`;

            if (isDirectGlb) {
              st.percent = 55;
              st.stage = 'Decodificando GLB / Meshopt na GPU...';
              publishProgress();

              const glbScene = await parseGlbBuffer(buffer.slice(0), {
                blockId,
                fileName: item.fileName,
                fileSizeBytes: item.fileSizeBytes,
                originalFormat: lowerName.endsWith('.gltf') ? 'GLTF' : 'GLB'
              });

              await bimCache.putRecord({
                id: glbScene.summary.id,
                fileName: glbScene.summary.fileName,
                format: glbScene.summary.format,
                fileSizeBytes: glbScene.summary.fileSizeBytes,
                glbByteLength: buffer.byteLength,
                fingerprint,
                savedAtIso: glbScene.summary.loadedAtIso,
                triangleCount: glbScene.summary.triangleCount,
                elementsWithGeometry: glbScene.summary.elementsWithGeometry,
                glbBytes: buffer
              });

              attachSceneOrGlb({ kind: 'glb', data: glbScene }, idx === 0 && engineRef.current?.getBlockCount() === 0);
              st.percent = 100;
              st.stage = 'GLB carregado na GPU';
              st.done = true;
              publishProgress();
              return;
            }

            if (liveBackend) {
              const { glbBytes, modelInfo } = await uploadAndConvertToGlbOnBackend({
                fileName: item.fileName,
                fileSizeBytes: item.fileSizeBytes,
                buffer,
                onProgress: (pct, stage) => {
                  st.percent = Math.max(st.percent, pct);
                  st.stage = stage;
                  publishProgress();
                }
              });

              const glbScene = await parseGlbBuffer(glbBytes.slice(0), {
                blockId: modelInfo.id,
                fileName: modelInfo.fileName,
                fileSizeBytes: modelInfo.originalBytes,
                originalFormat: modelInfo.format,
                originalFileSizeBytes: modelInfo.originalBytes
              });

              st.percent = 98;
              st.stage = 'Salvando GLB compactado no IndexedDB...';
              publishProgress();

              await bimCache.putRecord({
                id: modelInfo.id,
                fileName: modelInfo.fileName,
                format: modelInfo.format,
                fileSizeBytes: modelInfo.originalBytes,
                glbByteLength: modelInfo.glbBytes,
                fingerprint,
                savedAtIso: modelInfo.createdAtIso,
                triangleCount: modelInfo.triangleCount,
                elementsWithGeometry: modelInfo.elementsWithGeometry,
                glbBytes
              });

              attachSceneOrGlb({ kind: 'glb', data: glbScene }, idx === 0 && engineRef.current?.getBlockCount() === 0);
              const kbGlb = Math.max(1, Math.round(modelInfo.glbBytes / 1024));
              const savText = modelInfo.savingsPercent > 0 ? ` (-${modelInfo.savingsPercent}%)` : '';
              glbSummaries.push(`${modelInfo.fileName} -> GLB ${kbGlb} KB${savText}`);
              st.percent = 100;
              st.stage = `GLB ${kbGlb} KB${savText} em ${modelInfo.durationMs} ms`;
              st.done = true;
              publishProgress();
              return;
            }

            // Modo Estático / Fallback (GitHub Pages): 1 Web Worker por arquivo + geração local de GLB para cache
            const scene = await bimWorkerPool.parseFile({
              blockId,
              fileName: item.fileName,
              fileSizeBytes: item.fileSizeBytes,
              buffer,
              isDemo: item.isDemo,
              onProgress: (pct, stage) => {
                st.percent = Math.max(st.percent, Math.round(pct * 0.9));
                st.stage = stage;
                publishProgress();
              }
            });

            st.percent = 93;
            st.stage = 'Compactando cache local em GLB (Meshopt)...';
            publishProgress();

            let compactGlbBuf: ArrayBuffer | undefined;
            try {
              const encoded = await buildGlbFromParsedScene(scene);
              compactGlbBuf = encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength) as ArrayBuffer;
              scene.summary.glbByteLength = compactGlbBuf.byteLength;
              scene.summary.sourceFormat = scene.summary.format;
            } catch {
              compactGlbBuf = undefined;
            }

            await bimCache.putRecord({
              id: scene.summary.id,
              fileName: scene.summary.fileName,
              format: scene.summary.format,
              fileSizeBytes: scene.summary.fileSizeBytes,
              glbByteLength: compactGlbBuf?.byteLength,
              fingerprint,
              savedAtIso: scene.summary.loadedAtIso,
              triangleCount: scene.summary.triangleCount,
              elementsWithGeometry: scene.summary.elementsWithGeometry,
              glbBytes: compactGlbBuf,
              scene: compactGlbBuf ? undefined : scene
            });

            attachSceneOrGlb({ kind: 'scene', data: scene }, idx === 0 && engineRef.current?.getBlockCount() === 0);
            st.percent = 100;
            st.stage = compactGlbBuf
              ? `Concluído (cache GLB ${Math.max(1, Math.round(compactGlbBuf.byteLength / 1024))} KB)`
              : 'Concluído na thread';
            st.done = true;
            publishProgress();
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            st.percent = 100;
            st.stage = 'Erro';
            st.error = msg;
            st.done = true;
            errors.push(`${item.fileName}: ${msg}`);
            publishProgress();
          }
        })
      );

      await refreshCacheList();

      if (errors.length > 0) {
        setStatusBanner(errors[0]);
      } else if (glbSummaries.length > 0) {
        setStatusBanner(`Conversão GLB Meshopt concluída: ${glbSummaries.join(' | ')}`);
      } else {
        setStatusBanner(
          `${inputList.length} arquivo(s) carregado(s) com 1 thread dedicada por arquivo.`
        );
      }

      setTimeout(() => {
        setUploadProgress(null);
      }, errors.length > 0 ? 3200 : 850);
    },
    [attachSceneOrGlb, backendHealth, refreshCacheList]
  );

  const handleUploadFiles = useCallback(
    (files: FileList | File[]) => {
      const arr = Array.from(files);
      void loadFilesConcurrentPerThread(
        arr.map((f) => ({
          fileName: f.name,
          fileSizeBytes: f.size,
          lastModified: f.lastModified,
          getBuffer: () => f.arrayBuffer()
        }))
      );
    },
    [loadFilesConcurrentPerThread]
  );

  const handleLoadDemo = useCallback(() => {
    const { fileName, bytes } = generateSampleIfcBytes();
    void loadFilesConcurrentPerThread([
      {
        fileName,
        fileSizeBytes: bytes.byteLength,
        lastModified: 1,
        isDemo: true,
        getBuffer: async () => bytes.slice().buffer
      }
    ]);
  }, [loadFilesConcurrentPerThread]);

  const handleLoadAngledDemo = useCallback(() => {
    const { fileName, bytes } = generateAngledAnnexIfcBytes();
    void loadFilesConcurrentPerThread([
      {
        fileName,
        fileSizeBytes: bytes.byteLength,
        lastModified: 1,
        isDemo: true,
        getBuffer: async () => bytes.slice().buffer
      }
    ]);
  }, [loadFilesConcurrentPerThread]);

  const aggregated = engineRef.current?.getAggregatedData() ?? {
    blockCount: 0,
    visibleBlocks: 0,
    totalElementsWithGeom: 0,
    totalTriangles: 0,
    sectors: [],
    levels: [],
    elements: []
  };

  // Re-evaluate selected element info whenever selectedCompositeId or sceneRev changes
  void sceneRev;
  const selectedInfo =
    selectedCompositeId && engineRef.current
      ? engineRef.current.getElementInfo(selectedCompositeId)
      : null;

  const executeGeminiAction = useCallback(
    (act: GeminiClientAction): string | null => {
      const eng = engineRef.current;
      if (!eng) return null;
      const p = act.params;

      switch (act.type) {
        case 'set_view_mode': {
          const mode = p.mode as ViewMode;
          eng.setViewMode(mode);
          setViewMode(mode);
          return `Vista ${mode}`;
        }
        case 'set_camera_preset': {
          const preset = p.preset as CameraPreset;
          eng.setCameraPreset(preset);
          return `Câmera ${preset}`;
        }
        case 'control_sector': {
          const action = String(p.action || '');
          const sectorId = p.sectorId as SectorId | undefined;
          if (action === 'show_all') eng.setAllSectorsVisible(true);
          else if (action === 'highlight_mep') {
            eng.setHighlightMepPreset(true);
            setMepHighlight(true);
          } else if (action === 'isolate' && sectorId) eng.isolateSector(sectorId);
          else if (action === 'show' && sectorId) eng.setSectorVisible(sectorId, true);
          else if (action === 'hide' && sectorId) eng.setSectorVisible(sectorId, false);
          else if (action === 'ghost' && sectorId) eng.toggleGhostSector(sectorId);
          syncSectorAndBlockReactState();
          return `Setor: ${action}${sectorId ? ` (${sectorId})` : ''}`;
        }
        case 'control_block': {
          const action = String(p.action || '');
          const infos = eng.getBlockUiInfos();
          const targetId =
            typeof p.blockId === 'string' && infos.some((b) => b.id === p.blockId)
              ? p.blockId
              : typeof p.fileNameContains === 'string'
                ? infos.find((b) =>
                    b.fileName.toLowerCase().includes((p.fileNameContains as string).toLowerCase())
                  )?.id
                : undefined;
          if (action === 'show_all') {
            eng.isolateBlock(null);
            for (const b of infos) eng.setBlockVisible(b.id, true);
          } else if (targetId) {
            if (action === 'show') eng.setBlockVisible(targetId, true);
            else if (action === 'hide') eng.setBlockVisible(targetId, false);
            else if (action === 'isolate') eng.isolateBlock(targetId);
            else if (action === 'ghost') eng.setBlockGhost(targetId, true);
            else if (action === 'focus') eng.focusBlock(targetId);
          }
          syncSectorAndBlockReactState();
          return `Bloco: ${action}`;
        }
        case 'set_floor_cut': {
          if (p.reset) {
            eng.resetClipPlanesToBounds();
            return 'Cortes limpos';
          }
          const ab = eng.getClipAxisBounds();
          let zCut: number | null = typeof p.heightMeters === 'number' ? p.heightMeters : null;
          if (zCut == null && typeof p.levelName === 'string') {
            const q = p.levelName.toLowerCase();
            const lv = eng.getAggregatedData().levels.find((l) => l.name.toLowerCase().includes(q));
            if (lv) zCut = lv.elevation + 1.45;
          }
          if (zCut != null && eng.currentClipValues) {
            const nextVals = { ...eng.currentClipValues, zMax: Math.max(ab.zMin + 0.1, zCut) };
            eng.applyClipValues(nextVals);
            setClipValues(nextVals);
            return `Corte Z = ${nextVals.zMax.toFixed(2)} m`;
          }
          return null;
        }
        case 'focus_element': {
          const cid = String(p.compositeId || '');
          if (!cid) return null;
          if (p.hide) {
            eng.hideElement(cid);
            setHasHiddenElements(true);
            return `Elemento oculto`;
          }
          eng.selectElement(cid, true);
          setSelectedCompositeId(cid);
          if (p.measure) {
            const res = eng.measureElement(cid);
            if (res) handleMeasuredResult(res);
          }
          return `Foco ${cid}`;
        }
        case 'set_color_mode': {
          const mode = p.mode as ColorMode;
          eng.setColorMode(mode);
          setColorMode(mode);
          return `Cor: ${mode}`;
        }
        case 'set_explode_layers': {
          const meters = Number(p.meters) || 0;
          eng.setExplodeFactor(meters);
          setExplodeFactor(meters);
          return `Explosão ${meters}m`;
        }
        case 'set_performance_mode': {
          const lw = Boolean(p.lightweight);
          eng.setLightweightMode(lw);
          return `Modo Leve: ${lw ? 'ON' : 'OFF'}`;
        }
        case 'activate_measurement_tool': {
          const tool = String(p.tool || 'off');
          if (tool === 'clear') {
            eng.clearMeasurement();
            setLatestMeasurement(null);
            return 'Medições limpas';
          }
          const m = tool as MeasureMode;
          eng.setMeasureMode(m);
          setMeasureMode(m);
          return `Ferramenta: ${m}`;
        }
      }
      return null;
    },
    [handleMeasuredResult, syncSectorAndBlockReactState]
  );

  const handleSendGeminiMessage = useCallback(
    async (text: string) => {
      const userMsg: ChatMessage = { id: createClientId(), role: 'user', text };
      const nextHistory = [...chatMessages, userMsg];
      setChatMessages(nextHistory);
      setGeminiBusy(true);

      try {
        const eng = engineRef.current;
        const agg = eng?.getAggregatedData();
        const context: GeminiAssistantContext | null = eng
          ? {
              viewMode,
              colorMode,
              lightweightMode,
              explodeFactor,
              selectedCompositeId,
              clipValues: eng.currentClipValues ? { ...eng.currentClipValues } : null,
              clipAxesRotation: eng.getClipAxesState(),
              blocks: eng.getBlockUiInfos(),
              sectors: agg ? agg.sectors.map((s) => ({ id: s.id, name: s.name, elementCount: s.elementCount })) : [],
              levels: agg ? agg.levels.map((l) => ({ name: l.name, elevation: l.elevation, elementCount: l.elementCount })) : [],
              activeMeasurement: latestMeasurement
            }
          : null;

        const shot = geminiIncludeShot ? eng?.captureScreenshotDataUrl() || null : null;

        const res = await askGeminiAssistant({
          messages: nextHistory,
          context,
          scenes: eng?.getAllLoadedScenes() || [],
          screenshotDataUrl: shot,
          previousInteractionId: interactionIdRef.current
        });

        interactionIdRef.current = res.interactionId;

        const executedLabels: string[] = [];
        for (const a of res.actions) {
          const lbl = executeGeminiAction(a);
          if (lbl) executedLabels.push(lbl);
        }

        setChatMessages((prev) => [
          ...prev,
          {
            id: createClientId(),
            role: 'model',
            text: res.replyText,
            actionsExecuted: executedLabels
          }
        ]);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setChatMessages((prev) => [
          ...prev,
          {
            id: createClientId(),
            role: 'model',
            text: `Não foi possível consultar o Gemini agora: ${msg}`
          }
        ]);
      } finally {
        setGeminiBusy(false);
      }
    },
    [
      chatMessages,
      colorMode,
      executeGeminiAction,
      explodeFactor,
      geminiIncludeShot,
      latestMeasurement,
      lightweightMode,
      selectedCompositeId,
      viewMode
    ]
  );

  return (
    <div
      className={`app-shell${leftCollapsed ? ' left-collapsed' : ''}${rightCollapsed ? ' right-collapsed' : ''}`}
    >
      <TopHeader
        viewMode={viewMode}
        onViewModeChange={(m) => {
          setViewMode(m);
          engineRef.current?.setViewMode(m);
        }}
        onUploadFiles={handleUploadFiles}
        onLoadDemo={handleLoadDemo}
        onLoadAngledDemo={handleLoadAngledDemo}
        onToggleLibrary={() => {
          refreshCacheList();
          setLibraryOpen(true);
        }}
        cacheCount={cacheRecords.length}
        geminiOpen={geminiOpen}
        onToggleGemini={() => setGeminiOpen((v) => !v)}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onOpenHelp={() => setHelpOpen(true)}
      />

      <LeftNavigator
        blocks={blocks}
        isolatedBlockId={isolatedBlockId}
        onToggleBlockVisible={(id, vis) => {
          engineRef.current?.setBlockVisible(id, vis);
          syncSectorAndBlockReactState();
        }}
        onIsolateBlock={(id) => {
          engineRef.current?.isolateBlock(id);
          syncSectorAndBlockReactState();
        }}
        onToggleBlockGhost={(id, ghost) => {
          engineRef.current?.setBlockGhost(id, ghost);
          syncSectorAndBlockReactState();
        }}
        onAlignBlockMode={(id, mode: BlockAlignMode) => {
          engineRef.current?.setBlockAlignMode(id, mode);
          syncSectorAndBlockReactState();
        }}
        onFocusBlock={(id) => engineRef.current?.focusBlock(id)}
        onRemoveBlock={(id) => {
          engineRef.current?.removeBlock(id, true);
          syncSectorAndBlockReactState();
        }}
        onBlockColorChange={(id, hex) => {
          const eng = engineRef.current;
          if (!eng) return;
          const target = eng.getBlockUiInfos().find((b) => b.id === id);
          if (colorMode !== 'block') {
            setColorMode('block');
            eng.setColorMode('block');
          }
          eng.setBlockColor(id, hex);
          if (target) {
            persistCustomColors((prev) => ({
              sectorColors: prev.sectorColors,
              fileColors: { ...prev.fileColors, [target.fileName]: hex }
            }));
          }
          syncSectorAndBlockReactState();
        }}
        sectors={aggregated.sectors}
        hiddenSectors={hiddenSectors}
        ghostSectors={ghostSectors}
        isolatedSector={isolatedSector}
        mepHighlight={mepHighlight}
        onToggleMepHighlight={() => {
          const next = !mepHighlight;
          setMepHighlight(next);
          engineRef.current?.setHighlightMepPreset(next);
          syncSectorAndBlockReactState();
        }}
        onShowAllSectors={() => {
          setMepHighlight(false);
          engineRef.current?.setAllSectorsVisible(true);
          syncSectorAndBlockReactState();
        }}
        onHideAllSectors={() => {
          engineRef.current?.setAllSectorsVisible(false);
          syncSectorAndBlockReactState();
        }}
        onToggleSectorVisible={(id, vis) => {
          engineRef.current?.setSectorVisible(id, vis);
          syncSectorAndBlockReactState();
        }}
        onIsolateSector={(id) => {
          engineRef.current?.isolateSector(id);
          syncSectorAndBlockReactState();
        }}
        onToggleSectorGhost={(id) => {
          engineRef.current?.toggleGhostSector(id);
          syncSectorAndBlockReactState();
        }}
        onSectorColorChange={(id, hex) => {
          const eng = engineRef.current;
          if (!eng) return;
          if (colorMode !== 'sector') {
            setColorMode('sector');
            eng.setColorMode('sector');
          }
          eng.setSectorColor(id, hex);
          persistCustomColors((prev) => ({
            sectorColors: { ...prev.sectorColors, [id]: hex },
            fileColors: prev.fileColors
          }));
          syncSectorAndBlockReactState();
        }}
        colorMode={colorMode}
        onColorModeChange={(m) => {
          setColorMode(m);
          engineRef.current?.setColorMode(m);
        }}
        hasCustomColors={
          Object.keys(customColors.sectorColors).length > 0 ||
          Object.keys(customColors.fileColors).length > 0
        }
        onResetCustomColors={() => {
          engineRef.current?.resetCustomColors();
          persistCustomColors({ sectorColors: {}, fileColors: {} });
          syncSectorAndBlockReactState();
        }}
        explodeFactor={explodeFactor}
        onExplodeChange={(meters) => {
          setExplodeFactor(meters);
          engineRef.current?.setExplodeFactor(meters);
        }}
        clipAxes={clipAxes}
        clipBounds={clipBounds}
        clipValues={clipValues}
        pickClipFaceMode={pickClipFaceMode}
        onTogglePickClipFace={() => {
          const next = !pickClipFaceMode;
          engineRef.current?.setPickClipPlaneMode(next);
          setPickClipFaceMode(next);
        }}
        onClipAxesChange={(partial) => engineRef.current?.setClipAxesRotation(partial, true)}
        onResetClipAxes={() => engineRef.current?.resetClipAxesRotation()}
        onAlignCameraToAxes={() => engineRef.current?.alignCameraToClipAxes()}
        onClipValuesChange={(vals) => {
          setClipValues(vals);
          engineRef.current?.applyClipValues(vals);
        }}
        onResetClips={() => engineRef.current?.resetClipPlanesToBounds()}
        levels={aggregated.levels}
        onApplyFloorCut={(elev) => {
          if (engineRef.current) {
            const ab = engineRef.current.getClipAxisBounds();
            const cur = engineRef.current.currentClipValues || clipValues;
            const next = { ...cur, zMax: Math.max(ab.zMin + 0.1, elev) };
            setClipValues(next);
            engineRef.current.applyClipValues(next);
          }
        }}
      />

      <main
        className="viewport-stage"
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            handleUploadFiles(e.dataTransfer.files);
          }
        }}
      >
        <canvas ref={canvasRef} className="bim-canvas" />
        <div ref={labelsLayerRef} className="dimension-labels-layer" />

        {/* Left & Right Collapse Toggle Buttons */}
        <button
          type="button"
          className="btn btn-xs sidebar-toggle-edge sidebar-toggle-left"
          onClick={() => setLeftCollapsed((v) => !v)}
          aria-label={leftCollapsed ? 'Expandir painel esquerdo' : 'Recolher painel esquerdo'}
        >
          {leftCollapsed ? 'Painel ▸' : '◂ Painel'}
        </button>

        {rightCollapsed && (
          <button
            type="button"
            className="btn btn-xs sidebar-toggle-edge sidebar-toggle-right"
            onClick={() => setRightCollapsed(false)}
          >
            ◂ Inspetor
          </button>
        )}

        {/* Viewport Quick Rail */}
        <div className="viewport-rail" aria-label="Controles rápidos de renderização e vista">
          <div className="rail-group">
            <button
              type="button"
              className="rail-btn"
              title="Enquadrar todos os blocos"
              onClick={() => engineRef.current?.fitView()}
            >
              ⛶
            </button>
            <button
              type="button"
              className={`rail-btn${pickClipFaceMode ? ' is-active' : ''}`}
              title="Capturar Face da edificação para rotacionar os eixos X/Y/Z de corte"
              onClick={() => {
                const next = !pickClipFaceMode;
                engineRef.current?.setPickClipPlaneMode(next);
                setPickClipFaceMode(next);
              }}
            >
              📐
            </button>
            <button
              type="button"
              className={`rail-btn${lightweightMode ? ' is-active' : ''}`}
              title="Modo Leve (alta performance)"
              onClick={() => engineRef.current?.setLightweightMode(!lightweightMode)}
            >
              ⚡
            </button>
            <button
              type="button"
              className={`rail-btn${shadowsEnabled ? ' is-active' : ''}`}
              title="Alternar Sombras"
              onClick={() => {
                const next = !shadowsEnabled;
                setShadowsEnabled(next);
                engineRef.current?.setShadowsEnabled(next);
              }}
            >
              ☀
            </button>
            <button
              type="button"
              className={`rail-btn${showEdges ? ' is-active' : ''}`}
              title="Alternar Arestas CAD"
              onClick={() => {
                const next = !showEdges;
                setShowEdges(next);
                engineRef.current?.setEdgesVisible(next);
              }}
            >
              ⌗
            </button>
            <button
              type="button"
              className={`rail-btn${showGrid ? ' is-active' : ''}`}
              title="Alternar Grade de Referência"
              onClick={() => {
                const next = !showGrid;
                setShowGrid(next);
                engineRef.current?.setGridVisible(next);
              }}
            >
              #
            </button>
            <button
              type="button"
              className={`rail-btn${showSectionGuide ? ' is-active' : ''}`}
              title="Mostrar/ocultar caixa e plano guia de corte"
              onClick={() => {
                const next = !showSectionGuide;
                setShowSectionGuide(next);
                engineRef.current?.setSectionGuideVisible(next);
              }}
            >
              ▭
            </button>
          </div>
        </div>

        {/* 3D Axis Compass + Camera Presets */}
        <div className="compass-widget">
          <svg width="74" height="74" viewBox="-37 -37 74 74" aria-label="Bússola 3D de eixos">
            <circle cx="0" cy="0" r="33" fill="none" stroke="currentColor" strokeOpacity="0.16" />
            <g ref={compassAxesRef} />
          </svg>
          <div className="compass-presets">
            <button type="button" className="btn btn-xs" onClick={() => engineRef.current?.setCameraPreset('iso')}>
              Iso
            </button>
            <button type="button" className="btn btn-xs" onClick={() => engineRef.current?.setCameraPreset('top')}>
              Topo
            </button>
            <button type="button" className="btn btn-xs" onClick={() => engineRef.current?.setCameraPreset('front')}>
              Frente
            </button>
            <button type="button" className="btn btn-xs" onClick={() => engineRef.current?.setCameraPreset('side')}>
              Lado
            </button>
          </div>
        </div>

        {/* Upload Progress Overlay */}
        {uploadProgress && uploadProgress.active && (
          <div className="progress-overlay" role="status" aria-live="polite">
            <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600, fontSize: '0.8rem' }}>
              <span>{uploadProgress.title}</span>
              <span className="mono">{uploadProgress.percent}%</span>
            </div>
            <div className="progress-bar-track">
              <div className="progress-bar-fill" style={{ inlineSize: `${uploadProgress.percent}%` }} />
            </div>
            {uploadProgress.fileItems.map((fi) => (
              <div className="progress-file-item" key={fi.fileName}>
                <span>{fi.fileName}</span>
                <span className="mono">{fi.error ? `Erro: ${fi.error}` : `${fi.percent}% • ${fi.stage}`}</span>
              </div>
            ))}
          </div>
        )}

        {/* Empty Dropzone */}
        {blocks.length === 0 && !uploadProgress && (
          <div className="viewport-empty">
            <div className={`empty-card${dragOver ? ' drag-over' : ''}`}>
              <h2 style={{ margin: '0 0 0.45rem', fontSize: '1.1rem' }}>ParanaBIM — Visualizador IFC &amp; GLB Studio</h2>
              <p className="muted" style={{ margin: 0 }}>
                Arraste arquivos <code>.ifc</code>, <code>.ifczip</code> ou <code>.glb</code> aqui para processar
                em paralelo (1 thread por arquivo) com compressão Meshopt e cache local.
              </p>
              <div className="empty-actions">
                <label className="btn btn-primary" htmlFor="ifc-file-input">
                  Selecionar Arquivos .IFC / .GLB
                </label>
                <button type="button" className="btn" onClick={handleLoadDemo}>
                  Abrir Modelo Demo .IFC
                </button>
                <button type="button" className="btn" onClick={handleLoadAngledDemo}>
                  Abrir Demo + Anexo 30°
                </button>
              </div>
            </div>
          </div>
        )}

        {/* CAD Measurement Toolbox */}
        <CalcToolbox
          measureMode={measureMode}
          onModeChange={(m) => {
            setMeasureMode(m);
            engineRef.current?.setMeasureMode(m);
            if (m !== 'off') setLatestMeasurement(null);
          }}
          onFinishPolygon={() => {
            const res = engineRef.current?.finishPolygonMeasurement();
            if (res) handleMeasuredResult(res);
          }}
          onClear={() => {
            engineRef.current?.clearMeasurement();
            setLatestMeasurement(null);
          }}
          latestResult={latestMeasurement}
          history={metricHistory}
          onClearHistory={() => setMetricHistory([])}
        />

        {/* Chat-Only Gemini IA Drawer */}
        <GeminiDrawer
          open={geminiOpen}
          onClose={() => setGeminiOpen(false)}
          messages={chatMessages}
          busy={geminiBusy}
          includeScreenshot={geminiIncludeShot}
          onToggleScreenshot={setGeminiIncludeShot}
          onSendMessage={handleSendGeminiMessage}
          onClearChat={() => {
            setChatMessages([]);
            interactionIdRef.current = undefined;
          }}
        />
      </main>

      <RightInspector
        selectedInfo={selectedInfo}
        elements={aggregated.elements}
        hasHiddenElements={hasHiddenElements}
        sectorColors={customColors.sectorColors}
        onSelectElement={(cid, zoom) => {
          engineRef.current?.selectElement(cid, zoom);
          setSelectedCompositeId(cid);
        }}
        onMeasureElement={(cid) => {
          const res = engineRef.current?.measureElement(cid);
          if (res) handleMeasuredResult(res);
        }}
        onHideElement={(cid) => {
          engineRef.current?.hideElement(cid);
          setHasHiddenElements(true);
          setSelectedCompositeId(null);
        }}
        onShowAllHidden={() => {
          engineRef.current?.showAllHiddenElements();
          setHasHiddenElements(false);
        }}
        onCollapseRight={() => setRightCollapsed(true)}
      />

      <LibraryModal
        open={libraryOpen}
        onClose={() => setLibraryOpen(false)}
        records={cacheRecords}
        serverModels={serverModels}
        backendOnline={Boolean(backendHealth)}
        onOpenCached={async (id) => {
          const rec = await bimCache.getById(id);
          if (!rec) return;
          if (rec.glbBytes) {
            const glbScene = await parseGlbBuffer(rec.glbBytes.slice(0), {
              blockId: rec.id,
              fileName: rec.fileName,
              fileSizeBytes: rec.fileSizeBytes,
              originalFormat: rec.format,
              originalFileSizeBytes: rec.fileSizeBytes
            });
            attachSceneOrGlb({ kind: 'glb', data: glbScene }, engineRef.current?.getBlockCount() === 0);
            setLibraryOpen(false);
            setStatusBanner(`"${rec.fileName}" carregado direto na GPU via cache GLB Meshopt.`);
          } else if (rec.scene) {
            attachSceneOrGlb({ kind: 'scene', data: rec.scene }, engineRef.current?.getBlockCount() === 0);
            setLibraryOpen(false);
            setStatusBanner(`"${rec.fileName}" restaurado instantaneamente do cache IndexedDB.`);
          }
        }}
        onDownloadCachedGlb={async (id) => {
          const rec = await bimCache.getById(id);
          if (rec?.glbBytes) {
            triggerGlbDownload(rec.glbBytes, rec.fileName);
          }
        }}
        onDeleteCached={async (id) => {
          await bimCache.deleteById(id);
          engineRef.current?.removeBlock(id, true);
          syncSectorAndBlockReactState();
          await refreshCacheList();
        }}
        onClearCache={async () => {
          await bimCache.clearAll();
          engineRef.current?.clearAll();
          syncSectorAndBlockReactState();
          await refreshCacheList();
        }}
        onOpenServerModel={async (srv) => {
          try {
            setLibraryOpen(false);
            setStatusBanner(`Baixando GLB otimizado de "${srv.fileName}"...`);
            const glbBytes = await downloadServerGlbBytes(srv.id);
            const glbScene = await parseGlbBuffer(glbBytes.slice(0), {
              blockId: srv.id,
              fileName: srv.fileName,
              fileSizeBytes: srv.originalBytes,
              originalFormat: srv.format,
              originalFileSizeBytes: srv.originalBytes
            });
            attachSceneOrGlb({ kind: 'glb', data: glbScene }, engineRef.current?.getBlockCount() === 0);
            setStatusBanner(`"${srv.fileName}" carregado do servidor em GLB (${Math.max(1, Math.round(srv.glbBytes / 1024))} KB).`);
          } catch (err) {
            setStatusBanner(err instanceof Error ? err.message : String(err));
          }
        }}
        onDownloadServerGlb={async (srv) => {
          const bytes = await downloadServerGlbBytes(srv.id);
          triggerGlbDownload(bytes, srv.fileName);
        }}
        onDeleteServerModel={async (id) => {
          await deleteServerModel(id);
          engineRef.current?.removeBlock(id, true);
          syncSectorAndBlockReactState();
          await refreshCacheList();
        }}
      />

      <HelpModal open={helpOpen} onClose={() => setHelpOpen(false)} workerConcurrency={bimWorkerPool.maxThreads} />

      <footer className="app-footer">
        <span>{statusBanner}</span>
        <span className="mono">
          {backendHealth
            ? `GLB/Meshopt Server (${backendHealth.maxWorkers} workers)`
            : `Workers Web (${bimWorkerPool.maxThreads} threads)`}{' '}
          • Blocos: {aggregated.visibleBlocks}/{aggregated.blockCount} • Elem:{' '}
          {aggregated.totalElementsWithGeom.toLocaleString('pt-BR')} • Tris:{' '}
          {aggregated.totalTriangles.toLocaleString('pt-BR')}
        </span>
      </footer>
    </div>
  );
}
