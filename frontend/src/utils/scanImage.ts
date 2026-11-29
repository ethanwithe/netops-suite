import { api } from "../api/client";

export type Corners = number[][];
export interface PageParams { rot: number; corners: Corners | null; crop: boolean; modo: string }

/** Imagen girada `rot` grados (con la orientación de la cámara ya aplicada) y reducida: sirve para ajustar y para pedir la detección. */
export async function rotatedBitmap(file: File, rot: number, max = 1000): Promise<{ canvas: HTMLCanvasElement; blob: Blob }> {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const turn = ((rot % 360) + 360) % 360;
  const c = document.createElement("canvas");
  c.width = turn % 180 ? h : w; c.height = turn % 180 ? w : h;
  const g = c.getContext("2d")!;
  g.translate(c.width / 2, c.height / 2);
  g.rotate((turn * Math.PI) / 180);
  g.drawImage(bmp, -w / 2, -h / 2, w, h);
  bmp.close();
  const blob = await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("sin imagen"))), "image/jpeg", 0.85));
  return { canvas: c, blob };
}

export async function detectCorners(blob: Blob): Promise<Corners | null> {
  const fd = new FormData();
  fd.append("file", blob, "p.jpg");
  const r = await api.post<{ found: boolean; corners: Corners | null }>("/scan/detect", fd);
  return r.data.found ? r.data.corners : null;
}

/** Vista previa de cómo quedará la hoja (JPEG pequeño del servidor). */
export async function previewPage(blob: Blob, p: PageParams): Promise<{ url: string; how: string }> {
  const fd = new FormData();
  fd.append("file", blob, "p.jpg");
  fd.append("corners", p.corners ? JSON.stringify(p.corners) : "");
  fd.append("modo", p.modo);
  fd.append("rot", "0");                 // el blob ya viene girado
  fd.append("recortar", p.crop ? "true" : "false");
  const r = await api.post<Blob>("/scan/preview", fd, { responseType: "blob" });
  return { url: URL.createObjectURL(r.data), how: String(r.headers["x-crop"] || "") };
}
