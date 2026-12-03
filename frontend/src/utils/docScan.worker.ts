import { detectQuad, downscale, renderPage, sharpness } from "./docScan";
import type { Raster, Quad } from "./docScan";
import { detectWithModel, warmModel } from "./docModel";

/**
 * Todo el trabajo pesado del escáner vive aquí, fuera del hilo de la pantalla (decodificar fotos, detectar la hoja,
 * enderezar, filtrar, codificar el JPEG): así la cámara y los botones siguen fluidos incluso en teléfonos modestos.
 */
interface Params { rot: number; corners: Quad | null; crop: boolean; modo: string }
type Req =
  | { id: number; type: "detect"; img: Raster }
  | { id: number; type: "live"; bmp: ImageBitmap }
  | { id: number; type: "render"; img: Raster; quad?: Quad | null; rot?: number; mode?: string; maxPx?: number }
  | { id: number; type: "page"; blob: Blob; params: Params; detect: boolean; preview: number }
  | { id: number; type: "final"; blob: Blob; params: Params; max: number; quality: number };

const post = (m: unknown, t?: Transferable[]) => (self as unknown as Worker).postMessage(m, t || []);

function rasterOf(bmp: ImageBitmap, max: number, rot: number): Raster {
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
  const turn = ((rot % 360) + 360) % 360;
  const c = new OffscreenCanvas(turn % 180 ? h : w, turn % 180 ? w : h);
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.translate(c.width / 2, c.height / 2);
  g.rotate((turn * Math.PI) / 180);
  g.drawImage(bmp, -w / 2, -h / 2, w, h);
  const d = g.getImageData(0, 0, c.width, c.height);
  return { data: d.data, w: c.width, h: c.height };
}
async function jpeg(r: Raster, q: number): Promise<Blob> {
  const c = new OffscreenCanvas(r.w, r.h);
  c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(r.data), r.w, r.h), 0, 0);
  return c.convertToBlob({ type: "image/jpeg", quality: q });
}
async function findQuad(img: Raster): Promise<Quad | null> {
  const viaNet = await detectWithModel(img);                       // red neuronal si ya cargó
  return viaNet ?? detectQuad(img);                                // si no ve hoja (o aún no carga), el método clásico lo intenta
}

warmModel();                                                      // el modelo carga en segundo plano nada más abrir el escáner
self.onmessage = async (e: MessageEvent<Req>) => {
  const m = e.data;
  try {
    if (m.type === "detect") {
      post({ id: m.id, quad: await findQuad(m.img), sharp: sharpness(m.img) });
    } else if (m.type === "live") {
      const img = rasterOf(m.bmp, 256, 0);
      m.bmp.close();
      post({ id: m.id, quad: await findQuad(img), sharp: sharpness(img) });
    } else if (m.type === "render") {
      const out = renderPage(m.img, m.quad ?? null, m.rot ?? 0, m.mode ?? "color_doc", m.maxPx ?? 2600);
      post({ id: m.id, out }, [out.data.buffer]);
    } else if (m.type === "page") {
      // decodifica, detecta (si hace falta) y arma la vista previa de una hoja, todo en una sola pasada
      const bmp = await createImageBitmap(m.blob, { imageOrientation: "from-image" });
      const srcW = bmp.width, srcH = bmp.height;
      const img = rasterOf(bmp, 1400, m.params.rot);
      bmp.close();
      let pr = m.params;
      if (m.detect && pr.crop && !pr.corners && pr.modo !== "original") pr = { ...pr, corners: await findQuad(downscale(img, 360)) };
      const out = renderPage(img, pr.crop && pr.modo !== "original" ? pr.corners : null, 0, pr.modo, m.preview);
      post({ id: m.id, params: pr, blob: await jpeg(out, 0.88), srcW, srcH });
    } else {
      const bmp = await createImageBitmap(m.blob, { imageOrientation: "from-image" });
      const img = rasterOf(bmp, m.max, m.params.rot);
      bmp.close();
      const out = renderPage(img, m.params.crop && m.params.modo !== "original" ? m.params.corners : null, 0, m.params.modo, m.max);
      post({ id: m.id, blob: await jpeg(out, m.quality) });
    }
  } catch (err) {
    post({ id: m.id, error: String(err) });
  }
};
