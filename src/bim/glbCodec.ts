import { Document, Logger, WebIO } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { meshopt, quantize } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import type { ParsedBimScene, WorkerBatchChunk } from '../types/bim';

export interface ParanaBimGlbBatchExtras {
  sectorId: WorkerBatchChunk['sectorId'];
  alphaBucket: number;
  roughness: number;
  metalness: number;
  defaultBaseColor: string;
  triRanges: WorkerBatchChunk['triRanges'];
  elIdxEntries: WorkerBatchChunk['elIdxEntries'];
  elBoundsEntries: WorkerBatchChunk['elBoundsEntries'];
  boxMin: [number, number, number];
  boxMax: [number, number, number];
}

export interface ParanaBimGlbRootExtras {
  paranabim: {
    version: 1;
    summary: ParsedBimScene['summary'];
    elements: ParsedBimScene['elements'];
    propertySets: ParsedBimScene['propertySets'];
  };
}

function hexToRgbFloat(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  if (clean.length !== 6) return [0.58, 0.64, 0.72];
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return [
    Number.isFinite(r) ? r : 0.58,
    Number.isFinite(g) ? g : 0.64,
    Number.isFinite(b) ? b : 0.72
  ];
}

/**
 * Encodes a parsed BIM scene (sector-batched triangles + 28° crease edges + full BIM properties)
 * into a quantized binary `.glb` compressed with `EXT_meshopt_compression`.
 */
export async function buildGlbFromParsedScene(scene: ParsedBimScene): Promise<Uint8Array> {
  await MeshoptEncoder.ready;
  await MeshoptDecoder.ready;

  const doc = new Document().setLogger(new Logger(Logger.Verbosity.WARN));
  const buffer = doc.createBuffer();
  const glScene = doc.createScene('paranabim_scene');

  doc.getRoot().setExtras({
    paranabim: {
      version: 1,
      summary: scene.summary,
      elements: scene.elements,
      propertySets: scene.propertySets
    }
  } satisfies ParanaBimGlbRootExtras as unknown as Record<string, unknown>);

  const edgeMaterial = doc
    .createMaterial('paranabim_edge_mat')
    .setBaseColorFactor([0.1, 0.14, 0.2, 1])
    .setRoughnessFactor(1)
    .setMetallicFactor(0);

  for (let i = 0; i < scene.batches.length; i++) {
    const batch = scene.batches[i];
    if (batch.positions.length === 0 || batch.indices.length === 0) continue;

    const extras: ParanaBimGlbBatchExtras = {
      sectorId: batch.sectorId,
      alphaBucket: batch.alphaBucket,
      roughness: batch.roughness,
      metalness: batch.metalness,
      defaultBaseColor: batch.defaultBaseColor,
      triRanges: batch.triRanges,
      elIdxEntries: batch.elIdxEntries,
      elBoundsEntries: batch.elBoundsEntries,
      boxMin: batch.boxMin,
      boxMax: batch.boxMax
    };

    const grpNode = doc
      .createNode(`batch_${i}`)
      .setExtras(extras as unknown as Record<string, unknown>);

    const [mr, mg, mb] = hexToRgbFloat(batch.defaultBaseColor);
    const triMat = doc
      .createMaterial(`mat_${batch.sectorId}_${i}`)
      .setBaseColorFactor([mr, mg, mb, batch.alphaBucket])
      .setRoughnessFactor(batch.roughness)
      .setMetallicFactor(batch.metalness)
      .setDoubleSided(true)
      .setAlphaMode(batch.alphaBucket < 0.99 ? 'BLEND' : 'OPAQUE');

    const posAcc = doc
      .createAccessor()
      .setType('VEC3')
      .setArray(batch.positions as Float32Array<ArrayBuffer>)
      .setBuffer(buffer);
    const normAcc = doc
      .createAccessor()
      .setType('VEC3')
      .setArray(batch.normals as Float32Array<ArrayBuffer>)
      .setBuffer(buffer);
    const colAcc = doc
      .createAccessor()
      .setType('VEC3')
      .setArray(batch.colors as Float32Array<ArrayBuffer>)
      .setBuffer(buffer);
    const idxAcc = doc
      .createAccessor()
      .setType('SCALAR')
      .setArray(batch.indices as Uint32Array<ArrayBuffer>)
      .setBuffer(buffer);

    const triPrim = doc
      .createPrimitive()
      .setMode(4) // TRIANGLES
      .setMaterial(triMat)
      .setAttribute('POSITION', posAcc)
      .setAttribute('NORMAL', normAcc)
      .setAttribute('COLOR_0', colAcc)
      .setIndices(idxAcc);

    const triNode = doc
      .createNode(`batch_${i}_tri`)
      .setMesh(doc.createMesh(`mesh_${i}_tri`).addPrimitive(triPrim))
      .setExtras({ kind: 'tri', sectorId: batch.sectorId });
    grpNode.addChild(triNode);

    if (batch.edgePositions && batch.edgePositions.length >= 6) {
      const edgeAcc = doc
        .createAccessor()
        .setType('VEC3')
        .setArray(batch.edgePositions as Float32Array<ArrayBuffer>)
        .setBuffer(buffer);
      const edgePrim = doc
        .createPrimitive()
        .setMode(1) // LINES
        .setMaterial(edgeMaterial)
        .setAttribute('POSITION', edgeAcc);
      const edgeNode = doc
        .createNode(`batch_${i}_edge`)
        .setMesh(doc.createMesh(`mesh_${i}_edge`).addPrimitive(edgePrim))
        .setExtras({ kind: 'edge', sectorId: batch.sectorId });
      grpNode.addChild(edgeNode);
    }

    glScene.addChild(grpNode);
  }

  await doc.transform(
    quantize({
      quantizePosition: 16,
      quantizeNormal: 8,
      quantizeColor: 8
    }),
    meshopt({
      encoder: MeshoptEncoder,
      level: 'medium'
    })
  );

  const io = new WebIO()
    .registerExtensions([EXTMeshoptCompression, KHRMeshQuantization])
    .registerDependencies({
      'meshopt.decoder': MeshoptDecoder,
      'meshopt.encoder': MeshoptEncoder
    });

  return io.writeBinary(doc);
}
