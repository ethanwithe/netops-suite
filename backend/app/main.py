import os
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from starlette.middleware.gzip import GZipMiddleware
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.config import CORS_ORIGINS
from sqlalchemy import inspect, text

from app.database import Base, engine, SessionLocal
from app import db_seed
from app.routers import services, vendors, templates, checklist, photos, tests, files, serial_ports, tools, logos, clients, mascot, imageai
from app.routers import sync as sync_router
from app.routers import gen as gen_router
from app.routers import local_tools as local_router
from app.routers import trafficgen as trafficgen_router
from app.routers import owner as owner_router
from app.routers import scan as scan_router
from app.routers import naming as naming_router
from app.routers import drive as drive_router
from app.routers import tenant_self as tenant_self_router
from app.routers import cloud as cloud_router
from app.routers import designs as designs_router
from app.routers import auth as auth_router, admin as admin_router, exports as exports_router, diagrams as diagrams_router, agenda as agenda_router, system as system_router, diagram_options as diagram_options_router
from app import auth as authlib, models
from app.services import security

app = FastAPI(title="NetOps Suite API", version="1.0.0", docs_url=None, redoc_url=None, openapi_url=None)

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


@app.middleware("http")
async def security_layer(request: Request, call_next):
    """Anti-CSRF (peticiones que modifican datos solo desde este mismo sitio) y cabeceras de seguridad."""
    if request.url.path.startswith("/api") and request.method not in SAFE_METHODS:
        origin = request.headers.get("origin", "")
        if origin:
            host = request.headers.get("x-forwarded-host") or request.headers.get("host", "")
            same = origin.split("://", 1)[-1].rstrip("/") == host
            if not same and origin.rstrip("/") not in [o.strip().rstrip("/") for o in CORS_ORIGINS]:
                return JSONResponse({"detail": "Origen no permitido."}, status_code=403)
    resp = await call_next(request)
    h = resp.headers
    h.setdefault("X-Content-Type-Options", "nosniff")
    h.setdefault("X-Frame-Options", "SAMEORIGIN")
    h.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    h.setdefault("Permissions-Policy", "camera=(self), microphone=(self), geolocation=(self)")
    if request.headers.get("x-forwarded-proto") == "https" or request.url.scheme == "https":
        h.setdefault("Strict-Transport-Security", "max-age=15552000")
    if request.url.path.startswith("/api"):
        h.setdefault("Cache-Control", "no-store") if "Cache-Control" not in h else None
    return resp


@app.middleware("http")
async def require_login(request: Request, call_next):
    """Todo /api exige sesión válida (usuario activo, dentro de su vigencia y horario, con permiso)."""
    path = request.url.path
    if path.startswith("/api") and request.method != "OPTIONS" and path not in authlib.PUBLIC_PATHS:
        user, err = authlib.check_request(path, request.method, authlib.token_from(request))
        if err:
            status, code, msg = err
            return JSONResponse({"detail": msg, "code": code}, status_code=status)
    return await call_next(request)


app.include_router(auth_router.router)
app.include_router(admin_router.router)
app.include_router(system_router.router)
app.include_router(exports_router.router)
app.include_router(diagrams_router.router)
app.include_router(diagram_options_router.router)
app.include_router(agenda_router.router)
app.include_router(services.router)
app.include_router(vendors.router)
app.include_router(templates.router)
app.include_router(checklist.router)
app.include_router(photos.router)
app.include_router(clients.router)
app.include_router(sync_router.router)
app.include_router(gen_router.router)
app.include_router(local_router.router)
app.include_router(trafficgen_router.router)
app.include_router(owner_router.router)
app.include_router(scan_router.router)
app.include_router(naming_router.router)
app.include_router(drive_router.router)
app.include_router(tenant_self_router.router)
app.include_router(cloud_router.router)
app.include_router(designs_router.router)
app.include_router(mascot.router)
app.include_router(imageai.router)
app.include_router(logos.router)
app.include_router(tests.router)
app.include_router(files.router)
app.include_router(serial_ports.router)
app.include_router(tools.router)


def _ensure_columns() -> None:
    """
    create_all no modifica tablas que ya existen. Aquí se agregan, sin perder
    datos, las columnas nuevas que las bases de datos ya creadas no tienen.
    """
    insp = inspect(engine)
    if "template_fragments" in insp.get_table_names():
        if "owner_id" not in {c["name"] for c in insp.get_columns("template_fragments")}:
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE template_fragments ADD COLUMN owner_id VARCHAR"))
    if "photo_items" in insp.get_table_names():
        cols = {c["name"] for c in insp.get_columns("photo_items")}
        if "tipo" not in cols:
            with engine.begin() as conn:
                # los ítems que ya existían son de "Fibra convencional"
                conn.execute(text("ALTER TABLE photo_items ADD COLUMN tipo VARCHAR NOT NULL DEFAULT 'fibra'"))
                conn.execute(text("CREATE INDEX IF NOT EXISTS ix_photo_items_tipo ON photo_items (tipo)"))
    if "bit_profiles" in insp.get_table_names():
        cols = {c["name"] for c in insp.get_columns("bit_profiles")}
        with engine.begin() as conn:
            if "summary" not in cols:
                conn.execute(text("ALTER TABLE bit_profiles ADD COLUMN summary TEXT"))
            if "style" not in cols:
                conn.execute(text("ALTER TABLE bit_profiles ADD COLUMN style JSON"))
    if "stored_files" in insp.get_table_names():
        cols = {c["name"] for c in insp.get_columns("stored_files")}
        with engine.begin() as conn:
            if "tg_chat" not in cols:
                conn.execute(text("ALTER TABLE stored_files ADD COLUMN tg_chat VARCHAR"))
            if "tg_msg" not in cols:
                conn.execute(text("ALTER TABLE stored_files ADD COLUMN tg_msg INTEGER"))
            if "size" not in cols:
                conn.execute(text("ALTER TABLE stored_files ADD COLUMN size INTEGER"))
    if "clients" in insp.get_table_names():
        cols = {c["name"] for c in insp.get_columns("clients")}
        with engine.begin() as conn:
            if "owner_id" not in cols:
                conn.execute(text("ALTER TABLE clients ADD COLUMN owner_id VARCHAR"))
                conn.execute(text("CREATE INDEX IF NOT EXISTS ix_clients_owner_id ON clients (owner_id)"))
            if "deleted_at" not in cols:
                conn.execute(text("ALTER TABLE clients ADD COLUMN deleted_at TIMESTAMP"))
            if "deleted_by" not in cols:
                conn.execute(text("ALTER TABLE clients ADD COLUMN deleted_by VARCHAR"))
    if "header_logos" in insp.get_table_names() and "ambito" not in {c["name"] for c in insp.get_columns("header_logos")}:
        with engine.begin() as conn:
            conn.execute(text("ALTER TABLE header_logos ADD COLUMN ambito VARCHAR NOT NULL DEFAULT ''"))
    if "users" in insp.get_table_names() and "tenant_id" not in {c["name"] for c in insp.get_columns("users")}:
        with engine.begin() as conn:
            conn.execute(text("ALTER TABLE users ADD COLUMN tenant_id VARCHAR"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_users_tenant_id ON users (tenant_id)"))
    # Versión por registro (sincronización offline). Las filas existentes empiezan en 1.
    for tbl in ("clients", "user_workspaces", "checklist_user_copies"):
        if tbl in insp.get_table_names():
            if "version" not in {c["name"] for c in insp.get_columns(tbl)}:
                with engine.begin() as conn:
                    conn.execute(text(f"ALTER TABLE {tbl} ADD COLUMN version INTEGER NOT NULL DEFAULT 1"))


def _ensure_owner(db) -> None:
    """Cuenta del dueño de la app (sin contrata). Si el nombre ya lo usa otra cuenta, se crea con otro nombre y se avisa en el registro."""
    import secrets
    if db.query(models.User).filter(models.User.role == "owner").first():
        return
    name = os.getenv("OWNER_USER", "franklin").strip().lower() or "franklin"
    taken = db.query(models.User).filter(models.User.username == name).first()
    if taken:
        for cand in (f"{name}.dueno", f"{name}.owner", f"{name}.{secrets.token_hex(2)}"):
            if not db.query(models.User).filter(models.User.username == cand).first():
                print(f"[netops] El usuario '{name}' ya existe como {taken.role}; la cuenta del dueño se crea como '{cand}'.", flush=True)
                name = cand
                break
    pw = os.getenv("OWNER_PASSWORD", "") or secrets.token_urlsafe(9)
    db.add(models.User(username=name, password_hash=security.hash_password(pw), role="owner",
                       full_name="Dueño de la aplicación", must_change_password=True))
    db.commit()
    # Clave temporal: se muestra una sola vez en el registro del servidor y obliga a cambiarla al entrar
    print(f"[netops] Cuenta dueño creada: usuario '{name}'" + ("" if os.getenv("OWNER_PASSWORD") else f", clave temporal: {pw}"), flush=True)


def _ensure_users_and_migrate(db) -> None:
    """Primer arranque con usuarios: crea el superadmin inicial y asigna a él lo que ya existía."""
    root = db.query(models.User).filter(models.User.role == "superadmin").order_by(models.User.created_at).first()
    if not root:
        root = models.User(
            username="superadmin", password_hash=security.hash_password("superadmin123"),
            role="superadmin", full_name="Super administrador", must_change_password=True,
        )
        db.add(root)
        db.commit()
    # Contratas: todo lo que ya existía pasa a la contrata original; el dueño de la app (sin contrata) se crea una vez
    from app.services import tenancy
    base = tenancy.default_tenant(db)
    for u in db.query(models.User).filter(models.User.tenant_id.is_(None), models.User.role != "owner").all():
        u.tenant_id = base.id
    db.commit()
    _ensure_owner(db)
    # Clientes anteriores a los usuarios -> son del superadmin
    for c in db.query(models.Client).filter(models.Client.owner_id.is_(None)).all():
        c.owner_id = root.id
    db.commit()
    shared = {r.client_id for r in db.query(models.ClientShare).all()}
    for c in db.query(models.Client).all():
        if c.id not in shared:
            db.add(models.ClientShare(client_id=c.id, user_id=c.owner_id or root.id))
    db.commit()
    # Ventanas guardadas del esquema anterior (por SOT) -> por cliente
    by_sot = {c.sot: c.id for c in db.query(models.Client).all()}
    if db.query(models.UserWorkspace).count() == 0:
        for w in db.query(models.ClientWorkspace).all():
            cid = by_sot.get(w.sot)
            if cid:
                db.add(models.UserWorkspace(client_id=cid, key=w.key, label=w.label, route=w.route,
                                            state=w.state or {}, updated_at=w.updated_at))
        db.commit()


def _phase(name: str, t0: float) -> None:
    """App de escritorio: deja en server.log cuánto tardó cada paso del arranque."""
    if os.getenv("NETOPS_DESKTOP"):
        import time
        try:
            with open(os.path.join(os.environ.get("NETOPS_DATA_DIR", "."), "server.log"), "a", encoding="utf-8") as f:
                f.write("         arranque: %-28s %.2fs\n" % (name, time.time() - t0))
        except OSError:
            pass


@app.on_event("startup")
def on_startup():
    import time
    t = time.time()
    Base.metadata.create_all(bind=engine)
    _phase("tablas", t); t = time.time()
    _ensure_columns()
    _phase("columnas", t); t = time.time()
    db = SessionLocal()
    try:
        _ensure_users_and_migrate(db)
        _phase("usuarios", t); t = time.time()
        from app.services.diagram_seed import seed_diagram_icons
        seed_diagram_icons(db)
        _phase("iconos de diagramas", t); t = time.time()
        db_seed.seed_if_empty(db)
        _phase("datos base", t); t = time.time()
        db_seed.seed_photo_tipos(db)
        db_seed.seed_checklist_templates(db)
        _phase("plantillas", t)
        from app.services import retention
        retention.start_background()
    finally:
        db.close()


@app.get("/api/health")
def health():
    return {"status": "ok"}


# ---------------------------------------------------------------
# En producción (Docker), el frontend compilado (Vite build) se copia a
# esta carpeta y FastAPI lo sirve directamente -> UNA SOLA imagen/proceso
# atiende tanto la API como la interfaz web.
# ---------------------------------------------------------------
class SPAStaticFiles(StaticFiles):
    """
    Sirve el frontend compilado y, para las rutas de la aplicación
    (/fotografico, /pruebas, ...), devuelve index.html en vez de un 404.

    Sin esto, al recargar la página (F5) estando en una ruta interna el
    navegador pedía un archivo con ese nombre, el servidor respondía
    {"detail":"Not Found"} y se veía una pantalla en blanco/negra con JSON.
    React Router resuelve la ruta en el navegador una vez cargado index.html.

    NO se hace el reemplazo para:
      - /api/...            (un error de la API debe seguir siendo un 404 real)
      - archivos con extensión (assets/app.js, favicon.ico...): si falta uno,
        devolver HTML con código 200 solo escondería el problema.
    """

    async def get_response(self, path: str, scope):
        resp = await self._get(path, scope)
        # Los archivos de /assets llevan el hash en el nombre (cambian en cada versión): se guardan un año.
        # index.html nunca se guarda, para que un despliegue nuevo se vea al recargar.
        if path.startswith("assets/") and resp.status_code == 200:
            resp.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        elif resp.status_code == 200 and "text/html" in resp.headers.get("content-type", ""):
            resp.headers["Cache-Control"] = "no-cache"
        return resp

    async def _get(self, path: str, scope):
        try:
            response = await super().get_response(path, scope)
        except StarletteHTTPException as exc:
            if exc.status_code != 404 or not self._is_app_route(path):
                raise
            return await super().get_response("index.html", scope)

        if response.status_code == 404 and self._is_app_route(path):
            return await super().get_response("index.html", scope)
        return response

    @staticmethod
    def _is_app_route(path: str) -> bool:
        path = path.strip("/")
        if path == "api" or path.startswith("api/"):
            return False
        return "." not in path.rsplit("/", 1)[-1]


class FastGZip:
    """Comprime (gzip) JS, CSS, HTML y JSON: la página baja unas 3-4 veces menos. No toca imágenes, PDF/ZIP ni audio."""

    SKIP = ("/api/files", "/api/tools", "/api/mascot/tts", "/api/diagrams/icons", "/api/auth/avatar", "/api/logos", "/api/export")

    def __init__(self, app):
        self.plain = app
        self.gz = GZipMiddleware(app, minimum_size=1024)

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and not scope["path"].startswith(self.SKIP):
            return await self.gz(scope, receive, send)
        return await self.plain(scope, receive, send)


app.add_middleware(FastGZip)

FRONTEND_DIST = Path(os.getenv("FRONTEND_DIST") or Path(__file__).resolve().parent / "static_frontend")
if FRONTEND_DIST.is_dir():
    app.mount("/", SPAStaticFiles(directory=str(FRONTEND_DIST), html=True), name="frontend")
