"""Contratas: el dueño las crea, les da licencia, y cada una ve solo lo suyo."""
import datetime as dt
import uuid

from fastapi.testclient import TestClient


def _login(user, pw):
    from app.main import app
    c = TestClient(app)
    r = c.post("/api/auth/login", json={"username": user, "password": pw}, headers={"x-client": "native"})
    return c, r


def _owner(client):
    from app import models
    from app.database import SessionLocal
    from app.services import security
    db = SessionLocal()
    try:
        o = db.query(models.User).filter(models.User.role == "owner").first()
        assert o and o.tenant_id is None
        o.password_hash = security.hash_password("owner-pass-123")
        o.must_change_password = False
        db.commit()
        name = o.username
    finally:
        db.close()
    c, r = _login(name, "owner-pass-123")
    assert r.status_code == 200, r.text
    c.headers.update({"Authorization": "Bearer " + r.json()["token"]})
    return c


def test_existentes_quedan_en_la_contrata_original(client):
    me = client.get("/api/auth/me").json()
    assert me["tenant"]["name"] == "Witlink S.A.C."
    assert me["role"] == "superadmin"


def test_licencia_y_aislamiento(client):
    o = _owner(client)
    name = "Contrata " + uuid.uuid4().hex[:6]
    r = o.post("/api/owner/tenants", json={
        "name": name, "license": {"amount": 2, "unit": "hours"}, "retention_days": 30,
        "features": ["checklist"], "theme": {"primary": "#ff0000"},
        "admin_username": "sa" + uuid.uuid4().hex[:6], "admin_password": "clave-larga-1"})
    assert r.status_code == 200, r.text
    t = r.json()
    assert 0 < t["days_left"] < 1 and t["users"] == 1 and t["features"] == ["checklist"]
    users = o.get(f"/api/owner/tenants/{t['id']}/users").json()
    sa = users[0]["username"]

    sac, lr = _login(sa, "clave-larga-1")
    assert lr.status_code == 200, lr.text
    sac.headers.update({"Authorization": "Bearer " + lr.json()["token"]})
    me = sac.get("/api/auth/me").json()
    assert me["tenant"]["name"] == name and me["tenant"]["theme"]["primary"] == "#ff0000"
    assert me["permissions"]["checklist"] is True and me["permissions"]["fotografico"] is False

    # solo ve a los de su contrata
    mine = {u["username"] for u in sac.get("/api/admin/users").json()}
    assert mine == {sa}
    # crea un usuario: queda en su contrata y la otra no lo ve
    cr = sac.post("/api/admin/users", json={"username": "u" + uuid.uuid4().hex[:6], "password": "clave-larga-2", "role": "user"})
    assert cr.status_code == 200, cr.text
    assert cr.json()["username"] not in {u["username"] for u in client.get("/api/admin/users").json()}
    # y no puede tocar a un usuario de otra contrata
    other = client.get("/api/admin/users").json()[0]["id"]
    assert sac.post(f"/api/admin/users/{other}/logout").status_code == 404
    # una contrata no puede crear dueños ni entrar al panel del dueño
    assert sac.get("/api/owner/dashboard").status_code == 403

    # licencia vencida bloquea el acceso
    from app import models
    from app.database import SessionLocal
    db = SessionLocal()
    try:
        tt = db.get(models.Tenant, t["id"])
        tt.license_until = dt.datetime.utcnow() - dt.timedelta(minutes=1)
        db.commit()
    finally:
        db.close()
    from app import auth
    auth.clear_auth_cache()
    assert sac.get("/api/auth/me").status_code in (401, 403)
    _, bad = _login(sa, "clave-larga-1")
    assert bad.status_code == 403 and "venció" in bad.text

    # el dueño renueva: vuelve a funcionar
    rr = o.post(f"/api/owner/tenants/{t['id']}/license", json={"amount": 1, "unit": "months", "mode": "from_now"})
    assert rr.status_code == 200 and rr.json()["days_left"] > 27
    _, ok = _login(sa, "clave-larga-1")
    assert ok.status_code == 200


def test_dashboard_del_dueno(client):
    o = _owner(client)
    d = o.get("/api/owner/dashboard").json()
    assert d["contratas"] >= 1 and d["usuarios"] >= 1 and isinstance(d["tenants"], list)


def test_add_period():
    from app.services.tenancy import add_period
    b = dt.datetime(2026, 1, 31, 10)
    assert add_period(b, 1, "months") == dt.datetime(2026, 2, 28, 10)
    assert add_period(b, 1, "years") == dt.datetime(2027, 1, 31, 10)
    assert add_period(b, 36, "hours") == dt.datetime(2026, 2, 1, 22)
