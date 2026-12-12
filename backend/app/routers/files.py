import mimetypes
import re
import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, UploadFile, File, HTTPException
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse

from app.config import UPLOADS_DIR, OUTPUTS_DIR
from app.auth import admin_user
from app.services import filestore, telegram_store
from app import models

router = APIRouter(prefix="/api/files", tags=["files"])

ALLOWED_EXT = {".png", ".jpg", ".jpeg", ".gif", ".webp"}
MAX_UPLOAD = 15 * 1024 * 1024
SAFE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$")


def _safe(name: str) -> str:
    if not SAFE_NAME.match(name or "") or ".." in name:
        raise HTTPException(404, "Archivo no encontrado.")
    return name


def _safe_output(name: str) -> str:
    """Los reportes llevan el nombre del cliente (espacios, tildes, paréntesis…): se aceptan, pero nunca
    rutas, archivos ocultos ni caracteres de control."""
    n = name or ""
    if (not n or len(n) > 200 or n.startswith(".") or ".." in n or "/" in n or "\\" in n
            or any(ord(c) < 32 or ord(c) == 127 for c in n)):
        raise HTTPException(404, "Archivo no encontrado.")
    return n


def _from_cloud(kind: str, name: str):
    """En el escritorio, un archivo que no está aquí (p. ej. de otro usuario) se trae de la nube al abrirlo."""
    from app.routers.local_tools import DESKTOP
    if not DESKTOP:
        return None
    try:
        from app.services import cloud_sync
        return cloud_sync.fetch_on_demand(kind, name)
    except Exception:  # noqa: BLE001
        return None


@router.post("/upload")
async def upload_file(file: UploadFile = File(...)):
    ext = Path(file.filename or "").suffix.lower()
    if ext not in ALLOWED_EXT:
        raise HTTPException(400, f"Extensión no permitida: {ext}")
    name = f"{uuid.uuid4().hex}{ext}"
    dest = UPLOADS_DIR / name
    content = await file.read()
    if len(content) > MAX_UPLOAD:
        raise HTTPException(413, "La imagen pesa demasiado (máximo 15 MB).")
    dest.write_bytes(content)
    await run_in_threadpool(filestore.save_upload, name, content)  # puede tardar si va a Telegram: no bloquear el servidor
    return {"path": name, "url": f"/api/files/uploads/{name}"}


@router.get("/uploads/{filename}")
def get_upload(filename: str):
    filename = _safe(filename)
    path = filestore.ensure_upload(filename)
    if not path.is_file():
        path = _from_cloud("uploads", filename) or path
    if not path.is_file():
        raise HTTPException(404, "Archivo no encontrado.")
    # el nombre es un uuid y el contenido nunca cambia: el navegador la guarda y no vuelve a pedirla (antes: no-store)
    return FileResponse(str(path), headers={"Cache-Control": "private, max-age=604800, immutable"})


@router.get("/outputs/{filename}")
def get_output(filename: str, inline: bool = False):
    filename = _safe_output(filename)
    path = filestore.ensure_output(filename) or (OUTPUTS_DIR / filename)
    if not path.is_file():
        path = _from_cloud("outputs", filename) or path
    if not path.is_file():
        raise HTTPException(404, "Archivo no encontrado.")
    ext = filename.lower().rsplit(".", 1)[-1]
    media = {
        "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    }.get(ext) or mimetypes.guess_type(filename)[0] or "application/octet-stream"
    return FileResponse(str(path), media_type=media, filename=filename, headers={"Cache-Control": "no-store"},
                        content_disposition_type="inline" if inline else "attachment")


@router.get("/telegram/status")
def telegram_status(_: models.User = Depends(admin_user)):
    from app.database import SessionLocal
    db = SessionLocal()
    try:
        q = db.query(models.StoredFile)
        return {"configurado": telegram_store.enabled(), "chat": telegram_store.CHAT,
                "en_telegram": q.filter(models.StoredFile.tg_msg.isnot(None)).count(),
                "en_base_de_datos": q.filter(models.StoredFile.tg_msg.is_(None)).count(),
                "ultimo_error": telegram_store.last_error()}
    finally:
        db.close()


@router.post("/telegram/migrar")
def telegram_migrate(_: models.User = Depends(admin_user)):
    if not telegram_store.enabled():
        raise HTTPException(400, "Telegram no está configurado (faltan las variables en Railway).")
    return filestore.migrate_to_telegram()
