import { detectQuad, renderPage, sharpness } from "./docScan";
import type { Quad, Raster } from "./docScan";

export type Corners = number[][];
export interface PageParams { rot: number; corners: Corners | null; crop: boolean; modo: string }

// ---- Web Workers (si el navegador no los permite, se calcula en el mismo hilo).
// Dos procesos: uno solo para la detección en vivo y otro para las hojas, así procesar una foto nunca frena la cámara.
const workers: Record<string, Worker | null | undefined> = {};
let seq = 1;
const waiting = new Map<number, (v: any) => void>();
function getWorker(kind: "job" | "live" = "job"): Worker | null {
  if (workers[kind] !== undefined) return workers[kind]!;
  try {
    const w = new Worker(new URL("./docScan.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e) => { const f = waiting.get(e.data.id); if (f) { waiting.delete(e.data.id); f(e.data); } };
    w.onerror = () => { workers[kind] = null; waiting.forEach((f) => f({ error: "worker" })); waiting.clear(); };
    workers[kind] = w;
  } catch { workers[kind] = null; }
  return workers[kind]!;
}
/** Prepara los procesos de fondo (y el modelo) antes de la primera hoja. */
export const warmUp = () => { getWorker("job"); getWorker("live"); };
function call<T>(msg: Record<string, unknown>, img: Raster): Promise<T> {
  const w = getWorker();
  if (!w) {
    return new Promise((res) => setTimeout(() => {
      if (msg.type === "detect") res({ quad: detectQuad(img), sharp: sharpness(img) } as T);
      else res({ out: renderPage(img, (msg.quad as Quad) ?? null, (msg.rot as number) ?? 0, (msg.mode as string) ?? "color_doc", (msg.maxPx as number) ?? 2600) } as T);
    }, 0));
  }
  return new Promise((res, rej) => {
    const id = seq++;
    waiting.set(id, (d) => (d.error ? rej(new Error(d.error)) : res(d as T)));
    w.postMessage({ ...msg, id, img }, [img.data.buffer]);
  });
}

const hasOff = typeof OffscreenCanvas !== "undefined" && typeof createImageBitmap !== "undefined";
function ask<T>(msg: Record<string, unknown>, transfer: Transferable[] = [], kind: "job" | "live" = "job"): Promise<T> {
  const w = getWorker(kind);
  if (!w) return Promise.reject(new Error("sin worker"));
  return new Promise((res, rej) => {
    const id = seq++;
    waiting.set(id, (d) => (d.error ? rej(new Error(d.error)) : res(d as T)));
    w.postMessage({ ...msg, id }, transfer);
  });
}
const fast = () => hasOff && !!getWorker();

// ---- decodificación
type Src = ImageBitmap | HTMLVideoElement | HTMLCanvasElement;
const sizeOf = (s: Src) => (s instanceof HTMLVideoElement ? [s.videoWidth, s.videoHeight] : [s.width, s.height]);

/** Pasa cualquier fuente a píxeles RGBA con el lado mayor ≤ max, girada `rot` grados (múltiplos de 90). */
let scratch: HTMLCanvasElement | null = null;
export function toRaster(s: Src, max: number, rot = 0, reuse = false): Raster {
  const [sw, sh] = sizeOf(s);
  const k = Math.min(1, max / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
  const turn = ((rot % 360) + 360) % 360;
  const c = reuse ? (scratch ||= document.createElement("canvas")) : document.createElement("canvas");   // en vivo se reutiliza el lienzo: sin tirones
  const cw = turn % 180 ? h : w, ch = turn % 180 ? w : h;
  if (c.width !== cw) c.width = cw;
  if (c.height !== ch) c.height = ch;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.translate(c.width / 2, c.height / 2);
  g.rotate((turn * Math.PI) / 180);
  g.drawImage(s, -w / 2, -h / 2, w, h);
  const d = g.getImageData(0, 0, c.width, c.height);
  return { data: d.data, w: c.width, h: c.height };
}

const canvasOf = (r: Raster): HTMLCanvasElement => {
  const c = document.createElement("canvas");
  c.width = r.w; c.height = r.h;
  c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(r.data), r.w, r.h), 0, 0);
  return c;
};
const toBlob = (c: HTMLCanvasElement, q: number) => new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("sin imagen"))), "image/jpeg", q));

export const openBitmap = (b: Blob) => createImageBitmap(b, { imageOrientation: "from-image" });

/** Imagen girada `rot` grados (con la orientación de la cámara ya aplicada) y reducida: sirve para ajustar la hoja. */
export async function rotatedBitmap(file: File, rot: number, max = 1000): Promise<{ canvas: HTMLCanvasElement; blob: Blob }> {
  const bmp = await openBitmap(file);
  const r = toRaster(bmp, max, rot);
  bmp.close();
  const canvas = canvasOf(r);
  return { canvas, blob: await toBlob(canvas, 0.85) };
}

/** Detecta la hoja en el propio dispositivo (sin red). */
export async function detectCorners(blob: Blob): Promise<Corners | null> {
  const bmp = await openBitmap(blob);
  const r = toRaster(bmp, 360);
  bmp.close();
  return (await call<{ quad: Quad | null }>({ type: "detect" }, r)).quad;
}

/** Detección en vivo sobre el video: devuelve esquinas y nitidez del cuadro. */
export async function detectLive(v: HTMLVideoElement, max = 240): Promise<{ quad: Quad | null; sharp: number } | null> {
  if (!v.videoWidth) return null;
  if (fast()) {                                                   // el cuadro se reduce y se lee dentro del worker: la pantalla no se detiene
    try {
      const k = Math.min(1, max / Math.max(v.videoWidth, v.videoHeight));
      const bmp = await createImageBitmap(v, { resizeWidth: Math.round(v.videoWidth * k), resizeHeight: Math.round(v.videoHeight * k), resizeQuality: "low" });
      return await ask<{ quad: Quad | null; sharp: number }>({ type: "live", bmp }, [bmp], "live");
    } catch { /* se usa el camino clásico */ }
  }
  return call<{ quad: Quad | null; sharp: number }>({ type: "detect" }, toRaster(v, max, 0, true));
}

/** Pasa una hoja (ya girada, como la da rotatedBitmap) por el proceso completo y la devuelve como JPEG. */
async function render(blob: Blob, p: PageParams, max: number, q: number): Promise<Blob> {
  const bmp = await openBitmap(blob);
  const r = toRaster(bmp, max);
  bmp.close();
  const quad = p.crop && p.modo !== "original" ? p.corners : null;
  const out = (await call<{ out: Raster }>({ type: "render", quad, rot: 0, mode: p.modo, maxPx: max }, r)).out;
  return toBlob(canvasOf(out), q);
}

/** Vista previa instantánea (JPEG pequeño). */
export async function previewPage(blob: Blob, p: PageParams): Promise<{ url: string; how: string }> {
  const b = await render(blob, p, 1000, 0.85);
  const how = p.modo === "original" ? "original" : p.crop && p.corners ? "auto" : "ninguno";
  return { url: URL.createObjectURL(b), how };
}

/** Una hoja completa de una vez: decodifica, detecta la hoja si hace falta y arma la vista previa. Todo fuera del hilo de la pantalla. */
export async function processPage(file: File, params: PageParams, detect: boolean): Promise<{ params: PageParams; url: string; how: string; mp?: number }> {
  if (fast()) {
    try {
      const r = await ask<{ params: PageParams; blob: Blob; srcW: number; srcH: number }>({ type: "page", blob: file, params, detect, preview: 1600 });
      return { params: r.params, mp: (r.srcW * r.srcH) / 1e6, url: URL.createObjectURL(r.blob), how: r.params.modo === "original" ? "original" : r.params.crop && r.params.corners ? "auto" : "ninguno" };
    } catch { /* se usa el camino clásico */ }
  }
  const { blob } = await rotatedBitmap(file, params.rot, 1400);
  const pr = detect && params.crop && !params.corners && params.modo !== "original" ? { ...params, corners: await detectCorners(blob) } : params;
  return { params: pr, ...(await previewPage(blob, pr)) };
}

/** Hoja final en alta resolución: es lo que se guarda (lo que ves es lo que sale). Las esquinas están marcadas sobre la imagen ya girada `rot`. */
export async function renderFinal(file: File, p: PageParams): Promise<File> {
  if (fast()) {
    try {
      const r = await ask<{ blob: Blob }>({ type: "final", blob: file, params: p, max: 3000, quality: 0.92 });
      return new File([r.blob], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" });
    } catch { /* se usa el camino clásico */ }
  }
  const bmp = await openBitmap(file);
  const r = toRaster(bmp, 3000, p.rot);
  bmp.close();
  const quad = p.crop && p.modo !== "original" ? p.corners : null;
  const out = (await call<{ out: Raster }>({ type: "render", quad, rot: 0, mode: p.modo, maxPx: 2600 }, r)).out;
  const b = await toBlob(canvasOf(out), 0.9);
  return new File([b], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" });
}
