import type { ClipAxesState } from '../types/bim';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface ClipBasis {
  uX: Vec3;
  uY: Vec3;
  uZ: Vec3;
}

function normalizeVec3(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len < 1e-10) return { x: 0, y: 1, z: 0 };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

/**
 * Computes orthonormal ZYX Euler cutting basis in Three.js Y-up space
 * from BIM Z-up Euler degrees (rotXDeg, rotYDeg, rotZDeg).
 * Maps BIM (x, y, z) -> Three.js (x, z, -y).
 */
export function computeClipBasis(state: ClipAxesState): ClipBasis {
  const rx = (state.rotXDeg * Math.PI) / 180;
  const ry = (state.rotYDeg * Math.PI) / 180;
  const rz = (state.rotZDeg * Math.PI) / 180;

  // Intrinsic/extrinsic ZYX Euler matrix matching Three.js Matrix4.makeRotationFromEuler(Euler(rx, ry, rz, 'ZYX'))
  const a = Math.cos(rx), b = Math.sin(rx);
  const c = Math.cos(ry), d = Math.sin(ry);
  const e = Math.cos(rz), f = Math.sin(rz);

  const ae = a * e, af = a * f, be = b * e, bf = b * f;

  // Column basis vectors in BIM Z-up
  const bx: Vec3 = { x: c * e, y: c * f, z: -d };
  const by: Vec3 = { x: be * d - af, y: bf * d + ae, z: b * c };
  const bz: Vec3 = { x: ae * d + bf, y: af * d - be, z: a * c };

  return {
    uX: normalizeVec3({ x: bx.x, y: bx.z, z: -bx.y }),
    uY: normalizeVec3({ x: by.x, y: by.z, z: -by.y }),
    uZ: normalizeVec3({ x: bz.x, y: bz.z, z: -bz.y })
  };
}

export function isClipAxesRotated(state: ClipAxesState): boolean {
  return (
    Math.abs(state.rotXDeg) > 0.01 ||
    Math.abs(state.rotYDeg) > 0.01 ||
    Math.abs(state.rotZDeg) > 0.01
  );
}

/**
 * Computes BIM Euler angles (rotXDeg, rotYDeg, rotZDeg) to align cutting axes
 * cleanly with an element face normal given in Three.js Y-up world coordinates.
 */
export function computeClipRotationFromYUpNormal(
  outwardNormalYUp: Vec3,
  currentRotZDeg = 0
): Pick<ClipAxesState, 'rotXDeg' | 'rotYDeg' | 'rotZDeg'> {
  // Map Three.js Y-up normal back into BIM Z-up axes (x, -z, y)
  const nxBim = outwardNormalYUp.x;
  const nyBim = -outwardNormalYUp.z;
  const nzBim = outwardNormalYUp.y;

  const horizLen = Math.hypot(nxBim, nyBim);
  let rotZDeg = currentRotZDeg || 0;
  if (horizLen > 1e-4) {
    rotZDeg = (Math.atan2(nyBim, nxBim) * 180) / Math.PI;
    while (rotZDeg > 45) rotZDeg -= 90;
    while (rotZDeg < -45) rotZDeg += 90;
  }

  let rotXDeg = 0;
  let rotYDeg = 0;
  if (Math.abs(nzBim) > 0.12 && Math.abs(nzBim) < 0.996) {
    const yawRad = (rotZDeg * Math.PI) / 180;
    const cy = Math.cos(yawRad);
    const sy = Math.sin(yawRad);
    const sign = nzBim >= 0 ? 1 : -1;
    const bx = (cy * nxBim + sy * nyBim) * sign;
    const by = (-sy * nxBim + cy * nyBim) * sign;
    const bz = Math.abs(nzBim);

    if (Math.abs(bx) >= Math.abs(by)) {
      rotYDeg = (Math.atan2(bx, bz) * 180) / Math.PI;
    } else {
      rotXDeg = (Math.atan2(-by, bz) * 180) / Math.PI;
    }
  }

  const roundClean = (v: number) => (Math.abs(v) < 0.05 ? 0 : Number(v.toFixed(1)));
  return {
    rotXDeg: roundClean(rotXDeg),
    rotYDeg: roundClean(rotYDeg),
    rotZDeg: roundClean(rotZDeg)
  };
}

/**
 * Extracts crisp crease/silhouette edge segments from triangle geometry using vertex spatial welding.
 */
export function extractCreaseEdges(
  posSrc: Float32Array,
  idxSrc: Uint32Array | null,
  cosThreshold: number
): Float32Array {
  const edgeMap = new Map<
    string,
    { a: number; b: number; nx: number; ny: number; nz: number; count: number; emit?: boolean }
  >();
  const triCount = idxSrc ? Math.floor(idxSrc.length / 3) : Math.floor(posSrc.length / 9);
  const precision = 10000;

  const vCount = posSrc.length / 3;
  const vKeys = new Array<string>(vCount);
  for (let i = 0; i < vCount; i++) {
    const o = i * 3;
    vKeys[i] = `${Math.round(posSrc[o] * precision)},${Math.round(posSrc[o + 1] * precision)},${Math.round(posSrc[o + 2] * precision)}`;
  }

  const outSegments: number[] = [];
  const edgePairs: ReadonlyArray<[number, number]> = [
    [0, 1],
    [1, 2],
    [2, 0]
  ];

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
    nx /= len;
    ny /= len;
    nz /= len;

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
