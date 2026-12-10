/**
 * Dedicated CPU Worker Thread for ParanaBIM WebGL Geometry Merging & Edge Extraction.
 * Runs off the UI thread and returns results via Zero-Copy Transferable ArrayBuffers.
 */

function computeNormalMatrix3AndDet(e) {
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
  // Normal matrix (inverse-transpose 3x3) in column-major order matching Three.js Matrix3
  const nm = [
    t11 * invDet,
    (n31 * n23 - n33 * n21) * invDet,
    (n32 * n21 - n31 * n22) * invDet,
    t12 * invDet,
    (n33 * n11 - n31 * n13) * invDet,
    (n31 * n12 - n32 * n11) * invDet,
    t13 * invDet,
    (n21 * n13 - n23 * n11) * invDet,
    (n22 * n11 - n21 * n12) * invDet
  ];
  return { det, nm };
}

function handleMergeChunk(msg) {
  const { geoms, items, totalVerts, totalTris } = msg;
  const geomMap = new Map();
  for (let i = 0; i < geoms.length; i++) {
    const g = geoms[i];
    geomMap.set(g.id, g);
  }
  return mergeChunkFromMap(geomMap, items, totalVerts, totalTris);
}

function mergeChunkFromMap(geomMap, items, totalVerts, totalTris) {

  const posOut = new Float32Array(totalVerts * 3);
  const normOut = new Float32Array(totalVerts * 3);
  const colOut = new Float32Array(totalVerts * 3);
  const idxOut = new Uint32Array(totalTris * 3);

  const triRanges = [];
  const elIdxEntries = [];

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  let vCursor = 0;
  let iCursor = 0;
  let tCursor = 0;

  for (let itemIdx = 0; itemIdx < items.length; itemIdx++) {
    const item = items[itemIdx];
    const g = geomMap.get(item.geometryId);
    if (!g) continue;

    const posSrc = g.pos;
    const normSrc = g.norm;
    const idxSrc = g.idx;
    const vCount = posSrc.length / 3;
    const tCount = idxSrc ? Math.floor(idxSrc.length / 3) : Math.floor(vCount / 3);
    const e = item.m;
    const cr = item.cr, cg = item.cg, cb = item.cb;

    let detNeg = false;
    if (e) {
      const { det, nm } = computeNormalMatrix3AndDet(e);
      detNeg = det < 0;
      const e0 = e[0], e1 = e[1], e2 = e[2];
      const e4 = e[4], e5 = e[5], e6 = e[6];
      const e8 = e[8], e9 = e[9], e10 = e[10];
      const e12 = e[12], e13 = e[13], e14 = e[14];
      const n0 = nm[0], n1 = nm[1], n2 = nm[2];
      const n3 = nm[3], n4 = nm[4], n5 = nm[5];
      const n6 = nm[6], n7 = nm[7], n8 = nm[8];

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

        if (normSrc) {
          const nx = normSrc[si], ny = normSrc[si + 1], nz = normSrc[si + 2];
          let tx = n0 * nx + n3 * ny + n6 * nz;
          let ty = n1 * nx + n4 * ny + n7 * nz;
          let tz = n2 * nx + n5 * ny + n8 * nz;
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
          normOut[di + 1] = 1;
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
        const si = i * 3;
        const di = (vCursor + i) * 3;
        const ox = posSrc[si], oy = posSrc[si + 1], oz = posSrc[si + 2];
        if (ox < minX) minX = ox; if (ox > maxX) maxX = ox;
        if (oy < minY) minY = oy; if (oy > maxY) maxY = oy;
        if (oz < minZ) minZ = oz; if (oz > maxZ) maxZ = oz;
        if (!normSrc) normOut[di + 1] = 1;
        colOut[di] = cr;
        colOut[di + 1] = cg;
        colOut[di + 2] = cb;
      }
    }

    const startTri = tCursor;
    const startIdx = iCursor;
    if (idxSrc) {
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
    elIdxEntries.push([item.elementId, startIdx, countIdx]);

    vCursor += vCount;
    iCursor += countIdx;
    tCursor += tCount;
  }

  // Compute exact bounding sphere in worker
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

  return {
    payload: {
      posOut,
      normOut,
      colOut,
      idxOut,
      triRanges,
      elIdxEntries,
      boxMin: [minX, minY, minZ],
      boxMax: [maxX, maxY, maxZ],
      sphereCenter: [sx, sy, sz],
      sphereRadius: Math.sqrt(maxRadiusSq)
    },
    transfer: [posOut.buffer, normOut.buffer, colOut.buffer, idxOut.buffer]
  };
}

function extractCreaseEdges(posSrc, idxSrc, cosThreshold) {
  const edgeMap = new Map();
  const triCount = idxSrc ? Math.floor(idxSrc.length / 3) : Math.floor(posSrc.length / 9);
  const precision = 10000;

  // Map spatial positions to canonical vertex hash keys so seam-split meshes share edges cleanly
  const vCount = posSrc.length / 3;
  const vKeys = new Array(vCount);
  for (let i = 0; i < vCount; i++) {
    const o = i * 3;
    vKeys[i] = `${Math.round(posSrc[o] * precision)},${Math.round(posSrc[o + 1] * precision)},${Math.round(posSrc[o + 2] * precision)}`;
  }

  const outSegments = [];
  const edgePairs = [[0, 1], [1, 2], [2, 0]];

  for (let t = 0; t < triCount; t++) {
    const s = t * 3;
    const i0 = idxSrc ? idxSrc[s] : s;
    const i1 = idxSrc ? idxSrc[s + 1] : s + 1;
    const i2 = idxSrc ? idxSrc[s + 2] : s + 2;

    const p0 = i0 * 3, p1 = i1 * 3, p2 = i2 * 3;
    const ax = posSrc[p1] - posSrc[p0], ay = posSrc[p1 + 1] - posSrc[p0 + 1], az = posSrc[p1 + 2] - posSrc[p0 + 2];
    const bx = posSrc[p2] - posSrc[p0], by = posSrc[p2 + 1] - posSrc[p0 + 1], bz = posSrc[p2 + 2] - posSrc[p0 + 2];

    let nx = ay * bz - az * by;
    let ny = az * bx - ax * bz;
    let nz = ax * by - ay * bx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-10) continue;
    nx /= len; ny /= len; nz /= len;

    const triIdx = [i0, i1, i2];
    for (let eIdx = 0; eIdx < 3; eIdx++) {
      const a = triIdx[edgePairs[eIdx][0]];
      const b = triIdx[edgePairs[eIdx][1]];
      const ka = vKeys[a], kb = vKeys[b];
      if (ka === kb) continue;
      const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      const existing = edgeMap.get(key);
      if (!existing) {
        edgeMap.set(key, { a, b, nx, ny, nz, count: 1 });
      } else {
        existing.count++;
        const dot = existing.nx * nx + existing.ny * ny + existing.nz * nz;
        if (existing.count === 2 && dot <= cosThreshold) {
          existing.emit = true;
        }
      }
    }
  }

  for (const edge of edgeMap.values()) {
    if (edge.count === 1 || edge.emit) {
      const pa = edge.a * 3, pb = edge.b * 3;
      outSegments.push(
        posSrc[pa], posSrc[pa + 1], posSrc[pa + 2],
        posSrc[pb], posSrc[pb + 1], posSrc[pb + 2]
      );
    }
  }

  return new Float32Array(outSegments);
}

function handleProcessFileMeshes(msg) {
  const { geoms, chunks } = msg;
  const geomMap = new Map();
  for (let i = 0; i < geoms.length; i++) {
    geomMap.set(geoms[i].id, geoms[i]);
  }

  const outChunks = new Array(chunks.length);
  const transfer = [];
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    const res = mergeChunkFromMap(geomMap, c.items, c.totalVerts, c.totalTris);
    outChunks[i] = res.payload;
    for (let t = 0; t < res.transfer.length; t++) {
      transfer.push(res.transfer[t]);
    }
  }

  return {
    payload: { chunks: outChunks },
    transfer
  };
}

function handleExtractEdgesSector(msg) {
  const { geoms, jobs, maxFloats, cosThreshold } = msg;
  const geomMap = new Map();
  for (let i = 0; i < geoms.length; i++) {
    geomMap.set(geoms[i].id, geoms[i]);
  }

  const localCache = new Map();
  const merged = extractSectorEdgesFromMap(geomMap, localCache, jobs, maxFloats, cosThreshold);
  return {
    payload: { merged },
    transfer: [merged.buffer]
  };
}

function handleExtractFileEdges(msg) {
  const { geoms, sectors, maxFloats, cosThreshold } = msg;
  const geomMap = new Map();
  for (let i = 0; i < geoms.length; i++) {
    geomMap.set(geoms[i].id, geoms[i]);
  }

  const localCache = new Map();
  const results = [];
  const transfer = [];

  for (let i = 0; i < sectors.length; i++) {
    const sec = sectors[i];
    const merged = extractSectorEdgesFromMap(geomMap, localCache, sec.jobs, maxFloats, cosThreshold);
    if (merged.length > 0) {
      results.push({ sectorId: sec.sectorId, merged });
      transfer.push(merged.buffer);
    }
  }

  return {
    payload: { sectors: results },
    transfer
  };
}

function extractSectorEdgesFromMap(geomMap, localCache, jobs, maxFloats, cosThreshold) {
  const chunks = [];
  let totalFloats = 0;

  for (let i = 0; i < jobs.length; i++) {
    if (totalFloats >= maxFloats) break;
    const job = jobs[i];
    let localEdgePos = localCache.get(job.geometryId);
    if (localEdgePos === undefined) {
      const g = geomMap.get(job.geometryId);
      localEdgePos = g ? extractCreaseEdges(g.pos, g.idx, cosThreshold) : new Float32Array(0);
      localCache.set(job.geometryId, localEdgePos);
    }
    if (localEdgePos.length === 0) continue;

    if (job.m) {
      const transformed = new Float32Array(localEdgePos.length);
      const e = job.m;
      const e0 = e[0], e1 = e[1], e2 = e[2];
      const e4 = e[4], e5 = e[5], e6 = e[6];
      const e8 = e[8], e9 = e[9], e10 = e[10];
      const e12 = e[12], e13 = e[13], e14 = e[14];
      for (let k = 0; k < localEdgePos.length; k += 3) {
        const px = localEdgePos[k], py = localEdgePos[k + 1], pz = localEdgePos[k + 2];
        transformed[k] = e0 * px + e4 * py + e8 * pz + e12;
        transformed[k + 1] = e1 * px + e5 * py + e9 * pz + e13;
        transformed[k + 2] = e2 * px + e6 * py + e10 * pz + e14;
      }
      chunks.push(transformed);
    } else {
      chunks.push(localEdgePos);
    }
    totalFloats += localEdgePos.length;
  }

  const merged = new Float32Array(totalFloats);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    merged.set(chunks[i], offset);
    offset += chunks[i].length;
  }
  return merged;
}

self.onmessage = (e) => {
  const { id, type, data } = e.data;
  try {
    let result;
    if (type === 'process_file_meshes') {
      result = handleProcessFileMeshes(data);
    } else if (type === 'extract_file_edges') {
      result = handleExtractFileEdges(data);
    } else if (type === 'merge_chunk') {
      result = handleMergeChunk(data);
    } else if (type === 'extract_edges') {
      result = handleExtractEdgesSector(data);
    } else {
      throw new Error(`Unknown worker task type: ${type}`);
    }
    self.postMessage({ id, ok: true, result: result.payload }, result.transfer);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
};
