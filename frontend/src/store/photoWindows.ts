/**
 * Ventanas de reporte fotográfico creadas por el usuario. Se guardan en el
 * servidor (base de datos), así que aparecen en cualquier navegador o celular.
 */
import { useSyncExternalStore } from "react";
import { api } from "../api/client";
import { copyReportStructure, forgetWindow } from "./photoReportStore";
import type { WindowConfig } from "./photoReportStore";

export interface PhotoWindow {
  id: string;
  nombre: string;
  config: WindowConfig;
}

interface WinStore {
  list: PhotoWindow[];
  loaded: boolean;
  error: boolean;
}

let state: WinStore = { list: [], loaded: false, error: false };
const listeners = new Set<() => void>();
let loading: Promise<void> | null = null;

function set(next: Partial<WinStore>) {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
}

export function loadWindows(force = false): Promise<void> {
  if (loading && !force) return loading;
  const p: Promise<void> = api
    .get<PhotoWindow[]>("/photos/windows")
    .then((r) => set({ list: Array.isArray(r.data) ? r.data : [], loaded: true, error: false }))
    .catch(() => set({ loaded: true, error: true }))
    .finally(() => {
      loading = null;
    });
  loading = p;
  return p;
}

export function usePhotoWindows(): WinStore {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      if (!state.loaded && !loading) void loadWindows();
      return () => listeners.delete(l);
    },
    () => state,
    () => state
  );
}

export interface WindowInput {
  nombre: string;
  config: WindowConfig;
  /** Solo al crear. "" = empezar sin ítems. */
  copiar_de?: string;
  /** Solo al crear (uso interno de la pantalla): de qué ventana se copió, para copiar también su estructura. */
  desde?: string;
  /** Solo al crear: ítems explícitos (categoría = título de sección, nombre = descripción). */
  items?: { categoria: string; nombre: string }[];
}

/** Duplica la hoja de Poder Judicial (formato, textos y secciones) sin fotos ni datos del cliente. */
function copyPjForm(fromId: string, toId: string): void {
  try {
    const raw = localStorage.getItem(`netops.ui.v1.poderjudicial.form${fromId ? "." + fromId : ""}`);
    const v = raw ? (JSON.parse(raw)?.v as Record<string, unknown> | undefined) : undefined;
    if (!v || typeof v !== "object") return;
    const secs = Array.isArray(v.sections) ? (v.sections as { cells?: { images?: unknown[] }[] }[]) : [];
    const clean = {
      ...v, sede: "", sot: "", direccion: "", coordenadas: "", fotoUbicacion: null,
      sections: secs.map((s) => ({ ...s, cells: (s.cells ?? []).map((c) => ({ ...c, images: [] })) })),
    };
    localStorage.setItem(`netops.ui.v1.poderjudicial.form.${toId}`, JSON.stringify({ v: clean, d: false }));
  } catch { /* sin almacenamiento */ }
}

export async function createWindow(input: WindowInput): Promise<PhotoWindow> {
  const { desde, ...body } = input;
  const { data } = await api.post<PhotoWindow>("/photos/windows", body);
  if (desde === "pj" || data.config?.kind === "pj") copyPjForm(desde === "pj" ? "" : desde ?? "", data.id);
  else if (desde) copyReportStructure(desde, data.id);
  set({ list: [...state.list, data] });
  return data;
}

export async function updateWindow(id: string, input: WindowInput): Promise<PhotoWindow> {
  const { data } = await api.put<PhotoWindow>(`/photos/windows/${id}`, input);
  set({ list: state.list.map((w) => (w.id === id ? data : w)) });
  return data;
}

export async function deleteWindow(id: string): Promise<void> {
  await api.delete(`/photos/windows/${id}`);
  forgetWindow(id);
  set({ list: state.list.filter((w) => w.id !== id) });
}

/** Dónde están los logos de una ventana: los suyos («own»), los de otra ventana, o (ventanas antiguas) los del reporte fotográfico. */
export function logoAmbito(win: PhotoWindow | undefined | null): string {
  if (!win) return "fotografico";
  const d = win.config?.logoDe;
  if (d === undefined || d === null) return "fotografico";
  return d === "own" || d === "" ? `win:${win.id}` : d;
}

export const windowRoute = (id: string) => `/fotografico/v/${id}`;
