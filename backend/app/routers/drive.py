"""
drive.py (router)
«Archivos»: carpetas año > mes > cliente (superadmin/admin: año > usuario > mes > cliente), búsqueda, descarga de un
archivo o de una carpeta completa en ZIP, versiones anteriores y archivo de datos del cliente (txt, Word o Excel).
La ruta de una carpeta es una lista de partes: y:2026 / u:<usuario> / m:2026-11 / c:<cliente>.
"""
import datetime as dt
import os
import re
import tempfile
import zipfile
from typing import Dict, List, Optional
from urllib.parse import quote, unquote

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy import or_
from sqlalchemy.orm import Session
from starlette.background import BackgroundTask

from app import models
from app.auth import current_user
from app.database import get_db
from app.services import drive as D
from app.services import filestore

router = APIRouter(prefix="/api/drive", tags=["drive"])
MAX_ZIP_FILES = 3000
GROUPS = {"fotos": "Fotos", "escaneos": "Archivos escaneados", "papelera": "Papelera"}


def _tpl(db: Session, actor: models.User) -> str:
    t = db.get(models.Tenant, actor.tenant_id) if actor.tenant_id and actor.role != "owner" else None
    return ((t.theme or {}).get("drive_folder") or "") if t else ""


def _is_staff(u: models.User) -> bool:
    return u.role in ("admin", "superadmin", "owner")


def _parse(path: str) -> Dict[str, str]:
    parts = {}
    for seg in [s for s in (path or "").split("/") if s]:
        k, _, v = seg.partition(":")
        if k in ("y", "u", "m", "c", "g") and v:
            parts[k] = v
    return parts


def _users(db: Session, ids) -> Dict[str, str]:
    return {u.id: (u.full_name or u.username) for u in db.query(models.User).filter(models.User.id.in_(list(ids))).all()} if ids else {}


def _filter(rows, parts):
    out = []
    for c, uids in rows:
        d = D.when(c)
        if "y" in parts and str(d.year) != parts["y"]:
            continue
        if "m" in parts and f"{d.year:04d}-{d.month:02d}" != parts["m"]:
            continue
        if "u" in parts and parts["u"] not in uids:
            continue
        if "c" in parts and c.id != parts["c"]:
            continue
        out.append((c, uids))
    return out


def _levels(actor) -> List[str]:
    return ["y", "u", "m", "c"] if _is_staff(actor) else ["y", "m", "c"]


def _crumbs(db, actor, parts):
    out = [{"name": "Archivos", "path": ""}]
    acc = []
    names = _users(db, [parts["u"]]) if "u" in parts else {}
    for lv in _levels(actor):
        if lv not in parts:
            break
        acc.append(f"{lv}:{parts[lv]}")
        label = parts[lv]
        if lv == "u":
            label = names.get(parts[lv], "Usuario")
        elif lv == "m":
            y, m = parts[lv].split("-")
            label = f"{m} - {D.MONTHS[int(m) - 1].capitalize()}"
        elif lv == "c":
            c = db.get(models.Client, parts[lv])
            label = D.folder_name(c, _tpl(db, actor)) if c else "Cliente"
        out.append({"name": label, "path": "/".join(acc)})
    if "g" in parts and "c" in parts:
        acc.append(f"g:{parts['g']}")
        label = GROUPS.get(parts["g"])
        if parts["g"].startswith("fotos."):          # Fotos > FOTOS_LADO_… > Originales: una miga por nivel
            acc.pop()
            segs = parts["g"].split(".")
            for i in range(1, len(segs) + 1):
                key = ".".join(segs[:i])
                out.append({"name": D.group_label(key), "path": "/".join(acc + [f"g:{key}"])})
            return out
        if not label:
            cc = db.get(models.Client, parts["c"])
            label = next((r.get("carpeta") for r in (cc.reportes or []) if r.get("carpeta") and D.scan_group(r) == parts["g"]), parts["g"]) if cc else parts["g"]
        out.append({"name": label, "path": "/".join(acc)})
    return out


@router.get("/list")
def list_folder(path: str = "", q: str = "", versions: bool = False, actor: models.User = Depends(current_user), db: Session = Depends(get_db)):
    parts = _parse(path)
    levels = _levels(actor)
    rows = _filter(D.clients_in_scope(db, actor), parts)
    ql = D._norm(q)
    if ql:
        def hit(c):
            hay = D._norm(f"{c.sot} {c.cid} {c.nombre} {c.proy} {D.folder_name(c, _tpl(db, actor))} " + " ".join(r.get("filename", "") + " " + r.get("nombre", "") for r in (c.reportes or [])))
            return ql in hay
        rows = [(c, u) for c, u in rows if hit(c)]
    crumbs = _crumbs(db, actor, parts)
    # nivel actual = primer nivel que aún no está en la ruta
    nxt = next((lv for lv in levels if lv not in parts), None)
    folders: List[dict] = []
    if nxt is None:                       # dentro de la carpeta de un cliente: sus archivos
        if not rows:
            raise HTTPException(404, "La carpeta no existe.")
        c = rows[0][0]
        g = parts.get("g", "")
        base = path.strip("/")
        if g == "papelera":
            tr = D.client_files(db, c, versions, trashed=True)
            return {"crumbs": crumbs, "folders": [], "files": tr, "level": "files", "client_id": c.id, "datos": [], "trash": True}
        allf = D.client_files(db, c, versions)
        if g:
            files = [f for f in allf if f.get("group") == g]
            kids: Dict[str, int] = {}
            if g == "fotos" or g.startswith("fotos."):       # subcarpetas: FOTOS_LADO_… y, dentro, Originales
                depth = len(g.split("."))
                for f in allf:
                    fg = f.get("group") or ""
                    if fg.startswith(g + ".") and len(fg.split(".")) > depth:
                        k = ".".join(fg.split(".")[:depth + 1])
                        kids[k] = kids.get(k, 0) + 1
            folders = [{"name": D.group_label(k), "key": k, "path": f"{base.rsplit('/g:', 1)[0]}/g:{k}", "count": n, "unit": "archivo(s)", "last": "", "group": k}
                       for k, n in sorted(kids.items())]
        else:
            files = [f for f in allf if not f.get("group")]
            n_fotos = sum(1 for f in allf if (f.get("group") or "").startswith("fotos"))
            if n_fotos:
                folders.append({"name": "Fotos", "key": "fotos", "path": f"{base}/g:fotos", "count": n_fotos, "unit": "archivo(s)", "last": "", "group": "fotos"})
            n_esc = sum(1 for f in allf if f.get("group") == "escaneos")
            if n_esc:
                folders.append({"name": "Archivos escaneados", "key": "escaneos", "path": f"{base}/g:escaneos", "count": n_esc, "unit": "archivo(s)", "last": "", "group": "escaneos"})
            custom: Dict[str, dict] = {}
            for f in allf:
                k = f.get("group") or ""
                if k.startswith("esc-"):
                    e = custom.setdefault(k, {"name": f.get("folder") or k, "key": k, "path": f"{base}/g:{k}", "count": 0, "unit": "archivo(s)", "last": "", "group": k})
                    e["count"] += 1
            folders.extend(custom.values())
            n_tr = len(D.client_files(db, c, trashed=True))
            if n_tr:
                folders.append({"name": "Papelera", "key": "papelera", "path": f"{base}/g:papelera", "count": n_tr, "unit": "archivo(s)", "last": "", "group": "papelera", "trash": True})
            # un solo archivo de datos: el formato (TXT, Word o Excel) se elige al descargarlo
            files.append({"name": "Datos del cliente", "label": "Datos del cliente", "kind": "datos", "at": "", "by": "",
                          "url": f"/api/drive/client/{c.id}/datos?fmt=txt", "source": "generated", "group": "", "client_id": c.id,
                          "formats": ["txt", "docx", "xlsx"]})
        return {"crumbs": crumbs, "folders": folders, "files": files, "level": "files", "client_id": c.id,
                "datos": [] if g else [{"k": k, "v": v} for k, v in D.data_rows(c)]}
    groups: Dict[str, dict] = {}
    names = _users(db, {u for _, uids in rows for u in uids}) if nxt == "u" else {}
    for c, uids in rows:
        d = D.when(c)
        if nxt == "y":
            key, name = str(d.year), str(d.year)
        elif nxt == "u":
            for u in uids:
                if "u" in parts and u != parts["u"]:
                    continue
                g = groups.setdefault(u, {"name": names.get(u, "Usuario"), "key": u, "count": 0, "last": ""})
                g["count"] += 1
            continue
        elif nxt == "m":
            key = f"{d.year:04d}-{d.month:02d}"
            name = f"{d.month:02d} - {D.MONTHS[d.month - 1].capitalize()}"
        else:
            key, name = c.id, D.folder_name(c, _tpl(db, actor))
        g = groups.setdefault(key, {"name": name, "key": key, "count": 0, "last": ""})
        g["count"] += 1
        g["last"] = max(g["last"], (c.updated_at or c.created_at or dt.datetime.min).isoformat())
    folders = sorted(groups.values(), key=lambda g: g["name"], reverse=(nxt in ("y", "m")))
    base = path.strip("/")
    for g in folders:
        g["path"] = (base + "/" if base else "") + f"{nxt}:{g['key']}"
        g["unit"] = "cliente(s)" if nxt != "c" else "archivo(s)"
    if nxt == "c":
        for g in folders:
            c = db.get(models.Client, g["key"])
            g["count"] = len([f for f in D.client_files(db, c)]) + 3
    return {"crumbs": crumbs, "folders": folders, "files": [], "level": nxt, "total_clients": len(rows)}


@router.get("/preview")
def preview(source: str = "output", name: str = "", client_id: str = "", fmt: str = "",
            actor: models.User = Depends(current_user), db: Session = Depends(get_db)):
    """Abre cualquier archivo de la carpeta como página HTML de lectura (Word, Excel, PowerPoint, texto, ZIP…)."""
    from app.services import file_preview as FP
    if source == "data":
        c = _client_visible(db, actor, client_id)
        data, nm, _m = D.data_file(c, fmt if fmt in ("txt", "docx", "xlsx") else "txt")
    else:
        base = os.path.basename(name or "")
        allowed = False
        for c, _u in D.clients_in_scope(db, actor):
            if any(f["name"] == base and f["source"] == source for f in D.client_files(db, c, versions=True)) or \
               any(o["name"] == base for f in D.client_files(db, c, versions=True) for o in f.get("older", [])):
                allowed = True
                break
        if not allowed:
            raise HTTPException(404, "El archivo no existe.")
        p = filestore.ensure_upload(base) if source == "upload" else filestore.ensure_output(base)
        if not p or not p.is_file():
            raise HTTPException(404, "El archivo no existe.")
        data, nm = p.read_bytes(), base
    return Response(FP.render(nm, data), media_type="text/html; charset=utf-8",
                    headers={"Cache-Control": "no-store", "Content-Security-Policy": "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'"})


@router.get("/client/{client_id}/datos")
def client_data(client_id: str, fmt: str = "txt", actor: models.User = Depends(current_user), db: Session = Depends(get_db)):
    c = _client_visible(db, actor, client_id)
    data, name, mime = D.data_file(c, fmt if fmt in ("txt", "docx", "xlsx") else "txt")
    return Response(data, media_type=mime, headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}", "Cache-Control": "no-store"})


def _client_visible(db: Session, actor: models.User, client_id: str) -> models.Client:
    for c, _ in D.clients_in_scope(db, actor):
        if c.id == client_id:
            return c
    raise HTTPException(404, "El cliente no existe.")


def _read(f: dict) -> Optional[bytes]:
    name = os.path.basename(unquote(f["url"].rsplit("/", 1)[-1])) if f.get("url") else ""
    if not name:
        return None
    p = filestore.ensure_upload(name) if f.get("source") == "upload" else filestore.ensure_output(name)
    try:
        return p.read_bytes() if p and p.is_file() else None
    except OSError:
        return None


def _safe(s: str) -> str:
    return re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", s).strip(" .") or "x"


@router.get("/zip")
def zip_folder(path: str = "", actor: models.User = Depends(current_user), db: Session = Depends(get_db)):
    """Descarga una carpeta completa (año, usuario, mes o cliente) en un ZIP con la misma estructura."""
    parts = _parse(path)
    rows = _filter(D.clients_in_scope(db, actor), parts)
    if not rows:
        raise HTTPException(404, "No hay nada en esa carpeta.")
    staff = _is_staff(actor)
    names = _users(db, {u for _, uids in rows for u in uids}) if staff else {}
    tmp = tempfile.NamedTemporaryFile(prefix="drive-", suffix=".zip", delete=False)
    n = 0
    used = set()
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
        for c, uids in rows:
            d = D.when(c)
            head = []
            if "y" not in parts:
                head.append(str(d.year))
            if staff and "u" not in parts:
                head.append(_safe(names.get(uids[0], "usuario")))
            if "m" not in parts:
                head.append(f"{d.month:02d} - {D.MONTHS[d.month - 1].capitalize()}")
            head.append(_safe(D.folder_name(c, _tpl(db, actor))))
            base = "/".join(head)
            files = D.client_files(db, c, versions=True)
            if parts.get("g"):
                gg = parts["g"]
                files = [f for f in files if f.get("group") == gg or (gg.startswith("fotos") and (f.get("group") or "").startswith(gg + "."))]
            for f in files:
                for item in [f] + [dict(o, source=f.get("source", "output")) for o in f.get("older", [])]:
                    if n >= MAX_ZIP_FILES:
                        break
                    data = _read(item)
                    if data is None:
                        continue
                    if f["kind"] == "foto":              # Fotos/FOTOS_LADO_…/Originales, igual que el ZIP de evidencia
                        segs = (f.get("group") or "fotos").split(".")
                        sub = "/".join(D.group_label(".".join(segs[:i])) for i in range(1, len(segs) + 1)) + "/"
                    elif f.get("group"):
                        sub = _safe(GROUPS.get(f.get("group") or "", f.get("folder") or "Archivos escaneados")) + "/"
                    else:
                        sub = ""
                    sub += "Anteriores/" if item is not f else ""
                    arc = f"{base}/{sub}{_safe(f['label'] if f['kind'] == 'foto' and item is f else item['name'])}"
                    k = 1
                    while arc in used:
                        k += 1
                        stem, dot, ext = arc.rpartition(".")
                        arc = f"{stem} ({k}).{ext}" if dot else f"{arc} ({k})"
                    used.add(arc)
                    z.writestr(arc, data)
                    n += 1
            for fmt in (() if parts.get("g") else ("txt",)):
                data, nm, _m = D.data_file(c, fmt)
                z.writestr(f"{base}/{_safe(nm)}", data)
                n += 1
    if n == 0:
        os.unlink(tmp.name)
        raise HTTPException(404, "No hay archivos para descargar.")
    label = _crumbs(db, actor, parts)[-1]["name"] if parts else "Archivos"
    return FileResponse(tmp.name, media_type="application/zip", filename=_safe(label) + ".zip",
                        headers={"Cache-Control": "no-store"}, background=BackgroundTask(os.unlink, tmp.name))


# ---------------------------------------------------------------- borrar y mover
class FileRef(BaseModel):
    client_id: str
    name: str


class MoveFileIn(FileRef):
    to_client_id: str


class MoveClientIn(BaseModel):
    year: int = Field(ge=2000, le=2100)
    month: int = Field(ge=1, le=12)


def _referenced_elsewhere(db: Session, name: str, except_client: str) -> bool:
    for c in db.query(models.Client).filter(models.Client.id != except_client).all():
        if any(r.get("filename") == name for r in (c.reportes or [])):
            return True
    return False


@router.post("/file/delete")
def delete_file(p: FileRef, actor: models.User = Depends(current_user), db: Session = Depends(get_db)):
    """Quita un reporte o escaneo de la carpeta del cliente (con sus versiones anteriores). Las fotos se quitan desde su ventana."""
    c = _client_visible(db, actor, p.client_id)
    reps = list(c.reportes or [])
    hit = [r for r in reps if r.get("filename") == p.name]
    if not hit:
        raise HTTPException(404, "Ese archivo no está en la carpeta (las fotos se quitan desde el reporte fotográfico).")
    stem = re.sub(r"\.[A-Za-z0-9]{1,5}$", "", p.name)
    gone = {r["filename"] for r in reps if r.get("filename") == p.name or (r.get("tipo") == "anterior" and re.sub(r"_anterior_\d{8}-\d{4}", "", r.get("filename", "")).startswith(stem))}
    c.reportes = [r for r in reps if r.get("filename") not in gone]
    for n in gone:
        if not _referenced_elsewhere(db, n, c.id):
            from app.services import retention
            retention._drop_file(db, n)
    from app.auth import log_activity
    log_activity(db, actor, "archivo_borrado", f"SOT {c.sot or '-'} · {p.name}", c.id)
    db.commit()
    return {"ok": True, "removed": len(gone)}


class FilesIn(BaseModel):
    client_id: str
    names: List[str] = Field(min_length=1, max_length=500)


def _photo_rows(db: Session, c: models.Client):
    return db.query(models.UserWorkspace).filter(models.UserWorkspace.client_id == c.id, or_(models.UserWorkspace.key.like("foto:%"), models.UserWorkspace.key == "pj", models.UserWorkspace.key.like("pj:%"))).all()


def _set_photos(db: Session, actor: models.User, c: models.Client, names: set, mode: str) -> int:
    """mode: trash | restore | purge. Las fotos viven en las ventanas de fotos del cliente (extras); quedan copia anterior y papelera de la ventana."""
    from app.routers.clients import _snapshot
    done = 0
    for w in _photo_rows(db, c):
        st = w.state if isinstance(w.state, dict) else {}
        extras = st.get("extras")
        if not isinstance(extras, list):
            continue
        hit = [e for e in extras if isinstance(e, dict) and e.get("path") and os.path.basename(str(e["path"])) in names]
        if not hit:
            continue
        _snapshot(db, c.id, w, actor, force=True)
        new = []
        for e in extras:
            if e in hit:
                if mode == "purge":
                    continue
                e = {**e, "trashed": True} if mode == "trash" else {k: v for k, v in e.items() if k != "trashed"}
            new.append(e)
        w.state = {**st, "extras": new}
        w.updated_at, w.updated_by, w.version = dt.datetime.utcnow(), actor.id, (w.version or 1) + 1
        done += len(hit)
    return done


@router.post("/files/trash")
def files_trash(p: FilesIn, actor: models.User = Depends(current_user), db: Session = Depends(get_db)):
    """Manda archivos (reportes, escaneos y fotos) a la papelera de la carpeta; se pueden restaurar."""
    c = _client_visible(db, actor, p.client_id)
    names, now, n = set(p.names), dt.datetime.utcnow().isoformat(timespec="seconds"), 0
    reps = [dict(r) for r in (c.reportes or [])]
    for r in reps:
        if r.get("filename") in names and not r.get("trashed_at"):
            r["trashed_at"] = now
            n += 1
    c.reportes = reps
    n += _set_photos(db, actor, c, names, "trash")
    from app.auth import log_activity
    log_activity(db, actor, "archivos_a_papelera", f"SOT {c.sot or '-'} · {n} archivo(s)", c.id)
    db.commit()
    return {"ok": True, "count": n}


@router.post("/files/restore")
def files_restore(p: FilesIn, actor: models.User = Depends(current_user), db: Session = Depends(get_db)):
    c = _client_visible(db, actor, p.client_id)
    names, n = set(p.names), 0
    reps = [dict(r) for r in (c.reportes or [])]
    for r in reps:
        if r.get("filename") in names and r.get("trashed_at"):
            r.pop("trashed_at", None)
            n += 1
    c.reportes = reps
    n += _set_photos(db, actor, c, names, "restore")
    db.commit()
    return {"ok": True, "count": n}


@router.post("/files/purge")
def files_purge(p: FilesIn, actor: models.User = Depends(current_user), db: Session = Depends(get_db)):
    """Borra para siempre lo que está en la papelera de la carpeta."""
    c = _client_visible(db, actor, p.client_id)
    names, n = set(p.names), 0
    from app.services import retention
    reps = list(c.reportes or [])
    gone = {r["filename"] for r in reps if r.get("filename") in names and r.get("trashed_at")}
    for r in reps:                                     # y sus versiones anteriores
        if r.get("tipo") == "anterior" and any(re.sub(r"_anterior_\d{8}-\d{4}", "", r.get("filename", "")).startswith(re.sub(r"\.[A-Za-z0-9]{1,5}$", "", g)) for g in gone):
            gone.add(r["filename"])
    c.reportes = [r for r in reps if r.get("filename") not in gone]
    for g in gone:
        if not _referenced_elsewhere(db, g, c.id):
            retention._drop_file(db, g)
    n += len(gone)
    trashed_names = {f["name"] for f in D.client_files(db, c, trashed=True) if f["kind"] == "foto"} & names
    n += _set_photos(db, actor, c, trashed_names, "purge")
    from app.auth import log_activity
    log_activity(db, actor, "archivos_borrados", f"SOT {c.sot or '-'} · {n} archivo(s)", c.id)
    db.commit()
    return {"ok": True, "count": n}


@router.get("/files/zip")
def files_zip(client_id: str, names: str, actor: models.User = Depends(current_user), db: Session = Depends(get_db)):
    """Descarga solo los archivos elegidos (nombres separados por |) en un ZIP, con nombres cortos."""
    c = _client_visible(db, actor, client_id)
    want = {n for n in names.split("|") if n}
    tmp = tempfile.NamedTemporaryFile(prefix="drive-", suffix=".zip", delete=False)
    n, used = 0, set()
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
        for f in D.client_files(db, c) + D.client_files(db, c, trashed=True):
            if f["name"] not in want:
                continue
            data = _read(f)
            if data is None:
                continue
            arc = _safe(f["label"] if f["kind"] == "foto" else f["name"])
            k = 1
            while arc in used:
                k += 1
                stem, dot, ext = arc.rpartition(".")
                arc = f"{stem}_{k}.{ext}" if dot else f"{arc}_{k}"
            used.add(arc)
            z.writestr(arc, data)
            n += 1
    if not n:
        os.unlink(tmp.name)
        raise HTTPException(404, "No hay archivos para descargar.")
    return FileResponse(tmp.name, media_type="application/zip", filename=_safe(f"SOT_{c.sot or 'x'}_seleccion") + ".zip",
                        headers={"Cache-Control": "no-store"}, background=BackgroundTask(os.unlink, tmp.name))


@router.post("/file/move")
def move_file(p: MoveFileIn, actor: models.User = Depends(current_user), db: Session = Depends(get_db)):
    """Pasa un reporte o escaneo a la carpeta de otro cliente."""
    if p.client_id == p.to_client_id:
        raise HTTPException(400, "Ya está en esa carpeta.")
    a, b = _client_visible(db, actor, p.client_id), _client_visible(db, actor, p.to_client_id)
    reps = list(a.reportes or [])
    stem = re.sub(r"\.[A-Za-z0-9]{1,5}$", "", p.name)
    moving = [r for r in reps if r.get("filename") == p.name or (r.get("tipo") == "anterior" and re.sub(r"_anterior_\d{8}-\d{4}", "", r.get("filename", "")).startswith(stem))]
    if not any(r.get("filename") == p.name for r in moving):
        raise HTTPException(404, "Ese archivo no está en la carpeta.")
    names = {r["filename"] for r in moving}
    dest = [r for r in (b.reportes or []) if r.get("filename") not in names]
    a.reportes = [r for r in reps if r.get("filename") not in names]
    b.reportes = dest + moving
    from app.auth import log_activity
    log_activity(db, actor, "archivo_movido", f"{p.name}: SOT {a.sot or '-'} -> {b.sot or '-'}", b.id)
    db.commit()
    return {"ok": True}


@router.post("/client/{client_id}/move")
def move_client(client_id: str, p: MoveClientIn, actor: models.User = Depends(current_user), db: Session = Depends(get_db)):
    """Cambia la carpeta de año/mes de un cliente (cambia su fecha, conservando el día)."""
    c = _client_visible(db, actor, client_id)
    day = min(D.when(c).day, 28)
    c.fecha = f"{p.year:04d}-{p.month:02d}-{day:02d}"
    from app.auth import log_activity
    log_activity(db, actor, "cliente_movido", f"SOT {c.sot or '-'} -> {c.fecha[:7]}", c.id)
    db.commit()
    return {"ok": True, "fecha": c.fecha}


@router.post("/client/{client_id}/trash")
def trash_client(client_id: str, actor: models.User = Depends(current_user), db: Session = Depends(get_db)):
    """Manda la carpeta del cliente a la papelera (recuperable desde Mis clientes)."""
    c = _client_visible(db, actor, client_id)
    c.deleted_at, c.deleted_by = dt.datetime.utcnow(), actor.id
    from app.auth import log_activity
    log_activity(db, actor, "cliente_a_papelera", f"SOT {c.sot or '-'}", c.id)
    db.commit()
    return {"ok": True}


def client_path(db: Session, actor: models.User, c: models.Client, group: str = "") -> str:
    """Ruta de la carpeta de un cliente en Archivos (año > [usuario] > mes > cliente [> grupo])."""
    d = D.when(c)
    segs = [f"y:{d.year}"]
    if _is_staff(actor):
        uids = next((u for cc, u in D.clients_in_scope(db, actor) if cc.id == c.id), [])
        if uids:
            segs.append(f"u:{uids[0]}")
    segs += [f"m:{d.year:04d}-{d.month:02d}", f"c:{c.id}"]
    if group:
        segs.append(f"g:{group}")
    return "/".join(segs)
