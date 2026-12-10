"""
drive.py (servicio)
Vista tipo «drive» de los archivos de cada cliente: año > mes > cliente (superadmin: año > usuario > mes > cliente).
No duplica nada: se arma con los clientes, sus reportes generados, escaneos y fotos que ya están guardados.
"""
import datetime as dt
import io
import os
import re
import unicodedata
from typing import Dict, List, Optional, Tuple

from sqlalchemy import or_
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


def _slug(t: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", _norm(t or "")).strip("-")[:24]


def group_label(g: str) -> str:
    """Nombre de una carpeta de fotos: «fotos» -> Fotos; «fotos.cliente» -> FOTOS_LADO_CLIENTE; «….orig» -> Originales."""
    from app.services.zip_plans import _lado_folder, lado_label
    parts = g.split(".")
    if parts[-1] == "orig":
        return "Originales"
    if len(parts) > 1:
        return _lado_folder(lado_label(parts[1].replace("-", "_")))
    return "Fotos"


def photo_files(db: Session, c: models.Client, trashed: bool = False) -> List[dict]:
    """Fotos de la carpeta: salen de las ventanas de fotos del cliente, ordenadas como en el ZIP de evidencia
    (Fotos > FOTOS_LADO_… > Originales), con nombres cortos unidos con guion bajo."""
    from app.services.zip_plans import short_name
    rows = db.query(models.UserWorkspace).filter(models.UserWorkspace.client_id == c.id, or_(models.UserWorkspace.key.like("foto:%"), models.UserWorkspace.key == "pj", models.UserWorkspace.key.like("pj:%"))).all()
    out, seen, used = [], set(), set()
    for w in rows:
        st = w.state if isinstance(w.state, dict) else {}
        for e in st.get("extras") or []:
            if not isinstance(e, dict) or not e.get("path"):
                continue
            name = os.path.basename(str(e["path"]))
            if not IMG.search(name) or name in seen:
                continue
            seen.add(name)
            if (e.get("trashed") is True) != trashed:
                continue
            nm = str(e.get("nombre") or "foto")
            orig = bool(re.search(r"\(\s*original\s*\)\s*$", nm, re.I))
            lado = _slug(str(e.get("lado") or ""))
            group = "fotos" + (f".{lado}" if lado else "") + (".orig" if orig else "")
            ext = os.path.splitext(name)[1].lower() or ".jpg"
            base, k, label = short_name(re.sub(r"\s*\(\s*original\s*\)\s*$", "", nm, flags=re.I)), 1, ""    # la carpeta Originales ya lo indica
            while True:
                label = f"{base}{'' if k == 1 else f'_{k}'}{ext}"
                if (group, label) not in used:
                    break
                k += 1
            used.add((group, label))
            out.append({"name": name, "label": label, "kind": "foto", "url": f"/api/files/uploads/{name}", "at": "", "by": "",
                        "source": "upload", "group": group, "client_id": c.id, "trashed": trashed})
    if not trashed:                      # fotos que solo aparecen dentro de las celdas del reporte (formato antiguo)
        for n in sorted(retention._names([w.state for w in rows])):
            if IMG.search(n) and n not in seen:
                seen.add(n)
                stem, ext = os.path.splitext(n)
                label, k = short_name(stem) + ext.lower(), 1
                while ("fotos", label) in used:
                    k += 1
                    label = f"{short_name(stem)}_{k}{ext.lower()}"
                used.add(("fotos", label))
                out.append({"name": n, "label": label, "kind": "foto", "url": f"/api/files/uploads/{n}", "at": "", "by": "",
                            "source": "upload", "group": "fotos", "client_id": c.id, "trashed": False})
    return out


def client_files(db: Session, c: models.Client, versions: bool = False, trashed: bool = False) -> List[dict]:
    """Archivos de la carpeta de un cliente: reportes, escaneos, fotos y el archivo de datos.
    trashed=True devuelve solo lo que está en la papelera de la carpeta."""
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
        if bool(r.get("trashed_at")) != trashed:
            continue
        # el ZIP de evidencia no se lista aparte: las mismas fotos están en la carpeta «Fotos» y la carpeta se descarga en ZIP
        if fn.lower().endswith(".zip") and str(r.get("nombre") or "").startswith("Evidencia"):
            continue
        d = {"name": fn, "label": r.get("nombre") or fn, "kind": r.get("tipo") or "reporte", "url": r.get("url") or "",
             "at": r.get("generado", ""), "by": r.get("por", ""), "source": "output",
             "group": scan_group(r) if r.get("tipo") == "escaneo" else "", "folder": r.get("carpeta") or "", "client_id": c.id,
             "trashed": trashed}
        if versions and fn in older:
            d["older"] = [{"name": o["filename"], "label": o.get("nombre", ""), "url": o.get("url", ""), "at": o.get("generado", "")} for o in older[fn]]
        elif fn in older:
            d["older_count"] = len(older[fn])
        out.append(d)
    out += photo_files(db, c, trashed)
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
