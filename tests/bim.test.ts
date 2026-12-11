import { Document, WebIO } from '@gltf-transform/core';
import { strToU8, zipSync } from 'fflate';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { computeClipBasis, computeClipRotationFromYUpNormal } from '../src/bim/clipMath';
import { buildGlbFromParsedScene } from '../src/bim/glbCodec';
import { parseGlbBuffer } from '../src/bim/glbLoader';
import { parseIfcBuffer } from '../src/bim/ifcParser';
import { generateAngledAnnexIfcBytes, generateSampleIfcBytes } from '../src/bim/sampleIfc';
import { classifySector } from '../src/bim/sectors';
import type { BimElement, BimPropertySet } from '../src/types/bim';

describe('Sector classification', () => {
  it('classifies IFC structural, electrical and plumbing classes accurately', () => {
    const elLookup = new Map<number, BimElement>();
    const psetLookup = new Map<number, BimPropertySet>();

    const makeEl = (category: string, name: string): BimElement => ({
      id: 1,
      parentId: null,
      levelId: null,
      kind: 'Element',
      name,
      category,
      typeName: null,
      ifcGuid: null,
      sectorId: 'outros',
      hasGeometry: true,
      childrenIds: [],
      propertySetIds: []
    });

    expect(classifySector(makeEl('IfcColumn', 'Pilar P1'), elLookup, psetLookup)).toBe('estrutura');
    expect(classifySector(makeEl('IfcElectricDistributionBoard', 'QDC-01'), elLookup, psetLookup)).toBe('eletrica');
    expect(classifySector(makeEl('IfcPipeSegment', 'Coluna AF'), elLookup, psetLookup)).toBe('hidraulica');
    expect(classifySector(makeEl('IfcWall', 'Alvenaria Sul'), elLookup, psetLookup)).toBe('alvenaria');
    expect(classifySector(makeEl('IfcProxy', 'Caixa d-agua superior'), elLookup, psetLookup)).toBe('hidraulica');
  });
});

describe('Rotatable X, Y, Z clip axis math', () => {
  it('produces an orthonormal basis rotated 30 degrees around BIM Z (Y-up Y)', () => {
    const { uX, uY, uZ } = computeClipBasis({
      rotXDeg: 0,
      rotYDeg: 0,
      rotZDeg: 30,
      sourceElementName: null
    });

    const dotXY = uX.x * uY.x + uX.y * uY.y + uX.z * uY.z;
    const dotXZ = uX.x * uZ.x + uX.y * uZ.y + uX.z * uZ.z;
    expect(Math.abs(dotXY)).toBeLessThan(1e-6);
    expect(Math.abs(dotXZ)).toBeLessThan(1e-6);
    expect(uZ.y).toBeCloseTo(1, 5);
    expect(uX.x).toBeCloseTo(Math.cos((30 * Math.PI) / 180), 5);
    expect(-uX.z).toBeCloseTo(Math.sin((30 * Math.PI) / 180), 5);
  });

  it('recovers ~30 degree Z rotation from a 30-deg wall normal in Y-up space', () => {
    const angle = (30 * Math.PI) / 180;
    const rot = computeClipRotationFromYUpNormal({ x: Math.cos(angle), y: 0, z: -Math.sin(angle) }, 0);
    expect(rot.rotZDeg).toBeCloseTo(30, 1);
    expect(rot.rotXDeg).toBe(0);
    expect(rot.rotYDeg).toBe(0);
  });
});

describe('Client-side Web-IFC parsing and worker batch generation', () => {
  it('parses generated Demo IFC4 STEP file with sectors, storeys, Psets and valid geometry batches', async () => {
    const { fileName, bytes } = generateSampleIfcBytes();
    const scene = await parseIfcBuffer({
      blockId: 'demo_1',
      fileName,
      fileSizeBytes: bytes.byteLength,
      buffer: bytes.slice().buffer,
      isDemo: true
    });

    expect(scene.summary.warnings).toHaveLength(0);
    expect(scene.summary.elementsWithGeometry).toBeGreaterThanOrEqual(45);
    expect(scene.summary.triangleCount).toBeGreaterThan(400);
    expect(scene.summary.levels.length).toBe(4);
    expect(scene.summary.sectors.length).toBeGreaterThanOrEqual(8);
    expect(scene.batches.length).toBeGreaterThan(5);

    const col = scene.elements.find((e) => e.name.includes('Pilar P1 (Térreo)'));
    expect(col).toBeDefined();
    expect(col?.sectorId).toBe('estrutura');

    // Verify Y-up bounds span expected ~9.5m height (-2.6m pile to ~8.26m roof ridge)
    expect(scene.summary.bounds.minY).toBeLessThan(-2.0);
    expect(scene.summary.bounds.maxY).toBeGreaterThan(7.5);
  });

  it('parses compressed .ifczip angled 30-degree annex cleanly via fflate + web-ifc', async () => {
    const { fileName, bytes } = generateAngledAnnexIfcBytes();
    const zipped = zipSync({ [fileName]: bytes, 'readme.txt': strToU8('info') });
    const scene = await parseIfcBuffer({
      blockId: 'demo_zip',
      fileName: 'Anexo_30.ifczip',
      fileSizeBytes: zipped.byteLength,
      buffer: zipped.slice().buffer
    });

    expect(scene.summary.format).toBe('IFCZIP');
    expect(scene.summary.elementsWithGeometry).toBe(5);
    expect(scene.batches.some((b) => (b.edgePositions?.length || 0) > 0)).toBe(true);
  });
});

describe('Meshopt GLB conversion & Three.js GLTFLoader roundtrip', () => {
  it('encodes parsed IFC scene to Meshopt GLB and decodes quantized batches with millimeter accuracy', async () => {
    const { fileName, bytes } = generateSampleIfcBytes();
    const scene = await parseIfcBuffer({
      blockId: 'glb_roundtrip_1',
      fileName,
      fileSizeBytes: bytes.byteLength,
      buffer: bytes.slice().buffer,
      isDemo: true
    });

    const glbUint8 = await buildGlbFromParsedScene(scene);
    // Magic 'glTF' little-endian (0x46546C67)
    const view = new DataView(glbUint8.buffer, glbUint8.byteOffset, glbUint8.byteLength);
    expect(view.getUint32(0, true)).toBe(0x46546c67);
    expect(glbUint8.byteLength).toBeGreaterThan(1000);

    const glbBuffer = glbUint8.buffer.slice(glbUint8.byteOffset, glbUint8.byteOffset + glbUint8.byteLength) as ArrayBuffer;
    const decoded = await parseGlbBuffer(glbBuffer, {
      blockId: 'srv_demo_1',
      fileName,
      fileSizeBytes: bytes.byteLength,
      originalFormat: 'IFC',
      originalFileSizeBytes: bytes.byteLength
    });

    // Verify parseGlbBuffer leaves glbBuffer non-detached so IndexedDB caching can reuse the same ArrayBuffer
    expect(glbBuffer.byteLength).toBe(glbUint8.byteLength);

    expect(decoded.summary.format).toBe('GLB');
    expect(decoded.summary.sourceFormat).toBe('IFC');
    expect(decoded.summary.elementsWithGeometry).toBe(scene.summary.elementsWithGeometry);
    expect(decoded.summary.triangleCount).toBe(scene.summary.triangleCount);
    expect(decoded.summary.levels.length).toBe(scene.summary.levels.length);
    expect(decoded.propertySets.length).toBe(scene.propertySets.length);
    expect(decoded.batches.length).toBe(scene.batches.length);

    // Verify quantized vertex world coordinates match original bounds within < 0.01m
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const tmp = new THREE.Vector3();
    for (const batch of decoded.batches) {
      batch.group.updateMatrixWorld(true);
      const posAttr = batch.mesh.geometry.getAttribute('position');
      expect(posAttr).toBeDefined();
      for (let i = 0; i < posAttr.count; i++) {
        tmp.fromBufferAttribute(posAttr, i).applyMatrix4(batch.mesh.matrixWorld);
        minX = Math.min(minX, tmp.x);
        minY = Math.min(minY, tmp.y);
        minZ = Math.min(minZ, tmp.z);
        maxX = Math.max(maxX, tmp.x);
        maxY = Math.max(maxY, tmp.y);
        maxZ = Math.max(maxZ, tmp.z);
      }
    }

    expect(minX).toBeCloseTo(scene.summary.bounds.minX, 2);
    expect(minY).toBeCloseTo(scene.summary.bounds.minY, 2);
    expect(minZ).toBeCloseTo(scene.summary.bounds.minZ, 2);
    expect(maxX).toBeCloseTo(scene.summary.bounds.maxX, 2);
    expect(maxY).toBeCloseTo(scene.summary.bounds.maxY, 2);
    expect(maxZ).toBeCloseTo(scene.summary.bounds.maxZ, 2);
  });

  it('loads a generic external GLB without ParanaBIM metadata cleanly', async () => {
    const doc = new Document();
    const buf = doc.createBuffer();
    const pos = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 2, 0, 0, 0, 3, 0])).setBuffer(buf);
    const idx = doc.createAccessor().setType('SCALAR').setArray(new Uint16Array([0, 1, 2])).setBuffer(buf);
    const prim = doc.createPrimitive().setAttribute('POSITION', pos).setIndices(idx);
    const node = doc.createNode('ParedeExterna').setMesh(doc.createMesh('Parede').addPrimitive(prim));
    doc.createScene('S').addChild(node);

    const glb = await new WebIO().writeBinary(doc);
    const ab = glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength) as ArrayBuffer;
    const loaded = await parseGlbBuffer(ab, {
      blockId: 'ext_1',
      fileName: 'arquitetura.glb',
      fileSizeBytes: ab.byteLength
    });

    expect(loaded.summary.format).toBe('GLB');
    expect(loaded.summary.elementsWithGeometry).toBe(1);
    expect(loaded.summary.triangleCount).toBe(1);
    expect(loaded.elements[0].name).toContain('Parede');
    expect(loaded.elements[0].sectorId).toBe('alvenaria');
  });
});
