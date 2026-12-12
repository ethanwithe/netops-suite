import { useEffect, useRef, useState } from "react";

/** PDF dibujado página por página, ajustado al ancho de la pantalla (para celular, donde el visor del navegador corta el documento). */
export default function PdfView({ url, name, fallback }: { url: string; name: string; fallback: string }) {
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
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.min.mjs");
      const worker = (await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")).default;
      pdfjs.GlobalWorkerOptions.workerSrc = worker;
      const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
      const width = Math.max(240, el.clientWidth - 8);
      const dpr = Math.min(2.5, window.devicePixelRatio || 1);
      for (let n = 1; n <= doc.numPages; n++) {
        if (dead) return;
        const page = await doc.getPage(n);
        const base = page.getViewport({ scale: 1 });
        const scale = width / base.width;
        const vp = page.getViewport({ scale: scale * dpr });
        const c = document.createElement("canvas");
        c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
        c.style.cssText = `width:${width}px;height:${Math.floor(vp.height / dpr)}px;display:block;margin:0 auto 8px;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.3)`;
        el.appendChild(c);
        await page.render({ canvasContext: c.getContext("2d")!, viewport: vp }).promise;
        if (n === 1) setState("ok");
      }
    })().catch(() => { if (!dead) setState("fail"); });
    return () => { dead = true; };
  }, [url]);

  if (state === "fail") return <iframe src={fallback} title={name} className="h-full w-full max-w-4xl rounded bg-white" />;
  return (
    <div className="relative h-full w-full overflow-auto rounded bg-slate-300 p-1" style={{ WebkitOverflowScrolling: "touch" }}>
      {state === "load" && <div className="absolute inset-0 flex items-center justify-center text-sm text-slate-600">Abriendo {name}…</div>}
      <div ref={box} />
    </div>
  );
}
