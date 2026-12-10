import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { BimWorkerPool } from '/js/worker-pool.js?v=10';

const SECTOR_EXPLODE_RANK = {
  topografia: 0,
  fundacao: 1,
  estrutura: 2,
  alvenaria: 3,
  esquadrias: 4,
  eletrica: 5,
  hidraulica: 6,
  climatizacao: 7,
  acabamentos: 8,
  cobertura: 9,
  outros: 10
};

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
const _tmpBox = new THREE.Box3();
const _tmpCenter = new THREE.Vector3();
const _tmpMat = new THREE.Matrix4();
const _tmpMeasureMat = new THREE.Matrix4();
const _tmpNormMat = new THREE.Matrix3();
const _tmpColor = new THREE.Color();
const _identityMat = new THREE.Matrix4();
const _zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);

const MAX_MERGED_VERTS_PER_CHUNK = 300_000;
const MAX_SECTOR_EDGE_FLOATS = 1_200_000;

function findElementByTriIndex(triRanges, triIdx) {
  if (!triRanges || triRanges.length === 0) return null;
  let lo = 0;
  let hi = triRanges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const range = triRanges[mid];
    if (triIdx < range.startTri) {
      hi = mid - 1;
    } else if (triIdx >= range.endTri) {
      lo = mid + 1;
    } else {
      return range.elementId;
    }
  }
  return null;
}

export class BimViewer3D {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.callbacks = callbacks;
    this.workerPool = new BimWorkerPool(6);
    this._nextColorSeq = 0;
    this._pendingBlockTokens = new Map();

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
    this._bgTextures = {};
    this._currentTheme = 'dark';
    this.scene.background = this.#getStudioBackgroundTexture('dark');
    this.modelGroup = new THREE.Group();
    this.helpersGroup = new THREE.Group();
    this.measureGroup = new THREE.Group();
    this.selectionHighlightGroup = new THREE.Group();
    this.selectionHighlightGroup.name = 'selection_highlight';
    this.scene.add(this.modelGroup, this.selectionHighlightGroup, this.helpersGroup, this.measureGroup);

    const width = canvas.clientWidth || 800;
    const height = canvas.clientHeight || 600;
    const aspect = width / Math.max(1, height);

    this.perspCamera = new THREE.PerspectiveCamera(45, aspect, 0.1, 5000);
    this.perspCamera.position.set(18, 16, 18);

    this.orthoHalfHeight = 12;
    this.orthoCamera = new THREE.OrthographicCamera(
      -this.orthoHalfHeight * aspect,
      this.orthoHalfHeight * aspect,
      this.orthoHalfHeight,
      -this.orthoHalfHeight,
      -1000,
      5000
    );

    this.activeCamera = this.perspCamera;
    this.viewMode = '3d'; // '3d' | 'plan-3d' | '2d-plan' | '2d-section'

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

    this.#setupStudioEnvironment();
    this.#setupLights();
    this.#setupHelpers();

    // 6 Section Box Clipping Planes (ZMax, ZMin, XMax, XMin, YMax, YMin) oriented along editable X/Y/Z axes
    this.clipPlanes = [
      new THREE.Plane(new THREE.Vector3(0, -1, 0), 1000),
      new THREE.Plane(new THREE.Vector3(0, 1, 0), 1000),
      new THREE.Plane(new THREE.Vector3(-1, 0, 0), 1000),
      new THREE.Plane(new THREE.Vector3(1, 0, 0), 1000),
      new THREE.Plane(new THREE.Vector3(0, 0, 1), 1000),
      new THREE.Plane(new THREE.Vector3(0, 0, -1), 1000)
    ];

    this.clipAxesRotation = {
      rotXDeg: 0,
      rotYDeg: 0,
      rotZDeg: 0,
      sourceElementName: null
    };

    this.state = {
      colorMode: 'sector',
      showEdges: true,
      showGrid: true,
      shadowsEnabled: true,
      lightweightMode: false,
      showSectionGuide: true,
      pickClipPlaneMode: false,
      measureMode: 'off', // 'off' | 'ruler' | 'element' | 'area' | 'box'
      explodeFactor: 0,
      hiddenSectors: new Set(),
      ghostSectors: new Set(),
      hiddenElements: new Set(),
      isolatedSector: null,
      isolatedBlockId: null,
      selectedCompositeId: null
    };

    this.userOverrodeLightweight = false;
    this.currentShadowMapSize = 2048;

    this.blocks = new Map();
    this.blockOrder = [];
    this.sectorMetaById = new Map();
    this.materialPool = new Map();
    this.totalTriangles = 0;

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

    this.raycaster = new THREE.Raycaster();
    this.pointerDownPos = null;
    this.measurePoints = [];
    this.pendingMeasureGroup = new THREE.Group();
    this.measureGroup.add(this.pendingMeasureGroup);
    this.labelsLayerEl = document.getElementById('dimension-labels-layer');
    this.dimensionLabels = [];
    this.pendingLabels = [];
    this.cameraAnim = null;

    // Smooth inertial zoom & adaptive interaction state
    this.zoomVelocity = 0;
    this.zoomPointer = null;
    this.isInteracting = false;
    this.deferEdgesDuringMotion = false;
    this.lastRenderMs = 0;
    this.settleTimer = null;
    this.renderRequested = true;
    this.currentPixelRatio = 1;

    this.lastCompassQuat = new THREE.Quaternion();
    this.compassAxesEl = document.getElementById('compass-axes');

    this.#applyTargetPixelRatio();
    this.#bindEvents();
    this.#handleResize();
    this.#animate();
  }

  requestRender() {
    this.renderRequested = true;
  }

  #invalidateShadows() {
    if (this.state.shadowsEnabled) {
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.requestRender();
  }

  #applyTargetPixelRatio() {
    const dpr = window.devicePixelRatio || 1;
    let target;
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
      this.#handleResize(false);
    }
  }

  #markInteracting() {
    if (!this.isInteracting) {
      this.isInteracting = true;
      this.#applyTargetPixelRatio();
      if (this.totalTriangles > 300_000 && this.lastRenderMs > 16) {
        this.deferEdgesDuringMotion = true;
        this.#syncBatchedEdgesVisibility();
      }
    }

    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      this.isInteracting = false;
      this.deferEdgesDuringMotion = false;
      this.#applyTargetPixelRatio();
      this.#syncBatchedEdgesVisibility();
      this.requestRender();
    }, 135);
  }

  #setupStudioEnvironment() {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x1e293b);

    const overhead = new THREE.Mesh(
      new THREE.PlaneGeometry(24, 24),
      new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide })
    );
    overhead.position.set(0, 12, 0);
    overhead.rotation.x = Math.PI / 2;
    envScene.add(overhead);

    const warmSide = new THREE.Mesh(
      new THREE.PlaneGeometry(18, 12),
      new THREE.MeshBasicMaterial({ color: 0xfef3c7, side: THREE.DoubleSide })
    );
    warmSide.position.set(12, 4, 8);
    warmSide.lookAt(0, 0, 0);
    envScene.add(warmSide);

    const coolSide = new THREE.Mesh(
      new THREE.PlaneGeometry(18, 12),
      new THREE.MeshBasicMaterial({ color: 0x93c5fd, side: THREE.DoubleSide })
    );
    coolSide.position.set(-12, 5, -8);
    coolSide.lookAt(0, 0, 0);
    envScene.add(coolSide);

    const envRT = pmrem.fromScene(envScene, 0.04);
    this.scene.environment = envRT.texture;
    this.scene.environmentIntensity = 0.55;

    for (const child of envScene.children) {
      child.geometry?.dispose();
      child.material?.dispose();
    }
    pmrem.dispose();
  }

  #setupLights() {
    this.hemiLight = new THREE.HemisphereLight(0xf8fafc, 0x334155, 0.95);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfffbeb, 1.55);
    this.sunLight.position.set(24, 38, 26);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.025;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.fillLight = new THREE.DirectionalLight(0xbae6fd, 0.48);
    this.fillLight.position.set(-22, 16, -24);
    this.scene.add(this.fillLight);
  }

  #setupHelpers() {
    this.gridMajor = new THREE.GridHelper(60, 12, 0x38bdf8, 0x475569);
    this.gridMajor.material.transparent = true;
    this.gridMajor.material.opacity = 0.3;

    this.gridMinor = new THREE.GridHelper(60, 60, 0x334155, 0x334155);
    this.gridMinor.material.transparent = true;
    this.gridMinor.material.opacity = 0.14;

    this.shadowGround = new THREE.Mesh(
      new THREE.PlaneGeometry(120, 120),
      new THREE.ShadowMaterial({ opacity: 0.25 })
    );
    this.shadowGround.rotation.x = -Math.PI / 2;
    this.shadowGround.receiveShadow = true;

    this.helpersGroup.add(this.gridMinor, this.gridMajor, this.shadowGround);

    const sliceGeo = new THREE.PlaneGeometry(1, 1);
    sliceGeo.rotateX(-Math.PI / 2);
    const sliceMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.12,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    this.slicePlaneMesh = new THREE.Mesh(sliceGeo, sliceMat);
    this.slicePlaneMesh.visible = false;

    const sliceBorderGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 0.01, 1));
    this.sliceBorder = new THREE.LineSegments(
      sliceBorderGeo,
      new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.78 })
    );
    this.slicePlaneMesh.add(this.sliceBorder);

    const boxEdgeGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
    this.sectionBoxWire = new THREE.LineSegments(
      boxEdgeGeo,
      new THREE.LineBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.72 })
    );
    this.sectionBoxWire.visible = false;

    this.helpersGroup.add(this.slicePlaneMesh, this.sectionBoxWire);
  }

  #bindEvents() {
    this.resizeObserver = new ResizeObserver(() => this.#handleResize(true));
    this.resizeObserver.observe(this.canvas.parentElement || this.canvas);

    this.controls.addEventListener('start', () => {
      this.cameraAnim = null;
      this.zoomVelocity = 0;
      this.#markInteracting();
      this.requestRender();
    });

    this.controls.addEventListener('change', () => {
      this.requestRender();
    });

    // Smooth inertial cursor-centered wheel zoom (calm, controlled increments)
    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      e.stopPropagation();

      this.cameraAnim = null;
      let delta = e.deltaY;
      if (e.deltaMode === 1) delta *= 16;
      else if (e.deltaMode === 2) delta *= 240;
      delta = Math.max(-120, Math.min(120, delta));

      this.zoomVelocity = Math.max(-0.16, Math.min(0.16, this.zoomVelocity + delta * 0.00036));
      this.zoomPointer = { x: e.clientX, y: e.clientY };
      this.#markInteracting();
      this.requestRender();
    }, { passive: false, capture: true });

    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button === 0) {
        this.pointerDownPos = { x: e.clientX, y: e.clientY };
      }
    });

    this.canvas.addEventListener('pointerup', (e) => {
      if (e.button !== 0 || !this.pointerDownPos) return;
      const dist = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
      this.pointerDownPos = null;
      if (dist <= 5) {
        this.#handleCanvasClick(e);
      }
    });
  }

  #handleResize(triggerRender = true) {
    const parent = this.canvas.parentElement;
    const width = Math.max(1, parent ? parent.clientWidth : this.canvas.clientWidth);
    const height = Math.max(1, parent ? parent.clientHeight : this.canvas.clientHeight);
    const aspect = width / height;

    this.renderer.setSize(width, height, false);
    this.perspCamera.aspect = aspect;
    this.perspCamera.updateProjectionMatrix();

    this.orthoCamera.left = -this.orthoHalfHeight * aspect;
    this.orthoCamera.right = this.orthoHalfHeight * aspect;
    this.orthoCamera.top = this.orthoHalfHeight;
    this.orthoCamera.bottom = -this.orthoHalfHeight;
    this.orthoCamera.updateProjectionMatrix();

    if (triggerRender) this.requestRender();
  }

  #animate = () => {
    this.rafId = requestAnimationFrame(this.#animate);

    const zoomMoved = this.#stepZoomInertia();
    const camMoved = this.#stepCameraAnimation();
    const controlsMoved = this.controls.update();

    if (this.renderRequested || zoomMoved || camMoved || controlsMoved) {
      this.renderRequested = false;
      this.#updateCompass();
      if (this.renderer.shadowMap.enabled && this.sunLight?.castShadow && !this.sunLight.shadow.map) {
        this.renderer.shadowMap.needsUpdate = true;
      }
      const t0 = performance.now();
      this.renderer.render(this.scene, this.activeCamera);
      this.lastRenderMs = performance.now() - t0;
      this.#updateDimensionLabels();
    }
  };

  #stepZoomInertia() {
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

    if (this.activeCamera.isPerspectiveCamera) {
      const dist = this.activeCamera.position.distanceTo(this.controls.target);
      const newDist = THREE.MathUtils.clamp(dist * scale, this.controls.minDistance, this.controls.maxDistance);
      const move = dist - newDist;

      if (Math.abs(move) > 1e-6) {
        _tmpVec.set(ndcX, ndcY, 0.5).unproject(this.activeCamera).sub(this.activeCamera.position).normalize();
        this.activeCamera.position.addScaledVector(_tmpVec, move);
        _tmpForward.set(0, 0, -1).applyQuaternion(this.activeCamera.quaternion);
        this.controls.target.copy(this.activeCamera.position).addScaledVector(_tmpForward, newDist);
        this.activeCamera.updateMatrixWorld();
      }
    } else if (this.activeCamera.isOrthographicCamera) {
      _tmpBefore.set(ndcX, ndcY, 0).unproject(this.orthoCamera);
      const nextZoom = THREE.MathUtils.clamp(this.orthoCamera.zoom / scale, 0.08, 120);
      if (Math.abs(nextZoom - this.orthoCamera.zoom) > 1e-6) {
        this.orthoCamera.zoom = nextZoom;
        this.orthoCamera.updateProjectionMatrix();
        _tmpAfter.set(ndcX, ndcY, 0).unproject(this.orthoCamera);
        const shift = _tmpBefore.sub(_tmpAfter);
        this.orthoCamera.position.add(shift);
        this.controls.target.add(shift);
        this.orthoCamera.updateMatrixWorld();
      }
    }

    this.#markInteracting();
    return true;
  }

  #stepCameraAnimation() {
    if (!this.cameraAnim) return false;
    const elapsed = performance.now() - this.cameraAnim.startTime;
    const t = Math.min(1, elapsed / this.cameraAnim.duration);
    const ease = 1 - Math.pow(1 - t, 3);

    this.activeCamera.position.lerpVectors(this.cameraAnim.fromPos, this.cameraAnim.toPos, ease);
    this.controls.target.lerpVectors(this.cameraAnim.fromTarget, this.cameraAnim.toTarget, ease);
    this.activeCamera.up.copy(this.cameraAnim.up);
    this.activeCamera.lookAt(this.controls.target);

    if (t >= 1) {
      this.cameraAnim = null;
    }
    return true;
  }

  #updateCompass() {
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
    ].map(a => {
      const p = a.vec.applyQuaternion(inv);
      return { ...a, x: p.x * 29, y: -p.y * 29, z: p.z };
    }).sort((a, b) => a.z - b.z);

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

  #getStudioBackgroundTexture(theme) {
    const key = theme === 'light' ? 'light' : 'dark';
    if (this._bgTextures[key]) return this._bgTextures[key];

    const c = document.createElement('canvas');
    c.width = 2;
    c.height = 256;
    const ctx = c.getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 0, 256);
    if (key === 'light') {
      grad.addColorStop(0, '#f5f7fa');
      grad.addColorStop(0.55, '#eaedf3');
      grad.addColorStop(1, '#d4dde8');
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
    this._bgTextures[key] = tex;
    return tex;
  }

  setTheme(theme) {
    const key = theme === 'light' ? 'light' : 'dark';
    this._currentTheme = key;
    this.scene.background = this.#getStudioBackgroundTexture(key);
    if (key === 'light') {
      this.edgeMaterial.color.setHex(0x1e293b);
      this.edgeMaterial.opacity = this.viewMode.startsWith('2d') ? 0.58 : 0.32;
      this.gridMajor.material.opacity = 0.22;
      this.gridMinor.material.opacity = 0.08;
      this.shadowGround.material.opacity = 0.14;
      this.scene.environmentIntensity = 0.50;
    } else {
      this.edgeMaterial.color.setHex(0x0b0f17);
      this.edgeMaterial.opacity = this.viewMode.startsWith('2d') ? 0.68 : 0.34;
      this.gridMajor.material.opacity = 0.24;
      this.gridMinor.material.opacity = 0.09;
      this.shadowGround.material.opacity = 0.22;
      this.scene.environmentIntensity = 0.65;
    }
    this.requestRender();
  }

  get maxFileThreads() {
    return this.workerPool?.maxThreads || 1;
  }

  get threadCount() {
    return this.workerPool?.spawnedCount || 0;
  }

  addBlock(scenePayload, bufferArrayBuffer) {
    const blockId = scenePayload.summary.id;
    if (this.blocks.has(blockId)) {
      this.removeBlock(blockId, false);
    }

    const prep = this.#prepareBlockSetup(scenePayload, bufferArrayBuffer);
    this.#appendSyncMergedBuckets(prep);
    return this.#finalizeBlockEntry(prep);
  }

  #appendSyncMergedBuckets(prep) {
    for (const bucket of prep.mergeBuckets.values()) {
      const batches = this.#buildMergedBatchChunks(
        bucket,
        prep.blockId,
        prep.blockColor,
        prep.disposableGeometries
      );
      for (const bEntry of batches) {
        prep.blockGroup.add(bEntry.mesh);
        prep.sectorRenderBatches.push(bEntry);
      }
    }
  }

  async addBlockAsync(scenePayload, bufferArrayBuffer) {
    const blockId = scenePayload.summary.id;
    const loadToken = Symbol(blockId);
    this._pendingBlockTokens.set(blockId, loadToken);

    const existingColor = this.blocks.get(blockId)?.blockColor || null;
    const prep = this.#prepareBlockSetup(scenePayload, bufferArrayBuffer, existingColor);

    try {
      const chunkDescriptors = [];
      const taskMeta = [];

      for (const bucket of prep.mergeBuckets.values()) {
        const chunks = this.#splitBucketIntoChunks(bucket);
        for (const chunk of chunks) {
          chunkDescriptors.push(chunk);
          taskMeta.push({
            sectorId: bucket.sectorId,
            alphaBucket: bucket.alphaBucket,
            roughness: bucket.roughness,
            metalness: bucket.metalness,
            defaultBaseColor: bucket.items[0]?.baseColor || '#94a3b8'
          });
        }
      }

      if (chunkDescriptors.length > 0 && this.workerPool.isMultiThreaded) {
        try {
          // 1 dedicated Web Worker thread processes the entire file sequentially (no cross-thread file splitting)
          const { data, transfer } = this.#buildFileMeshWorkerPayload(chunkDescriptors);
          const workerResponse = await this.workerPool.run('process_file_meshes', data, transfer);
          if (this._pendingBlockTokens.get(blockId) !== loadToken) {
            this.#disposePrepResources(prep);
            return null;
          }

          const workerResults = workerResponse?.chunks || [];
          for (let i = 0; i < workerResults.length; i++) {
            const res = workerResults[i];
            const meta = taskMeta[i];
            const elIdxRanges = new Map();
            for (const [elId, startIdx, countIdx] of res.elIdxEntries) {
              let list = elIdxRanges.get(elId);
              if (!list) {
                list = [];
                elIdxRanges.set(elId, list);
              }
              list.push([startIdx, countIdx]);
            }

            const bEntry = this.#buildMergedBatchMesh(
              {
                sectorId: meta.sectorId,
                alphaBucket: meta.alphaBucket,
                roughness: meta.roughness,
                metalness: meta.metalness,
                blockId: prep.blockId,
                blockColor: prep.blockColor,
                defaultBaseColor: meta.defaultBaseColor,
                disposableGeometries: prep.disposableGeometries
              },
              {
                posOut: res.posOut,
                normOut: res.normOut,
                colOut: res.colOut,
                idxOut: res.idxOut,
                triRanges: res.triRanges,
                elIdxRanges,
                boxMin: res.boxMin,
                boxMax: res.boxMax,
                sphereCenter: res.sphereCenter,
                sphereRadius: res.sphereRadius
              }
            );
            prep.blockGroup.add(bEntry.mesh);
            prep.sectorRenderBatches.push(bEntry);
          }
        } catch (err) {
          console.warn('Worker fallback (process_file_meshes):', err);
          if (this._pendingBlockTokens.get(blockId) !== loadToken) {
            this.#disposePrepResources(prep);
            return null;
          }
          this.#appendSyncMergedBuckets(prep);
        }
      } else {
        this.#appendSyncMergedBuckets(prep);
      }

      if (this._pendingBlockTokens.get(blockId) !== loadToken) {
        this.#disposePrepResources(prep);
        return null;
      }

      if (this.blocks.has(blockId)) {
        this.removeBlock(blockId, false);
      }
      return this.#finalizeBlockEntry(prep);
    } finally {
      if (this._pendingBlockTokens.get(blockId) === loadToken) {
        this._pendingBlockTokens.delete(blockId);
      }
    }
  }

  #disposePrepResources(prep) {
    for (const geo of prep.disposableGeometries) geo.dispose();
    for (const mat of prep.disposableMaterials) mat.dispose();
  }

  #prepareBlockSetup(scenePayload, bufferArrayBuffer, colorOverride = null) {
    const { summary, materials, geometries, instances, elements } = scenePayload;
    const blockId = summary.id;
    const blockColor = colorOverride || BLOCK_PALETTE[(this._nextColorSeq++) % BLOCK_PALETTE.length];

    for (const sec of summary.sectors) {
      if (!this.sectorMetaById.has(sec.id)) {
        this.sectorMetaById.set(sec.id, sec);
      }
    }

    const elementLookup = new Map();
    for (const el of elements) {
      elementLookup.set(el.id, el);
    }

    const materialLookup = new Map();
    for (const mat of materials) {
      materialLookup.set(mat.id, mat);
    }

    const blockGroup = new THREE.Group();
    blockGroup.name = `block_${blockId}`;

    const disposableGeometries = [];
    const disposableMaterials = [];
    const sectorRenderBatches = [];
    const rawLineObjects = [];
    const elementBoundsMap = new Map();
    const elementGeomInstances = new Map();
    const elementSectorMap = new Map();

    const threeGeomLookup = new Map();
    for (const chunk of geometries) {
      const geo = new THREE.BufferGeometry();
      const posArr = new Float32Array(bufferArrayBuffer, chunk.vertexByteOffset, chunk.vertexCount * 3);
      geo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));

      if (chunk.hasNormals && chunk.normalByteOffset >= 0) {
        const normArr = new Float32Array(bufferArrayBuffer, chunk.normalByteOffset, chunk.vertexCount * 3);
        geo.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
      }

      if (chunk.indexCount > 0 && chunk.indexByteOffset >= 0) {
        const idxArr = new Uint32Array(bufferArrayBuffer, chunk.indexByteOffset, chunk.indexCount);
        geo.setIndex(new THREE.BufferAttribute(idxArr, 1));
      }

      if (!chunk.hasNormals && chunk.topology === 'triangles') {
        geo.computeVertexNormals();
      }
      geo.computeBoundingBox();

      const triCount = chunk.topology === 'triangles'
        ? (chunk.indexCount > 0 ? chunk.indexCount / 3 : chunk.vertexCount / 3)
        : 0;

      disposableGeometries.push(geo);
      threeGeomLookup.set(chunk.id, { geo, topology: chunk.topology, triCount });
    }

    // Defer crisp architectural edge extraction to idle frames after first shaded paint
    const pendingEdgeJobs = [];
    const instGroups = new Map();
    const lineGroups = new Map();

    for (const inst of instances) {
      const geomEntry = threeGeomLookup.get(inst.geometryId);
      if (!geomEntry) continue;

      const el = elementLookup.get(inst.elementId);
      const sectorId = el?.sectorId || 'outros';
      const srcMat = inst.materialId != null ? materialLookup.get(inst.materialId) : null;

      const baseColor = inst.colorHexOverride || srcMat?.colorHex || '#94a3b8';
      const alpha = inst.colorHexOverride ? inst.alphaOverride : (srcMat?.alpha ?? 1.0);
      const roughness = srcMat?.roughness ?? 0.6;
      const metalness = srcMat?.metalness ?? 0.08;
      const mat = inst.matrixYup ? new THREE.Matrix4().fromArray(inst.matrixYup) : null;

      elementSectorMap.set(inst.elementId, sectorId);

      if (geomEntry.geo.boundingBox) {
        _tmpBox.copy(geomEntry.geo.boundingBox);
        if (mat) _tmpBox.applyMatrix4(mat);
        const existingBox = elementBoundsMap.get(inst.elementId);
        if (existingBox) {
          existingBox.union(_tmpBox);
        } else {
          elementBoundsMap.set(inst.elementId, _tmpBox.clone());
        }
      }

      let instList = elementGeomInstances.get(inst.elementId);
      if (!instList) {
        instList = [];
        elementGeomInstances.set(inst.elementId, instList);
      }
      instList.push({
        geo: geomEntry.geo,
        matrix: mat,
        sectorId,
        isLineOnly: geomEntry.topology === 'lines'
      });

      if (geomEntry.topology === 'lines') {
        let lList = lineGroups.get(sectorId);
        if (!lList) {
          lList = [];
          lineGroups.set(sectorId, lList);
        }
        lList.push({ geomEntry, matrix: mat, baseColor });
        continue;
      }

      const alphaBucket = alpha >= 0.98 ? 1.0 : (alpha >= 0.45 ? 0.5 : 0.2);
      const instKey = `${inst.geometryId}|${sectorId}|${alphaBucket}`;
      let gList = instGroups.get(instKey);
      if (!gList) {
        gList = {
          geomEntry,
          sectorId,
          alphaBucket,
          roughness,
          metalness,
          items: []
        };
        instGroups.set(instKey, gList);
      }
      gList.items.push({
        elementId: inst.elementId,
        geometryId: inst.geometryId,
        geomEntry,
        matrix: mat,
        baseColor
      });

      // Queue edge extraction asynchronously to keep initial load crisp and instant
      if (geomEntry.triCount > 0 && geomEntry.triCount <= 600) {
        pendingEdgeJobs.push({
          geometryId: inst.geometryId,
          geo: geomEntry.geo,
          sectorId,
          matrix: mat
        });
      }
    }

    // Build hybrid batches: InstancedMesh for repeated heavy shapes, Merged Sector Meshes for unique geometry
    const mergeBuckets = new Map();
    for (const group of instGroups.values()) {
      if (group.items.length >= 8 && group.geomEntry.triCount >= 12) {
        const useMat = this.#getPooledMaterial(
          group.sectorId,
          blockColor,
          group.items[0].baseColor,
          group.alphaBucket,
          group.roughness,
          group.metalness,
          false,
          false
        );
        const count = group.items.length;
        if (!group.geomEntry.geo.boundingSphere) {
          group.geomEntry.geo.computeBoundingSphere();
        }
        const instMesh = new THREE.InstancedMesh(group.geomEntry.geo, useMat, count);
        const origColors = new Float32Array(count * 3);
        const instanceElementIds = new Array(count);
        const instMatrices = new Array(count);
        const elInstanceIdxMap = new Map();

        for (let k = 0; k < count; k++) {
          const item = group.items[k];
          const m = item.matrix || _identityMat;
          instMesh.setMatrixAt(k, m);
          instMatrices[k] = m;
          _tmpColor.set(item.baseColor);
          origColors[k * 3] = _tmpColor.r;
          origColors[k * 3 + 1] = _tmpColor.g;
          origColors[k * 3 + 2] = _tmpColor.b;
          instMesh.setColorAt(k, _tmpColor);
          instanceElementIds[k] = item.elementId;

          let idxList = elInstanceIdxMap.get(item.elementId);
          if (!idxList) {
            idxList = [];
            elInstanceIdxMap.set(item.elementId, idxList);
          }
          idxList.push(k);
        }
        instMesh.instanceMatrix.needsUpdate = true;
        if (instMesh.instanceColor) instMesh.instanceColor.needsUpdate = true;
        instMesh.castShadow = group.alphaBucket >= 0.98;
        instMesh.receiveShadow = true;
        instMesh.matrixAutoUpdate = false;
        instMesh.updateMatrix();
        instMesh.userData = {
          blockId,
          sectorId: group.sectorId,
          isBatched: true,
          isInstanced: true,
          instanceElementIds
        };

        blockGroup.add(instMesh);
        sectorRenderBatches.push({
          mesh: instMesh,
          sectorId: group.sectorId,
          blockColor,
          baseColor: group.items[0].baseColor,
          alpha: group.alphaBucket,
          roughness: group.roughness,
          metalness: group.metalness,
          isInstanced: true,
          origColors,
          instMatrices,
          elInstanceIdxMap,
          basePositionY: 0
        });
      } else {
        const mKey = `${group.sectorId}|${group.alphaBucket}`;
        let bucket = mergeBuckets.get(mKey);
        if (!bucket) {
          bucket = {
            sectorId: group.sectorId,
            alphaBucket: group.alphaBucket,
            roughness: group.roughness,
            metalness: group.metalness,
            items: []
          };
          mergeBuckets.set(mKey, bucket);
        }
        for (const item of group.items) {
          bucket.items.push(item);
        }
      }
    }

    // 1D CAD line wireframes are batched alongside instanced geometry before merge dispatch

    // Batch 1D CAD line wireframes per sector
    for (const [sectorId, lList] of lineGroups) {
      let totalFloats = 0;
      for (const item of lList) {
        const p = item.geomEntry.geo.getAttribute('position');
        const idx = item.geomEntry.geo.getIndex();
        totalFloats += idx ? idx.count * 3 : p.count * 3;
      }
      if (totalFloats === 0) continue;

      const posOut = new Float32Array(totalFloats);
      let cursor = 0;
      for (const item of lList) {
        const posSrc = item.geomEntry.geo.getAttribute('position').array;
        const idxAttr = item.geomEntry.geo.getIndex();
        const me = item.matrix ? item.matrix.elements : null;
        const count = idxAttr ? idxAttr.count : item.geomEntry.geo.getAttribute('position').count;
        const idxSrc = idxAttr ? idxAttr.array : null;
        for (let k = 0; k < count; k++) {
          const vi = (idxSrc ? idxSrc[k] : k) * 3;
          const px = posSrc[vi], py = posSrc[vi + 1], pz = posSrc[vi + 2];
          if (me) {
            posOut[cursor++] = me[0] * px + me[4] * py + me[8]  * pz + me[12];
            posOut[cursor++] = me[1] * px + me[5] * py + me[9]  * pz + me[13];
            posOut[cursor++] = me[2] * px + me[6] * py + me[10] * pz + me[14];
          } else {
            posOut[cursor++] = px;
            posOut[cursor++] = py;
            posOut[cursor++] = pz;
          }
        }
      }

      const lGeo = new THREE.BufferGeometry();
      lGeo.setAttribute('position', new THREE.BufferAttribute(posOut, 3));
      lGeo.computeBoundingSphere();
      disposableGeometries.push(lGeo);

      const lineMat = new THREE.LineBasicMaterial({
        color: new THREE.Color(lList[0].baseColor),
        clippingPlanes: this.clipPlanes
      });
      disposableMaterials.push(lineMat);

      const lineBatch = new THREE.LineSegments(lGeo, lineMat);
      lineBatch.matrixAutoUpdate = false;
      lineBatch.updateMatrix();
      lineBatch.raycast = () => {};
      blockGroup.add(lineBatch);
      rawLineObjects.push({
        line: lineBatch,
        sectorId,
        baseColor: lList[0].baseColor,
        basePositionY: 0
      });
    }

    return {
      blockId,
      summary,
      scenePayload,
      blockColor,
      elementLookup,
      elementBoundsMap,
      elementGeomInstances,
      elementSectorMap,
      blockGroup,
      sectorRenderBatches,
      rawLineObjects,
      pendingEdgeJobs,
      disposableGeometries,
      disposableMaterials,
      mergeBuckets
    };
  }

  #finalizeBlockEntry(prep) {
    const {
      blockId,
      summary,
      scenePayload,
      blockColor,
      elementLookup,
      elementBoundsMap,
      elementGeomInstances,
      elementSectorMap,
      blockGroup,
      sectorRenderBatches,
      rawLineObjects,
      pendingEdgeJobs,
      disposableGeometries,
      disposableMaterials
    } = prep;

    let alignMode = 'world';
    const b = summary.bounds;
    if (this.blockOrder.length > 0) {
      const anchor = this.blocks.get(this.blockOrder[0]);
      if (anchor) {
        const aB = anchor.sceneData.summary.bounds;
        const dist = Math.hypot(
          b.originOffsetX - aB.originOffsetX,
          b.originOffsetY - aB.originOffsetY,
          b.originOffsetZ - aB.originOffsetZ
        );
        if (dist > 300) {
          alignMode = 'origin';
        }
      }
    }

    const sectorEdgeLines = new Map();

    const blockEntry = {
      id: blockId,
      fileName: summary.fileName,
      format: summary.format,
      blockColor,
      sceneData: scenePayload,
      elementLookup,
      elementBoundsMap,
      elementGeomInstances,
      elementSectorMap,
      group: blockGroup,
      visible: true,
      ghosted: false,
      alignMode,
      sectorRenderBatches,
      rawLineObjects,
      sectorEdgeLines,
      pendingEdgeJobs,
      _edgesScheduled: false,
      _edgesBuilt: pendingEdgeJobs.length === 0,
      _disposed: false,
      disposableGeometries,
      disposableMaterials
    };

    this.blocks.set(blockId, blockEntry);
    this.blockOrder.push(blockId);
    this.modelGroup.add(blockGroup);

    this.#recomputeTriangleBudget();
    this.#repositionBlocks();
    this.refreshVisualState();
    this.#updateEnvironmentToBounds();

    if ((this.state.showEdges || this.viewMode !== '3d') && !this.state.lightweightMode) {
      this.#ensureBlockEdgesBuilt(blockEntry);
    }
    return blockEntry;
  }

  #attachSectorEdgeLines(blockEntry, sectorId, merged) {
    if (!merged || merged.length === 0) return;
    const edgeGeo = new THREE.BufferGeometry();
    edgeGeo.setAttribute('position', new THREE.BufferAttribute(merged, 3));
    edgeGeo.computeBoundingSphere();
    blockEntry.disposableGeometries.push(edgeGeo);

    const lineSeg = new THREE.LineSegments(edgeGeo, this.edgeMaterial);
    const rank = SECTOR_EXPLODE_RANK[sectorId] ?? 10;
    lineSeg.position.y = rank * this.state.explodeFactor * 0.25;
    lineSeg.matrixAutoUpdate = false;
    lineSeg.updateMatrix();
    lineSeg.raycast = () => {};
    blockEntry.group.add(lineSeg);
    blockEntry.sectorEdgeLines.set(sectorId, lineSeg);
  }

  #ensureBlockEdgesBuilt(blockEntry) {
    if (!blockEntry || blockEntry._disposed || blockEntry._edgesBuilt || blockEntry._edgesScheduled) return;
    const jobs = blockEntry.pendingEdgeJobs;
    if (!jobs || jobs.length === 0) {
      blockEntry._edgesBuilt = true;
      return;
    }

    blockEntry._edgesScheduled = true;

    if (this.workerPool?.isMultiThreaded) {
      this.#ensureBlockEdgesBuiltWorkers(blockEntry, jobs);
      return;
    }
    this.#ensureBlockEdgesBuiltSync(blockEntry, jobs);
  }

  #ensureBlockEdgesBuiltWorkers(blockEntry, jobs) {
    const jobsBySector = new Map();
    const geomMap = new Map();
    const transfer = [];

    for (const job of jobs) {
      if (!this.#packUniqueGeometryForWorker(geomMap, transfer, job.geometryId, job.geo, false)) {
        continue;
      }
      let list = jobsBySector.get(job.sectorId);
      if (!list) {
        list = [];
        jobsBySector.set(job.sectorId, list);
      }
      list.push({
        geometryId: job.geometryId,
        m: job.matrix ? Array.from(job.matrix.elements) : null
      });
    }

    const sectors = [];
    for (const [sectorId, workerJobs] of jobsBySector) {
      if (workerJobs.length > 0) {
        sectors.push({ sectorId, jobs: workerJobs });
      }
    }

    if (sectors.length === 0) {
      blockEntry.pendingEdgeJobs = null;
      blockEntry._edgesBuilt = true;
      blockEntry._edgesScheduled = false;
      return;
    }

    const cosThreshold = Math.cos((28 * Math.PI) / 180);

    // Process all sectors of this file sequentially inside 1 dedicated Worker thread
    this.workerPool
      .run(
        'extract_file_edges',
        {
          geoms: Array.from(geomMap.values()),
          sectors,
          maxFloats: MAX_SECTOR_EDGE_FLOATS,
          cosThreshold
        },
        transfer
      )
      .then((res) => {
        if (blockEntry._disposed || !this.blocks.has(blockEntry.id)) return;
        for (const sec of (res?.sectors || [])) {
          if (sec?.merged && sec.merged.length > 0 && !blockEntry.sectorEdgeLines.has(sec.sectorId)) {
            this.#attachSectorEdgeLines(blockEntry, sec.sectorId, sec.merged);
          }
        }
        blockEntry.pendingEdgeJobs = null;
        blockEntry._edgesBuilt = true;
        blockEntry._edgesScheduled = false;
        this.#syncBatchedEdgesVisibility();
        this.requestRender();
      })
      .catch((err) => {
        console.warn('Worker fallback (extract_file_edges):', err);
        if (blockEntry._disposed || !this.blocks.has(blockEntry.id)) return;
        this.#ensureBlockEdgesBuiltSync(blockEntry, jobs);
      });
  }

  #ensureBlockEdgesBuiltSync(blockEntry, jobs) {
    const edgeCacheByGeomId = new Map();
    const sectorEdgeChunks = new Map();
    const sectorEdgeFloatCount = new Map();
    let jobIndex = 0;

    const processSlice = () => {
      if (blockEntry._disposed || !this.blocks.has(blockEntry.id)) return;
      if (this.state.lightweightMode && !this.viewMode.startsWith('2d')) {
        blockEntry._edgesScheduled = false;
        return;
      }

      const t0 = performance.now();
      while (jobIndex < jobs.length) {
        const job = jobs[jobIndex++];
        const prevFloats = sectorEdgeFloatCount.get(job.sectorId) || 0;
        if (prevFloats < MAX_SECTOR_EDGE_FLOATS) {
          let localEdgePos = edgeCacheByGeomId.get(job.geometryId);
          if (localEdgePos === undefined) {
            const eg = new THREE.EdgesGeometry(job.geo, 28);
            localEdgePos = eg.getAttribute('position').array.slice();
            eg.dispose();
            edgeCacheByGeomId.set(job.geometryId, localEdgePos);
          }
          if (localEdgePos.length > 0) {
            let list = sectorEdgeChunks.get(job.sectorId);
            if (!list) {
              list = [];
              sectorEdgeChunks.set(job.sectorId, list);
            }
            if (job.matrix) {
              const transformed = new Float32Array(localEdgePos.length);
              const me = job.matrix.elements;
              for (let k = 0; k < localEdgePos.length; k += 3) {
                const px = localEdgePos[k], py = localEdgePos[k + 1], pz = localEdgePos[k + 2];
                transformed[k]     = me[0] * px + me[4] * py + me[8]  * pz + me[12];
                transformed[k + 1] = me[1] * px + me[5] * py + me[9]  * pz + me[13];
                transformed[k + 2] = me[2] * px + me[6] * py + me[10] * pz + me[14];
              }
              list.push(transformed);
            } else {
              list.push(localEdgePos);
            }
            sectorEdgeFloatCount.set(job.sectorId, prevFloats + localEdgePos.length);
          }
        }
        if ((jobIndex & 15) === 0 && performance.now() - t0 >= 7) {
          requestAnimationFrame(processSlice);
          return;
        }
      }

      for (const [sectorId, chunks] of sectorEdgeChunks) {
        if (blockEntry.sectorEdgeLines.has(sectorId)) continue;
        let totalFloats = 0;
        for (const c of chunks) totalFloats += c.length;
        if (totalFloats === 0) continue;

        const merged = new Float32Array(totalFloats);
        let offset = 0;
        for (const c of chunks) {
          merged.set(c, offset);
          offset += c.length;
        }
        this.#attachSectorEdgeLines(blockEntry, sectorId, merged);
      }

      blockEntry.pendingEdgeJobs = null;
      blockEntry._edgesBuilt = true;
      blockEntry._edgesScheduled = false;
      this.#syncBatchedEdgesVisibility();
      this.requestRender();
    };

    requestAnimationFrame(processSlice);
  }

  #splitBucketIntoChunks(bucket) {
    const chunks = [];
    let currentItems = [];
    let currentVerts = 0;

    for (const item of bucket.items) {
      const vCount = item.geomEntry.geo.getAttribute('position')?.count || 0;
      if (vCount === 0) continue;
      if (currentItems.length > 0 && currentVerts + vCount > MAX_MERGED_VERTS_PER_CHUNK) {
        chunks.push(this.#summarizeChunkItems(currentItems));
        currentItems = [];
        currentVerts = 0;
      }
      currentItems.push(item);
      currentVerts += vCount;
    }
    if (currentItems.length > 0) chunks.push(this.#summarizeChunkItems(currentItems));
    return chunks;
  }

  #summarizeChunkItems(chunkItems) {
    let chunkVertCount = 0;
    let chunkTriCount = 0;
    for (const item of chunkItems) {
      const geo = item.geomEntry.geo;
      const pos = geo.getAttribute('position');
      const idx = geo.getIndex();
      chunkVertCount += pos.count;
      chunkTriCount += idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    }
    return { chunkItems, chunkVertCount, chunkTriCount };
  }

  #packUniqueGeometryForWorker(geomMap, transfer, geometryId, geo, includeNormals = true) {
    if (geometryId == null) {
      throw new Error('Missing geometryId when packing geometry for worker.');
    }
    if (geomMap.has(geometryId)) return true;
    const posAttr = geo?.getAttribute('position');
    if (!posAttr || posAttr.count === 0) return false;

    const posCopy = new Float32Array(posAttr.array);
    transfer.push(posCopy.buffer);

    let normCopy = null;
    if (includeNormals) {
      const normAttr = geo.getAttribute('normal');
      if (normAttr) {
        normCopy = new Float32Array(normAttr.array);
        transfer.push(normCopy.buffer);
      }
    }

    const idxAttr = geo.getIndex();
    let idxCopy = null;
    if (idxAttr) {
      idxCopy = new Uint32Array(idxAttr.array);
      transfer.push(idxCopy.buffer);
    }

    geomMap.set(geometryId, {
      id: geometryId,
      pos: posCopy,
      norm: normCopy,
      idx: idxCopy
    });
    return true;
  }

  #buildFileMeshWorkerPayload(chunks) {
    const geomMap = new Map();
    const transfer = [];
    const workerChunks = [];

    for (const chunk of chunks) {
      const items = [];
      for (const item of chunk.chunkItems) {
        this.#packUniqueGeometryForWorker(geomMap, transfer, item.geometryId, item.geomEntry.geo, true);
        _tmpColor.set(item.baseColor);
        items.push({
          elementId: item.elementId,
          geometryId: item.geometryId,
          m: item.matrix ? Array.from(item.matrix.elements) : null,
          cr: _tmpColor.r,
          cg: _tmpColor.g,
          cb: _tmpColor.b
        });
      }
      workerChunks.push({
        items,
        totalVerts: chunk.chunkVertCount,
        totalTris: chunk.chunkTriCount
      });
    }

    return {
      data: {
        geoms: Array.from(geomMap.values()),
        chunks: workerChunks
      },
      transfer
    };
  }

  #buildMergedBatchMesh(
    { sectorId, alphaBucket, roughness, metalness, blockId, blockColor, defaultBaseColor, disposableGeometries },
    { posOut, normOut, colOut, idxOut, triRanges, elIdxRanges, boxMin, boxMax, sphereCenter, sphereRadius }
  ) {
    const mergedGeo = new THREE.BufferGeometry();
    mergedGeo.setAttribute('position', new THREE.BufferAttribute(posOut, 3));
    mergedGeo.setAttribute('normal', new THREE.BufferAttribute(normOut, 3));
    mergedGeo.setAttribute('color', new THREE.BufferAttribute(colOut, 3));
    mergedGeo.setIndex(new THREE.BufferAttribute(idxOut, 1));
    if (boxMin && boxMax && sphereCenter && Number.isFinite(sphereRadius)) {
      mergedGeo.boundingBox = new THREE.Box3(
        new THREE.Vector3(boxMin[0], boxMin[1], boxMin[2]),
        new THREE.Vector3(boxMax[0], boxMax[1], boxMax[2])
      );
      mergedGeo.boundingSphere = new THREE.Sphere(
        new THREE.Vector3(sphereCenter[0], sphereCenter[1], sphereCenter[2]),
        sphereRadius
      );
    } else {
      mergedGeo.computeBoundingBox();
      mergedGeo.computeBoundingSphere();
    }
    disposableGeometries.push(mergedGeo);

    const mat = this.#getPooledMaterial(
      sectorId,
      blockColor,
      defaultBaseColor,
      alphaBucket,
      roughness,
      metalness,
      false,
      true
    );
    const mesh = new THREE.Mesh(mergedGeo, mat);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.castShadow = alphaBucket >= 0.98;
    mesh.receiveShadow = true;
    mesh.userData = {
      blockId,
      sectorId,
      isBatched: true,
      isInstanced: false,
      triRanges
    };

    return {
      mesh,
      sectorId,
      blockColor,
      baseColor: defaultBaseColor,
      alpha: alphaBucket,
      roughness,
      metalness,
      isInstanced: false,
      triRanges,
      elIdxRanges,
      origIndex: null,
      basePositionY: 0
    };
  }

  #buildMergedBatchChunks(bucket, blockId, blockColor, disposableGeometries) {
    const { sectorId, alphaBucket, roughness, metalness, items } = bucket;
    const chunks = this.#splitBucketIntoChunks(bucket);

    const results = [];
    const defaultBaseColor = items[0]?.baseColor || '#94a3b8';

    for (const { chunkItems, chunkVertCount, chunkTriCount } of chunks) {

      const posOut = new Float32Array(chunkVertCount * 3);
      const normOut = new Float32Array(chunkVertCount * 3);
      const colOut = new Float32Array(chunkVertCount * 3);
      const idxOut = new Uint32Array(chunkTriCount * 3);

      const triRanges = [];
      const elIdxRanges = new Map();

      let vCursor = 0;
      let iCursor = 0;
      let tCursor = 0;

      for (const item of chunkItems) {
        const geo = item.geomEntry.geo;
        const posAttr = geo.getAttribute('position');
        const normAttr = geo.getAttribute('normal');
        const idxAttr = geo.getIndex();
        const vCount = posAttr.count;
        const tCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(vCount / 3);

        const posSrc = posAttr.array;
        const normSrc = normAttr ? normAttr.array : null;
        const m = item.matrix;
        const detNeg = m ? m.determinant() < 0 : false;

        _tmpColor.set(item.baseColor);
        const cr = _tmpColor.r;
        const cg = _tmpColor.g;
        const cb = _tmpColor.b;

        if (m) {
          const e = m.elements;
          const n = _tmpNormMat.getNormalMatrix(m).elements;
          for (let i = 0; i < vCount; i++) {
            const si = i * 3;
            const di = (vCursor + i) * 3;
            const px = posSrc[si], py = posSrc[si + 1], pz = posSrc[si + 2];
            posOut[di]     = e[0] * px + e[4] * py + e[8]  * pz + e[12];
            posOut[di + 1] = e[1] * px + e[5] * py + e[9]  * pz + e[13];
            posOut[di + 2] = e[2] * px + e[6] * py + e[10] * pz + e[14];

            if (normSrc) {
              const nx = normSrc[si], ny = normSrc[si + 1], nz = normSrc[si + 2];
              let tx = n[0] * nx + n[3] * ny + n[6] * nz;
              let ty = n[1] * nx + n[4] * ny + n[7] * nz;
              let tz = n[2] * nx + n[5] * ny + n[8] * nz;
              const len = Math.hypot(tx, ty, tz);
              if (len > 1e-8) {
                tx /= len;
                ty /= len;
                tz /= len;
              }
              normOut[di] = tx;
              normOut[di + 1] = ty;
              normOut[di + 2] = tz;
            } else {
              normOut[di] = 0;
              normOut[di + 1] = 1;
              normOut[di + 2] = 0;
            }

            colOut[di] = cr;
            colOut[di + 1] = cg;
            colOut[di + 2] = cb;
          }
        } else {
          posOut.set(posSrc, vCursor * 3);
          if (normSrc) {
            normOut.set(normSrc, vCursor * 3);
          }
          for (let i = 0; i < vCount; i++) {
            const di = (vCursor + i) * 3;
            colOut[di] = cr;
            colOut[di + 1] = cg;
            colOut[di + 2] = cb;
          }
        }

        const startTri = tCursor;
        const startIdx = iCursor;
        if (idxAttr) {
          const idxSrc = idxAttr.array;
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
        } else {
          for (let t = 0; t < tCount; t++) {
            const s = t * 3;
            const d = iCursor + s;
            const a = vCursor + s;
            const bIdx = vCursor + s + 1;
            const cIdx = vCursor + s + 2;
            idxOut[d] = a;
            if (detNeg) {
              idxOut[d + 1] = cIdx;
              idxOut[d + 2] = bIdx;
            } else {
              idxOut[d + 1] = bIdx;
              idxOut[d + 2] = cIdx;
            }
          }
        }

        const countIdx = tCount * 3;
        if (triRanges.length > 0 && triRanges[triRanges.length - 1].elementId === item.elementId) {
          triRanges[triRanges.length - 1].endTri = startTri + tCount;
        } else {
          triRanges.push({ startTri, endTri: startTri + tCount, elementId: item.elementId });
        }

        let idxList = elIdxRanges.get(item.elementId);
        if (!idxList) {
          idxList = [];
          elIdxRanges.set(item.elementId, idxList);
        }
        idxList.push([startIdx, countIdx]);

        vCursor += vCount;
        iCursor += countIdx;
        tCursor += tCount;
      }

      results.push(this.#buildMergedBatchMesh(
        {
          sectorId,
          alphaBucket,
          roughness,
          metalness,
          blockId,
          blockColor,
          defaultBaseColor,
          disposableGeometries
        },
        { posOut, normOut, colOut, idxOut, triRanges, elIdxRanges }
      ));
    }

    return results;
  }

  removeBlock(blockId, updateScene = true) {
    this._pendingBlockTokens.delete(blockId);
    const block = this.blocks.get(blockId);
    if (!block) return false;

    block._disposed = true;
    block.pendingEdgeJobs = null;
    this.modelGroup.remove(block.group);
    for (const geo of block.disposableGeometries) geo.dispose();
    for (const mat of block.disposableMaterials) mat.dispose();

    this.blocks.delete(blockId);
    this.blockOrder = this.blockOrder.filter(id => id !== blockId);

    if (this.state.isolatedBlockId === blockId) {
      this.state.isolatedBlockId = null;
    }
    if (this.state.selectedCompositeId?.startsWith(`${blockId}:`)) {
      this.state.selectedCompositeId = null;
      this.callbacks.onElementSelected?.(null);
    }

    this.#recomputeTriangleBudget();

    if (updateScene) {
      this.#repositionBlocks();
      this.refreshVisualState();
      this.#updateEnvironmentToBounds();
    }
    return true;
  }

  #recomputeTriangleBudget() {
    let tris = 0;
    for (const block of this.blocks.values()) {
      const visible = this.state.isolatedBlockId
        ? this.state.isolatedBlockId === block.id
        : block.visible;
      if (visible) {
        tris += block.sceneData.summary.triangleCount;
      }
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

    this.#applyTargetPixelRatio();
  }

  #repositionBlocks() {
    if (this.blockOrder.length === 0) return;
    const anchor = this.blocks.get(this.blockOrder[0]);
    if (!anchor) return;
    const aB = anchor.sceneData.summary.bounds;

    for (const blockId of this.blockOrder) {
      const block = this.blocks.get(blockId);
      if (!block) continue;
      if (block.alignMode === 'world') {
        const b = block.sceneData.summary.bounds;
        const dx = b.originOffsetX - aB.originOffsetX;
        const dy = b.originOffsetZ - aB.originOffsetZ;
        const dz = -(b.originOffsetY - aB.originOffsetY);
        block.group.position.set(dx, dy, dz);
      } else {
        block.group.position.set(0, 0, 0);
      }
    }
  }

  getFederatedBounds() {
    const activeBlocks = this.blockOrder
      .map(id => this.blocks.get(id))
      .filter(Boolean);

    if (activeBlocks.length === 0) {
      return {
        minX: -5, minY: 0, minZ: -5,
        maxX: 5, maxY: 5, maxZ: 5,
        originOffsetX: 0, originOffsetY: 0, originOffsetZ: 0
      };
    }

    const visibleBlocks = activeBlocks.filter(b =>
      this.state.isolatedBlockId ? b.id === this.state.isolatedBlockId : b.visible
    );
    const targetBlocks = visibleBlocks.length > 0 ? visibleBlocks : activeBlocks;

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    for (const block of targetBlocks) {
      const b = block.sceneData.summary.bounds;
      const p = block.group.position;
      minX = Math.min(minX, b.minX + p.x);
      minY = Math.min(minY, b.minY + p.y);
      minZ = Math.min(minZ, b.minZ + p.z);
      maxX = Math.max(maxX, b.maxX + p.x);
      maxY = Math.max(maxY, b.maxY + p.y);
      maxZ = Math.max(maxZ, b.maxZ + p.z);
    }

    const anchorBounds = activeBlocks[0].sceneData.summary.bounds;
    return {
      minX, minY, minZ, maxX, maxY, maxZ,
      originOffsetX: anchorBounds.originOffsetX,
      originOffsetY: anchorBounds.originOffsetY,
      originOffsetZ: anchorBounds.originOffsetZ
    };
  }

  getVisibleFocusBounds() {
    const entries = [];

    for (const blockId of this.blockOrder) {
      const block = this.blocks.get(blockId);
      if (!block || !block.group.visible) continue;

      const gp = block.group.position;
      for (const [elId, localBox] of block.elementBoundsMap) {
        const sectorId = block.elementSectorMap.get(elId) || 'outros';
        const visibleBySector = this.state.isolatedSector
          ? sectorId === this.state.isolatedSector
          : !this.state.hiddenSectors.has(sectorId);
        if (!visibleBySector) continue;
        if (this.state.hiddenElements.has(`${block.id}:${elId}`)) continue;

        const explodeY = (SECTOR_EXPLODE_RANK[sectorId] ?? 10) * this.state.explodeFactor * 0.25;
        const dx = gp.x;
        const dy = gp.y + explodeY;
        const dz = gp.z;

        const cx = (localBox.min.x + localBox.max.x) * 0.5 + dx;
        const cy = (localBox.min.y + localBox.max.y) * 0.5 + dy;
        const cz = (localBox.min.z + localBox.max.z) * 0.5 + dz;
        entries.push({
          minX: localBox.min.x + dx,
          minY: localBox.min.y + dy,
          minZ: localBox.min.z + dz,
          maxX: localBox.max.x + dx,
          maxY: localBox.max.y + dy,
          maxZ: localBox.max.z + dz,
          cx,
          cy,
          cz
        });
      }
    }

    if (entries.length === 0) {
      return this.getFederatedBounds();
    }

    let targetEntries = entries;
    if (entries.length >= 12) {
      const xs = entries.map(e => e.cx).sort((a, b) => a - b);
      const zs = entries.map(e => e.cz).sort((a, b) => a - b);
      const q1 = Math.floor(entries.length * 0.25);
      const q3 = Math.floor(entries.length * 0.75);
      const iqrX = Math.max(4, xs[q3] - xs[q1]);
      const iqrZ = Math.max(4, zs[q3] - zs[q1]);
      const minFenceX = xs[q1] - iqrX * 2.5;
      const maxFenceX = xs[q3] + iqrX * 2.5;
      const minFenceZ = zs[q1] - iqrZ * 2.5;
      const maxFenceZ = zs[q3] + iqrZ * 2.5;

      const dense = entries.filter(e =>
        e.cx >= minFenceX && e.cx <= maxFenceX &&
        e.cz >= minFenceZ && e.cz <= maxFenceZ
      );
      if (dense.length >= Math.floor(entries.length * 0.85)) {
        targetEntries = dense;
      }
    }

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const item of targetEntries) {
      if (item.minX < minX) minX = item.minX;
      if (item.minY < minY) minY = item.minY;
      if (item.minZ < minZ) minZ = item.minZ;
      if (item.maxX > maxX) maxX = item.maxX;
      if (item.maxY > maxY) maxY = item.maxY;
      if (item.maxZ > maxZ) maxZ = item.maxZ;
    }

    return { minX, minY, minZ, maxX, maxY, maxZ };
  }

  #updateEnvironmentToBounds() {
    const b = this.getFederatedBounds();
    const focusB = this.getVisibleFocusBounds();
    const cx = (focusB.minX + focusB.maxX) / 2;
    const cy = (focusB.minY + focusB.maxY) / 2;
    const cz = (focusB.minZ + focusB.maxZ) / 2;
    const spanX = Math.max(6, focusB.maxX - focusB.minX);
    const spanZ = Math.max(6, focusB.maxZ - focusB.minZ);
    const spanAll = Math.max(spanX, spanZ, focusB.maxY - focusB.minY);
    const gridSpan = Math.ceil((Math.max(spanX, spanZ) * 1.7) / 5) * 5;

    this.helpersGroup.remove(this.gridMajor, this.gridMinor);
    this.gridMajor.geometry.dispose();
    this.gridMinor.geometry.dispose();

    const majorDivs = Math.max(4, Math.round(gridSpan / 5));
    const minorDivs = Math.min(120, Math.max(10, gridSpan));

    this.gridMajor = new THREE.GridHelper(gridSpan, majorDivs, 0x38bdf8, 0x475569);
    this.gridMajor.material.transparent = true;
    this.gridMajor.material.opacity = 0.3;
    this.gridMajor.position.set(cx, focusB.minY - 0.015, cz);
    this.gridMajor.visible = this.state.showGrid;

    this.gridMinor = new THREE.GridHelper(gridSpan, minorDivs, 0x334155, 0x334155);
    this.gridMinor.material.transparent = true;
    this.gridMinor.material.opacity = 0.14;
    this.gridMinor.position.set(cx, focusB.minY - 0.018, cz);
    this.gridMinor.visible = this.state.showGrid;

    this.helpersGroup.add(this.gridMinor, this.gridMajor);

    this.shadowGround.scale.set(gridSpan * 1.4, gridSpan * 1.4, 1);
    this.shadowGround.position.set(cx, focusB.minY - 0.012, cz);

    const shadowHalf = spanAll * 0.95;
    this.sunLight.position.set(cx + spanAll * 0.95, focusB.maxY + spanAll * 1.35, cz + spanAll * 0.85);
    this.sunLight.target.position.set(cx, cy, cz);
    this.sunLight.shadow.camera.left = -shadowHalf;
    this.sunLight.shadow.camera.right = shadowHalf;
    this.sunLight.shadow.camera.top = shadowHalf;
    this.sunLight.shadow.camera.bottom = -shadowHalf;
    this.sunLight.shadow.camera.near = 0.5;
    this.sunLight.shadow.camera.far = spanAll * 5.0;
    this.sunLight.shadow.camera.updateProjectionMatrix();

    this.resetClipPlanesToBounds(b);
  }

  #getPooledMaterial(
    sectorId,
    blockColorHex,
    baseColorHex,
    alpha,
    roughness,
    metalness,
    blockGhosted,
    allowVertexColors = false
  ) {
    const sectorGhosted = this.state.ghostSectors.has(sectorId);
    const ghosted = blockGhosted || sectorGhosted;
    const mode = this.state.colorMode;
    const useVertexColors = allowVertexColors && mode === 'original';

    let effectiveHex = baseColorHex;
    if (useVertexColors) {
      effectiveHex = '#ffffff';
    } else if (mode === 'sector') {
      effectiveHex = this.sectorMetaById.get(sectorId)?.colorHex || baseColorHex;
    } else if (mode === 'block') {
      effectiveHex = blockColorHex;
    } else if (mode === 'technical') {
      effectiveHex = '#cbd5e1';
    }

    const effectiveAlpha = ghosted ? 0.16 : alpha;
    const isTransparent = effectiveAlpha < 0.99;
    const useLambert = this.state.lightweightMode;
    const key = `${useLambert ? 'L' : 'S'}|${useVertexColors ? 'VC' : effectiveHex}|${effectiveAlpha.toFixed(2)}|${roughness.toFixed(2)}|${metalness.toFixed(2)}|${ghosted}`;

    let mat = this.materialPool.get(key);
    if (!mat) {
      const commonOpts = {
        color: new THREE.Color(effectiveHex),
        transparent: isTransparent,
        opacity: effectiveAlpha,
        depthWrite: !ghosted,
        vertexColors: useVertexColors,
        side: THREE.DoubleSide,
        clippingPlanes: this.clipPlanes,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1
      };
      if (useLambert) {
        mat = new THREE.MeshLambertMaterial(commonOpts);
      } else {
        mat = new THREE.MeshStandardMaterial({
          ...commonOpts,
          roughness: mode === 'technical' ? 0.72 : roughness,
          metalness: mode === 'technical' ? 0.06 : metalness,
          clipShadows: true
        });
      }
      this.materialPool.set(key, mat);
    }
    return mat;
  }

  #syncBatchedEdgesVisibility() {
    const showEdgesEffective = !this.deferEdgesDuringMotion && (this.state.showEdges || this.viewMode !== '3d');
    for (const block of this.blocks.values()) {
      const blockVisible = this.state.isolatedBlockId
        ? this.state.isolatedBlockId === block.id
        : block.visible;

      for (const [sectorId, lineSeg] of block.sectorEdgeLines) {
        const visibleBySector = this.state.isolatedSector
          ? sectorId === this.state.isolatedSector
          : !this.state.hiddenSectors.has(sectorId);
        lineSeg.visible = showEdgesEffective && blockVisible && visibleBySector;
      }
    }
  }

  refreshVisualState(invalidateShadows = true) {
    this.edgeMaterial.opacity = this.viewMode.startsWith('2d') ? 0.68 : 0.38;
    const isOriginalMode = this.state.colorMode === 'original';

    for (const block of this.blocks.values()) {
      const blockVisible = this.state.isolatedBlockId
        ? this.state.isolatedBlockId === block.id
        : block.visible;
      block.group.visible = blockVisible;

      for (const batch of block.sectorRenderBatches) {
        const visibleBySector = this.state.isolatedSector
          ? batch.sectorId === this.state.isolatedSector
          : !this.state.hiddenSectors.has(batch.sectorId);
        batch.mesh.visible = blockVisible && visibleBySector;

        const isGhosted = block.ghosted || this.state.ghostSectors.has(batch.sectorId);
        const allowVC = !batch.isInstanced;

        if (batch.isInstanced && batch.mesh.instanceColor) {
          if (isOriginalMode) {
            batch.mesh.instanceColor.array.set(batch.origColors);
            batch.mesh.material = this.#getPooledMaterial(
              batch.sectorId,
              batch.blockColor,
              '#ffffff',
              batch.alpha,
              batch.roughness,
              batch.metalness,
              block.ghosted,
              false
            );
          } else {
            batch.mesh.instanceColor.array.fill(1.0);
            batch.mesh.material = this.#getPooledMaterial(
              batch.sectorId,
              batch.blockColor,
              batch.baseColor,
              batch.alpha,
              batch.roughness,
              batch.metalness,
              block.ghosted,
              false
            );
          }
          batch.mesh.instanceColor.needsUpdate = true;
        } else {
          batch.mesh.material = this.#getPooledMaterial(
            batch.sectorId,
            batch.blockColor,
            batch.baseColor,
            batch.alpha,
            batch.roughness,
            batch.metalness,
            block.ghosted,
            allowVC
          );
        }

        batch.mesh.castShadow = !isGhosted && batch.alpha >= 0.98;

        const rank = SECTOR_EXPLODE_RANK[batch.sectorId] ?? 10;
        const nextY = batch.basePositionY + rank * this.state.explodeFactor * 0.25;
        if (Math.abs(batch.mesh.position.y - nextY) > 1e-5) {
          batch.mesh.position.y = nextY;
          batch.mesh.updateMatrix();
        }
      }

      for (const lineItem of block.rawLineObjects) {
        const visibleBySector = this.state.isolatedSector
          ? lineItem.sectorId === this.state.isolatedSector
          : !this.state.hiddenSectors.has(lineItem.sectorId);
        lineItem.line.visible = blockVisible && visibleBySector;

        const rank = SECTOR_EXPLODE_RANK[lineItem.sectorId] ?? 10;
        const nextY = lineItem.basePositionY + rank * this.state.explodeFactor * 0.25;
        if (Math.abs(lineItem.line.position.y - nextY) > 1e-5) {
          lineItem.line.position.y = nextY;
          lineItem.line.updateMatrix();
        }
      }

      for (const [sectorId, lineSeg] of block.sectorEdgeLines) {
        const rank = SECTOR_EXPLODE_RANK[sectorId] ?? 10;
        const nextY = rank * this.state.explodeFactor * 0.25;
        if (Math.abs(lineSeg.position.y - nextY) > 1e-5) {
          lineSeg.position.y = nextY;
          lineSeg.updateMatrix();
        }
      }
    }

    this.#syncSelectionHighlight();
    this.#syncBatchedEdgesVisibility();
    if (invalidateShadows) {
      this.#invalidateShadows();
    } else {
      this.requestRender();
    }
  }

  setBlockVisible(blockId, visible) {
    const block = this.blocks.get(blockId);
    if (!block) return;
    block.visible = visible;
    if (this.state.isolatedBlockId && this.state.isolatedBlockId !== blockId && visible) {
      this.state.isolatedBlockId = null;
    }
    this.#recomputeTriangleBudget();
    this.refreshVisualState();
  }

  setAllBlocksVisible(visible) {
    this.state.isolatedBlockId = null;
    for (const block of this.blocks.values()) {
      block.visible = visible;
    }
    this.#recomputeTriangleBudget();
    this.refreshVisualState();
  }

  toggleIsolateBlock(blockId) {
    this.state.isolatedBlockId = this.state.isolatedBlockId === blockId ? null : blockId;
    this.#recomputeTriangleBudget();
    this.refreshVisualState();
  }

  toggleGhostBlock(blockId) {
    const block = this.blocks.get(blockId);
    if (!block) return;
    block.ghosted = !block.ghosted;
    this.refreshVisualState();
  }

  toggleBlockAlignMode(blockId) {
    const block = this.blocks.get(blockId);
    if (!block) return;
    block.alignMode = block.alignMode === 'world' ? 'origin' : 'world';
    this.#repositionBlocks();
    this.#updateEnvironmentToBounds();
    this.#invalidateShadows();
  }

  focusBlock(blockId) {
    const block = this.blocks.get(blockId);
    if (!block) return;
    if (this.blockOrder.length === 1) {
      this.fitToModel();
      return;
    }
    const b = block.sceneData.summary.bounds;
    const p = block.group.position;
    this.#focusBounds({
      minX: b.minX + p.x,
      minY: b.minY + p.y,
      minZ: b.minZ + p.z,
      maxX: b.maxX + p.x,
      maxY: b.maxY + p.y,
      maxZ: b.maxZ + p.z
    }, this.viewMode === '2d-plan' ? 'top' : this.viewMode === '2d-section' ? 'front' : 'iso');
  }

  setSectorVisibility(sectorId, visible) {
    if (visible) {
      this.state.hiddenSectors.delete(sectorId);
    } else {
      this.state.hiddenSectors.add(sectorId);
    }
    if (this.state.isolatedSector && this.state.isolatedSector !== sectorId && visible) {
      this.state.isolatedSector = null;
    }
    this.refreshVisualState();
  }

  setAllSectorsVisible(visible) {
    this.state.isolatedSector = null;
    this.state.hiddenSectors.clear();
    if (!visible) {
      for (const secId of this.sectorMetaById.keys()) {
        this.state.hiddenSectors.add(secId);
      }
    }
    this.refreshVisualState();
  }

  toggleIsolateSector(sectorId) {
    this.state.isolatedSector = this.state.isolatedSector === sectorId ? null : sectorId;
    this.refreshVisualState();
  }

  toggleGhostSector(sectorId) {
    if (this.state.ghostSectors.has(sectorId)) {
      this.state.ghostSectors.delete(sectorId);
    } else {
      this.state.ghostSectors.add(sectorId);
    }
    this.refreshVisualState();
  }

  setHighlightMepPreset(active) {
    this.state.ghostSectors.clear();
    if (active) {
      for (const id of ['topografia', 'estrutura', 'alvenaria', 'cobertura', 'esquadrias', 'acabamentos']) {
        this.state.ghostSectors.add(id);
      }
    }
    this.refreshVisualState();
  }

  setColorMode(mode) {
    this.state.colorMode = mode;
    this.refreshVisualState(false);
  }

  setExplodeFactor(meters) {
    this.state.explodeFactor = meters;
    this.refreshVisualState();
  }

  setEdgesVisible(visible) {
    this.state.showEdges = visible;
    if (visible) {
      for (const block of this.blocks.values()) {
        this.#ensureBlockEdgesBuilt(block);
      }
    }
    this.#syncBatchedEdgesVisibility();
    this.requestRender();
  }

  setGridVisible(visible) {
    this.state.showGrid = visible;
    this.gridMajor.visible = visible;
    this.gridMinor.visible = visible;
    this.requestRender();
  }

  setShadowsEnabled(enabled) {
    this.state.shadowsEnabled = enabled;
    this.renderer.shadowMap.enabled = enabled;
    this.sunLight.castShadow = enabled;
    this.shadowGround.visible = enabled;
    this.#invalidateShadows();
  }

  setLightweightMode(enabled, autoTriggered = false) {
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

    if (!next) {
      for (const block of this.blocks.values()) {
        if (this.state.showEdges || this.viewMode !== '3d') {
          this.#ensureBlockEdgesBuilt(block);
        }
      }
    }

    this.#applyTargetPixelRatio();
    this.refreshVisualState(this.state.shadowsEnabled);
    this.callbacks.onPerformanceModeChanged?.({
      lightweight: this.state.lightweightMode,
      shadows: this.state.shadowsEnabled,
      edges: this.state.showEdges,
      autoTriggered
    });
  }

  setSectionGuideVisible(visible) {
    this.state.showSectionGuide = visible;
    this.#updateSliceHelper();
    this.requestRender();
  }

  getClipAxesState() {
    return { ...this.clipAxesRotation };
  }

  #isClipRotated() {
    const r = this.clipAxesRotation;
    return Math.abs(r.rotXDeg) > 0.01 || Math.abs(r.rotYDeg) > 0.01 || Math.abs(r.rotZDeg) > 0.01;
  }

  #computeClipBasis() {
    const { rotXDeg, rotYDeg, rotZDeg } = this.clipAxesRotation;
    if (!this.#isClipRotated()) {
      return {
        uX: new THREE.Vector3(1, 0, 0),
        uY: new THREE.Vector3(0, 0, -1),
        uZ: new THREE.Vector3(0, 1, 0)
      };
    }
    const m = new THREE.Matrix4().makeRotationFromEuler(
      new THREE.Euler(
        THREE.MathUtils.degToRad(rotXDeg),
        THREE.MathUtils.degToRad(rotYDeg),
        THREE.MathUtils.degToRad(rotZDeg),
        'ZYX'
      )
    );
    const bx = new THREE.Vector3();
    const by = new THREE.Vector3();
    const bz = new THREE.Vector3();
    m.extractBasis(bx, by, bz);

    // Map BIM Z-up axes (x, y, z) -> Three.js Y-up coords (x, z, -y)
    return {
      uX: new THREE.Vector3(bx.x, bx.z, -bx.y).normalize(),
      uY: new THREE.Vector3(by.x, by.z, -by.y).normalize(),
      uZ: new THREE.Vector3(bz.x, bz.z, -bz.y).normalize()
    };
  }

  getClipAxisBounds() {
    if (!this.#isClipRotated() || this.blocks.size === 0) {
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

    const { uX, uY, uZ } = this.#computeClipBasis();
    let xMin = Infinity, xMax = -Infinity;
    let yMin = Infinity, yMax = -Infinity;
    let zMin = Infinity, zMax = -Infinity;
    let foundElementBox = false;

    const projectBox = (minX, minY, minZ, maxX, maxY, maxZ) => {
      const cx = (minX + maxX) * 0.5;
      const cy = (minY + maxY) * 0.5;
      const cz = (minZ + maxZ) * 0.5;
      const hx = (maxX - minX) * 0.5;
      const hy = (maxY - minY) * 0.5;
      const hz = (maxZ - minZ) * 0.5;

      const pcX = uX.x * cx + uX.y * cy + uX.z * cz;
      const phX = Math.abs(uX.x) * hx + Math.abs(uX.y) * hy + Math.abs(uX.z) * hz;
      if (pcX - phX < xMin) xMin = pcX - phX;
      if (pcX + phX > xMax) xMax = pcX + phX;

      const pcY = uY.x * cx + uY.y * cy + uY.z * cz;
      const phY = Math.abs(uY.x) * hx + Math.abs(uY.y) * hy + Math.abs(uY.z) * hz;
      if (pcY - phY < yMin) yMin = pcY - phY;
      if (pcY + phY > yMax) yMax = pcY + phY;

      const pcZ = uZ.x * cx + uZ.y * cy + uZ.z * cz;
      const phZ = Math.abs(uZ.x) * hx + Math.abs(uZ.y) * hy + Math.abs(uZ.z) * hz;
      if (pcZ - phZ < zMin) zMin = pcZ - phZ;
      if (pcZ + phZ > zMax) zMax = pcZ + phZ;
    };

    const activeBlocks = this.blockOrder.map(id => this.blocks.get(id)).filter(Boolean);
    const visibleBlocks = activeBlocks.filter(blk =>
      this.state.isolatedBlockId ? blk.id === this.state.isolatedBlockId : blk.visible
    );
    const targetBlocks = visibleBlocks.length > 0 ? visibleBlocks : activeBlocks;

    for (const block of targetBlocks) {
      const p = block.group.position;
      if (block.elementBoundsMap && block.elementBoundsMap.size > 0) {
        for (const [elId, box] of block.elementBoundsMap) {
          if (!box || box.isEmpty()) continue;
          const sec = block.elementSectorMap.get(elId) || 'outros';
          const ey = (SECTOR_EXPLODE_RANK[sec] ?? 10) * this.state.explodeFactor * 0.25;
          projectBox(
            box.min.x + p.x, box.min.y + p.y + ey, box.min.z + p.z,
            box.max.x + p.x, box.max.y + p.y + ey, box.max.z + p.z
          );
          foundElementBox = true;
        }
      } else {
        const sb = block.sceneData.summary.bounds;
        projectBox(
          sb.minX + p.x, sb.minY + p.y, sb.minZ + p.z,
          sb.maxX + p.x, sb.maxY + p.y, sb.maxZ + p.z
        );
        foundElementBox = true;
      }
    }

    if (!foundElementBox || xMin === Infinity) {
      return { xMin: -5, xMax: 5, yMin: -5, yMax: 5, zMin: 0, zMax: 5 };
    }
    return { xMin, xMax, yMin, yMax, zMin, zMax };
  }

  setPickClipPlaneMode(enabled) {
    const next = Boolean(enabled);
    if (this.state.pickClipPlaneMode === next) return;
    this.state.pickClipPlaneMode = next;
    if (next && this.state.measureMode !== 'off') {
      this.setMeasureMode('off');
    }
    this.canvas.style.cursor = next ? 'crosshair' : (this.state.measureMode !== 'off' ? 'crosshair' : '');
    this.callbacks.onPickClipPlaneModeChanged?.(next);
  }

  setClipAxesRotation(partialState = {}, preserveCutFractions = true) {
    const oldAb = this.getClipAxisBounds();
    const oldVals = this.currentClipValues;
    const pad = 0.5;

    let fxMin = 0, fxMax = 1, fyMin = 0, fyMax = 1, fzMin = 0, fzMax = 1;
    if (preserveCutFractions && oldVals) {
      const oxSpan = Math.max(0.1, (oldAb.xMax + pad) - (oldAb.xMin - pad));
      const oySpan = Math.max(0.1, (oldAb.yMax + pad) - (oldAb.yMin - pad));
      const ozSpan = Math.max(0.1, (oldAb.zMax + pad) - (oldAb.zMin - pad));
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

    const nextVals = {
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

  resetClipAxesRotation() {
    this.setPickClipPlaneMode(false);
    this.setClipAxesRotation({
      rotXDeg: 0,
      rotYDeg: 0,
      rotZDeg: 0,
      sourceElementName: null
    }, true);
  }

  alignCameraToClipAxes() {
    if (this.blocks.size === 0) return;
    const { uX, uY, uZ } = this.#computeClipBasis();
    const ab = this.getClipAxisBounds();
    const midX = (ab.xMin + ab.xMax) * 0.5;
    const midY = (ab.yMin + ab.yMax) * 0.5;
    const midZ = (ab.zMin + ab.zMax) * 0.5;

    const target = new THREE.Vector3()
      .addScaledVector(uX, midX)
      .addScaledVector(uY, midY)
      .addScaledVector(uZ, midZ);
    const radius = Math.max(3, Math.hypot(ab.xMax - ab.xMin, ab.yMax - ab.yMin, ab.zMax - ab.zMin) * 0.65);

    const toPos = target.clone()
      .addScaledVector(uX, radius * 1.35)
      .addScaledVector(uZ, radius * 1.05)
      .addScaledVector(uY, -radius * 1.35);
    this.#animateCameraTo(toPos, target, uZ.clone());
  }

  resetClipPlanesToBounds(overrideBounds = null) {
    if (this.blocks.size === 0) return;
    const pad = 0.5;
    let ab;
    if (overrideBounds && !this.#isClipRotated()) {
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
    this.currentClipValues = {
      zMax: ab.zMax + pad,
      zMin: ab.zMin - pad,
      xMax: ab.xMax + pad,
      xMin: ab.xMin - pad,
      yMax: ab.yMax + pad,
      yMin: ab.yMin - pad
    };
    this.applyClipValues(this.currentClipValues);
    this.callbacks.onClipAxesChanged?.(this.getClipAxesState(), ab, this.currentClipValues);
  }

  #syncClippingEnabled() {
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

  applyClipValues(vals) {
    this.currentClipValues = { ...vals };
    const { uX, uY, uZ } = this.#computeClipBasis();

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

    this.#syncClippingEnabled();
    this.#updateSliceHelper();
    this.#invalidateShadows();
  }

  #updateSliceHelper() {
    if (this.blocks.size === 0 || !this.currentClipValues || !this.state.showSectionGuide) {
      this.slicePlaneMesh.visible = false;
      this.sectionBoxWire.visible = false;
      return;
    }

    const ab = this.getClipAxisBounds();
    const { uX, uY, uZ } = this.#computeClipBasis();
    const basisMat = new THREE.Matrix4().makeBasis(uX, uZ, uY.clone().negate());
    const boxQuat = new THREE.Quaternion().setFromRotationMatrix(basisMat);

    const v = this.currentClipValues;
    const isCuttingZTop = v.zMax < ab.zMax - 0.02;
    const isAnyCut =
      this.#isClipRotated() ||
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
      const w = Math.max(2, (x1 - x0) + 1.5);
      const d = Math.max(2, (y1 - y0) + 1.5);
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

  setViewMode(mode) {
    this.viewMode = mode;

    if (mode === '3d') {
      this.activeCamera = this.perspCamera;
      this.controls.object = this.perspCamera;
      this.controls.enableRotate = true;
      this.perspCamera.up.set(0, 1, 0);
      this.setCameraPreset('iso');
    } else if (mode === 'plan-3d') {
      this.activeCamera = this.perspCamera;
      this.controls.object = this.perspCamera;
      this.controls.enableRotate = true;
      this.perspCamera.up.set(0, 1, 0);
      this.setCameraPreset('plan-3d');
    } else if (mode === '2d-plan') {
      this.activeCamera = this.orthoCamera;
      this.controls.object = this.orthoCamera;
      this.controls.enableRotate = false;
      this.orthoCamera.up.set(0, 0, -1);
      this.setCameraPreset('top');
    } else if (mode === '2d-section') {
      this.activeCamera = this.orthoCamera;
      this.controls.object = this.orthoCamera;
      this.controls.enableRotate = false;
      this.orthoCamera.up.set(0, 1, 0);
      this.setCameraPreset('front');
    }

    if (mode !== '3d') {
      for (const block of this.blocks.values()) {
        this.#ensureBlockEdgesBuilt(block);
      }
    }

    this.#syncClippingEnabled();
    this.refreshVisualState(false);
    this.#handleResize(true);
    this.controls.update();
  }

  setCameraPreset(preset, instant = false) {
    if (this.blocks.size === 0) return;
    this.#focusBounds(this.getVisibleFocusBounds(), preset, instant);
  }

  #focusBounds(b, preset = 'iso', instant = false) {
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    const radius = Math.max(3, Math.hypot(b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ) * 0.65);

    const toTarget = new THREE.Vector3(cx, cy, cz);
    const toPos = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);

    if (this.activeCamera === this.orthoCamera) {
      const span = Math.max(b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ, 4);
      this.orthoHalfHeight = span * 0.72;
      this.orthoCamera.zoom = 1;
      this.#handleResize(false);
    }

    switch (preset) {
      case 'top':
        up.set(0, 0, -1);
        toPos.set(cx, b.maxY + radius * 2.3, cz);
        break;
      case 'front':
        up.set(0, 1, 0);
        toPos.set(cx, cy, cz + radius * 2.3);
        break;
      case 'side':
        up.set(0, 1, 0);
        toPos.set(cx + radius * 2.3, cy, cz);
        break;
      case 'plan-3d':
        up.set(0, 1, 0);
        toPos.set(cx + radius * 1.1, cy + radius * 1.65, cz + radius * 1.15);
        break;
      case 'iso':
      default:
        up.set(0, 1, 0);
        toPos.set(cx + radius * 1.45, cy + radius * 1.1, cz + radius * 1.45);
        break;
    }

    this.zoomVelocity = 0;

    if (instant) {
      this.cameraAnim = null;
      this.activeCamera.up.copy(up);
      this.activeCamera.position.copy(toPos);
      this.controls.target.copy(toTarget);
      this.activeCamera.lookAt(toTarget);
      this.controls.update();
      this.requestRender();
      return;
    }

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

  fitToModel(instant = false) {
    const preset =
      this.viewMode === '2d-plan' ? 'top' :
      this.viewMode === '2d-section' ? 'front' :
      this.viewMode === 'plan-3d' ? 'plan-3d' : 'iso';
    this.setCameraPreset(preset, instant);
  }

  selectElement(compositeId, zoomTo = false) {
    this.state.selectedCompositeId = compositeId;
    this.#syncSelectionHighlight();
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
        const box = localBox.clone().translate(
          new THREE.Vector3(block.group.position.x, block.group.position.y + explodeY, block.group.position.z)
        );
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const dist = Math.max(2.5, size.length() * 2.2);
        const dir = this.activeCamera.position.clone().sub(this.controls.target).normalize();
        if (dir.lengthSq() < 0.01) dir.set(1, 0.8, 1).normalize();
        const toPos = center.clone().addScaledVector(dir, dist);

        this.zoomVelocity = 0;
        this.cameraAnim = {
          startTime: performance.now(),
          duration: 260,
          fromPos: this.activeCamera.position.clone(),
          toPos,
          fromTarget: this.controls.target.clone(),
          toTarget: center,
          up: this.activeCamera.up.clone()
        };
        this.requestRender();
      }
    }
  }

  #syncSelectionHighlight() {
    while (this.selectionHighlightGroup.children.length > 0) {
      this.selectionHighlightGroup.remove(this.selectionHighlightGroup.children.pop());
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

    const blockVisible = this.state.isolatedBlockId
      ? this.state.isolatedBlockId === block.id
      : block.visible;
    const sectorId = block.elementSectorMap.get(elId) || 'outros';
    const visibleBySector = this.state.isolatedSector
      ? sectorId === this.state.isolatedSector
      : !this.state.hiddenSectors.has(sectorId);

    if (!blockVisible || !visibleBySector) {
      this.selectionHighlightGroup.visible = false;
      return;
    }

    const geomList = block.elementGeomInstances.get(elId);
    if (!geomList || geomList.length === 0) {
      this.selectionHighlightGroup.visible = false;
      return;
    }

    const explodeY = (SECTOR_EXPLODE_RANK[sectorId] ?? 10) * this.state.explodeFactor * 0.25;
    this.selectionHighlightGroup.position.set(
      block.group.position.x,
      block.group.position.y + explodeY,
      block.group.position.z
    );
    this.selectionHighlightGroup.visible = true;

    for (const item of geomList) {
      if (item.isLineOnly) continue;
      const overlay = new THREE.Mesh(item.geo, this.selectedMaterial);
      if (item.matrix) {
        overlay.applyMatrix4(item.matrix);
      }
      overlay.matrixAutoUpdate = false;
      overlay.updateMatrix();
      overlay.renderOrder = 2;
      overlay.raycast = () => {};
      this.selectionHighlightGroup.add(overlay);
    }
  }

  #setElementBatchVisibility(block, elId, visible) {
    for (const batch of block.sectorRenderBatches) {
      if (batch.isInstanced) {
        const idxList = batch.elInstanceIdxMap.get(elId);
        if (!idxList || idxList.length === 0) continue;
        for (const k of idxList) {
          batch.mesh.setMatrixAt(k, visible ? batch.instMatrices[k] : _zeroMat);
        }
        batch.mesh.instanceMatrix.needsUpdate = true;
      } else {
        const ranges = batch.elIdxRanges.get(elId);
        if (!ranges || ranges.length === 0) continue;
        const idxAttr = batch.mesh.geometry.getIndex();
        if (!idxAttr) continue;
        if (!visible) {
          if (!batch.origIndex) {
            batch.origIndex = idxAttr.array.slice();
          }
          for (const [start, count] of ranges) {
            idxAttr.array.fill(0, start, start + count);
          }
          idxAttr.needsUpdate = true;
        } else if (batch.origIndex) {
          for (const [start, count] of ranges) {
            idxAttr.array.set(batch.origIndex.subarray(start, start + count), start);
          }
          idxAttr.needsUpdate = true;
        }
      }
    }
  }

  setMeasureMode(mode) {
    this.state.measureMode = mode || 'off';
    this.#clearPendingMeasure();
    this.requestRender();
  }

  hideSelectedElement() {
    if (!this.state.selectedCompositeId) return false;
    const compositeId = this.state.selectedCompositeId;
    this.state.hiddenElements.add(compositeId);

    const [blockId, rawElId] = compositeId.split(':');
    const block = this.blocks.get(blockId);
    if (block) {
      this.#setElementBatchVisibility(block, Number(rawElId), false);
    }

    this.state.selectedCompositeId = null;
    this.callbacks.onElementSelected?.(null);
    this.#syncSelectionHighlight();
    this.#invalidateShadows();
    return true;
  }

  showAllHiddenElements() {
    if (this.state.hiddenElements.size === 0) return false;
    for (const compositeId of this.state.hiddenElements) {
      const [blockId, rawElId] = compositeId.split(':');
      const block = this.blocks.get(blockId);
      if (block) {
        this.#setElementBatchVisibility(block, Number(rawElId), true);
      }
    }
    for (const block of this.blocks.values()) {
      for (const batch of block.sectorRenderBatches) {
        batch.origIndex = null;
      }
    }
    this.state.hiddenElements.clear();
    this.refreshVisualState();
    return true;
  }

  captureScreenshotDataUrl() {
    this.renderer.render(this.scene, this.activeCamera);
    return this.canvas.toDataURL('image/png');
  }

  #addDimensionLabel(worldPos, text, variant = 'default', isPending = false) {
    if (!this.labelsLayerEl) return null;
    const el = document.createElement('span');
    el.className = variant === 'area'
      ? 'dim-badge dim-badge-area'
      : variant === 'box'
        ? 'dim-badge dim-badge-box'
        : 'dim-badge';
    el.textContent = text;
    this.labelsLayerEl.appendChild(el);

    const record = { worldPos: worldPos.clone(), element: el };
    if (isPending) {
      this.pendingLabels.push(record);
    } else {
      this.dimensionLabels.push(record);
    }
    this.#updateDimensionLabels();
    return record;
  }

  #updateDimensionLabels() {
    if (!this.labelsLayerEl) return;
    const all = [...this.dimensionLabels, ...this.pendingLabels];
    if (all.length === 0) return;

    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w <= 0 || h <= 0) return;

    for (const lbl of all) {
      _tmpVec.copy(lbl.worldPos).project(this.activeCamera);
      if (_tmpVec.z < -1 || _tmpVec.z > 1) {
        lbl.element.style.display = 'none';
        continue;
      }
      const x = (_tmpVec.x * 0.5 + 0.5) * w;
      const y = (-_tmpVec.y * 0.5 + 0.5) * h;
      lbl.element.style.display = 'block';
      lbl.element.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -50%)`;
    }
  }

  #clearPendingMeasure() {
    this.measurePoints = [];
    this.polygonClosed = false;
    this.#disposeGroupChildren(this.pendingMeasureGroup);
    for (const lbl of this.pendingLabels) lbl.element.remove();
    this.pendingLabels = [];
  }

  clearMeasurement() {
    this.#clearPendingMeasure();
    for (let i = this.measureGroup.children.length - 1; i >= 0; i--) {
      const child = this.measureGroup.children[i];
      if (child === this.pendingMeasureGroup) continue;
      this.measureGroup.remove(child);
      this.#disposeObjectTree(child);
    }
    for (const lbl of this.dimensionLabels) lbl.element.remove();
    this.dimensionLabels = [];
    this.requestRender();
  }

  #disposeGroupChildren(group) {
    while (group.children.length > 0) {
      const child = group.children.pop();
      this.#disposeObjectTree(child);
    }
  }

  #disposeObjectTree(obj) {
    obj.traverse?.((node) => {
      node.geometry?.dispose();
      node.material?.dispose();
    });
  }

  finishPolygonMeasurement() {
    if (this.state.measureMode !== 'area' || this.measurePoints.length < 3) return null;
    this.polygonClosed = true;
    const res = this.#renderAndComputeArea(true);
    this.measurePoints = [];
    return res;
  }

  #isPointClipped(point) {
    for (const plane of this.clipPlanes) {
      if (plane.distanceToPoint(point) < -1e-4) {
        return true;
      }
    }
    return false;
  }

  #resolveHitCompositeId(hit) {
    if (!hit || !hit.object || !hit.object.isMesh || !hit.object.visible) return null;
    const ud = hit.object.userData;
    if (!ud) return null;
    if (ud.compositeId) return ud.compositeId;

    if (ud.isInstanced) {
      const elId = ud.instanceElementIds?.[hit.instanceId];
      if (elId == null) return null;
      return `${ud.blockId}:${elId}`;
    }

    if (ud.isBatched && typeof hit.faceIndex === 'number') {
      const elId = findElementByTriIndex(ud.triRanges, hit.faceIndex);
      if (elId == null) return null;
      return `${ud.blockId}:${elId}`;
    }

    return null;
  }

  #animateCameraTo(toPos, toTarget, up) {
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

  #computeWorldFaceNormal(hit) {
    const obj = hit.object;
    const normal = hit.face?.normal ? hit.face.normal.clone() : new THREE.Vector3(0, 1, 0);

    if (obj.isInstancedMesh && typeof hit.instanceId === 'number') {
      const instMat = new THREE.Matrix4();
      obj.getMatrixAt(hit.instanceId, instMat);
      const normalMatInst = new THREE.Matrix3().getNormalMatrix(instMat);
      normal.applyMatrix3(normalMatInst).normalize();
    }

    const normalMatWorld = new THREE.Matrix3().getNormalMatrix(obj.matrixWorld);
    normal.applyMatrix3(normalMatWorld).normalize();

    const viewDir = new THREE.Vector3();
    if (this.activeCamera.isOrthographicCamera) {
      this.activeCamera.getWorldDirection(viewDir).negate();
    } else {
      viewDir.subVectors(this.activeCamera.position, hit.point);
    }
    if (normal.dot(viewDir) < 0) {
      normal.negate();
    }
    return normal;
  }

  #applyClipAxesFromHit(hit, compositeId) {
    const outward = this.#computeWorldFaceNormal(hit);
    // Map Three.js Y-up normal back into BIM Z-up axes (x, -z, y)
    const nxBim = outward.x;
    const nyBim = -outward.z;
    const nzBim = outward.y;

    const horizLen = Math.hypot(nxBim, nyBim);
    let rotZDeg = this.clipAxesRotation.rotZDeg || 0;
    if (horizLen > 1e-4) {
      rotZDeg = THREE.MathUtils.radToDeg(Math.atan2(nyBim, nxBim));
      while (rotZDeg > 45) rotZDeg -= 90;
      while (rotZDeg < -45) rotZDeg += 90;
    }

    let rotXDeg = 0;
    let rotYDeg = 0;
    if (Math.abs(nzBim) > 0.12 && Math.abs(nzBim) < 0.996) {
      const yawRad = THREE.MathUtils.degToRad(rotZDeg);
      const cy = Math.cos(yawRad);
      const sy = Math.sin(yawRad);
      const sign = nzBim >= 0 ? 1 : -1;
      const bx = (cy * nxBim + sy * nyBim) * sign;
      const by = (-sy * nxBim + cy * nyBim) * sign;
      const bz = Math.abs(nzBim);

      if (Math.abs(bx) >= Math.abs(by)) {
        rotYDeg = THREE.MathUtils.radToDeg(Math.atan2(bx, bz));
      } else {
        rotXDeg = THREE.MathUtils.radToDeg(Math.atan2(-by, bz));
      }
    }

    const roundClean = (v) => (Math.abs(v) < 0.05 ? 0 : Number(v.toFixed(1)));
    const [blockId, rawElId] = compositeId.split(':');
    const el = this.blocks.get(blockId)?.elementLookup?.get(Number(rawElId));

    this.selectElement(compositeId, false);
    this.callbacks.onElementSelected?.(compositeId);
    this.setPickClipPlaneMode(false);
    this.setClipAxesRotation({
      rotXDeg: roundClean(rotXDeg),
      rotYDeg: roundClean(rotYDeg),
      rotZDeg: roundClean(rotZDeg),
      sourceElementName: el?.name || 'Face da edificação'
    }, true);
  }

  #handleCanvasClick(event) {
    if (this.blocks.size === 0) return;

    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    );

    this.raycaster.setFromCamera(ndc, this.activeCamera);
    const hits = this.raycaster.intersectObjects(this.modelGroup.children, true);

    let validHit = null;
    let validCompositeId = null;
    for (const h of hits) {
      if (this.#isPointClipped(h.point)) continue;
      const cid = this.#resolveHitCompositeId(h);
      if (cid) {
        validHit = h;
        validCompositeId = cid;
        break;
      }
    }

    if (this.state.pickClipPlaneMode) {
      if (!validHit || !validCompositeId) return;
      this.#applyClipAxesFromHit(validHit, validCompositeId);
      return;
    }

    const mode = this.state.measureMode;
    if (mode !== 'off') {
      if (!validHit || !validCompositeId) return;
      if (mode === 'ruler') {
        this.#addRulerPoint(validHit.point);
      } else if (mode === 'element') {
        this.selectElement(validCompositeId, false);
        this.callbacks.onElementSelected?.(validCompositeId);
        const result = this.measureElement(validCompositeId);
        if (result) this.callbacks.onMeasured?.(result);
      } else if (mode === 'area') {
        this.#addAreaPoint(validHit.point);
      } else if (mode === 'box') {
        this.#addBoxPoint(validHit.point);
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

  #spawnMeasureDot(targetGroup, point, colorHex = 0x3b82f6) {
    const marker = new THREE.Mesh(
      new THREE.SphereGeometry(0.06, 12, 12),
      new THREE.MeshBasicMaterial({ color: colorHex, depthTest: false })
    );
    marker.renderOrder = 11;
    marker.position.copy(point);
    targetGroup.add(marker);
  }

  #addRulerPoint(point) {
    if (this.measurePoints.length >= 2) {
      this.#clearPendingMeasure();
    }
    this.measurePoints.push(point.clone());
    this.#spawnMeasureDot(this.pendingMeasureGroup, point, 0x3b82f6);

    if (this.measurePoints.length === 2) {
      const [a, b] = this.measurePoints;
      const group = new THREE.Group();
      this.#spawnMeasureDot(group, a, 0x3b82f6);
      this.#spawnMeasureDot(group, b, 0x3b82f6);

      const lineGeo = new THREE.BufferGeometry().setFromPoints([a, b]);
      const line = new THREE.Line(
        lineGeo,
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

      this.#addDimensionLabel(mid, `${dist.toFixed(2)} m`, 'default', false);
      this.#clearPendingMeasure();
      this.callbacks.onMeasured?.({ kind: 'ruler', dist, dx, dy, dz, horiz, angleDeg });
    } else {
      this.callbacks.onMeasured?.({ kind: 'pending', mode: 'ruler', pointCount: 1 });
    }
    this.requestRender();
  }

  #addAreaPoint(point) {
    if (this.polygonClosed) {
      this.#clearPendingMeasure();
    }
    this.measurePoints.push(point.clone());
    const result = this.#renderAndComputeArea(false);
    this.callbacks.onMeasured?.(result);
    this.requestRender();
  }

  #renderAndComputeArea(closed) {
    const pts = this.measurePoints.map(p => p.clone());
    this.#disposeGroupChildren(this.pendingMeasureGroup);
    for (const lbl of this.pendingLabels) lbl.element.remove();
    this.pendingLabels = [];

    const targetGroup = closed ? new THREE.Group() : this.pendingMeasureGroup;
    for (const p of pts) {
      this.#spawnMeasureDot(targetGroup, p, 0x38bdf8);
    }

    if (pts.length >= 2) {
      const linePts = closed || pts.length >= 3 ? [...pts, pts[0]] : pts;
      const lineGeo = new THREE.BufferGeometry().setFromPoints(linePts);
      const line = new THREE.Line(
        lineGeo,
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
    const fanPositions = [];

    for (let i = 0; i < pts.length; i++) {
      const p0 = pts[i];
      const p1 = pts[(i + 1) % pts.length];
      vA.subVectors(p0, centroid);
      vB.subVectors(p1, centroid);
      cross.crossVectors(vA, vB);
      normalSum.add(cross);

      fanPositions.push(centroid.x, centroid.y, centroid.z);
      fanPositions.push(p0.x, p0.y, p0.z);
      fanPositions.push(p1.x, p1.y, p1.z);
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
      this.#addDimensionLabel(centroid, `${area3d.toFixed(2)} m²`, 'area', false);
    } else {
      this.#addDimensionLabel(centroid, `${area3d.toFixed(2)} m²`, 'area', true);
    }

    this.requestRender();

    return {
      kind: 'area',
      pointCount: pts.length,
      area3d,
      areaHoriz,
      perimeter,
      closed
    };
  }

  #addBoxPoint(point) {
    if (this.measurePoints.length >= 3) {
      this.#clearPendingMeasure();
    }
    this.measurePoints.push(point.clone());
    const pts = this.measurePoints;

    this.#disposeGroupChildren(this.pendingMeasureGroup);
    for (const lbl of this.pendingLabels) lbl.element.remove();
    this.pendingLabels = [];

    if (pts.length === 1) {
      this.#spawnMeasureDot(this.pendingMeasureGroup, pts[0], 0xa855f7);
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
    const horizDiag = Math.hypot(width, depth);
    const verticalArea = horizDiag * height;
    const lateralArea = 2 * (width + depth) * height;
    const volume = baseArea * height;

    const sx = Math.max(0.02, width);
    const sy = Math.max(0.02, height);
    const sz = Math.max(0.02, depth);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const cz = (minZ + maxZ) / 2;

    const boxGeo = new THREE.BoxGeometry(sx, sy, sz);
    const wireGeo = new THREE.EdgesGeometry(boxGeo);
    const wire = new THREE.LineSegments(
      wireGeo,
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
    for (const p of pts) this.#spawnMeasureDot(targetGroup, p, 0xa855f7);
    targetGroup.add(fill, wire);

    const badgePos = new THREE.Vector3(cx, maxY + 0.08, cz);
    const badgeText = finalized
      ? `${volume.toFixed(2)} m³`
      : `${baseArea.toFixed(2)} m²`;

    if (finalized) {
      this.measureGroup.add(targetGroup);
      this.#addDimensionLabel(badgePos, badgeText, 'box', false);
      this.measurePoints = [];
    } else {
      this.#addDimensionLabel(badgePos, badgeText, 'box', true);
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

  measureElement(compositeId) {
    if (!compositeId) return null;
    const [blockId, rawElId] = compositeId.split(':');
    const elId = Number(rawElId);
    const block = this.blocks.get(blockId);
    if (!block) return null;

    const el = block.elementLookup.get(elId);
    const geomList = (block.elementGeomInstances.get(elId) || []).filter(g => !g.isLineOnly);
    if (geomList.length === 0) return null;

    block.group.updateMatrixWorld(true);
    const sectorId = block.elementSectorMap.get(elId) || 'outros';
    const explodeY = (SECTOR_EXPLODE_RANK[sectorId] ?? 10) * this.state.explodeFactor * 0.25;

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

    const worldMats = [];
    for (const item of geomList) {
      const wm = _tmpMeasureMat.copy(block.group.matrixWorld);
      wm.elements[13] += explodeY;
      if (item.matrix) wm.multiply(item.matrix);
      worldMats.push({ geo: item.geo, wm: wm.clone() });

      const pos = item.geo.getAttribute('position');
      if (!pos) continue;

      const idx = item.geo.getIndex();
      const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);

      for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.getX(t * 3) : t * 3;
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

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
          const nx = normal.x / twiceArea;
          const nz = normal.z / twiceArea;
          const phi = Math.atan2(nz, nx);
          sumCos4 += triArea * Math.cos(4 * phi);
          sumSin4 += triArea * Math.sin(4 * phi);
        }

        crossV.crossVectors(v1, v2);
        signedVolume += v0.dot(crossV) / 6.0;
      }
    }

    if (!Number.isFinite(minY)) return null;

    const theta = (Math.abs(sumCos4) > 1e-6 || Math.abs(sumSin4) > 1e-6)
      ? 0.25 * Math.atan2(sumSin4, sumCos4)
      : 0;
    const ux = Math.cos(theta);
    const uz = Math.sin(theta);
    const vx = -uz;
    const vz = ux;

    let minU = Infinity, maxU = -Infinity;
    let minV = Infinity, maxV = -Infinity;

    for (const { geo, wm } of worldMats) {
      const pos = geo.getAttribute('position');
      if (!pos) continue;
      for (let i = 0; i < pos.count; i++) {
        v0.fromBufferAttribute(pos, i).applyMatrix4(wm);
        const u = v0.x * ux + v0.z * uz;
        const v = v0.x * vx + v0.z * vz;
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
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

    // Draw CAD-style 3-axis blue dimension lines + floating pills directly on the element's camera-facing edges
    const toWorldXZ = (u, v, y) => new THREE.Vector3(u * ux + v * vx, y, u * uz + v * vz);
    const c = [
      toWorldXZ(minU, minV, minY), toWorldXZ(maxU, minV, minY),
      toWorldXZ(maxU, maxV, minY), toWorldXZ(minU, maxV, minY),
      toWorldXZ(minU, minV, maxY), toWorldXZ(maxU, minV, maxY),
      toWorldXZ(maxU, maxV, maxY), toWorldXZ(minU, maxV, maxY)
    ];

    // Pick top corner closest to camera (0..3)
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
    const pushOut = (pt, amount = 0.025) => {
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
    const lineMat = new THREE.LineBasicMaterial({ color: 0x3b82f6, depthTest: false });
    const dimPts = [uStart, uEnd, vStart, vEnd, hStart, hEnd];
    const dimLineGeo = new THREE.BufferGeometry().setFromPoints(dimPts);
    const dimLines = new THREE.LineSegments(dimLineGeo, lineMat);
    dimLines.renderOrder = 11;
    elemGroup.add(dimLines);

    for (const pt of [uStart, uEnd, vEnd, hStart]) {
      this.#spawnMeasureDot(elemGroup, pt, 0x3b82f6);
    }

    this.measureGroup.add(elemGroup);

    const midU = uStart.clone().add(uEnd).multiplyScalar(0.5);
    const midV = vStart.clone().add(vEnd).multiplyScalar(0.5);
    const midH = hStart.clone().add(hEnd).multiplyScalar(0.5);

    this.#addDimensionLabel(midU, `${dimU.toFixed(2)} m`, 'default', false);
    this.#addDimensionLabel(midV, `${dimV.toFixed(2)} m`, 'default', false);
    this.#addDimensionLabel(midH, `${height.toFixed(2)} m`, 'default', false);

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

  getAggregatedData() {
    const sectorMap = new Map();
    const levels = [];
    const elements = [];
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

      const s = block.sceneData.summary;
      totalElementsWithGeom += s.elementsWithGeometry;
      totalTriangles += s.triangleCount;

      for (const sec of s.sectors) {
        const existing = sectorMap.get(sec.id);
        if (existing) {
          existing.elementCount += sec.elementCount;
          existing.instanceCount += sec.instanceCount;
        } else {
          sectorMap.set(sec.id, { ...sec });
        }
      }

      const posY = block.group.position.y;
      for (const lvl of s.levels) {
        levels.push({
          ...lvl,
          blockId: block.id,
          blockName: block.fileName,
          elevation: lvl.elevation + posY
        });
      }

      for (const el of block.sceneData.elements) {
        if (!el.hasGeometry) continue;
        elements.push({
          ...el,
          blockId: block.id,
          blockName: block.fileName,
          blockColor: block.blockColor,
          compositeId: `${block.id}:${el.id}`
        });
      }
    }

    levels.sort((a, b) => a.elevation - b.elevation);

    return {
      totalBlocks: this.blockOrder.length,
      visibleBlocks,
      elementsWithGeometry: totalElementsWithGeom,
      triangleCount: totalTriangles,
      sectors: [...sectorMap.values()],
      levels,
      elements
    };
  }
}
