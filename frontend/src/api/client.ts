import axios from "axios";
import { installOfflineCache } from "./offlineCache";
import { installLocalGen } from "../gen/local";

export const api = axios.create({ baseURL: "/api", withCredentials: true });

/** Cuando un administrador abre el cliente de otro usuario, sus peticiones de ventana lo indican. */
export function setActingClient(c: { id: string; sot: string } | null): void {
  try {
    if (c) sessionStorage.setItem("netops.actClient", JSON.stringify(c));
    else sessionStorage.removeItem("netops.actClient");
  } catch { /* sin almacenamiento */ }
}
export function getActingClient(): { id: string; sot: string } | null {
  try { return JSON.parse(sessionStorage.getItem("netops.actClient") || "null"); } catch { return null; }
}
api.interceptors.request.use((cfg) => {
  const act = getActingClient();
  if (act && (cfg.url || "").startsWith("/clients")) {
    cfg.headers.set("X-Act-Client", act.id);
  }
  return cfg;
});

// Antes de pedir un PDF/ZIP/Word al servidor se espera a que las fotos recién tomadas terminen de subir (suben por detrás para no hacer esperar).
const GENERATES = /(pdf|zip|docx|pptx|package|report|evidence)/i;
api.interceptors.request.use(async (cfg) => {
  if ((cfg.method || "get").toLowerCase() === "post" && GENERATES.test(cfg.url || "") && !(cfg.url || "").startsWith("/sync")) {
    try { await (await import("../sync/engine")).flushPhotos(); } catch { /* sin motor de sincronización */ }
  }
  return cfg;
});

// El nombre de archivo vigente (propio o el que fijó el administrador) viaja con la petición: así también vale sin conexión.
const NAME_KIND: [RegExp, "recorrido" | "pj" | "checklist"][] = [[/^\/photos\/pdf$/, "recorrido"], [/^\/photos\/pdf-pj$/, "pj"], [/^\/checklist\/report-(pdf|docx)$/, "checklist"]];
api.interceptors.request.use(async (cfg) => {
  if ((cfg.method || "get").toLowerCase() === "post" && cfg.data && typeof cfg.data === "object" && !(cfg.data instanceof FormData)) {
    const hit = NAME_KIND.find(([re]) => re.test(cfg.url || ""));
    if (hit && !(cfg.data as Record<string, unknown>).name_tpl) {
      try { cfg.data = { ...cfg.data, name_tpl: (await import("../store/naming")).getTpl(hit[1]) }; } catch { /* se usa el de fábrica */ }
    }
  }
  return cfg;
});

installOfflineCache(api);
installLocalGen(api);

export function wsUrl(path: string): string {
  const proto = window.location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${window.location.host}/api${path}`;
}

export type WsEvent =
  | { type: "log"; message: string }
  | { type: "done"; result: any }
  | { type: "error"; message: string };

/**
 * Abre un WebSocket, envía `params` como primer mensaje, y llama a
 * `onEvent` por cada evento recibido (log en vivo, resultado final, o
 * error). Devuelve una función para cerrar la conexión.
 */
export function runStreaming(
  path: string,
  params: unknown,
  onEvent: (ev: WsEvent) => void
): () => void {
  const ws = new WebSocket(wsUrl(path));
  ws.onopen = () => ws.send(JSON.stringify(params));
  ws.onmessage = (ev) => {
    try {
      onEvent(JSON.parse(ev.data));
    } catch {
      // ignore
    }
  };
  ws.onerror = () => onEvent({ type: "error", message: "Error de conexión WebSocket." });
  return () => ws.close();
}

/** Extrae un mensaje legible de un error de axios / FastAPI. */
export function apiErrorMessage(e: unknown, fallback: string): string {
  const err = e as {
    response?: { data?: { detail?: unknown } };
    message?: string;
  };

  const detail = err?.response?.data?.detail;
  if (typeof detail === "string" && detail) return detail;

  if (Array.isArray(detail)) {
    const msgs = detail.map((d) =>
      d && typeof d === "object" && "msg" in d
        ? String((d as { msg: unknown }).msg)
        : String(d)
    );
    if (msgs.length) return msgs.join("; ");
  }

  return err?.message ? `${fallback} (${err.message})` : fallback;
}
