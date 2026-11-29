"""
file_preview.py
Vista previa en HTML de cualquier archivo (Word, Excel, PowerPoint, texto, CSV, ZIP…) para abrirlo dentro de la app,
sin descargarlo y sin programas externos. Es una vista de lectura: para editar se descarga el original.
"""
import base64
import csv
import html
import io
import zipfile
from typing import List

MAX_BYTES = 40 * 1024 * 1024
MAX_ROWS, MAX_COLS = 400, 40
CSS = ("body{font:14px/1.5 system-ui,Segoe UI,Arial,sans-serif;margin:0;padding:16px;color:#1f2937;background:#fff}"
       "table{border-collapse:collapse;margin:8px 0;font-size:13px}td,th{border:1px solid #cbd5e1;padding:3px 7px;vertical-align:top}"
       "th{background:#f1f5f9;text-align:left}img{max-width:100%;height:auto}h1,h2,h3{margin:.8em 0 .3em}pre{white-space:pre-wrap;word-break:break-word}"
       ".slide{border:1px solid #cbd5e1;border-radius:8px;padding:12px 16px;margin:12px 0;background:#f8fafc}.n{color:#64748b;font-size:12px}"
       ".sheet{margin:18px 0 4px;font-weight:600}.note{color:#64748b;font-size:12px}")


def page(title: str, body: str) -> str:
    return f"<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>{html.escape(title)}</title><style>{CSS}</style></head><body>{body}</body></html>"


def _e(s) -> str:
    return html.escape(str(s if s is not None else ""))


def _img(blob: bytes, ctype: str) -> str:
    if len(blob) > 6 * 1024 * 1024:
        return "<p class='note'>(imagen grande omitida)</p>"
    return f"<img src='data:{ctype};base64,{base64.b64encode(blob).decode()}' alt=''>"


def docx_html(data: bytes) -> str:
    from docx import Document
    from docx.table import Table
    from docx.text.paragraph import Paragraph
    d = Document(io.BytesIO(data))
    out: List[str] = []

    def para(p: Paragraph) -> str:
        parts = []
        for r in p.runs:
            t = _e(r.text).replace("\n", "<br>")
            if r.bold:
                t = f"<b>{t}</b>"
            if r.italic:
                t = f"<i>{t}</i>"
            if r.underline:
                t = f"<u>{t}</u>"
            parts.append(t)
            for blip in r._r.xpath(".//a:blip"):
                rid = blip.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed")
                try:
                    part = d.part.related_parts[rid]
                    parts.append(_img(part.blob, part.content_type))
                except Exception:  # noqa: BLE001
                    pass
        inner = "".join(parts)
        name = (p.style.name if p.style is not None else "") or ""
        if name.startswith("Heading") or name == "Title":
            lvl = "".join(ch for ch in name if ch.isdigit()) or "1"
            return f"<h{min(int(lvl), 4)}>{inner}</h{min(int(lvl), 4)}>"
        return f"<p>{inner or '&nbsp;'}</p>"

    def table(t: Table) -> str:
        rows = []
        for row in t.rows:
            cells = []
            for c in row.cells:
                cells.append("<td>" + "<br>".join(_e(p.text) for p in c.paragraphs) + "</td>")
            rows.append("<tr>" + "".join(cells) + "</tr>")
        return "<table>" + "".join(rows) + "</table>"
    for el in d.element.body.iterchildren():
        tag = el.tag.rsplit("}", 1)[-1]
        if tag == "p":
            out.append(para(Paragraph(el, d)))
        elif tag == "tbl":
            out.append(table(Table(el, d)))
    return "".join(out) or "<p class='note'>Documento vacío.</p>"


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


def pptx_html(data: bytes) -> str:
    from pptx import Presentation
    prs = Presentation(io.BytesIO(data))
    out = []
    for i, sl in enumerate(prs.slides, 1):
        body = []
        for sh in sl.shapes:
            try:
                if sh.shape_type == 13:        # imagen
                    body.append(_img(sh.image.blob, sh.image.content_type))
                elif sh.has_text_frame and sh.text_frame.text.strip():
                    body.append("".join(f"<p>{_e(p.text)}</p>" for p in sh.text_frame.paragraphs if p.text.strip()))
                elif getattr(sh, "has_table", False) and sh.has_table:
                    body.append("<table>" + "".join("<tr>" + "".join(f"<td>{_e(c.text)}</td>" for c in r.cells) + "</tr>" for r in sh.table.rows) + "</table>")
            except Exception:  # noqa: BLE001
                continue
        out.append(f"<div class='slide'><div class='n'>Diapositiva {i}</div>{''.join(body) or '<p class=note>(sin texto)</p>'}</div>")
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
