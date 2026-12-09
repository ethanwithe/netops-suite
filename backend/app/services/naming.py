"""
naming.py
Nombres de archivo para los PDF generados (sin dependencias externas).

Reporte fotográfico:  ISD-RECORRIDO-<0cid>_<0sot>-<versión>.pdf
Ejemplo:              ISD-RECORRIDO-09866_02334-01.pdf

Los nombres salen de una plantilla con {campos} (ver TOKENS) que el administrador puede cambiar (para todos o solo
para él). Este archivo también viaja en el paquete de generación sin conexión (Pyodide): solo usa la librería estándar.
"""

import re
import datetime as dt
from typing import Optional

# Caracteres no permitidos en nombres de archivo (Windows/Linux/macOS)
_INVALID_CHARS = re.compile(r'[\\/:*?"<>|\x00-\x1f\x7f]')
_SPACES = re.compile(r"\s+")
# "SOT-123", "sot 123", "SOT: 123", "SOT#123" -> "123"
_SOT_PREFIX = re.compile(r"^\s*SOT\s*[-_:.#]*\s*", re.IGNORECASE)

MAX_PART_LEN = 100


def clean_part(text: Optional[str]) -> str:
    """Quita caracteres inválidos, colapsa espacios y recorta bordes."""
    text = _INVALID_CHARS.sub(" ", str(text or ""))
    text = _SPACES.sub(" ", text).strip(" .")
    return text[:MAX_PART_LEN].rstrip(" .")


def build_report_filename(
    sot: Optional[str],
    cliente: Optional[str],
    prefix: str = "RF",
    ext: str = ".pdf",
    now: Optional[dt.datetime] = None,
) -> str:
    """
    Arma el nombre del PDF a partir de los datos del reporte.

    - SOT con o sin el prefijo "SOT" -> siempre "SOT-<número>".
    - Respeta mayúsculas/minúsculas y espacios que escribió el usuario.
    - Si falta un dato, simplemente se omite esa parte.
    - Si faltan ambos, usa la fecha y hora para no pisar otros archivos.
    """
    parts = [prefix]

    sot_clean = clean_part(_SOT_PREFIX.sub("", str(sot or "")))
    if sot_clean:
        parts.append(f"SOT-{sot_clean}")

    cliente_clean = clean_part(cliente)
    if cliente_clean:
        parts.append(cliente_clean)

    if len(parts) == 1:
        now = now or dt.datetime.now()
        parts.append(now.strftime("%Y%m%d_%H%M%S"))

    return "_".join(parts) + ext


def build_checklist_filename(sot, cliente, now=None):
    """checklist_sot_<sot>-<cliente>.pdf  (ej. checklist_sot_98765432-NOMBRE DEL CLIENTE.pdf)"""
    sot_clean = clean_part(_SOT_PREFIX.sub("", str(sot or "")))
    cliente_clean = clean_part(cliente)
    if not sot_clean and not cliente_clean:
        now = now or dt.datetime.now()
        return "checklist_" + now.strftime("%Y%m%d_%H%M%S") + ".pdf"
    name = "checklist"
    if sot_clean:
        name += f"_sot_{sot_clean}"
    if cliente_clean:
        name += ("-" if sot_clean else "_") + cliente_clean
    return name + ".pdf"


def build_recorrido_filename(sot, cid, version="01", now=None):
    """ISD-RECORRIDO-<SOT>-<CID>-<versión>.pdf  (ej. ISD-RECORRIDO-9878773-1234567-01.pdf).

    Si falta la SOT o el CID, esa parte se omite. La versión se rellena a 2 dígitos (1 -> 01).
    """
    sot_clean = clean_part(_SOT_PREFIX.sub("", str(sot or "")))
    cid_clean = clean_part(cid)
    v = clean_part(version) or "01"
    if v.isdigit():
        v = v.zfill(2)
    parts = ["ISD", "RECORRIDO"]
    if sot_clean:
        parts.append(sot_clean)
    if cid_clean:
        parts.append(cid_clean)
    if not sot_clean and not cid_clean:
        now = now or dt.datetime.now()
        parts.append(now.strftime("%Y%m%d_%H%M%S"))
    parts.append(v)
    return "-".join(parts) + ".pdf"


# ------------------------------------------------------------------ plantillas de nombre
KINDS = {
    "recorrido": "Reporte fotográfico",
    "pj": "Poder Judicial",
    "checklist": "CheckList (PDF y Word)",
    "grafica": "Gráfica (PDF y PowerPoint)",
}
DEFAULT_TEMPLATES = {
    "recorrido": "ISD-RECORRIDO-{cid0}_{sot0}-{version}",
    "pj": "ID_{sotp}_{sede}",
    "checklist": "checklist[_sot_{sot}][-{cliente}]",
    "grafica": "{nombre}",
}
TOKENS = {
    "sot": "SOT (sin el texto «SOT»)",
    "sot0": "SOT con un 0 delante",
    "sotp": "SOT-<número>",
    "cid": "CID",
    "cid0": "CID con un 0 delante",
    "cliente": "Nombre del cliente",
    "sede": "Sede",
    "proy": "Proyecto",
    "contrata": "Contrata",
    "version": "Versión",
    "nombre": "Nombre del documento",
    "fecha": "Fecha de hoy (AAAAMMDD)",
    "hora": "Hora (HHMMSS)",
}
MAX_TPL_LEN = 200
_TOKEN_RE = re.compile(r"\{(\w+)\}")
_GROUP_RE = re.compile(r"\[([^\[\]]*)\]")
_SEP_RUN = re.compile(r"([-_. ])[-_. ]+")


def clean_template(tpl: Optional[str], kind: str = "") -> str:
    """Plantilla válida (sin caracteres prohibidos, solo campos conocidos) o '' si no sirve."""
    t = _INVALID_CHARS.sub("", str(tpl or "")).strip()[:MAX_TPL_LEN]
    t = re.sub(r"\.(pdf|docx|pptx)$", "", t, flags=re.IGNORECASE)
    if not t or not _TOKEN_RE.search(t) and not t.strip("-_. "):
        return ""
    return t if all(k in TOKENS for k in _TOKEN_RE.findall(t)) else ""


def _digits0(value) -> str:
    v = clean_part(value)
    return "0" + v if v else ""


def template_values(data: dict, now: Optional[dt.datetime] = None) -> dict:
    now = now or dt.datetime.now()
    sot = clean_part(_SOT_PREFIX.sub("", str(data.get("sot") or "")))
    cid = clean_part(data.get("cid"))
    v = clean_part(data.get("version")) or ""
    if v.isdigit():
        v = v.zfill(2)
    return {
        "sot": sot, "sot0": "0" + sot if sot else "", "sotp": "SOT-" + sot if sot else "",
        "cid": cid, "cid0": "0" + cid if cid else "",
        "cliente": clean_part(data.get("cliente")), "sede": clean_part(data.get("sede")), "proy": clean_part(data.get("proy")),
        "contrata": clean_part(data.get("contrata")), "version": v, "nombre": clean_part(data.get("nombre")),
        "fecha": now.strftime("%Y%m%d"), "hora": now.strftime("%H%M%S"),
    }


def render_name(tpl: Optional[str], kind: str, data: dict, ext: str = ".pdf", now: Optional[dt.datetime] = None) -> str:
    """Nombre final. [ ... ] = parte opcional (se omite si algún campo de adentro está vacío)."""
    t = clean_template(tpl, kind) or DEFAULT_TEMPLATES[kind]
    vals = template_values(data, now)

    def group(m):
        toks = _TOKEN_RE.findall(m.group(1))
        return m.group(1) if all(vals.get(k) for k in toks) else ""

    used = [k for k in _TOKEN_RE.findall(t) if k not in ("fecha", "hora", "version")]
    t = _GROUP_RE.sub(group, t)
    name = _TOKEN_RE.sub(lambda m: vals.get(m.group(1), ""), t)
    name = _SEP_RUN.sub(r"\1", name).strip("-_. ")
    name = clean_part(name)
    if not name or (used and not any(vals.get(k) for k in used)):
        name = clean_part((name + "_" if name else "") + (now or dt.datetime.now()).strftime("%Y%m%d_%H%M%S"))
    return name + ext
