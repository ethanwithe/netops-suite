"""
owner.py
Panel del dueño de la aplicación: crea contratas, les da licencia por horas/días/meses/años, elige sus funciones, tiempo de
guardado y colores, y administra los usuarios de cada una (superadmin, admin, usuario). Solo el rol «owner».
"""
import datetime as dt
import re

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from app import models
from app.auth import current_user, log_activity
from app.database import get_db
from app.routers.admin import _admin_row
from app.services import client_access as ca
from app.services import security, tenancy

router = APIRouter(prefix="/api/owner", tags=["owner"])
_USER = re.compile(r"^[a-z0-9._-]{3,40}$")
_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")


def owner_user(user: models.User = Depends(current_user)) -> models.User:
    if user.role != "owner":
        raise HTTPException(403, "Solo el dueño de la aplicación puede hacer esto.")
    return user


class LicenseIn(BaseModel):
    amount: int = Field(ge=1, le=100000)
    unit: str = "days"           # hours | days | months | years
    mode: str = "extend"         # extend (suma al vencimiento actual) | from_now (desde ahora)


class TenantIn(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    active: bool = True
    features: list[str] | None = None      # None = todas
    retention_days: int = Field(default=0, ge=0, le=36500)
    theme: dict[str, str] = {}
    notes: str = Field(default="", max_length=1000)
    menu: list[dict[str, str]] = []         # ventanas extra del menú: [{label, url}]
    license: LicenseIn | None = None       # vacío = sin vencimiento
    admin_username: str = ""
    admin_password: str = Field(default="", max_length=100)
    admin_name: str = ""


def _theme(t: dict) -> dict:
    """Colores de la interfaz, cabecera y pie de los documentos, y menú extra de la contrata."""
    out = {}
    for k in ("primary", "accent", "header_color"):
        v = (t or {}).get(k, "")
        if v:
            if not _COLOR.match(v):
                raise HTTPException(400, f"Color no válido en «{k}»: usa #RRGGBB.")
            out[k] = v
    for k, n in (("header_text", 90), ("footer_text", 110), ("drive_folder", 120)):
        v = str((t or {}).get(k, "") or "").strip()
        if v:
            out[k] = v[:n]
    return out


def _menu(items) -> list:
    out = []
    for it in (items or [])[:10]:
        label, url = str(it.get("label", "")).strip()[:40], str(it.get("url", "")).strip()[:400]
        if not label:
            continue
        if not re.match(r"^https://[^\s]+$", url):
            raise HTTPException(400, f"El enlace de «{label}» debe empezar con https://")
        out.append({"label": label, "url": url})
    return out


def _feats(f):
    if f is None:
        return None
    bad = [x for x in f if x not in security.FEATURES]
    if bad:
        raise HTTPException(400, "Función no válida: " + ", ".join(bad))
    return list(dict.fromkeys(f))


def _apply_license(t: models.Tenant, lic: LicenseIn):
    if lic.unit not in tenancy.UNITS:
        raise HTTPException(400, "Unidad no válida (hours, days, months, years).")
    now = dt.datetime.utcnow()
    base = t.license_until if (lic.mode == "extend" and t.license_until and t.license_until > now) else now
    t.license_until = tenancy.add_period(base, lic.amount, lic.unit)


def _tenant(db: Session, tid: str) -> models.Tenant:
    t = db.get(models.Tenant, tid)
    if not t:
        raise HTTPException(404, "La contrata no existe.")
    return t


def _new_user(db: Session, t: models.Tenant, username: str, password: str, role: str, full_name: str = "", must_change: bool = True):
    username = username.strip().lower()
    if not _USER.match(username):
        raise HTTPException(400, "Usuario: 3 a 40 caracteres, solo letras, números, punto, guion y guion bajo.")
    if len(password) < 8:
        raise HTTPException(400, "La contraseña debe tener al menos 8 caracteres.")
    if role not in security.ROLES:
        raise HTTPException(400, "Rol no válido.")
    if db.query(models.User).filter(models.User.username == username).first():
        raise HTTPException(409, "Ese usuario ya existe.")
    u = models.User(username=username, password_hash=security.hash_password(password), role=role,
                    full_name=full_name.strip(), tenant_id=t.id, must_change_password=must_change)
    db.add(u)
    return u


@router.get("/dashboard")
def dashboard(_: models.User = Depends(owner_user), db: Session = Depends(get_db)):
    tenants = db.query(models.Tenant).order_by(models.Tenant.created_at).all()
    rows = [tenancy.tenant_out(db, t) for t in tenants]
    day = dt.datetime.utcnow() - dt.timedelta(hours=24)
    return {
        "contratas": len(rows),
        "activas": sum(1 for r in rows if r["active"] and not r["problem"]),
        "vencidas": sum(1 for r in rows if r["problem"]),
        "por_vencer": sum(1 for r in rows if r["days_left"] is not None and 0 <= r["days_left"] <= 7),
        "usuarios": sum(r["users"] for r in rows),
        "clientes": sum(r["clients"] for r in rows),
        "conectados_24h": db.query(models.User).filter(models.User.last_login >= day, models.User.role != "owner").count(),
        "actividad_24h": db.query(models.ActivityLog).filter(models.ActivityLog.at >= day).count(),
        "tenants": rows,
    }


@router.get("/features")
def features(_: models.User = Depends(owner_user)):
    return [{"key": k, "label": v} for k, v in security.FEATURES.items()]


@router.post("/tenants")
def create_tenant(p: TenantIn, actor: models.User = Depends(owner_user), db: Session = Depends(get_db)):
    name = p.name.strip()
    if db.query(models.Tenant).filter(models.Tenant.name == name).first():
        raise HTTPException(409, "Ya existe una contrata con ese nombre.")
    t = models.Tenant(name=name, active=p.active, features=_feats(p.features), retention_days=p.retention_days,
                      theme={**_theme(p.theme), **({"menu": _menu(p.menu)} if p.menu else {})}, notes=p.notes)
    if p.license:
        _apply_license(t, p.license)
    db.add(t)
    db.flush()
    if p.admin_username:
        _new_user(db, t, p.admin_username, p.admin_password, "superadmin", p.admin_name or "Super administrador")
    db.commit()
    log_activity(db, actor, "contrata_creada", name)
    return tenancy.tenant_out(db, t)


@router.put("/tenants/{tid}")
def update_tenant(tid: str, p: TenantIn, actor: models.User = Depends(owner_user), db: Session = Depends(get_db)):
    t = _tenant(db, tid)
    name = p.name.strip()
    if db.query(models.Tenant).filter(models.Tenant.name == name, models.Tenant.id != t.id).first():
        raise HTTPException(409, "Ya existe una contrata con ese nombre.")
    t.name, t.active, t.features = name, p.active, _feats(p.features)
    t.retention_days, t.theme, t.notes = p.retention_days, {**_theme(p.theme), **({"menu": _menu(p.menu)} if p.menu else {})}, p.notes
    if not p.active:     # suspender cierra las sesiones de todos
        for u in db.query(models.User).filter(models.User.tenant_id == t.id).all():
            u.token_version = (u.token_version or 0) + 1
    db.commit()
    from app import auth
    auth.clear_auth_cache()
    log_activity(db, actor, "contrata_editada", name)
    return tenancy.tenant_out(db, t)


@router.post("/tenants/{tid}/license")
def set_license(tid: str, p: LicenseIn, actor: models.User = Depends(owner_user), db: Session = Depends(get_db)):
    t = _tenant(db, tid)
    _apply_license(t, p)
    db.commit()
    from app import auth
    auth.clear_auth_cache()
    log_activity(db, actor, "licencia_renovada", f"{t.name}: hasta {t.license_until.isoformat()}Z")
    return tenancy.tenant_out(db, t)


@router.delete("/tenants/{tid}/license")
def clear_license(tid: str, actor: models.User = Depends(owner_user), db: Session = Depends(get_db)):
    t = _tenant(db, tid)
    t.license_until = None
    db.commit()
    from app import auth
    auth.clear_auth_cache()
    log_activity(db, actor, "licencia_sin_vencimiento", t.name)
    return tenancy.tenant_out(db, t)


# ---------------------------------------------------------------- usuarios de cada contrata
class OwnerUserIn(BaseModel):
    username: str
    password: str = Field(max_length=100)
    role: str = "user"
    full_name: str = Field(default="", max_length=120)


@router.get("/tenants/{tid}/users")
def tenant_users(tid: str, _: models.User = Depends(owner_user), db: Session = Depends(get_db)):
    t = _tenant(db, tid)
    out = []
    for u in db.query(models.User).filter(models.User.tenant_id == t.id).order_by(models.User.created_at).all():
        d = _admin_row(u)
        d["clients"] = ca.count_clients(db, u.id)
        out.append(d)
    return out


@router.post("/tenants/{tid}/users")
def tenant_add_user(tid: str, p: OwnerUserIn, actor: models.User = Depends(owner_user), db: Session = Depends(get_db)):
    t = _tenant(db, tid)
    u = _new_user(db, t, p.username, p.password, p.role, p.full_name)
    db.commit()
    log_activity(db, actor, "usuario_creado", f"{u.username} ({u.role}) en {t.name}")
    return _admin_row(u)


class PwIn(BaseModel):
    password: str = Field(min_length=8, max_length=100)


@router.post("/tenants/{tid}/users/{uid}/password")
def tenant_user_password(tid: str, uid: str, p: PwIn, actor: models.User = Depends(owner_user), db: Session = Depends(get_db)):
    u = db.get(models.User, uid)
    if not u or u.tenant_id != tid:
        raise HTTPException(404, "El usuario no existe en esa contrata.")
    u.password_hash = security.hash_password(p.password)
    u.must_change_password = True
    u.token_version = (u.token_version or 0) + 1
    db.commit()
    log_activity(db, actor, "password_restablecida", u.username)
    return {"ok": True}


@router.get("/tenants/{tid}/activity")
def tenant_activity(tid: str, limit: int = 100, _: models.User = Depends(owner_user), db: Session = Depends(get_db)):
    t = _tenant(db, tid)
    ids = [u.id for u in db.query(models.User).filter(models.User.tenant_id == t.id).all()]
    rows = db.query(models.ActivityLog).filter(models.ActivityLog.user_id.in_(ids)).order_by(models.ActivityLog.at.desc()).limit(max(1, min(limit, 500))).all() if ids else []
    return [{"id": r.id, "username": r.username, "action": r.action, "detail": r.detail, "at": r.at.isoformat() + "Z"} for r in rows]


# ---------------------------------------------------------------- solicitudes de las contratas
@router.get("/requests")
def requests_list(status: str = "pending", _: models.User = Depends(owner_user), db: Session = Depends(get_db)):
    q = db.query(models.TenantRequest).filter(models.TenantRequest.to_level == "owner")
    if status:
        q = q.filter(models.TenantRequest.status == status)
    names = {t.id: t.name for t in db.query(models.Tenant).all()}
    out = []
    for r in q.order_by(models.TenantRequest.created_at.desc()).limit(200).all():
        out.append({"id": r.id, "tenant": names.get(r.tenant_id, ""), "tenant_id": r.tenant_id, "from_name": r.from_name, "kind": r.kind,
                    "days": r.days, "message": r.message, "status": r.status, "answer": r.answer,
                    "created_at": r.created_at.isoformat() + "Z"})
    return out


class OwnerDecideIn(BaseModel):
    action: str                     # approve | reject
    days: int | None = Field(default=None, ge=0, le=36500)   # días a sumar (por defecto los pedidos)
    answer: str = Field(default="", max_length=500)


@router.post("/requests/{rid}/decide")
def request_decide(rid: str, p: OwnerDecideIn, actor: models.User = Depends(owner_user), db: Session = Depends(get_db)):
    r = db.get(models.TenantRequest, rid)
    if not r or r.to_level != "owner":
        raise HTTPException(404, "La solicitud no existe.")
    if r.status != "pending":
        raise HTTPException(409, "Ya fue respondida.")
    if p.action not in ("approve", "reject"):
        raise HTTPException(400, "Acción no válida.")
    if p.action == "approve" and r.kind == "retention":
        t = _tenant(db, r.tenant_id)
        t.retention_days = (t.retention_days or 0) + (p.days if p.days is not None else r.days)
    r.status = "approved" if p.action == "approve" else "rejected"
    r.decided_by, r.answer, r.decided_at = actor.id, p.answer.strip(), dt.datetime.utcnow()
    db.commit()
    log_activity(db, actor, "solicitud_" + p.action, f"{r.from_name}: {r.kind} {r.days} d")
    return {"ok": True}


@router.post("/purge")
def purge_now(actor: models.User = Depends(owner_user), db: Session = Depends(get_db)):
    """Borra ahora lo que ya pasó su tiempo de guardado (también corre solo cada 6 horas)."""
    from app.services import retention
    res = retention.purge_all(db)
    log_activity(db, actor, "purga_manual", str(res))
    return res


# ---------------------------------------------------------------- más herramientas del dueño
class ActiveIn(BaseModel):
    active: bool


@router.post("/tenants/{tid}/users/{uid}/active")
def tenant_user_active(tid: str, uid: str, p: ActiveIn, actor: models.User = Depends(owner_user), db: Session = Depends(get_db)):
    """Activa o desactiva una cuenta de la contrata (al desactivarla se cierran sus sesiones)."""
    u = db.get(models.User, uid)
    if not u or u.tenant_id != tid or u.role == "owner":
        raise HTTPException(404, "El usuario no existe en esa contrata.")
    u.active = p.active
    if not p.active:
        u.token_version = (u.token_version or 0) + 1
    db.commit()
    log_activity(db, actor, "usuario_activado" if p.active else "usuario_desactivado", u.username)
    return {"ok": True, "active": u.active}


@router.post("/tenants/{tid}/users/{uid}/logout")
def tenant_user_logout(tid: str, uid: str, actor: models.User = Depends(owner_user), db: Session = Depends(get_db)):
    u = db.get(models.User, uid)
    if not u or u.tenant_id != tid:
        raise HTTPException(404, "El usuario no existe en esa contrata.")
    u.token_version = (u.token_version or 0) + 1
    db.commit()
    log_activity(db, actor, "sesion_cerrada_por_dueno", u.username)
    return {"ok": True}


@router.post("/tenants/{tid}/logout-all")
def tenant_logout_all(tid: str, actor: models.User = Depends(owner_user), db: Session = Depends(get_db)):
    """Cierra las sesiones de todos los usuarios de la contrata (tienen que volver a iniciar sesión)."""
    t = _tenant(db, tid)
    n = 0
    for u in db.query(models.User).filter(models.User.tenant_id == t.id).all():
        u.token_version = (u.token_version or 0) + 1
        n += 1
    db.commit()
    log_activity(db, actor, "sesiones_cerradas_contrata", f"{t.name}: {n} usuarios")
    return {"ok": True, "users": n}


@router.get("/activity")
def global_activity(tenant: str = "", q: str = "", limit: int = 150, _: models.User = Depends(owner_user), db: Session = Depends(get_db)):
    """Actividad de todas las contratas (o de una) con búsqueda por usuario, acción o detalle."""
    names = {t.id: t.name for t in db.query(models.Tenant).all()}
    users = {u.id: u.tenant_id for u in db.query(models.User).all()}
    qq = db.query(models.ActivityLog)
    if tenant:
        ids = [uid for uid, tid in users.items() if tid == tenant]
        qq = qq.filter(models.ActivityLog.user_id.in_(ids)) if ids else qq.filter(models.ActivityLog.id == "-")
    if q.strip():
        like = f"%{q.strip().lower()}%"
        qq = qq.filter((func.lower(models.ActivityLog.username).like(like)) | (func.lower(models.ActivityLog.action).like(like)) | (func.lower(models.ActivityLog.detail).like(like)))
    rows = qq.order_by(models.ActivityLog.at.desc()).limit(max(1, min(limit, 500))).all()
    return [{"id": r.id, "username": r.username, "action": r.action, "detail": r.detail, "at": r.at.isoformat() + "Z",
             "tenant": names.get(users.get(r.user_id) or "", "")} for r in rows]


class OwnerAnnounceIn(BaseModel):
    text: str = Field(default="", max_length=600)
    level: str = "info"
    active: bool = True


@router.put("/announcement")
def owner_announcement(p: OwnerAnnounceIn, actor: models.User = Depends(owner_user), db: Session = Depends(get_db)):
    """Anuncio para todas las contratas (franja arriba de la app). Con texto vacío se retira."""
    if p.level not in ("info", "warn", "alert"):
        raise HTTPException(400, "Nivel no válido.")
    import secrets
    row = db.get(models.AppSetting, "announcement") or models.AppSetting(key="announcement")
    row.value = {"text": p.text.strip(), "level": p.level, "active": p.active and bool(p.text.strip()), "id": secrets.token_hex(4)}
    row.updated_at, row.updated_by = dt.datetime.utcnow(), actor.username
    db.add(row)
    db.commit()
    log_activity(db, actor, "anuncio", ("publicado: " if row.value["active"] else "retirado: ") + p.text.strip()[:80])
    return {"ok": True, **row.value}


@router.get("/announcement")
def owner_announcement_get(_: models.User = Depends(owner_user), db: Session = Depends(get_db)):
    row = db.get(models.AppSetting, "announcement")
    v = (row.value if row else None) or {}
    return {"text": v.get("text", ""), "level": v.get("level", "info"), "active": bool(v.get("active"))}


# ---------------------------------------------------------------- rol de un usuario y eliminar contrata
class RoleIn(BaseModel):
    role: str


@router.post("/tenants/{tid}/users/{uid}/role")
def tenant_user_role(tid: str, uid: str, p: RoleIn, actor: models.User = Depends(owner_user), db: Session = Depends(get_db)):
    """Pasa a un usuario de la contrata a superadmin, admin o usuario."""
    u = db.get(models.User, uid)
    if not u or u.tenant_id != tid:
        raise HTTPException(404, "El usuario no existe en esa contrata.")
    if p.role not in security.ROLES:
        raise HTTPException(400, "Rol no válido.")
    if u.role == "superadmin" and p.role != "superadmin":
        otros = db.query(models.User).filter(models.User.role == "superadmin", models.User.tenant_id == tid, models.User.id != u.id, models.User.active == True).count()  # noqa: E712
        if otros == 0:
            raise HTTPException(400, "Debe quedar al menos un superadmin activo en la contrata.")
    if p.role != u.role:
        old = u.role
        u.role = p.role
        u.token_version = (u.token_version or 0) + 1      # su sesión se renueva con el rol nuevo
        db.commit()
        log_activity(db, actor, "rol_cambiado", f"{u.username}: {old} -> {p.role}")
    return _admin_row(u)


class DeleteTenantIn(BaseModel):
    confirm: str = ""           # hay que escribir el nombre exacto de la contrata
    with_data: bool = False     # True = también borra sus clientes y trabajo guardado


@router.delete("/tenants/{tid}")
def delete_tenant(tid: str, p: DeleteTenantIn, actor: models.User = Depends(owner_user), db: Session = Depends(get_db)):
    """Elimina una contrata con sus usuarios. Si tiene clientes, solo se borra con with_data=True (y escribiendo su nombre)."""
    t = _tenant(db, tid)
    if p.confirm.strip() != t.name:
        raise HTTPException(400, "Escribe el nombre exacto de la contrata para confirmar.")
    users = db.query(models.User).filter(models.User.tenant_id == t.id).all()
    ids = [u.id for u in users]
    cids = {r.client_id for r in db.query(models.ClientShare).filter(models.ClientShare.user_id.in_(ids)).all()} if ids else set()
    if cids and not p.with_data:
        raise HTTPException(409, f"La contrata tiene {len(cids)} cliente(s) con trabajo guardado. Confirma que también se borren, o desactívala en vez de eliminarla.")
    for cid in cids:
        db.query(models.WorkspaceVersion).filter(models.WorkspaceVersion.client_id == cid).delete()
        db.query(models.UserWorkspace).filter(models.UserWorkspace.client_id == cid).delete()
        db.query(models.ClientShare).filter(models.ClientShare.client_id == cid).delete()
        db.query(models.Client).filter(models.Client.id == cid).delete()
    name = t.name
    for u in users:
        db.delete(u)
    db.query(models.TenantRequest).filter(models.TenantRequest.tenant_id == t.id).delete()
    db.delete(t)
    db.commit()
    log_activity(db, actor, "contrata_eliminada", f"{name} ({len(users)} usuarios, {len(cids)} clientes)")
    return {"ok": True, "usuarios": len(users), "clientes": len(cids)}
