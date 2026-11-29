"""
scan_docs.py
Escanear documentos: mejora las fotos de una hoja (modo documento), arma el PDF (o deja imágenes) y arma el nombre
del archivo con la plantilla de cada usuario: «{tipo}_sot-{sot}_{cliente}».
"""
import io
import re
import unicodedata
from typing import List, Optional

from PIL import Image, ImageFilter, ImageOps
from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas

DEFAULT_TYPES = ["Acta de instalación", "Acta de conformidad", "Acta de retiro", "Acta de visita"]
DEFAULT_TEMPLATE = "{tipo}_sot-{sot}_{cliente}"
MODES = ("color", "gris", "documento")
TOKENS = ("tipo", "sot", "cid", "cliente", "proyecto", "fecha")
_TOKEN = re.compile(r"\{(\w+)\}")
MAX_PX = 2400


def slug(text: str, keep_case: bool = True) -> str:
    """«Acta de instalación» -> «Acta_de_instalacion» (sin tildes ni caracteres que Windows no admite)."""
    t = unicodedata.normalize("NFKD", str(text or "")).encode("ascii", "ignore").decode()
    t = re.sub(r'[\\/:*?"<>|\x00-\x1f]', " ", t)
    t = re.sub(r"\s+", "_", t.strip(" ._"))
    return t if keep_case else t.lower()


def build_name(template: str, vals: dict) -> str:
    """Cada parte entre «_» se omite si le falta un dato (la SOT no es obligatoria)."""
    tpl = template if _TOKEN.search(template or "") else DEFAULT_TEMPLATE
    parts = []
    for part in tpl.split("_"):
        miss = False

        def rep(m):
            nonlocal miss
            v = slug(vals.get(m.group(1), ""))
            if not v:
                miss = True
            return v
        out = _TOKEN.sub(rep, part)
        if out and not miss:
            parts.append(out)
    name = "_".join(parts).strip("_")
    return (name or "documento")[:150]


def clean_prefs(raw: Optional[dict]) -> dict:
    raw = raw or {}
    types, seen = [], set()
    for t in raw.get("types") or DEFAULT_TYPES:
        t = re.sub(r"\s+", " ", str(t)).strip()[:60]
        if t and t.lower() not in seen:
            seen.add(t.lower())
            types.append(t)
    tpl = str(raw.get("template") or DEFAULT_TEMPLATE).strip()[:120]
    if not _TOKEN.search(tpl) or any(m not in TOKENS for m in _TOKEN.findall(tpl)):
        tpl = DEFAULT_TEMPLATE
    mode = raw.get("mode") if raw.get("mode") in MODES else "documento"
    fmt = raw.get("formato") if raw.get("formato") in ("pdf", "imagen") else "pdf"
    return {"types": types or list(DEFAULT_TYPES), "template": tpl, "mode": mode, "formato": fmt}


def enhance(img: Image.Image, mode: str) -> Image.Image:
    """color = tal cual · gris = escala de grises · documento = gris, fondo blanco y texto nítido (como un escáner)."""
    img = ImageOps.exif_transpose(img)
    if img.mode in ("RGBA", "LA", "P"):
        bg = Image.new("RGB", img.size, (255, 255, 255))
        rgba = img.convert("RGBA")
        bg.paste(rgba, mask=rgba.split()[-1])
        img = bg
    img = img.convert("RGB")
    img.thumbnail((MAX_PX, MAX_PX), Image.Resampling.LANCZOS)
    if mode == "color":
        return img
    g = ImageOps.grayscale(img)
    if mode == "gris":
        return ImageOps.autocontrast(g, cutoff=1)
    # documento: se quita la sombra (fondo desenfocado), se normaliza y se afina
    bg = g.filter(ImageFilter.GaussianBlur(max(8, g.width // 40)))
    from PIL import ImageChops
    ink = ImageChops.subtract(bg, g).point(lambda v: min(255, v * 3))     # lo más oscuro que el fondo local es tinta
    flat = ImageChops.invert(ink)
    flat = ImageOps.autocontrast(flat, cutoff=2)
    flat = flat.point(lambda v: 255 if v > 215 else int(v * 0.85))
    return flat.filter(ImageFilter.UnsharpMask(radius=1.2, percent=110, threshold=3))


def to_jpeg(img: Image.Image, quality: int = 88) -> bytes:
    buf = io.BytesIO()
    (img if img.mode in ("RGB", "L") else img.convert("RGB")).save(buf, "JPEG", quality=quality, optimize=False)
    return buf.getvalue()


def build_pdf(pages: List[Image.Image]) -> bytes:
    """Una hoja A4 por imagen, ajustada con margen pequeño."""
    out = io.BytesIO()
    c = canvas.Canvas(out, pagesize=A4)
    W, H = A4
    m = 18
    for im in pages:
        landscape = im.width > im.height * 1.15
        pw, ph = (H, W) if landscape else (W, H)
        c.setPageSize((pw, ph))
        k = min((pw - 2 * m) / im.width, (ph - 2 * m) / im.height)
        w, h = im.width * k, im.height * k
        c.drawImage(ImageReader(io.BytesIO(to_jpeg(im))), (pw - w) / 2, (ph - h) / 2, width=w, height=h)
        c.showPage()
    c.save()
    return out.getvalue()
