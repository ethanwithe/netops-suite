"""
tenancy.py
Contratas (tenants): licencia por tiempo, funciones permitidas y tema. El dueño de la app (rol «owner») no pertenece a
ninguna contrata y ve todas; el resto solo ve a su propia contrata.
"""
import datetime as dt

from sqlalchemy.orm import Session

from app import models

DEFAULT_TENANT = "Witlink S.A.C."
UNITS = {"hours": "horas", "days": "días", "months": "meses", "years": "años"}


def add_period(base: dt.datetime, amount: int, unit: str) -> dt.datetime:
    if unit == "hours":
        return base + dt.timedelta(hours=amount)
    if unit == "days":
        return base + dt.timedelta(days=amount)
    if unit in ("months", "years"):
        months = amount * (12 if unit == "years" else 1)
        y, m = divmod(base.month - 1 + months, 12)
        year, month = base.year + y, m + 1
        import calendar
        day = min(base.day, calendar.monthrange(year, month)[1])
        return base.replace(year=year, month=month, day=day)
    raise ValueError("Unidad no válida (horas, días, meses o años).")


def license_problem(t: models.Tenant | None, now: dt.datetime | None = None) -> str | None:
    if t is None:
        return None
    if not t.active:
        return "La licencia de tu contrata está suspendida. Habla con el dueño de la aplicación."
    now = now or dt.datetime.utcnow()
    if t.license_until and now > t.license_until:
        return "La licencia de tu contrata venció. Solicita su renovación."
    return None


def days_left(t: models.Tenant, now: dt.datetime | None = None):
    if not t.license_until:
        return None
    now = now or dt.datetime.utcnow()
    return round((t.license_until - now).total_seconds() / 86400, 2)


def attach(db: Session, user: models.User) -> models.User:
    """Anota en el usuario (solo en memoria) el bloqueo y las funciones de su contrata."""
    user._tenant_block = None
    user._tenant_features = None
    user._tenant_info = None
    if user.role != "owner" and user.tenant_id:
        t = db.get(models.Tenant, user.tenant_id)
        user._tenant_block = license_problem(t)
        user._tenant_features = None if (t is None or t.features is None) else list(t.features)
        if t is not None:
            user._tenant_info = {"id": t.id, "name": t.name, "theme": t.theme or {}, "days_left": days_left(t),
                                 "license_until": t.license_until.isoformat() + "Z" if t.license_until else "",
                                 "retention_days": t.retention_days,
                                 "features": t.features}
    return user


def default_tenant(db: Session) -> models.Tenant:
    t = db.query(models.Tenant).filter(models.Tenant.name == DEFAULT_TENANT).first()
    if not t:
        t = models.Tenant(name=DEFAULT_TENANT)
        db.add(t)
        db.commit()
    return t


def tenant_out(db: Session, t: models.Tenant) -> dict:
    users = db.query(models.User).filter(models.User.tenant_id == t.id).all()
    ids = {u.id for u in users}
    clients = 0
    if ids:
        clients = db.query(models.ClientShare.client_id).filter(models.ClientShare.user_id.in_(ids)).distinct().count()
    return {
        "id": t.id, "name": t.name, "active": t.active, "notes": t.notes,
        "license_start": t.license_start.isoformat() + "Z" if t.license_start else "",
        "license_until": t.license_until.isoformat() + "Z" if t.license_until else "",
        "days_left": days_left(t), "problem": license_problem(t) or "",
        "features": t.features, "retention_days": t.retention_days, "theme": t.theme or {},
        "users": len(users), "clients": clients,
        "created_at": t.created_at.isoformat() + "Z" if t.created_at else "",
    }


def users_q(db: Session):
    """Usuarios visibles para la petición actual: los de su contrata (el dueño ve todos, menos a sí mismo en listados)."""
    q = db.query(models.User)
    tid = db.info.get("tenant_id")
    return q.filter(models.User.tenant_id == tid) if tid else q


def scope_ids(db: Session) -> set | None:
    """ids de usuarios de la contrata de la petición (None = sin límite)."""
    if not db.info.get("tenant_id"):
        return None
    return {u.id for u in users_q(db).all()}


def mirror_tenant(db: Session, info: dict | None, user: models.User) -> None:
    """App de escritorio: copia local de la contrata de la nube (para validar la licencia sin conexión)."""
    if not info or not info.get("id"):
        return
    t = db.get(models.Tenant, info["id"])
    if not t:
        same = db.query(models.Tenant).filter(models.Tenant.name == info["name"]).first()
        t = models.Tenant(id=info["id"], name=info["name"] + ("" if not same else f" (local {same.id[:4]})"))
        db.add(t)
        db.flush()
        if same:   # la contrata local de fábrica pasa a ser la de la nube
            db.query(models.User).filter(models.User.tenant_id == same.id).update({"tenant_id": t.id})
            db.delete(same)
            db.flush()
            t.name = info["name"]
    t.name = info["name"]
    t.theme = info.get("theme") or {}
    t.features = info.get("features")
    t.retention_days = info.get("retention_days") or 0
    lu = info.get("license_until") or ""
    t.license_until = dt.datetime.fromisoformat(lu.rstrip("Z")) if lu else None
    t.active = True
    user.tenant_id = t.id
    db.commit()


def brand_for(db: Session, user) -> dict:
    """Marca de la contrata para los documentos: color y texto de cabecera, texto de pie."""
    if not getattr(user, "tenant_id", None) or user.role == "owner":
        return {}
    t = db.get(models.Tenant, user.tenant_id)
    th = (t.theme or {}) if t else {}
    return {k: th[k] for k in ("header_color", "header_text", "footer_text") if th.get(k)}
