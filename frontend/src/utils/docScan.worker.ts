import { detectQuad, renderPage, sharpness } from "./docScan";
import type { Raster, Quad } from "./docScan";
import { detectWithModel } from "./docModel";

/** Trabajo pesado del escáner fuera del hilo de la pantalla: así la cámara y los botones siguen fluidos. */
interface Req { id: number; type: "detect" | "render"; img: Raster; quad?: Quad | null; rot?: number; mode?: string; maxPx?: number }

self.onmessage = async (e: MessageEvent<Req>) => {
  const m = e.data;
  try {
    if (m.type === "detect") {
      const viaNet = await detectWithModel(m.img);                  // red neuronal si el modelo está instalado
      const quad = viaNet === undefined ? detectQuad(m.img) : viaNet;
      (self as unknown as Worker).postMessage({ id: m.id, quad, sharp: sharpness(m.img) });
    } else {
      const out = renderPage(m.img, m.quad ?? null, m.rot ?? 0, m.mode ?? "color_doc", m.maxPx ?? 2600);
      (self as unknown as Worker).postMessage({ id: m.id, out }, [out.data.buffer]);
    }
  } catch (err) {
    (self as unknown as Worker).postMessage({ id: m.id, error: String(err) });
  }
};
