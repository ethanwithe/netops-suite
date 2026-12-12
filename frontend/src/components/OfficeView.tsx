import { useEffect, useRef, useState } from "react";

/** Abre un Word (.docx) o PowerPoint (.pptx) dentro de la app tal como se ve en Office: páginas con cabecera, pie, logos, tablas y diapositivas. */
export default function OfficeView({ url, kind, name, fallback }: { url: string; kind: "docx" | "pptx"; name: string; fallback: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"load" | "ok" | "fail">("load");
  useEffect(() => {
    let dead = false;
    setState("load");
    (async () => {
      const el = box.current;
      if (!el) return;
      el.innerHTML = "";
      const r = await fetch(url, { credentials: "include" });
      if (!r.ok) throw new Error(String(r.status));
      const buf = await r.arrayBuffer();
      if (dead) return;
      if (kind === "docx") {
        const { renderAsync } = await import("docx-preview");
        await renderAsync(buf, el, undefined, {
          className: "docx", inWrapper: true, ignoreWidth: false, ignoreHeight: false, ignoreFonts: false,
          breakPages: true, renderHeaders: true, renderFooters: true, renderFootnotes: true, renderEndnotes: true,
          useBase64URL: true, experimental: true, trimXmlDeclaration: true,
        });
        // En celular la hoja (A4 ≈ 794 px) es más ancha que la pantalla: se reduce para verla entera
        const page = el.querySelector("section.docx") as HTMLElement | null;
        const wrap = el.parentElement;
        if (page && wrap && page.offsetWidth > wrap.clientWidth - 8) {
          (el.style as CSSStyleDeclaration & { zoom: string }).zoom = String((wrap.clientWidth - 8) / page.offsetWidth);
        }
      } else {
        const { init } = await import("pptx-preview");
        const w = Math.max(320, Math.min(1100, el.clientWidth - 16));
        const pv = init(el, { width: w, height: Math.round((w * 9) / 16), mode: "list" });
        await pv.preview(buf);
      }
      if (!dead) setState("ok");
    })().catch(() => { if (!dead) setState("fail"); });
    return () => { dead = true; };
  }, [url, kind]);

  if (state === "fail") return <iframe src={fallback} title={name} sandbox="" className="h-full w-full max-w-4xl rounded bg-white" />;
  return (
    <div className="relative h-full w-full overflow-auto rounded bg-slate-200">
      {state === "load" && <div className="absolute inset-0 flex items-center justify-center text-sm text-slate-600">Abriendo {name}…</div>}
      <div ref={box} className={`office-view mx-auto ${kind === "pptx" ? "max-w-[1100px] space-y-3 p-2" : "py-2"}`} />
    </div>
  );
}
