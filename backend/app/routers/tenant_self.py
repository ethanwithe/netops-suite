"""
tenant_self.py
Lo que ve cada persona de su contrata: aviso de borrado por tiempo (5 días antes) y solicitudes de más tiempo.
Usuario normal: solo ve el aviso. Admin: pide al superadmin. Superadmin: pide al dueño (o reenvía lo del admin).
"""
import datetime as dt

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app import models
from app.auth import current_user, log_activity
from app.database import get_db
from app.services import retention

router = APIRouter(prefix="/api/tenant", tags=["tenant"])


def _tenant(db: Session, user: models.User) -> models.Tenant:
    t = db.get(models.Tenant, user.tenant_id) if user.tenant_id else None
    if not t:
        raise HTTPException(404, "Tu cuenta no pertenece a una contrata.")
    return t


def req_out(r: models.TenantRequest) -> dict:
    return {"id": r.id, "from_name": r.from_name, "to_level": r.to_level, "kind": r.kind, "days": r.days,
            "message": r.message, "status": r.status, "answer": r.answer,
            "created_at": r.created_at.isoformat() + "Z", "decided_at": r.decided_at.isoformat() + "Z" if r.decided_at else ""}


@router.get("/retention")
def my_retention(user: models.User = Depends(current_user), db: Session = Depends(get_db)):
    if user.role == "owner":
        return {"retention_days": 0, "soon": 0, "next": "", "items": [], "can_request": False}
    t = _tenant(db, user)
    only = None if user.role in ("superadmin", "admin") else {user.id}
    out = retention.summary(db, t, only)
    out["can_request"] = user.role in ("superadmin", "admin")
    out["level"] = user.role
    return out


class ReqIn(BaseModel):
    kind: str = "retention"
    days: int = Field(default=0, ge=0, le=36500)
    message: str = Field(default="", max_length=1000)


@router.get("/requests")
def my_requests(user: models.User = Depends(current_user), db: Session = Depends(get_db)):
    if user.role not in ("superadmin", "admin"):
        return []
    t = _tenant(db, user)
    q = db.query(models.TenantRequest).filter(models.TenantRequest.tenant_id == t.id)
    if user.role == "admin":
        q = q.filter(models.TenantRequest.from_user == user.id)
    else:
        q = q.filter((models.TenantRequest.to_level == "superadmin") | (models.TenantRequest.from_user == user.id))
    return [req_out(r) for r in q.order_by(models.TenantRequest.created_at.desc()).limit(100).all()]


@router.post("/requests")
def create_request(p: ReqIn, user: models.User = Depends(current_user), db: Session = Depends(get_db)):
    if user.role not in ("superadmin", "admin"):
        raise HTTPException(403, "Solo un administrador puede hacer solicitudes. Habla con tu administrador.")
    if p.kind not in ("retention", "feature", "other"):
        raise HTTPException(400, "Tipo de solicitud no válido.")
    if p.kind == "retention" and p.days < 1:
        raise HTTPException(400, "Indica cuántos días más necesitas.")
    t = _tenant(db, user)
    r = models.TenantRequest(tenant_id=t.id, from_user=user.id, from_name=user.full_name or user.username,
                             to_level="owner" if user.role == "superadmin" else "superadmin",
                             kind=p.kind, days=p.days, message=p.message.strip())
    db.add(r)
    db.commit()
    log_activity(db, user, "solicitud_creada", f"{p.kind} {p.days} d -> {r.to_level}")
    return req_out(r)


class DecideIn(BaseModel):
    action: str                       # forward | reject
    answer: str = Field(default="", max_length=500)


@router.post("/requests/{rid}/decide")
def decide(rid: str, p: DecideIn, user: models.User = Depends(current_user), db: Session = Depends(get_db)):
    """El superadmin responde lo que pidió un admin: lo reenvía al dueño o lo rechaza."""
    if user.role != "superadmin":
        raise HTTPException(403, "Solo el superadmin puede responder solicitudes.")
    r = db.get(models.TenantRequest, rid)
    if not r or r.tenant_id != user.tenant_id or r.to_level != "superadmin":
        raise HTTPException(404, "La solicitud no existe.")
    if r.status != "pending":
        raise HTTPException(409, "Esa solicitud ya fue respondida.")
    if p.action not in ("forward", "reject"):
        raise HTTPException(400, "Acción no válida.")
    r.decided_by, r.answer, r.decided_at = user.id, p.answer.strip(), dt.datetime.utcnow()
    if p.action == "forward":
        r.status = "forwarded"
        db.add(models.TenantRequest(tenant_id=r.tenant_id, from_user=user.id, from_name=f"{user.full_name or user.username} (por {r.from_name})",
                                    to_level="owner", kind=r.kind, days=r.days, message=r.message))
    else:
        r.status = "rejected"
    db.commit()
    log_activity(db, user, "solicitud_" + p.action, r.from_name)
    return req_out(r)
