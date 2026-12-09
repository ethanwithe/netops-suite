/**
 * Nombre con el que se guardan los documentos (misma regla que backend/app/services/naming.py).
 * La plantilla vigente de cada documento se guarda en el equipo para que también funcione sin conexión.
 */
import { useEffect, useState } from "react";
import { api } from "../api/client";

export type NameKind = "recorrido" | "pj" | "checklist" | "grafica";
export interface NameInfo { label: string; default: string; base: string; mine: string; effective: string; example: string }
export interface NameState { kinds: Record<NameKind, NameInfo>; tokens: Record<string, string>; can_edit_all: boolean }

export const DEFAULTS: Record<NameKind, string> = {
  recorrido: "ISD-RECORRIDO-{cid0}_{sot0}-{version}",
  pj: "ID_{sotp}_{sede}",
  checklist: "checklist[_sot_{sot}][-{cliente}]",
  grafica: "{nombre}",
};
const KEY = "netops.naming";
const subs = new Set<() => void>();
let state: NameState | null = null;
try { state = JSON.parse(localStorage.getItem(KEY) || "null"); } catch { state = null; }

function setState(s: NameState): void {
  state = s;
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* sin almacenamiento */ }
  subs.forEach((f) => f());
}
export async function refreshNaming(): Promise<void> {
  try { setState((await api.get<NameState>("/naming")).data); } catch { /* sin conexión: se usa lo guardado */ }
}
export const getTpl = (k: NameKind): string => state?.kinds?.[k]?.effective || DEFAULTS[k];
export function useNaming(): NameState | null {
  const [, tick] = useState(0);
  useEffect(() => { const f = () => tick((n) => n + 1); subs.add(f); return () => { subs.delete(f); }; }, []);
  return state;
}
export async function saveTemplate(kind: NameKind, template: string, scope: "me" | "all"): Promise<void> {
  setState((await api.put<NameState>(`/naming/${kind}`, { template, scope })).data);
}
export async function resetTemplate(kind: NameKind, scope: "me" | "all"): Promise<void> {
  setState((await api.delete<NameState>(`/naming/${kind}`, { params: { scope } })).data);
}

// ------------------------------------------------------------------ render (igual que el servidor)
const INVALID = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;
const cleanPart = (t: unknown): string => String(t ?? "").replace(INVALID, " ").replace(/\s+/g, " ").trim().replace(/^[ .]+|[ .]+$/g, "").slice(0, 100).replace(/[ .]+$/, "");
const SOT_PREFIX = /^\s*SOT\s*[-_:.#]*\s*/i;
export const TOKEN_KEYS = ["sot", "sot0", "sotp", "cid", "cid0", "cliente", "sede", "proy", "contrata", "version", "nombre", "fecha", "hora"];

export function cleanTemplate(tpl: string): string {
  const t = String(tpl ?? "").replace(INVALID, "").trim().slice(0, 200).replace(/\.(pdf|docx|pptx)$/i, "");
  const toks = [...t.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
  if (!t || (!toks.length && !t.replace(/[-_. ]/g, ""))) return "";
  return toks.every((k) => TOKEN_KEYS.includes(k)) ? t : "";
}

export type NameData = Partial<Record<"sot" | "cid" | "cliente" | "sede" | "proy" | "contrata" | "version" | "nombre", string>>;

export function renderName(tpl: string | undefined, kind: NameKind, data: NameData, ext = ".pdf", now = new Date()): string {
  const t0 = cleanTemplate(tpl || "") || DEFAULTS[kind];
  const sot = cleanPart(String(data.sot ?? "").replace(SOT_PREFIX, ""));
  const cid = cleanPart(data.cid);
  let v = cleanPart(data.version);
  if (/^\d+$/.test(v)) v = v.padStart(2, "0");
  const p2 = (n: number) => String(n).padStart(2, "0");
  const fecha = `${now.getFullYear()}${p2(now.getMonth() + 1)}${p2(now.getDate())}`;
  const hora = `${p2(now.getHours())}${p2(now.getMinutes())}${p2(now.getSeconds())}`;
  const vals: Record<string, string> = {
    sot, sot0: sot ? "0" + sot : "", sotp: sot ? "SOT-" + sot : "", cid, cid0: cid ? "0" + cid : "",
    cliente: cleanPart(data.cliente), sede: cleanPart(data.sede), proy: cleanPart(data.proy), contrata: cleanPart(data.contrata),
    version: v, nombre: cleanPart(data.nombre), fecha, hora,
  };
  const used = [...t0.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((k) => !["fecha", "hora", "version"].includes(k));
  let t = t0.replace(/\[([^[\]]*)\]/g, (_m, inner: string) => ([...inner.matchAll(/\{(\w+)\}/g)].every((m) => vals[m[1]]) ? inner : ""));
  let name = t.replace(/\{(\w+)\}/g, (_m, k: string) => vals[k] ?? "").replace(/([-_. ])[-_. ]+/g, "$1").replace(/^[-_. ]+|[-_. ]+$/g, "");
  name = cleanPart(name);
  if (!name || (used.length && !used.some((k) => vals[k]))) name = cleanPart((name ? name + "_" : "") + fecha + "_" + hora);
  return name + ext;
}

/** Vista previa del nombre del reporte fotográfico con la plantilla vigente. */
export function previewRecorrido(d: NameData): string {
  return renderName(getTpl("recorrido"), "recorrido", { ...d, version: d.version || "01" });
}
