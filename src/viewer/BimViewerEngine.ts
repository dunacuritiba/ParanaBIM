import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { computeClipBasis, computeClipRotationFromYUpNormal, isClipAxesRotated } from '../bim/clipMath';
import type { LoadedGlbScene } from '../bim/glbLoader';
import { SECTOR_BY_ID, SECTOR_EXPLODE_RANK } from '../bim/sectors';
import type {
  BimBounds,
  BimSceneMetadata,
  BlockAlignMode,
  BlockUiInfo,
  CameraPreset,
  ClipAxesState,
  ClipAxisBounds,
  ClipValues,
  ColorMode,
  MeasureMode,
  MeasurementResult,
  ParsedBimScene,
  SectorId,
  SectorStat,
  ViewMode,
  WorkerBatchChunk
} from '../types/bim';

const BLOCK_PALETTE = [
  '#38bdf8',
  '#f59e0b',
  '#10b981',
  '#a855f7',
  '#fb7185',
  '#22d3ee',
  '#f97316',
  '#84cc16'
];

const _tmpVec = new THREE.Vector3();
const _tmpForward = new THREE.Vector3();
const _tmpBefore = new THREE.Vector3();
const _tmpAfter = new THREE.Vector3();
const _tmpMatA = new THREE.Matrix4();
const _tmpNormMat = new THREE.Matrix3();

function findElementByTriIndex(
  triRanges: ReadonlyArray<{ startTri: number; endTri: number; elementId: number }>,
  triIdx: number
): number | null {
  if (!triRanges || triRanges.length === 0) return null;
  let lo = 0;
  let hi = triRanges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const range = triRanges[mid];
    if (triIdx < range.startTri) hi = mid - 1;
    else if (triIdx >= range.endTri) lo = mid + 1;
    else return range.elementId;
  }
  return null;
}

interface BatchMeshEntry {
  group: THREE.Object3D;
  mesh: THREE.Mesh;
  edgeLines: THREE.LineSegments | null;
  sectorId: SectorId;
  alphaBucket: number;
  roughness: number;
  metalness: number;
  defaultBaseColor: string;
  triRanges: WorkerBatchChunk['triRanges'];
}

interface ElementSliceRef {
  batchGroup: THREE.Object3D;
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  startIdx: number;
  countIdx: number;
}

interface HiddenSliceBackup {
  idxAttr: THREE.BufferAttribute;
  startIdx: number;
  backup: Uint16Array | Uint32Array;
}

interface BlockEntry {
  id: string;
  scene: BimSceneMetadata;
  group: THREE.Group;
  visible: boolean;
  ghost: boolean;
  alignMode: BlockAlignMode;
  blockColor: string;
  batches: BatchMeshEntry[];
  disposableGeometries: THREE.BufferGeometry[];
  elementLookup: Map<number, BimSceneMetadata['elements'][number]>;
  elementSectorMap: Map<number, SectorId>;
  elementBoundsMap: Map<number, THREE.Box3>;
  elementSlices: Map<number, ElementSliceRef[]>;
  hiddenBackups: Map<number, HiddenSliceBackup[]>;
}

interface DimLabelEntry {
  worldPos: THREE.Vector3;
  el: HTMLDivElement;
}

export interface BimViewerCallbacks {
  onElementSelected?: (compositeId: string | null) => void;
  onMeasured?: (result: MeasurementResult) => void;
  onPerformanceModeChanged?: (state: {
    lightweight: boolean;
    shadows: boolean;
    edges: boolean;
    autoTriggered: boolean;
  }) => void;
  onPickClipPlaneModeChanged?: (enabled: boolean) => void;
  onClipAxesChanged?: (axes: ClipAxesState, bounds: ClipAxisBounds, values: ClipValues) => void;
  onBlocksChanged?: (blocks: BlockUiInfo[]) => void;
}

export class BimViewerEngine {
  readonly canvas: HTMLCanvasElement;
  readonly labelsLayer: HTMLElement | null;
  readonly compassAxesEl: SVGGElement | null;
  readonly callbacks: BimViewerCallbacks;

  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly modelGroup = new THREE.Group();
  readonly helpersGroup = new THREE.Group();
  readonly measureGroup = new THREE.Group();
  readonly selectionHighlightGroup = new THREE.Group();
  readonly pendingMeasureGroup = new THREE.Group();

  readonly perspCamera: THREE.PerspectiveCamera;
  readonly orthoCamera: THREE.OrthographicCamera;
  activeCamera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  readonly controls: OrbitControls;

  viewMode: ViewMode = '3d';
  private orthoHalfHeight = 12;

  private readonly clipPlanes: THREE.Plane[];
  clipAxesRotation: ClipAxesState = {
    rotXDeg: 0,
    rotYDeg: 0,
    rotZDeg: 0,
    sourceElementName: null
  };
  currentClipValues: ClipValues | null = null;

  readonly state = {
    colorMode: 'sector' as ColorMode,
    showEdges: true,
    showGrid: true,
    shadowsEnabled: true,
    lightweightMode: false,
    showSectionGuide: true,
    pickClipPlaneMode: false,
    measureMode: 'off' as MeasureMode,
    explodeFactor: 0,
    hiddenSectors: new Set<SectorId>(),
    ghostSectors: new Set<SectorId>(),
    hiddenElements: new Set<string>(),
    isolatedSector: null as SectorId | null,
    isolatedBlockId: null as string | null,
    selectedCompositeId: null as string | null
  };

  private blocks = new Map<string, BlockEntry>();
  private blockOrder: string[] = [];
  private nextColorSeq = 0;
  private materialPool = new Map<string, THREE.Material>();
  private customSectorColors = new Map<SectorId, string>();
  private customFileColors = new Map<string, string>();
  private totalTriangles = 0;
  private currentShadowMapSize = 2048;
  private userOverrodeLightweight = false;

  private hemiLight!: THREE.HemisphereLight;
  private sunLight!: THREE.DirectionalLight;
  private fillLight!: THREE.DirectionalLight;
  private gridMajor!: THREE.GridHelper;
  private gridMinor!: THREE.GridHelper;
  private shadowGround!: THREE.Mesh;
  private slicePlaneMesh!: THREE.Mesh;
  private sectionBoxWire!: THREE.LineSegments;
  private bgTextures: Record<string, THREE.CanvasTexture> = {};
  private currentTheme: 'dark' | 'light' = 'light';

  private readonly edgeMaterial: THREE.LineBasicMaterial;
  private readonly selectedMaterial: THREE.MeshLambertMaterial;
  private readonly raycaster = new THREE.Raycaster();
  private pointerDownPos: { x: number; y: number } | null = null;

  private measurePoints: THREE.Vector3[] = [];
  private polygonClosed = false;
  private dimensionLabels: DimLabelEntry[] = [];
  private pendingLabels: DimLabelEntry[] = [];

  private zoomVelocity = 0;
  private zoomPointer: { x: number; y: number } | null = null;
  public isCameraMoving = false;
  private isOrbitDragging = false;
  private isPointerDraggingCamera = false;
  private cameraSettleTimer: ReturnType<typeof setTimeout> | null = null;
  private isInteracting = false;
  private deferEdgesDuringMotion = false;
  private lastRenderMs = 0;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private renderRequested = true;
  private currentPixelRatio = 1;
  private lastCompassQuat = new THREE.Quaternion();
  private rafId = 0;
  private disposed = false;
  private resizeObserver: ResizeObserver;
  private envRT: THREE.WebGLRenderTarget | null = null;

  private cameraAnim: {
    startTime: number;
    duration: number;
    fromPos: THREE.Vector3;
    toPos: THREE.Vector3;
    fromTarget: THREE.Vector3;
    toTarget: THREE.Vector3;
    up: THREE.Vector3;
  } | null = null;

  constructor(
    canvas: HTMLCanvasElement,
    labelsLayer: HTMLElement | null,
    compassAxesEl: SVGGElement | null,
    callbacks: BimViewerCallbacks = {}
  ) {
    this.canvas = canvas;
    this.labelsLayer = labelsLayer;
    this.compassAxesEl = compassAxesEl;
    this.callbacks = callbacks;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance'
    });
    this.renderer.localClippingEnabled = false;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;

    this.scene = new THREE.Scene();
    this.scene.background = this.getStudioBackgroundTexture('light');
    this.selectionHighlightGroup.name = 'selection_highlight';
    this.measureGroup.add(this.pendingMeasureGroup);
    this.scene.add(this.modelGroup, this.selectionHighlightGroup, this.helpersGroup, this.measureGroup);

    const w = canvas.clientWidth || 800;
    const h = canvas.clientHeight || 600;
    const aspect = w / Math.max(1, h);

    this.perspCamera = new THREE.PerspectiveCamera(45, aspect, 0.1, 5000);
    this.perspCamera.position.set(18, 16, 18);

    this.orthoCamera = new THREE.OrthographicCamera(
      -this.orthoHalfHeight * aspect,
      this.orthoHalfHeight * aspect,
      this.orthoHalfHeight,
      -this.orthoHalfHeight,
      -1000,
      5000
    );

    this.activeCamera = this.perspCamera;
    this.controls = new OrbitControls(this.activeCamera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.rotateSpeed = 0.38;
    this.controls.panSpeed = 0.65;
    this.controls.zoomSpeed = 0.38;
    this.controls.screenSpacePanning = true;
    this.controls.zoomToCursor = true;
    this.controls.minDistance = 0.25;
    this.controls.maxDistance = 3000;

    this.clipPlanes = [
      new THREE.Plane(new THREE.Vector3(0, -1, 0), 1000),
      new THREE.Plane(new THREE.Vector3(0, 1, 0), 1000),
      new THREE.Plane(new THREE.Vector3(-1, 0, 0), 1000),
      new THREE.Plane(new THREE.Vector3(1, 0, 0), 1000),
      new THREE.Plane(new THREE.Vector3(0, 0, 1), 1000),
      new THREE.Plane(new THREE.Vector3(0, 0, -1), 1000)
    ];

    this.edgeMaterial = new THREE.LineBasicMaterial({
      color: 0x0b0f17,
      transparent: true,
      opacity: 0.34,
      clippingPlanes: this.clipPlanes
    });

    this.selectedMaterial = new THREE.MeshLambertMaterial({
      color: 0x38bdf8,
      emissive: 0x0284c7,
      emissiveIntensity: 0.55,
      side: THREE.DoubleSide,
      clippingPlanes: this.clipPlanes,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2
    });

    this.setupStudioEnvironment();
    this.setupLights();
    this.setupHelpers();

    this.resizeObserver = new ResizeObserver(() => this.handleResize(true));
    this.resizeObserver.observe(canvas.parentElement || canvas);

    this.bindEvents();
    this.applyTargetPixelRatio();
    this.handleResize(false);
    this.animate();
  }

  private setupStudioEnvironment(): void {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x1e293b);

    const overhead = new THREE.Mesh(
      new THREE.PlaneGeometry(24, 24),
      new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide })
    );
    overhead.position.set(0, 12, 0);
    overhead.rotation.x = Math.PI / 2;

    const warmSide = new THREE.Mesh(
      new THREE.PlaneGeometry(18, 12),
      new THREE.MeshBasicMaterial({ color: 0xfef3c7, side: THREE.DoubleSide })
    );
    warmSide.position.set(12, 4, 8);
    warmSide.lookAt(0, 0, 0);

    const coolSide = new THREE.Mesh(
      new THREE.PlaneGeometry(18, 12),
      new THREE.MeshBasicMaterial({ color: 0x93c5fd, side: THREE.DoubleSide })
    );
    coolSide.position.set(-14, 3, -8);
    coolSide.lookAt(0, 0, 0);

    envScene.add(overhead, warmSide, coolSide);
    this.envRT = pmrem.fromScene(envScene, 0.04);
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = 0.55;

    for (const child of envScene.children) {
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        (child.material as THREE.Material).dispose();
      }
    }
    pmrem.dispose();
  }

  private setupLights(): void {
    this.hemiLight = new THREE.HemisphereLight(0xf8fafc, 0xcbd5e1, 1.05);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfffbeb, 1.55);
    this.sunLight.position.set(24, 38, 26);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.025;
    this.scene.add(this.sunLight, this.sunLight.target);

    this.fillLight = new THREE.DirectionalLight(0xbae6fd, 0.48);
    this.fillLight.position.set(-22, 16, -24);
    this.scene.add(this.fillLight);
  }

  private setupHelpers(): void {
    this.gridMajor = new THREE.GridHelper(60, 12, 0x38bdf8, 0x475569);
    (this.gridMajor.material as THREE.Material).transparent = true;
    (this.gridMajor.material as THREE.Material).opacity = 0.24;

    this.gridMinor = new THREE.GridHelper(60, 60, 0x334155, 0x334155);
    (this.gridMinor.material as THREE.Material).transparent = true;
    (this.gridMinor.material as THREE.Material).opacity = 0.09;

    this.shadowGround = new THREE.Mesh(
      new THREE.PlaneGeometry(120, 120),
      new THREE.ShadowMaterial({ opacity: 0.22 })
    );
    this.shadowGround.rotation.x = -Math.PI / 2;
    this.shadowGround.receiveShadow = true;

    const sliceGeo = new THREE.PlaneGeometry(1, 1);
    sliceGeo.rotateX(-Math.PI / 2);
    this.slicePlaneMesh = new THREE.Mesh(
      sliceGeo,
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.12,
        side: THREE.DoubleSide,
        depthWrite: false
      })
    );
    this.slicePlaneMesh.visible = false;

    const sliceBorder = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 0.01, 1)),
      new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.78 })
    );
    this.slicePlaneMesh.add(sliceBorder);

    this.sectionBoxWire = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
      new THREE.LineBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.72 })
    );
    this.sectionBoxWire.visible = false;

    this.helpersGroup.add(
      this.gridMinor,
      this.gridMajor,
      this.shadowGround,
      this.slicePlaneMesh,
      this.sectionBoxWire
    );
  }

  private readonly onControlsStart = () => {
    this.cameraAnim = null;
    this.zoomVelocity = 0;
    this.isOrbitDragging = true;
    this.markInteracting();
    this.requestRender();
  };

  private readonly onControlsEnd = () => {
    this.isOrbitDragging = false;
    this.isPointerDraggingCamera = false;
    this.scheduleCameraSettle();
  };

  private readonly onControlsChange = () => {
    this.requestRender();
  };

  private readonly onCanvasWheel = (e: WheelEvent) => {
    e.preventDefault();
    e.stopPropagation();

    this.cameraAnim = null;
    let delta = e.deltaY;
    if (e.deltaMode === 1) delta *= 16;
    else if (e.deltaMode === 2) delta *= 240;
    delta = Math.max(-120, Math.min(120, delta));

    this.zoomVelocity = Math.max(-0.16, Math.min(0.16, this.zoomVelocity + delta * 0.00036));
    this.zoomPointer = { x: e.clientX, y: e.clientY };
    this.markCameraMoving();
    this.markInteracting();
    this.requestRender();
  };

  private readonly onPointerDown = (e: PointerEvent) => {
    this.isPointerDraggingCamera = false;
    if (e.button === 0) {
      this.pointerDownPos = { x: e.clientX, y: e.clientY };
    } else if (e.button === 1 || e.button === 2) {
      // Botão do meio/direito inicia Pan imediatamente
      this.markCameraMoving();
    }
  };

  private readonly onPointerMove = (e: PointerEvent) => {
    if (this.pointerDownPos && e.buttons !== 0) {
      const dist = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
      if (dist > 4) {
        this.isPointerDraggingCamera = true;
        this.markCameraMoving();
      }
    }

    // Bloqueia qualquer cálculo de hover/seleção do Raycaster durante zoom ou rotação da câmera
    if (this.isCameraMoving || this.isPointerDraggingCamera) {
      return;
    }
  };

  private readonly onPointerUp = (e: PointerEvent) => {
    const wasDraggingCamera = this.isPointerDraggingCamera;
    this.isPointerDraggingCamera = false;
    if (e.button !== 0 || !this.pointerDownPos) return;
    const dist = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
    this.pointerDownPos = null;
    if (!wasDraggingCamera && dist <= 5) {
      this.handleCanvasClick(e);
    }
  };

  private bindEvents(): void {
    this.controls.addEventListener('start', this.onControlsStart);
    this.controls.addEventListener('end', this.onControlsEnd);
    this.controls.addEventListener('change', this.onControlsChange);
    this.canvas.addEventListener('wheel', this.onCanvasWheel, { passive: false, capture: true });
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove, { passive: true });
    this.canvas.addEventListener('pointerup', this.onPointerUp);
  }

  private markCameraMoving(): void {
    this.isCameraMoving = true;
    this.scheduleCameraSettle();
  }

  private scheduleCameraSettle(): void {
    if (this.cameraSettleTimer) clearTimeout(this.cameraSettleTimer);
    this.cameraSettleTimer = setTimeout(() => {
      if (this.disposed) return;
      if (this.isOrbitDragging || this.cameraAnim || Math.abs(this.zoomVelocity) >= 1e-4) {
        this.scheduleCameraSettle();
        return;
      }
      this.isCameraMoving = false;
    }, 115);
  }

  requestRender(): void {
    this.renderRequested = true;
  }

  private invalidateShadows(): void {
    if (this.state.shadowsEnabled) {
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.requestRender();
  }

  private applyTargetPixelRatio(): void {
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    let target: number;
    if (this.state.lightweightMode || (this.isInteracting && this.totalTriangles > 180_000)) {
      target = 1;
    } else if (this.totalTriangles > 500_000) {
      target = Math.min(dpr, 1.35);
    } else {
      target = Math.min(dpr, 2);
    }

    if (Math.abs(target - this.currentPixelRatio) > 0.01) {
      this.currentPixelRatio = target;
      this.renderer.setPixelRatio(target);
      this.handleResize(false);
    }
  }

  private markInteracting(): void {
    if (!this.isInteracting) {
      this.isInteracting = true;
      this.applyTargetPixelRatio();
      if (this.totalTriangles > 300_000 && this.lastRenderMs > 16) {
        this.deferEdgesDuringMotion = true;
        this.syncBatchedEdgesVisibility();
      }
    }

    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      if (this.disposed) return;
      this.isInteracting = false;
      this.deferEdgesDuringMotion = false;
      this.applyTargetPixelRatio();
      this.syncBatchedEdgesVisibility();
      this.requestRender();
    }, 135);
  }

  private handleResize(forceRender = true): void {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const width = Math.max(1, parent.clientWidth);
    const height = Math.max(1, parent.clientHeight);
    const aspect = width / height;

    this.renderer.setSize(width, height, false);
    this.perspCamera.aspect = aspect;
    this.perspCamera.updateProjectionMatrix();

    this.orthoCamera.left = -this.orthoHalfHeight * aspect;
    this.orthoCamera.right = this.orthoHalfHeight * aspect;
    this.orthoCamera.top = this.orthoHalfHeight;
    this.orthoCamera.bottom = -this.orthoHalfHeight;
    this.orthoCamera.updateProjectionMatrix();

    if (forceRender) {
      this.requestRender();
    }
  }

  private readonly animate = () => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.animate);

    const zoomMoved = this.stepZoomInertia();
    const camMoved = this.stepCameraAnimation();
    const controlsMoved = this.controls.update();

    if (zoomMoved || camMoved || controlsMoved) {
      this.markCameraMoving();
    }

    if (this.renderRequested || zoomMoved || camMoved || controlsMoved) {
      this.renderRequested = false;
      this.updateCompass();
      if (this.renderer.shadowMap.enabled && this.sunLight?.castShadow && !this.sunLight.shadow.map) {
        this.renderer.shadowMap.needsUpdate = true;
      }
      const t0 = performance.now();
      this.renderer.render(this.scene, this.activeCamera);
      this.lastRenderMs = performance.now() - t0;
      this.updateDimensionLabels();
    }
  };

  private stepZoomInertia(): boolean {
    if (Math.abs(this.zoomVelocity) < 1e-4) {
      this.zoomVelocity = 0;
      return false;
    }

    const step = this.zoomVelocity * 0.22;
    this.zoomVelocity *= 0.78;
    const scale = Math.exp(step);

    const rect = this.canvas.getBoundingClientRect();
    const ptr = this.zoomPointer;
    const ndcX = ptr ? ((ptr.x - rect.left) / Math.max(1, rect.width)) * 2 - 1 : 0;
    const ndcY = ptr ? -((ptr.y - rect.top) / Math.max(1, rect.height)) * 2 + 1 : 0;

    if (this.activeCamera instanceof THREE.OrthographicCamera) {
      _tmpBefore.set(ndcX, ndcY, 0).unproject(this.orthoCamera);
      this.orthoCamera.zoom = THREE.MathUtils.clamp(this.orthoCamera.zoom / scale, 0.08, 120);
      this.orthoCamera.updateProjectionMatrix();
      _tmpAfter.set(ndcX, ndcY, 0).unproject(this.orthoCamera);
      _tmpVec.subVectors(_tmpBefore, _tmpAfter);
      this.orthoCamera.position.add(_tmpVec);
      this.controls.target.add(_tmpVec);
    } else {
      const target = this.controls.target;
      const offset = _tmpVec.subVectors(this.perspCamera.position, target);
      const dist = offset.length();
      const newDist = THREE.MathUtils.clamp(dist * scale, 0.25, 3000);
      const ratio = newDist / Math.max(1e-6, dist);

      if (Math.abs(ndcX) > 1e-4 || Math.abs(ndcY) > 1e-4) {
        _tmpBefore.set(ndcX, ndcY, 0.5).unproject(this.perspCamera);
        const rayDir = _tmpBefore.sub(this.perspCamera.position).normalize();
        this.perspCamera.getWorldDirection(_tmpForward);
        const cosAngle = Math.max(0.25, rayDir.dot(_tmpForward));
        const planeHit = this.perspCamera.position.clone().addScaledVector(rayDir, dist / cosAngle);
        const shift = planeHit.sub(target).multiplyScalar(1 - ratio);
        target.add(shift);
        this.perspCamera.position.copy(target).addScaledVector(offset, ratio);
      } else {
        this.perspCamera.position.copy(target).addScaledVector(offset, ratio);
      }
      this.perspCamera.updateMatrixWorld();
    }

    return true;
  }

  private stepCameraAnimation(): boolean {
    if (!this.cameraAnim) return false;
    const elapsed = performance.now() - this.cameraAnim.startTime;
    const t = Math.min(1, elapsed / this.cameraAnim.duration);
    const ease = 1 - Math.pow(1 - t, 3);

    this.activeCamera.position.lerpVectors(this.cameraAnim.fromPos, this.cameraAnim.toPos, ease);
    this.controls.target.lerpVectors(this.cameraAnim.fromTarget, this.cameraAnim.toTarget, ease);
    this.activeCamera.up.copy(this.cameraAnim.up);
    this.activeCamera.lookAt(this.controls.target);

    if (t >= 1) this.cameraAnim = null;
    return true;
  }

  private updateCompass(): void {
    if (!this.compassAxesEl) return;
    const q = this.activeCamera.quaternion;
    if (
      Math.abs(q.x - this.lastCompassQuat.x) < 1e-4 &&
      Math.abs(q.y - this.lastCompassQuat.y) < 1e-4 &&
      Math.abs(q.z - this.lastCompassQuat.z) < 1e-4 &&
      Math.abs(q.w - this.lastCompassQuat.w) < 1e-4
    ) {
      return;
    }
    this.lastCompassQuat.copy(q);

    const inv = q.clone().invert();
    const axes = [
      { label: 'X', vec: new THREE.Vector3(1, 0, 0), color: '#ef4444' },
      { label: 'Y', vec: new THREE.Vector3(0, 0, -1), color: '#22c55e' },
      { label: 'Z', vec: new THREE.Vector3(0, 1, 0), color: '#38bdf8' }
    ]
      .map((a) => {
        const p = a.vec.applyQuaternion(inv);
        return { ...a, x: p.x * 29, y: -p.y * 29, z: p.z };
      })
      .sort((a, b) => a.z - b.z);

    this.compassAxesEl.replaceChildren();
    const ns = 'http://www.w3.org/2000/svg';
    for (const axis of axes) {
      const line = document.createElementNS(ns, 'line');
      line.setAttribute('x1', '0');
      line.setAttribute('y1', '0');
      line.setAttribute('x2', axis.x.toFixed(1));
      line.setAttribute('y2', axis.y.toFixed(1));
      line.setAttribute('stroke', axis.color);
      line.setAttribute('stroke-width', '2.4');
      line.setAttribute('stroke-linecap', 'round');

      const dot = document.createElementNS(ns, 'circle');
      dot.setAttribute('cx', axis.x.toFixed(1));
      dot.setAttribute('cy', axis.y.toFixed(1));
      dot.setAttribute('r', '7.5');
      dot.setAttribute('fill', axis.color);

      const text = document.createElementNS(ns, 'text');
      text.setAttribute('x', axis.x.toFixed(1));
      text.setAttribute('y', (axis.y + 3).toFixed(1));
      text.setAttribute('text-anchor', 'middle');
      text.setAttribute('font-size', '9');
      text.setAttribute('font-weight', '700');
      text.setAttribute('fill', '#04131e');
      text.textContent = axis.label;

      this.compassAxesEl.append(line, dot, text);
    }
  }

  private getStudioBackgroundTexture(theme: 'dark' | 'light'): THREE.CanvasTexture {
    if (this.bgTextures[theme]) return this.bgTextures[theme];

    const c = document.createElement('canvas');
    c.width = 2;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    const grad = ctx.createLinearGradient(0, 0, 0, 256);
    if (theme === 'light') {
      grad.addColorStop(0, '#f8fafc');
      grad.addColorStop(0.55, '#eef3f9');
      grad.addColorStop(1, '#dde6f0');
    } else {
      grad.addColorStop(0, '#222731');
      grad.addColorStop(0.52, '#181c23');
      grad.addColorStop(1, '#111318');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 2, 256);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    this.bgTextures[theme] = tex;
    return tex;
  }

  setTheme(theme: 'dark' | 'light'): void {
    this.currentTheme = theme;
    this.scene.background = this.getStudioBackgroundTexture(theme);
    if (theme === 'light') {
      this.edgeMaterial.color.setHex(0x1e293b);
      this.edgeMaterial.opacity = this.viewMode.startsWith('2d') ? 0.58 : 0.30;
      (this.gridMajor.material as THREE.Material).opacity = 0.28;
      (this.gridMinor.material as THREE.Material).opacity = 0.14;
      (this.shadowGround.material as THREE.Material).opacity = 0.14;
      this.hemiLight.groundColor.setHex(0xcbd5e1);
      this.hemiLight.intensity = 1.05;
      this.scene.environmentIntensity = 0.65;
    } else {
      this.edgeMaterial.color.setHex(0x0b0f17);
      this.edgeMaterial.opacity = this.viewMode.startsWith('2d') ? 0.68 : 0.34;
      (this.gridMajor.material as THREE.Material).opacity = 0.24;
      (this.gridMinor.material as THREE.Material).opacity = 0.09;
      (this.shadowGround.material as THREE.Material).opacity = 0.22;
      this.hemiLight.groundColor.setHex(0x334155);
      this.hemiLight.intensity = 0.95;
      this.scene.environmentIntensity = 0.65;
    }
    this.requestRender();
  }

  private getPooledMaterial(
    baseColorHex: string,
    alpha: number,
    roughness: number,
    metalness: number,
    isGhost: boolean,
    isLineOnly: boolean
  ): THREE.Material {
    const effOpacity = isGhost ? Math.min(alpha, 0.16) : alpha;
    const isTransparent = effOpacity < 0.99;
    const lightFlag = this.state.lightweightMode ? 1 : 0;
    const key = `${lightFlag}|${isLineOnly ? 'L' : 'M'}|${baseColorHex}|${effOpacity.toFixed(2)}|${roughness.toFixed(2)}|${metalness.toFixed(2)}|${isGhost ? 1 : 0}`;
    const existing = this.materialPool.get(key);
    if (existing) return existing;

    let mat: THREE.Material;
    if (isLineOnly) {
      mat = new THREE.LineBasicMaterial({
        color: new THREE.Color(baseColorHex),
        transparent: isTransparent,
        opacity: effOpacity,
        clippingPlanes: this.clipPlanes
      });
    } else if (this.state.lightweightMode) {
      mat = new THREE.MeshLambertMaterial({
        color: new THREE.Color(baseColorHex),
        transparent: isTransparent,
        opacity: effOpacity,
        depthWrite: !isTransparent,
        side: THREE.DoubleSide,
        clippingPlanes: this.clipPlanes
      });
    } else {
      mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(baseColorHex),
        roughness,
        metalness,
        transparent: isTransparent,
        opacity: effOpacity,
        depthWrite: !isTransparent,
        side: THREE.DoubleSide,
        clippingPlanes: this.clipPlanes,
        envMapIntensity: 0.72
      });
    }
    this.materialPool.set(key, mat);
    return mat;
  }

  private prepareBlockScaffold(sceneMeta: BimSceneMetadata) {
    const blockId = sceneMeta.summary.id;
    const existingColor = this.blocks.get(blockId)?.blockColor;
    if (this.blocks.has(blockId)) {
      this.removeBlock(blockId, false);
    }

    const blockColor =
      existingColor ||
      this.customFileColors.get(sceneMeta.summary.fileName) ||
      BLOCK_PALETTE[this.nextColorSeq++ % BLOCK_PALETTE.length];
    const blockGroup = new THREE.Group();
    blockGroup.name = `block_${blockId}`;

    const elementLookup = new Map<number, BimSceneMetadata['elements'][number]>();
    const elementSectorMap = new Map<number, SectorId>();
    for (const el of sceneMeta.elements) {
      elementLookup.set(el.id, el);
      elementSectorMap.set(el.id, el.sectorId);
    }

    return {
      blockId,
      blockColor,
      blockGroup,
      elementLookup,
      elementSectorMap,
      elementBoundsMap: new Map<number, THREE.Box3>(),
      elementSlices: new Map<number, ElementSliceRef[]>()
    };
  }

  private recordBatchMappings(
    batchGroup: THREE.Object3D,
    mesh: THREE.Mesh,
    geometry: THREE.BufferGeometry,
    elIdxEntries: Array<[number, number, number]>,
    elBoundsEntries: Array<[number, [number, number, number, number, number, number]]>,
    elementSlices: Map<number, ElementSliceRef[]>,
    elementBoundsMap: Map<number, THREE.Box3>
  ): void {
    for (const [elId, startIdx, countIdx] of elIdxEntries) {
      let list = elementSlices.get(elId);
      if (!list) {
        list = [];
        elementSlices.set(elId, list);
      }
      list.push({ batchGroup, mesh, geometry, startIdx, countIdx });
    }

    for (const [elId, [bMinX, bMinY, bMinZ, bMaxX, bMaxY, bMaxZ]] of elBoundsEntries) {
      const bBox = new THREE.Box3(
        new THREE.Vector3(bMinX, bMinY, bMinZ),
        new THREE.Vector3(bMaxX, bMaxY, bMaxZ)
      );
      const existing = elementBoundsMap.get(elId);
      if (existing) existing.union(bBox);
      else elementBoundsMap.set(elId, bBox);
    }
  }

  private finalizeBlockEntry(entry: BlockEntry): BlockUiInfo {
    this.modelGroup.add(entry.group);
    this.blocks.set(entry.id, entry);
    this.blockOrder.push(entry.id);

    this.recomputeTriangleBudget();
    this.repositionBlocks();
    this.refreshVisualState();
    this.updateEnvironmentToBounds();
    this.emitBlocksChanged();

    return this.toBlockUiInfo(entry);
  }

  addScene(sceneData: ParsedBimScene, alignMode: BlockAlignMode = 'world'): BlockUiInfo {
    const scaffold = this.prepareBlockScaffold(sceneData);
    const disposableGeometries: THREE.BufferGeometry[] = [];
    const batches: BatchMeshEntry[] = [];

    for (const batch of sceneData.batches) {
      if (batch.positions.length === 0 || batch.indices.length === 0) continue;

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(batch.positions, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(batch.normals, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(batch.colors, 3));
      geo.setIndex(new THREE.BufferAttribute(batch.indices, 1));
      geo.boundingBox = new THREE.Box3(
        new THREE.Vector3(...batch.boxMin),
        new THREE.Vector3(...batch.boxMax)
      );
      geo.boundingSphere = new THREE.Sphere(
        new THREE.Vector3(...batch.sphereCenter),
        batch.sphereRadius
      );
      disposableGeometries.push(geo);

      const isTransparent = batch.alphaBucket < 0.99;
      const mat = this.getPooledMaterial(
        batch.defaultBaseColor,
        batch.alphaBucket,
        batch.roughness,
        batch.metalness,
        false,
        false
      );

      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = !isTransparent;
      mesh.receiveShadow = !isTransparent;
      mesh.frustumCulled = false;
      mesh.userData = {
        isBatched: true,
        blockId: scaffold.blockId,
        sectorId: batch.sectorId,
        triRanges: batch.triRanges
      };

      this.recordBatchMappings(
        mesh,
        mesh,
        geo,
        batch.elIdxEntries,
        batch.elBoundsEntries,
        scaffold.elementSlices,
        scaffold.elementBoundsMap
      );

      let edgeLines: THREE.LineSegments | null = null;
      if (batch.edgePositions && batch.edgePositions.length > 0) {
        const eGeo = new THREE.BufferGeometry();
        eGeo.setAttribute('position', new THREE.Float32BufferAttribute(batch.edgePositions, 3));
        disposableGeometries.push(eGeo);
        edgeLines = new THREE.LineSegments(eGeo, this.edgeMaterial);
        edgeLines.frustumCulled = false;
        edgeLines.visible = this.state.showEdges && !this.state.lightweightMode;
        mesh.add(edgeLines);
      }

      scaffold.blockGroup.add(mesh);
      batches.push({
        group: mesh,
        mesh,
        edgeLines,
        sectorId: batch.sectorId,
        alphaBucket: batch.alphaBucket,
        roughness: batch.roughness,
        metalness: batch.metalness,
        defaultBaseColor: batch.defaultBaseColor,
        triRanges: batch.triRanges
      });
    }

    return this.finalizeBlockEntry({
      id: scaffold.blockId,
      scene: {
        summary: sceneData.summary,
        elements: sceneData.elements,
        propertySets: sceneData.propertySets
      },
      group: scaffold.blockGroup,
      visible: true,
      ghost: false,
      alignMode,
      blockColor: scaffold.blockColor,
      batches,
      disposableGeometries,
      elementLookup: scaffold.elementLookup,
      elementSectorMap: scaffold.elementSectorMap,
      elementBoundsMap: scaffold.elementBoundsMap,
      elementSlices: scaffold.elementSlices,
      hiddenBackups: new Map()
    });
  }

  addGlbScene(glbScene: LoadedGlbScene, alignMode: BlockAlignMode = 'world'): BlockUiInfo {
    const scaffold = this.prepareBlockScaffold(glbScene);
    const batches: BatchMeshEntry[] = [];

    for (const batch of glbScene.batches) {
      const isTransparent = batch.alphaBucket < 0.99;
      const mat = this.getPooledMaterial(
        batch.defaultBaseColor,
        batch.alphaBucket,
        batch.roughness,
        batch.metalness,
        false,
        false
      );

      const mesh = batch.mesh;
      mesh.castShadow = !isTransparent;
      mesh.receiveShadow = !isTransparent;
      mesh.frustumCulled = false;
      mesh.material = mat;
      mesh.userData = {
        isBatched: true,
        blockId: scaffold.blockId,
        sectorId: batch.sectorId,
        triRanges: batch.triRanges
      };

      this.recordBatchMappings(
        batch.group,
        mesh,
        mesh.geometry,
        batch.elIdxEntries,
        batch.elBoundsEntries,
        scaffold.elementSlices,
        scaffold.elementBoundsMap
      );

      if (batch.edgeLines) {
        batch.edgeLines.material = this.edgeMaterial;
        batch.edgeLines.frustumCulled = false;
        batch.edgeLines.visible = this.state.showEdges && !this.state.lightweightMode;
      }

      scaffold.blockGroup.add(batch.group);
      batches.push({
        group: batch.group,
        mesh,
        edgeLines: batch.edgeLines,
        sectorId: batch.sectorId,
        alphaBucket: batch.alphaBucket,
        roughness: batch.roughness,
        metalness: batch.metalness,
        defaultBaseColor: batch.defaultBaseColor,
        triRanges: batch.triRanges
      });
    }

    return this.finalizeBlockEntry({
      id: scaffold.blockId,
      scene: {
        summary: glbScene.summary,
        elements: glbScene.elements,
        propertySets: glbScene.propertySets
      },
      group: scaffold.blockGroup,
      visible: true,
      ghost: false,
      alignMode,
      blockColor: scaffold.blockColor,
      batches,
      disposableGeometries: glbScene.disposableGeometries,
      elementLookup: scaffold.elementLookup,
      elementSectorMap: scaffold.elementSectorMap,
      elementBoundsMap: scaffold.elementBoundsMap,
      elementSlices: scaffold.elementSlices,
      hiddenBackups: new Map()
    });
  }

  removeBlock(blockId: string, updateScene = true): boolean {
    const block = this.blocks.get(blockId);
    if (!block) return false;

    this.modelGroup.remove(block.group);
    for (const g of block.disposableGeometries) {
      g.dispose();
    }
    this.blocks.delete(blockId);
    this.blockOrder = this.blockOrder.filter((id) => id !== blockId);

    if (this.state.isolatedBlockId === blockId) {
      this.state.isolatedBlockId = null;
    }
    if (this.state.selectedCompositeId?.startsWith(`${blockId}:`)) {
      this.state.selectedCompositeId = null;
      this.callbacks.onElementSelected?.(null);
    }

    this.recomputeTriangleBudget();

    if (updateScene) {
      if (this.blocks.size > 0) {
        this.repositionBlocks();
        this.refreshVisualState();
        this.updateEnvironmentToBounds();
      } else {
        this.clearMeasurement();
        this.syncSelectionHighlight();
        this.slicePlaneMesh.visible = false;
        this.sectionBoxWire.visible = false;
        this.renderer.localClippingEnabled = false;
        this.requestRender();
      }
      this.emitBlocksChanged();
    }
    return true;
  }

  clearAll(): void {
    for (const id of [...this.blockOrder]) {
      this.removeBlock(id, false);
    }
    this.clearMeasurement();
    this.syncSelectionHighlight();
    this.slicePlaneMesh.visible = false;
    this.sectionBoxWire.visible = false;
    this.renderer.localClippingEnabled = false;
    this.emitBlocksChanged();
    this.requestRender();
  }

  private toBlockUiInfo(b: BlockEntry): BlockUiInfo {
    return {
      id: b.id,
      fileName: b.scene.summary.fileName,
      format: b.scene.summary.format,
      sourceFormat: b.scene.summary.sourceFormat,
      visible: b.visible,
      ghost: b.ghost,
      alignMode: b.alignMode,
      color: b.blockColor,
      triangleCount: b.scene.summary.triangleCount,
      elementsWithGeometry: b.scene.summary.elementsWithGeometry,
      fileSizeBytes: b.scene.summary.fileSizeBytes,
      glbByteLength: b.scene.summary.glbByteLength
    };
  }

  private emitBlocksChanged(): void {
    this.callbacks.onBlocksChanged?.(this.getBlockUiInfos());
  }

  getBlockUiInfos(): BlockUiInfo[] {
    return this.blockOrder
      .map((id) => this.blocks.get(id))
      .filter((b): b is BlockEntry => Boolean(b))
      .map((b) => this.toBlockUiInfo(b));
  }

  setBlockVisible(blockId: string, visible: boolean): void {
    const block = this.blocks.get(blockId);
    if (!block) return;
    block.visible = visible;
    this.recomputeTriangleBudget();
    this.refreshVisualState();
    this.emitBlocksChanged();
  }

  isolateBlock(blockId: string | null): void {
    this.state.isolatedBlockId = this.state.isolatedBlockId === blockId ? null : blockId;
    this.recomputeTriangleBudget();
    this.refreshVisualState();
    this.emitBlocksChanged();
  }

  setBlockGhost(blockId: string, ghost: boolean): void {
    const block = this.blocks.get(blockId);
    if (!block) return;
    block.ghost = ghost;
    this.refreshVisualState(false);
    this.emitBlocksChanged();
  }

  setBlockAlignMode(blockId: string, mode: BlockAlignMode): void {
    const block = this.blocks.get(blockId);
    if (!block) return;
    block.alignMode = mode;
    this.repositionBlocks();
    this.updateEnvironmentToBounds();
    this.syncSelectionHighlight();
    this.invalidateShadows();
    this.emitBlocksChanged();
  }

  focusBlock(blockId: string): void {
    const block = this.blocks.get(blockId);
    if (!block) return;
    const sb = block.scene.summary.bounds;
    const pos = block.group.position;
    const bounds: BimBounds = {
      minX: sb.minX + pos.x,
      minY: sb.minY + pos.y,
      minZ: sb.minZ + pos.z,
      maxX: sb.maxX + pos.x,
      maxY: sb.maxY + pos.y,
      maxZ: sb.maxZ + pos.z,
      originOffsetX: sb.originOffsetX,
      originOffsetY: sb.originOffsetY,
      originOffsetZ: sb.originOffsetZ
    };
    this.fitBounds(bounds);
  }

  setCustomColors(sectorColors: Partial<Record<SectorId, string>>, fileColors: Record<string, string>): void {
    this.customSectorColors.clear();
    for (const [secId, hex] of Object.entries(sectorColors)) {
      if (hex) this.customSectorColors.set(secId as SectorId, hex);
    }
    this.customFileColors.clear();
    for (const [fileName, hex] of Object.entries(fileColors)) {
      if (hex) this.customFileColors.set(fileName, hex);
    }
    for (const block of this.blocks.values()) {
      const override = this.customFileColors.get(block.scene.summary.fileName);
      if (override) block.blockColor = override;
    }
    this.refreshVisualState(false);
    this.emitBlocksChanged();
  }

  setBlockColor(blockId: string, hexColor: string): void {
    const block = this.blocks.get(blockId);
    if (!block) return;
    block.blockColor = hexColor;
    this.customFileColors.set(block.scene.summary.fileName, hexColor);
    this.refreshVisualState(false);
    this.emitBlocksChanged();
  }

  setSectorColor(sectorId: SectorId, hexColor: string): void {
    this.customSectorColors.set(sectorId, hexColor);
    this.refreshVisualState(false);
  }

  getSectorColor(sectorId: SectorId): string {
    return this.customSectorColors.get(sectorId) || SECTOR_BY_ID.get(sectorId)?.color || '#94a3b8';
  }

  resetCustomColors(): void {
    this.customSectorColors.clear();
    this.customFileColors.clear();
    let idx = 0;
    for (const id of this.blockOrder) {
      const block = this.blocks.get(id);
      if (block) {
        block.blockColor = BLOCK_PALETTE[idx++ % BLOCK_PALETTE.length];
      }
    }
    this.refreshVisualState(false);
    this.emitBlocksChanged();
  }

  getBlockCount(): number {
    return this.blocks.size;
  }

  private recomputeTriangleBudget(): void {
    let tris = 0;
    for (const block of this.blocks.values()) {
      const visible = this.state.isolatedBlockId
        ? this.state.isolatedBlockId === block.id
        : block.visible;
      if (visible) tris += block.scene.summary.triangleCount;
    }
    this.totalTriangles = tris;

    const desiredShadowSize = tris > 700_000 ? 1024 : 2048;
    if (this.currentShadowMapSize !== desiredShadowSize) {
      this.currentShadowMapSize = desiredShadowSize;
      this.sunLight.shadow.mapSize.set(desiredShadowSize, desiredShadowSize);
      if (this.sunLight.shadow.map) {
        this.sunLight.shadow.map.dispose();
        this.sunLight.shadow.map = null;
      }
      this.renderer.shadowMap.needsUpdate = true;
    }

    if (tris >= 2_000_000 && !this.userOverrodeLightweight && !this.state.lightweightMode) {
      this.setLightweightMode(true, true);
      return;
    }

    this.applyTargetPixelRatio();
  }

  private repositionBlocks(): void {
    if (this.blockOrder.length === 0) return;
    const anchor = this.blocks.get(this.blockOrder[0]);
    if (!anchor) return;
    const aB = anchor.scene.summary.bounds;

    for (const blockId of this.blockOrder) {
      const block = this.blocks.get(blockId);
      if (!block) continue;
      if (block.alignMode === 'world') {
        const b = block.scene.summary.bounds;
        const dx = b.originOffsetX - aB.originOffsetX;
        const dy = b.originOffsetZ - aB.originOffsetZ;
        const dz = -(b.originOffsetY - aB.originOffsetY);
        block.group.position.set(dx, dy, dz);
      } else {
        block.group.position.set(0, 0, 0);
      }
    }
  }

  getFederatedBounds(): BimBounds {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let found = false;

    for (const blockId of this.blockOrder) {
      const block = this.blocks.get(blockId);
      if (!block) continue;
      const visible = this.state.isolatedBlockId
        ? this.state.isolatedBlockId === block.id
        : block.visible;
      if (!visible) continue;

      const b = block.scene.summary.bounds;
      const p = block.group.position;
      minX = Math.min(minX, b.minX + p.x);
      minY = Math.min(minY, b.minY + p.y);
      minZ = Math.min(minZ, b.minZ + p.z);
      maxX = Math.max(maxX, b.maxX + p.x);
      maxY = Math.max(maxY, b.maxY + p.y);
      maxZ = Math.max(maxZ, b.maxZ + p.z);
      found = true;
    }

    if (!found && this.blockOrder.length > 0) {
      const first = this.blocks.get(this.blockOrder[0])!;
      const b = first.scene.summary.bounds;
      const p = first.group.position;
      return {
        minX: b.minX + p.x,
        minY: b.minY + p.y,
        minZ: b.minZ + p.z,
        maxX: b.maxX + p.x,
        maxY: b.maxY + p.y,
        maxZ: b.maxZ + p.z,
        originOffsetX: b.originOffsetX,
        originOffsetY: b.originOffsetY,
        originOffsetZ: b.originOffsetZ
      };
    }

    if (!found) {
      return {
        minX: -5,
        minY: 0,
        minZ: -5,
        maxX: 5,
        maxY: 5,
        maxZ: 5,
        originOffsetX: 0,
        originOffsetY: 0,
        originOffsetZ: 0
      };
    }

    return {
      minX,
      minY,
      minZ,
      maxX,
      maxY,
      maxZ,
      originOffsetX: 0,
      originOffsetY: 0,
      originOffsetZ: 0
    };
  }

  private updateEnvironmentToBounds(): void {
    if (this.blocks.size === 0) return;
    const b = this.getFederatedBounds();
    const cx = (b.minX + b.maxX) * 0.5;
    const cz = (b.minZ + b.maxZ) * 0.5;
    const span = Math.max(20, Math.hypot(b.maxX - b.minX, b.maxZ - b.minZ) * 1.45);

    this.gridMajor.position.set(cx, b.minY - 0.02, cz);
    this.gridMinor.position.set(cx, b.minY - 0.022, cz);
    const scale = span / 60;
    this.gridMajor.scale.set(scale, 1, scale);
    this.gridMinor.scale.set(scale, 1, scale);

    this.shadowGround.position.set(cx, b.minY - 0.025, cz);
    this.shadowGround.scale.set(span / 120, span / 120, 1);

    const lightExtent = Math.max(18, span * 0.65);
    this.sunLight.position.set(cx + lightExtent, b.maxY + lightExtent * 1.35, cz + lightExtent * 0.9);
    this.sunLight.target.position.set(cx, (b.minY + b.maxY) * 0.5, cz);
    this.sunLight.target.updateMatrixWorld();

    const sCam = this.sunLight.shadow.camera;
    sCam.left = -lightExtent;
    sCam.right = lightExtent;
    sCam.top = lightExtent;
    sCam.bottom = -lightExtent;
    sCam.near = 1;
    sCam.far = lightExtent * 4.5;
    sCam.updateProjectionMatrix();

    this.invalidateShadows();
  }

  refreshVisualState(invalidateShadows = true): void {
    const colorMode = this.state.colorMode;
    const isLightWeight = this.state.lightweightMode;

    for (const block of this.blocks.values()) {
      const blockVisible = this.state.isolatedBlockId
        ? this.state.isolatedBlockId === block.id
        : block.visible;

      block.group.visible = blockVisible;
      if (!blockVisible) continue;

      for (const batch of block.batches) {
        const secId = batch.sectorId;
        const secVisible = this.state.isolatedSector
          ? secId === this.state.isolatedSector
          : !this.state.hiddenSectors.has(secId);

        batch.group.visible = secVisible;
        if (!secVisible) continue;

        const explodeY = (SECTOR_EXPLODE_RANK[secId] ?? 10) * this.state.explodeFactor * 0.25;
        batch.group.position.set(0, explodeY, 0);

        const isGhost = block.ghost || this.state.ghostSectors.has(secId);
        let colorHex = this.customSectorColors.get(secId) || batch.defaultBaseColor;
        let useVertexColors = false;

        if (colorMode === 'block') {
          colorHex = block.blockColor;
        } else if (colorMode === 'technical') {
          colorHex = this.currentTheme === 'light' ? '#cbd5e1' : '#94a3b8';
        } else if (colorMode === 'original') {
          colorHex = '#ffffff';
          useVertexColors = Boolean(batch.mesh.geometry.getAttribute('color'));
        }

        const mat = this.getPooledMaterial(
          colorHex,
          batch.alphaBucket,
          batch.roughness,
          batch.metalness,
          isGhost,
          false
        ) as THREE.MeshStandardMaterial | THREE.MeshLambertMaterial;

        if (mat.vertexColors !== useVertexColors) {
          mat.vertexColors = useVertexColors;
          mat.needsUpdate = true;
        }
        batch.mesh.material = mat;

        if (batch.edgeLines) {
          batch.edgeLines.visible =
            !isGhost &&
            !this.deferEdgesDuringMotion &&
            ((this.state.showEdges && !isLightWeight) || this.viewMode.startsWith('2d'));
        }
      }
    }

    this.syncSelectionHighlight();
    this.updateSliceHelper();
    if (invalidateShadows) this.invalidateShadows();
    else this.requestRender();
  }

  private syncBatchedEdgesVisibility(): void {
    const show =
      !this.deferEdgesDuringMotion &&
      ((this.state.showEdges && !this.state.lightweightMode) || this.viewMode.startsWith('2d'));
    for (const block of this.blocks.values()) {
      for (const batch of block.batches) {
        if (batch.edgeLines) {
          const isGhost = block.ghost || this.state.ghostSectors.has(batch.sectorId);
          batch.edgeLines.visible = show && !isGhost;
        }
      }
    }
  }

  setSectorVisible(sectorId: SectorId, visible: boolean): void {
    if (visible) this.state.hiddenSectors.delete(sectorId);
    else this.state.hiddenSectors.add(sectorId);
    this.refreshVisualState();
  }

  setAllSectorsVisible(visible: boolean): void {
    this.state.isolatedSector = null;
    if (visible) {
      this.state.hiddenSectors.clear();
    } else {
      for (const s of Object.keys(SECTOR_EXPLODE_RANK) as SectorId[]) {
        this.state.hiddenSectors.add(s);
      }
    }
    this.refreshVisualState();
  }

  isolateSector(sectorId: SectorId | null): void {
    this.state.isolatedSector = this.state.isolatedSector === sectorId ? null : sectorId;
    if (sectorId) this.state.hiddenSectors.delete(sectorId);
    this.refreshVisualState();
  }

  toggleGhostSector(sectorId: SectorId): void {
    if (this.state.ghostSectors.has(sectorId)) this.state.ghostSectors.delete(sectorId);
    else this.state.ghostSectors.add(sectorId);
    this.refreshVisualState();
  }

  setHighlightMepPreset(active: boolean): void {
    this.state.ghostSectors.clear();
    if (active) {
      for (const id of [
        'topografia',
        'estrutura',
        'alvenaria',
        'cobertura',
        'esquadrias',
        'acabamentos'
      ] as SectorId[]) {
        this.state.ghostSectors.add(id);
      }
    }
    this.refreshVisualState();
  }

  setColorMode(mode: ColorMode): void {
    this.state.colorMode = mode;
    this.refreshVisualState(false);
  }

  setExplodeFactor(meters: number): void {
    this.state.explodeFactor = meters;
    this.refreshVisualState();
  }

  setEdgesVisible(visible: boolean): void {
    this.state.showEdges = visible;
    this.syncBatchedEdgesVisibility();
    this.requestRender();
  }

  setGridVisible(visible: boolean): void {
    this.state.showGrid = visible;
    this.gridMajor.visible = visible;
    this.gridMinor.visible = visible;
    this.requestRender();
  }

  setShadowsEnabled(enabled: boolean): void {
    this.state.shadowsEnabled = enabled;
    this.renderer.shadowMap.enabled = enabled;
    this.sunLight.castShadow = enabled;
    this.shadowGround.visible = enabled;
    this.invalidateShadows();
  }

  setLightweightMode(enabled: boolean, autoTriggered = false): void {
    const next = Boolean(enabled);
    this.userOverrodeLightweight = !autoTriggered;
    if (this.state.lightweightMode === next && this.blocks.size > 0) return;
    this.state.lightweightMode = next;

    for (const mat of this.materialPool.values()) {
      mat.dispose();
    }
    this.materialPool.clear();

    if (next) {
      this.state.shadowsEnabled = false;
      this.state.showEdges = false;
    } else if (!autoTriggered) {
      this.state.shadowsEnabled = true;
      this.state.showEdges = true;
    }

    this.renderer.shadowMap.enabled = this.state.shadowsEnabled;
    this.sunLight.castShadow = this.state.shadowsEnabled;
    this.shadowGround.visible = this.state.shadowsEnabled;

    this.applyTargetPixelRatio();
    this.refreshVisualState(this.state.shadowsEnabled);
    this.callbacks.onPerformanceModeChanged?.({
      lightweight: this.state.lightweightMode,
      shadows: this.state.shadowsEnabled,
      edges: this.state.showEdges,
      autoTriggered
    });
  }

  setSectionGuideVisible(visible: boolean): void {
    this.state.showSectionGuide = visible;
    this.updateSliceHelper();
    this.requestRender();
  }

  getClipAxesState(): ClipAxesState {
    return { ...this.clipAxesRotation };
  }

  private computeClipBasisVectors(): { uX: THREE.Vector3; uY: THREE.Vector3; uZ: THREE.Vector3 } {
    const b = computeClipBasis(this.clipAxesRotation);
    return {
      uX: new THREE.Vector3(b.uX.x, b.uX.y, b.uX.z),
      uY: new THREE.Vector3(b.uY.x, b.uY.y, b.uY.z),
      uZ: new THREE.Vector3(b.uZ.x, b.uZ.y, b.uZ.z)
    };
  }

  getClipAxisBounds(): ClipAxisBounds {
    if (!isClipAxesRotated(this.clipAxesRotation) || this.blocks.size === 0) {
      const b = this.getFederatedBounds();
      return {
        xMin: b.minX,
        xMax: b.maxX,
        yMin: -b.maxZ,
        yMax: -b.minZ,
        zMin: b.minY,
        zMax: b.maxY
      };
    }

    const { uX, uY, uZ } = this.computeClipBasisVectors();
    let xMin = Infinity, xMax = -Infinity;
    let yMin = Infinity, yMax = -Infinity;
    let zMin = Infinity, zMax = -Infinity;
    let found = false;

    const projectBox = (minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number) => {
      const cx = (minX + maxX) * 0.5;
      const cy = (minY + maxY) * 0.5;
      const cz = (minZ + maxZ) * 0.5;
      const hx = (maxX - minX) * 0.5;
      const hy = (maxY - minY) * 0.5;
      const hz = (maxZ - minZ) * 0.5;

      const pcX = uX.x * cx + uX.y * cy + uX.z * cz;
      const phX = Math.abs(uX.x) * hx + Math.abs(uX.y) * hy + Math.abs(uX.z) * hz;
      xMin = Math.min(xMin, pcX - phX);
      xMax = Math.max(xMax, pcX + phX);

      const pcY = uY.x * cx + uY.y * cy + uY.z * cz;
      const phY = Math.abs(uY.x) * hx + Math.abs(uY.y) * hy + Math.abs(uY.z) * hz;
      yMin = Math.min(yMin, pcY - phY);
      yMax = Math.max(yMax, pcY + phY);

      const pcZ = uZ.x * cx + uZ.y * cy + uZ.z * cz;
      const phZ = Math.abs(uZ.x) * hx + Math.abs(uZ.y) * hy + Math.abs(uZ.z) * hz;
      zMin = Math.min(zMin, pcZ - phZ);
      zMax = Math.max(zMax, pcZ + phZ);
    };

    const allBlocks = this.blockOrder.map((id) => this.blocks.get(id)).filter((b): b is BlockEntry => Boolean(b));
    const visBlocks = allBlocks.filter((b) =>
      this.state.isolatedBlockId ? this.state.isolatedBlockId === b.id : b.visible
    );
    const targets = visBlocks.length > 0 ? visBlocks : allBlocks;

    for (const block of targets) {
      const p = block.group.position;
      if (block.elementBoundsMap.size > 0) {
        for (const [elId, box] of block.elementBoundsMap) {
          if (box.isEmpty()) continue;
          const sec = block.elementSectorMap.get(elId) || 'outros';
          const ey = (SECTOR_EXPLODE_RANK[sec] ?? 10) * this.state.explodeFactor * 0.25;
          projectBox(
            box.min.x + p.x,
            box.min.y + p.y + ey,
            box.min.z + p.z,
            box.max.x + p.x,
            box.max.y + p.y + ey,
            box.max.z + p.z
          );
          found = true;
        }
      } else {
        const sb = block.scene.summary.bounds;
        projectBox(
          sb.minX + p.x,
          sb.minY + p.y,
          sb.minZ + p.z,
          sb.maxX + p.x,
          sb.maxY + p.y,
          sb.maxZ + p.z
        );
        found = true;
      }
    }

    if (!found || xMin === Infinity) {
      return { xMin: -5, xMax: 5, yMin: -5, yMax: 5, zMin: 0, zMax: 5 };
    }
    return { xMin, xMax, yMin, yMax, zMin, zMax };
  }

  setPickClipPlaneMode(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.state.pickClipPlaneMode === next) return;
    this.state.pickClipPlaneMode = next;
    if (next && this.state.measureMode !== 'off') {
      this.setMeasureMode('off');
    }
    this.canvas.style.cursor = next || this.state.measureMode !== 'off' ? 'crosshair' : '';
    this.callbacks.onPickClipPlaneModeChanged?.(next);
  }

  setClipAxesRotation(partialState: Partial<ClipAxesState> = {}, preserveCutFractions = true): void {
    const oldAb = this.getClipAxisBounds();
    const oldVals = this.currentClipValues;
    const pad = 0.5;

    let fxMin = 0, fxMax = 1, fyMin = 0, fyMax = 1, fzMin = 0, fzMax = 1;
    if (preserveCutFractions && oldVals) {
      const oxSpan = Math.max(0.1, oldAb.xMax + pad - (oldAb.xMin - pad));
      const oySpan = Math.max(0.1, oldAb.yMax + pad - (oldAb.yMin - pad));
      const ozSpan = Math.max(0.1, oldAb.zMax + pad - (oldAb.zMin - pad));
      fxMin = THREE.MathUtils.clamp((oldVals.xMin - (oldAb.xMin - pad)) / oxSpan, 0, 1);
      fxMax = THREE.MathUtils.clamp((oldVals.xMax - (oldAb.xMin - pad)) / oxSpan, 0, 1);
      fyMin = THREE.MathUtils.clamp((oldVals.yMin - (oldAb.yMin - pad)) / oySpan, 0, 1);
      fyMax = THREE.MathUtils.clamp((oldVals.yMax - (oldAb.yMin - pad)) / oySpan, 0, 1);
      fzMin = THREE.MathUtils.clamp((oldVals.zMin - (oldAb.zMin - pad)) / ozSpan, 0, 1);
      fzMax = THREE.MathUtils.clamp((oldVals.zMax - (oldAb.zMin - pad)) / ozSpan, 0, 1);
    }

    this.clipAxesRotation = {
      ...this.clipAxesRotation,
      ...partialState
    };

    const newAb = this.getClipAxisBounds();
    const nxMinLim = newAb.xMin - pad;
    const nxMaxLim = newAb.xMax + pad;
    const nyMinLim = newAb.yMin - pad;
    const nyMaxLim = newAb.yMax + pad;
    const nzMinLim = newAb.zMin - pad;
    const nzMaxLim = newAb.zMax + pad;

    const nextVals: ClipValues = {
      xMin: nxMinLim + fxMin * (nxMaxLim - nxMinLim),
      xMax: Math.max(nxMinLim + fxMin * (nxMaxLim - nxMinLim) + 0.05, nxMinLim + fxMax * (nxMaxLim - nxMinLim)),
      yMin: nyMinLim + fyMin * (nyMaxLim - nyMinLim),
      yMax: Math.max(nyMinLim + fyMin * (nyMaxLim - nyMinLim) + 0.05, nyMinLim + fyMax * (nyMaxLim - nyMinLim)),
      zMin: nzMinLim + fzMin * (nzMaxLim - nzMinLim),
      zMax: Math.max(nzMinLim + fzMin * (nzMaxLim - nzMinLim) + 0.05, nzMinLim + fzMax * (nzMaxLim - nzMinLim))
    };

    this.applyClipValues(nextVals);
    this.callbacks.onClipAxesChanged?.(this.getClipAxesState(), newAb, nextVals);
  }

  resetClipAxesRotation(): void {
    this.setPickClipPlaneMode(false);
    this.setClipAxesRotation(
      {
        rotXDeg: 0,
        rotYDeg: 0,
        rotZDeg: 0,
        sourceElementName: null
      },
      true
    );
  }

  alignCameraToClipAxes(): void {
    if (this.blocks.size === 0) return;
    const { uX, uY, uZ } = this.computeClipBasisVectors();
    const ab = this.getClipAxisBounds();
    const midX = (ab.xMin + ab.xMax) * 0.5;
    const midY = (ab.yMin + ab.yMax) * 0.5;
    const midZ = (ab.zMin + ab.zMax) * 0.5;

    const target = new THREE.Vector3()
      .addScaledVector(uX, midX)
      .addScaledVector(uY, midY)
      .addScaledVector(uZ, midZ);
    const radius = Math.max(3, Math.hypot(ab.xMax - ab.xMin, ab.yMax - ab.yMin, ab.zMax - ab.zMin) * 0.65);

    const toPos = target
      .clone()
      .addScaledVector(uX, radius * 1.35)
      .addScaledVector(uZ, radius * 1.05)
      .addScaledVector(uY, -radius * 1.35);
    this.animateCameraTo(toPos, target, uZ.clone());
  }

  resetClipPlanesToBounds(overrideBounds: BimBounds | null = null): void {
    if (this.blocks.size === 0) return;
    const pad = 0.5;
    let ab: ClipAxisBounds;
    if (overrideBounds && !isClipAxesRotated(this.clipAxesRotation)) {
      ab = {
        xMin: overrideBounds.minX,
        xMax: overrideBounds.maxX,
        yMin: -overrideBounds.maxZ,
        yMax: -overrideBounds.minZ,
        zMin: overrideBounds.minY,
        zMax: overrideBounds.maxY
      };
    } else {
      ab = this.getClipAxisBounds();
    }

    const nextVals: ClipValues = {
      zMax: ab.zMax + pad,
      zMin: ab.zMin - pad,
      xMax: ab.xMax + pad,
      xMin: ab.xMin - pad,
      yMax: ab.yMax + pad,
      yMin: ab.yMin - pad
    };
    this.applyClipValues(nextVals);
    this.callbacks.onClipAxesChanged?.(this.getClipAxesState(), ab, nextVals);
  }

  applyClipValues(vals: ClipValues): void {
    this.currentClipValues = { ...vals };
    const { uX, uY, uZ } = this.computeClipBasisVectors();

    this.clipPlanes[0].normal.copy(uZ).negate();
    this.clipPlanes[0].constant = vals.zMax;
    this.clipPlanes[1].normal.copy(uZ);
    this.clipPlanes[1].constant = -vals.zMin;
    this.clipPlanes[2].normal.copy(uX).negate();
    this.clipPlanes[2].constant = vals.xMax;
    this.clipPlanes[3].normal.copy(uX);
    this.clipPlanes[3].constant = -vals.xMin;
    this.clipPlanes[4].normal.copy(uY).negate();
    this.clipPlanes[4].constant = vals.yMax;
    this.clipPlanes[5].normal.copy(uY);
    this.clipPlanes[5].constant = -vals.yMin;

    this.syncClippingEnabled();
    this.updateSliceHelper();
    this.invalidateShadows();
  }

  private syncClippingEnabled(): void {
    if (!this.currentClipValues) {
      this.renderer.localClippingEnabled = this.viewMode !== '3d';
      return;
    }
    const vals = this.currentClipValues;
    const ab = this.getClipAxisBounds();
    const isCutActive =
      vals.zMax < ab.zMax + 0.05 ||
      vals.zMin > ab.zMin - 0.05 ||
      vals.xMax < ab.xMax + 0.05 ||
      vals.xMin > ab.xMin - 0.05 ||
      vals.yMax < ab.yMax + 0.05 ||
      vals.yMin > ab.yMin - 0.05;
    this.renderer.localClippingEnabled = isCutActive || this.viewMode !== '3d';
  }

  private updateSliceHelper(): void {
    if (this.blocks.size === 0 || !this.currentClipValues || !this.state.showSectionGuide) {
      this.slicePlaneMesh.visible = false;
      this.sectionBoxWire.visible = false;
      return;
    }

    const ab = this.getClipAxisBounds();
    const { uX, uY, uZ } = this.computeClipBasisVectors();
    const basisMat = new THREE.Matrix4().makeBasis(uX, uZ, uY.clone().negate());
    const boxQuat = new THREE.Quaternion().setFromRotationMatrix(basisMat);

    const v = this.currentClipValues;
    const isCuttingZTop = v.zMax < ab.zMax - 0.02;
    const isAnyCut =
      isClipAxesRotated(this.clipAxesRotation) ||
      isCuttingZTop ||
      v.zMin > ab.zMin + 0.02 ||
      v.xMax < ab.xMax - 0.02 ||
      v.xMin > ab.xMin + 0.02 ||
      v.yMax < ab.yMax - 0.02 ||
      v.yMin > ab.yMin + 0.02;

    const x0 = Math.max(v.xMin, ab.xMin - 0.25);
    const x1 = Math.min(v.xMax, ab.xMax + 0.25);
    const y0 = Math.max(v.yMin, ab.yMin - 0.25);
    const y1 = Math.min(v.yMax, ab.yMax + 0.25);
    const z0 = Math.max(v.zMin, ab.zMin - 0.25);
    const z1 = Math.min(v.zMax, ab.zMax + 0.25);

    const midX = (x0 + x1) * 0.5;
    const midY = (y0 + y1) * 0.5;
    const midZ = (z0 + z1) * 0.5;

    this.slicePlaneMesh.visible = isCuttingZTop;
    if (isCuttingZTop) {
      const w = Math.max(2, x1 - x0 + 1.5);
      const d = Math.max(2, y1 - y0 + 1.5);
      this.slicePlaneMesh.scale.set(w, 1, d);
      this.slicePlaneMesh.quaternion.copy(boxQuat);
      this.slicePlaneMesh.position
        .set(0, 0, 0)
        .addScaledVector(uX, midX)
        .addScaledVector(uZ, v.zMax)
        .addScaledVector(uY, midY);
    }

    this.sectionBoxWire.visible = isAnyCut;
    if (isAnyCut) {
      const sx = Math.max(0.2, x1 - x0);
      const sy = Math.max(0.2, z1 - z0);
      const sz = Math.max(0.2, y1 - y0);
      this.sectionBoxWire.scale.set(sx, sy, sz);
      this.sectionBoxWire.quaternion.copy(boxQuat);
      this.sectionBoxWire.position
        .set(0, 0, 0)
        .addScaledVector(uX, midX)
        .addScaledVector(uZ, midZ)
        .addScaledVector(uY, midY);
    }
  }

  setViewMode(mode: ViewMode): void {
    const prevMode = this.viewMode;
    this.viewMode = mode;

    if (mode === '3d') {
      this.activeCamera = this.perspCamera;
      this.controls.object = this.perspCamera;
      this.controls.enableRotate = true;
      this.perspCamera.up.set(0, 1, 0);
      if (prevMode === 'plan-3d') {
        this.resetClipPlanesToBounds();
      }
      this.fitView();
    } else if (mode === 'plan-3d') {
      this.activeCamera = this.perspCamera;
      this.controls.object = this.perspCamera;
      this.controls.enableRotate = true;
      this.perspCamera.up.set(0, 1, 0);

      const ab = this.getClipAxisBounds();
      let targetHeight = Math.min(ab.zMax, ab.zMin + (ab.zMax - ab.zMin) * 0.42);
      const levels = this.getAggregatedData().levels;
      const groundLevel = levels.find((l) => l.elevation >= -0.05) || levels[0];
      if (groundLevel) {
        targetHeight = Math.max(ab.zMin + 0.4, Math.min(ab.zMax - 0.1, groundLevel.elevation + 1.45));
      }
      if (this.currentClipValues) {
        this.applyClipValues({ ...this.currentClipValues, zMax: targetHeight });
        this.callbacks.onClipAxesChanged?.(this.getClipAxesState(), ab, this.currentClipValues);
      }
      this.fitBounds(this.getFederatedBounds(), { azimuth: Math.PI / 5, polar: 0.72 });
    } else if (mode === '2d-plan') {
      this.activeCamera = this.orthoCamera;
      this.controls.object = this.orthoCamera;
      this.controls.enableRotate = false;
      this.orthoCamera.up.set(0, 0, -1);

      const b = this.getFederatedBounds();
      const cx = (b.minX + b.maxX) * 0.5;
      const cy = (b.minY + b.maxY) * 0.5;
      const cz = (b.minZ + b.maxZ) * 0.5;
      const span = Math.max(b.maxX - b.minX, b.maxZ - b.minZ, 6);
      this.orthoHalfHeight = span * 0.72;
      this.orthoCamera.zoom = 1;
      this.handleResize(false);

      this.controls.target.set(cx, cy, cz);
      this.orthoCamera.position.set(cx, b.maxY + 80, cz);
      this.orthoCamera.lookAt(cx, cy, cz);
      this.controls.update();
    } else if (mode === '2d-section') {
      this.activeCamera = this.orthoCamera;
      this.controls.object = this.orthoCamera;
      this.controls.enableRotate = false;
      this.orthoCamera.up.set(0, 1, 0);

      const b = this.getFederatedBounds();
      const cx = (b.minX + b.maxX) * 0.5;
      const cy = (b.minY + b.maxY) * 0.5;
      const cz = (b.minZ + b.maxZ) * 0.5;
      const span = Math.max(b.maxX - b.minX, b.maxY - b.minY, 6);
      this.orthoHalfHeight = span * 0.65;
      this.orthoCamera.zoom = 1;
      this.handleResize(false);

      this.controls.target.set(cx, cy, cz);
      this.orthoCamera.position.set(cx, cy, b.maxZ + 80);
      this.orthoCamera.lookAt(cx, cy, cz);
      this.controls.update();
    }

    this.syncClippingEnabled();
    this.syncBatchedEdgesVisibility();
    this.requestRender();
  }

  setCameraPreset(preset: CameraPreset): void {
    if (this.blocks.size === 0) return;
    if (preset === 'fit' || preset === 'iso') {
      if (this.viewMode !== '3d' && this.viewMode !== 'plan-3d') {
        this.setViewMode('3d');
      }
      this.fitBounds(this.getFederatedBounds(), { azimuth: Math.PI / 4, polar: 0.92 });
      return;
    }

    const b = this.getFederatedBounds();
    const target = new THREE.Vector3(
      (b.minX + b.maxX) * 0.5,
      (b.minY + b.maxY) * 0.5,
      (b.minZ + b.maxZ) * 0.5
    );
    const radius = Math.max(3, Math.hypot(b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ) * 0.95);

    if (preset === 'top') {
      this.animateCameraTo(
        new THREE.Vector3(target.x, target.y + radius * 1.45, target.z + 0.01),
        target,
        new THREE.Vector3(0, 0, -1)
      );
    } else if (preset === 'front') {
      this.animateCameraTo(
        new THREE.Vector3(target.x, target.y, target.z + radius * 1.45),
        target,
        new THREE.Vector3(0, 1, 0)
      );
    } else if (preset === 'side') {
      this.animateCameraTo(
        new THREE.Vector3(target.x + radius * 1.45, target.y, target.z),
        target,
        new THREE.Vector3(0, 1, 0)
      );
    }
  }

  fitView(): void {
    if (this.blocks.size === 0) return;
    this.fitBounds(this.getFederatedBounds());
  }

  private fitBounds(
    b: BimBounds,
    angles: { azimuth: number; polar: number } = { azimuth: Math.PI / 4, polar: 0.95 }
  ): void {
    const cx = (b.minX + b.maxX) * 0.5;
    const cy = (b.minY + b.maxY) * 0.5;
    const cz = (b.minZ + b.maxZ) * 0.5;
    const sizeX = Math.max(1, b.maxX - b.minX);
    const sizeY = Math.max(1, b.maxY - b.minY);
    const sizeZ = Math.max(1, b.maxZ - b.minZ);
    const radius = Math.hypot(sizeX, sizeY, sizeZ) * 0.5;

    const target = new THREE.Vector3(cx, cy, cz);
    const dist = Math.max(4, radius * 2.15);
    const sinP = Math.sin(angles.polar);
    const toPos = new THREE.Vector3(
      cx + dist * sinP * Math.sin(angles.azimuth),
      cy + dist * Math.cos(angles.polar),
      cz + dist * sinP * Math.cos(angles.azimuth)
    );

    if (this.activeCamera instanceof THREE.PerspectiveCamera) {
      this.animateCameraTo(toPos, target, new THREE.Vector3(0, 1, 0));
    } else {
      this.orthoHalfHeight = Math.max(sizeX, sizeY, sizeZ) * 0.65;
      this.orthoCamera.zoom = 1;
      this.handleResize(false);
      this.controls.target.copy(target);
      this.controls.update();
    }
    this.requestRender();
  }

  private animateCameraTo(toPos: THREE.Vector3, toTarget: THREE.Vector3, up: THREE.Vector3): void {
    this.zoomVelocity = 0;
    this.cameraAnim = {
      startTime: performance.now(),
      duration: 280,
      fromPos: this.activeCamera.position.clone(),
      toPos,
      fromTarget: this.controls.target.clone(),
      toTarget,
      up
    };
    this.requestRender();
  }

  selectElement(compositeId: string | null, zoomTo = false): void {
    this.state.selectedCompositeId = compositeId;
    this.syncSelectionHighlight();
    this.requestRender();

    if (zoomTo && compositeId) {
      const [blockId, rawElId] = compositeId.split(':');
      const elId = Number(rawElId);
      const block = this.blocks.get(blockId);
      if (!block) return;

      const localBox = block.elementBoundsMap.get(elId);
      if (localBox && !localBox.isEmpty()) {
        const sectorId = block.elementSectorMap.get(elId) || 'outros';
        const explodeY = (SECTOR_EXPLODE_RANK[sectorId] ?? 10) * this.state.explodeFactor * 0.25;
        const box = localBox
          .clone()
          .translate(new THREE.Vector3(block.group.position.x, block.group.position.y + explodeY, block.group.position.z));
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const dist = Math.max(2.5, size.length() * 2.2);
        const dir = this.activeCamera.position.clone().sub(this.controls.target).normalize();
        if (dir.lengthSq() < 0.01) dir.set(1, 0.8, 1).normalize();
        const toPos = center.clone().addScaledVector(dir, dist);
        this.animateCameraTo(toPos, center, this.activeCamera.up.clone());
      }
    }
  }

  private syncSelectionHighlight(): void {
    while (this.selectionHighlightGroup.children.length > 0) {
      const child = this.selectionHighlightGroup.children.pop()!;
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
      }
    }

    const compositeId = this.state.selectedCompositeId;
    if (!compositeId || this.state.hiddenElements.has(compositeId)) {
      this.selectionHighlightGroup.visible = false;
      return;
    }

    const [blockId, rawElId] = compositeId.split(':');
    const elId = Number(rawElId);
    const block = this.blocks.get(blockId);
    if (!block) {
      this.selectionHighlightGroup.visible = false;
      return;
    }

    const blockVisible = this.state.isolatedBlockId ? this.state.isolatedBlockId === block.id : block.visible;
    const sectorId = block.elementSectorMap.get(elId) || 'outros';
    const visibleBySector = this.state.isolatedSector
      ? sectorId === this.state.isolatedSector
      : !this.state.hiddenSectors.has(sectorId);

    if (!blockVisible || !visibleBySector) {
      this.selectionHighlightGroup.visible = false;
      return;
    }

    const slices = block.elementSlices.get(elId);
    if (!slices || slices.length === 0) {
      this.selectionHighlightGroup.visible = false;
      return;
    }

    block.group.updateMatrixWorld(true);
    const explodeY = (SECTOR_EXPLODE_RANK[sectorId] ?? 10) * this.state.explodeFactor * 0.25;
    this.selectionHighlightGroup.position.set(
      block.group.position.x,
      block.group.position.y + explodeY,
      block.group.position.z
    );

    for (const s of slices) {
      const srcPos = s.geometry.getAttribute('position');
      const srcNorm = s.geometry.getAttribute('normal');
      const srcIdx = s.geometry.getIndex();
      if (!srcPos || !srcIdx) continue;

      const relMat =
        s.batchGroup === s.mesh
          ? _tmpMatA.identity()
          : _tmpMatA.copy(s.batchGroup.matrixWorld).invert().multiply(s.mesh.matrixWorld);
      _tmpNormMat.getNormalMatrix(relMat);

      const count = s.countIdx;
      const hiPos = new Float32Array(count * 3);
      const hiNorm = new Float32Array(count * 3);
      for (let k = 0; k < count; k++) {
        const vi = srcIdx.getX(s.startIdx + k);
        _tmpVec.fromBufferAttribute(srcPos, vi).applyMatrix4(relMat);
        hiPos[k * 3] = _tmpVec.x;
        hiPos[k * 3 + 1] = _tmpVec.y;
        hiPos[k * 3 + 2] = _tmpVec.z;
        if (srcNorm) {
          _tmpVec.fromBufferAttribute(srcNorm, vi).applyNormalMatrix(_tmpNormMat).normalize();
          hiNorm[k * 3] = _tmpVec.x;
          hiNorm[k * 3 + 1] = _tmpVec.y;
          hiNorm[k * 3 + 2] = _tmpVec.z;
        } else {
          hiNorm[k * 3 + 1] = 1;
        }
      }
      const hiGeo = new THREE.BufferGeometry();
      hiGeo.setAttribute('position', new THREE.Float32BufferAttribute(hiPos, 3));
      hiGeo.setAttribute('normal', new THREE.Float32BufferAttribute(hiNorm, 3));
      const mesh = new THREE.Mesh(hiGeo, this.selectedMaterial);
      mesh.renderOrder = 2;
      this.selectionHighlightGroup.add(mesh);
    }

    this.selectionHighlightGroup.visible = true;
  }

  hideElement(compositeId: string): void {
    this.state.hiddenElements.add(compositeId);
    const [blockId, rawElId] = compositeId.split(':');
    const elId = Number(rawElId);
    const block = this.blocks.get(blockId);
    if (block) {
      const slices = block.elementSlices.get(elId) || [];
      const needsBackup = !block.hiddenBackups.has(elId);
      const backups: HiddenSliceBackup[] = needsBackup ? [] : [];
      for (const s of slices) {
        const idxAttr = s.geometry.getIndex();
        if (!idxAttr) continue;
        const arr = idxAttr.array as Uint16Array | Uint32Array;
        if (needsBackup) {
          backups.push({
            idxAttr: idxAttr as THREE.BufferAttribute,
            startIdx: s.startIdx,
            backup: arr.slice(s.startIdx, s.startIdx + s.countIdx)
          });
        }
        for (let k = 0; k < s.countIdx; k++) {
          arr[s.startIdx + k] = 0;
        }
        idxAttr.needsUpdate = true;
      }
      if (needsBackup && backups.length > 0) {
        block.hiddenBackups.set(elId, backups);
      }
    }
    if (this.state.selectedCompositeId === compositeId) {
      this.selectElement(null, false);
      this.callbacks.onElementSelected?.(null);
    }
    this.invalidateShadows();
  }

  showAllHiddenElements(): void {
    for (const block of this.blocks.values()) {
      for (const list of block.hiddenBackups.values()) {
        for (const item of list) {
          const arr = item.idxAttr.array as Uint16Array | Uint32Array;
          arr.set(item.backup, item.startIdx);
          item.idxAttr.needsUpdate = true;
        }
      }
      block.hiddenBackups.clear();
    }
    this.state.hiddenElements.clear();
    this.syncSelectionHighlight();
    this.invalidateShadows();
  }

  setMeasureMode(mode: MeasureMode): void {
    this.state.measureMode = mode;
    if (mode !== 'off' && this.state.pickClipPlaneMode) {
      this.setPickClipPlaneMode(false);
    }
    this.clearPendingMeasure();
    this.canvas.style.cursor = mode === 'off' && !this.state.pickClipPlaneMode ? '' : 'crosshair';
    this.requestRender();
  }

  private addDimensionLabel(worldPos: THREE.Vector3, text: string, variant: string, pending: boolean): void {
    if (!this.labelsLayer) return;
    const el = document.createElement('div');
    el.className = `dim-badge${variant !== 'default' ? ` dim-badge-${variant}` : ''}`;
    el.textContent = text;
    this.labelsLayer.appendChild(el);
    const entry: DimLabelEntry = { worldPos: worldPos.clone(), el };
    if (pending) this.pendingLabels.push(entry);
    else this.dimensionLabels.push(entry);
    this.updateDimensionLabels();
  }

  private updateDimensionLabels(): void {
    const all = [...this.dimensionLabels, ...this.pendingLabels];
    if (all.length === 0) return;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w <= 0 || h <= 0) return;

    for (const lbl of all) {
      _tmpVec.copy(lbl.worldPos).project(this.activeCamera);
      if (_tmpVec.z < -1 || _tmpVec.z > 1) {
        lbl.el.style.display = 'none';
        continue;
      }
      const x = (_tmpVec.x * 0.5 + 0.5) * w;
      const y = (-_tmpVec.y * 0.5 + 0.5) * h;
      lbl.el.style.display = 'block';
      lbl.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -50%)`;
    }
  }

  private clearPendingMeasure(): void {
    this.measurePoints = [];
    this.polygonClosed = false;
    this.disposeGroupChildren(this.pendingMeasureGroup);
    for (const lbl of this.pendingLabels) lbl.el.remove();
    this.pendingLabels = [];
  }

  clearMeasurement(): void {
    this.clearPendingMeasure();
    for (let i = this.measureGroup.children.length - 1; i >= 0; i--) {
      const child = this.measureGroup.children[i];
      if (child === this.pendingMeasureGroup) continue;
      this.measureGroup.remove(child);
      this.disposeObjectTree(child);
    }
    for (const lbl of this.dimensionLabels) lbl.el.remove();
    this.dimensionLabels = [];
    this.requestRender();
  }

  private disposeGroupChildren(group: THREE.Group): void {
    while (group.children.length > 0) {
      const child = group.children.pop()!;
      this.disposeObjectTree(child);
    }
  }

  private disposeObjectTree(obj: THREE.Object3D): void {
    obj.traverse((node) => {
      if (node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.LineSegments) {
        node.geometry?.dispose();
        const mat = node.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else mat?.dispose();
      }
    });
  }

  finishPolygonMeasurement(): MeasurementResult | null {
    if (this.state.measureMode !== 'area' || this.measurePoints.length < 3) return null;
    this.polygonClosed = true;
    const res = this.renderAndComputeArea(true);
    this.measurePoints = [];
    return res;
  }

  private isPointClipped(point: THREE.Vector3): boolean {
    for (const plane of this.clipPlanes) {
      if (plane.distanceToPoint(point) < -1e-4) return true;
    }
    return false;
  }

  private resolveHitCompositeId(hit: THREE.Intersection): string | null {
    if (!hit.object || !(hit.object instanceof THREE.Mesh) || !hit.object.visible) return null;
    const ud = hit.object.userData as {
      isBatched?: boolean;
      blockId?: string;
      triRanges?: WorkerBatchChunk['triRanges'];
    };
    if (!ud?.isBatched || !ud.blockId || !ud.triRanges || typeof hit.faceIndex !== 'number') return null;
    const elId = findElementByTriIndex(ud.triRanges, hit.faceIndex);
    if (elId == null) return null;
    return `${ud.blockId}:${elId}`;
  }

  private computeWorldFaceNormal(hit: THREE.Intersection): THREE.Vector3 {
    const obj = hit.object;
    const normal = hit.face?.normal ? hit.face.normal.clone() : new THREE.Vector3(0, 1, 0);
    const normalMatWorld = new THREE.Matrix3().getNormalMatrix(obj.matrixWorld);
    normal.applyMatrix3(normalMatWorld).normalize();

    const viewDir = new THREE.Vector3();
    if (this.activeCamera instanceof THREE.OrthographicCamera) {
      this.activeCamera.getWorldDirection(viewDir).negate();
    } else {
      viewDir.subVectors(this.activeCamera.position, hit.point);
    }
    if (normal.dot(viewDir) < 0) normal.negate();
    return normal;
  }

  private applyClipAxesFromHit(hit: THREE.Intersection, compositeId: string): void {
    const outward = this.computeWorldFaceNormal(hit);
    const rot = computeClipRotationFromYUpNormal(
      { x: outward.x, y: outward.y, z: outward.z },
      this.clipAxesRotation.rotZDeg
    );

    const [blockId, rawElId] = compositeId.split(':');
    const el = this.blocks.get(blockId)?.elementLookup.get(Number(rawElId));

    this.selectElement(compositeId, false);
    this.callbacks.onElementSelected?.(compositeId);
    this.setPickClipPlaneMode(false);
    this.setClipAxesRotation(
      {
        rotXDeg: rot.rotXDeg,
        rotYDeg: rot.rotYDeg,
        rotZDeg: rot.rotZDeg,
        sourceElementName: el?.name || 'Face da edificação'
      },
      true
    );
  }

  private getPickableVisibleMeshes(): THREE.Mesh[] {
    const targets: THREE.Mesh[] = [];
    for (const block of this.blocks.values()) {
      const blockVisible = this.state.isolatedBlockId
        ? this.state.isolatedBlockId === block.id
        : block.visible;
      if (!blockVisible) continue;
      for (const batch of block.batches) {
        const secVisible = this.state.isolatedSector
          ? batch.sectorId === this.state.isolatedSector
          : !this.state.hiddenSectors.has(batch.sectorId);
        if (secVisible) {
          targets.push(batch.mesh);
        }
      }
    }
    return targets;
  }

  private handleCanvasClick(event: PointerEvent): void {
    // Trava colisões do Raycaster caso a câmera ainda esteja em movimento (zoom/rotação/pan)
    if (
      this.isCameraMoving ||
      this.isPointerDraggingCamera ||
      Math.abs(this.zoomVelocity) > 1e-4 ||
      this.blocks.size === 0
    ) {
      return;
    }

    const pickTargets = this.getPickableVisibleMeshes();
    if (pickTargets.length === 0) return;

    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    );

    this.raycaster.setFromCamera(ndc, this.activeCamera);
    const hits = this.raycaster.intersectObjects(pickTargets, false);

    let validHit: THREE.Intersection | null = null;
    let validCompositeId: string | null = null;
    for (const h of hits) {
      if (this.isPointClipped(h.point)) continue;
      const cid = this.resolveHitCompositeId(h);
      if (cid) {
        validHit = h;
        validCompositeId = cid;
        break;
      }
    }

    if (this.state.pickClipPlaneMode) {
      if (!validHit || !validCompositeId) return;
      this.applyClipAxesFromHit(validHit, validCompositeId);
      return;
    }

    const mode = this.state.measureMode;
    if (mode !== 'off') {
      if (!validHit || !validCompositeId) return;
      if (mode === 'ruler') {
        this.addRulerPoint(validHit.point);
      } else if (mode === 'element') {
        this.selectElement(validCompositeId, false);
        this.callbacks.onElementSelected?.(validCompositeId);
        const res = this.measureElement(validCompositeId);
        if (res) this.callbacks.onMeasured?.(res);
      } else if (mode === 'area') {
        this.addAreaPoint(validHit.point);
      } else if (mode === 'box') {
        this.addBoxPoint(validHit.point);
      }
      return;
    }

    if (validCompositeId) {
      this.selectElement(validCompositeId, false);
      this.callbacks.onElementSelected?.(validCompositeId);
    } else {
      this.selectElement(null, false);
      this.callbacks.onElementSelected?.(null);
    }
  }

  private spawnMeasureDot(targetGroup: THREE.Group, point: THREE.Vector3, colorHex = 0x3b82f6): void {
    const marker = new THREE.Mesh(
      new THREE.SphereGeometry(0.06, 12, 12),
      new THREE.MeshBasicMaterial({ color: colorHex, depthTest: false })
    );
    marker.renderOrder = 11;
    marker.position.copy(point);
    targetGroup.add(marker);
  }

  private addRulerPoint(point: THREE.Vector3): void {
    if (this.measurePoints.length >= 2) this.clearPendingMeasure();
    this.measurePoints.push(point.clone());
    this.spawnMeasureDot(this.pendingMeasureGroup, point, 0x3b82f6);

    if (this.measurePoints.length === 2) {
      const [a, b] = this.measurePoints;
      const group = new THREE.Group();
      this.spawnMeasureDot(group, a, 0x3b82f6);
      this.spawnMeasureDot(group, b, 0x3b82f6);
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([a, b]),
        new THREE.LineBasicMaterial({ color: 0x3b82f6, depthTest: false })
      );
      line.renderOrder = 10;
      group.add(line);
      this.measureGroup.add(group);

      const mid = a.clone().add(b).multiplyScalar(0.5);
      const dx = Math.abs(b.x - a.x);
      const dy = Math.abs(b.z - a.z);
      const dz = Math.abs(b.y - a.y);
      const horiz = Math.hypot(dx, dy);
      const dist = a.distanceTo(b);
      const angleDeg = Math.atan2(dz, Math.max(1e-6, horiz)) * (180 / Math.PI);

      this.addDimensionLabel(mid, `${dist.toFixed(2)} m`, 'default', false);
      this.clearPendingMeasure();
      this.callbacks.onMeasured?.({ kind: 'ruler', dist, dx, dy, dz, horiz, angleDeg });
    } else {
      this.callbacks.onMeasured?.({ kind: 'pending', mode: 'ruler', pointCount: 1 });
    }
    this.requestRender();
  }

  private addAreaPoint(point: THREE.Vector3): void {
    if (this.polygonClosed) this.clearPendingMeasure();
    this.measurePoints.push(point.clone());
    const result = this.renderAndComputeArea(false);
    this.callbacks.onMeasured?.(result);
    this.requestRender();
  }

  private renderAndComputeArea(closed: boolean): MeasurementResult {
    const pts = this.measurePoints.map((p) => p.clone());
    this.disposeGroupChildren(this.pendingMeasureGroup);
    for (const lbl of this.pendingLabels) lbl.el.remove();
    this.pendingLabels = [];

    const targetGroup = closed ? new THREE.Group() : this.pendingMeasureGroup;
    for (const p of pts) this.spawnMeasureDot(targetGroup, p, 0x38bdf8);

    if (pts.length >= 2) {
      const linePts = closed || pts.length >= 3 ? [...pts, pts[0]] : pts;
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(linePts),
        new THREE.LineBasicMaterial({ color: 0x38bdf8, depthTest: false })
      );
      line.renderOrder = 10;
      targetGroup.add(line);
    }

    if (pts.length < 3) {
      return { kind: 'pending', mode: 'area', pointCount: pts.length };
    }

    let perimeter = 0;
    for (let i = 0; i < pts.length; i++) {
      perimeter += pts[i].distanceTo(pts[(i + 1) % pts.length]);
    }

    const centroid = new THREE.Vector3();
    for (const p of pts) centroid.add(p);
    centroid.divideScalar(pts.length);

    const normalSum = new THREE.Vector3();
    const vA = new THREE.Vector3();
    const vB = new THREE.Vector3();
    const cross = new THREE.Vector3();
    const fanPositions: number[] = [];

    for (let i = 0; i < pts.length; i++) {
      const p0 = pts[i];
      const p1 = pts[(i + 1) % pts.length];
      vA.subVectors(p0, centroid);
      vB.subVectors(p1, centroid);
      cross.crossVectors(vA, vB);
      normalSum.add(cross);

      fanPositions.push(centroid.x, centroid.y, centroid.z, p0.x, p0.y, p0.z, p1.x, p1.y, p1.z);
    }

    const area3d = 0.5 * normalSum.length();
    const areaHoriz = 0.5 * Math.abs(normalSum.y);

    const fillGeo = new THREE.BufferGeometry();
    fillGeo.setAttribute('position', new THREE.Float32BufferAttribute(fanPositions, 3));
    const fillMesh = new THREE.Mesh(
      fillGeo,
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.24,
        side: THREE.DoubleSide,
        depthWrite: false
      })
    );
    fillMesh.renderOrder = 9;
    targetGroup.add(fillMesh);

    if (closed) {
      this.measureGroup.add(targetGroup);
      this.addDimensionLabel(centroid, `${area3d.toFixed(2)} m²`, 'area', false);
    } else {
      this.addDimensionLabel(centroid, `${area3d.toFixed(2)} m²`, 'area', true);
    }
    this.requestRender();

    return { kind: 'area', pointCount: pts.length, area3d, areaHoriz, perimeter, closed };
  }

  private addBoxPoint(point: THREE.Vector3): void {
    if (this.measurePoints.length >= 3) this.clearPendingMeasure();
    this.measurePoints.push(point.clone());
    const pts = this.measurePoints;

    this.disposeGroupChildren(this.pendingMeasureGroup);
    for (const lbl of this.pendingLabels) lbl.el.remove();
    this.pendingLabels = [];

    if (pts.length === 1) {
      this.spawnMeasureDot(this.pendingMeasureGroup, pts[0], 0xa855f7);
      this.callbacks.onMeasured?.({ kind: 'pending', mode: 'box', pointCount: 1 });
      this.requestRender();
      return;
    }

    const p1 = pts[0];
    const p2 = pts[1];
    const minX = Math.min(p1.x, p2.x);
    const maxX = Math.max(p1.x, p2.x);
    const minZ = Math.min(p1.z, p2.z);
    const maxZ = Math.max(p1.z, p2.z);
    const width = maxX - minX;
    const depth = maxZ - minZ;

    let minY = Math.min(p1.y, p2.y);
    let maxY = Math.max(p1.y, p2.y);
    if (pts.length === 3) {
      minY = Math.min(minY, pts[2].y);
      maxY = Math.max(maxY, pts[2].y);
    }

    const height = maxY - minY;
    const baseArea = width * depth;
    const verticalArea = Math.hypot(width, depth) * height;
    const lateralArea = 2 * (width + depth) * height;
    const volume = baseArea * height;

    const sx = Math.max(0.02, width);
    const sy = Math.max(0.02, height);
    const sz = Math.max(0.02, depth);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const cz = (minZ + maxZ) / 2;

    const boxGeo = new THREE.BoxGeometry(sx, sy, sz);
    const wire = new THREE.LineSegments(
      new THREE.EdgesGeometry(boxGeo),
      new THREE.LineBasicMaterial({ color: 0xc084fc, depthTest: false })
    );
    wire.position.set(cx, cy, cz);
    wire.renderOrder = 10;

    const fill = new THREE.Mesh(
      boxGeo,
      new THREE.MeshBasicMaterial({
        color: 0xa855f7,
        transparent: true,
        opacity: 0.16,
        depthWrite: false
      })
    );
    fill.position.set(cx, cy, cz);
    fill.renderOrder = 9;

    const finalized = pts.length === 3;
    const targetGroup = finalized ? new THREE.Group() : this.pendingMeasureGroup;
    for (const p of pts) this.spawnMeasureDot(targetGroup, p, 0xa855f7);
    targetGroup.add(fill, wire);

    const badgePos = new THREE.Vector3(cx, maxY + 0.08, cz);
    const badgeText = finalized ? `${volume.toFixed(2)} m³` : `${baseArea.toFixed(2)} m²`;

    if (finalized) {
      this.measureGroup.add(targetGroup);
      this.addDimensionLabel(badgePos, badgeText, 'box', false);
      this.measurePoints = [];
    } else {
      this.addDimensionLabel(badgePos, badgeText, 'box', true);
    }

    this.requestRender();
    this.callbacks.onMeasured?.({
      kind: 'box',
      pointCount: pts.length,
      width,
      depth,
      height,
      baseArea,
      verticalArea,
      lateralArea,
      volume
    });
  }

  measureElement(compositeId: string): MeasurementResult | null {
    if (!compositeId) return null;
    const [blockId, rawElId] = compositeId.split(':');
    const elId = Number(rawElId);
    const block = this.blocks.get(blockId);
    if (!block) return null;

    const el = block.elementLookup.get(elId);
    const slices = block.elementSlices.get(elId);
    if (!slices || slices.length === 0) return null;

    block.group.updateMatrixWorld(true);

    let surfaceArea = 0;
    let topProjectedArea = 0;
    let signedVolume = 0;
    let sumCos4 = 0;
    let sumSin4 = 0;
    let minY = Infinity;
    let maxY = -Infinity;

    const v0 = new THREE.Vector3();
    const v1 = new THREE.Vector3();
    const v2 = new THREE.Vector3();
    const e1 = new THREE.Vector3();
    const e2 = new THREE.Vector3();
    const normal = new THREE.Vector3();
    const crossV = new THREE.Vector3();

    for (const s of slices) {
      const pos = s.geometry.getAttribute('position');
      const idx = s.geometry.getIndex();
      if (!pos || !idx) continue;

      const wm = s.mesh.matrixWorld;
      const triCount = Math.floor(s.countIdx / 3);
      for (let t = 0; t < triCount; t++) {
        const i0 = idx.getX(s.startIdx + t * 3);
        const i1 = idx.getX(s.startIdx + t * 3 + 1);
        const i2 = idx.getX(s.startIdx + t * 3 + 2);

        v0.fromBufferAttribute(pos, i0).applyMatrix4(wm);
        v1.fromBufferAttribute(pos, i1).applyMatrix4(wm);
        v2.fromBufferAttribute(pos, i2).applyMatrix4(wm);

        minY = Math.min(minY, v0.y, v1.y, v2.y);
        maxY = Math.max(maxY, v0.y, v1.y, v2.y);

        e1.subVectors(v1, v0);
        e2.subVectors(v2, v0);
        normal.crossVectors(e1, e2);
        const twiceArea = normal.length();
        if (twiceArea < 1e-10) continue;

        const triArea = 0.5 * twiceArea;
        surfaceArea += triArea;

        const ny = normal.y / twiceArea;
        if (ny > 0.7) {
          topProjectedArea += triArea * ny;
        } else if (Math.abs(ny) < 0.35) {
          const phi = Math.atan2(normal.z / twiceArea, normal.x / twiceArea);
          sumCos4 += triArea * Math.cos(4 * phi);
          sumSin4 += triArea * Math.sin(4 * phi);
        }

        crossV.crossVectors(v1, v2);
        signedVolume += v0.dot(crossV) / 6.0;
      }
    }

    if (!Number.isFinite(minY)) return null;

    const theta = Math.abs(sumCos4) > 1e-6 || Math.abs(sumSin4) > 1e-6 ? 0.25 * Math.atan2(sumSin4, sumCos4) : 0;
    const ux = Math.cos(theta);
    const uz = Math.sin(theta);
    const vx = -uz;
    const vz = ux;

    let minU = Infinity, maxU = -Infinity;
    let minV = Infinity, maxV = -Infinity;

    for (const s of slices) {
      const pos = s.geometry.getAttribute('position');
      const idx = s.geometry.getIndex();
      if (!pos || !idx) continue;
      const wm = s.mesh.matrixWorld;
      for (let k = 0; k < s.countIdx; k++) {
        const vi = idx.getX(s.startIdx + k);
        v0.fromBufferAttribute(pos, vi).applyMatrix4(wm);
        const u = v0.x * ux + v0.z * uz;
        const v = v0.x * vx + v0.z * vz;
        if (u < minU) minU = u; if (u > maxU) maxU = u;
        if (v < minV) minV = v; if (v > maxV) maxV = v;
      }
    }

    const dimU = Math.max(0, maxU - minU);
    const dimV = Math.max(0, maxV - minV);
    const length = Math.max(dimU, dimV);
    const thickness = Math.min(dimU, dimV);
    const height = Math.max(0, maxY - minY);
    const footprintArea = topProjectedArea > 0.005 ? topProjectedArea : length * thickness;
    const faceArea = length * height;
    const volume = Math.abs(signedVolume);

    const toWorldXZ = (u: number, v: number, y: number) => new THREE.Vector3(u * ux + v * vx, y, u * uz + v * vz);
    const c = [
      toWorldXZ(minU, minV, minY), toWorldXZ(maxU, minV, minY),
      toWorldXZ(maxU, maxV, minY), toWorldXZ(minU, maxV, minY),
      toWorldXZ(minU, minV, maxY), toWorldXZ(maxU, minV, maxY),
      toWorldXZ(maxU, maxV, maxY), toWorldXZ(minU, maxV, maxY)
    ];

    const camPos = this.activeCamera.position;
    let bestK = 0;
    let bestDistSq = Infinity;
    for (let k = 0; k < 4; k++) {
      const d = c[4 + k].distanceToSquared(camPos);
      if (d < bestDistSq) {
        bestDistSq = d;
        bestK = k;
      }
    }

    const topCorner = c[4 + bestK];
    const topUOther = c[4 + (bestK ^ 1)];
    const topVOther = c[4 + (bestK ^ 3)];
    const botUOther = c[bestK ^ 1];
    const center = toWorldXZ((minU + maxU) / 2, (minV + maxV) / 2, (minY + maxY) / 2);

    const pushOut = (pt: THREE.Vector3, amount = 0.025) => {
      const dir = pt.clone().sub(center);
      dir.y = 0;
      if (dir.lengthSq() > 1e-6) dir.normalize().multiplyScalar(amount);
      return pt.clone().add(dir).add(new THREE.Vector3(0, amount * 0.5, 0));
    };

    const uStart = pushOut(topCorner);
    const uEnd = pushOut(topUOther);
    const vStart = pushOut(topCorner);
    const vEnd = pushOut(topVOther);
    const hStart = pushOut(botUOther);
    const hEnd = pushOut(topUOther);

    const elemGroup = new THREE.Group();
    const dimLines = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints([uStart, uEnd, vStart, vEnd, hStart, hEnd]),
      new THREE.LineBasicMaterial({ color: 0x3b82f6, depthTest: false })
    );
    dimLines.renderOrder = 11;
    elemGroup.add(dimLines);

    for (const pt of [uStart, uEnd, vEnd, hStart]) {
      this.spawnMeasureDot(elemGroup, pt, 0x3b82f6);
    }
    this.measureGroup.add(elemGroup);

    this.addDimensionLabel(uStart.clone().add(uEnd).multiplyScalar(0.5), `${dimU.toFixed(2)} m`, 'default', false);
    this.addDimensionLabel(vStart.clone().add(vEnd).multiplyScalar(0.5), `${dimV.toFixed(2)} m`, 'default', false);
    this.addDimensionLabel(hStart.clone().add(hEnd).multiplyScalar(0.5), `${height.toFixed(2)} m`, 'default', false);

    this.requestRender();

    return {
      kind: 'element',
      compositeId,
      name: el?.name || 'Elemento BIM',
      category: el?.category || '—',
      sectorId: el?.sectorId || 'outros',
      length,
      thickness,
      height,
      footprintArea,
      faceArea,
      surfaceArea,
      volume
    };
  }

  getElementInfo(compositeId: string) {
    const [blockId, rawId] = compositeId.split(':');
    const block = this.blocks.get(blockId);
    if (!block) return null;
    const elId = Number(rawId);
    const element = block.elementLookup.get(elId);
    if (!element) return null;
    const psets = block.scene.propertySets.filter((p) => element.propertySetIds.includes(p.id));
    return {
      compositeId,
      blockId,
      fileName: block.scene.summary.fileName,
      element,
      propertySets: psets
    };
  }

  getAggregatedData() {
    const sectorMap = new Map<SectorId, SectorStat>();
    const levels: Array<{
      id: number;
      blockId: string;
      fileName: string;
      name: string;
      elevation: number;
      elementCount: number;
    }> = [];
    const elements: Array<{
      compositeId: string;
      blockId: string;
      fileName: string;
      id: number;
      name: string;
      category: string;
      sectorId: SectorId;
      typeName: string | null;
      levelName: string | null;
    }> = [];

    let totalElementsWithGeom = 0;
    let totalTriangles = 0;
    let visibleBlocks = 0;

    for (const blockId of this.blockOrder) {
      const block = this.blocks.get(blockId);
      if (!block) continue;
      const isBlockVisible = this.state.isolatedBlockId
        ? this.state.isolatedBlockId === block.id
        : block.visible;
      if (isBlockVisible) visibleBlocks++;

      const s = block.scene.summary;
      totalElementsWithGeom += s.elementsWithGeometry;
      totalTriangles += s.triangleCount;

      for (const sec of s.sectors) {
        const resolvedColor = this.customSectorColors.get(sec.id) || sec.color;
        const existing = sectorMap.get(sec.id);
        if (existing) {
          existing.elementCount += sec.elementCount;
          existing.instanceCount += sec.instanceCount;
        } else {
          sectorMap.set(sec.id, { ...sec, color: resolvedColor });
        }
      }

      const levelNameById = new Map<number, string>();
      for (const lv of s.levels) {
        levelNameById.set(lv.id, lv.name);
        levels.push({
          id: lv.id,
          blockId,
          fileName: s.fileName,
          name: lv.name,
          elevation: lv.elevation,
          elementCount: lv.elementCount
        });
      }

      for (const el of block.scene.elements) {
        if (!el.hasGeometry) continue;
        elements.push({
          compositeId: `${blockId}:${el.id}`,
          blockId,
          fileName: s.fileName,
          id: el.id,
          name: el.name,
          category: el.category,
          sectorId: el.sectorId,
          typeName: el.typeName,
          levelName: el.levelId != null ? levelNameById.get(el.levelId) || null : null
        });
      }
    }

    return {
      blockCount: this.blockOrder.length,
      visibleBlocks,
      totalElementsWithGeom,
      totalTriangles,
      sectors: Array.from(sectorMap.values()).sort((a, b) => a.sortOrder - b.sortOrder),
      levels: levels.sort((a, b) => a.elevation - b.elevation),
      elements
    };
  }

  getAllLoadedScenes(): BimSceneMetadata[] {
    return this.blockOrder
      .map((id) => this.blocks.get(id)?.scene)
      .filter((s): s is BimSceneMetadata => Boolean(s));
  }

  captureScreenshotDataUrl(): string | null {
    try {
      this.renderer.render(this.scene, this.activeCamera);
      return this.canvas.toDataURL('image/png');
    } catch {
      return null;
    }
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    if (this.settleTimer) clearTimeout(this.settleTimer);
    if (this.cameraSettleTimer) clearTimeout(this.cameraSettleTimer);
    this.resizeObserver.disconnect();
    this.controls.removeEventListener('start', this.onControlsStart);
    this.controls.removeEventListener('end', this.onControlsEnd);
    this.controls.removeEventListener('change', this.onControlsChange);
    this.canvas.removeEventListener('wheel', this.onCanvasWheel, { capture: true });
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);

    this.clearAll();
    this.edgeMaterial.dispose();
    this.selectedMaterial.dispose();
    for (const mat of this.materialPool.values()) mat.dispose();
    this.materialPool.clear();
    for (const tex of Object.values(this.bgTextures)) tex.dispose();
    this.bgTextures = {};
    this.envRT?.dispose();
    this.controls.dispose();
    this.renderer.dispose();
  }
}
