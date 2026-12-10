import os
import uuid
from typing import Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.database import get_db
from app.config import OUTPUTS_DIR, UPLOADS_DIR
from app.auth import current_user
from app.services import filestore, tenancy
from app import models, schemas
from app.seed_data import CATEGORIAS, TIPO_CATEGORIAS
from app.services import cache
from app.services.logo_store import resolve_logo
from app.routers.naming import name_for
from app.services.pdf_photo_report import build_photo_report_pdf
from app.services.pdf_poder_judicial import build_pj_report_pdf
from app.services.report_project import embed_project, load_project

router = APIRouter(prefix="/api/photos", tags=["photos"])


# ============================================================
# ÍTEMS (descripciones del reporte)
# ============================================================

def _sort_key(item: models.PhotoItem):
    """
    Categorías en el orden oficial (seed_data.CATEGORIAS); las categorías
    creadas por el usuario van al final, ordenadas por nombre. Dentro de
    cada categoría manda "orden" y, si hay empate, el nombre.
    """
    orden_oficial = TIPO_CATEGORIAS.get(getattr(item, "tipo", None) or "fibra", CATEGORIAS)
    try:
        rank = orden_oficial.index(item.categoria)
        custom = ""
    except ValueError:
        rank = len(orden_oficial)
        custom = (item.categoria or "").lower()
    return (rank, custom, item.orden or 0, (item.nombre or "").lower())


# ============================================================
# VENTANAS PERSONALIZADAS
# ============================================================

def _clean_config(cfg: dict) -> dict:
    """Solo se guardan los campos conocidos (textos y logos)."""
    out = {}
    for k in ("proy", "cliente", "sot", "cid", "contrata"):
        out[k] = str((cfg or {}).get(k, ""))[:300]
    if (cfg or {}).get("kind") == "pj":
        out["kind"] = "pj"                                    # ventana duplicada de Poder Judicial
    if isinstance((cfg or {}).get("logoDe"), str):
        out["logoDe"] = cfg["logoDe"][:60]                    # de qué ventana jala los logos ("" = independiente)
    for k in ("logoIzq", "logoDer"):
        v = (cfg or {}).get(k) or {}
        out[k] = {
            "id": v.get("id") if isinstance(v.get("id"), str) else None,
            "path": "",
            "url": "",
        }
    return out


def _is_window(db: Session, tipo: str) -> bool:
    return db.get(models.PhotoWindow, tipo) is not None


@router.get("/windows", response_model=list[schemas.PhotoWindowOut])
def list_windows(db: Session = Depends(get_db)):
    return (
        db.query(models.PhotoWindow)
        .order_by(models.PhotoWindow.orden, models.PhotoWindow.created_at)
        .all()
    )


@router.post("/windows", response_model=schemas.PhotoWindowOut)
def create_window(payload: schemas.PhotoWindowIn, db: Session = Depends(get_db), user: models.User = Depends(current_user)):
    nombre = payload.nombre.strip()
    if not nombre:
        raise HTTPException(400, "Escribe un nombre para la ventana.")
    last = db.query(func.max(models.PhotoWindow.orden)).scalar()
    cfg = _clean_config(payload.config)
    src_win = db.get(models.PhotoWindow, payload.copiar_de) if payload.copiar_de else None
    if src_win and not any(cfg.get(k) for k in ("proy", "cliente", "sot", "cid", "contrata")) and not any((cfg.get(k) or {}).get("id") for k in ("logoIzq", "logoDer")):
        cfg = _clean_config(src_win.config or {})          # copiar «tal cual»: también sus valores por defecto y logos
        cfg.pop("kind", None)
    want = _clean_config(payload.config)
    if want.get("kind") == "pj" or (src_win and (src_win.config or {}).get("kind") == "pj"):
        cfg["kind"] = "pj"
    cfg["logoDe"] = want.get("logoDe") or "own"            # «own» = logos independientes; otro valor = jala los de esa ventana
    win = models.PhotoWindow(
        nombre=nombre[:80], config=cfg, orden=(last or 0) + 10
    )
    db.add(win)
    db.flush()
    if cfg["logoDe"] == "own":
        cfg = {**cfg}                                       # copia nueva: SQLAlchemy no ve cambios hechos en el mismo diccionario
        # independiente: los logos elegidos se duplican para esta ventana (cambiarlos o borrarlos no afecta al modelo)
        for k in ("logoIzq", "logoDer"):
            lid = (cfg.get(k) or {}).get("id")
            old = db.get(models.HeaderLogo, lid) if lid else None
            if old:
                new = models.HeaderLogo(posicion=old.posicion, ambito=f"win:{win.id}", nombre=old.nombre, content_type=old.content_type, data=old.data)
                db.add(new)
                db.flush()
                cfg[k] = {"id": new.id, "path": "", "url": ""}
        win.config = dict(cfg)
        cache.delete_prefix("logos:")

    base = payload.copiar_de or ""
    if payload.items:
        for i, it in enumerate(payload.items[:300]):
            cat = str(it.get("categoria") or "").strip()[:120]
            nom = str(it.get("nombre") or "").strip()[:200]
            if cat and nom:
                db.add(models.PhotoItem(tipo=win.id, categoria=cat, nombre=nom, orden=(i + 1) * 10))
    elif base:
        rows = sorted(db.query(models.PhotoItem).filter(models.PhotoItem.tipo == base).all(), key=_sort_key)
        if rows:
            src = [(it.categoria, it.nombre, it.orden) for it in rows]
        else:
            # Esa lista aún no existe en esta cuenta: se usa su diseño base de fábrica (nunca la de otro tipo)
            from app import seed_data as sd
            seed = sd.SEED_PHOTO_ITEMS if base == "fibra" else sd.SEED_PHOTO_ITEMS_BY_TIPO.get(base, [])
            src = [(it["categoria"], it["nombre"], it.get("orden", (i + 1) * 10)) for i, it in enumerate(seed)]
        for cat, nom, orden in src:
            db.add(models.PhotoItem(tipo=win.id, categoria=cat, nombre=nom, orden=orden))
    # «Tal cual»: también el diseño base (secciones y opciones) del tipo de origen
    if base and not payload.items:
        src = db.get(models.AppSetting, f"rf_base:{base}")
        if src and isinstance(src.value, dict) and src.value.get("sections"):
            db.add(models.AppSetting(key=f"rf_base:{win.id}", value=src.value, updated_by=getattr(user, "username", None)))
    db.commit()
    db.refresh(win)
    cache.delete_prefix("items:")
    return win


@router.put("/windows/{win_id}", response_model=schemas.PhotoWindowOut)
def update_window(win_id: str, payload: schemas.PhotoWindowIn, db: Session = Depends(get_db)):
    win = db.get(models.PhotoWindow, win_id)
    if not win:
        raise HTTPException(404, "La ventana ya no existe.")
    nombre = payload.nombre.strip()
    if not nombre:
        raise HTTPException(400, "Escribe un nombre para la ventana.")
    win.nombre = nombre[:80]
    cfg, old = _clean_config(payload.config), (win.config or {})
    if old.get("kind"):
        cfg["kind"] = old["kind"]
    if "logoDe" not in cfg and "logoDe" in old:
        cfg["logoDe"] = old["logoDe"]
    win.config = cfg
    db.commit()
    db.refresh(win)
    return win


@router.delete("/windows/{win_id}")
def delete_window(win_id: str, db: Session = Depends(get_db)):
    win = db.get(models.PhotoWindow, win_id)
    if not win:
        raise HTTPException(404, "La ventana ya no existe.")
    db.query(models.PhotoItem).filter(models.PhotoItem.tipo == win_id).delete()
    db.delete(win)
    db.commit()
    cache.delete_prefix("items:")
    return {"ok": True}


@router.get("/items", response_model=list[schemas.PhotoItemOut])
def list_items(
    categoria: Optional[str] = None,
    tipo: str = "fibra",
    db: Session = Depends(get_db),
):
    if tipo not in TIPO_CATEGORIAS and not _is_window(db, tipo):
        raise HTTPException(400, "Tipo de reporte inválido.")
    key = f"items:{tipo}:{categoria or ''}"
    cached = cache.get_json(key)
    if cached is not None:
        return cached

    q = db.query(models.PhotoItem).filter(models.PhotoItem.tipo == tipo)
    if categoria:
        q = q.filter(models.PhotoItem.categoria == categoria)
    rows = q.all()
    if tipo in TIPO_CATEGORIAS:
        items = sorted(rows, key=_sort_key)
    else:
        # Ventana propia: las categorías van en el orden en que se crearon.
        import datetime as _dt
        first: dict = {}
        for r in rows:
            c = r.created_at or _dt.datetime.min
            if r.categoria not in first or c < first[r.categoria]:
                first[r.categoria] = c
        items = sorted(
            rows,
            key=lambda i: (
                first[i.categoria],
                i.categoria.lower(),
                i.orden or 0,
                (i.nombre or "").lower(),
            ),
        )
    cache.set_json(key, [schemas.PhotoItemOut.model_validate(i).model_dump() for i in items])
    return items


@router.post("/items", response_model=schemas.PhotoItemOut)
def create_item(payload: schemas.PhotoItemCreate, db: Session = Depends(get_db)):
    data = payload.model_dump()
    data["tipo"] = data.get("tipo") or "fibra"

    if data.get("orden") is None:
        last = (
            db.query(func.max(models.PhotoItem.orden))
            .filter(
                models.PhotoItem.categoria == data["categoria"],
                models.PhotoItem.tipo == data["tipo"],
            )
            .scalar()
        )
        data["orden"] = (last or 0) + 10

    item = models.PhotoItem(**data)
    db.add(item)
    db.commit()
    db.refresh(item)
    cache.delete_prefix("items:")
    return item


@router.post("/items/restore")
def restore_base_items(tipo: str = "fibra", db: Session = Depends(get_db)):
    """Vuelve a agregar las descripciones base que se hayan borrado (no toca las que ya existen ni las que agregó el usuario)."""
    from app import seed_data as sd
    base = sd.SEED_PHOTO_ITEMS if tipo == "fibra" else sd.SEED_PHOTO_ITEMS_BY_TIPO.get(tipo)
    if not base:
        raise HTTPException(400, "Esta ventana no tiene un diseño base.")
    have = {(r.categoria, r.nombre) for r in db.query(models.PhotoItem).filter(models.PhotoItem.tipo == tipo).all()}
    added = 0
    for i, it in enumerate(base):
        if (it["categoria"], it["nombre"]) in have:
            continue
        db.add(models.PhotoItem(tipo=tipo, categoria=it["categoria"], nombre=it["nombre"], orden=it.get("orden", (i + 1) * 10)))
        added += 1
    db.commit()
    cache.delete_prefix("items:")
    return {"added": added}


@router.post("/items/reorder", response_model=list[schemas.PhotoItemOut])
def reorder_items(payload: schemas.PhotoReorderRequest, db: Session = Depends(get_db)):
    """Guarda el orden de UNA categoría (ids en el orden deseado) en una sola operación."""
    ids = payload.ids

    if len(set(ids)) != len(ids):
        raise HTTPException(400, "Hay ítems repetidos en la lista.")

    items = {
        i.id: i
        for i in db.query(models.PhotoItem).filter(models.PhotoItem.id.in_(ids)).all()
    }

    if len(items) != len(ids):
        raise HTTPException(404, "Algún ítem ya no existe. Recarga la página.")

    if len({i.categoria for i in items.values()}) > 1:
        raise HTTPException(400, "Todos los ítems deben ser de la misma categoría.")

    for pos, item_id in enumerate(ids, start=1):
        items[item_id].orden = pos * 10

    db.commit()
    cache.delete_prefix("items:")
    return [items[i] for i in ids]


@router.put("/items/{item_id}", response_model=schemas.PhotoItemOut)
def update_item(item_id: str, payload: schemas.PhotoItemCreate, db: Session = Depends(get_db)):
    item = db.get(models.PhotoItem, item_id)
    if not item:
        raise HTTPException(404, "Ítem no encontrado.")
    # exclude_none: si no se envía "orden", se conserva el actual
    for k, v in payload.model_dump(exclude_none=True).items():
        setattr(item, k, v)
    db.commit()
    db.refresh(item)
    cache.delete_prefix("items:")
    return item


@router.delete("/items/{item_id}")
def delete_item(item_id: str, db: Session = Depends(get_db)):
    item = db.get(models.PhotoItem, item_id)
    if not item:
        raise HTTPException(404, "Ítem no encontrado.")
    db.delete(item)
    db.commit()
    cache.delete_prefix("items:")
    return {"ok": True}


# ============================================================
# PDF
# ============================================================

def _resolve_upload_path(rel_path: Optional[str]) -> Optional[str]:
    if not rel_path:
        return None
    return str(filestore.ensure_upload(os.path.basename(rel_path)))


@router.post("/pdf")
def generate_photo_report_pdf(
    payload: schemas.PhotoReportRequest,
    db: Session = Depends(get_db),
    user: models.User = Depends(current_user),
):
    warnings: list[str] = []

    items = []
    for i in payload.items:
        img_path = _resolve_upload_path(i.image_path)

        if img_path and not os.path.isfile(img_path):
            warnings.append(
                f"No se encontró la foto de «{i.descripcion}» en el servidor; "
                "el PDF indica «IMAGEN NO DISPONIBLE». Vuelve a subirla."
            )

        items.append(
            {
                "numero": i.numero,
                "descripcion": i.descripcion,
                "imagen": img_path,
                "lado": i.lado,
                "lado_label": i.lado_label,
            }
        )

    meta = {
        "titulo": payload.titulo,
        "lados_orden": payload.lados,
        "proy": payload.proy,
        "cliente": payload.cliente,
        "sot": payload.sot,
        "fecha": payload.fecha,
        "cid": payload.cid,
        "contrata": payload.contrata,
        "logo_izq": resolve_logo(
            db, payload.logo_izq_id, payload.logo_izq_path, "izquierdo", warnings
        ),
        "logo_der": resolve_logo(
            db, payload.logo_der_id, payload.logo_der_path, "derecho", warnings
        ),
    }

    meta["brand"] = tenancy.brand_for(db, user)
    # Nombre según los datos: RF_SOT-<sot>_<cliente>.pdf
    out_name = name_for(db, user, "recorrido", payload.model_dump(), ".pdf", payload.name_tpl)
    out_path = OUTPUTS_DIR / out_name

    # Se genera en un temporal y se renombra al final: nunca se sirve un
    # PDF a medio escribir y dos reportes simultáneos no se pisan.
    tmp_path = OUTPUTS_DIR / f".{uuid.uuid4().hex}.tmp"

    try:
        _, pages = build_photo_report_pdf(meta, items, str(tmp_path))
        if payload.project is not None:
            msg = embed_project(str(tmp_path), payload.project, UPLOADS_DIR)
            if msg:
                warnings.append(msg)
        os.replace(tmp_path, out_path)
        filestore.save_output(out_path)
    except Exception as exc:
        raise HTTPException(500, f"No se pudo generar el PDF: {exc}")
    finally:
        tmp_path.unlink(missing_ok=True)

    return {
        "filename": out_name,
        "url": f"/api/files/outputs/{quote(out_name)}",
        "pages": pages,
        "warnings": warnings,
    }


@router.post("/pdf-pj")
def generate_pj_report_pdf(
    payload: schemas.PJReportRequest,
    db: Session = Depends(get_db),
    user: models.User = Depends(current_user),
):
    warnings: list[str] = []
    data = payload.model_dump()
    data["logo"] = resolve_logo(db, payload.logo_id, payload.logo_path, "de portada", warnings)
    data["foto_ubicacion"] = _resolve_upload_path(payload.foto_ubicacion)
    for sec in data["sections"]:
        for cell in sec["cells"]:
            cell["images"] = [_resolve_upload_path(p) for p in cell["images"]]

    out_name = name_for(db, user, "pj", {**payload.model_dump(), "sot": payload.sot or payload.sede, "cliente": payload.sede}, ".pdf", payload.name_tpl)
    out_path = OUTPUTS_DIR / out_name
    tmp_path = OUTPUTS_DIR / f".{uuid.uuid4().hex}.tmp"
    try:
        _, pages, pj_warnings = build_pj_report_pdf(data, str(tmp_path))
        if payload.project is not None:
            msg = embed_project(str(tmp_path), payload.project, UPLOADS_DIR)
            if msg:
                pj_warnings.append(msg)
        os.replace(tmp_path, out_path)
        filestore.save_output(out_path)
    except Exception as exc:
        raise HTTPException(500, f"No se pudo generar el PDF: {exc}")
    finally:
        tmp_path.unlink(missing_ok=True)

    return {
        "filename": out_name,
        "url": f"/api/files/outputs/{quote(out_name)}",
        "pages": pages,
        "warnings": warnings + pj_warnings,
    }


@router.post("/import-pdf")
async def import_report_pdf(file: UploadFile = File(...)):
    """Abre un PDF generado por la app y devuelve el estado para seguir editándolo."""
    raw = await file.read()
    if not raw:
        raise HTTPException(400, "El archivo está vacío.")
    if len(raw) > 60_000_000:
        raise HTTPException(413, "El PDF pesa demasiado.")
    try:
        project = load_project(raw, UPLOADS_DIR)
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    return project


# ============================================================
# CARPETA DE EVIDENCIA (ZIP)
# ============================================================

def _safe_name(text: str, fallback: str = "foto", limit: int = 80) -> str:
    from app.services.naming import clean_part
    t = clean_part(text).replace("/", "-")
    return (t[:limit].strip(" .") or fallback)


@router.post("/evidence-zip")
def build_evidence_zip(payload: schemas.EvidenceRequest):
    """
    ZIP «ENTREGABLES FOTOGRÁFICOS SOT <sot> <cliente>». Si las fotos son de varias
    opciones (site, cliente...), cada una va en su subcarpeta; si es una sola,
    van directo en la carpeta principal. Cada foto editada lleva también su original.
    (Qué entra y cómo se escribe: services/zip_plans.py, el mismo código que usa el generador local.)
    """
    from app.services.zip_plans import plan_evidence, write_zip

    root, entries, total, missing, folders = plan_evidence(payload.model_dump(), _resolve_upload_path)
    if not total:
        raise HTTPException(400, "No hay fotos para guardar.")
    out_name = f"{root}.zip"
    out_path = OUTPUTS_DIR / out_name
    tmp_path = OUTPUTS_DIR / f".{out_name}.{os.getpid()}.tmp"
    try:
        write_zip(str(tmp_path), entries)
        os.replace(tmp_path, out_path)
        filestore.save_output(out_path)
    finally:
        if tmp_path.exists():
            tmp_path.unlink()
    return {
        "filename": out_name,
        "url": f"/api/files/outputs/{quote(out_name)}",
        "total": total,
        "missing": missing,
        "folders": folders,
    }
