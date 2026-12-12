"""
client_match.py
Detecta clientes que probablemente son el mismo aunque se haya escrito distinto (SOT con un dígito mal,
nombre con una letra de menos...). Se compara SOT, nombre, CID y proyecto: si coinciden al menos DOS, se pregunta.
"""
import re
import unicodedata
from difflib import SequenceMatcher

from sqlalchemy.orm import Session

from app import models
from app.services import client_access as ca


def _norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", str(s or "")).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def _sot(s: str) -> str:
    return re.sub(r"\D", "", str(s or "")) or _norm(s).replace(" ", "")


def _same_text(a: str, b: str) -> bool:
    a, b = _norm(a), _norm(b)
    if not a or not b:
        return False
    return a == b or (min(len(a), len(b)) >= 5 and SequenceMatcher(None, a, b).ratio() >= 0.88)


def _same_sot(a: str, b: str) -> bool:
    a, b = _sot(a), _sot(b)
    if not a or not b:
        return False
    if a == b:
        return True
    if len(a) != len(b) or len(a) < 6:       # a medio escribir no cuenta
        return False
    diff = [i for i in range(len(a)) if a[i] != b[i]]
    return len(diff) <= 2 and (len(diff) == 1 or (len(diff) == 2 and diff[1] == diff[0] + 1 and a[diff[0]] == b[diff[1]] and a[diff[1]] == b[diff[0]]))


def similar(db: Session, user: models.User, sot: str, nombre: str = "", cid: str = "", proy: str = "") -> list[dict]:
    """Clientes míos (otros distintos a la SOT exacta) que coinciden en 2 o más de: SOT, nombre, CID, proyecto."""
    out = []
    for c in ca.visible(db, user).all():
        if _sot(c.sot) == _sot(sot):
            continue                               # misma SOT = es el mismo cliente, como siempre
        hits = []
        if _same_sot(sot, c.sot):
            hits.append("sot")
        if _same_text(nombre, c.nombre):
            hits.append("nombre")
        if cid and c.cid and _norm(cid) == _norm(c.cid):
            hits.append("cid")
        if _same_text(proy, c.proy):
            hits.append("proy")
        if len(hits) >= 2:
            out.append({"id": c.id, "sot": c.sot, "nombre": c.nombre, "cid": c.cid, "proy": c.proy, "coinciden": hits})
    out.sort(key=lambda r: -len(r["coinciden"]))
    return out[:5]
