import { orderCorners } from "./docScan";
import type { Quad, Raster } from "./docScan";

/**
 * Detector de esquinas con red neuronal (DocAligner, Apache-2.0, heatmaps de 4 esquinas), igual de robusto que los
 * escáneres comerciales: encuentra una hoja blanca sobre fondo blanco o con poca luz, algo que el método clásico (umbral
 * de brillo) no puede. El archivo del modelo se coloca en `public/models/docaligner.onnx`; si no está, el escáner usa
 * el método clásico y todo sigue funcionando.
 */
const SIZE = 256;
let session: Promise<{ run: (f: Record<string, unknown>) => Promise<Record<string, { data: Float32Array; dims: number[] }>>; ort: any } | null> | null = null;

function load() {
  if (!session) {
    session = (async () => {
      try {
        const base = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL || "/";
        const r = await fetch(`${base}models/docaligner.onnx`);
        const type = r.headers.get("content-type") || "";
        if (!r.ok || type.includes("text/html")) return null;      // no hay modelo
        const buf = new Uint8Array(await r.arrayBuffer());
        const ort: any = await import("onnxruntime-web");
        ort.env.wasm.numThreads = 1;
        const s = await ort.InferenceSession.create(buf, { executionProviders: ["wasm"] });
        return { run: (f: Record<string, unknown>) => s.run(f), ort };
      } catch { return null; }
    })();
  }
  return session;
}

export const modelAvailable = async () => !!(await load());

/** Esquinas normalizadas según la red, [] si la red no ve ninguna hoja, o null si no hay modelo / falló. */
export async function detectWithModel(img: Raster): Promise<Quad | null | undefined> {
  const m = await load();
  if (!m) return undefined;
  try {
    const x = new Float32Array(3 * SIZE * SIZE), n = SIZE * SIZE;
    for (let y = 0; y < SIZE; y++) {
      const fy = Math.min(img.h - 1, ((y + 0.5) * img.h) / SIZE - 0.5), y0 = Math.max(0, Math.floor(fy)), y1 = Math.min(img.h - 1, y0 + 1), ty = Math.max(0, fy - y0);
      for (let xx = 0; xx < SIZE; xx++) {
        const fx = Math.min(img.w - 1, ((xx + 0.5) * img.w) / SIZE - 0.5), x0 = Math.max(0, Math.floor(fx)), x1 = Math.min(img.w - 1, x0 + 1), tx = Math.max(0, fx - x0);
        for (let c = 0; c < 3; c++) {
          const v = (img.data[(y0 * img.w + x0) * 4 + c] * (1 - tx) + img.data[(y0 * img.w + x1) * 4 + c] * tx) * (1 - ty) + (img.data[(y1 * img.w + x0) * 4 + c] * (1 - tx) + img.data[(y1 * img.w + x1) * 4 + c] * tx) * ty;
          x[(2 - c) * n + y * SIZE + xx] = v / 255;                // el modelo espera BGR, 0..1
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
      if (!best) return null;                                     // falta una esquina: no hay hoja completa
      pts.push([(best.sx / best.c + 0.5) / W, (best.sy / best.c + 0.5) / H]);
    }
    const q = orderCorners(pts);
    let a = 0;
    for (let i = 0; i < 4; i++) a += q[i][0] * q[(i + 1) % 4][1] - q[(i + 1) % 4][0] * q[i][1];
    return Math.abs(a) / 2 >= 0.08 ? q : null;
  } catch { return undefined; }
}
