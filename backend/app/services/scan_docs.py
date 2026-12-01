"""
scan_docs.py
Escanear documentos: mejora las fotos de una hoja (modo documento), arma el PDF (o deja imágenes) y arma el nombre
del archivo con la plantilla de cada usuario: «{tipo}_sot-{sot}_{cliente}».
"""
import io
import math
import re
import unicodedata
from collections import deque
from typing import List, Optional, Sequence, Tuple

import numpy as np

from PIL import Image, ImageDraw, ImageFilter, ImageOps
from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas

DEFAULT_TYPES = ["Acta de instalación", "Acta de conformidad", "Acta de retiro", "Acta de visita"]
DEFAULT_TEMPLATE = "{tipo}_sot-{sot}_{cliente}"
MODES = ("color_doc", "documento", "gris", "bn", "color", "original")
TOKENS = ("tipo", "sot", "cid", "cliente", "proyecto", "fecha")
_TOKEN = re.compile(r"\{(\w+)\}")
MAX_PX = 3000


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
    mode = raw.get("mode") if raw.get("mode") in MODES else "color_doc"
    fmt = raw.get("formato") if raw.get("formato") in ("pdf", "imagen") else "pdf"
    return {"types": types or list(DEFAULT_TYPES), "template": tpl, "mode": mode, "formato": fmt}


def _background(chan: Image.Image) -> np.ndarray:
    """Iluminación del papel (sin el texto): sirve para quitar arrugas, sombras y brillos."""
    w, h = chan.size
    k = max(1, max(w, h) // 200)
    small = chan.resize((max(16, w // k), max(16, h // k)), Image.Resampling.BILINEAR)
    small = small.filter(ImageFilter.MaxFilter(9)).filter(ImageFilter.GaussianBlur(4))   # el texto desaparece, queda la luz
    return np.asarray(small.resize((w, h), Image.Resampling.BICUBIC), dtype=np.float32)


def _levels(ratio: np.ndarray) -> np.ndarray:
    """Papel -> blanco puro, tinta -> oscura: lo que la sombra oscurece un poco sigue siendo blanco."""
    return np.clip((ratio - 0.42) / (0.90 - 0.42), 0.0, 1.0)


def _flat(img: Image.Image, color: bool = False) -> Image.Image:
    """Aplana la hoja como un escáner: sin arrugas ni sombras. color=True conserva sellos y firmas de color."""
    if color:
        chans = img.convert("RGB").split()
        out = []
        for ch in chans:
            g = np.asarray(ch, dtype=np.float32)
            out.append(_levels(g / np.maximum(_background(ch), 1.0)))
        arr = np.stack(out, axis=-1)
        # la tinta gris/negra queda neutra; el color fuerte (sello azul, firma) se mantiene
        return Image.fromarray((arr * 255).astype("uint8"), "RGB")
    g_img = ImageOps.grayscale(img)
    g = np.asarray(g_img, dtype=np.float32)
    return Image.fromarray((_levels(g / np.maximum(_background(g_img), 1.0)) * 255).astype("uint8"), "L")


def filter_mode(img: Image.Image, mode: str) -> Image.Image:
    """color_doc = color mejorado (papel blanco, sin arrugas) · documento = grises aplanado · gris · bn = blanco y negro ·
    color = tal cual · original = sin tocar."""
    if img.mode in ("RGBA", "LA", "P"):
        bg = Image.new("RGB", img.size, (255, 255, 255))
        rgba = img.convert("RGBA")
        bg.paste(rgba, mask=rgba.split()[-1])
        img = bg
    img = img.convert("RGB")
    img.thumbnail((MAX_PX, MAX_PX), Image.Resampling.LANCZOS)
    if mode in ("color", "original"):
        return img
    if mode == "gris":
        return ImageOps.autocontrast(ImageOps.grayscale(img), cutoff=1)
    if mode == "color_doc":
        return _flat(img, True).filter(ImageFilter.UnsharpMask(radius=1.4, percent=90, threshold=2))
    flat = _flat(img).filter(ImageFilter.UnsharpMask(radius=1.4, percent=120, threshold=2))
    if mode == "bn":
        return flat.point(lambda v: 255 if v > 170 else 0)
    return flat


# ---------------------------------------------------------------- recorte y enderezado automáticos
def _otsu(g: np.ndarray) -> float:
    hist, _ = np.histogram(g, bins=256, range=(0, 256))
    total = g.size
    sum_all = float(np.dot(np.arange(256), hist))
    wb = sb = 0.0
    best, thr = -1.0, 127.0
    for t in range(256):
        wb += hist[t]
        if wb == 0:
            continue
        wf = total - wb
        if wf == 0:
            break
        sb += t * hist[t]
        d = wb * wf * (sb / wb - (sum_all - sb) / wf) ** 2
        if d > best:
            best, thr = d, t
    return thr


def _largest_component(mask: np.ndarray):
    """(ys, xs) de la mayor región conectada (4 vecinos) de la máscara."""
    h, w = mask.shape
    flat = mask.ravel()
    seen = bytearray(h * w)
    best: List[int] = []
    for start in np.flatnonzero(flat):
        if seen[start]:
            continue
        comp = [int(start)]
        seen[start] = 1
        dq = deque([int(start)])
        while dq:
            p = dq.popleft()
            y, x = divmod(p, w)
            for q, ok in ((p - w, y > 0), (p + w, y < h - 1), (p - 1, x > 0), (p + 1, x < w - 1)):
                if ok and flat[q] and not seen[q]:
                    seen[q] = 1
                    comp.append(q)
                    dq.append(q)
        if len(comp) > len(best):
            best = comp
    arr = np.asarray(best, dtype=np.int64)
    return arr // w, arr % w


def _poly_area(pts: Sequence[Tuple[float, float]]) -> float:
    return abs(sum(pts[i][0] * pts[(i + 1) % 4][1] - pts[(i + 1) % 4][0] * pts[i][1] for i in range(4))) / 2


def _hull(points: np.ndarray) -> np.ndarray:
    """Envolvente convexa (cadena monótona) de puntos (x, y)."""
    pts = sorted(set(map(tuple, points.tolist())))
    if len(pts) <= 3:
        return np.asarray(pts, float)

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    lo, up = [], []
    for p in pts:
        while len(lo) >= 2 and cross(lo[-2], lo[-1], p) <= 0:
            lo.pop()
        lo.append(p)
    for p in reversed(pts):
        while len(up) >= 2 and cross(up[-2], up[-1], p) <= 0:
            up.pop()
        up.append(p)
    return np.asarray(lo[:-1] + up[:-1], float)


def _simplify(poly: np.ndarray, eps: float) -> np.ndarray:
    """Quita vértices casi alineados de un polígono convexo (deja unas pocas decenas)."""
    pts = [tuple(p) for p in poly]
    changed = True
    while changed and len(pts) > 4:
        changed = False
        best_i, best_d = -1, eps
        n = len(pts)
        for i in range(n):
            a, b, c = pts[i - 1], pts[i], pts[(i + 1) % n]
            den = math.hypot(c[0] - a[0], c[1] - a[1]) or 1.0
            d = abs((c[0] - a[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (c[1] - a[1])) / den
            if d < best_d:
                best_i, best_d = i, d
        if best_i >= 0:
            pts.pop(best_i)
            changed = True
    return np.asarray(pts, float)


def _quad_fit(g: np.ndarray, gx: np.ndarray, mask: np.ndarray, hull: np.ndarray):
    """Mejor cuadrilátero con vértices en la envolvente: dentro todo es «hoja», sus lados caen sobre bordes reales de la imagen
    (una hoja cruzada debajo o la punta de otra no suman, porque sus bordes no coinciden con los lados)."""
    h, w = g.shape
    n = len(hull)
    if n < 4:
        return None, 0.0
    small = Image.fromarray((mask * 255).astype("uint8")).resize((64, 64), Image.Resampling.BILINEAR)
    ms = np.asarray(small) > 127
    k = 64.0 / w, 64.0 / h
    best, best_s = None, 0.0
    for i in range(n):
        for j in range(i + 1, n):
            for l in range(j + 1, n):
                for m in range(l + 1, n):
                    q = hull[[i, j, l, m]]
                    area = _poly_area([tuple(p) for p in q])
                    if area < 0.12 * h * w:
                        continue
                    # ángulos razonables (una hoja en perspectiva no tiene esquinas muy agudas)
                    ok = True
                    for t in range(4):
                        a, b, c = q[t - 1], q[t], q[(t + 1) % 4]
                        v1, v2 = a - b, c - b
                        cosang = float(np.dot(v1, v2) / ((np.linalg.norm(v1) * np.linalg.norm(v2)) or 1))
                        if abs(cosang) > 0.62:        # fuera de ~52°..128°
                            ok = False
                            break
                    if not ok:
                        continue
                    poly = Image.new("L", (64, 64), 0)
                    ImageDraw.Draw(poly).polygon([(float(x * k[0]), float(y * k[1])) for x, y in q], fill=255)
                    pm = np.asarray(poly) > 127
                    inside = int(pm.sum())
                    if inside < 20:
                        continue
                    cover = float((pm & ms).sum()) / inside
                    if cover < 0.9:
                        continue
                    s = area * cover ** 8
                    if s > best_s * 0.55:             # solo los candidatos que compiten pasan a la prueba de bordes
                        edge = _edge_support(g, gx, q)
                        sc = (area / (h * w)) * cover ** 8 * (0.25 + 0.75 * edge)
                        if sc > best_s:
                            best, best_s = q, sc
    if best is None:
        return None, 0.0
    return best, best_s


def _edge_support(g: np.ndarray, gmag: np.ndarray, q: np.ndarray) -> float:
    """Parte de los lados del cuadrilátero que cae sobre un borde claro de la imagen (0..1)."""
    h, w = g.shape
    hits = tot = 0
    for t in range(4):
        a, b = q[t], q[(t + 1) % 4]
        for u in np.linspace(0.08, 0.92, 24):
            x, y = a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u
            x0, x1, y0, y1 = int(max(0, x - 2)), int(min(w, x + 3)), int(max(0, y - 2)), int(min(h, y + 3))
            if x1 <= x0 or y1 <= y0:
                continue
            tot += 1
            if gmag[y0:y1, x0:x1].max() > EDGE_MIN:
                hits += 1
    return hits / tot if tot else 0.0


EDGE_MIN = 9.0           # diferencia de brillo (0..255, ya suavizada) que cuenta como borde real
MIN_CONTRAST = 18.0      # la hoja debe verse más clara que lo que la rodea
MIN_EDGE = 0.55


def detect_corners(img: Image.Image) -> Optional[List[List[float]]]:
    """Esquinas de la hoja (arriba-izq, arriba-der, abajo-der, abajo-izq) en 0..1, o None si no hay una hoja clara
    (apuntar al vacío, a una pared lisa o a una mesa no devuelve nada)."""
    small = ImageOps.exif_transpose(img).convert("RGB")
    small.thumbnail((200, 200), Image.Resampling.BILINEAR)
    g_img = ImageOps.grayscale(small).filter(ImageFilter.GaussianBlur(1.2))
    g = np.asarray(g_img, dtype=np.float64)
    h, w = g.shape
    if h < 20 or w < 20:
        return None
    if g.std() < 12:                                        # imagen casi lisa: no hay nada que escanear
        return None
    dx = np.abs(np.diff(g, axis=1, prepend=g[:, :1]))
    dy = np.abs(np.diff(g, axis=0, prepend=g[:1, :]))
    gmag = np.maximum(dx, dy)
    otsu = _otsu(g)
    best, best_score, best_mask = None, 0.0, None
    for thr in (otsu * 0.85, otsu, min(235.0, otsu * 1.15)):
        mask = g > thr
        m_img = Image.fromarray((mask * 255).astype("uint8"))
        m_img = m_img.filter(ImageFilter.MinFilter(5)).filter(ImageFilter.MaxFilter(5))   # corta uniones finas (dedos, puntas, sombras)
        mask = np.asarray(m_img) > 127
        if mask.sum() < 0.12 * h * w:
            continue
        ys, xs = _largest_component(mask)
        if len(xs) < 0.12 * h * w or len(xs) > 0.97 * h * w:
            continue
        comp = np.zeros_like(mask)
        comp[ys, xs] = True
        edge_pts = comp & ~np.asarray(Image.fromarray((comp * 255).astype("uint8")).filter(ImageFilter.MinFilter(3))).astype(bool)
        ey, ex = np.nonzero(edge_pts)
        if len(ex) < 12:
            continue
        hull = _simplify(_hull(np.stack([ex, ey], 1).astype(float)), 1.2)
        if len(hull) > 22:
            hull = _simplify(hull, 2.5)
        q, sc = _quad_fit(g, gmag, comp, hull)
        if q is None or sc <= best_score:
            continue
        # no es una hoja si no se distingue de lo que la rodea o sus lados no son bordes reales
        edge = _edge_support(g, gmag, q)
        qi = Image.new("L", (w, h), 0)
        ImageDraw.Draw(qi).polygon([(float(x), float(y)) for x, y in q], fill=255)
        inside = np.asarray(qi) > 127
        ring = np.asarray(qi.filter(ImageFilter.MaxFilter(15))) > 127
        ring &= ~inside
        if inside.sum() < 50 or ring.sum() < 30:
            ring_mean = g[~inside].mean() if (~inside).any() else g.mean()
        else:
            ring_mean = g[ring].mean()
        contrast = float(g[inside].mean() - ring_mean)
        if edge < MIN_EDGE or contrast < MIN_CONTRAST:
            continue
        best, best_score, best_mask = q, sc, comp
    if best is None:
        return None
    quad = order_corners(best.tolist())
    cx = sum(p[0] for p in quad) / 4
    cy = sum(p[1] for p in quad) / 4
    out = []
    for x, y in quad:
        x, y = x + (cx - x) * 0.012, y + (cy - y) * 0.012
        out.append([round(float(min(1, max(0, (x + 0.5) / w))), 4), round(float(min(1, max(0, (y + 0.5) / h))), 4)])
    return out


def order_corners(c: Sequence[Sequence[float]]) -> List[List[float]]:
    """Ordena 4 puntos como TL, TR, BR, BL (por si el usuario los cruzó al arrastrar)."""
    pts = [list(map(float, p)) for p in c]
    s = [p[0] + p[1] for p in pts]
    d = [p[0] - p[1] for p in pts]
    return [pts[s.index(min(s))], pts[d.index(max(d))], pts[s.index(max(s))], pts[d.index(min(d))]]


def _persp_coeffs(src_quad, w: int, h: int):
    """Coeficientes PIL para mapear el rectángulo de salida w×h a la hoja inclinada."""
    dst = [(0, 0), (w, 0), (w, h), (0, h)]
    A, B = [], []
    for (x, y), (u, v) in zip(dst, src_quad):
        A.append([x, y, 1, 0, 0, 0, -u * x, -u * y]); B.append(u)
        A.append([0, 0, 0, x, y, 1, -v * x, -v * y]); B.append(v)
    return np.linalg.solve(np.asarray(A, float), np.asarray(B, float)).tolist()


def warp(img: Image.Image, corners: Sequence[Sequence[float]]) -> Image.Image:
    """Recorta y endereza (corrige la perspectiva) la hoja marcada por 4 esquinas normalizadas."""
    W, H = img.size
    q = [(x * W, y * H) for x, y in order_corners(corners)]
    dist = lambda a, b: math.hypot(a[0] - b[0], a[1] - b[1])   # noqa: E731
    ow = int(max(dist(q[0], q[1]), dist(q[3], q[2])))
    oh = int(max(dist(q[0], q[3]), dist(q[1], q[2])))
    if ow < 40 or oh < 40:
        return img
    k = min(1.0, MAX_PX / max(ow, oh))
    ow, oh = max(40, int(ow * k)), max(40, int(oh * k))
    return img.transform((ow, oh), Image.PERSPECTIVE, _persp_coeffs(q, ow, oh), Image.Resampling.BICUBIC, fillcolor=(255, 255, 255))


def skew_angle(img: Image.Image) -> float:
    """Grados que hay que girar para que las líneas de texto queden horizontales (0 si no se nota)."""
    s = ImageOps.grayscale(img)
    s.thumbnail((420, 420), Image.Resampling.BILINEAR)
    g = np.asarray(s, dtype=np.float64)
    if g.size < 2500:
        return 0.0
    ink = Image.fromarray(((g < _otsu(g)) * 255).astype("uint8"))

    def score(a):
        r = np.asarray(ink.rotate(a, resample=Image.Resampling.NEAREST, expand=False), dtype=np.float64) / 255
        return float(np.var(r.sum(axis=1)))
    base = score(0)
    if base <= 0:
        return 0.0
    coarse = max(np.arange(-10, 10.01, 1.0), key=score)
    fine = max(np.arange(coarse - 1, coarse + 1.01, 0.25), key=score)
    if abs(fine) < 0.4 or score(fine) < base * 1.04:
        return 0.0
    return float(fine)


def process_page(img: Image.Image, mode: str = "color_doc", rot: int = 0, corners: Optional[Sequence[Sequence[float]]] = None,
                 auto: bool = True) -> Tuple[Image.Image, str]:
    """Foto de una hoja -> página limpia. Devuelve (imagen, cómo se recortó: 'manual' | 'auto' | 'enderezada' | 'ninguno')."""
    img = ImageOps.exif_transpose(img)
    if img.mode not in ("RGB", "L"):
        bg = Image.new("RGB", img.size, (255, 255, 255))
        rgba = img.convert("RGBA")
        bg.paste(rgba, mask=rgba.split()[-1])
        img = bg
    img = img.convert("RGB")
    img.thumbnail((MAX_PX * 3 // 2, MAX_PX * 3 // 2), Image.Resampling.LANCZOS)
    if rot % 360:
        img = img.rotate(-(rot % 360), expand=True)
    if mode == "original":              # «dejar original»: la foto tal cual, sin recorte ni filtro
        return filter_mode(img, "original"), "original"
    how = "ninguno"
    c = corners if corners and len(corners) == 4 else (detect_corners(img) if auto else None)
    if c:
        img, how = warp(img, c), ("manual" if corners else "auto")
    elif auto:
        a = skew_angle(img)
        if a:
            img = img.rotate(a, resample=Image.Resampling.BICUBIC, expand=True, fillcolor=(255, 255, 255))
            how = "enderezada"
    return filter_mode(img, mode), how


def to_jpeg(img: Image.Image, quality: int = 92) -> bytes:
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
