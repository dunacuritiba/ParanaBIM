import * as THREE from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type {
  BimBounds,
  BimElement,
  BimModelSummary,
  BimPropertySet,
  BimTriRange,
  SectorId,
  SectorStat
} from '../types/bim';
import type { ParanaBimGlbBatchExtras, ParanaBimGlbRootExtras } from './glbCodec';
import { SECTOR_BY_ID, classifySector } from './sectors';

export interface LoadedGlbBatch {
  group: THREE.Object3D;
  mesh: THREE.Mesh;
  edgeLines: THREE.LineSegments | null;
  sectorId: SectorId;
  alphaBucket: number;
  roughness: number;
  metalness: number;
  defaultBaseColor: string;
  triRanges: BimTriRange[];
  elIdxEntries: Array<[number, number, number]>;
  elBoundsEntries: Array<[number, [number, number, number, number, number, number]]>;
}

export interface LoadedGlbScene {
  summary: BimModelSummary;
  elements: BimElement[];
  propertySets: BimPropertySet[];
  batches: LoadedGlbBatch[];
  disposableGeometries: THREE.BufferGeometry[];
}

function rgbColorToHex(col: THREE.Color): string {
  return `#${col.getHexString()}`;
}

export async function parseGlbBuffer(
  buffer: ArrayBuffer,
  options: {
    blockId: string;
    fileName: string;
    fileSizeBytes: number;
    originalFormat?: string;
    originalFileSizeBytes?: number;
  }
): Promise<LoadedGlbScene> {
  await MeshoptDecoder.ready;

  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const gltf = await loader.parseAsync(buffer, '');
  gltf.scene.updateMatrixWorld(true);

  const rootExtras = (gltf.parser as unknown as { json?: { extras?: ParanaBimGlbRootExtras } })?.json
    ?.extras;

  if (rootExtras?.paranabim?.version === 1) {
    return extractParanaBimGlb(gltf.scene, rootExtras.paranabim, buffer.byteLength, options);
  }

  return extractGenericGltfScene(gltf.scene, buffer.byteLength, options);
}

function extractParanaBimGlb(
  rootScene: THREE.Group,
  meta: ParanaBimGlbRootExtras['paranabim'],
  glbByteLength: number,
  options: {
    blockId: string;
    fileName: string;
    fileSizeBytes: number;
    originalFormat?: string;
    originalFileSizeBytes?: number;
  }
): LoadedGlbScene {
  const batches: LoadedGlbBatch[] = [];
  const disposableGeometries: THREE.BufferGeometry[] = [];

  for (const child of [...rootScene.children]) {
    const ud = child.userData as Partial<ParanaBimGlbBatchExtras> | undefined;
    if (!ud?.sectorId) continue;

    let triMesh: THREE.Mesh | null = null;
    let edgeLines: THREE.LineSegments | null = null;

    child.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        triMesh = obj;
        disposableGeometries.push(obj.geometry);
        if (obj.material && !Array.isArray(obj.material)) obj.material.dispose();
        else if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
      } else if (obj instanceof THREE.LineSegments) {
        edgeLines = obj;
        disposableGeometries.push(obj.geometry);
        if (obj.material && !Array.isArray(obj.material)) obj.material.dispose();
        else if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
      }
    });

    if (!triMesh) continue;

    batches.push({
      group: child,
      mesh: triMesh,
      edgeLines,
      sectorId: ud.sectorId,
      alphaBucket: ud.alphaBucket ?? 1,
      roughness: ud.roughness ?? 0.6,
      metalness: ud.metalness ?? 0.08,
      defaultBaseColor: ud.defaultBaseColor || '#94a3b8',
      triRanges: ud.triRanges || [],
      elIdxEntries: ud.elIdxEntries || [],
      elBoundsEntries: ud.elBoundsEntries || []
    });
  }

  const summary: BimModelSummary = {
    ...meta.summary,
    id: options.blockId,
    fileName: options.fileName || meta.summary.fileName,
    format: 'GLB',
    sourceFormat: options.originalFormat || meta.summary.sourceFormat || meta.summary.format,
    fileSizeBytes: options.originalFileSizeBytes ?? options.fileSizeBytes ?? meta.summary.fileSizeBytes,
    glbByteLength,
    loadedAtIso: new Date().toISOString()
  };

  return {
    summary,
    elements: meta.elements,
    propertySets: meta.propertySets,
    batches,
    disposableGeometries
  };
}

function extractGenericGltfScene(
  rootScene: THREE.Group,
  glbByteLength: number,
  options: { blockId: string; fileName: string; fileSizeBytes: number }
): LoadedGlbScene {
  const elements: BimElement[] = [];
  const elementLookup = new Map<number, BimElement>();
  const psetLookup = new Map<number, BimPropertySet>();
  const batches: LoadedGlbBatch[] = [];
  const disposableGeometries: THREE.BufferGeometry[] = [];
  const sectorCounts = new Map<SectorId, { elementCount: number; instanceCount: number }>();

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let totalTriangles = 0;
  let nextElId = 1;

  const meshes: THREE.Mesh[] = [];
  rootScene.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.geometry) {
      meshes.push(obj);
    }
  });

  const tmpBox = new THREE.Box3();
  const tmpPos = new THREE.Vector3();

  for (const mesh of meshes) {
    const geo = mesh.geometry;
    disposableGeometries.push(geo);

    if (!geo.index) {
      const count = geo.getAttribute('position')?.count || 0;
      const idx = new Uint32Array(count);
      for (let i = 0; i < count; i++) idx[i] = i;
      geo.setIndex(new THREE.BufferAttribute(idx, 1));
    }

    const posAttr = geo.getAttribute('position');
    if (!posAttr || !geo.index) continue;

    // Preserve world transform relative to root
    mesh.updateMatrixWorld(true);
    const grp = new THREE.Group();
    grp.add(mesh);
    mesh.applyMatrix4(mesh.matrixWorld);
    mesh.position.set(0, 0, 0);
    mesh.rotation.set(0, 0, 0);
    mesh.scale.set(1, 1, 1);
    mesh.updateMatrix();

    // Ensure COLOR_0 exists
    let matColor = '#94a3b8';
    let alphaBucket = 1;
    let roughness = 0.62;
    let metalness = 0.1;
    const rawMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    if (rawMat instanceof THREE.MeshStandardMaterial || rawMat instanceof THREE.MeshPhysicalMaterial) {
      matColor = rgbColorToHex(rawMat.color);
      alphaBucket = Math.max(0.1, Math.min(1, rawMat.opacity ?? 1));
      roughness = rawMat.roughness ?? 0.62;
      metalness = rawMat.metalness ?? 0.1;
    } else if (rawMat instanceof THREE.MeshBasicMaterial || rawMat instanceof THREE.MeshLambertMaterial) {
      matColor = rgbColorToHex(rawMat.color);
      alphaBucket = Math.max(0.1, Math.min(1, rawMat.opacity ?? 1));
    }

    if (!geo.getAttribute('color')) {
      const col = new THREE.Color(matColor);
      const colArr = new Float32Array(posAttr.count * 3);
      for (let i = 0; i < posAttr.count; i++) {
        colArr[i * 3] = col.r;
        colArr[i * 3 + 1] = col.g;
        colArr[i * 3 + 2] = col.b;
      }
      geo.setAttribute('color', new THREE.Float32BufferAttribute(colArr, 3));
    }
    if (rawMat) {
      if (Array.isArray(mesh.material)) mesh.material.forEach((m) => m.dispose());
      else rawMat.dispose();
    }

    tmpBox.setFromBufferAttribute(posAttr as THREE.BufferAttribute);
    minX = Math.min(minX, tmpBox.min.x);
    minY = Math.min(minY, tmpBox.min.y);
    minZ = Math.min(minZ, tmpBox.min.z);
    maxX = Math.max(maxX, tmpBox.max.x);
    maxY = Math.max(maxY, tmpBox.max.y);
    maxZ = Math.max(maxZ, tmpBox.max.z);

    // unused tmpPos guard
    void tmpPos;

    const elId = nextElId++;
    const name = mesh.name || `Mesh #${elId}`;
    const el: BimElement = {
      id: elId,
      parentId: null,
      levelId: null,
      kind: 'Element',
      name,
      category: 'GltfMesh',
      typeName: null,
      ifcGuid: null,
      sectorId: 'outros',
      hasGeometry: true,
      childrenIds: [],
      propertySetIds: []
    };
    el.sectorId = classifySector(el, elementLookup, psetLookup);
    elements.push(el);
    elementLookup.set(elId, el);

    const secStat = sectorCounts.get(el.sectorId) ?? { elementCount: 0, instanceCount: 0 };
    secStat.elementCount++;
    secStat.instanceCount++;
    sectorCounts.set(el.sectorId, secStat);

    const triCount = Math.floor(geo.index.count / 3);
    totalTriangles += triCount;

    const edgeGeo = new THREE.EdgesGeometry(geo, 28);
    disposableGeometries.push(edgeGeo);
    const edgeLines = new THREE.LineSegments(edgeGeo);
    grp.add(edgeLines);

    batches.push({
      group: grp,
      mesh,
      edgeLines,
      sectorId: el.sectorId,
      alphaBucket,
      roughness,
      metalness,
      defaultBaseColor: SECTOR_BY_ID.get(el.sectorId)?.color || matColor,
      triRanges: [{ startTri: 0, endTri: triCount, elementId: elId }],
      elIdxEntries: [[elId, 0, geo.index.count]],
      elBoundsEntries: [
        [elId, [tmpBox.min.x, tmpBox.min.y, tmpBox.min.z, tmpBox.max.x, tmpBox.max.y, tmpBox.max.z]]
      ]
    });
  }

  const bounds: BimBounds =
    minX === Infinity
      ? { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0, originOffsetX: 0, originOffsetY: 0, originOffsetZ: 0 }
      : { minX, minY, minZ, maxX, maxY, maxZ, originOffsetX: 0, originOffsetY: 0, originOffsetZ: 0 };

  const sectors: SectorStat[] = Array.from(sectorCounts.entries())
    .map(([id, c]) => {
      const def = SECTOR_BY_ID.get(id)!;
      return { ...def, elementCount: c.elementCount, instanceCount: c.instanceCount };
    })
    .sort((a, b) => a.sortOrder - b.sortOrder);

  return {
    summary: {
      id: options.blockId,
      fileName: options.fileName,
      format: options.fileName.toLowerCase().endsWith('.gltf') ? 'GLTF' : 'GLB',
      fileSizeBytes: options.fileSizeBytes,
      glbByteLength,
      elementCount: elements.length,
      elementsWithGeometry: elements.length,
      triangleCount: totalTriangles,
      bounds,
      levels: [],
      sectors,
      warnings: [],
      loadedAtIso: new Date().toISOString()
    },
    elements,
    propertySets: [],
    batches,
    disposableGeometries
  };
}
