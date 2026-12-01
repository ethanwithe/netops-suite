"""
drive.py (servicio)
Vista tipo «drive» de los archivos de cada cliente: año > mes > cliente (superadmin: año > usuario > mes > cliente).
No duplica nada: se arma con los clientes, sus reportes generados, escaneos y fotos que ya están guardados.
"""
import datetime as dt
import io
import re
import unicodedata
from typing import Dict, List, Optional, Tuple

from sqlalchemy.orm import Session

from app import models
from app.services import client_access as ca
from app.services import retention

MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"]
IMG = re.compile(r"\.(?:jpe?g|png|webp|gif|bmp)$", re.I)
_SKIP_KEYS = {"proyecto", "proy", "sot", "cid", "cliente", "nombre", "nombre cliente"}


def _norm(s: str) -> str:
    return unicodedata.normalize("NFKD", str(s or "")).encode("ascii", "ignore").decode().lower().strip()


DEFAULT_FOLDER = "SOT {sot} CID {cid} {cliente}"
_FTOKEN = re.compile(r"([^{}]*)\{(\w+)\}")


def folder_name(c: models.Client, tpl: str = "") -> str:
    """«SOT 9854667 CID 9534678 NOMBRE» (lo que falte se omite). Cada contrata puede cambiar la plantilla."""
    vals = {"sot": (c.sot or "").strip(), "cid": (c.cid or "").strip(), "cliente": (c.nombre or "").strip().upper(),
            "proyecto": (c.proy or "").strip(), "fecha": (c.fecha or "").strip()}
    pieces = _FTOKEN.findall(tpl or DEFAULT_FOLDER)
    if not pieces or any(k not in vals for _, k in pieces):
        pieces = _FTOKEN.findall(DEFAULT_FOLDER)
    name = " ".join("".join(pre + vals[k] if vals[k] else "" for pre, k in pieces).split()) or "SIN DATOS"
    return re.sub(r'[\\/:*?"<>|\x00-\x1f]', " ", name).strip(" .")[:140]


def when(c: models.Client) -> dt.date:
    f = (c.fecha or "")[:10]
    try:
        return dt.date.fromisoformat(f)
    except ValueError:
        return (c.created_at or dt.datetime.utcnow()).date()


def scope_users(db: Session, actor: models.User) -> Optional[set]:
    """Usuarios cuyos clientes puede ver: solo él, o toda su contrata (admin/superadmin). None = todos (dueño)."""
    if actor.role == "owner":
        return None
    if actor.role in ("admin", "superadmin") and actor.tenant_id:
        return {u.id for u in db.query(models.User).filter(models.User.tenant_id == actor.tenant_id).all()}
    return {actor.id}


def clients_in_scope(db: Session, actor: models.User) -> List[Tuple[models.Client, List[str]]]:
    """[(cliente, [ids de participantes dentro del alcance])]"""
    ids = scope_users(db, actor)
    shares: Dict[str, List[str]] = {}
    for r in db.query(models.ClientShare).all():
        if ids is None or r.user_id in ids:
            shares.setdefault(r.client_id, []).append(r.user_id)
    rows = [c for c in db.query(models.Client).filter(models.Client.deleted_at.is_(None)).all() if c.id in shares]
    return [(c, shares[c.id]) for c in rows]


def scan_group(r: dict) -> str:
    """Carpeta de un escaneo: «escaneos» (Archivos escaneados) o una propia, con clave esc-<nombre>."""
    nm = (r.get("carpeta") or "").strip()
    slug = re.sub(r"[^a-z0-9]+", "-", _norm(nm)).strip("-")[:30] if nm else ""
    return f"esc-{slug}" if slug and slug != "archivos-escaneados" else "escaneos"


def client_files(db: Session, c: models.Client, versions: bool = False) -> List[dict]:
    """Archivos de la carpeta de un cliente: reportes, escaneos, ZIP, fotos y el archivo de datos."""
    out = []
    older: Dict[str, List[dict]] = {}
    for r in c.reportes or []:
        if r.get("tipo") == "anterior" and r.get("filename"):
            stem = re.sub(r"_anterior_\d{8}-\d{4}(?=\.)", "", r["filename"])
            older.setdefault(stem, []).append(r)
    for r in c.reportes or []:
        fn = r.get("filename")
        if not fn or r.get("tipo") == "anterior":
            continue
        d = {"name": fn, "label": r.get("nombre") or fn, "kind": r.get("tipo") or "reporte", "url": r.get("url") or "",
             "at": r.get("generado", ""), "by": r.get("por", ""), "source": "output",
             "group": scan_group(r) if r.get("tipo") == "escaneo" else "", "folder": r.get("carpeta") or "", "client_id": c.id}
        if versions and fn in older:
            d["older"] = [{"name": o["filename"], "label": o.get("nombre", ""), "url": o.get("url", ""), "at": o.get("generado", "")} for o in older[fn]]
        elif fn in older:
            d["older_count"] = len(older[fn])
        out.append(d)
    ws = [w.state for w in db.query(models.UserWorkspace).filter(models.UserWorkspace.client_id == c.id, models.UserWorkspace.key.like("foto:%")).all()]
    seen = set()
    for n in sorted(retention._names(ws)):
        if IMG.search(n) and n not in seen:
            seen.add(n)
            out.append({"name": n, "label": n, "kind": "foto", "url": f"/api/files/uploads/{n}", "at": "", "by": "", "source": "upload",
                        "group": "fotos", "client_id": c.id})
    out.sort(key=lambda d: (d["kind"] == "foto", d["at"] or ""), reverse=False)
    return out


def data_rows(c: models.Client) -> List[Tuple[str, str]]:
    """Orden: proyecto, SOT, CID, cliente y el resto, sin datos repetidos."""
    rows: List[Tuple[str, str]] = []
    seen_vals = set()

    def add(k, v):
        v = str(v or "").strip()
        if v and _norm(v) not in seen_vals:
            seen_vals.add(_norm(v))
            rows.append((k, v))
    add("Proyecto", c.proy)
    add("SOT", c.sot)
    add("CID", c.cid)
    add("Cliente", c.nombre)
    add("Contrata", c.contrata)
    add("Fecha", c.fecha)
    for k, v in (c.datos or {}).items():
        if _norm(k) in _SKIP_KEYS or isinstance(v, (dict, list)):
            continue
        add(str(k), v)
    return rows


def data_file(c: models.Client, fmt: str) -> Tuple[bytes, str, str]:
    """(contenido, nombre, tipo MIME) del archivo de datos del cliente en txt, docx o xlsx."""
    rows = data_rows(c)
    base = f"Datos - {folder_name(c)}"[:120]
    if fmt == "docx":
        from docx import Document
        d = Document()
        d.add_heading(folder_name(c), level=1)
        t = d.add_table(rows=0, cols=2)
        t.style = "Table Grid"
        for k, v in rows:
            cells = t.add_row().cells
            cells[0].text, cells[1].text = k, v
        buf = io.BytesIO()
        d.save(buf)
        return buf.getvalue(), base + ".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    if fmt == "xlsx":
        from openpyxl import Workbook
        wb = Workbook()
        ws = wb.active
        ws.title = "Datos"
        ws.append(["Campo", "Valor"])
        for k, v in rows:
            ws.append([k, v])
        ws.column_dimensions["A"].width = 28
        ws.column_dimensions["B"].width = 60
        buf = io.BytesIO()
        wb.save(buf)
        return buf.getvalue(), base + ".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    text = "\r\n".join(f"{k}: {v}" for k, v in rows) + "\r\n"
    return text.encode("utf-8-sig"), base + ".txt", "text/plain; charset=utf-8"
