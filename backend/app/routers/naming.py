"""
naming.py (router)
Nombre con el que se guardan los documentos (reporte fotográfico, Poder Judicial, CheckList, gráfica).
El administrador puede cambiar la plantilla para todos (formato base) o solo para él; cada usuario puede
tener la suya. Orden: la propia > la base de la contrata > la base general > la de fábrica.
"""
import datetime as dt
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app import models
from app.auth import current_user
from app.database import get_db
from app.services import naming, security

router = APIRouter(prefix="/api/naming", tags=["naming"])

SAMPLE = {"sot": "SOT-2334", "cid": "9866", "cliente": "Cliente Demo", "sede": "Sede Lima", "proy": "Proyecto", "contrata": "Mi contrata",
          "version": "01", "nombre": "Mi documento"}


def _tkey(user) -> str:
    return f"naming:base:{getattr(user, 'tenant_id', None) or 'global'}"


def _mkey(user) -> str:
    return f"naming:me:{user.id}"


def _val(db: Session, key: str) -> dict:
    row = db.get(models.AppSetting, key)
    return dict(row.value or {}) if row and isinstance(row.value, dict) else {}


def _save(db: Session, key: str, val: dict, user) -> None:
    row = db.get(models.AppSetting, key)
    if row:
        row.value, row.updated_by, row.updated_at = val, user.id, dt.datetime.utcnow()
    else:
        db.add(models.AppSetting(key=key, value=val, updated_by=user.id))


def base_templates(db: Session, user) -> dict:
    out = {}
    if getattr(user, "tenant_id", None):
        out.update(_val(db, "naming:base:global"))
    out.update(_val(db, _tkey(user)))
    return {k: v for k, v in out.items() if k in naming.KINDS and naming.clean_template(v)}


def effective_templates(db: Session, user) -> dict:
    base = base_templates(db, user)
    mine = {k: v for k, v in _val(db, _mkey(user)).items() if k in naming.KINDS and naming.clean_template(v)}
    return {k: mine.get(k) or base.get(k) or naming.DEFAULT_TEMPLATES[k] for k in naming.KINDS}


def name_for(db: Session, user, kind: str, data: dict, ext: str = ".pdf", tpl: Optional[str] = None) -> str:
    """Nombre del archivo: la plantilla que mandó la pantalla o, si no, la que le corresponde al usuario."""
    t = naming.clean_template(tpl) or effective_templates(db, user)[kind]
    return naming.render_name(t, kind, data, ext)


@router.get("")
def get_all(user: models.User = Depends(current_user), db: Session = Depends(get_db)):
    base, mine, eff = base_templates(db, user), _val(db, _mkey(user)), effective_templates(db, user)
    return {
        "kinds": {k: {"label": naming.KINDS[k], "default": naming.DEFAULT_TEMPLATES[k], "base": base.get(k, ""), "mine": mine.get(k, ""),
                      "effective": eff[k], "example": naming.render_name(eff[k], k, SAMPLE, ".pdf")} for k in naming.KINDS},
        "tokens": naming.TOKENS,
        "can_edit_all": security.is_admin(user),
    }


class NameIn(BaseModel):
    template: str
    scope: str = "me"          # "me" = solo yo · "all" = todos (formato base; solo administradores)


class PreviewIn(BaseModel):
    template: str
    kind: str = "recorrido"
    ext: str = ".pdf"


def _check_kind(kind: str) -> None:
    if kind not in naming.KINDS:
        raise HTTPException(404, "Tipo de documento desconocido")


@router.post("/preview")
def preview(p: PreviewIn, user: models.User = Depends(current_user)):
    _check_kind(p.kind)
    t = naming.clean_template(p.template)
    if not t:
        raise HTTPException(400, "La plantilla no es válida: usa campos como {cid0}, {sot0}, {cliente}")
    return {"name": naming.render_name(t, p.kind, SAMPLE, p.ext if p.ext in (".pdf", ".docx", ".pptx") else ".pdf")}


@router.put("/{kind}")
def put_one(kind: str, p: NameIn, user: models.User = Depends(current_user), db: Session = Depends(get_db)):
    _check_kind(kind)
    t = naming.clean_template(p.template)
    if not t:
        raise HTTPException(400, "La plantilla no es válida: usa campos como {cid0}, {sot0}, {cliente}")
    if p.scope == "all":
        if not security.is_admin(user):
            raise HTTPException(403, "Solo un administrador puede cambiar el nombre para todos")
        val = _val(db, _tkey(user))
        val[kind] = t
        _save(db, _tkey(user), val, user)
        # «Para todos»: se quitan los nombres personales de ese documento para que el cambio llegue a todo el equipo
        q = db.query(models.User)
        if user.role != "owner":
            q = q.filter(models.User.tenant_id == user.tenant_id)
        for u in q.all():
            if u.id == user.id:
                continue
            mv = _val(db, _mkey(u))
            if kind in mv:
                mv.pop(kind)
                _save(db, _mkey(u), mv, user)
        mine = _val(db, _mkey(user))
        if kind in mine:
            mine.pop(kind)
            _save(db, _mkey(user), mine, user)
    else:
        mv = _val(db, _mkey(user))
        mv[kind] = t
        _save(db, _mkey(user), mv, user)
    db.commit()
    return get_all(user, db)


@router.delete("/{kind}")
def reset_one(kind: str, scope: str = "me", user: models.User = Depends(current_user), db: Session = Depends(get_db)):
    """Quita la plantilla propia (scope=me) o la base (scope=all, administradores): vuelve a la anterior/de fábrica."""
    _check_kind(kind)
    if scope == "all":
        if not security.is_admin(user):
            raise HTTPException(403, "Solo un administrador puede cambiar el nombre para todos")
        key = _tkey(user)
    else:
        key = _mkey(user)
    val = _val(db, key)
    val.pop(kind, None)
    _save(db, key, val, user)
    db.commit()
    return get_all(user, db)
