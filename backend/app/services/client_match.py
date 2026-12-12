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


def coincidencias(a: dict, b: dict) -> list[str]:
    """Qué campos coinciden entre dos clientes (SOT igual o casi igual, nombre, CID, proyecto)."""
    hits = []
    if _same_sot(a.get("sot", ""), b.get("sot", "")):
        hits.append("sot")
    if _same_text(a.get("nombre", ""), b.get("nombre", "")):
        hits.append("nombre")
    if a.get("cid") and b.get("cid") and _norm(a["cid"]) == _norm(b["cid"]):
        hits.append("cid")
    if _same_text(a.get("proy", ""), b.get("proy", "")):
        hits.append("proy")
    return hits


def grupos(rows: list[dict]) -> list[dict]:
    """Agrupa clientes que coinciden de a pares en 2 o más campos. Devuelve [{clientes:[...], coinciden:[...]}]."""
    n = len(rows)
    parent = list(range(n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    why: dict[int, set] = {}
    for i in range(n):
        for j in range(i + 1, n):
            h = coincidencias(rows[i], rows[j])
            if len(h) >= 2:
                parent[find(i)] = find(j)
                why.setdefault(i, set()).update(h)
                why.setdefault(j, set()).update(h)
    out: dict[int, dict] = {}
    for i in range(n):
        if i in why:
            g = out.setdefault(find(i), {"clientes": [], "coinciden": set()})
            g["clientes"].append(rows[i])
            g["coinciden"] |= why[i]
    res = [{"clientes": g["clientes"], "coinciden": sorted(g["coinciden"])} for g in out.values()]
    res.sort(key=lambda g: -len(g["clientes"]))
    return res
