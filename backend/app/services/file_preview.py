"""
file_preview.py
Vista previa en HTML de cualquier archivo (Word, Excel, PowerPoint, texto, CSV, ZIP…) para abrirlo dentro de la app,
sin descargarlo y sin programas externos. Es una vista de lectura: para editar se descarga el original.
"""
import base64
import csv
import html
import hashlib
import io
import re
import shutil
import subprocess
import tempfile
import threading
import zipfile
from pathlib import Path
from typing import List, Optional

MAX_BYTES = 40 * 1024 * 1024
MAX_ROWS, MAX_COLS = 400, 40
CSS = ("body{font:14px/1.4 system-ui,Segoe UI,Arial,sans-serif;margin:0;padding:16px;color:#1f2937;background:#fff}"
       "table{border-collapse:collapse;margin:8px 0;font-size:13px}td,th{border:1px solid #cbd5e1;padding:3px 7px;vertical-align:top}"
       "th{background:#f1f5f9;text-align:left}img{max-width:100%;height:auto}h1,h2,h3{margin:.8em 0 .3em}pre{white-space:pre-wrap;word-break:break-word}"
       ".slide{border:1px solid #cbd5e1;border-radius:8px;padding:12px 16px;margin:12px 0;background:#f8fafc}.n{color:#64748b;font-size:12px}"
       ".sheet{margin:18px 0 4px;font-weight:600}.note{color:#64748b;font-size:12px}"
       ".pgw{container-type:inline-size;background:#e5e7eb;margin:-16px;padding:16px 0}.pg{background:#fff;margin:0 auto;box-shadow:0 1px 6px rgba(0,0,0,.25);min-height:60vh;"
       "display:flex;flex-direction:column;font-family:Calibri,Arial,sans-serif;font-size:11pt}.pg p{margin:0 0 .5em}.dh{border-bottom:1px solid #e2e8f0;padding-top:14px;padding-bottom:6px}"
       ".db{flex:1;padding-bottom:14px}.df{border-top:1px solid #e2e8f0;padding-top:6px;padding-bottom:14px;font-size:9pt;color:#475569}.dx td{overflow-wrap:anywhere}.dx p{margin:0}"
       ".sw{container-type:inline-size;margin:4px 0 14px}.slide{position:relative;width:100%;box-sizing:border-box;overflow:hidden;border:1px solid #cbd5e1;box-shadow:0 1px 4px rgba(0,0,0,.15)}"
       ".sp{position:absolute;box-sizing:border-box}.pt{border-collapse:collapse;table-layout:fixed}.pt td{border:1px solid #cbd5e1;padding:2px 4px}")


def page(title: str, body: str) -> str:
    return f"<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>{html.escape(title)}</title><style>{CSS}</style></head><body>{body}</body></html>"


def _e(s) -> str:
    return html.escape(str(s if s is not None else ""))


def _img(blob: bytes, ctype: str) -> str:
    if len(blob) > 6 * 1024 * 1024:
        return "<p class='note'>(imagen grande omitida)</p>"
    return f"<img src='data:{ctype};base64,{base64.b64encode(blob).decode()}' alt=''>"


_R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_ALIGN = {"center": "center", "right": "right", "both": "justify", "left": "left", "start": "left", "end": "right"}


def _wa(el, name):
    return el.get(_W + name) if el is not None else None


def _first(el, path):
    r = el.xpath(path) if el is not None else []
    return r[0] if r else None


def _docx_blocks(container, part, ctx) -> str:
    """Convierte los hijos (párrafos y tablas) de un cuerpo, encabezado, pie o celda en HTML con el formato del Word."""
    out = []
    for el in container.iterchildren():
        tag = el.tag.rsplit("}", 1)[-1]
        if tag == "p":
            out.append(_docx_para(el, part, ctx))
        elif tag == "tbl":
            out.append(_docx_table(el, part, ctx))
    return "".join(out)


def _docx_image(el, part) -> str:
    rid = None
    for blip in el.xpath(".//*[local-name()='blip']"):
        rid = blip.get(_R + "embed")
    if not rid:
        for im in el.xpath(".//*[local-name()='imagedata']"):
            rid = im.get(_R + "id")
    if not rid:
        return ""
    try:
        tp = part.rels[rid].target_part
        blob, ctype = tp.blob, tp.content_type
    except Exception:  # noqa: BLE001
        return ""
    if len(blob) > 6 * 1024 * 1024 or "image" not in ctype or ctype in ("image/x-emf", "image/x-wmf"):
        return ""
    style = ""
    ext = _first(el, ".//*[local-name()='extent']")
    if ext is not None and ext.get("cx"):
        style = f" style='width:{int(ext.get('cx')) / 9525:.0f}px;max-width:100%;height:auto'"
    return f"<img src='data:{ctype};base64,{base64.b64encode(blob).decode()}' alt=''{style}>"


def _docx_run(r, part) -> str:
    rpr = r.find(_W + "rPr")
    pieces = []
    for ch in r.iterchildren():
        t = ch.tag.rsplit("}", 1)[-1]
        if t == "t":
            pieces.append(_e(ch.text or ""))
        elif t == "tab":
            pieces.append("&emsp;")
        elif t in ("br", "cr"):
            pieces.append("<br>")
        elif t in ("drawing", "pict"):
            pieces.append(_docx_image(ch, part))
    inner = "".join(pieces)
    if not inner:
        return ""
    css = []
    if rpr is not None:
        if _first(rpr, "w:b") is not None and _wa(_first(rpr, "w:b"), "val") not in ("0", "false"):
            css.append("font-weight:700")
        if _first(rpr, "w:i") is not None and _wa(_first(rpr, "w:i"), "val") not in ("0", "false"):
            css.append("font-style:italic")
        if _first(rpr, "w:u") is not None and _wa(_first(rpr, "w:u"), "val") not in ("none",):
            css.append("text-decoration:underline")
        if _first(rpr, "w:strike") is not None:
            css.append("text-decoration:line-through")
        col = _wa(_first(rpr, "w:color"), "val")
        if col and col not in ("auto",) and len(col) == 6:
            css.append(f"color:#{col}")
        sz = _wa(_first(rpr, "w:sz"), "val")
        if sz and sz.isdigit():
            css.append(f"font-size:{int(sz) / 2:g}pt")
        fnt = _first(rpr, "w:rFonts")
        if fnt is not None and (_wa(fnt, "ascii") or "").strip():
            css.append(f"font-family:'{_wa(fnt, 'ascii')}',Calibri,Arial,sans-serif")
        hl = _wa(_first(rpr, "w:shd"), "fill")
        if hl and len(hl) == 6 and hl.lower() != "auto":
            css.append(f"background:#{hl}")
        va = _wa(_first(rpr, "w:vertAlign"), "val")
        if va == "superscript":
            inner = f"<sup>{inner}</sup>"
        elif va == "subscript":
            inner = f"<sub>{inner}</sub>"
    return f"<span style=\"{';'.join(css)}\">{inner}</span>" if css else inner


def _docx_para(p, part, ctx) -> str:
    ppr = p.find(_W + "pPr")
    css, tag = [], "p"
    if ppr is not None:
        al = _ALIGN.get(_wa(_first(ppr, "w:jc"), "val") or "")
        if al:
            css.append(f"text-align:{al}")
        sp = _first(ppr, "w:spacing")
        if sp is not None:
            if _wa(sp, "before") and _wa(sp, "before").isdigit():
                css.append(f"margin-top:{int(_wa(sp, 'before')) / 15:.0f}px")
            if _wa(sp, "after") and _wa(sp, "after").isdigit():
                css.append(f"margin-bottom:{int(_wa(sp, 'after')) / 15:.0f}px")
        ind = _first(ppr, "w:ind")
        left = _wa(ind, "left") or _wa(ind, "start")
        if left and left.lstrip("-").isdigit():
            css.append(f"margin-left:{int(left) / 15:.0f}px")
        st = _wa(_first(ppr, "w:pStyle"), "val") or ""
        if st.lower().startswith(("heading", "ttulo", "título", "title")):
            lvl = "".join(ch for ch in st if ch.isdigit()) or "1"
            tag = f"h{min(int(lvl), 4)}"
        if _first(ppr, "w:numPr") is not None:
            css.append("display:list-item;list-style:disc inside")
    inner = "".join(_docx_run(r, part) for r in p.iterchildren(_W + "r"))
    for h in p.iterchildren(_W + "hyperlink"):
        inner += "".join(_docx_run(r, part) for r in h.iterchildren(_W + "r"))
    st_attr = f" style=\"{';'.join(css)}\"" if css else ""
    return f"<{tag}{st_attr}>{inner or '&nbsp;'}</{tag}>"


def _docx_table(tbl, part, ctx) -> str:
    grid = [int(g.get(_W + "w") or 0) for g in tbl.xpath("./w:tblGrid/w:gridCol")]
    total = sum(grid) or 1
    pr = tbl.find(_W + "tblPr")
    has_border = pr is None or _first(pr, "w:tblBorders") is not None or "grid" in (_wa(_first(pr, "w:tblStyle"), "val") or "").lower() or True
    bd = "border:1px solid #94a3b8;" if has_border else ""
    rows_html, spans = [], {}
    for ri, tr in enumerate(tbl.iterchildren(_W + "tr")):
        cells, col = [], 0
        for tc in tr.iterchildren(_W + "tc"):
            tcpr = tc.find(_W + "tcPr")
            span = int(_wa(_first(tcpr, "w:gridSpan"), "val") or 1)
            vm = _first(tcpr, "w:vMerge")
            if vm is not None and _wa(vm, "val") != "restart":
                if col in spans:
                    spans[col][0]["rowspan"] = str(int(spans[col][0].get("rowspan", "1")) + 1)
                col += span
                continue
            css = [bd]
            fill = _wa(_first(tcpr, "w:shd"), "fill")
            if fill and len(fill) == 6 and fill.lower() != "auto":
                css.append(f"background:#{fill}")
            wd = sum(grid[col:col + span]) if grid else 0
            if wd:
                css.append(f"width:{wd * 100 / total:.1f}%")
            va = _wa(_first(tcpr, "w:vAlign"), "val")
            if va in ("center", "bottom"):
                css.append(f"vertical-align:{'middle' if va == 'center' else 'bottom'}")
            td = {"attrs": {"colspan": str(span)} if span > 1 else {}, "css": "".join(c if c.endswith(";") else c + ";" for c in css),
                  "html": _docx_blocks(tc, part, ctx)}
            cells.append(td)
            if vm is not None:
                spans[col] = (td["attrs"], td)
                td["attrs"].setdefault("rowspan", "1")
            col += span
        rows_html.append(cells)
    out = ["<table class='dx' style='width:100%;table-layout:fixed'>"]
    for cells in rows_html:
        out.append("<tr>")
        for td in cells:
            at = "".join(f" {k}='{v}'" for k, v in td["attrs"].items() if not (k == "rowspan" and v == "1"))
            out.append(f"<td{at} style=\"{td['css']}\">{td['html']}</td>")
        out.append("</tr>")
    out.append("</table>")
    return "".join(out)


def docx_html(data: bytes) -> str:
    """Página de Word con su encabezado (logo, texto), pie de página, tablas con colores y formato de texto."""
    from docx import Document
    d = Document(io.BytesIO(data))
    sec = d.sections[0] if d.sections else None
    pw = int(sec.page_width / 9525) if sec is not None and sec.page_width else 794
    ml = int(sec.left_margin / 9525) if sec is not None and sec.left_margin else 96
    mt = int(sec.top_margin / 9525) if sec is not None and sec.top_margin else 96
    ctx: dict = {}
    head = foot = ""
    if sec is not None:
        try:
            use_first = sec.different_first_page_header_footer
            h = sec.first_page_header if use_first else sec.header
            f = sec.first_page_footer if use_first else sec.footer
            head = _docx_blocks(h._element, h.part, ctx)
            foot = _docx_blocks(f._element, f.part, ctx)
            if use_first and not re.sub(r"<[^>]+>|&nbsp;", "", head + foot).strip() and "<img" not in head + foot:
                head = _docx_blocks(sec.header._element, sec.header.part, ctx)
                foot = _docx_blocks(sec.footer._element, sec.footer.part, ctx)
        except Exception:  # noqa: BLE001
            head = foot = ""
    body = _docx_blocks(d.element.body, d.part, ctx) or "<p class='note'>Documento vacío.</p>"
    pad = f"padding-left:min({ml}px,7cqw);padding-right:min({ml}px,7cqw)"
    return (f"<div class='pgw'><div class='pg' style='max-width:{pw}px'>"
            f"<div class='dh' style='{pad}'>{head}</div>"
            f"<div class='db' style='{pad};padding-top:{max(mt // 3, 12)}px'>{body}</div>"
            f"<div class='df' style='{pad}'>{foot}</div></div></div>")


def xlsx_html(data: bytes) -> str:
    from openpyxl import load_workbook
    wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    out = []
    for ws in wb.worksheets:
        out.append(f"<div class='sheet'>{_e(ws.title)}</div><table>")
        n = 0
        for row in ws.iter_rows(values_only=True):
            n += 1
            if n > MAX_ROWS:
                out.append("</table><p class='note'>Se muestran las primeras %d filas. Descarga el archivo para verlo completo.</p><table>" % MAX_ROWS)
                break
            out.append("<tr>" + "".join(f"<td>{_e(v)}</td>" for v in list(row)[:MAX_COLS]) + "</tr>")
        out.append("</table>")
    return "".join(out) or "<p class='note'>Libro vacío.</p>"


def _rgb(color_fmt):
    try:
        if color_fmt.type is not None and color_fmt.rgb is not None:
            return "#" + str(color_fmt.rgb)
    except Exception:  # noqa: BLE001
        pass
    return ""


def _fill_css(fill) -> str:
    try:
        if fill.type == 1:                     # sólido
            c = _rgb(fill.fore_color)
            return f"background:{c};" if c else ""
    except Exception:  # noqa: BLE001
        pass
    return ""


def _pptx_text(tf, wpt: float, default_pt: float = 18) -> str:
    paras = []
    for p in tf.paragraphs:
        al = {1: "left", 2: "center", 3: "right", 4: "justify"}.get(int(p.alignment) if p.alignment is not None else 0, "")
        runs = []
        for r in p.runs:
            f = r.font
            css = []
            pt = f.size.pt if f.size else None
            css.append(f"font-size:calc(var(--k)*{pt or default_pt:g})")
            if f.bold:
                css.append("font-weight:700")
            if f.italic:
                css.append("font-style:italic")
            if f.underline:
                css.append("text-decoration:underline")
            col = _rgb(f.color) if f.color is not None else ""
            if col:
                css.append(f"color:{col}")
            if f.name:
                css.append(f"font-family:'{f.name}',Calibri,Arial,sans-serif")
            runs.append(f"<span style=\"{';'.join(css)}\">{_e(r.text)}</span>")
        txt = "".join(runs) or "&nbsp;"
        paras.append(f"<div style=\"text-align:{al or 'left'};min-height:1em\">{txt}</div>")
    return "".join(paras)


def _pptx_shapes(shapes, W: int, H: int, tf, wpt: float, only_static: bool = False) -> str:
    ox, oy, sx, sy = tf
    out = []
    for sh in shapes:
        try:
            if only_static and sh.is_placeholder:
                continue
            if sh.left is None or sh.width is None:
                continue
            x, y = ox + sh.left * sx, oy + sh.top * sy
            w, h = sh.width * sx, sh.height * sy
            if sh.shape_type == 6:             # grupo: sus hijos se colocan con la escala del grupo
                xf = sh._element.xpath("./p:grpSpPr/a:xfrm")[0]
                co = xf.xpath("./a:chOff")[0]
                ce = xf.xpath("./a:chExt")[0]
                cx_, cy_ = int(ce.get("cx")) or 1, int(ce.get("cy")) or 1
                gsx, gsy = w / cx_, h / cy_
                out.append(_pptx_shapes(sh.shapes, W, H, (x - int(co.get("x")) * gsx, y - int(co.get("y")) * gsy, gsx, gsy), wpt))
                continue
            box = f"left:{x / W * 100:.3f}%;top:{y / H * 100:.3f}%;width:{w / W * 100:.3f}%;height:{h / H * 100:.3f}%"
            rot = f"transform:rotate({sh.rotation:g}deg);" if getattr(sh, "rotation", 0) else ""
            inner, css = "", ""
            if sh.shape_type == 13:            # imagen
                if len(sh.image.blob) > 6 * 1024 * 1024:
                    continue
                inner = f"<img src='data:{sh.image.content_type};base64,{base64.b64encode(sh.image.blob).decode()}' alt='' style='width:100%;height:100%;object-fit:fill;display:block'>"
            elif getattr(sh, "has_table", False) and sh.has_table:
                t = sh.table
                tw = sum(c.width for c in t.columns) or 1
                cols = "".join(f"<col style='width:{c.width / tw * 100:.2f}%'>" for c in t.columns)
                rows = []
                for r in t.rows:
                    tds = []
                    for c in r.cells:
                        if c.is_spanned:
                            continue
                        at = (f" colspan='{c.span_width}'" if c.is_merge_origin and c.span_width > 1 else "") + (f" rowspan='{c.span_height}'" if c.is_merge_origin and c.span_height > 1 else "")
                        tds.append(f"<td{at} style='{_fill_css(c.fill)}'>{_pptx_text(c.text_frame, wpt, 12)}</td>")
                    rows.append(f"<tr style='height:{r.height / h * 100 if h else 0:.2f}%'>{''.join(tds)}</tr>")
                inner = f"<table class='pt' style='width:100%;height:100%'>{cols}{''.join(rows)}</table>"
            elif sh.has_text_frame or sh.shape_type == 1:
                css += _fill_css(sh.fill)
                try:
                    if sh.line.fill.type == 1:
                        lc = _rgb(sh.line.color)
                        if lc:
                            css += f"border:1px solid {lc};"
                except Exception:  # noqa: BLE001
                    pass
                try:
                    ast = str(sh.auto_shape_type)
                    css += "border-radius:50%;" if "OVAL" in ast else ("border-radius:8px;" if "ROUNDED" in ast else "")
                except Exception:  # noqa: BLE001
                    pass
                if sh.has_text_frame and sh.text_frame.text.strip():
                    anchor = {3: "center", 4: "flex-end"}.get(int(sh.text_frame.vertical_anchor) if sh.text_frame.vertical_anchor else 0, "flex-start")
                    inner = f"<div style='display:flex;flex-direction:column;justify-content:{anchor};height:100%;padding:.3% 0.8%;box-sizing:border-box;overflow:hidden'>{_pptx_text(sh.text_frame, wpt)}</div>"
            else:
                continue
            out.append(f"<div class='sp' style='{box};{rot}{css}'>{inner}</div>")
        except Exception:  # noqa: BLE001
            continue
    return "".join(out)


def _slide_bg(sl) -> str:
    for obj in (sl, sl.slide_layout, sl.slide_layout.slide_master):
        try:
            c = _fill_css(obj.background.fill)
            if c:
                return c
        except Exception:  # noqa: BLE001
            continue
    return "background:#fff;"


def pptx_html(data: bytes) -> str:
    """Cada diapositiva como una lámina 16:9 con cada elemento en su sitio, tamaño y color (incluye logos del diseño)."""
    from pptx import Presentation
    prs = Presentation(io.BytesIO(data))
    W, H = int(prs.slide_width), int(prs.slide_height)
    wpt = W / 12700
    out = []
    for i, sl in enumerate(prs.slides, 1):
        body = _pptx_shapes(sl.slide_layout.slide_master.shapes, W, H, (0, 0, 1, 1), wpt, True)
        body += _pptx_shapes(sl.slide_layout.shapes, W, H, (0, 0, 1, 1), wpt, True)
        body += _pptx_shapes(sl.shapes, W, H, (0, 0, 1, 1), wpt)
        out.append(f"<div class='n'>Diapositiva {i}</div><div class='sw'><div class='slide' style='--k:calc(100cqw/{wpt:g});aspect-ratio:{W}/{H};{_slide_bg(sl)}'>{body}</div></div>")
    return "".join(out) or "<p class='note'>Presentación vacía.</p>"


def zip_html(data: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        rows = "".join(f"<tr><td>{_e(i.filename)}</td><td>{i.file_size:,} B</td></tr>" for i in z.infolist()[:2000])
    return f"<table><tr><th>Contenido del ZIP</th><th>Tamaño</th></tr>{rows}</table>"


def text_html(data: bytes, ext: str) -> str:
    txt = data.decode("utf-8-sig", errors="replace")
    if ext == "csv":
        try:
            rows = list(csv.reader(io.StringIO(txt)))[:MAX_ROWS]
            return "<table>" + "".join("<tr>" + "".join(f"<td>{_e(c)}</td>" for c in r[:MAX_COLS]) + "</tr>" for r in rows) + "</table>"
        except csv.Error:
            pass
    return f"<pre>{_e(txt[:400000])}</pre>"


def looks_text(data: bytes) -> bool:
    head = data[:4096]
    if b"\x00" in head:
        return False
    try:
        head.decode("utf-8")
        return True
    except UnicodeDecodeError:
        return False


OFFICE_EXT = {"docx", "doc", "odt", "rtf", "pptx", "ppt", "odp", "xlsx", "xls", "ods"}
_lo_lock = threading.Lock()


def office_available() -> bool:
    return bool(shutil.which("soffice") or shutil.which("libreoffice"))


def office_pdf(name: str, data: bytes) -> Optional[bytes]:
    """Word/PowerPoint/Excel -> PDF con LibreOffice: se ve idéntico al original (cabeceras, logos, diseños). None si no hay LibreOffice."""
    exe = shutil.which("soffice") or shutil.which("libreoffice")
    ext = name.lower().rsplit(".", 1)[-1] if "." in name else ""
    if not exe or ext not in OFFICE_EXT or len(data) > MAX_BYTES:
        return None
    key = hashlib.sha1(data).hexdigest() + "." + ext
    cache = Path(tempfile.gettempdir()) / "netops-preview"
    cache.mkdir(parents=True, exist_ok=True)
    out = cache / (key + ".pdf")
    if out.is_file() and out.stat().st_size > 0:
        return out.read_bytes()
    with _lo_lock:                       # una sola conversión a la vez (LibreOffice comparte su perfil)
        if out.is_file() and out.stat().st_size > 0:
            return out.read_bytes()
        work = Path(tempfile.mkdtemp(prefix="lo-", dir=str(cache)))
        try:
            src = work / ("doc." + ext)
            src.write_bytes(data)
            subprocess.run([exe, "--headless", "--norestore", "--nolockcheck", f"-env:UserInstallation=file://{cache}/profile",
                            "--convert-to", "pdf", "--outdir", str(work), str(src)],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120, check=False)
            pdf = work / "doc.pdf"
            if pdf.is_file() and pdf.stat().st_size > 0:
                out.write_bytes(pdf.read_bytes())
                return out.read_bytes()
        except (subprocess.SubprocessError, OSError):
            return None
        finally:
            shutil.rmtree(work, ignore_errors=True)
    return None


def render(name: str, data: bytes) -> str:
    """HTML de lectura del archivo. Siempre devuelve algo: si no se sabe mostrar, una ficha con sus datos."""
    if len(data) > MAX_BYTES:
        return page(name, f"<p>El archivo pesa {len(data) / 1e6:.1f} MB: descárgalo para abrirlo.</p>")
    ext = name.lower().rsplit(".", 1)[-1] if "." in name else ""
    try:
        if ext == "docx":
            body = docx_html(data)
        elif ext in ("xlsx", "xlsm"):
            body = xlsx_html(data)
        elif ext == "pptx":
            body = pptx_html(data)
        elif ext == "zip":
            body = zip_html(data)
        elif ext in ("txt", "csv", "log", "md", "json", "xml", "ini", "cfg", "conf", "yaml", "yml", "html", "htm") or (ext not in ("doc", "xls", "ppt", "pdf", "png", "jpg", "jpeg") and looks_text(data)):
            body = text_html(data, ext)
        else:
            kind = {"doc": "Word antiguo (.doc)", "xls": "Excel antiguo (.xls)", "ppt": "PowerPoint antiguo (.ppt)"}.get(ext, f"archivo .{ext}" if ext else "archivo")
            body = f"<p><b>{_e(name)}</b></p><p>{kind} · {len(data):,} bytes.</p><p class='note'>No hay vista previa para este formato; descárgalo para abrirlo con su programa.</p>"
    except Exception:  # noqa: BLE001
        body = f"<p><b>{_e(name)}</b></p><p class='note'>No se pudo mostrar la vista previa; descárgalo para abrirlo.</p>"
    return page(name, body)
