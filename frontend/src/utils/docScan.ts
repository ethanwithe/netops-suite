/**
 * docScan.ts — escáner de documentos que corre en el propio dispositivo (sin enviar nada al servidor):
 * detecta la hoja, la endereza (perspectiva), quita arrugas/sombras y aplica el filtro. Solo arreglos tipados:
 * sirve igual en la ventana, en un Web Worker o en pruebas de Node.
 *
 * Detección: umbral de brillo → región clara conexa → envolvente convexa → mejor cuadrilátero cuyos lados caen sobre
 * bordes reales y cuyo interior es todo hoja (una hoja cruzada debajo, la punta de otra o un fondo liso no cuentan).
 */
export type Quad = number[][];                       // 4 puntos normalizados 0..1: arriba-izq, arriba-der, abajo-der, abajo-izq
export interface Raster { data: Uint8ClampedArray; w: number; h: number }   // RGBA

export const FILTERS: [string, string][] = [["color_doc", "Color"], ["documento", "Documento"], ["gris", "Grises"], ["bn", "B/N"], ["original", "Original"]];

// ------------------------------------------------------------------ utilidades de imagen
export function toGray(r: Raster): Float32Array {
  const { data, w, h } = r;
  const g = new Float32Array(w * h);
  for (let i = 0, p = 0; i < g.length; i++, p += 4) g[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  return g;
}

/** Reducción por promedio de cajas hasta que el lado mayor mida `max` (o menos). */
export function downscale(r: Raster, max: number): Raster {
  const k = Math.max(r.w, r.h) / max;
  if (k <= 1) return r;
  const w = Math.max(1, Math.round(r.w / k)), h = Math.max(1, Math.round(r.h / k));
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * k), y1 = Math.min(r.h, Math.max(y0 + 1, Math.floor((y + 1) * k)));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * k), x1 = Math.min(r.w, Math.max(x0 + 1, Math.floor((x + 1) * k)));
      let a = 0, b = 0, c = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) {
        let p = (yy * r.w + x0) * 4;
        for (let xx = x0; xx < x1; xx++, p += 4) { a += r.data[p]; b += r.data[p + 1]; c += r.data[p + 2]; n++; }
      }
      const o = (y * w + x) * 4;
      out[o] = a / n; out[o + 1] = b / n; out[o + 2] = c / n; out[o + 3] = 255;
    }
  }
  return { data: out, w, h };
}

function boxBlur(src: Float32Array, w: number, h: number, rad: number, passes = 1): Float32Array {
  let a: Float32Array = src, b = new Float32Array(src.length);
  const n = 2 * rad + 1;
  for (let ps = 0; ps < passes; ps++) {
    for (let y = 0; y < h; y++) {                       // horizontal
      const row = y * w;
      let sum = 0;
      for (let x = -rad; x <= rad; x++) sum += a[row + Math.min(w - 1, Math.max(0, x))];
      for (let x = 0; x < w; x++) {
        b[row + x] = sum / n;
        sum += a[row + Math.min(w - 1, x + rad + 1)] - a[row + Math.max(0, x - rad)];
      }
    }
    const c = new Float32Array(src.length);
    for (let x = 0; x < w; x++) {                       // vertical
      let sum = 0;
      for (let y = -rad; y <= rad; y++) sum += b[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (let y = 0; y < h; y++) {
        c[y * w + x] = sum / n;
        sum += b[Math.min(h - 1, y + rad + 1) * w + x] - b[Math.max(0, y - rad) * w + x];
      }
    }
    a = c; b = new Float32Array(src.length);
  }
  return a;
}

function morph(mask: Uint8Array, w: number, h: number, rad: number, max: boolean): Uint8Array {
  const tmp = new Uint8Array(mask.length), out = new Uint8Array(mask.length);
  const pick = max ? 1 : 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 1 - pick;
    for (let k = -rad; k <= rad; k++) { const xx = x + k; if (xx < 0 || xx >= w) continue; if (mask[y * w + xx] === pick) { v = pick; break; } }
    tmp[y * w + x] = v;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 1 - pick;
    for (let k = -rad; k <= rad; k++) { const yy = y + k; if (yy < 0 || yy >= h) continue; if (tmp[yy * w + x] === pick) { v = pick; break; } }
    out[y * w + x] = v;
  }
  return out;
}

function otsu(g: Float32Array): number {
  const hist = new Float64Array(256);
  for (let i = 0; i < g.length; i++) hist[Math.min(255, Math.max(0, g[i] | 0))]++;
  let sumAll = 0;
  for (let t = 0; t < 256; t++) sumAll += t * hist[t];
  let wb = 0, sb = 0, best = -1, thr = 127;
  for (let t = 0; t < 256; t++) {
    wb += hist[t];
    if (wb === 0) continue;
    const wf = g.length - wb;
    if (wf === 0) break;
    sb += t * hist[t];
    const d = wb * wf * (sb / wb - (sumAll - sb) / wf) ** 2;
    if (d > best) { best = d; thr = t; }
  }
  return thr;
}

function largestComponent(mask: Uint8Array, w: number, h: number): Int32Array {
  const seen = new Uint8Array(w * h), queue = new Int32Array(w * h);
  let best: Int32Array = new Int32Array(0);
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || seen[s]) continue;
    let qh = 0, qt = 0;
    queue[qt++] = s; seen[s] = 1;
    while (qh < qt) {
      const p = queue[qh++], y = (p / w) | 0, x = p - y * w;
      if (y > 0 && mask[p - w] && !seen[p - w]) { seen[p - w] = 1; queue[qt++] = p - w; }
      if (y < h - 1 && mask[p + w] && !seen[p + w]) { seen[p + w] = 1; queue[qt++] = p + w; }
      if (x > 0 && mask[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; queue[qt++] = p - 1; }
      if (x < w - 1 && mask[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; queue[qt++] = p + 1; }
    }
    if (qt > best.length) best = queue.slice(0, qt);
  }
  return best;
}

// ------------------------------------------------------------------ geometría
type Pt = [number, number];

function hull(points: Pt[]): Pt[] {
  const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: Pt[] = [], up: Pt[] = [];
  for (const p of pts) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

function simplify(poly: Pt[], eps: number): Pt[] {
  const pts = poly.slice();
  while (pts.length > 4) {
    let bi = -1, bd = eps;
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const a = pts[(i + n - 1) % n], b = pts[i], c = pts[(i + 1) % n];
      const den = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1;
      const d = Math.abs((c[0] - a[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (c[1] - a[1])) / den;
      if (d < bd) { bi = i; bd = d; }
    }
    if (bi < 0) break;
    pts.splice(bi, 1);
  }
  return pts;
}

const polyArea = (q: Pt[]) => {
  let s = 0;
  for (let i = 0; i < q.length; i++) { const a = q[i], b = q[(i + 1) % q.length]; s += a[0] * b[1] - b[0] * a[1]; }
  return Math.abs(s) / 2;
};

/** Para cada fila entera (centro y+0.5) el tramo [xl, xr] que cubre un cuadrilátero convexo. */
function rowSpans(q: Pt[], h: number): { xl: Float32Array; xr: Float32Array; y0: number; y1: number } {
  let ymin = Infinity, ymax = -Infinity;
  for (const p of q) { ymin = Math.min(ymin, p[1]); ymax = Math.max(ymax, p[1]); }
  const y0 = Math.max(0, Math.ceil(ymin - 0.5)), y1 = Math.min(h - 1, Math.floor(ymax - 0.5));
  const xl = new Float32Array(h).fill(Infinity), xr = new Float32Array(h).fill(-Infinity);
  for (let y = y0; y <= y1; y++) {
    const yc = y + 0.5;
    for (let i = 0; i < q.length; i++) {
      const a = q[i], b = q[(i + 1) % q.length];
      if ((a[1] <= yc && b[1] > yc) || (b[1] <= yc && a[1] > yc)) {
        const x = a[0] + ((yc - a[1]) / (b[1] - a[1])) * (b[0] - a[0]);
        if (x < xl[y]) xl[y] = x;
        if (x > xr[y]) xr[y] = x;
      }
    }
  }
  return { xl, xr, y0, y1 };
}

export function orderCorners(c: number[][]): number[][] {
  const s = c.map((p) => p[0] + p[1]), d = c.map((p) => p[0] - p[1]);
  return [c[s.indexOf(Math.min(...s))], c[d.indexOf(Math.max(...d))], c[s.indexOf(Math.max(...s))], c[d.indexOf(Math.min(...d))]].map((p) => p.slice());
}

// ------------------------------------------------------------------ detección de la hoja
const EDGE_MIN = 9, MIN_CONTRAST = 18, MIN_EDGE = 0.55;

function edgeSupport(gm: Float32Array, w: number, h: number, q: Pt[]): number {
  let hits = 0, tot = 0;
  for (let t = 0; t < 4; t++) {
    const a = q[t], b = q[(t + 1) % 4];
    for (let i = 0; i < 24; i++) {
      const u = 0.08 + (0.84 * i) / 23;
      const x = a[0] + (b[0] - a[0]) * u, y = a[1] + (b[1] - a[1]) * u;
      const x0 = Math.max(0, Math.trunc(x - 2)), x1 = Math.min(w, Math.trunc(x + 3)), y0 = Math.max(0, Math.trunc(y - 2)), y1 = Math.min(h, Math.trunc(y + 3));
      if (x1 <= x0 || y1 <= y0) continue;
      tot++;
      let m = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) if (gm[yy * w + xx] > m) m = gm[yy * w + xx];
      if (m > EDGE_MIN) hits++;
    }
  }
  return tot ? hits / tot : 0;
}

/** Cuadrilátero (vértices de la envolvente) que mejor encaja con la hoja; null si no hay uno convincente. */
function fitQuad(gm: Float32Array, w: number, h: number, comp: Uint8Array, hl: Pt[]): { q: Pt[]; score: number } | null {
  const n = hl.length;
  if (n < 4) return null;
  const S = 48, kx = S / w, ky = S / h;
  const small = new Uint8Array(S * S);                   // máscara reducida 48×48 (≥50 % cuenta como hoja)
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let c = 0, t = 0;
    const x0 = Math.floor(x / kx), x1 = Math.max(x0 + 1, Math.floor((x + 1) / kx)), y0 = Math.floor(y / ky), y1 = Math.max(y0 + 1, Math.floor((y + 1) / ky));
    for (let yy = y0; yy < y1 && yy < h; yy++) for (let xx = x0; xx < x1 && xx < w; xx++) { c += comp[yy * w + xx]; t++; }
    small[y * S + x] = t && c * 2 >= t ? 1 : 0;
  }
  const pref = new Int32Array(S * (S + 1));              // sumas por fila para contar hoja en un tramo
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) pref[y * (S + 1) + x + 1] = pref[y * (S + 1) + x] + small[y * S + x];
  let best: Pt[] | null = null, bestS = 0;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) for (let l = j + 1; l < n; l++) for (let m = l + 1; m < n; m++) {
    const q: Pt[] = [hl[i], hl[j], hl[l], hl[m]];
    const area = polyArea(q);
    if (area < 0.12 * w * h) continue;
    let ok = true;
    for (let t = 0; t < 4 && ok; t++) {                  // ángulos razonables (≈52°–128°)
      const a = q[(t + 3) % 4], b = q[t], c = q[(t + 1) % 4];
      const v1x = a[0] - b[0], v1y = a[1] - b[1], v2x = c[0] - b[0], v2y = c[1] - b[1];
      const cs = (v1x * v2x + v1y * v2y) / ((Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y)) || 1);
      if (Math.abs(cs) > 0.62) ok = false;
    }
    if (!ok) continue;
    const qs: Pt[] = q.map((p) => [p[0] * kx, p[1] * ky]);
    const sp = rowSpans(qs, S);
    let inside = 0, cover = 0;
    for (let y = sp.y0; y <= sp.y1; y++) {
      const xl = Math.max(0, Math.ceil(sp.xl[y] - 0.5)), xr = Math.min(S - 1, Math.floor(sp.xr[y] - 0.5));
      if (xr < xl) continue;
      inside += xr - xl + 1;
      cover += pref[y * (S + 1) + xr + 1] - pref[y * (S + 1) + xl];
    }
    if (inside < 20) continue;
    const cv = cover / inside;
    if (cv < 0.9) continue;
    const s0 = area * cv ** 8;
    if (s0 > bestS * 0.55) {
      const edge = edgeSupport(gm, w, h, q);
      const sc = (area / (w * h)) * cv ** 8 * (0.25 + 0.75 * edge);
      if (sc > bestS) { best = q; bestS = sc; }
    }
  }
  return best ? { q: best, score: bestS } : null;
}

/** Esquinas normalizadas de la hoja en una imagen pequeña (≈200 px de lado mayor), o null si no hay una hoja clara. */
export function detectQuad(img: Raster): Quad | null {
  const r = downscale(img, 200);
  const { w, h } = r;
  if (w < 20 || h < 20) return null;
  const g = boxBlur(toGray(r), w, h, 1, 2);              // ≈ desenfoque gaussiano σ≈1.2
  let mean = 0;
  for (let i = 0; i < g.length; i++) mean += g[i];
  mean /= g.length;
  let varr = 0;
  for (let i = 0; i < g.length; i++) varr += (g[i] - mean) ** 2;
  if (Math.sqrt(varr / g.length) < 12) return null;      // imagen casi lisa: no hay nada que escanear
  const gm = new Float32Array(g.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    gm[i] = Math.max(x ? Math.abs(g[i] - g[i - 1]) : 0, y ? Math.abs(g[i] - g[i - w]) : 0);
  }
  const ot = otsu(g);
  let best: Pt[] | null = null, bestScore = 0;
  for (const thr of [ot * 0.85, ot, Math.min(235, ot * 1.15)]) {
    let mask: Uint8Array = new Uint8Array(g.length);
    let cnt = 0;
    for (let i = 0; i < g.length; i++) if (g[i] > thr) { mask[i] = 1; cnt++; }
    if (cnt < 0.12 * w * h) continue;
    mask = morph(morph(mask, w, h, 2, false), w, h, 2, true);          // abrir: corta uniones finas (dedos, puntas, sombras)
    const idx = largestComponent(mask, w, h);
    if (idx.length < 0.12 * w * h || idx.length > 0.97 * w * h) continue;
    const comp = new Uint8Array(w * h);
    for (let k = 0; k < idx.length; k++) comp[idx[k]] = 1;
    const er = morph(comp, w, h, 1, false);
    const pts: Pt[] = [];
    for (let k = 0; k < idx.length; k++) { const p = idx[k]; if (!er[p]) pts.push([p % w, (p / w) | 0]); }
    if (pts.length < 12) continue;
    let hl = simplify(hull(pts), 1.2);
    if (hl.length > 22) hl = simplify(hl, 2.5);
    const fit = fitQuad(gm, w, h, comp, hl);
    if (!fit || fit.score <= bestScore) continue;
    const q = fit.q;
    const edge = edgeSupport(gm, w, h, q);
    // contraste: la hoja debe verse más clara que su entorno inmediato (≈7 px alrededor)
    const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
    const diag = (Math.hypot(q[0][0] - q[2][0], q[0][1] - q[2][1]) + Math.hypot(q[1][0] - q[3][0], q[1][1] - q[3][1])) / 2;
    const f = 1 + 14 / Math.max(20, diag);
    const qe: Pt[] = q.map((p) => [cx + (p[0] - cx) * f, cy + (p[1] - cy) * f]);
    const sum = (poly: Pt[]) => {
      const sp = rowSpans(poly, h);
      let s = 0, c = 0;
      for (let y = sp.y0; y <= sp.y1; y++) {
        const xl = Math.max(0, Math.ceil(sp.xl[y] - 0.5)), xr = Math.min(w - 1, Math.floor(sp.xr[y] - 0.5));
        for (let x = xl; x <= xr; x++) { s += g[y * w + x]; c++; }
      }
      return { s, c };
    };
    const a = sum(q), b = sum(qe);
    const ringN = b.c - a.c;
    const ringMean = ringN > 30 ? (b.s - a.s) / ringN : (mean * w * h - a.s) / Math.max(1, w * h - a.c);
    const contrast = a.s / Math.max(1, a.c) - ringMean;
    if (edge < MIN_EDGE || contrast < MIN_CONTRAST) continue;
    best = q; bestScore = fit.score;
  }
  if (!best) return null;
  const ord = orderCorners(best.map((p) => [p[0], p[1]]));
  const cx = ord.reduce((s, p) => s + p[0], 0) / 4, cy = ord.reduce((s, p) => s + p[1], 0) / 4;
  return ord.map(([x, y]) => {
    x += (cx - x) * 0.012; y += (cy - y) * 0.012;
    return [Math.min(1, Math.max(0, (x + 0.5) / w)), Math.min(1, Math.max(0, (y + 0.5) / h))].map((v) => Math.round(v * 1e4) / 1e4);
  });
}

/** Nitidez (varianza del laplaciano en una versión reducida): bajo = foto movida/borrosa. */
export function sharpness(img: Raster): number {
  const r = downscale(img, 320);
  const g = toGray(r);
  const { w, h } = r;
  let s = 0, s2 = 0, n = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w];
    s += l; s2 += l * l; n++;
  }
  return n ? s2 / n - (s / n) ** 2 : 0;
}

// ------------------------------------------------------------------ enderezado (perspectiva)
function solve8(A: number[][], B: number[]): number[] {
  const n = 8;
  const M = A.map((row, i) => row.concat([B[i]]));
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-12;
    for (let k = c; k <= n; k++) M[c][k] /= d;
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((row) => row[n]);
}

/** Recorta y endereza la hoja marcada por 4 esquinas normalizadas. El tamaño sale de los lados reales de la hoja. */
export function warp(src: Raster, corners: Quad, maxPx = 2600): Raster {
  const q = orderCorners(corners).map(([x, y]) => [x * src.w, y * src.h]);
  const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  let ow = Math.max(dist(q[0], q[1]), dist(q[3], q[2])), oh = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
  if (ow < 40 || oh < 40) return src;
  // proporción de hoja estándar: una foto en perspectiva estira el texto si se respetan los lados medidos; si se parece a A4 (o Carta) se usa la proporción exacta
  const long = Math.max(ow, oh), short = Math.min(ow, oh), ratio = long / short;
  const std = Math.abs(ratio - 1.4142) / 1.4142 < 0.1 ? 1.4142 : Math.abs(ratio - 1.2941) / 1.2941 < 0.04 ? 1.2941 : 0;
  if (std) { if (ow >= oh) oh = ow / std; else ow = oh / std; }
  const k = Math.min(2, maxPx / Math.max(ow, oh));              // fotos pequeñas se amplían (hasta 2×) con interpolación suave: el texto sale más liso y legible
  ow = Math.max(40, Math.round(ow * k)); oh = Math.max(40, Math.round(oh * k));
  const dst = [[0, 0], [ow, 0], [ow, oh], [0, oh]];
  const A: number[][] = [], B: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = dst[i], [u, v] = q[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); B.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); B.push(v);
  }
  const [a, b, c, d, e, f, g, hh] = solve8(A, B);
  const out = new Uint8ClampedArray(ow * oh * 4);
  const { data, w, h } = src;
  for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) {
    const xc = x + 0.5, yc = y + 0.5;
    const den = g * xc + hh * yc + 1;
    const u = (a * xc + b * yc + c) / den - 0.5, v = (d * xc + e * yc + f) / den - 0.5;
    const o = (y * ow + x) * 4;
    if (u < -1 || v < -1 || u > w || v > h) { out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 255; continue; }
    const x0 = Math.floor(u), y0 = Math.floor(v), fx = u - x0, fy = v - y0;
    const xa = Math.min(w - 1, Math.max(0, x0)), xb = Math.min(w - 1, Math.max(0, x0 + 1)), ya = Math.min(h - 1, Math.max(0, y0)), yb = Math.min(h - 1, Math.max(0, y0 + 1));
    const p00 = (ya * w + xa) * 4, p10 = (ya * w + xb) * 4, p01 = (yb * w + xa) * 4, p11 = (yb * w + xb) * 4;
    for (let ch = 0; ch < 3; ch++) {
      out[o + ch] = (data[p00 + ch] * (1 - fx) + data[p10 + ch] * fx) * (1 - fy) + (data[p01 + ch] * (1 - fx) + data[p11 + ch] * fx) * fy;
    }
    out[o + 3] = 255;
  }
  return { data: out, w: ow, h: oh };
}

/** Gira en múltiplos de 90° (sentido horario). */
export function rotate(src: Raster, deg: number): Raster {
  const t = ((Math.round(deg / 90) % 4) + 4) % 4;
  if (!t) return src;
  const { w, h, data } = src;
  const ow = t % 2 ? h : w, oh = t % 2 ? w : h;
  const out = new Uint8ClampedArray(ow * oh * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let nx = x, ny = y;
    if (t === 1) { nx = h - 1 - y; ny = x; } else if (t === 2) { nx = w - 1 - x; ny = h - 1 - y; } else { nx = y; ny = w - 1 - x; }
    const o = (ny * ow + nx) * 4, p = (y * w + x) * 4;
    out[o] = data[p]; out[o + 1] = data[p + 1]; out[o + 2] = data[p + 2]; out[o + 3] = 255;
  }
  return { data: out, w: ow, h: oh };
}

// ------------------------------------------------------------------ filtros (quita arrugas y sombras)
/** Luz del papel sin el texto: dilatación (el texto desaparece) + desenfoque, a baja resolución, y se amplía. */
function paperLight(chan: Float32Array, w: number, h: number): Float32Array {
  const k = Math.max(1, Math.round(Math.max(w, h) / 200));
  const sw = Math.max(16, Math.round(w / k)), sh = Math.max(16, Math.round(h / k));
  let s: Float32Array = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {          // promedio de cajas
    const x0 = Math.floor((x * w) / sw), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / sw)), y0 = Math.floor((y * h) / sh), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / sh));
    let a = 0, n = 0;
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { a += chan[yy * w + xx]; n++; }
    s[y * sw + x] = a / n;
  }
  const tmp = new Float32Array(s.length), dil = new Float32Array(s.length);   // dilatación 9×9 (máximo)
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    let m = 0;
    for (let d = -4; d <= 4; d++) { const xx = Math.min(sw - 1, Math.max(0, x + d)); if (s[y * sw + xx] > m) m = s[y * sw + xx]; }
    tmp[y * sw + x] = m;
  }
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    let m = 0;
    for (let d = -4; d <= 4; d++) { const yy = Math.min(sh - 1, Math.max(0, y + d)); if (tmp[yy * sw + x] > m) m = tmp[yy * sw + x]; }
    dil[y * sw + x] = m;
  }
  s = boxBlur(dil, sw, sh, 3, 3);
  const out = new Float32Array(w * h);                                  // ampliación bilineal
  for (let y = 0; y < h; y++) {
    const fy = Math.min(sh - 1, Math.max(0, ((y + 0.5) * sh) / h - 0.5)), y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(sw - 1, Math.max(0, ((x + 0.5) * sw) / w - 0.5)), x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), tx = fx - x0;
      out[y * w + x] = (s[y0 * sw + x0] * (1 - tx) + s[y0 * sw + x1] * tx) * (1 - ty) + (s[y1 * sw + x0] * (1 - tx) + s[y1 * sw + x1] * tx) * ty;
    }
  }
  return out;
}

/** Curva suave: el fondo del papel sube a blanco y la tinta conserva sus tonos (no se aplasta a negro, así el texto fino y en negrita sigue legible). */
const levels = (ratio: number) => {
  const t = Math.min(1, Math.max(0, (ratio - 0.30) / (0.90 - 0.30)));
  return t * t * (3 - 2 * t) * 0.3 + t * 0.7;          // mezcla lineal + S suave: contraste moderado
};

/** Quita el ruido fino de la foto (sobre todo en poca luz) sin borrar los trazos: mezcla con un suavizado ligero. */
function denoise(chan: Float32Array, w: number, h: number): Float32Array {
  const bl = boxBlur(chan, w, h, 1, 1);
  const out = new Float32Array(chan.length);
  for (let i = 0; i < out.length; i++) { const d = chan[i] - bl[i]; out[i] = Math.abs(d) < 14 ? bl[i] * 0.5 + chan[i] * 0.5 : chan[i]; }   // bordes fuertes (texto) se conservan
  return out;
}

function unsharp(chan: Float32Array, w: number, h: number, amount: number): Float32Array {
  const bl = boxBlur(chan, w, h, 1, 2);
  const out = new Float32Array(chan.length);
  for (let i = 0; i < out.length; i++) {
    const d = chan[i] - bl[i];
    out[i] = Math.abs(d) < 5 ? chan[i] : Math.min(255, Math.max(0, chan[i] + amount * d));
  }
  return out;
}

/** Franjas de borde (mesa, sombra del canto) que quedaron dentro del recorte: filas/columnas junto al borde cuyo papel es claramente más oscuro que el resto. */
function borderBands(ratio: Float32Array, w: number, h: number): { t: number; b: number; l: number; r: number } {
  const med = (a: number[]) => { a.sort((x, y) => x - y); return a[a.length >> 1]; };
  const lineMed = (horizontal: boolean, i: number) => {
    const v: number[] = [];
    if (horizontal) for (let x = Math.round(w * 0.1); x < w * 0.9; x += 3) v.push(ratio[i * w + x]);
    else for (let y = Math.round(h * 0.1); y < h * 0.9; y += 3) v.push(ratio[y * w + i]);
    return med(v);
  };
  const walk = (horizontal: boolean, fromEnd: boolean) => {
    const len = horizontal ? h : w, maxN = Math.round(len * 0.07);
    let n = 0;
    for (; n < maxN; n++) if (lineMed(horizontal, fromEnd ? len - 1 - n : n) >= 0.86) break;
    return n >= maxN ? 0 : n;                      // si no aparece papel claro cerca, no se toca (no era una franja)
  };
  const pad = (n: number) => (n > 0 ? n + 3 : 0);
  return { t: pad(walk(true, false)), b: pad(walk(true, true)), l: pad(walk(false, false)), r: pad(walk(false, true)) };
}
function whitenBands(out: Uint8ClampedArray, w: number, h: number, bd: { t: number; b: number; l: number; r: number }) {
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (y < bd.t || y >= h - bd.b || x < bd.l || x >= w - bd.r) { const o = (y * w + x) * 4; out[o] = out[o + 1] = out[o + 2] = 255; }
  }
}

/** Filtros: color_doc (color mejorado) · documento (grises aplanado) · gris · bn · color/original (sin tocar). */
export function enhance(src: Raster, mode: string, clean = false): Raster {
  if (mode === "original" || mode === "color") return src;
  const { w, h, data } = src;
  const out = new Uint8ClampedArray(w * h * 4);
  const ch = [new Float32Array(w * h), new Float32Array(w * h), new Float32Array(w * h)];
  for (let i = 0, p = 0; i < w * h; i++, p += 4) { ch[0][i] = data[p]; ch[1][i] = data[p + 1]; ch[2][i] = data[p + 2]; }
  if (mode === "gris") {
    const g = toGray(src);
    let lo = 255, hi = 0;
    const hist = new Uint32Array(256);
    for (let i = 0; i < g.length; i++) hist[g[i] | 0]++;
    const cut = g.length * 0.01;
    let a = 0;
    for (lo = 0; lo < 255; lo++) { a += hist[lo]; if (a > cut) break; }
    a = 0;
    for (hi = 255; hi > 0; hi--) { a += hist[hi]; if (a > cut) break; }
    const sc = 255 / Math.max(1, hi - lo);
    for (let i = 0, p = 0; i < g.length; i++, p += 4) { const v = Math.min(255, Math.max(0, (g[i] - lo) * sc)); out[p] = out[p + 1] = out[p + 2] = v; out[p + 3] = 255; }
    return { data: out, w, h };
  }
  if (mode === "color_doc") {
    let ratioG: Float32Array | null = null;
    const fl = ch.map((c0, ci) => {
      const c = c0;                                   // el texto se mide sobre la foto sin suavizar (nítido)
      const bgc = paperLight(denoise(c0, w, h), w, h);   // solo la luz del papel se calcula sobre la versión sin ruido
      const f = new Float32Array(w * h);
      if (ci === 1) ratioG = new Float32Array(w * h);
      for (let i = 0; i < f.length; i++) { const r = c[i] / Math.max(bgc[i], 1); if (ratioG) ratioG[i] = r; f[i] = levels(r) * 255; }
      return unsharp(f, w, h, 0.9);
    });
    for (let i = 0, p = 0; i < w * h; i++, p += 4) { out[p] = fl[0][i]; out[p + 1] = fl[1][i]; out[p + 2] = fl[2][i]; out[p + 3] = 255; }
    if (clean && ratioG) whitenBands(out, w, h, borderBands(ratioG, w, h));
    return { data: out, w, h };
  }
  const g = toGray(src), bgc = paperLight(denoise(g, w, h), w, h);        // documento / bn
  let f: Float32Array = new Float32Array(w * h);
  const ratio = new Float32Array(w * h);
  for (let i = 0; i < f.length; i++) { ratio[i] = g[i] / Math.max(bgc[i], 1); f[i] = levels(ratio[i]) * 255; }
  f = unsharp(f, w, h, 1.0);
  for (let i = 0, p = 0; i < w * h; i++, p += 4) {
    const v = mode === "bn" ? (f[i] > 150 ? 255 : 0) : f[i];
    out[p] = out[p + 1] = out[p + 2] = v; out[p + 3] = 255;
  }
  if (clean) whitenBands(out, w, h, borderBands(ratio, w, h));
  return { data: out, w, h };
}

/** Todo el proceso de una hoja: recorte + giro + filtro. quad = null → hoja completa (sin recorte). */
export function renderPage(src: Raster, quad: Quad | null, rot: number, mode: string, maxPx = 2600): Raster {
  let img = quad && mode !== "original" ? warp(src, quad, maxPx) : src;
  if (Math.max(img.w, img.h) > maxPx) img = downscale(img, maxPx);
  img = rotate(img, rot);
  return enhance(img, mode, !!quad && mode !== "original");   // con recorte, se limpian las franjas de borde (mesa y sombra del canto)
}
