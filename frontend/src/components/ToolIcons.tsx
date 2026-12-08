/** Iconos de trazo simple, al estilo de las formas de Word/Office (sin adornos). */
const base = { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

const PATHS: Record<string, JSX.Element> = {
  select: <path d="M5 3l14 8-6 1.5L10 19z" />,
  line: <path d="M4 20L20 4" />,
  arrow: <><path d="M4 20L19 5" /><path d="M10 5h9v9" /></>,
  rect: <rect x="3.5" y="6" width="17" height="12" />,
  ellipse: <ellipse cx="12" cy="12" rx="9" ry="6.5" />,
  text: <><path d="M5 6V4.5h14V6" /><path d="M12 4.5V20" /><path d="M9 20h6" /></>,
  round: <rect x="3.5" y="6" width="17" height="12" rx="4" />,
  diamond: <path d="M12 3.5L20.5 12 12 20.5 3.5 12z" />,
  triangle: <path d="M12 4L21 19H3z" />,
  dashed: <path d="M3 12h4M10 12h4M17 12h4" />,
  connect: <><rect x="2.5" y="4" width="7" height="6" /><rect x="14.5" y="14" width="7" height="6" /><path d="M9.5 7h3.5v10h1.5" /></>,
  image: <><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><circle cx="9" cy="10" r="1.6" /><path d="M4 17l5-4.5 3.5 3L16 12l4 4" /></>,
  blur: <><rect x="4" y="4" width="16" height="16" strokeDasharray="2.5 2.5" /><circle cx="12" cy="12" r="2.5" /></>,
  table: <><rect x="3.5" y="5" width="17" height="14" rx="1.5" /><path d="M3.5 10h17M3.5 14.5h17M9.5 5v14M15 5v14" /></>,
  layers: <><path d="M12 3l9 5-9 5-9-5z" /><path d="M3 12.5l9 5 9-5M3 16.5l9 5 9-5" /></>,
  upload: <><path d="M12 16V4M7 9l5-5 5 5" /><path d="M4 16v3.5h16V16" /></>,
  undo: <><path d="M9 7L4 12l5 5" /><path d="M4 12h10a6 6 0 010 12" transform="translate(0 -4)" /></>,
  redo: <><path d="M15 7l5 5-5 5" /><path d="M20 12H10a6 6 0 000 12" transform="translate(0 -4)" /></>,
  copy: <><rect x="8.5" y="8.5" width="11" height="11" rx="1.5" /><path d="M15.5 8.5V5.5a1.5 1.5 0 00-1.5-1.5H5.5A1.5 1.5 0 004 5.5V14a1.5 1.5 0 001.5 1.5h3" /></>,
  paste: <><rect x="5" y="5" width="14" height="16" rx="1.5" /><path d="M9 5V3.5h6V5M9 11h6M9 15h6" /></>,
  rotate: <><path d="M20 12a8 8 0 11-2.6-5.9" /><path d="M20 4v5h-5" /></>,
  order: <><rect x="4" y="4" width="10" height="10" rx="1" /><rect x="10" y="10" width="10" height="10" rx="1" fill="currentColor" fillOpacity=".25" /></>,
  panel: <><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><path d="M14.5 4.5v15" /></>,
  shapes: <><circle cx="8" cy="8" r="4" /><rect x="11.5" y="11.5" width="8.5" height="8.5" rx="1" /></>,
  trash: <><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  fit: <><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></>,
  crop: <><path d="M7 3v14h14" /><path d="M3 7h14v14" /></>,
};

export function ToolIcon({ name }: { name: string }) {
  const p = PATHS[name];
  return p ? <svg {...base}>{p}</svg> : null;
}
export const hasToolIcon = (name: string) => name in PATHS;
