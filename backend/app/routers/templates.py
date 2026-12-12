from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, WebSocket
from sqlalchemy.orm import Session

from app.auth import current_user, ws_user
from app.database import get_db
from app import models, schemas
from app.services import cache
from app.services import config_builder as cb
from app.services.vendor_commands import VENDORS, get_config_mode
from app.services.device_link import apply_raw_lines
from app.ws_utils import run_streaming

router = APIRouter(prefix="/api/templates", tags=["templates"])


# ---------------------------------------------------------------- catálogo editable (marcas, modelos)
import datetime as _dt
import re as _re
from pydantic import BaseModel as _BM


def _ckey(user) -> str:
    return f"tpl:cfg:{getattr(user, 'tenant_id', None) or 'global'}"


def _cfg(db: Session, user) -> dict:
    row = db.get(models.AppSetting, _ckey(user))
    v = dict(row.value or {}) if row and isinstance(row.value, dict) else {}
    v.setdefault("labels", {}); v.setdefault("custom", []); v.setdefault("modelos", {}); v.setdefault("hidden", []); v.setdefault("opciones", {}); v.setdefault("servicios", {})
    return v


def _save_cfg(db: Session, user, v: dict) -> None:
    row = db.get(models.AppSetting, _ckey(user))
    if row:
        row.value, row.updated_by, row.updated_at = v, user.id, _dt.datetime.utcnow()
    else:
        db.add(models.AppSetting(key=_ckey(user), value=v, updated_by=user.id))
    db.commit()


def _catalog(db: Session, user) -> dict:
    v = _cfg(db, user)
    marcas = [{"key": k, "label": v["labels"].get(k) or d["label"], "custom": False} for k, d in VENDORS.items() if k not in v["hidden"]]
    marcas += [{"key": c["key"], "label": v["labels"].get(c["key"]) or c["label"], "custom": True} for c in v["custom"]]
    # servicios de cada marca: los que se le agregaron + los que ya usan sus fragmentos
    sv = {k: list(x) for k, x in v["servicios"].items()}
    for f in db.query(models.TemplateFragment).all():
        lst = sv.setdefault(f.marca, [])
        for c in f.servicios or []:
            if c not in lst:
                lst.append(c)
    return {"marcas": marcas, "modelos": v["modelos"], "opciones": v["opciones"], "servicios": sv}


@router.get("/catalog")
def get_catalog(user: models.User = Depends(current_user), db: Session = Depends(get_db)):
    return _catalog(db, user)


class MarcaIn(_BM):
    label: str
    key: Optional[str] = None


@router.put("/catalog/marca")
def put_marca(p: MarcaIn, user: models.User = Depends(current_user), db: Session = Depends(get_db)):
    """Cambia el nombre de una marca (también las de fábrica) o agrega una nueva."""
    label = p.label.strip()[:60]
    if not label:
        raise HTTPException(400, "Escribe el nombre de la marca.")
    v = _cfg(db, user)
    known = (set(VENDORS) - set(v["hidden"])) | {c["key"] for c in v["custom"]}
    if p.key and p.key in known:
        v["labels"] = {**v["labels"], p.key: label}
    else:
        key = _re.sub(r"[^a-z0-9]+", "_", label.lower()).strip("_") or "marca"
        if key in known:
            raise HTTPException(400, "Ya existe una marca con ese nombre.")
        v["custom"] = [*v["custom"], {"key": key, "label": label}]
    _save_cfg(db, user, v)
    cache.delete_prefix("fragments:")
    return _catalog(db, user)


@router.delete("/catalog/marca/{key}")
def del_marca(key: str, user: models.User = Depends(current_user), db: Session = Depends(get_db)):
    """Quita una marca de Plantillas (las de fábrica solo se ocultan aquí; el resto de la app no cambia)."""
    v = _cfg(db, user)
    custom = {c["key"] for c in v["custom"]}
    if key not in custom and key not in VENDORS:
        raise HTTPException(404, "Marca no encontrada.")
    if db.query(models.TemplateFragment).filter(models.TemplateFragment.marca == key).count():
        raise HTTPException(400, "Esa marca tiene plantillas (fragmentos) configuradas: bórralas primero y luego podrás quitarla.")
    if key in custom:
        v["custom"] = [c for c in v["custom"] if c["key"] != key]
    else:
        v["hidden"] = [*v["hidden"], key]
    v["modelos"] = {k: m for k, m in v["modelos"].items() if k != key}
    _save_cfg(db, user, v)
    return _catalog(db, user)


class ModelosIn(_BM):
    marca: str
    modelos: list[str]
    renombres: dict[str, str] = {}      # {nombre anterior: nombre nuevo} para actualizar los fragmentos


@router.put("/catalog/modelos")
def put_modelos(p: ModelosIn, user: models.User = Depends(current_user), db: Session = Depends(get_db)):
    """Lista de modelos de una marca. Si se renombra un modelo, se corrige también en los fragmentos que lo usaban."""
    v = _cfg(db, user)
    lst, seen = [], set()
    for m in p.modelos:
        m = m.strip()[:60]
        if m and m.lower() not in seen:
            seen.add(m.lower()); lst.append(m)
    v["modelos"] = {**v["modelos"], p.marca: lst}
    if p.renombres:
        for f in db.query(models.TemplateFragment).filter(models.TemplateFragment.marca == p.marca).all():
            cur = [x.strip() for x in (f.modelos_compatibles or "").split(",") if x.strip()]
            new = [p.renombres.get(x, x) for x in cur]
            if new != cur:
                f.modelos_compatibles = ", ".join(new)
        cache.delete_prefix("fragments:")
    _save_cfg(db, user, v)
    return _catalog(db, user)


def _frag_to_dict(f: models.TemplateFragment):
    return {
        "id": f.id, "nombre": f.nombre, "marca": f.marca,
        "modelos_compatibles": f.modelos_compatibles, "servicios": f.servicios,
        "orden": f.orden, "texto": f.texto,
    }


@router.get("/fragments", response_model=list[schemas.FragmentOut])
def list_fragments(marca: Optional[str] = None, servicio: Optional[str] = None, db: Session = Depends(get_db)):
    key = f"fragments:{marca or ''}:{servicio or ''}"
    cached = cache.get_json(key)
    if cached is not None:
        return cached
    q = db.query(models.TemplateFragment)
    if marca:
        q = q.filter(models.TemplateFragment.marca == marca)
    items = q.order_by(models.TemplateFragment.orden).all()
    if servicio:
        items = [f for f in items if servicio in (f.servicios or [])]
    cache.set_json(key, [schemas.FragmentOut.model_validate(r).model_dump() for r in items])
    return items


@router.post("/fragments", response_model=schemas.FragmentOut)
def create_fragment(payload: schemas.FragmentCreate, db: Session = Depends(get_db)):
    frag = models.TemplateFragment(**payload.model_dump())
    db.add(frag)
    db.commit()
    db.refresh(frag)
    cache.delete_prefix("fragments:")
    return frag


@router.put("/fragments/{frag_id}", response_model=schemas.FragmentOut)
def update_fragment(frag_id: str, payload: schemas.FragmentUpdate, db: Session = Depends(get_db)):
    frag = db.query(models.TemplateFragment).get(frag_id)
    if not frag:
        raise HTTPException(404, "Fragmento no encontrado.")
    for k, v in payload.model_dump().items():
        setattr(frag, k, v)
    db.commit()
    db.refresh(frag)
    cache.delete_prefix("fragments:")
    return frag


@router.delete("/fragments/{frag_id}")
def delete_fragment(frag_id: str, db: Session = Depends(get_db)):
    frag = db.query(models.TemplateFragment).get(frag_id)
    if not frag:
        raise HTTPException(404, "Fragmento no encontrado.")
    db.delete(frag)
    db.commit()
    cache.delete_prefix("fragments:")
    return {"ok": True}


@router.get("/placeholders")
def get_placeholders(fragment_ids: str, db: Session = Depends(get_db)):
    """fragment_ids: coma-separado. Devuelve las variables {..} usadas."""
    ids = [i for i in fragment_ids.split(",") if i]
    frags = db.query(models.TemplateFragment).filter(models.TemplateFragment.id.in_(ids)).all()
    vars_ = cb.find_placeholders_in_fragments([_frag_to_dict(f) for f in frags])
    return sorted(vars_)


@router.post("/build")
def build_template(payload: schemas.BuildTemplateRequest, db: Session = Depends(get_db)):
    frags = db.query(models.TemplateFragment).filter(
        models.TemplateFragment.id.in_(payload.fragment_ids)).all()
    text = cb.build_full_config(
        [_frag_to_dict(f) for f in frags], payload.variables,
        payload.extra_lan_networks, payload.acl_mgmt_ips,
    )
    return {"text": text, "has_missing": "[[FALTA:" in text}


@router.websocket("/apply")
async def apply_template_ws(websocket: WebSocket, db: Session = Depends(get_db), _u: str = Depends(ws_user("plantillas"))):
    await websocket.accept()
    params = await websocket.receive_json()

    payload = schemas.ApplyTemplateRequest(**params)
    frags = db.query(models.TemplateFragment).filter(
        models.TemplateFragment.id.in_(payload.fragment_ids)).all()
    text = cb.build_full_config(
        [_frag_to_dict(f) for f in frags], payload.variables,
        payload.extra_lan_networks, payload.acl_mgmt_ips,
    )
    modo = get_config_mode(payload.marca)
    lines = modo["enter"] + cb.to_command_lines(text) + modo["exit"] + modo["save"]

    def blocking(progress_cb):
        log_text = apply_raw_lines(payload.connection, lines, progress_cb=progress_cb)
        return {"config_text": text, "device_log": log_text}

    await run_streaming(websocket, blocking)
    await websocket.close()


class ServiciosIn(_BM):
    marca: str
    servicios: list[str]


@router.put("/catalog/servicios")
def put_servicios(p: ServiciosIn, user: models.User = Depends(current_user), db: Session = Depends(get_db)):
    """Servicios de una marca (cada marca tiene los suyos). No se puede quitar uno que sus fragmentos ya usan."""
    usados = {c for f in db.query(models.TemplateFragment).filter(models.TemplateFragment.marca == p.marca).all() for c in (f.servicios or [])}
    nuevo = list(dict.fromkeys(c for c in p.servicios if c))
    falta = usados - set(nuevo)
    if falta:
        raise HTTPException(400, "Esa marca tiene plantillas (fragmentos) que usan ese servicio: bórralas o cámbiales el servicio primero.")
    v = _cfg(db, user)
    v["servicios"] = {**v["servicios"], p.marca: nuevo}
    _save_cfg(db, user, v)
    return _catalog(db, user)


class OpcionIn(_BM):
    d: str = ""                 # descripción (solo para identificarla en la lista)
    vs: list[str] = []          # sub-opciones: lo que se escribe en la variable al elegir una
    v: str = ""                 # (formato anterior: un solo valor)


class OpcionesIn(_BM):
    variable: str
    opciones: list[OpcionIn]


@router.put("/catalog/opciones")
def put_opciones(p: OpcionesIn, user: models.User = Depends(current_user), db: Session = Depends(get_db)):
    """Opciones guardadas de una variable ({IP_WAN}...): al elegir una se escribe su valor en el campo."""
    var = p.variable.strip()[:80]
    if not var:
        raise HTTPException(400, "Falta la variable.")
    lst = []
    for o in p.opciones:
        vs = [x.strip()[:500] for x in (o.vs or ([o.v] if o.v else [])) if x.strip()]
        if o.d.strip() or vs:
            lst.append({"d": o.d.strip()[:120], "vs": vs})
    v = _cfg(db, user)
    ops = {k: x for k, x in v["opciones"].items() if k != var}
    if lst:
        ops[var] = lst
    v["opciones"] = ops
    _save_cfg(db, user, v)
    return _catalog(db, user)
