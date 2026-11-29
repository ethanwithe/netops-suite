"""
retention.py
Tiempo de guardado por contrata: lo que lleva más de `retention_days` sin tocarse se borra (clientes, ventanas guardadas,
fotos y reportes que solo ellos usan, y la actividad). 5 días antes se avisa. 0 días = no se borra nada.
Solo corre en la nube (en el escritorio cada técnico conserva lo suyo).
"""
import datetime as dt
import json
import os
import re
import threading
import time

from sqlalchemy.orm import Session

from app import models
from app.config import OUTPUTS_DIR, UPLOADS_DIR

WARN_DAYS = 5
_NAME = re.compile(r"[\w\-. ]+\.(?:jpe?g|png|webp|gif|bmp|pdf|docx|zip|pptx|xlsx)", re.I)


def _last_touch(c: models.Client) -> dt.datetime:
    return max([d for d in (c.updated_at, c.created_at) if d] or [dt.datetime.utcnow()])


def expires_at(c: models.Client, days: int) -> dt.datetime:
    return _last_touch(c) + dt.timedelta(days=days)


def _tenant_clients(db: Session, t: models.Tenant):
    ids = {u.id for u in db.query(models.User).filter(models.User.tenant_id == t.id).all()}
    if not ids:
        return [], ids
    cids = {r.client_id for r in db.query(models.ClientShare).filter(models.ClientShare.user_id.in_(ids)).all()}
    return ([c for c in db.query(models.Client).all() if c.id in cids], ids)


def summary(db: Session, t: models.Tenant, user_ids: set | None = None) -> dict:
    """Qué se borrará pronto. user_ids limita a los clientes de esas personas (un usuario solo ve los suyos)."""
    days = int(t.retention_days or 0)
    if days <= 0:
        return {"retention_days": 0, "soon": 0, "next": "", "items": []}
    now = dt.datetime.utcnow()
    rows, _ = _tenant_clients(db, t)
    items = []
    for c in rows:
        if user_ids is not None:
            sh = {r.user_id for r in db.query(models.ClientShare).filter(models.ClientShare.client_id == c.id).all()}
            if not (sh & user_ids):
                continue
        exp = expires_at(c, days)
        left = (exp - now).total_seconds() / 86400
        if left <= WARN_DAYS:
            items.append({"id": c.id, "sot": c.sot, "nombre": c.nombre, "expires": exp.isoformat() + "Z", "days_left": round(left, 1)})
    items.sort(key=lambda x: x["days_left"])
    return {"retention_days": days, "soon": len(items), "next": items[0]["expires"] if items else "", "items": items[:50]}


def _names(*objs) -> set:
    out = set()
    for o in objs:
        try:
            out |= {m.group(0).strip() for m in _NAME.finditer(json.dumps(o, ensure_ascii=False, default=str))}
        except Exception:  # noqa: BLE001
            pass
    return out


def _client_names(db: Session, c: models.Client) -> set:
    ws = [w.state for w in db.query(models.UserWorkspace).filter(models.UserWorkspace.client_id == c.id).all()]
    return _names(c.datos, c.reportes, ws)


def _drop_file(db: Session, name: str) -> None:
    row = db.get(models.StoredFile, name)
    if row:
        if row.tg_chat and row.tg_msg:
            try:
                from app.services import telegram_store
                telegram_store.delete(row.tg_chat, row.tg_msg)
            except Exception:  # noqa: BLE001
                pass
        db.delete(row)
    for base in (UPLOADS_DIR, OUTPUTS_DIR):
        try:
            os.remove(os.path.join(str(base), name))
        except OSError:
            pass


def purge_tenant(db: Session, t: models.Tenant, now: dt.datetime | None = None) -> dict:
    days = int(t.retention_days or 0)
    res = {"clientes": 0, "archivos": 0, "actividad": 0}
    if days <= 0:
        return res
    now = now or dt.datetime.utcnow()
    cutoff = now - dt.timedelta(days=days)
    rows, uids = _tenant_clients(db, t)
    old = [c for c in rows if _last_touch(c) < cutoff]
    if old:
        old_ids = {c.id for c in old}
        keep_names = set()
        for c in db.query(models.Client).all():
            if c.id not in old_ids:
                keep_names |= _client_names(db, c)
        for c in old:
            for n in _client_names(db, c) - keep_names:
                _drop_file(db, n)
                res["archivos"] += 1
            db.query(models.WorkspaceVersion).filter(models.WorkspaceVersion.client_id == c.id).delete()
            db.query(models.UserWorkspace).filter(models.UserWorkspace.client_id == c.id).delete()
            db.query(models.ClientShare).filter(models.ClientShare.client_id == c.id).delete()
            db.delete(c)
            res["clientes"] += 1
    if uids:
        res["actividad"] = db.query(models.ActivityLog).filter(models.ActivityLog.user_id.in_(uids), models.ActivityLog.at < cutoff).delete(synchronize_session=False)
    db.commit()
    return res


def purge_all(db: Session) -> dict:
    tot = {"clientes": 0, "archivos": 0, "actividad": 0}
    for t in db.query(models.Tenant).filter(models.Tenant.retention_days > 0).all():
        r = purge_tenant(db, t)
        for k in tot:
            tot[k] += r[k]
        if r["clientes"]:
            db.add(models.ActivityLog(user_id=None, username="sistema", action="borrado_por_tiempo",
                                      detail=f"{t.name}: {r['clientes']} cliente(s), {r['archivos']} archivo(s)"))
            db.commit()
    return tot


def start_background() -> None:
    """Revisa cada 6 horas (solo en la nube)."""
    if os.getenv("NETOPS_DESKTOP", "").lower() in ("1", "true", "yes"):
        return

    def loop():
        from app.database import SessionLocal
        time.sleep(120)
        while True:
            db = SessionLocal()
            try:
                purge_all(db)
            except Exception:  # noqa: BLE001
                pass
            finally:
                db.close()
            time.sleep(6 * 3600)

    threading.Thread(target=loop, daemon=True, name="retention").start()
