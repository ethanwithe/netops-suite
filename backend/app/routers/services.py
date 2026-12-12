from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.database import get_db
from app import models, schemas
from app.services import cache

router = APIRouter(prefix="/api/services", tags=["services"])


@router.get("", response_model=list[schemas.ServiceOut])
def list_services(db: Session = Depends(get_db)):
    cached = cache.get_json("services")
    if cached is not None:
        return cached
    rows = db.query(models.Service).order_by(models.Service.etiqueta).all()
    cache.set_json("services", [schemas.ServiceOut.model_validate(r).model_dump() for r in rows], ttl=600)
    return rows


@router.post("", response_model=schemas.ServiceOut)
def create_service(payload: schemas.ServiceCreate, db: Session = Depends(get_db)):
    existing = db.query(models.Service).filter_by(clave=payload.clave).first()
    if existing:
        raise HTTPException(400, "Ya existe un servicio con esa clave.")
    svc = models.Service(clave=payload.clave, etiqueta=payload.etiqueta)
    db.add(svc)
    db.commit()
    db.refresh(svc)
    cache.delete_prefix("services")
    return svc


@router.put("/{clave}", response_model=schemas.ServiceOut)
def rename_service(clave: str, payload: schemas.ServiceCreate, db: Session = Depends(get_db)):
    """Cambia el nombre que se muestra (la clave interna no cambia, así nada se rompe)."""
    svc = db.query(models.Service).filter_by(clave=clave).first()
    if not svc:
        raise HTTPException(404, "Servicio no encontrado.")
    et = payload.etiqueta.strip()
    if not et:
        raise HTTPException(400, "Escribe el nombre del servicio.")
    svc.etiqueta = et[:80]
    db.commit()
    db.refresh(svc)
    cache.delete_prefix("services")
    return svc


@router.delete("/{clave}")
def delete_service(clave: str, db: Session = Depends(get_db)):
    """Solo si ningún fragmento de plantilla ni item de checklist lo usa."""
    svc = db.query(models.Service).filter_by(clave=clave).first()
    if not svc:
        raise HTTPException(404, "Servicio no encontrado.")
    if any(clave in (f.servicios or []) for f in db.query(models.TemplateFragment).all()):
        raise HTTPException(400, "Hay plantillas (fragmentos) que usan este servicio: quítalo de ellas primero.")
    if db.query(models.ChecklistItem).filter(models.ChecklistItem.servicio == clave).count():
        raise HTTPException(400, "Este servicio tiene items de checklist configurados; no se puede borrar.")
    db.delete(svc)
    db.commit()
    cache.delete_prefix("services")
    return {"ok": True}
