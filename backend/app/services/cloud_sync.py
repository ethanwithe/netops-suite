"""
cloud_sync.py
App de escritorio: sincroniza la base local (SQLite) con la nube (la misma web en Railway) usando SOLO la API
pública /api/sync con la sesión del usuario. Nunca habla con Postgres ni necesita claves de la nube.

- Inicio de sesión: con Internet se valida contra la nube y se guarda una copia local de la cuenta (mismo id), así
  después se entra también sin conexión. Si la nube dice «contraseña incorrecta» a un usuario ya vinculado, no se entra.
- Subir: cada registro cambiado se envía con su versión base (idempotente). Si la nube tiene otra versión => CONFLICTO:
  nunca se pisa en silencio; el usuario elige «la mía» o «la de la nube».
- Bajar: se traen los cambios de la nube; si lo local también cambió => CONFLICTO.
- Fotos: se suben/bajan por su nombre (id único) con verificación de huella.
- El token de sesión se guarda protegido con DPAPI de Windows (en otros sistemas, archivo solo legible por el usuario).
"""
import base64
import datetime as dt
import hashlib
import json
import os
import re
import threading
from concurrent.futures import ThreadPoolExecutor
import time
import uuid
from pathlib import Path
from urllib.parse import quote, unquote
from typing import Any, Optional

import httpx
from sqlalchemy.orm import defer

from app import models
from app.config import OUTPUTS_DIR, UPLOADS_DIR
from app.database import SessionLocal
from app.routers import sync as S
from app.services import client_access as ca, reference_sync, security

DATA = {"client": S.client_data, "workspace": S.ws_data, "checklist_copy": S.ck_data}
ORDER = ("client", "workspace", "checklist_copy")
PHOTO_RE = re.compile(r"(?<![A-Za-z0-9-])([0-9a-fA-F-]{32,36}\.(?:png|jpe?g|gif|webp))(?![A-Za-z0-9])", re.I)
CYCLE_SECONDS = 10
REF_EVERY = 30          # los datos de referencia (usuarios, logos, catálogos) se revisan como mucho cada 30 s
_ref_at = [0.0]
BATCH_OPS, BATCH_BYTES = 50, 6_000_000


class NeedLogin(Exception):
    pass


class Offline(Exception):
    pass


# ------------------------------------------------------------------ configuración y token protegido
_cfg_lock = threading.Lock()


def _dir() -> Path:
    d = Path(os.getenv("NETOPS_DATA_DIR") or Path.home() / ".netops-suite")
    d.mkdir(parents=True, exist_ok=True)
    return d


def _cfg_path() -> Path:
    return _dir() / "cloud.json"


def load_cfg() -> dict:
    with _cfg_lock:
        try:
            return json.loads(_cfg_path().read_text("utf-8"))
        except (OSError, ValueError):
            return {}


def save_cfg(cfg: dict, *, set_pause: bool = False) -> None:
    """Guarda la configuración. «paused» solo lo cambia el interruptor (set_pause): un ciclo en curso con una copia vieja
    no debe volver a pausar ni a reanudar la sincronización al guardar sus cursores."""
    with _cfg_lock:
        p = _cfg_path()
        if not set_pause:
            try:
                cur = json.loads(p.read_text("utf-8"))
            except (OSError, ValueError):
                cur = {}
            if "paused" in cur:
                cfg["paused"] = cur["paused"]
            else:
                cfg.pop("paused", None)
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(cfg), "utf-8")
        try:
            os.chmod(tmp, 0o600)
        except OSError:
            pass
        os.replace(tmp, p)


def cloud_url() -> str:
    return (load_cfg().get("url") or os.getenv("NETOPS_CLOUD_URL", "")).strip().rstrip("/")


def _dpapi(data: bytes, protect: bool) -> bytes:
    import ctypes
    from ctypes import wintypes as wt

    class Blob(ctypes.Structure):
        _fields_ = [("cbData", wt.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

    buf = ctypes.create_string_buffer(data, len(data))
    src = Blob(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))
    out = Blob()
    fn = ctypes.windll.crypt32.CryptProtectData if protect else ctypes.windll.crypt32.CryptUnprotectData
    if not fn(ctypes.byref(src), None, None, None, None, 0, ctypes.byref(out)):
        raise OSError("DPAPI")
    try:
        return ctypes.string_at(out.pbData, out.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(out.pbData)


def protect_secret(text: str) -> str:
    raw = text.encode()
    if os.name == "nt":
        try:
            return "dpapi:" + base64.b64encode(_dpapi(raw, True)).decode()
        except Exception:  # noqa: BLE001
            pass
    return "file:" + base64.b64encode(raw).decode()


def unprotect_secret(blob: str) -> str:
    kind, _, body = (blob or "").partition(":")
    raw = base64.b64decode(body) if body else b""
    if kind == "dpapi":
        return _dpapi(raw, False).decode()
    return raw.decode()


def _token(cfg: dict) -> str:
    try:
        return unprotect_secret(cfg.get("token", "")) if cfg.get("token") else ""
    except Exception:  # noqa: BLE001
        return ""


def is_linked(username: str) -> bool:
    return username.strip().lower() in (load_cfg().get("linked") or {})


# ------------------------------------------------------------------ estado visible en la interfaz
STATE: dict[str, Any] = {"state": "idle", "running": False, "last_sync": "", "error": "", "pending": 0}
_kick = threading.Event()
_run_lock = threading.Lock()


def _set(**kw: Any) -> None:
    STATE.update(kw)


def kick() -> None:
    _kick.set()


def _http(token: str = "") -> httpx.Client:
    h = {"X-Client": "native"}
    if token:
        h["Authorization"] = "Bearer " + token
    return httpx.Client(base_url=cloud_url(), headers=h, timeout=httpx.Timeout(60, connect=8), follow_redirects=True)


def _call(h: httpx.Client, method: str, url: str, **kw: Any) -> httpx.Response:
    try:
        r = h.request(method, url, **kw)
    except httpx.HTTPError as e:
        raise Offline(str(e)) from e
    if r.status_code == 401:
        raise NeedLogin()
    if r.status_code >= 500 or r.status_code == 429:
        raise Offline(f"La nube respondió {r.status_code}")
    return r


# ------------------------------------------------------------------ inicio de sesión contra la nube
def _mirror_user(db, data: dict, password: str) -> models.User:
    """Copia local de la cuenta de la nube (mismo id): permite entrar luego sin conexión."""
    uname = str(data["username"]).strip().lower()
    clash = db.query(models.User).filter(models.User.username == uname, models.User.id != data["id"]).first()
    if clash:  # una cuenta local de otra persona con el mismo nombre (p. ej. la de fábrica): se aparta, no se borra
        clash.username, clash.active = f"{clash.username}-local-{clash.id[:6]}", False
        db.flush()
    u = db.get(models.User, data["id"])
    if not u:
        u = models.User(id=data["id"], username=uname, password_hash="")
        db.add(u)
    u.username, u.role = uname, data.get("role") or "user"
    for f in ("full_name", "email", "phone", "cargo", "valid_until", "daily_start", "daily_end"):
        setattr(u, f, data.get(f) or "")
    u.permissions = data.get("permissions") or {}
    u.password_hash = security.hash_password(password)
    u.active, u.must_change_password = True, False
    db.commit()
    from app.services import tenancy
    tenancy.mirror_tenant(db, data.get("tenant"), u)
    return u


def login_via_cloud(db, username: str, password: str):
    """('ok', usuario) | ('denied', mensaje) | ('offline', None)."""
    url = cloud_url()
    if not url:
        return "offline", None
    try:
        r = httpx.post(url + "/api/auth/login", json={"username": username, "password": password},
                       headers={"X-Client": "native"}, timeout=httpx.Timeout(15, connect=6), follow_redirects=True)
    except httpx.HTTPError:
        return "offline", None
    if r.status_code in (401, 403, 429):
        try:
            return "denied", r.json().get("detail")
        except ValueError:
            return "denied", None
    if r.status_code != 200:
        return "offline", None
    data = r.json()
    token = data.pop("token", "")
    user = _mirror_user(db, data, password)
    cfg = load_cfg()
    cfg.setdefault("device_id", uuid.uuid4().hex)
    cfg.setdefault("linked", {})[user.username] = user.id
    if token:
        cfg["token"], cfg["user_id"], cfg["token_at"] = protect_secret(token), user.id, time.time()
    save_cfg(cfg)
    kick()
    return "ok", user


# ------------------------------------------------------------------ utilidades de datos
def _hash(data: Any) -> str:
    return hashlib.sha256(json.dumps(data, sort_keys=True, ensure_ascii=False, default=str).encode()).hexdigest()


def photo_names(obj: Any) -> list[str]:
    return sorted(set(m.group(1) for m in PHOTO_RE.finditer(json.dumps(obj, ensure_ascii=False, default=str))))


OUT_RE = re.compile(r"/api/files/outputs/([^\"'\s?#)\\]+)")


def output_names(obj: Any) -> list[str]:
    """Archivos generados (PDF, ZIP, Word...) que menciona un dato (p. ej. los reportes de un cliente)."""
    txt = json.dumps(obj, ensure_ascii=False, default=str)
    return sorted({unquote(m.group(1)) for m in OUT_RE.finditer(txt)})


def _local_row(db, ent: str, eid: str):
    if ent == "client":
        return db.get(models.Client, eid)
    if ent == "workspace":
        cid, _, key = eid.partition("|")
        return db.get(models.UserWorkspace, (cid, key))
    return db.get(models.ChecklistUserCopy, eid)


def _tracked(db, ent: str, eid: str, create: bool = False):
    t = db.get(models.CloudItem, (ent, eid))
    if not t and create:
        t = models.CloudItem(entity=ent, id=eid)
        db.add(t)
    return t


def _upload_photos(h: httpx.Client, db, names: list[str]) -> None:
    todo = [n for n in dict.fromkeys(names) if not db.get(models.CloudItem, ("photo", n)) and (UPLOADS_DIR / n).is_file()]
    if not todo:
        return

    def one(n: str):
        content = (UPLOADS_DIR / n).read_bytes()
        sha = hashlib.sha256(content).hexdigest()
        r = _call(h, "POST", "/api/sync/photos", files={"file": (n, content)}, data={"photo_id": Path(n).stem, "sha256": sha})
        return n, sha, r

    with ThreadPoolExecutor(max_workers=4) as ex:      # varias fotos a la vez (la base se escribe aquí, en un solo hilo)
        for n, sha, r in ex.map(one, todo):
            if r.status_code == 200 and r.json().get("sha256") == sha:      # solo se marca como enviada si llegó completa
                db.add(models.CloudItem(entity="photo", id=n, synced_hash=sha, status="SYNCED"))
                db.commit()
            elif r.status_code == 422:
                raise Offline("La foto llegó dañada: se reintenta.")


def _upload_outputs(h: httpx.Client, db, names: list[str]) -> None:
    """PDF/ZIP/Word generados aquí: se suben para que también se puedan abrir desde la web y otros equipos."""
    for n in names:
        p = OUTPUTS_DIR / n
        if db.get(models.CloudItem, ("output", n)) or not p.is_file():
            continue
        content = p.read_bytes()
        if len(content) > 60 * 1024 * 1024:
            continue
        r = _call(h, "POST", "/api/sync/outputs", files={"file": (n, content)}, data={"name": n})
        if r.status_code == 200:
            db.add(models.CloudItem(entity="output", id=n, synced_hash=hashlib.sha256(content).hexdigest(), status="SYNCED"))
            db.commit()


def _download_outputs(h: httpx.Client, names: list[str]) -> None:
    for n in names:
        dest = OUTPUTS_DIR / n
        if dest.is_file():
            continue
        try:
            r = _call(h, "GET", "/api/files/outputs/" + quote(n))
        except (Offline, NeedLogin):
            raise
        if r.status_code == 200 and r.content:
            tmp = dest.with_suffix(dest.suffix + ".part")
            tmp.write_bytes(r.content)
            os.replace(tmp, dest)


def _download_photos(h: httpx.Client, names: list[str]) -> None:
    todo = [n for n in dict.fromkeys(names) if not (UPLOADS_DIR / n).is_file()]
    if not todo:
        return

    def one(n: str) -> None:
        r = _call(h, "GET", f"/api/files/uploads/{n}")
        if r.status_code == 200 and r.content:
            dest = UPLOADS_DIR / n
            tmp = dest.with_suffix(dest.suffix + ".part")
            tmp.write_bytes(r.content)
            os.replace(tmp, dest)

    with ThreadPoolExecutor(max_workers=6) as ex:
        list(ex.map(one, todo))


def fetch_on_demand(kind: str, name: str) -> Optional[Path]:
    """Archivo de otro usuario que este equipo no bajó (el administrador ve clientes de todos): se pide a la nube al abrirlo
    y se guarda aquí. kind = "uploads" | "outputs". Devuelve la ruta o None."""
    cfg = load_cfg()
    token = _token(cfg)
    if not cloud_url() or not token:
        return None
    try:
        with _http(token) as h:
            r = _call(h, "GET", f"/api/files/{kind}/" + quote(name))
    except (Offline, NeedLogin):
        return None
    if r.status_code != 200 or not r.content:
        return None
    dest = (UPLOADS_DIR if kind == "uploads" else OUTPUTS_DIR) / name
    tmp = dest.with_suffix(dest.suffix + ".part")
    tmp.write_bytes(r.content)
    os.replace(tmp, dest)
    return dest


# ------------------------------------------------------------------ aplicar lo que llega de la nube
def _share_with(db, client_id: str, user_ids: list, tenant_id=None) -> None:
    """Participantes reales del cliente (administrador que ve la contrata completa). Si la cuenta aún no está en este equipo se
    deja una copia vacía e inactiva: la sincronización de usuarios la completa después."""
    for old in db.query(models.ClientShare).filter(models.ClientShare.client_id == client_id).all():
        if old.user_id not in user_ids:
            db.delete(old)                     # la nube manda: quien no participa allá no figura aquí (antes todo salía a nombre del administrador)
    db.flush()
    for uid in user_ids:
        if not db.get(models.User, uid):
            db.add(models.User(id=uid, username=f"nube-{str(uid)[:8]}", password_hash="!", role="user", active=False, tenant_id=tenant_id))
            db.flush()
        ca.add_participant(db, client_id, uid)


def _apply_remote(db, user: models.User, item: dict):
    ent, eid, d = item["entity"], item["id"], item.get("data") or {}
    now = dt.datetime.utcnow()
    if ent == "client":
        row = db.get(models.Client, eid)
        if item.get("deleted"):
            if row and not row.deleted_at:
                row.deleted_at, row.deleted_by = now, "nube"
                row.updated_at, row.version = now, (row.version or 0) + 1
            return row
        parts = item.get("participants")
        if row is None:
            row = models.Client(id=eid, sot=d.get("sot", ""), datos={}, reportes=[], owner_id=(parts[0] if parts else user.id), version=1)
            db.add(row)
            db.flush()
        if parts is None:
            ca.add_participant(db, eid, user.id)
        else:
            _share_with(db, eid, parts, getattr(user, "tenant_id", None))
            if item.get("owner_id"):
                row.owner_id = item["owner_id"]
        row.sot, row.nombre, row.fecha = d.get("sot", ""), d.get("nombre", ""), d.get("fecha", "")
        row.cid, row.proy, row.contrata = d.get("cid", ""), d.get("proy", ""), d.get("contrata", "")
        row.datos = d.get("datos") or {}
        have = {r.get("filename"): r for r in (row.reportes or []) if isinstance(r, dict)}
        for r in d.get("reportes") or []:
            if isinstance(r, dict) and r.get("filename"):
                have[r["filename"]] = r
        row.reportes = list(have.values())[-150:]
        row.deleted_at = row.deleted_by = None
        row.updated_at, row.version = now, (row.version or 0) + 1      # marca de cambio: así la pantalla local lo ve y baja
        db.flush()
        return row
    if ent == "workspace":
        cid, key = d.get("client_id") or eid.partition("|")[0], d.get("key") or eid.partition("|")[2]
        if not db.get(models.Client, cid):
            return None
        w = db.get(models.UserWorkspace, (cid, key))
        if w is None:
            w = models.UserWorkspace(client_id=cid, key=key, state={}, version=1)
            db.add(w)
        w.label, w.route, w.state, w.updated_by = d.get("label", ""), d.get("route", ""), d.get("state") or {}, "nube"
        w.updated_at, w.version = now, (w.version or 0) + 1
        db.flush()
        return w
    c = db.get(models.ChecklistUserCopy, eid)
    if c is None:
        c = models.ChecklistUserCopy(id=eid, user_id=user.id, tpl_id=d.get("tpl_id", ""), nombre="", data={}, version=1)
        db.add(c)
    c.tpl_id, c.nombre, c.data = d.get("tpl_id", c.tpl_id), d.get("nombre", ""), d.get("data") or {}
    c.updated_at, c.version = now, (c.version or 0) + 1
    db.flush()
    return c


def _mark_synced(db, ent: str, eid: str, item_version: int):
    db.commit()
    row = _local_row(db, ent, eid)
    t = _tracked(db, ent, eid, create=True)
    if row is not None:
        db.refresh(row)
        t.local_version = row.version or 0
        t.synced_hash = _hash({"deleted": True} if (ent == "client" and row.deleted_at) else DATA[ent](row))
    t.remote_version, t.status, t.info, t.updated_at = item_version, "SYNCED", None, dt.datetime.utcnow()
    db.commit()


def _local_changed(db, ent: str, row, t) -> bool:
    if row is None:
        return False
    if t is None:
        return True
    if t.local_version and (row.version or 0) == t.local_version:
        return False
    deleted = ent == "client" and bool(row.deleted_at)
    return _hash({"deleted": True} if deleted else DATA[ent](row)) != t.synced_hash


# ------------------------------------------------------------------ subir
def _collect(db, user: models.User) -> list[tuple]:
    ids = [r[0] for r in db.query(models.ClientShare.client_id).filter(models.ClientShare.user_id == user.id)]
    out: list[tuple] = []
    # Los contenidos pesados (JSON de cada ventana) no se leen en cada ciclo: solo se cargan, al tocarlos, los items que cambiaron.
    for c in db.query(models.Client).options(defer(models.Client.datos), defer(models.Client.reportes)).filter(models.Client.id.in_(ids)):
        out.append(("client", c.id, c, c.version or 0, bool(c.deleted_at)))
    for w in db.query(models.UserWorkspace).options(defer(models.UserWorkspace.state)).filter(models.UserWorkspace.client_id.in_(ids)):
        out.append(("workspace", S.ws_id(w.client_id, w.key), w, w.version or 0, False))
    for k in db.query(models.ChecklistUserCopy).options(defer(models.ChecklistUserCopy.data)).filter(models.ChecklistUserCopy.user_id == user.id):
        out.append(("checklist_copy", k.id, k, k.version or 0, False))
    out.sort(key=lambda x: ORDER.index(x[0]))
    return out


def _local_is_newer(row, t) -> bool:
    """Conflicto por versión: gana lo editado más tarde. True si lo de este equipo es más nuevo que lo que tiene la nube."""
    info = t.info or {}
    if info.get("reason", "version") != "version":
        return False
    srv = (info.get("server") or {}).get("updated_at") or ""
    try:
        s_at = dt.datetime.fromisoformat(srv.replace("Z", "+00:00")).replace(tzinfo=None)
    except ValueError:
        return False
    l_at = getattr(row, "updated_at", None)
    return bool(l_at and l_at > s_at)


def _merge_duplicate(db, user: models.User, old_id: str, srv: dict) -> None:
    """Cliente creado aquí con una SOT que la nube ya tenía: se adopta el de la nube y se le pasan las ventanas y datos de este."""
    new_id = srv["id"]
    _apply_remote(db, user, srv)
    db.commit()
    _mark_synced(db, "client", new_id, int(srv.get("version") or 1))
    old, new = db.get(models.Client, old_id), db.get(models.Client, new_id)
    if old is None or new is None:
        return
    new.datos = {**(old.datos or {}), **(new.datos or {})}
    have = {r.get("filename"): r for r in (new.reportes or []) if isinstance(r, dict)}
    for r in old.reportes or []:
        if isinstance(r, dict) and r.get("filename") and r["filename"] not in have:
            have[r["filename"]] = r
    new.reportes = list(have.values())[-150:]
    for w in db.query(models.UserWorkspace).filter(models.UserWorkspace.client_id == old_id).all():
        cur = db.get(models.UserWorkspace, (new_id, w.key))
        if cur is None:
            db.add(models.UserWorkspace(client_id=new_id, key=w.key, label=w.label, route=w.route, state=w.state or {}, updated_by=w.updated_by, version=1))
        else:
            loser, win = (cur, w) if (w.updated_at or dt.datetime.min) > (cur.updated_at or dt.datetime.min) else (w, cur)
            db.add(models.WorkspaceVersion(client_id=new_id, key=w.key, label=loser.label or "", state=loser.state or {}, saved_by="fusión"))
            if win is w:
                cur.label, cur.route, cur.state = w.label, w.route, w.state or {}
        db.delete(w)
        old_t = db.get(models.CloudItem, ("workspace", S.ws_id(old_id, w.key)))
        if old_t:
            db.delete(old_t)
    db.query(models.WorkspaceVersion).filter(models.WorkspaceVersion.client_id == old_id).update({"client_id": new_id})
    for sh in db.query(models.ClientShare).filter(models.ClientShare.client_id == old_id).all():
        db.delete(sh)
    old.deleted_at, old.deleted_by = dt.datetime.utcnow(), "fusión"
    db.commit()


def _op_id(ent: str, eid: str, h: str, base: Optional[int]) -> str:
    return hashlib.sha256(f"{ent}|{eid}|{h}|{base}".encode()).hexdigest()[:40]   # igual en cada reintento => idempotente


def _push(db, h: httpx.Client, user: models.User, cfg: dict) -> tuple[int, int]:
    queued: list[dict] = []
    tracked = {(t.entity, t.id): t for t in db.query(models.CloudItem).filter(models.CloudItem.entity != "photo")}
    seen = set()
    for ent, eid, row, ver, deleted in _collect(db, user):
        seen.add((ent, eid))
        t = tracked.get((ent, eid))
        newer = bool(t and t.status == "CONFLICT" and _local_is_newer(row, t))
        dup = bool(t and t.status == "CONFLICT" and (t.info or {}).get("reason") == "duplicate_sot")
        if t and t.status == "CONFLICT" and t.local_version == ver and not newer and not dup:
            continue                                    # los conflictos donde la nube es más nueva esperan al usuario; los errores se reintentan solos
        if t and t.status == "SYNCED" and t.local_version == ver:
            continue
        data = {"deleted": True} if deleted else DATA[ent](row)
        hh = _hash(data)
        if t and t.status == "SYNCED" and t.synced_hash == hh:
            t.local_version = ver
            continue
        if deleted and not (t and t.remote_version):
            continue                                    # se creó y se borró sin llegar a la nube
        base = t.remote_version if (t and t.remote_version) else None
        op = {"op_id": _op_id(ent, eid, hh, base), "entity": ent, "entity_id": eid,
              "action": "delete" if deleted else "upsert", "base_version": base,
              "data": {} if deleted else data, "_h": hh, "_ver": ver}
        if newer:
            op["force"] = True          # lo último que se editó gana: si lo de aquí es más nuevo que lo de la nube, se envía igual
        queued.append(op)
    # registros que existían en la nube y ya no están aquí (ventana o copia borradas)
    for (ent, eid), t in tracked.items():
        if ent in ("workspace", "checklist_copy") and t.remote_version and (ent, eid) not in seen and t.status == "SYNCED" and _local_row(db, ent, eid) is None:
            queued.append({"op_id": _op_id(ent, eid, "deleted", t.remote_version), "entity": ent, "entity_id": eid,
                           "action": "delete", "base_version": t.remote_version, "data": {}, "_h": "deleted", "_ver": 0})
    db.commit()
    applied = problems = 0
    merged: set[str] = set()
    i = 0
    while i < len(queued):
        batch, size = [], 0
        while i < len(queued) and len(batch) < BATCH_OPS and (not batch or size < BATCH_BYTES):
            batch.append(queued[i])
            size += len(json.dumps(queued[i]["data"], default=str))
            i += 1
        for op in batch:
            if op["action"] == "upsert":
                _upload_photos(h, db, photo_names(op["data"]))    # primero las fotos: así quien baje el dato ya las encuentra
                _upload_outputs(h, db, output_names(op["data"]))
        body = {"device_id": cfg.get("device_id", ""), "ops": [{k: v for k, v in op.items() if not k.startswith("_")} for op in batch]}
        r = _call(h, "POST", "/api/sync/push", json=body)
        if r.status_code != 200:
            raise Offline(f"push: {r.status_code} {r.text[:120]}")
        by_id = {x["op_id"]: x for x in r.json().get("results", [])}
        for op in batch:
            res = by_id.get(op["op_id"])
            if not res:
                continue
            ent, eid = op["entity"], op["entity_id"]
            if ent == "workspace" and eid.partition("|")[0] in merged:
                continue                                # su cliente se unió al de la nube en esta misma tanda: sus ventanas ya se movieron
            t = _tracked(db, ent, eid, create=True)
            if res["status"] == "applied":
                if op["action"] == "delete":
                    if ent == "client":
                        t.remote_version = res.get("version") or t.remote_version
                        t.local_version, t.synced_hash, t.status, t.info = op["_ver"], op["_h"], "SYNCED", None
                    else:
                        db.delete(t)
                else:
                    t.remote_version, t.local_version, t.synced_hash = int(res.get("version") or 1), op["_ver"], op["_h"]
                    t.status, t.info = "SYNCED", None
                applied += 1
            elif res["status"] == "conflict" and ent == "client" and res.get("reason") == "duplicate_sot" and (res.get("server") or {}).get("id") not in (None, eid):
                # La misma SOT ya existe en la nube con otro identificador: se unen (las ventanas de aquí pasan al cliente de la nube)
                try:
                    _merge_duplicate(db, user, eid, res["server"])
                    merged.add(eid)
                    t.status, t.info, t.local_version = "SYNCED", None, op["_ver"]
                    applied += 1
                except Exception as e:  # noqa: BLE001
                    db.rollback()
                    t = _tracked(db, ent, eid, create=True)
                    t.status, t.local_version = "ERROR", op["_ver"]
                    t.info = {"error": f"No se pudo unir con el cliente de la nube: {e}"[:200]}
                    problems += 1
            elif res["status"] == "conflict":
                t.status, t.local_version = "CONFLICT", op["_ver"]
                t.info = {"server": res.get("server"), "reason": res.get("reason", "version"), "action": op["action"]}
                problems += 1
            else:                                       # rejected | error
                t.status, t.local_version = "ERROR", op["_ver"]
                t.info = {"error": res.get("error") or "No se pudo enviar."}
                problems += 1
            t.updated_at = dt.datetime.utcnow()
        db.commit()
    if merged:                                          # lo que se movió al cliente de la nube se envía en este mismo ciclo
        a2, p2 = _push(db, h, user, cfg)
        applied, problems = applied + a2, problems + p2
    return applied, problems


# ------------------------------------------------------------------ bajar
def _pull(db, h: httpx.Client, user: models.User, cfg: dict) -> int:
    changed = 0
    cursors = cfg.setdefault("cursors", {})
    if user.role in ("admin", "superadmin") and cfg.get("share_v") != 2:
        for k in ("client", "workspace"):
            cursors.pop(k, None)                # una sola vez: se vuelven a recibir los clientes para dejar cada participante en su lugar
        _save_key(cfg, "cursors", cursors)
        _save_key(cfg, "share_v", 2)
    for ent in ORDER:
        since, cursor, new_since = cursors.get(ent, ""), "", ""
        while True:
            params: dict[str, Any] = {"entity": ent, "limit": 100}
            if cursor:
                params["cursor"] = cursor
            elif since:
                params["since"] = since
            r = _call(h, "GET", "/api/sync/pull", params=params)
            if r.status_code != 200:
                raise Offline(f"pull: {r.status_code}")
            page = r.json()
            if not new_since:
                st = dt.datetime.fromisoformat(page["server_time"].replace("Z", "+00:00")) - dt.timedelta(seconds=3)
                new_since = st.strftime("%Y-%m-%dT%H:%M:%S.%f") + "Z"
            for it in page.get("items", []):
                changed += _pull_item(db, h, user, it)
            cursor = page.get("next_cursor") or ""
            if not cursor:
                break
        cursors[ent] = new_since
        _save_key(cfg, "cursors", cursors)      # solo esta clave: pausar durante la descarga no se pisa
    return changed


def _push_reference(db, h: httpx.Client, user: models.User, cfg: dict) -> bool:
    """Lo que un administrador cambió aquí (nuevas opciones, diseños, catálogos, logos, ajustes) sube a la nube fila por fila."""
    if user.role not in ("admin", "superadmin"):
        return False
    base = cfg.setdefault("refbase", {})
    pushed = False
    for t in reference_sync.PUSHABLE:
        if t == "app_settings" and user.role != "superadmin":
            continue
        b = base.get(t)
        if not b:                                       # primera vez: lo de ahora es el punto de partida
            base[t] = reference_sync.local_state(db, t, user)
            save_cfg(cfg)
            continue
        if reference_sync._signature(db, t, user) == b["sig"]:
            continue
        M = reference_sync._model(t)
        pk = reference_sync._pk(M)
        rows = reference_sync._rows(db, t, user)
        cur = {str(d[pk]): hashlib.sha1(json.dumps(d, sort_keys=True, default=str).encode()).hexdigest() for d in rows}
        ups = [d for d in rows if b["rows"].get(str(d[pk])) != cur[str(d[pk])]]
        dels = [k for k in b["rows"] if k not in cur]
        ok = True
        for i in range(0, max(len(ups), 1), 40):
            chunk = ups[i:i + 40]
            if not chunk and not (i == 0 and dels):
                break
            r = _call(h, "POST", "/api/sync/reference/push", json={"table": t, "upserts": chunk, "deletes": dels if i == 0 else []})
            if r.status_code != 200:
                ok = False
                _set(error=f"{t}: {r.status_code} {r.text[:120]}")
                break
        if ok:
            base[t] = {"sig": reference_sync._signature(db, t, user), "rows": cur}
            pushed = True
        save_cfg(cfg)
    if pushed:
        _ref_at[0] = 0.0                                # se vuelve a bajar enseguida para quedar idénticos
    return pushed


def _save_key(cfg: dict, key: str, value: Any) -> None:
    """Guarda solo una clave sobre la configuración vigente: un ciclo en curso no debe pisar cambios hechos mientras tanto (p. ej. pausar)."""
    cfg[key] = value
    cur = load_cfg()
    cur[key] = value
    save_cfg(cur)


def _push_users(db, h: httpx.Client, user: models.User, cfg: dict) -> bool:
    """Cuentas creadas, cambiadas o eliminadas en el escritorio por un administrador: suben a la nube (la contraseña viaja ya cifrada)."""
    if user.role not in ("admin", "superadmin"):
        return False
    skip = {"avatar", "avatar_type", "token_version", "last_login", "created_at"}
    q = db.query(models.User).filter(models.User.role != "owner", models.User.id != user.id)
    if user.tenant_id:
        q = q.filter(models.User.tenant_id == user.tenant_id)
    rows = {}
    for u in q.all():
        if u.username.find("-local-") > 0 or not u.password_hash:
            continue
        d = reference_sync._ser(u, skip)
        if d.get("password_hash") == "!":
            d.pop("password_hash")          # copia bajada de la nube: no hay contraseña local que mandar
        rows[u.id] = d
    base = cfg.setdefault("userbase", {})
    cur = {i: hashlib.sha1(json.dumps(d, sort_keys=True, default=str).encode()).hexdigest() for i, d in rows.items()}
    ups = [rows[i] for i in rows if base.get(i) != cur[i]]
    dels = [i for i in base if i not in cur]
    if not ups and not dels:
        return False
    for i in range(0, max(len(ups), 1), 40):
        chunk = ups[i:i + 40]
        r = _call(h, "POST", "/api/sync/users/push", json={"upserts": chunk, "deletes": dels if i == 0 else []})
        if r.status_code != 200:
            _set(error=f"usuarios: {r.status_code} {r.text[:120]}")
            return False
    _save_key(cfg, "userbase", cur)
    _ref_at[0] = 0.0
    return True


_av_at = [0.0]


def _sync_avatar(db, h: httpx.Client, user: models.User, cfg: dict) -> None:
    """Foto de perfil: la que se cambió aquí sube a la nube; si cambió en la nube, baja. (Antes nunca viajaba.)"""
    if time.time() - _av_at[0] < REF_EVERY and user.id in cfg.get("avatar_sig", {}):
        return                                           # como mucho una vez por minuto: no alarga cada ciclo
    _av_at[0] = time.time()
    try:
        r = _call(h, "GET", "/api/auth/me")
        if r.status_code != 200:
            return
        remote = r.json()
        rlen = int(remote.get("avatar_v") or 0) if remote.get("has_avatar") else 0
        local = user.avatar or b""
        sig = hashlib.sha1(local).hexdigest() if local else ""
        last = cfg.get("avatar_sig", {}).get(user.id)          # {"sig": huella local, "rlen": tamaño en la nube}
        if (last is not None and last.get("sig") != sig) or (last is None and local and not rlen):   # cambió aquí: sube (o quita)
            if local:
                r2 = _call(h, "POST", "/api/auth/avatar", files={"file": ("avatar", local, user.avatar_type or "image/png")})
            else:
                r2 = _call(h, "DELETE", "/api/auth/avatar")
            if r2.status_code == 200:
                _save_key(cfg, "avatar_sig", {**cfg.get("avatar_sig", {}), user.id: {"sig": sig, "rlen": len(local)}})
            return
        if last is None or last.get("rlen") != rlen or (rlen and len(local) != rlen):
            if rlen:
                r3 = _call(h, "GET", f"/api/auth/avatar/{user.id}")
                if r3.status_code == 200 and r3.content:
                    user.avatar = r3.content
                    user.avatar_type = (r3.headers.get("content-type") or "image/png").split(";")[0]
                    db.commit()
                    sig = hashlib.sha1(user.avatar).hexdigest()
            elif local and last is not None:
                user.avatar, user.avatar_type = None, ""
                db.commit()
                sig = ""
            _save_key(cfg, "avatar_sig", {**cfg.get("avatar_sig", {}), user.id: {"sig": sig, "rlen": rlen}})
    except (Offline, NeedLogin):
        raise
    except Exception:  # noqa: BLE001
        db.rollback()


def _pull_reference(db, h: httpx.Client, user: models.User, cfg: dict) -> None:
    """Usuarios, logos, catálogos y ajustes de la nube. Un fallo aquí no frena el resto de la sincronización."""
    try:
        if time.time() - _ref_at[0] < REF_EVERY:
            return
        have = cfg.setdefault("ref", {})
        r = _call(h, "POST", "/api/sync/reference", json={"have": have})
        if r.status_code != 200:
            return
        _ref_at[0] = time.time()
        done = reference_sync.apply(db, r.json().get("tables", {}), user.id)
        if done:
            if user.role in ("admin", "superadmin"):
                rb = cfg.setdefault("refbase", {})
                for t in done:
                    if t in reference_sync.PUSHABLE and (t != "app_settings" or user.role == "superadmin"):
                        rb[t] = reference_sync.local_state(db, t, user)     # lo recién bajado coincide con la nube: nuevo punto de partida
            have.update(done)
            _save_key(cfg, "ref", have)
    except (Offline, NeedLogin):
        raise
    except Exception:  # noqa: BLE001
        db.rollback()


def _pull_item(db, h: httpx.Client, user: models.User, it: dict) -> int:
    ent, eid = it["entity"], it["id"]
    t = _tracked(db, ent, eid)
    row = _local_row(db, ent, eid)
    if t and t.status == "CONFLICT":
        t.info = {**(t.info or {}), "server": it}      # se guarda lo más nuevo de la nube para decidir
        db.commit()
        return 0
    if ent == "workspace":
        mine = db.get(models.ClientShare, (eid.partition("|")[0], user.id)) is not None or db.get(models.Client, eid.partition("|")[0]) is None
    else:
        mine = user.id in (it.get("participants") or [user.id])      # de los clientes de otros solo se baja lo escrito, no archivos
    if t and t.remote_version == it["version"]:
        if it.get("participants") is not None and db.get(models.Client, eid) is not None:
            _share_with(db, eid, it["participants"], getattr(user, "tenant_id", None))     # corrige quién participa aunque el cliente no haya cambiado
            if it.get("owner_id"):      # sin pasar por el ORM: no cuenta como cambio del cliente (no sube su versión)
                db.query(models.Client).filter(models.Client.id == eid).update({"owner_id": it["owner_id"]}, synchronize_session=False)
            db.commit()
        if mine:
            _download_photos(h, photo_names(it.get("data")))
            _download_outputs(h, output_names(it.get("data")))
        return 0
    if row is not None and _local_changed(db, ent, row, t):
        same = t is None and _hash(DATA[ent](row)) == _hash(it.get("data")) and not it.get("deleted")
        if not same:
            t = _tracked(db, ent, eid, create=True)
            t.status, t.local_version = "CONFLICT", row.version or 0
            t.info = {"server": it, "reason": "version", "action": "upsert"}
            db.commit()
            return 0
    if mine:
        _download_photos(h, photo_names(it.get("data")))
        _download_outputs(h, output_names(it.get("data")))
    _apply_remote(db, user, it)
    _mark_synced(db, ent, eid, int(it["version"]))
    return 1


# ------------------------------------------------------------------ ciclo completo
def _renew_token(h: httpx.Client, cfg: dict) -> None:
    """La sesión con la nube dura 14 días; se renueva cada día de uso para que nunca pida volver a entrar."""
    if time.time() - float(cfg.get("token_at") or 0) < 86400:
        return
    r = _call(h, "POST", "/api/auth/refresh")
    if r.status_code == 200 and r.json().get("token"):
        cfg["token"], cfg["token_at"] = protect_secret(r.json()["token"]), time.time()
        save_cfg(cfg)
        h.headers["Authorization"] = "Bearer " + r.json()["token"]


def repair() -> dict:
    """«Reparar»: se vuelve a comparar todo con la nube desde cero (no borra nada; lo pendiente se conserva)."""
    cfg = load_cfg()
    for k in ("cursors", "ref"):
        cfg.pop(k, None)
    save_cfg(cfg)
    db = SessionLocal()
    try:
        for t in db.query(models.CloudItem).filter(models.CloudItem.status == "ERROR").all():
            db.delete(t)
        db.commit()
    finally:
        db.close()
    return sync_once(force=True)


def sync_once(force: bool = False) -> dict:
    if force:
        _ref_at[0] = 0.0
        _av_at[0] = 0.0
    with _run_lock:          # un solo ciclo a la vez (el automático y el «Sincronizar ahora» esperan su turno)
        return _sync_locked(force)


def _sync_locked(force: bool = False) -> dict:
    try:
        cfg = load_cfg()
        token = _token(cfg)
        if not cloud_url() or not token:
            _set(state="needs_login" if cfg.get("linked") else "idle")
            return dict(STATE)
        if cfg.get("paused") and not force:
            _set(state="paused")
            return dict(STATE)
        _set(running=True)
        db = SessionLocal()
        try:
            user = db.get(models.User, cfg.get("user_id", ""))
            if not user or not user.active:
                _set(state="needs_login")
                return dict(STATE)
            with _http(token) as h:
                _renew_token(h, cfg)
                try:
                    _push_reference(db, h, user, cfg)
                except (Offline, NeedLogin):
                    raise
                except Exception as e:  # noqa: BLE001   (un problema con los catálogos no frena los datos de clientes)
                    db.rollback()
                    _set(error=f"catálogos: {type(e).__name__}: {str(e)[:120]}")
                try:
                    _push_users(db, h, user, cfg)
                except (Offline, NeedLogin):
                    raise
                except Exception as e:  # noqa: BLE001
                    db.rollback()
                    _set(error=f"usuarios: {type(e).__name__}: {str(e)[:120]}")
                _sync_avatar(db, h, user, cfg)
                applied, problems = _push(db, h, user, cfg)
                got = _pull(db, h, user, cfg)
                _pull_reference(db, h, user, cfg)
            conflicts = db.query(models.CloudItem).filter(models.CloudItem.status == "CONFLICT").count()
            errors = db.query(models.CloudItem).filter(models.CloudItem.status == "ERROR").count()
            _set(state="conflict" if conflicts else ("error" if errors else "synced"), pending=conflicts + errors, conflicts=conflicts,
                 last_sync=dt.datetime.utcnow().isoformat() + "Z", error="", sent=applied, received=got)
        finally:
            db.close()
    except NeedLogin:
        _set(state="needs_login", error="La sesión con la nube venció: inicia sesión otra vez con Internet.")
    except Offline as e:
        _set(state="offline", error=str(e)[:200])
    except Exception as e:  # noqa: BLE001
        _set(state="error", error=f"{type(e).__name__}: {str(e)[:200]}")
    finally:
        _set(running=False)
    return dict(STATE)


def pending_count(db) -> int:
    return db.query(models.CloudItem).filter(models.CloudItem.status.in_(("CONFLICT", "ERROR"))).count()


def conflicts(db, user: models.User) -> list[dict]:
    out = []
    for t in db.query(models.CloudItem).filter(models.CloudItem.status == "CONFLICT"):
        row = _local_row(db, t.entity, t.id)
        label = t.id
        if t.entity == "client" and row:
            label = f"SOT {row.sot} {row.nombre}".strip()
        elif t.entity == "workspace" and row:
            c = db.get(models.Client, row.client_id)
            label = f"Ventana «{row.label or row.key}» · SOT {c.sot if c else ''}"
        elif t.entity == "checklist_copy" and row:
            label = f"CheckList «{row.nombre}»"
        srv = (t.info or {}).get("server") or {}
        out.append({"entity": t.entity, "id": t.id, "label": label, "reason": (t.info or {}).get("reason", "version"),
                    "server_updated_at": srv.get("updated_at", ""), "server_deleted": bool(srv.get("deleted"))})
    return out


def resolve(db, user: models.User, ent: str, eid: str, resolution: str) -> None:
    t = db.get(models.CloudItem, (ent, eid))
    if not t or t.status != "CONFLICT":
        raise ValueError("Ese conflicto ya no existe.")
    info = t.info or {}
    srv = info.get("server") or {}
    cfg = load_cfg()
    if resolution == "theirs":
        with _http(_token(cfg)) as h:
            _download_photos(h, photo_names(srv.get("data")))
        row = _local_row(db, ent, eid)
        if info.get("reason") == "duplicate_sot":    # la nube ya tiene otro cliente con esa SOT: se queda el de la nube
            if row is not None and ent == "client":
                row.deleted_at, row.deleted_by = dt.datetime.utcnow(), "conflicto"
            db.delete(t)
            db.commit()
            _apply_remote(db, user, srv)
            _mark_synced(db, srv["entity"], srv["id"], int(srv["version"]))
        else:
            _apply_remote(db, user, srv)
            _mark_synced(db, ent, eid, int(srv["version"]))
    elif resolution == "mine":
        if info.get("reason") == "duplicate_sot":
            raise ValueError("Esa SOT ya existe en la nube: elige la de la nube o cambia la SOT en este equipo.")
        row = _local_row(db, ent, eid)
        deleting = info.get("action") == "delete" or (ent == "client" and row is not None and bool(row.deleted_at))
        data = {} if deleting or row is None else DATA[ent](row)
        base = int(srv.get("version") or t.remote_version or 0) or None
        op = {"op_id": uuid.uuid4().hex, "entity": ent, "entity_id": eid, "action": "delete" if deleting else "upsert",
              "base_version": base, "data": data, "force": True}
        with _http(_token(cfg)) as h:
            _upload_photos(h, db, photo_names(data))
            r = _call(h, "POST", "/api/sync/push", json={"device_id": cfg.get("device_id", ""), "ops": [op]})
        res = (r.json().get("results") or [{}])[0] if r.status_code == 200 else {}
        if res.get("status") != "applied":
            raise ValueError(res.get("error") or "No se pudo aplicar lo tuyo en la nube.")
        t.remote_version, t.status, t.info = int(res.get("version") or base or 1), "SYNCED", None
        if row is not None:
            t.local_version = row.version or 0
            t.synced_hash = _hash({"deleted": True} if deleting else data)
        db.commit()
    else:
        raise ValueError("Resolución inválida.")
    kick()


# ------------------------------------------------------------------ hilo permanente
def start_agent() -> None:
    def loop() -> None:
        while True:
            try:
                sync_once()
            except Exception:  # noqa: BLE001
                pass
            _kick.wait(CYCLE_SECONDS)
            _kick.clear()

    threading.Thread(target=loop, daemon=True, name="cloud-sync").start()


def set_paused(paused: bool) -> dict:
    """Interruptor de la barra: apagado = no se sincroniza solo; encendido = sincroniza ya y sigue en automático."""
    cfg = load_cfg()
    cfg["paused"] = bool(paused)
    save_cfg(cfg, set_pause=True)
    if paused:
        _set(state="paused")
        return dict(STATE)
    return sync_once(force=True)
