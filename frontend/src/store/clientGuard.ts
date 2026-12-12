/**
 * Evita clientes duplicados: antes de guardar un cliente nuevo se pregunta al servidor si ya hay uno que coincide
 * en 2 o más de: SOT, nombre, CID, proyecto (con tolerancia a una letra/dígito mal escrito). Si lo hay, se le
 * pregunta a la persona si es el mismo o es otro; la respuesta se recuerda para no volver a preguntar.
 */
import { api } from "../api/client";

export interface Candidate { id: string; sot: string; nombre: string; cid: string; proy: string; coinciden: string[] }
export interface GuardInput { sot: string; nombre?: string; cid?: string; proy?: string }
export interface AskRequest { mine: Required<GuardInput>; candidates: Candidate[] }
export type Answer = { same: Candidate } | { other: true } | null;

let host: ((r: AskRequest) => Promise<Answer>) | null = null;
export const registerGuardHost = (fn: ((r: AskRequest) => Promise<Answer>) | null) => { host = fn; };

const LS = "netops.clientguard.v1";
type Memo = Record<string, { other?: true; sot?: string; nombre?: string }>;
let memo: Memo = (() => { try { return JSON.parse(localStorage.getItem(LS) || "{}"); } catch { return {}; } })();
const persist = () => { try { localStorage.setItem(LS, JSON.stringify(memo)); } catch { /* sin almacenamiento */ } };
const clean = (s?: string) => String(s ?? "").trim().toLowerCase().replace(/^sot[\s\-_:.#]*/i, "");
const keyOf = (g: GuardInput) => `${clean(g.sot)}|${clean(g.nombre)}|${clean(g.cid)}|${clean(g.proy)}`;
const inflight = new Map<string, Promise<Answer | "none">>();
const checked = new Set<string>();

/** Devuelve los datos a usar: los mismos, o los del cliente existente si la persona dijo «es el mismo». null = no se decidió. */
export async function resolveClient<T extends GuardInput>(input: T): Promise<T | null> {
  const sot = clean(input.sot);
  if (!sot) return input;
  const k = keyOf(input);
  const m = memo[k];
  if (m?.other) return input;
  if (m?.sot) return { ...input, sot: m.sot, nombre: m.nombre || input.nombre };
  if (checked.has(k)) return input;
  let p = inflight.get(k);
  if (!p) {
    p = (async (): Promise<Answer | "none"> => {
      let cands: Candidate[] = [];
      try {
        cands = (await api.post<Candidate[]>("/clients/similar", { sot: input.sot, nombre: input.nombre ?? "", cid: input.cid ?? "", proy: input.proy ?? "" })).data;
      } catch { return "none"; }      // sin conexión o error: se guarda como siempre
      if (!cands.length || !host) return "none";
      return host({ mine: { sot: input.sot, nombre: input.nombre ?? "", cid: input.cid ?? "", proy: input.proy ?? "" }, candidates: cands });
    })().finally(() => inflight.delete(k));
    inflight.set(k, p);
  }
  const a = await p;
  if (a === "none") { checked.add(k); return input; }
  if (!a) return null;
  if ("other" in a) { memo[k] = { other: true }; persist(); return input; }
  memo[k] = { sot: a.same.sot, nombre: a.same.nombre }; persist();
  return { ...input, sot: a.same.sot, nombre: a.same.nombre || input.nombre };
}
