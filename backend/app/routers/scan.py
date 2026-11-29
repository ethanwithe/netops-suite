"""
scan.py
Ventana «Escanear documentos»: elige el tipo (acta de instalación, conformidad…), el cliente (guardado o nuevo; la SOT
es opcional) y guarda el escaneo como PDF o imágenes en la carpeta del cliente. Los nombres son configurables por usuario.
"""
import datetime as dt
import io
from typing import List
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from PIL import Image
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app import models
from app.auth import current_user, log_activity
from app.config import OUTPUTS_DIR
from app.database import get_db
from app.routers.clients import _add_reporte, _find, _mine_or_restore, _new_client, norm_sot
from app.services import client_access as ca
from app.services import filestore, scan_docs

router = APIRouter(prefix="/api/scan", tags=["scan"])
MAX_PAGES = 40
MAX_FILE = 20 * 1024 * 1024


def _key(user) -> str:
    return f"scan:{user.id}"


@router.get("/prefs")
def get_prefs(user: models.User = Depends(current_user), db: Session = Depends(get_db)):
    row = db.get(models.AppSetting, _key(user))
    return {**scan_docs.clean_prefs(row.value if row else None), "tokens": list(scan_docs.TOKENS), "default_template": scan_docs.DEFAULT_TEMPLATE}


class PrefsIn(BaseModel):
    types: List[str] = Field(default_factory=list, max_length=60)
    template: str = scan_docs.DEFAULT_TEMPLATE
    mode: str = "documento"
    formato: str = "pdf"


@router.put("/prefs")
def put_prefs(p: PrefsIn, user: models.User = Depends(current_user), db: Session = Depends(get_db)):
    val = scan_docs.clean_prefs(p.model_dump())
    row = db.get(models.AppSetting, _key(user))
    if row:
        row.value, row.updated_by = val, user.id
    else:
        db.add(models.AppSetting(key=_key(user), value=val, updated_by=user.id))
    db.commit()
    return val


@router.get("/preview-name")
def preview_name(tipo: str = "", sot: str = "", cid: str = "", cliente: str = "", proyecto: str = "", template: str = "",
                 user: models.User = Depends(current_user), db: Session = Depends(get_db)):
    row = db.get(models.AppSetting, _key(user))
    tpl = template or scan_docs.clean_prefs(row.value if row else None)["template"]
    return {"name": scan_docs.build_name(tpl, {"tipo": tipo, "sot": norm_sot(sot), "cid": cid, "cliente": cliente,
                                               "proyecto": proyecto, "fecha": dt.date.today().isoformat()})}


def _client_for(db: Session, user: models.User, request: Request, sot: str, cliente: str, cid: str, proyecto: str) -> models.Client:
    s = norm_sot(sot)
    if s:
        row = _find(db, user, s, request) or _mine_or_restore(db, user, s, "")
    else:
        if not cliente.strip():
            raise HTTPException(400, "Indica el nombre del cliente (o la SOT).")
        low = cliente.strip().lower()
        row = next((c for c in ca.visible(db, user).all() if not c.sot and (c.nombre or "").strip().lower() == low and not c.deleted_at), None)
        row = row or _new_client(db, user, "", "")
    if cliente.strip() and not (row.nombre or "").strip():
        row.nombre = cliente.strip()
    if cid.strip() and not (row.cid or "").strip():
        row.cid = cid.strip()
    if proyecto.strip() and not (row.proy or "").strip():
        row.proy = proyecto.strip()
    return row


@router.post("/save")
async def save_scan(request: Request, tipo: str = Form(...), sot: str = Form(""), cliente: str = Form(""), cid: str = Form(""),
                    proyecto: str = Form(""), formato: str = Form(""), modo: str = Form(""),
                    files: List[UploadFile] = File(...), user: models.User = Depends(current_user), db: Session = Depends(get_db)):
    if not tipo.strip():
        raise HTTPException(400, "Elige el tipo de documento.")
    if not files or len(files) > MAX_PAGES:
        raise HTTPException(400, f"Sube de 1 a {MAX_PAGES} hojas.")
    prefs_row = db.get(models.AppSetting, _key(user))
    prefs = scan_docs.clean_prefs(prefs_row.value if prefs_row else None)
    fmt = formato if formato in ("pdf", "imagen") else prefs["formato"]
    mode = modo if modo in scan_docs.MODES else prefs["mode"]

    pages = []
    for f in files:
        data = await f.read()
        if len(data) > MAX_FILE:
            raise HTTPException(413, "Una hoja pesa demasiado (máximo 20 MB).")
        try:
            with Image.open(io.BytesIO(data)) as im:
                im.load()
                pages.append(scan_docs.enhance(im, mode))
        except Exception:  # noqa: BLE001
            raise HTTPException(400, f"«{f.filename}» no es una imagen válida.")

    row = _client_for(db, user, request, sot, cliente, cid, proyecto)
    base = scan_docs.build_name(prefs["template"], {"tipo": tipo, "sot": norm_sot(sot), "cid": row.cid or cid,
                                                    "cliente": row.nombre or cliente, "proyecto": row.proy or proyecto,
                                                    "fecha": dt.date.today().isoformat()})
    outs = []   # (filename, bytes)
    if fmt == "pdf":
        outs.append((base + ".pdf", scan_docs.build_pdf(pages)))
    else:
        for i, im in enumerate(pages, 1):
            outs.append((f"{base}{'' if len(pages) == 1 else f'_p{i}'}.jpg", scan_docs.to_jpeg(im, 90)))

    saved = []
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M")
    for name, data in outs:
        path = OUTPUTS_DIR / name
        if path.exists():          # versión anterior: queda guardada con su fecha y la nueva pasa a ser la actual
            stem, dot, ext = name.rpartition(".")
            old = f"{stem}_anterior_{stamp}.{ext}"
            try:
                (OUTPUTS_DIR / old).write_bytes(path.read_bytes())
                filestore.save_output(OUTPUTS_DIR / old, False)
                _add_reporte(row, user, {"tipo": "anterior", "nombre": f"{tipo} (anterior {stamp})", "filename": old,
                                         "url": f"/api/files/outputs/{quote(old)}"})
            except OSError:
                pass
        path.write_bytes(data)
        filestore.save_output(path, False)
        url = f"/api/files/outputs/{quote(name)}"
        _add_reporte(row, user, {"tipo": "escaneo", "nombre": tipo.strip(), "filename": name, "url": url})
        saved.append({"filename": name, "url": url, "bytes": len(data)})
    log_activity(db, user, "documento_escaneado", f"{tipo} · SOT {norm_sot(sot) or '-'} · {len(pages)} hoja(s)", row.id)
    db.commit()
    db.refresh(row)
    return {"files": saved, "client": ca.client_out(db, row, user.id), "pages": len(pages)}
