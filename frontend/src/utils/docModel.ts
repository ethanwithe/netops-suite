import { orderCorners } from "./docScan";
import type { Quad, Raster } from "./docScan";

/**
 * Detector de esquinas con red neuronal (DocAligner, Apache-2.0: 4 mapas de calor, uno por esquina). Encuentra una hoja
 * blanca sobre fondo blanco o con poca luz, algo que el método clásico (umbral de brillo) no puede. El modelo es
 * `public/models/docaligner.onnx` y el motor (WebAssembly) lo copia `scripts/copy-ort.mjs` a `public/ort/`.
 *
 * La carga arranca en segundo plano nada más abrir el escáner; mientras no esté lista (o si falla) se usa el método
 * clásico, así la cámara nunca se queda esperando.
 */
const SIZE = 256;
type Sess = { run: (f: Record<string, unknown>) => Promise<Record<string, { data: Float32Array; dims: number[] }>>; ort: any };
let sess: Sess | null = null;
let loading: Promise<void> | null = null;

export function warmModel(): void {
  if (loading) return;
  loading = (async () => {
    try {
      const base = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL || "/";
      const r = await fetch(`${base}models/docaligner.onnx`);
      if (!r.ok || (r.headers.get("content-type") || "").includes("text/html")) return;      // no hay modelo
      const buf = new Uint8Array(await r.arrayBuffer());
      const ort: any = await import("onnxruntime-web/wasm");
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.wasmPaths = `${new URL(`${base}ort/`, self.location.href).href}`;
      const s = await ort.InferenceSession.create(buf, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
      sess = { run: (f) => s.run(f), ort };
    } catch { /* sin modelo: método clásico */ }
  })();
}

export const modelReady = () => !!sess;

/** Esquinas según la red; null si no ve ninguna hoja; undefined si el modelo aún no está listo o falló. */
export async function detectWithModel(img: Raster): Promise<Quad | null | undefined> {
  warmModel();
  const m = sess;
  if (!m) return undefined;
  try {
    const x = new Float32Array(3 * SIZE * SIZE), n = SIZE * SIZE;
    for (let y = 0; y < SIZE; y++) {
      const fy = Math.min(img.h - 1, Math.max(0, ((y + 0.5) * img.h) / SIZE - 0.5)), y0 = Math.floor(fy), y1 = Math.min(img.h - 1, y0 + 1), ty = fy - y0;
      for (let xx = 0; xx < SIZE; xx++) {
        const fx = Math.min(img.w - 1, Math.max(0, ((xx + 0.5) * img.w) / SIZE - 0.5)), x0 = Math.floor(fx), x1 = Math.min(img.w - 1, x0 + 1), tx = fx - x0;
        for (let c = 0; c < 3; c++) {
          const v = (img.data[(y0 * img.w + x0) * 4 + c] * (1 - tx) + img.data[(y0 * img.w + x1) * 4 + c] * tx) * (1 - ty) + (img.data[(y1 * img.w + x0) * 4 + c] * (1 - tx) + img.data[(y1 * img.w + x1) * 4 + c] * tx) * ty;
          x[c * n + y * SIZE + xx] = v / 255;                      // RGB, 0..1 (probado con fotos reales: da mapas de calor más fuertes que BGR)
        }
      }
    }
    const out = await m.run({ img: new m.ort.Tensor("float32", x, [1, 3, SIZE, SIZE]) });
    const hm = out.heatmap || Object.values(out)[0];
    const [, , H, W] = hm.dims;
    const pts: number[][] = [];
    for (let k = 0; k < 4; k++) {
      const ch = hm.data.subarray(k * H * W, (k + 1) * H * W);
      const seen = new Uint8Array(H * W);
      let best: { sx: number; sy: number; c: number } | null = null;
      for (let s0 = 0; s0 < H * W; s0++) {
        if (ch[s0] < 0.3 || seen[s0]) continue;
        const st = [s0]; seen[s0] = 1;
        let sx = 0, sy = 0, c = 0;
        while (st.length) {
          const p = st.pop()!, py = (p / W) | 0, px = p - py * W;
          sx += px; sy += py; c++;
          for (const q of [py > 0 ? p - W : -1, py < H - 1 ? p + W : -1, px > 0 ? p - 1 : -1, px < W - 1 ? p + 1 : -1]) if (q >= 0 && !seen[q] && ch[q] >= 0.3) { seen[q] = 1; st.push(q); }
        }
        if (!best || c > best.c) best = { sx, sy, c };
      }
      if (!best) return null;                                       // falta una esquina: no hay hoja completa
      pts.push([(best.sx / best.c + 0.5) / W, (best.sy / best.c + 0.5) / H]);
    }
    const q = orderCorners(pts);
    let a = 0;
    for (let i = 0; i < 4; i++) a += q[i][0] * q[(i + 1) % 4][1] - q[(i + 1) % 4][0] * q[i][1];
    return Math.abs(a) / 2 >= 0.08 ? q : null;
  } catch { return undefined; }
}
