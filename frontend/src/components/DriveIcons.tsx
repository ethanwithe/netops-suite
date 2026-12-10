/** Iconos de Archivos dibujados (no emojis): se ven igual en Windows, Mac y celular, sin letras montadas. */
const W = { strokeLinejoin: "round", strokeLinecap: "round" } as const;

export type FolderKind = "folder" | "fotos" | "escaneos" | "papelera";
export type FileKind = "pdf" | "doc" | "xls" | "ppt" | "zip" | "datos" | "file";

export function FolderGlyph({ kind = "folder", size = 40 }: { kind?: FolderKind; size?: number }) {
  const c = kind === "papelera" ? "#94a3b8" : kind === "fotos" ? "#0ea5e9" : kind === "escaneos" ? "#8b5cf6" : "#f59e0b";
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" style={{ display: "block" }}>
      <path d="M5 13a3 3 0 0 1 3-3h10l4 5h18a3 3 0 0 1 3 3v19a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3z" fill={c} opacity=".9" />
      <path d="M5 20h38v15a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3z" fill={c} />
      {kind === "fotos" && <><circle cx="19" cy="27" r="2.4" fill="#fff" /><path d="M13 36l7-7 5 5 4-4 6 6z" fill="#fff" opacity=".95" /></>}
      {kind === "escaneos" && <path d="M16 25h16M16 30h16M16 35h10" fill="none" stroke="#fff" strokeWidth="2.4" {...W} />}
      {kind === "papelera" && <path d="M17 25h14l-1 11H18zM15 25h18M21 25v-2h6v2" fill="none" stroke="#fff" strokeWidth="2.2" {...W} />}
    </svg>
  );
}

const FILE_COLOR: Record<FileKind, string> = { pdf: "#ef4444", doc: "#2563eb", xls: "#16a34a", ppt: "#f97316", zip: "#a16207", datos: "#0d9488", file: "#64748b" };

export function FileGlyph({ kind = "file", size = 40 }: { kind?: FileKind; size?: number }) {
  const c = FILE_COLOR[kind];
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" style={{ display: "block" }}>
      <path d="M11 4h18l10 10v28a2 2 0 0 1-2 2H11a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" fill="#fff" stroke={c} strokeWidth="2.4" {...W} />
      <path d="M29 4v10h10" stroke={c} strokeWidth="2.4" fill="#f1f5f9" {...W} />
      <rect x="9" y="27" width="30" height="11" rx="2" fill={c} />
      {kind === "zip" && <path d="M22 4v10M22 17h4M22 20h-4M22 23h4" fill="none" stroke={c} strokeWidth="2" {...W} />}
      {kind === "datos" && <path d="M15 20h14M15 23.5h10" fill="none" stroke={c} strokeWidth="2" {...W} />}
      {kind !== "zip" && kind !== "datos" && <path d="M16 32.5h16" fill="none" stroke="#fff" strokeWidth="2.2" {...W} />}
    </svg>
  );
}
