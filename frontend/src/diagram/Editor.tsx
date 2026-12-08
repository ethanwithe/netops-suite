import { ToolIcon } from "../components/ToolIcons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { iconSize, iconUrl, uploadIcon, useIcons } from "./icons";
import PropsPanel from "./Props";
import { fill, resolveDoc } from "./templates";
import { PAD_X } from "./fit";
import { autoSide, anchorPoint, resolveLines, snapAt, SIDES } from "./connect";
import type { Pt, Snap } from "./connect";
import { fontCss } from "./fonts";
import StyleBar from "./StyleBar";
import type { Fields } from "./templates";
import type { Cell, Dash, Doc, El, Head, ImgEl, LineEl, RectEl, Shape, TableEl, TextEl } from "./types";
import { bbox, isLine } from "./types";
import type { useUndo } from "./useUndo";

type Hist = ReturnType<typeof useUndo<Doc>>;
const PT = 1.2698;
const uid = () => "n" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const rad = (d: number) => (d * Math.PI) / 180;

type G =
  | { k: "move"; sx: number; sy: number; orig: Map<string, El>; moved: boolean }
  | { k: "resize"; id: string; hx: number; hy: number; sx: number; sy: number; orig: El; moved: boolean }
  | { k: "rotate"; id: string; cx: number; cy: number; orig: El; moved: boolean }
  | { k: "end"; id: string; which: 1 | 2; sx: number; sy: number; orig: LineEl; moved: boolean }
  | { k: "marquee"; sx: number; sy: number; add: boolean; base: string[] }
  | { k: "draw"; tool: Tool; sx: number; sy: number; id: string | null; a: Snap | null; moved: boolean; base?: Doc };

type Tool = "select" | "text" | "rect" | "round" | "ellipse" | "diamond" | "triangle" | "line" | "arrow" | "icon";
const SHAPE_TOOLS: Tool[] = ["rect", "round", "ellipse", "diamond", "triangle"];
const isLineTool = (t: Tool) => t === "line" || t === "arrow";
const TOOL_NAME: Record<string, string> = { text: "Texto", rect: "Rectángulo", round: "Rectángulo redondeado", ellipse: "Elipse", diamond: "Rombo", triangle: "Triángulo", line: "Línea", arrow: "Flecha", icon: "Icono" };
interface Defs {
  line: { stroke: string; strokeW: number; dash: Dash; head: Head; tail: Head };
  shape: { fill: string | null; stroke: string | null; strokeW: number; dash: Dash };
  text: { font: string; size: number; bold: boolean; italic: boolean; color: string; fill: string | null };
}
const DEFS: Defs = {
  line: { stroke: "#000000", strokeW: 3, dash: "", head: "none", tail: "none" },
  shape: { fill: null, stroke: "#4F81BD", strokeW: 2, dash: "" },
  text: { font: "Arial", size: 20, bold: true, italic: false, color: "#000000", fill: null },
};

function shift(e: El, dx: number, dy: number): El {
  return isLine(e) ? { ...e, x1: e.x1 + dx, y1: e.y1 + dy, x2: e.x2 + dx, y2: e.y2 + dy } : { ...e, x: e.x + dx, y: e.y + dy };
}

function label(e: El, icons: { id: string; name: string }[]): string {
  if (e.type === "text") return e.text.replace(/\s+/g, " ").trim().slice(0, 28) || "Texto";
  if (e.type === "image") return icons.find((i) => i.id === e.icon)?.name ?? "Icono";
  if (e.type === "rect") return e.text?.trim() ? e.text.slice(0, 28) : "Forma";
  if (e.type === "line") return "Línea";
  return "Tabla";
}

const dashCss = (d?: string) => (d === "dot" || d === "sysDot" ? "dotted" : d ? "dashed" : "solid");
const dashArray = (d: string | undefined, w: number) => {
  const m: Record<string, number[]> = { dash: [4, 3], lgDash: [8, 3], sysDash: [3, 1], dot: [1, 2], sysDot: [1, 2], dashDot: [4, 3, 1, 3] };
  return d && m[d] ? m[d].map((n) => n * Math.max(1, w)).join(" ") : undefined;
};

function TextLines({ text, size, lineH, spcBef, bold, italic, color, align, nowrap, family, font }: { font?: string; family?: string; text: string; size: number; lineH?: number | null; spcBef?: number; bold?: boolean; italic?: boolean; color?: string; align?: string; nowrap?: boolean }) {
  const f = size * PT;
  return (
    <div style={{ fontFamily: family ?? fontCss(font), fontSize: f, fontWeight: bold ? 700 : 400, fontStyle: italic ? "italic" : "normal", color, textAlign: align === "c" ? "center" : align === "r" ? "right" : align === "j" ? "justify" : "left", whiteSpace: nowrap ? "pre" : "pre-wrap", wordBreak: "break-word", lineHeight: lineH ? `${lineH}px` : `${f * 1.17}px` }}>
      {text.split("\n").map((ln, i) => <div key={i} style={{ marginTop: i > 0 ? spcBef || 0 : 0, minHeight: lineH || f * 1.17 }}>{ln || " "}</div>)}
    </div>
  );
}

function Marker({ id, kind, color }: { id: string; kind: string; color: string }) {
  if (!kind || kind === "none") return null;
  const path = kind === "oval" ? <circle cx="5" cy="5" r="4" fill={color} /> : kind === "diamond" ? <path d="M1 5L5 1L9 5L5 9Z" fill={color} /> : kind === "arrow" ? <path d="M1 1L9 5L1 9" fill="none" stroke={color} strokeWidth="1.6" /> : <path d="M0 0L10 5L0 10Z" fill={color} />;
  return <marker id={id} viewBox="0 0 10 10" refX={kind === "oval" || kind === "diamond" ? 5 : 9} refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse">{path}</marker>;
}

function ElView({ e, shown, icons }: { e: El; shown: El; icons: unknown }) {
  void icons;
  const common = { position: "absolute" as const, pointerEvents: "auto" as const };
  if (e.type === "line") {
    const l = e as LineEl;
    const hid = `mh-${l.id}`, tid = `mt-${l.id}`;
    return (
      <svg data-id={l.id} style={{ position: "absolute", left: 0, top: 0, width: 1920, height: 1080, overflow: "visible", pointerEvents: "none" }}>
        <defs><Marker id={hid} kind={l.head ?? "none"} color={l.stroke} /><Marker id={tid} kind={l.tail ?? "none"} color={l.stroke} /></defs>
        <line x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} stroke={l.stroke} strokeWidth={l.strokeW} strokeDasharray={dashArray(l.dash, l.strokeW)} markerStart={l.head && l.head !== "none" ? `url(#${hid})` : undefined} markerEnd={l.tail && l.tail !== "none" ? `url(#${tid})` : undefined} />
        <line data-id={l.id} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} stroke="transparent" strokeWidth={Math.max(16, l.strokeW + 10)} style={{ pointerEvents: "stroke" }} />
      </svg>
    );
  }
  const rot = (e as TextEl).rot ? { transform: `rotate(${(e as TextEl).rot}deg)` } : {};
  const box = { ...common, left: e.x, top: e.y, width: e.w, height: e.h, ...rot };
  if (e.type === "text") {
    const t = shown as TextEl;
    // Con color de fondo: la caja ya ajustada (fitText), con aire a los lados y el texto centrado en vertical, como en PPTX/PDF.
    const vAl = (v: string | undefined, dflt: string) => ((v ?? dflt) === "b" ? "flex-end" : (v ?? dflt) === "m" ? "center" : "flex-start");
    if (t.fill) return <div data-id={e.id} style={{ ...box, left: t.x, top: t.y, width: t.w, height: t.h, background: t.fill, boxSizing: "border-box", padding: `0 ${PAD_X}px`, display: "flex", alignItems: vAl(t.valign, "m") }}><div style={{ width: "100%" }}><TextLines {...t} /></div></div>;
    return <div data-id={e.id} style={{ ...box, background: "transparent", display: "flex", alignItems: vAl(t.valign, "t") }}><div style={{ width: "100%" }}><TextLines {...t} /></div></div>;
  }
  if (e.type === "rect") {
    const r = shown as RectEl;
    const shape: Shape = r.shape ?? "rect";
    const hasText = !!r.text?.trim();
    const sw = r.stroke && r.strokeW ? r.strokeW : 0;
    const vAl = r.valign === "b" ? "flex-end" : r.valign === "t" ? "flex-start" : "center";
    const txt = hasText ? <div style={{ width: "100%" }}><TextLines text={r.text!} size={r.size ?? 16} bold={r.bold} italic={r.italic} color={r.color ?? "#000"} align={r.align ?? "c"} font={r.font} /></div> : null;
    if (shape === "rect" && (r.fill || hasText)) {
      return <div data-id={e.id} style={{ ...box, boxSizing: "border-box", background: r.fill ?? "transparent", border: sw ? `${sw}px ${dashCss(r.dash)} ${r.stroke}` : "none", display: "flex", alignItems: vAl }}>{txt}</div>;
    }
    // Formas (elipse, rombo, triángulo, redondeado) y marcos sin relleno: se dibujan en SVG y, si no tienen relleno, solo se eligen por el borde.
    const w = e.w, h = e.h, o = sw / 2;
    const common = { fill: r.fill ?? "none", stroke: sw ? r.stroke! : "none", strokeWidth: sw, strokeDasharray: dashArray(r.dash, sw) };
    const hit = { fill: "none", stroke: "transparent", strokeWidth: Math.max(16, sw + 10), style: { pointerEvents: "stroke" as const } };
    const pts = shape === "diamond" ? `${w / 2},${o} ${w - o},${h / 2} ${w / 2},${h - o} ${o},${h / 2}` : `${w / 2},${o} ${w - o},${h - o} ${o},${h - o}`;
    const rr = shape === "round" ? Math.min(r.radius ?? Math.min(w, h) * 0.18, Math.min(w, h) / 2) : 0;
    const fp = r.fill ? { "data-id": e.id, style: { pointerEvents: "visiblePainted" as const } } : { style: { pointerEvents: "none" as const } };
    const body = shape === "ellipse" ? <ellipse cx={w / 2} cy={h / 2} rx={Math.max(0, w / 2 - o)} ry={Math.max(0, h / 2 - o)} {...common} {...fp} />
      : shape === "diamond" || shape === "triangle" ? <polygon points={pts} {...common} {...fp} />
      : <rect x={o} y={o} width={Math.max(0, w - sw)} height={Math.max(0, h - sw)} rx={rr} {...common} {...fp} />;
    const hitEl = shape === "ellipse" ? <ellipse cx={w / 2} cy={h / 2} rx={w / 2} ry={h / 2} data-id={e.id} {...hit} />
      : shape === "diamond" || shape === "triangle" ? <polygon points={pts} data-id={e.id} {...hit} />
      : <rect x={0} y={0} width={w} height={h} rx={rr} data-id={e.id} {...hit} />;
    return (
      <div style={{ ...box, pointerEvents: "none" }}>
        <svg width={w} height={h} style={{ position: "absolute", left: 0, top: 0, overflow: "visible", pointerEvents: "none" }}>{body}{!r.fill && hitEl}</svg>
        {hasText && <div data-id={e.id} style={{ position: "absolute", inset: 0, display: "flex", alignItems: vAl, pointerEvents: "auto", padding: shape === "diamond" || shape === "triangle" ? "0 22%" : shape === "ellipse" ? "0 8%" : 0, boxSizing: "border-box" }}>{txt}</div>}
      </div>
    );
  }
  if (e.type === "image") {
    const im = e as ImgEl;
    const sw = im.stroke && im.strokeW ? im.strokeW : 0;
    const fid = `tn-${im.id}`;
    return (
      <div data-id={e.id} style={{ ...box, boxSizing: "border-box", background: im.fill ?? "transparent", border: sw ? `${sw}px solid ${im.stroke}` : "none", borderRadius: im.radius || 0, padding: im.pad || 0, userSelect: "none" }}>
        {im.tint && <svg width="0" height="0" style={{ position: "absolute" }}><filter id={fid} colorInterpolationFilters="sRGB"><feFlood floodColor={im.tint} result="f" /><feComposite in="f" in2="SourceAlpha" operator="in" /></filter></svg>}
        <img src={iconUrl(im.icon)} alt="" draggable={false} style={{ width: "100%", height: "100%", objectFit: "fill", display: "block", pointerEvents: "none", transform: `scale(${im.flipX ? -1 : 1}, ${im.flipY ? -1 : 1})`, filter: im.tint ? `url(#${fid})` : undefined }} />
      </div>
    );
  }
  const t = shown as TableEl;
  return (
    <table data-id={e.id} style={{ ...box, tableLayout: "fixed", borderCollapse: "collapse", width: e.w, height: e.h }}>
      <colgroup>{t.cols.map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
      <tbody>
        {t.rows.map((row, r) => (
          <tr key={r} style={{ height: row.h }}>
            {row.cells.map((c: Cell, ci) => c.merged ? null : (
              <td key={ci} data-r={r} data-c={ci} colSpan={c.span || 1} style={{ border: "1px solid #fff", padding: 0, verticalAlign: c.valign === "t" ? "top" : c.valign === "b" ? "bottom" : "middle", overflow: "hidden", background: c.grad?.colors?.length ? `linear-gradient(${(c.grad.ang ?? 90) + 90}deg, ${c.grad.colors.join(",")})` : c.fill ?? "transparent" }}>
                <TextLines family={'Calibri, Carlito, "Liberation Sans", Arial, sans-serif'} text={c.text} size={c.size} bold={c.bold} italic={c.italic} color={c.color} align={c.align} />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function Editor({ doc, fields, hist }: { doc: Doc; fields: Fields; hist: Hist }) {
  const { icons } = useIcons();
  const shownDoc = useMemo(() => resolveDoc(doc, fields), [doc, fields]);
  const [sel, setSel] = useState<string[]>([]);
  const [selCell, setSelCell] = useState<{ r: number; c: number } | null>(null);
  const [editing, setEditing] = useState<{ id: string; r?: number; c?: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [tab, setTab] = useState<"iconos" | "capas">("iconos");
  const wide = typeof window !== "undefined" && window.innerWidth >= 1280;
  const [panelOpen, setPanelOpen] = useState(wide);          // panel lateral izquierdo (iconos / capas), como en Canva
  const [propsOpen, setPropsOpen] = useState(wide);          // panel de propiedades (derecha)
  const [menu, setMenu] = useState<{ name: "formas" | "organizar" | "tabla" | "alinear"; left: number; top: number } | null>(null);
  const [tblN, setTblN] = useState({ r: 3, c: 3 });
  const [q, setQ] = useState("");
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [fit, setFit] = useState(0.5);
  const [tool, setToolRaw] = useState<Tool>("select");
  const [pendingIcon, setPendingIcon] = useState<{ id: string; w: number; h: number } | null>(null);
  const [defs, setDefs] = useState<Defs>(DEFS);
  const [hover, setHover] = useState<Snap | null>(null);
  const toolRef = useRef(tool); toolRef.current = tool;
  const defsRef = useRef(defs); defsRef.current = defs;
  const pendingRef = useRef(pendingIcon); pendingRef.current = pendingIcon;
  const setTool = (t: Tool) => {
    setToolRaw(t); setHover(null);
    if (t === "line") setDefs((d) => ({ ...d, line: { ...d.line, head: "none", tail: "none" } }));
    if (t === "arrow") setDefs((d) => ({ ...d, line: { ...d.line, head: "none", tail: "triangle" } }));
    if (t !== "select") setEditing(null);
  };
  const wrap = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const g = useRef<G | null>(null);
  const clip = useRef<El[]>([]);
  const docRef = useRef(doc); docRef.current = doc;
  const selRef = useRef(sel); selRef.current = sel;
  const fileIn = useRef<HTMLInputElement>(null);
  const scale = fit * zoom;
  const scaleRef = useRef(scale); scaleRef.current = scale;

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setFit(Math.max(0.15, (el.clientWidth - 2) / doc.w)));
    ro.observe(el);
    setFit(Math.max(0.15, (el.clientWidth - 2) / doc.w));
    return () => ro.disconnect();
  }, [doc.w]);

  // Si el documento cambia por completo (otro cliente, otra plantilla), se limpia la selección.
  useEffect(() => { setSel((s) => s.filter((id) => doc.elements.some((e) => e.id === id))); }, [doc]);

  const els = doc.elements;
  const byId = (id: string) => els.find((e) => e.id === id);
  const setEls = (next: El[], mode: "commit" | "live" = "commit") => (mode === "commit" ? hist.commit : hist.live)({ ...docRef.current, elements: resolveLines(next) });
  const patchIds = (ids: string[], fn: (e: El) => El, mode: "commit" | "live" = "commit") => setEls(docRef.current.elements.map((e) => (ids.includes(e.id) && !e.locked ? fn(e) : e)), mode);
  const one = sel.length === 1 ? byId(sel[0]) ?? null : null;

  const toStage = (cx: number, cy: number) => {
    const r = stage.current!.getBoundingClientRect();
    return { x: (cx - r.left) / scaleRef.current, y: (cy - r.top) / scaleRef.current };
  };

  const add = (el: El) => { setEls([...docRef.current.elements, el]); setSel([el.id]); setSelCell(null); };
  /** Crea el elemento de la herramienta entre dos puntos (arrastre) o con tamaño normal si solo se hizo clic. */
  function makeEl(t: Tool, a: Pt, b: Pt, click: boolean, shiftKey: boolean, id: string, from: Snap | null, to: Snap | null): El | null {
    const d = defsRef.current;
    let x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
    if (t === "text") {
      if (click) { w = 400; h = 44; x = a.x - 200; y = a.y - 22; }
      return { id, type: "text", x, y, w: Math.max(40, w), h: Math.max(d.text.size * 1.7, h), text: "Texto", align: "l", ...d.text } as TextEl;
    }
    if (SHAPE_TOOLS.includes(t)) {
      if (click) { w = 240; h = t === "ellipse" || t === "round" || t === "rect" ? 140 : 200; x = a.x - w / 2; y = a.y - h / 2; }
      else if (shiftKey) { const m = Math.max(w, h); w = h = m; x = b.x < a.x ? a.x - m : a.x; y = b.y < a.y ? a.y - m : a.y; }
      return { id, type: "rect", shape: t as Shape, x, y, w: Math.max(8, w), h: Math.max(8, h), ...d.shape } as RectEl;
    }
    if (t === "icon" && pendingRef.current) {
      const ic = pendingRef.current;
      const k = click ? Math.min(1, 220 / Math.max(ic.w, ic.h)) : Math.max(w / ic.w, h / ic.h) || 1;
      const iw = Math.max(24, Math.round(ic.w * k)), ih = Math.max(24, Math.round(ic.h * k));
      const cx = click ? a.x - iw / 2 : (b.x < a.x ? a.x - iw : a.x), cy = click ? a.y - ih / 2 : (b.y < a.y ? a.y - ih : a.y);
      return { id, type: "image", x: Math.round(cx), y: Math.round(cy), w: iw, h: ih, icon: ic.id };
    }
    if (isLineTool(t)) {
      let ex = click ? a.x + 300 : b.x, ey = click ? a.y : b.y;
      if (!click && shiftKey && !to) { const ang = Math.round(Math.atan2(ey - a.y, ex - a.x) / (Math.PI / 12)) * (Math.PI / 12), len = Math.hypot(ex - a.x, ey - a.y); ex = a.x + len * Math.cos(ang); ey = a.y + len * Math.sin(ang); }
      return { id, type: "line", x1: a.x, y1: a.y, x2: to ? to.pt.x : ex, y2: to ? to.pt.y : ey, ...d.line, a: from ? { id: from.id, side: from.side } : undefined, b: to ? { id: to.id, side: to.side } : undefined } as LineEl;
    }
    return null;
  }
  async function armIcon(id: string) {
    const s = await iconSize(id);
    setPendingIcon({ id, w: s.w, h: s.h }); setToolRaw("icon"); setHover(null);
  }
  async function addIcon(id: string, at?: { x: number; y: number }) {
    const s = await iconSize(id);
    const k = Math.min(1, 220 / Math.max(s.w, s.h)) || 1;
    const w = Math.max(24, Math.round(s.w * k)), h = Math.max(24, Math.round(s.h * k));
    const cx = at?.x ?? doc.w / 2, cy = at?.y ?? doc.h / 2;
    add({ id: uid(), type: "image", x: Math.round(cx - w / 2), y: Math.round(cy - h / 2), w, h, icon: id });
  }
  async function upload(f: File | undefined) {
    if (!f) return;
    try { const ic = await uploadIcon(f); await armIcon(ic.id); } catch { alert("No se pudo subir el icono (PNG, JPG, WEBP o GIF, máximo 4 MB)."); }
  }

  const remove = () => { if (sel.length) { setEls(els.filter((e) => !sel.includes(e.id) || e.locked)); setSel([]); setSelCell(null); } };
  const duplicate = () => {
    const copies = els.filter((e) => sel.includes(e.id)).map((e) => ({ ...shift(e, 24, 24), id: uid(), locked: false }));
    if (copies.length) { setEls([...els, ...copies]); setSel(copies.map((c) => c.id)); }
  };
  const order = (how: "front" | "back" | "up" | "down") => {
    const ids = sel; if (!ids.length) return;
    const picked = els.filter((e) => ids.includes(e.id)), rest = els.filter((e) => !ids.includes(e.id));
    if (how === "front") return setEls([...rest, ...picked]);
    if (how === "back") return setEls([...picked, ...rest]);
    const arr = [...els];
    const idx = arr.map((e, i) => (ids.includes(e.id) ? i : -1)).filter((i) => i >= 0);
    if (how === "up") for (const i of [...idx].reverse()) { if (i < arr.length - 1 && !ids.includes(arr[i + 1].id)) [arr[i], arr[i + 1]] = [arr[i + 1], arr[i]]; }
    else for (const i of idx) { if (i > 0 && !ids.includes(arr[i - 1].id)) [arr[i], arr[i - 1]] = [arr[i - 1], arr[i]]; }
    setEls(arr);
  };

  // ---------- alinear, distribuir y unir ----------
  const align = (how: "l" | "c" | "r" | "t" | "m" | "b" | "dh" | "dv") => {
    const list = els.filter((e) => sel.includes(e.id) && !e.locked && e.type !== "line");
    if (list.length < 2) return;
    const bs = list.map((e) => ({ e, b: bbox(e) }));
    const minX = Math.min(...bs.map(({ b }) => b.x)), maxX = Math.max(...bs.map(({ b }) => b.x + b.w));
    const minY = Math.min(...bs.map(({ b }) => b.y)), maxY = Math.max(...bs.map(({ b }) => b.y + b.h));
    const to = new Map<string, Pt>();
    if (how === "dh" || how === "dv") {
      if (list.length < 3) return;
      const horiz = how === "dh";
      const sorted = [...bs].sort((p, q) => (horiz ? p.b.x - q.b.x : p.b.y - q.b.y));
      const total = sorted.reduce((a, { b }) => a + (horiz ? b.w : b.h), 0);
      const gap = ((horiz ? maxX - minX : maxY - minY) - total) / (sorted.length - 1);
      let cur = horiz ? minX : minY;
      for (const { e, b } of sorted) { to.set(e.id, horiz ? { x: cur - b.x, y: 0 } : { x: 0, y: cur - b.y }); cur += (horiz ? b.w : b.h) + gap; }
    } else {
      for (const { e, b } of bs) {
        to.set(e.id, {
          x: how === "l" ? minX - b.x : how === "r" ? maxX - (b.x + b.w) : how === "c" ? (minX + maxX) / 2 - (b.x + b.w / 2) : 0,
          y: how === "t" ? minY - b.y : how === "b" ? maxY - (b.y + b.h) : how === "m" ? (minY + maxY) / 2 - (b.y + b.h / 2) : 0,
        });
      }
    }
    patchIds([...to.keys()], (e) => { const d = to.get(e.id)!; return shift(e, d.x, d.y); });
  };
  /** Une dos elementos elegidos con una línea o flecha que los sigue cuando se mueven. */
  const connect = (arrow: boolean) => {
    const two = sel.map(byId).filter((e): e is Exclude<El, LineEl> => !!e && e.type !== "line");
    if (two.length !== 2) return;
    const d = defsRef.current.line;
    add({ id: uid(), type: "line", x1: 0, y1: 0, x2: 0, y2: 0, ...d, head: arrow ? d.head : "none", tail: arrow ? (d.tail === "none" ? "triangle" : d.tail) : "none", a: { id: two[0].id, side: "auto" }, b: { id: two[1].id, side: "auto" } });
  };
  /** Estilo de línea / forma / texto: cambia lo elegido y queda como estilo para lo que se dibuje después. */
  const styleKind: "line" | "shape" | "text" | null = (() => {
    const picked = sel.map(byId).filter(Boolean) as El[];
    if (tool !== "select") return isLineTool(tool) ? "line" : SHAPE_TOOLS.includes(tool) ? "shape" : tool === "text" ? "text" : null;
    if (picked.length && picked.every((e) => e.type === "line")) return "line";
    if (picked.length && picked.every((e) => e.type === "rect")) return "shape";
    if (picked.length && picked.every((e) => e.type === "text")) return "text";
    return null;
  })();
  const styleVals = (): Record<string, unknown> => {
    if (!styleKind) return {};
    const first = tool === "select" ? sel.map(byId).find((e) => e?.type === (styleKind === "shape" ? "rect" : styleKind)) : undefined;
    return { ...defs[styleKind], ...(first ? (first as unknown as Record<string, unknown>) : {}) };
  };
  const applyStyle = (patch: Record<string, unknown>) => {
    if (!styleKind) return;
    setDefs((d) => ({ ...d, [styleKind]: { ...d[styleKind], ...patch } }));
    if (tool === "select") {
      const type = styleKind === "shape" ? "rect" : styleKind;
      patchIds(sel.filter((id) => byId(id)?.type === type), (e) => ({ ...e, ...patch } as El));
    }
  };

  // ---------- teclado ----------
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const t = ev.target as HTMLElement;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      const mod = ev.ctrlKey || ev.metaKey;
      const k = ev.key.toLowerCase();
      if (mod && k === "z") { ev.preventDefault(); ev.shiftKey ? hist.redo() : hist.undo(); }
      else if (mod && k === "y") { ev.preventDefault(); hist.redo(); }
      else if (mod && k === "a") { ev.preventDefault(); setSel(docRef.current.elements.map((e) => e.id)); }
      else if (mod && k === "d") { ev.preventDefault(); duplicate(); }
      else if (mod && k === "c") { clip.current = docRef.current.elements.filter((e) => selRef.current.includes(e.id)); }
      else if (mod && k === "v") {
        if (!clip.current.length) return;
        ev.preventDefault();
        const copies = clip.current.map((e) => ({ ...shift(e, 24, 24), id: uid() }));
        clip.current = copies.map((c) => ({ ...c }));
        hist.commit({ ...docRef.current, elements: [...docRef.current.elements, ...copies] }); setSel(copies.map((c) => c.id));
      }
      else if (k === "delete" || k === "backspace") { if (selRef.current.length) { ev.preventDefault(); remove(); } }
      else if (k === "escape") { if (toolRef.current !== "select") setToolRaw("select"); else { setSel([]); setSelCell(null); } setHover(null); }
      else if (!mod && !ev.altKey && k === "v") setTool("select");
      else if (!mod && !ev.altKey && k === "t") setTool("text");
      else if (!mod && !ev.altKey && k === "r") setTool("rect");
      else if (!mod && !ev.altKey && k === "o") setTool("ellipse");
      else if (!mod && !ev.altKey && k === "l") setTool("line");
      else if (!mod && !ev.altKey && k === "a") setTool("arrow");
      else if (k.startsWith("arrow") && selRef.current.length) {
        ev.preventDefault();
        const s = ev.shiftKey ? 10 : 1;
        const dx = k === "arrowleft" ? -s : k === "arrowright" ? s : 0, dy = k === "arrowup" ? -s : k === "arrowdown" ? s : 0;
        patchIds(selRef.current, (e) => shift(e, dx, dy));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }); // se vuelve a enlazar en cada render para ver siempre el documento actual

  // ---------- ratón ----------
  function onDown(ev: React.PointerEvent) {
    if (editing || ev.button !== 0) return;
    const t = ev.target as Element;
    const p = toStage(ev.clientX, ev.clientY);
    const handle = t.closest("[data-handle]")?.getAttribute("data-handle");
    const id = t.closest("[data-id]")?.getAttribute("data-id") ?? null;
    (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);

    // Herramienta elegida (texto, forma, línea, icono…): lo que se hace en el lienzo lo dibuja o lo coloca
    if (toolRef.current !== "select" && !handle) {
      let sx = p.x, sy = p.y, from: Snap | null = null;
      if (isLineTool(toolRef.current)) { from = snapAt(docRef.current.elements, p, 18 / scaleRef.current); if (from) { sx = from.pt.x; sy = from.pt.y; } }
      g.current = { k: "draw", tool: toolRef.current, sx, sy, id: null, a: from, moved: false };
      return;
    }

    if (handle && one) {
      if (handle === "rot") { const b = bbox(one); g.current = { k: "rotate", id: one.id, cx: b.x + b.w / 2, cy: b.y + b.h / 2, orig: one, moved: false }; }
      else if (handle === "p1" || handle === "p2") g.current = { k: "end", id: one.id, which: handle === "p1" ? 1 : 2, sx: p.x, sy: p.y, orig: one as LineEl, moved: false };
      else { const [hx, hy] = handle.split(",").map(Number); g.current = { k: "resize", id: one.id, hx, hy, sx: p.x, sy: p.y, orig: one, moved: false }; }
      return;
    }
    if (id) {
      const el = byId(id);
      if (!el) return;
      const td = t.closest("td");
      if (el.type === "table" && td) setSelCell({ r: Number(td.getAttribute("data-r")), c: Number(td.getAttribute("data-c")) }); else setSelCell(null);
      let ids = sel;
      if (ev.shiftKey) ids = sel.includes(id) ? sel.filter((s) => s !== id) : [...sel, id];
      else if (!sel.includes(id)) ids = [id];
      setSel(ids);
      if (!el.locked && ids.includes(id)) g.current = { k: "move", sx: p.x, sy: p.y, orig: new Map(els.filter((e) => ids.includes(e.id)).map((e) => [e.id, e])), moved: false };
      return;
    }
    setSelCell(null);
    g.current = { k: "marquee", sx: p.x, sy: p.y, add: ev.shiftKey, base: ev.shiftKey ? sel : [] };
    if (!ev.shiftKey) setSel([]);
  }

  function onMove(ev: React.PointerEvent) {
    const s = g.current;
    const p = toStage(ev.clientX, ev.clientY);
    if (!s) {
      // con línea/flecha elegida: se muestran los puntos de unión del elemento que está debajo del cursor
      if (isLineTool(toolRef.current)) setHover(snapAt(docRef.current.elements, p, 18 / scaleRef.current));
      return;
    }
    if (s.k === "draw") {
      const to = isLineTool(s.tool) ? snapAt(docRef.current.elements, p, 18 / scaleRef.current, s.a ? [] : []) : null;
      if (isLineTool(s.tool)) setHover(to);
      if (!s.moved) {
        if (Math.hypot(p.x - s.sx, p.y - s.sy) * scaleRef.current < 4) return;
        s.moved = true; s.id = uid(); s.base = docRef.current; hist.begin();
        setSel([s.id]);
      }
      const el = makeEl(s.tool, { x: s.sx, y: s.sy }, p, false, ev.shiftKey, s.id!, s.a, to);
      if (el && s.base) hist.live({ ...s.base, elements: resolveLines([...s.base.elements, el]) });
      return;
    }
    if (s.k === "marquee") {
      const r = { x: Math.min(s.sx, p.x), y: Math.min(s.sy, p.y), w: Math.abs(p.x - s.sx), h: Math.abs(p.y - s.sy) };
      setMarquee(r);
      const hit = docRef.current.elements.filter((e) => { const b = bbox(e); return b.x < r.x + r.w && b.x + b.w > r.x && b.y < r.y + r.h && b.y + b.h > r.y; }).map((e) => e.id);
      setSel([...new Set([...s.base, ...hit])]);
      return;
    }
    const dx = p.x - ("sx" in s ? s.sx : 0), dy = p.y - ("sy" in s ? s.sy : 0);
    if (!s.moved) {
      if (s.k !== "rotate" && Math.hypot(dx, dy) * scaleRef.current < 3) return;
      s.moved = true; hist.begin();
    }
    const live = (fn: (e: El) => El, ids: string[]) => patchIds(ids, fn, "live");
    if (s.k === "move") {
      const moving = new Set(s.orig.keys());
      live((e) => {
        const o = s.orig.get(e.id) ?? e;
        const m = shift(o, dx, dy);
        // una línea pegada a algo que NO se mueve con ella se despega; si se mueven juntos, sigue unida
        if (m.type === "line" && (m.a || m.b)) return { ...m, a: m.a && moving.has(m.a.id) ? m.a : undefined, b: m.b && moving.has(m.b.id) ? m.b : undefined };
        return m;
      }, [...s.orig.keys()]);
    } else if (s.k === "end") {
      const px = (s.which === 1 ? s.orig.x1 : s.orig.x2) + dx, py = (s.which === 1 ? s.orig.y1 : s.orig.y2) + dy;
      const sn = snapAt(docRef.current.elements, { x: px, y: py }, 18 / scaleRef.current);
      setHover(sn);
      const bind = sn ? { id: sn.id, side: sn.side } : undefined;
      const X = sn ? sn.pt.x : px, Y = sn ? sn.pt.y : py;
      live(() => (s.which === 1 ? { ...s.orig, x1: X, y1: Y, a: bind } : { ...s.orig, x2: X, y2: Y, b: bind }), [s.id]);
    } else if (s.k === "rotate") {
      let a = (Math.atan2(p.y - s.cy, p.x - s.cx) * 180) / Math.PI + 90;
      if (ev.shiftKey) a = Math.round(a / 15) * 15;
      live((e) => ({ ...e, rot: Math.round(((a % 360) + 360) % 360) } as El), [s.id]);
    } else if (s.k === "resize") {
      const o = s.orig as Exclude<El, LineEl>;
      const r = rad(o.type === "table" ? 0 : (o as TextEl).rot ?? 0);
      const ldx = dx * Math.cos(-r) - dy * Math.sin(-r), ldy = dx * Math.sin(-r) + dy * Math.cos(-r);
      let w = o.w + s.hx * ldx, h = o.h + s.hy * ldy;
      if (o.type === "image" && s.hx !== 0 && s.hy !== 0) { const k = Math.max(w / o.w, h / o.h); w = o.w * k; h = o.h * k; }
      w = Math.max(8, w); h = Math.max(8, h);
      const lcx = (s.hx * (w - o.w)) / 2, lcy = (s.hy * (h - o.h)) / 2;
      const cx = o.x + o.w / 2 + lcx * Math.cos(r) - lcy * Math.sin(r), cy = o.y + o.h / 2 + lcx * Math.sin(r) + lcy * Math.cos(r);
      live((e) => {
        const base = { ...(e as typeof o), x: cx - w / 2, y: cy - h / 2, w, h };
        if (o.type === "table") { const kx = w / o.w, ky = h / o.h; return { ...base, cols: o.cols.map((c) => c * kx), rows: o.rows.map((rw) => ({ ...rw, h: rw.h * ky })) } as El; }
        return base as El;
      }, [s.id]);
    }
  }
  function onUp(ev?: React.PointerEvent) {
    const s = g.current;
    g.current = null; setMarquee(null);
    if (s?.k === "end") setHover(null);
    if (s?.k !== "draw") return;
    setHover(null);
    let id = s.id;
    if (!s.moved) {
      // clic sin arrastrar: se coloca con el tamaño normal, centrado donde se hizo clic
      id = uid();
      const el = makeEl(s.tool, { x: s.sx, y: s.sy }, { x: s.sx, y: s.sy }, true, false, id, s.a, null);
      if (el) add(el);
    } else if (id) {
      // arrastre muy corto de una línea: no queda una línea diminuta
      const el = docRef.current.elements.find((e) => e.id === id);
      if (el && el.type === "line" && Math.hypot(el.x2 - el.x1, el.y2 - el.y1) < 8) { hist.undo(); id = null; }
    }
    void ev;
    const t = s.tool;
    setToolRaw("select");
    if (id && t === "text") setEditing({ id });
  }

  function onDbl(ev: React.MouseEvent) {
    const t = ev.target as Element;
    const id = t.closest("[data-id]")?.getAttribute("data-id");
    const el = id ? byId(id) : null;
    if (!el || el.locked) return;
    if (el.type === "text" || el.type === "rect") setEditing({ id: el.id });
    else if (el.type === "table") { const td = t.closest("td"); if (td) setEditing({ id: el.id, r: Number(td.getAttribute("data-r")), c: Number(td.getAttribute("data-c")) }); }
  }

  function commitEdit(value: string) {
    if (!editing) return;
    const e = byId(editing.id);
    setEditing(null);
    if (!e) return;
    if (e.type === "text" || e.type === "rect") {
      if (value !== fill(e.text ?? "", fields)) patchIds([e.id], (x) => ({ ...x, text: value } as El));
    } else if (e.type === "table" && editing.r !== undefined && editing.c !== undefined) {
      const cell = e.rows[editing.r]?.cells[editing.c];
      if (cell && value !== fill(cell.text, fields)) patchIds([e.id], (x) => ({ ...(x as TableEl), rows: (x as TableEl).rows.map((row, r) => (r !== editing.r ? row : { ...row, cells: row.cells.map((c, ci) => (ci === editing.c ? { ...c, text: value } : c)) })) }));
    }
  }

  function onDrop(ev: React.DragEvent) {
    ev.preventDefault();
    const id = ev.dataTransfer.getData("text/icon-id");
    if (id) { const p = toStage(ev.clientX, ev.clientY); void addIcon(id, p); }
  }

  // ---------- vista ----------
  const handles = () => {
    if (!one) return null;
    const hs = 12 / scale;
    if (one.type === "line") {
      return [[1, one.x1, one.y1], [2, one.x2, one.y2]].map(([n, x, y]) => (
        <div key={n} data-handle={`p${n}`} style={{ position: "absolute", left: x - hs / 2, top: y - hs / 2, width: hs, height: hs, borderRadius: "50%", background: "#fff", border: `${2 / scale}px solid #0a84ff`, cursor: "move", pointerEvents: "auto" }} />
      ));
    }
    const o = one as Exclude<El, LineEl>;
    const rot = (o as TextEl).rot ?? 0;
    const pts: [number, number][] = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
    const cur = ["nwse", "ns", "nesw", "ew", "ew", "nesw", "ns", "nwse"];
    return (
      <div style={{ position: "absolute", left: o.x, top: o.y, width: o.w, height: o.h, transform: `rotate(${rot}deg)`, outline: `${1.5 / scale}px solid #0a84ff`, pointerEvents: "none" }}>
        {pts.map(([hx, hy], i) => (
          <div key={i} data-handle={`${hx},${hy}`} style={{ position: "absolute", left: `calc(${(hx + 1) * 50}% - ${hs / 2}px)`, top: `calc(${(hy + 1) * 50}% - ${hs / 2}px)`, width: hs, height: hs, background: "#fff", border: `${2 / scale}px solid #0a84ff`, borderRadius: 2 / scale, cursor: `${cur[i]}-resize`, pointerEvents: "auto" }} />
        ))}
        <div data-handle="rot" style={{ position: "absolute", left: `calc(50% - ${hs / 2}px)`, top: -34 / scale - hs / 2, width: hs, height: hs, borderRadius: "50%", background: "#0a84ff", cursor: "grab", pointerEvents: "auto" }} />
        <div style={{ position: "absolute", left: "50%", top: -34 / scale, width: 1 / scale, height: 34 / scale, background: "#0a84ff" }} />
      </div>
    );
  };

  const editBox = () => {
    if (!editing) return null;
    const e = byId(editing.id), se = shownDoc.elements.find((x) => x.id === editing.id);
    if (!e || !se) return null;
    let x = 0, y = 0, w = 0, h = 0, size = 12, value = "", bold = false, italic = false, color = "#000", align = "l", rot = 0;
    if (e.type === "text" || e.type === "rect") {
      const s = se as TextEl; x = e.x; y = e.y; w = e.w; h = e.h; size = s.size ?? 16; value = s.text ?? ""; bold = !!s.bold; italic = !!s.italic; color = s.color ?? "#000"; align = s.align ?? (e.type === "rect" ? "c" : "l"); rot = (e as TextEl).rot ?? 0;
    } else if (e.type === "table" && editing.r !== undefined && editing.c !== undefined) {
      const t = se as TableEl; const cell = t.rows[editing.r].cells[editing.c];
      x = e.x + e.cols.slice(0, editing.c).reduce((a, b) => a + b, 0); y = e.y + e.rows.slice(0, editing.r).reduce((a, r) => a + r.h, 0);
      w = e.cols.slice(editing.c, editing.c + (cell.span || 1)).reduce((a, b) => a + b, 0); h = e.rows[editing.r].h;
      size = cell.size; value = cell.text; bold = cell.bold; italic = cell.italic; color = cell.color; align = cell.align;
    } else return null;
    return (
      <textarea autoFocus defaultValue={value} onFocus={(ev) => ev.currentTarget.select()} onBlur={(ev) => commitEdit(ev.currentTarget.value)}
        onKeyDown={(ev) => { if (ev.key === "Escape") { ev.preventDefault(); setEditing(null); } if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) ev.currentTarget.blur(); }}
        onPointerDown={(ev) => ev.stopPropagation()}
        style={{ position: "absolute", left: x - 2, top: y - 2, width: w + 4, minHeight: h + 4, padding: 2, boxSizing: "border-box", resize: "none", fontFamily: "Arial, Helvetica, sans-serif", fontSize: size * PT, lineHeight: 1.17, fontWeight: bold ? 700 : 400, fontStyle: italic ? "italic" : "normal", color, textAlign: align === "c" ? "center" : align === "r" ? "right" : align === "j" ? "justify" : "left", background: "rgba(255,255,255,.92)", outline: `${2 / scale}px solid #0a84ff`, border: 0, transform: `rotate(${rot}deg)`, zIndex: 50 }} />
    );
  };

  const q2 = q.trim().toLowerCase();
  const cats = [...new Set(icons.map((i) => i.categoria))];

  // ---------- opciones tipo PowerPoint ----------
  const copy = () => { clip.current = docRef.current.elements.filter((e) => selRef.current.includes(e.id)); };
  const paste = () => {
    if (!clip.current.length) return;
    const copies = clip.current.map((e) => ({ ...shift(e, 24, 24), id: uid() }));
    clip.current = copies.map((c) => ({ ...c }));
    hist.commit({ ...docRef.current, elements: [...docRef.current.elements, ...copies] }); setSel(copies.map((c) => c.id));
  };
  const rotate90 = () => patchIds(sel.filter((id) => byId(id)?.type !== "line"), (e) => ({ ...e, rot: (((e as TextEl).rot ?? 0) + 90) % 360 } as El));
  const toggleLock = () => { const on = sel.some((id) => !byId(id)?.locked); setEls(els.map((e) => (sel.includes(e.id) ? { ...e, locked: on } : e))); };
  const addTable = (nr: number, nc: number) => {
    const R = Math.min(12, Math.max(1, nr)), C = Math.min(8, Math.max(1, nc));
    const cell = (head: boolean): Cell => ({ text: "", align: "c", valign: "m", size: 14, bold: head, italic: false, color: head ? "#FFFFFF" : "#000000", fill: head ? "#4F81BD" : null, span: 1, merged: false });
    const cw = Math.min(220, Math.floor(900 / C)), rh = 46;
    const w = cw * C, h = rh * R;
    const t: TableEl = { id: uid(), type: "table", x: Math.round((doc.w - w) / 2), y: Math.round((doc.h - h) / 2), w, h, cols: Array(C).fill(cw), rows: Array.from({ length: R }, (_, r) => ({ h: rh, cells: Array.from({ length: C }, () => cell(r === 0)) })) };
    setEls([...els, t]); setSel([t.id]); setTool("select"); setMenu(null);
  };
  const open = (name: "formas" | "organizar" | "tabla" | "alinear", ev: React.MouseEvent<HTMLElement>) => {
    if (menu?.name === name) { setMenu(null); return; }
    const r = ev.currentTarget.getBoundingClientRect();
    setMenu({ name, left: Math.max(8, Math.min(r.left, window.innerWidth - 268)), top: r.bottom + 6 });
  };
  const ib = (on = false) => `grid h-9 w-9 shrink-0 place-items-center rounded-lg text-slate-700 transition-colors disabled:opacity-35 dark:text-slate-200 ${on ? "!bg-brand-600 !text-white" : "hover:bg-slate-200/80 dark:hover:bg-slate-700/60"}`;
  const sep = <span className="mx-0.5 h-6 w-px shrink-0 bg-slate-300 dark:bg-slate-600" />;
  const mi = "flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-slate-800 hover:bg-slate-100 disabled:opacity-35 dark:text-slate-100 dark:hover:bg-slate-800";
  const shapeNow = SHAPE_TOOLS.includes(tool) ? tool : "rect";
  const railBtn = (id: "iconos" | "capas", label: string, icon: string) => (
    <button type="button" title={label} aria-label={label} onClick={() => { if (panelOpen && tab === id) setPanelOpen(false); else { setTab(id); setPanelOpen(true); } }}
      className={`flex w-full flex-col items-center gap-0.5 rounded-lg px-1 py-2 text-[10px] font-medium transition-colors ${panelOpen && tab === id ? "bg-brand-600 text-white" : "text-slate-600 hover:bg-slate-200/80 dark:text-slate-300 dark:hover:bg-slate-700/60"}`}>
      <ToolIcon name={icon} />{label}
    </button>
  );

  const iconsPanel = (
    <div className="space-y-3">
      <input className="input text-sm" placeholder="Buscar icono…" value={q} onChange={(e) => setQ(e.target.value)} />
      <button className="btn-secondary w-full text-xs" onClick={() => fileIn.current?.click()}>+ Subir mi icono</button>
      {cats.map((c) => {
        const list = icons.filter((i) => i.categoria === c && (!q2 || i.name.toLowerCase().includes(q2)));
        if (!list.length) return null;
        return (
          <div key={c}>
            <p className="mb-1 text-[11px] font-semibold text-slate-500">{c}</p>
            <div className="grid grid-cols-3 gap-1.5">
              {list.map((i) => (
                <button key={i.id} type="button" title={`${i.name}: clic para elegirlo y luego clic o arrastre en el lienzo (doble clic lo pone al centro)`} draggable onDragStart={(e) => e.dataTransfer.setData("text/icon-id", i.id)} onClick={() => void armIcon(i.id)} onDoubleClick={() => void addIcon(i.id)} className={`flex h-14 items-center justify-center rounded-lg p-1 hover:bg-slate-200/80 ${tool === "icon" && pendingIcon?.id === i.id ? "bg-brand-500/20 ring-2 ring-brand-500" : "bg-slate-100/70 dark:bg-slate-800/60"}`}>
                  <img loading="lazy" decoding="async" src={iconUrl(i.id)} alt={i.name} className="max-h-full max-w-full object-contain" draggable={false} />
                </button>
              ))}
            </div>
          </div>
        );
      })}
      {icons.length === 0 && <p className="text-xs text-slate-500">Cargando iconos…</p>}
    </div>
  );
  const layersPanel = (
    <ul className="space-y-0.5">
      {els.length === 0 && <li className="text-xs text-slate-500">Todavía no hay elementos.</li>}
      {[...els].reverse().map((e) => (
        <li key={e.id} className={`flex items-center gap-1 rounded-md px-1.5 py-1 text-xs ${sel.includes(e.id) ? "bg-brand-500/15 font-semibold" : "hover:bg-slate-100 dark:hover:bg-slate-800"}`}>
          <button className="min-w-0 flex-1 truncate text-left" onClick={(ev) => setSel(ev.shiftKey ? [...new Set([...sel, e.id])] : [e.id])}>{label(e, icons)}</button>
          <button className="text-slate-400 hover:text-slate-700" title={e.locked ? "Desbloquear" : "Bloquear"} onClick={() => setEls(els.map((x) => (x.id === e.id ? { ...x, locked: !x.locked } : x)))}>{e.locked ? "🔒" : "🔓"}</button>
        </li>
      ))}
    </ul>
  );
  const propsPanel = sel.length > 1 ? (
    <div className="space-y-2">
      <p className="text-xs text-slate-500">Arrástralos juntos, duplícalos o elimínalos. Elige uno solo para editar sus detalles.</p>
      <p className="text-[11px] font-semibold text-slate-600">Alinear</p>
      <div className="grid grid-cols-3 gap-1">
        {([["l", "Izquierda"], ["c", "Centro"], ["r", "Derecha"], ["t", "Arriba"], ["m", "Medio"], ["b", "Abajo"]] as const).map(([k, n]) => <button key={k} className="btn-secondary px-1 py-1 text-[11px]" onClick={() => align(k)}>{n}</button>)}
      </div>
      <div className="grid grid-cols-2 gap-1">
        <button className="btn-secondary px-1 py-1 text-[11px]" disabled={sel.length < 3} onClick={() => align("dh")}>Repartir ↔</button>
        <button className="btn-secondary px-1 py-1 text-[11px]" disabled={sel.length < 3} onClick={() => align("dv")}>Repartir ↕</button>
      </div>
      {sel.length === 2 && (
        <>
          <p className="text-[11px] font-semibold text-slate-600">Unir los dos</p>
          <div className="grid grid-cols-2 gap-1">
            <button className="btn-secondary px-1 py-1 text-[11px]" onClick={() => connect(false)}>Con línea</button>
            <button className="btn-secondary px-1 py-1 text-[11px]" onClick={() => connect(true)}>Con flecha</button>
          </div>
        </>
      )}
    </div>
  ) : (
    <PropsPanel el={one} selCell={selCell} setSelCell={setSelCell}
      p={(patch) => one && patchIds([one.id], (e) => ({ ...e, ...patch } as El))}
      onReplaceIcon={(id) => one && patchIds([one.id], (e) => ({ ...e, icon: id } as El))} />
  );

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <input ref={fileIn} type="file" accept="image/*" className="hidden" onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ""; }} />

      {/* Barra superior (como Canva / PowerPoint): una sola fila, se desliza de lado en pantallas pequeñas */}
      <div className="card flex items-center gap-0.5 overflow-x-auto !p-1.5 [scrollbar-width:none]" role="toolbar" aria-label="Herramientas de la gráfica">
        <button className={ib(tool === "select")} onClick={() => setTool("select")} title="Seleccionar (V)" aria-label="Seleccionar"><ToolIcon name="select" /></button>
        <button className={ib(tool === "text")} onClick={() => setTool("text")} title="Texto: clic o arrastra en el lienzo (T)" aria-label="Texto"><ToolIcon name="text" /></button>
        <button className={ib(SHAPE_TOOLS.includes(tool))} onClick={(e) => open("formas", e)} title="Formas" aria-label="Formas" aria-haspopup="menu"><ToolIcon name={shapeNow} /></button>
        <button className={ib(tool === "line")} onClick={() => setTool("line")} title="Línea: si empiezas o terminas sobre un icono se une a él (L)" aria-label="Línea"><ToolIcon name="line" /></button>
        <button className={ib(tool === "arrow")} onClick={() => setTool("arrow")} title="Flecha: si empiezas o terminas sobre un icono se une a él (A)" aria-label="Flecha"><ToolIcon name="arrow" /></button>
        <button className={ib(false)} onClick={(e) => open("tabla", e)} title="Insertar tabla" aria-label="Insertar tabla" aria-haspopup="menu"><ToolIcon name="table" /></button>
        <button className={ib(false)} onClick={() => fileIn.current?.click()} title="Subir mi icono o imagen" aria-label="Subir imagen"><ToolIcon name="image" /></button>
        <button className={ib(false)} onClick={() => connect(true)} disabled={sel.length !== 2} title="Unir los 2 elementos elegidos con una flecha" aria-label="Unir con flecha"><ToolIcon name="connect" /></button>
        {sep}
        <button className={ib()} onClick={hist.undo} disabled={!hist.canUndo} title="Deshacer (Ctrl+Z)" aria-label="Deshacer"><ToolIcon name="undo" /></button>
        <button className={ib()} onClick={hist.redo} disabled={!hist.canRedo} title="Rehacer (Ctrl+Y)" aria-label="Rehacer"><ToolIcon name="redo" /></button>
        {sep}
        <button className={ib()} onClick={copy} disabled={!sel.length} title="Copiar (Ctrl+C)" aria-label="Copiar"><ToolIcon name="copy" /></button>
        <button className={ib()} onClick={paste} title="Pegar (Ctrl+V)" aria-label="Pegar"><ToolIcon name="paste" /></button>
        <button className={ib()} onClick={duplicate} disabled={!sel.length} title="Duplicar (Ctrl+D)" aria-label="Duplicar"><ToolIcon name="plus" /></button>
        <button className={ib()} onClick={rotate90} disabled={!sel.length} title="Girar 90°" aria-label="Girar 90°"><ToolIcon name="rotate" /></button>
        <button className={ib(menu?.name === "organizar")} onClick={(e) => open("organizar", e)} disabled={!sel.length} title="Organizar: orden, alinear, bloquear" aria-label="Organizar" aria-haspopup="menu"><ToolIcon name="order" /></button>
        <button className={`${ib()} hover:!bg-red-100 hover:!text-red-600`} onClick={remove} disabled={!sel.length} title="Eliminar (Supr)" aria-label="Eliminar"><ToolIcon name="trash" /></button>
        <span className="min-w-2 flex-1" />
        <button className={ib()} onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.25).toFixed(2)))} title="Alejar" aria-label="Alejar">−</button>
        <button className="h-9 shrink-0 rounded-lg px-2 text-xs font-medium text-slate-700 hover:bg-slate-200/80 dark:text-slate-200" onClick={() => setZoom(1)} title="Ajustar al ancho">{Math.round(scale * 100)}%</button>
        <button className={ib()} onClick={() => setZoom((z) => Math.min(3, +(z + 0.25).toFixed(2)))} title="Acercar" aria-label="Acercar">+</button>
        {sep}
        <button className={ib(propsOpen)} onClick={() => setPropsOpen(!propsOpen)} title={propsOpen ? "Ocultar propiedades" : "Mostrar propiedades"} aria-label="Propiedades" aria-pressed={propsOpen}><ToolIcon name="panel" /></button>
      </div>

      {menu && (
        <>
          <div className="fixed inset-0 z-[70]" onClick={() => setMenu(null)} aria-hidden="true" />
          <div role="menu" className="pop-solid fixed z-[71] w-64 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl dark:border-slate-700" style={{ left: menu.left, top: menu.top }}>
            {menu.name === "formas" && (
              <>
                {SHAPE_TOOLS.map((t) => <button key={t} role="menuitem" className={`${mi} ${tool === t ? "bg-brand-500/15 font-semibold" : ""}`} onClick={() => { setTool(t); setMenu(null); }}><ToolIcon name={t} />{TOOL_NAME[t]}</button>)}
              </>
            )}
            {menu.name === "tabla" && (
              <div className="space-y-2 p-1.5 text-sm text-slate-800 dark:text-slate-100">
                <p className="text-xs font-semibold">Insertar tabla</p>
                <div className="flex items-center gap-2">
                  <label className="flex items-center gap-1 text-xs">Filas<input type="number" min={1} max={12} className="input !h-8 w-16 !py-0 text-xs" value={tblN.r} onChange={(e) => setTblN({ ...tblN, r: Math.max(1, Math.min(12, Number(e.target.value) || 1)) })} /></label>
                  <label className="flex items-center gap-1 text-xs">Columnas<input type="number" min={1} max={8} className="input !h-8 w-16 !py-0 text-xs" value={tblN.c} onChange={(e) => setTblN({ ...tblN, c: Math.max(1, Math.min(8, Number(e.target.value) || 1)) })} /></label>
                </div>
                <button className="btn-primary w-full text-xs" onClick={() => addTable(tblN.r, tblN.c)}>Insertar</button>
              </div>
            )}
            {menu.name === "organizar" && (
              <>
                <p className="px-2 pb-0.5 pt-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">Orden</p>
                <button role="menuitem" className={mi} onClick={() => { order("front"); setMenu(null); }}>Traer al frente</button>
                <button role="menuitem" className={mi} onClick={() => { order("up"); setMenu(null); }}>Traer adelante</button>
                <button role="menuitem" className={mi} onClick={() => { order("down"); setMenu(null); }}>Enviar atrás</button>
                <button role="menuitem" className={mi} onClick={() => { order("back"); setMenu(null); }}>Enviar al fondo</button>
                <p className="px-2 pb-0.5 pt-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">Alinear (2 o más)</p>
                <div className="grid grid-cols-3 gap-1 px-1">
                  {([["l", "Izq."], ["c", "Centro"], ["r", "Der."], ["t", "Arriba"], ["m", "Medio"], ["b", "Abajo"]] as const).map(([k, n]) => <button key={k} className="btn-secondary px-1 py-1 text-[11px]" disabled={sel.length < 2} onClick={() => { align(k); setMenu(null); }}>{n}</button>)}
                </div>
                <div className="mt-1 grid grid-cols-2 gap-1 px-1">
                  <button className="btn-secondary px-1 py-1 text-[11px]" disabled={sel.length < 3} onClick={() => { align("dh"); setMenu(null); }}>Repartir ↔</button>
                  <button className="btn-secondary px-1 py-1 text-[11px]" disabled={sel.length < 3} onClick={() => { align("dv"); setMenu(null); }}>Repartir ↕</button>
                </div>
                <div className="my-1 border-t border-slate-200 dark:border-slate-700" />
                <button role="menuitem" className={mi} onClick={() => { toggleLock(); setMenu(null); }}>{sel.some((id) => !byId(id)?.locked) ? "🔒 Bloquear" : "🔓 Desbloquear"}</button>
              </>
            )}
          </div>
        </>
      )}

      {tool !== "select" && <p className="rounded-lg bg-brand-500/10 px-3 py-1.5 text-xs text-brand-700">
        {tool === "icon" ? "Icono listo: haz clic en el lienzo para colocarlo, o mantén y arrastra para dibujarlo del tamaño que quieras." : isLineTool(tool) ? `${TOOL_NAME[tool]}: arrastra en el lienzo. Si empiezas o terminas sobre un icono o forma, queda unida y lo sigue al moverlo.` : `${TOOL_NAME[tool]}: haz clic en el lienzo para colocarlo, o mantén y arrastra para dibujarlo del tamaño que quieras.`} Esc cancela.</p>}
      {styleKind && <StyleBar kind={styleKind} v={styleVals()} on={applyStyle} hint={tool === "select" ? "Cambia lo elegido" : "Estilo para lo que dibujes"} />}

      {/* Área de trabajo: barra de iconos a la izquierda con panel que se abre y se cierra, lienzo en el centro y propiedades a la derecha */}
      <div className="relative flex gap-2" style={{ height: "calc(100dvh - 12.5rem)", minHeight: 420 }}>
        <div className="card flex w-[58px] shrink-0 flex-col gap-1 !p-1">
          {railBtn("iconos", "Iconos", "shapes")}
          {railBtn("capas", "Capas", "layers")}
          <button type="button" title="Subir mi icono o imagen" aria-label="Subir imagen" onClick={() => fileIn.current?.click()} className="flex w-full flex-col items-center gap-0.5 rounded-lg px-1 py-2 text-[10px] font-medium text-slate-600 hover:bg-slate-200/80 dark:text-slate-300 dark:hover:bg-slate-700/60"><ToolIcon name="upload" />Subir</button>
        </div>

        {panelOpen && (
          <div className="pop-solid card !absolute bottom-0 left-[66px] top-0 z-10 w-[min(17rem,calc(100%-74px))] space-y-2 overflow-y-auto !p-3 shadow-xl xl:!static xl:z-auto xl:w-60 xl:shrink-0 xl:shadow-none">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{tab === "iconos" ? "Iconos" : "Capas"}</h3>
              <button className="grid h-6 w-6 place-items-center rounded text-slate-500 hover:bg-slate-200/80" onClick={() => setPanelOpen(false)} aria-label="Cerrar panel">✕</button>
            </div>
            {tab === "iconos" ? iconsPanel : layersPanel}
          </div>
        )}

        <div ref={wrap} className="min-w-0 flex-1 overflow-auto rounded-xl border border-slate-300 bg-slate-200/60 dark:border-slate-700 dark:bg-slate-800/60">
          <div style={{ width: doc.w * scale, height: doc.h * scale, position: "relative" }}>
            <div ref={stage} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onDoubleClick={onDbl} onDragOver={(e) => e.preventDefault()} onDrop={onDrop}
              style={{ position: "absolute", left: 0, top: 0, width: doc.w, height: doc.h, transform: `scale(${scale})`, transformOrigin: "0 0", background: "#fff", touchAction: "none", userSelect: "none", cursor: tool === "select" ? "default" : "crosshair", boxShadow: "0 2px 12px rgba(0,0,0,.18)" }}>
              {els.map((e, i) => <ElView key={e.id} e={e} shown={shownDoc.elements[i]} icons={icons} />)}
              {sel.map((id) => { const e = byId(id); if (!e || sel.length === 1) return null; const b = bbox(e); return <div key={id} style={{ position: "absolute", left: b.x, top: b.y, width: b.w, height: b.h, outline: `${1.5 / scale}px dashed #0a84ff`, pointerEvents: "none" }} />; })}
              {hover && (() => {
                const he = byId(hover.id);
                if (!he || he.type === "line") return null;
                const ds = 12 / scale;
                return SIDES.map((sd) => { const q = anchorPoint(he, sd), on = sd === hover.side; return <div key={sd} style={{ position: "absolute", left: q.x - ds / 2, top: q.y - ds / 2, width: ds, height: ds, borderRadius: "50%", background: on ? "#0a84ff" : "#fff", border: `${2 / scale}px solid #0a84ff`, pointerEvents: "none", transform: on ? "scale(1.4)" : undefined }} />; });
              })()}
              {handles()}
              {marquee && <div style={{ position: "absolute", left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h, background: "rgba(10,132,255,.12)", border: `${1 / scale}px solid #0a84ff`, pointerEvents: "none" }} />}
              {editBox()}
            </div>
          </div>
        </div>

        {propsOpen && (
          <div className="pop-solid card !absolute bottom-0 right-0 top-0 z-10 w-[min(18rem,86%)] space-y-2 overflow-y-auto !p-3 shadow-xl xl:!static xl:z-auto xl:w-[270px] xl:shrink-0 xl:shadow-none">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{sel.length > 1 ? `${sel.length} elementos` : one ? label(one, icons) : "Propiedades"}</h3>
              <button className="grid h-6 w-6 place-items-center rounded text-slate-500 hover:bg-slate-200/80 xl:hidden" onClick={() => setPropsOpen(false)} aria-label="Cerrar propiedades">✕</button>
            </div>
            {propsPanel}
          </div>
        )}
      </div>
      <p className="text-[11px] text-slate-500">Clic para elegir · arrastra para mover · esquinas para cambiar tamaño · doble clic en un texto para escribir · Shift para elegir varios · Ctrl+Z deshace.</p>
    </div>
  );
}
