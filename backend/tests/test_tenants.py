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


def test_borrado_por_tiempo_y_solicitudes(client):
    import datetime as dt
    from app import models
    from app.database import SessionLocal
    from app.services import retention, security
    db = SessionLocal()
    try:
        t = models.Tenant(name="Ret " + uuid.uuid4().hex[:6], retention_days=30)
        db.add(t); db.flush()
        a = models.User(username="ra" + uuid.uuid4().hex[:6], password_hash=security.hash_password("x" * 10), role="admin", tenant_id=t.id)
        db.add(a); db.flush()
        now = dt.datetime.utcnow()
        old = models.Client(sot="R1", nombre="viejo", owner_id=a.id, datos={"foto": "solo-del-viejo.jpg"}, created_at=now - dt.timedelta(days=40), updated_at=now - dt.timedelta(days=40))
        soon = models.Client(sot="R2", nombre="pronto", owner_id=a.id, created_at=now - dt.timedelta(days=27), updated_at=now - dt.timedelta(days=27))
        new = models.Client(sot="R3", nombre="nuevo", owner_id=a.id, created_at=now, updated_at=now)
        db.add_all([old, soon, new]); db.flush()
        for c in (old, soon, new):
            db.add(models.ClientShare(client_id=c.id, user_id=a.id))
        db.add(models.StoredFile(name="solo-del-viejo.jpg", kind="upload", data=b"x"))
        db.commit()
        s = retention.summary(db, t)
        assert s["soon"] == 2 and s["items"][0]["sot"] == "R1"        # el viejo ya venció y el de 27 días vence en 3
        res = retention.purge_tenant(db, t)
        assert res["clientes"] == 1 and res["archivos"] == 1
        assert db.get(models.StoredFile, "solo-del-viejo.jpg") is None
        left = {c.sot for c in db.query(models.Client).filter(models.Client.owner_id == a.id).all()}
        assert left == {"R2", "R3"}
        t.retention_days = 0
        db.commit()
        assert retention.purge_tenant(db, t) == {"clientes": 0, "archivos": 0, "actividad": 0}   # 0 = no borra nada
    finally:
        db.close()


def test_solicitudes_admin_superadmin_dueno(client):
    o = _owner(client)
    n = "Sol " + uuid.uuid4().hex[:6]
    sa, ad, us = ("s" + uuid.uuid4().hex[:6], "a" + uuid.uuid4().hex[:6], "u" + uuid.uuid4().hex[:6])
    t = o.post("/api/owner/tenants", json={"name": n, "retention_days": 30, "admin_username": sa, "admin_password": "clave-larga-1"}).json()
    for u, r in ((ad, "admin"), (us, "user")):
        assert o.post(f"/api/owner/tenants/{t['id']}/users", json={"username": u, "password": "clave-larga-1", "role": r}).status_code == 200

    def cl(name):
        c, r = _login(name, "clave-larga-1")
        c.headers.update({"Authorization": "Bearer " + r.json()["token"]})
        return c
    csa, cad, cus = cl(sa), cl(ad), cl(us)
    assert cus.post("/api/tenant/requests", json={"kind": "retention", "days": 10}).status_code == 403      # usuario: solo aviso
    assert cus.get("/api/tenant/retention").json()["can_request"] is False
    rq = cad.post("/api/tenant/requests", json={"kind": "retention", "days": 15, "message": "mas tiempo"})
    assert rq.status_code == 200 and rq.json()["to_level"] == "superadmin"
    rid = rq.json()["id"]
    assert csa.post(f"/api/tenant/requests/{rid}/decide", json={"action": "forward"}).status_code == 200
    pend = o.get("/api/owner/requests").json()
    mine = [p for p in pend if p["tenant_id"] == t["id"]]
    assert len(mine) == 1 and mine[0]["days"] == 15
    assert o.post(f"/api/owner/requests/{mine[0]['id']}/decide", json={"action": "approve"}).status_code == 200
    tt = [x for x in o.get("/api/owner/dashboard").json()["tenants"] if x["id"] == t["id"]][0]
    assert tt["retention_days"] == 45


def test_escaneo_nombre_y_guardado(client):
    import io
    from PIL import Image, ImageDraw
    from app.services import scan_docs as SD
    assert SD.build_name(SD.DEFAULT_TEMPLATE, {"tipo": "Acta de instalación", "sot": "8977867", "cliente": "Juan Pérez"}) == "Acta_de_instalacion_sot-8977867_Juan_Perez"
    assert SD.build_name(SD.DEFAULT_TEMPLATE, {"tipo": "Acta de retiro", "sot": "", "cliente": "Ana"}) == "Acta_de_retiro_Ana"   # SOT opcional
    assert SD.build_name("{cliente}-{tipo}", {"tipo": "X", "cliente": "Y"}) == "Y-X"
    im = Image.new("RGB", (800, 1100), (200, 200, 190))
    ImageDraw.Draw(im).text((100, 100), "ACTA DE PRUEBA", fill=(0, 0, 0))
    buf = io.BytesIO(); im.save(buf, "JPEG")

    def go(**kw):
        r = client.post("/api/scan/save", data={"tipo": "Acta de instalación", "cliente": "Cliente Scan", **kw},
                        files=[("files", ("a.jpg", buf.getvalue(), "image/jpeg")), ("files", ("b.jpg", buf.getvalue(), "image/jpeg"))])
        assert r.status_code == 200, r.text
        return r.json()
    a = go(sot="SOT-5551234")
    assert a["files"][0]["filename"] == "Acta_de_instalacion_sot-5551234_Cliente_Scan.pdf" and a["pages"] == 2
    f = client.get(a["files"][0]["url"])
    assert f.status_code == 200 and f.content[:5] == b"%PDF-"
    assert a["client"]["sot"] == "5551234" and a["client"]["nombre"] == "Cliente Scan"
    b = go(sot="5551234")                                   # otra vez: la nueva queda como actual y la anterior se conserva
    tipos = [r["tipo"] for r in b["client"]["reportes"]]
    assert "anterior" in tipos and tipos.count("escaneo") == 1
    c = go()                                                # sin SOT: se crea el cliente solo por nombre
    assert c["files"][0]["filename"] == "Acta_de_instalacion_Cliente_Scan.pdf" and c["client"]["sot"] == ""
    p = client.put("/api/scan/prefs", json={"types": ["Acta de visita", "Mi tipo"], "template": "{cliente}_{tipo}"}).json()
    assert p["types"] == ["Acta de visita", "Mi tipo"] and p["template"] == "{cliente}_{tipo}"
    assert client.get("/api/scan/preview-name", params={"tipo": "Mi tipo", "cliente": "Zed"}).json()["name"] == "Zed_Mi_tipo"
    client.put("/api/scan/prefs", json={"types": [], "template": SD.DEFAULT_TEMPLATE})


def test_archivos_carpetas_zip_y_datos(client):
    import io
    import zipfile
    from PIL import Image
    buf = io.BytesIO(); Image.new("RGB", (300, 400), (240, 240, 240)).save(buf, "JPEG")
    r = client.post("/api/scan/save", data={"tipo": "Acta de retiro", "sot": "7770001", "cliente": "Cliente Drive", "cid": "CID55"},
                    files=[("files", ("a.jpg", buf.getvalue(), "image/jpeg"))])
    assert r.status_code == 200, r.text
    assert client.get("/api/drive/list", params={"path": r.json()["path"]}).json()["crumbs"][-1]["name"] == "Archivos escaneados"   # la respuesta lleva la ruta de la carpeta
    r2 = client.post("/api/scan/save", data={"tipo": "Acta", "sot": "7770001", "cliente": "Cliente Drive", "nombre": "Mi acta/final", "carpeta": "Actas firmadas"},
                     files=[("files", ("a.jpg", buf.getvalue(), "image/jpeg"))])
    assert r2.status_code == 200, r2.text
    assert r2.json()["files"][0]["filename"] == "Mi acta-final.pdf"                  # nombre propio, sin caracteres prohibidos
    own = client.get("/api/drive/list", params={"path": r2.json()["path"]}).json()   # carpeta propia dentro del cliente
    assert own["crumbs"][-1]["name"] == "Actas firmadas" and own["files"][0]["filename" if "filename" in own["files"][0] else "name"] == "Mi acta-final.pdf"
    y = str(dt.date.today().year)
    root = client.get("/api/drive/list").json()
    assert root["level"] == "y" and any(f["name"] == y for f in root["folders"])      # superadmin: año > usuario > mes > cliente
    users = client.get("/api/drive/list", params={"path": f"y:{y}"}).json()
    assert users["level"] == "u"
    up = users["folders"][0]["path"]
    months = client.get("/api/drive/list", params={"path": up}).json()
    assert months["level"] == "m"
    cls = client.get("/api/drive/list", params={"path": months["folders"][0]["path"]}).json()
    mine = [f for f in cls["folders"] if f["name"] == "SOT 7770001 CID CID55 CLIENTE DRIVE"]
    assert mine
    inside = client.get("/api/drive/list", params={"path": mine[0]["path"]}).json()
    assert inside["level"] == "files" and sorted(f["name"] for f in inside["folders"]) == ["Actas firmadas", "Archivos escaneados"]       # los escaneos van en su carpeta
    esc = client.get("/api/drive/list", params={"path": next(f["path"] for f in inside["folders"] if f["name"] == "Archivos escaneados")}).json()
    assert any(f["kind"] == "escaneo" for f in esc["files"]) and esc["crumbs"][-1]["name"] == "Archivos escaneados"
    pdf = esc["files"][0]
    assert client.get(pdf["url"], params={"inline": "true"}).headers["content-disposition"].startswith("inline")
    assert [d["k"] for d in inside["datos"]][:4] == ["SOT", "CID", "Cliente", "Fecha"]
    cid = inside["client_id"]
    txt = client.get(f"/api/drive/client/{cid}/datos", params={"fmt": "txt"})
    assert txt.status_code == 200 and "SOT: 7770001" in txt.content.decode("utf-8-sig")
    assert client.get(f"/api/drive/client/{cid}/datos", params={"fmt": "docx"}).content[:2] == b"PK"
    assert client.get(f"/api/drive/client/{cid}/datos", params={"fmt": "xlsx"}).content[:2] == b"PK"
    z = client.get("/api/drive/zip", params={"path": mine[0]["path"]})
    assert z.status_code == 200
    names = zipfile.ZipFile(io.BytesIO(z.content)).namelist()
    assert any(n.endswith(".pdf") for n in names) and any(n.endswith(".txt") for n in names)
    assert not any(n.endswith((".xlsx", ".docx")) for n in names)                    # los datos van en un solo archivo de texto (otros formatos, al descargar)
    assert [f["name"] for f in inside["files"] if f["kind"] == "datos"] == ["Datos del cliente"]
    found = client.get("/api/drive/list", params={"path": f"y:{y}", "q": "drive"}).json()
    assert found["total_clients"] >= 1
    nothing = client.get("/api/drive/list", params={"q": "zzzz-no-existe"}).json()
    assert nothing["folders"] == []


def test_escaner_recorta_y_endereza(client):
    import io
    import json
    from PIL import Image, ImageDraw
    from app.services import scan_docs as SD
    W, H = 1200, 900
    im = Image.new("RGB", (W, H), (70, 55, 45))
    d = ImageDraw.Draw(im)
    quad = [(260, 120), (930, 170), (900, 800), (210, 740)]
    d.polygon(quad, fill=(235, 235, 228))
    for i in range(25):
        d.line([(300, 170 + i * 24), (850, 200 + i * 24)], fill=(30, 30, 30), width=3)
    c = SD.detect_corners(im)
    assert c and max(abs(a[0] - x / W) + abs(a[1] - y / H) for a, (x, y) in zip(c, quad)) < 0.06
    out, how = SD.process_page(im, "documento")
    assert how == "auto" and out.width < W * 0.7 and out.getpixel((5, 5)) == 255      # recortada, fondo blanco
    # sin hoja visible (texto inclinado sobre blanco): solo se endereza
    t = Image.new("RGB", (800, 1000), (255, 255, 255))
    td = ImageDraw.Draw(t)
    for i in range(30):
        td.line([(60, 100 + i * 28), (740, 100 + i * 28)], fill=(0, 0, 0), width=4)
    t = t.rotate(5, fillcolor=(255, 255, 255))
    assert abs(abs(SD.skew_angle(t)) - 5) <= 1 and SD.process_page(t)[1] == "enderezada"
    # esquinas manuales cruzadas se ordenan solas
    assert SD.order_corners([[1, 1], [0, 0], [0, 1], [1, 0]]) == [[0, 0], [1, 0], [1, 1], [0, 1]]
    buf = io.BytesIO(); im.save(buf, "JPEG")
    r = client.post("/api/scan/detect", files={"file": ("a.jpg", buf.getvalue(), "image/jpeg")}).json()
    assert r["found"] and len(r["corners"]) == 4
    pv = client.post("/api/scan/preview", data={"corners": json.dumps(r["corners"]), "modo": "bn"}, files={"file": ("a.jpg", buf.getvalue(), "image/jpeg")})
    assert pv.status_code == 200 and pv.headers["x-crop"] == "manual" and pv.content[:2] == b"\xff\xd8"
    s = client.post("/api/scan/save", data={"tipo": "Acta de visita", "cliente": "Cliente Recorte",
                                            "params": json.dumps([{"corners": r["corners"], "modo": "gris", "rot": 0}])},
                    files=[("files", ("a.jpg", buf.getvalue(), "image/jpeg"))])
    assert s.status_code == 200 and s.json()["crops"] == ["manual"]


def test_personalizacion_por_contrata(client):
    import io
    import json
    from PIL import Image
    o = _owner(client)
    sa = "p" + uuid.uuid4().hex[:6]
    r = o.post("/api/owner/tenants", json={
        "name": "Marca " + uuid.uuid4().hex[:6], "admin_username": sa, "admin_password": "clave-larga-1",
        "theme": {"header_color": "#aa0000", "header_text": "Mi Contrata SAC", "footer_text": "Confidencial", "drive_folder": "{proyecto} - {sot} - {cliente}"},
        "menu": [{"label": "Portal", "url": "https://example.com/x"}]})
    assert r.status_code == 200, r.text
    t = r.json()
    assert t["theme"]["header_text"] == "Mi Contrata SAC" and t["theme"]["menu"] == [{"label": "Portal", "url": "https://example.com/x"}]
    bad = o.post("/api/owner/tenants", json={"name": "Mala " + uuid.uuid4().hex[:6], "menu": [{"label": "x", "url": "javascript:alert(1)"}]})
    assert bad.status_code == 400
    assert o.post("/api/owner/tenants", json={"name": "Mala2 " + uuid.uuid4().hex[:6], "theme": {"header_color": "rojo"}}).status_code == 400

    c, lr = _login(sa, "clave-larga-1")
    c.headers.update({"Authorization": "Bearer " + lr.json()["token"]})
    me = c.get("/api/auth/me").json()
    assert me["tenant"]["theme"]["menu"][0]["label"] == "Portal"
    # el PDF del CheckList lleva la marca de la contrata
    from app.services.pdf_checklist import build_checklist_pdf
    import tempfile, os
    out = os.path.join(tempfile.mkdtemp(), "m.pdf")
    build_checklist_pdf({"titulo": "T", "servicio_label": "S", "sot": "1", "cid": "2", "fecha": "hoy", "equipo": "R1",
                         "brand": {"header_color": "#aa0000", "header_text": "Mi Contrata SAC", "footer_text": "Confidencial"}}, [("Sec", [{"nombre": "x", "modo": "texto", "texto": "ok"}])], out)
    from pypdf import PdfReader
    txt = PdfReader(out).pages[0].extract_text()
    assert "Mi Contrata SAC" in txt and "Confidencial" in txt
    # carpetas del drive con la plantilla de la contrata
    buf = io.BytesIO(); Image.new("RGB", (200, 300), (250, 250, 250)).save(buf, "JPEG")
    s = c.post("/api/scan/save", data={"tipo": "Acta de visita", "sot": "123456", "cliente": "Ana Lopez", "proyecto": "PRY9"}, files=[("files", ("a.jpg", buf.getvalue(), "image/jpeg"))])
    assert s.status_code == 200, s.text
    y = str(dt.date.today().year)
    users = c.get(f"/api/drive/list", params={"path": f"y:{y}"}).json()
    months = c.get("/api/drive/list", params={"path": users["folders"][0]["path"]}).json()
    cls = c.get("/api/drive/list", params={"path": months["folders"][0]["path"]}).json()
    assert [f["name"] for f in cls["folders"]] == ["PRY9 - 123456 - ANA LOPEZ"]


def test_archivos_borrar_y_mover(client):
    import io
    from PIL import Image
    buf = io.BytesIO(); Image.new("RGB", (200, 300), (250, 250, 250)).save(buf, "JPEG")

    def scan(cli, sot):
        r = client.post("/api/scan/save", data={"tipo": "Acta de retiro", "sot": sot, "cliente": "Mov " + sot},
                        files=[("files", ("a.jpg", buf.getvalue(), "image/jpeg"))])
        assert r.status_code == 200, r.text
        return r.json()
    a, b = scan(client, "8880001"), scan(client, "8880002")
    fn = a["files"][0]["filename"]
    ida, idb = a["client"]["id"], b["client"]["id"]
    assert client.post("/api/drive/file/move", json={"client_id": ida, "name": fn, "to_client_id": idb}).status_code == 200
    assert not any(r.get("filename") == fn for r in client.get(f"/api/clients/by-sot/8880001").json()["reportes"])
    assert any(r.get("filename") == fn for r in client.get(f"/api/clients/by-sot/8880002").json()["reportes"])
    assert client.post("/api/drive/file/delete", json={"client_id": ida, "name": fn}).status_code == 404       # ya no está ahí
    d = client.post("/api/drive/file/delete", json={"client_id": idb, "name": fn})
    assert d.status_code == 200 and d.json()["removed"] >= 1
    assert client.get(f"/api/files/outputs/{fn}").status_code == 404
    mv = client.post(f"/api/drive/client/{idb}/move", json={"year": 2024, "month": 3})
    assert mv.status_code == 200 and mv.json()["fecha"].startswith("2024-03")
    assert client.post(f"/api/drive/client/{idb}/trash").status_code == 200
    assert client.get("/api/clients/by-sot/8880002").status_code == 404

def test_vista_previa_de_cualquier_archivo(client):
    import io
    from PIL import Image
    buf = io.BytesIO(); Image.new("RGB", (200, 300), (250, 250, 250)).save(buf, "JPEG")
    r = client.post("/api/scan/save", data={"tipo": "Acta de visita", "sot": "6660001", "cliente": "Prev"}, files=[("files", ("a.jpg", buf.getvalue(), "image/jpeg"))])
    fn = r.json()["files"][0]["filename"]
    cid = r.json()["client"]["id"]
    pv = client.get("/api/drive/preview", params={"source": "output", "name": fn})
    assert pv.status_code == 200 and "text/html" in pv.headers["content-type"] and "sandbox" in pv.headers["content-security-policy"]
    for fmt, marker in (("txt", "SOT: 6660001"), ("docx", "SOT"), ("xlsx", "6660001")):
        d = client.get("/api/drive/preview", params={"source": "data", "client_id": cid, "fmt": fmt})
        assert d.status_code == 200 and marker in d.text, fmt
    assert client.get("/api/drive/preview", params={"source": "output", "name": "no-existe.pdf"}).status_code == 404
    # un archivo de otro lado del servidor no se puede abrir por esta vía
    assert client.get("/api/drive/preview", params={"source": "output", "name": "../../etc/passwd"}).status_code == 404


def test_zip_evidencia_sin_la_palabra_editada():
    import os, tempfile
    from app.services.zip_plans import plan_evidence
    d = tempfile.mkdtemp()
    a, b = os.path.join(d, "a.jpg"), os.path.join(d, "b.jpg")
    open(a, "wb").write(b"1"); open(b, "wb").write(b"2")
    root, entries, total, missing, _f = plan_evidence({"sot": "1", "cliente": "X", "items": [
        {"nombre": "ONT (editada)", "path": b, "original_path": a, "lado_label": "Cliente"}]}, lambda p: p)
    names = [e[0] for e in entries]
    assert not any("editada" in n.lower() or "sin editar" in n.lower() for n in names)
    assert any(n.endswith("/01_ONT.jpg") for n in names) and any("/Originales/01_ONT.jpg" in n for n in names)
    assert root == "FOTOS_SOT_1_X" and all("/FOTOS_LADO_CLIENTE/" in n for n in names)


def test_usuarios_creados_en_escritorio_suben_a_la_nube(client):
    """La nube recibe cuentas del escritorio (contraseña ya cifrada), las deja en la contrata del admin y las puede borrar."""
    from app.services import security
    uid = uuid.uuid4().hex
    d = {"id": uid, "username": "tecnico.escritorio", "role": "user", "full_name": "Técnico Escritorio",
         "password_hash": security.hash_password("clave-segura-1"), "active": True, "permissions": {"escanear": True, "zzz": True}}
    r = client.post("/api/sync/users/push", json={"upserts": [d], "deletes": []})
    assert r.status_code == 200, r.text
    assert r.json()["upserts"] == 1
    rows = client.get("/api/admin/users").json()
    u = next(x for x in rows if x["id"] == uid)
    assert u["full_name"] == "Técnico Escritorio" and "zzz" not in u["raw_permissions"]
    c2, r2 = _login("tecnico.escritorio", "clave-segura-1")
    assert r2.status_code == 200, r2.text
    # un usuario sin contraseña no se crea; un rol alto no pasa si no eres superadmin se valida igual
    bad = {"id": uuid.uuid4().hex, "username": "sin.clave", "role": "user"}
    assert client.post("/api/sync/users/push", json={"upserts": [bad], "deletes": []}).json()["skipped"] == 1
    r = client.post("/api/sync/users/push", json={"upserts": [], "deletes": [uid]})
    assert r.json()["deletes"] == 1
    assert all(x["id"] != uid for x in client.get("/api/admin/users").json())


def test_vista_previa_word_con_cabecera_y_ppt_con_formato():
    import io
    from docx import Document
    from docx.shared import Inches
    from pptx import Presentation
    from pptx.util import Inches as PI
    from PIL import Image
    from app.services import file_preview as fp
    png = io.BytesIO()
    Image.new("RGB", (80, 30), (200, 20, 20)).save(png, "PNG")
    png.seek(0)
    d = Document()
    hp = d.sections[0].header.paragraphs[0]
    hp.add_run().add_picture(png, width=Inches(1))
    hp.add_run(" CABECERA WITLINK")
    d.sections[0].footer.paragraphs[0].text = "PIE CONFIDENCIAL"
    d.add_paragraph("Cuerpo")
    b = io.BytesIO(); d.save(b)
    h = fp.render("x.docx", b.getvalue())
    assert "CABECERA WITLINK" in h and "PIE CONFIDENCIAL" in h and "data:image/png" in h and "Cuerpo" in h
    pr = Presentation()
    sl = pr.slides.add_slide(pr.slide_layouts[6])
    sl.shapes.add_textbox(PI(1), PI(1), PI(3), PI(1)).text_frame.text = "Titulo PPT"
    b = io.BytesIO(); pr.save(b)
    h = fp.render("x.pptx", b.getvalue())
    assert "Titulo PPT" in h and "class='slide'" in h and "left:" in h and "calc(var(--k)*" in h


def test_foto_de_perfil_viaja_con_la_cuenta(client):
    """La nube entrega la foto por su URL y /auth/me informa su tamaño (lo que usa el escritorio para sincronizarla)."""
    import io
    from PIL import Image
    b = io.BytesIO(); Image.new("RGB", (20, 20), (0, 100, 200)).save(b, "PNG")
    r = client.post("/api/auth/avatar", files={"file": ("a.png", b.getvalue(), "image/png")})
    assert r.status_code == 200 and r.json()["has_avatar"]
    me = client.get("/api/auth/me").json()
    assert me["avatar_v"] == len(b.getvalue())
    g = client.get(f"/api/auth/avatar/{me['id']}")
    assert g.status_code == 200 and g.content == b.getvalue()


def test_cuenta_dueno_se_crea_aunque_el_nombre_ya_exista(client):
    from app import models
    from app.database import SessionLocal
    from app.main import _ensure_owner
    db = SessionLocal()
    try:
        o = db.query(models.User).filter(models.User.role == "owner").first()
        if o:
            db.delete(o)
            db.commit()
        name = "franklin"
        if not db.query(models.User).filter(models.User.username == name).first():
            db.add(models.User(username=name, password_hash="x", role="user"))
            db.commit()
        _ensure_owner(db)
        new = db.query(models.User).filter(models.User.role == "owner").first()
        assert new and new.tenant_id is None and new.username != name and new.username.startswith("franklin")
    finally:
        db.close()


def test_escaner_detecta_solo_hojas_reales():
    """Hoja cruzada debajo o punta de otra hoja no se cuentan; apuntar al vacío no detecta nada."""
    import numpy as np
    from PIL import Image, ImageDraw
    from app.services import scan_docs as SD

    def scene(extra=None):
        a = np.random.RandomState(1).normal(0, 5, (480, 640, 1)) + np.array((70, 55, 45))
        im = Image.fromarray(np.clip(a, 0, 255).astype("uint8"))
        d = ImageDraw.Draw(im)
        for q in extra or []:
            d.polygon(q, fill=(236, 236, 231))
        quad = [(150, 90), (500, 100), (520, 430), (130, 410)]
        d.polygon(quad, fill=(240, 240, 235))
        for y in range(140, 380, 18):
            d.line([(190, y), (470, y + 2)], fill=(60, 60, 60), width=2)
        return im, quad

    def err(c, quad):
        pts = [(x * 640, y * 480) for x, y in c]
        return max(min(((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2) ** 0.5 for a in pts) for b in quad)
    for extra in (None, [[(30, 180), (610, 260), (590, 330), (10, 250)]], [[(380, 0), (560, 0), (560, 80), (430, 70)]]):
        im, quad = scene(extra)
        c = SD.detect_corners(im)
        assert c and err(c, quad) < 25
    vac = Image.fromarray(np.clip(np.random.RandomState(2).normal(0, 5, (480, 640, 3)) + 90, 0, 255).astype("uint8"))
    assert SD.detect_corners(vac) is None
    grad = Image.fromarray(np.tile(np.linspace(60, 190, 640).astype("uint8"), (480, 1))).convert("RGB")
    assert SD.detect_corners(grad) is None
    assert SD.detect_corners(Image.fromarray(np.random.RandomState(3).randint(0, 255, (480, 640, 3)).astype("uint8"))) is None
def test_dueno_herramientas_extra(client):
    """Anuncio global, actividad de todas las contratas, desactivar usuarios y cerrar sesiones desde el panel del dueño."""
    o = _owner(client)
    n = "Extra " + uuid.uuid4().hex[:6]
    t = o.post("/api/owner/tenants", json={"name": n, "admin_username": "adm." + uuid.uuid4().hex[:6], "admin_password": "clave-larga-1"}).json()
    tid = t["id"]
    r = o.put("/api/owner/announcement", json={"text": "Mantenimiento esta noche", "level": "warn"})
    assert r.status_code == 200 and r.json()["active"]
    assert client.get("/api/announcement").json()["text"] == "Mantenimiento esta noche"
    assert o.put("/api/owner/announcement", json={"text": ""}).json()["active"] is False
    u = o.get(f"/api/owner/tenants/{tid}/users").json()[0]
    assert o.post(f"/api/owner/tenants/{tid}/users/{u['id']}/active", json={"active": False}).json()["active"] is False
    assert o.post(f"/api/owner/tenants/{tid}/users/{u['id']}/active", json={"active": True}).json()["active"] is True
    assert o.post(f"/api/owner/tenants/{tid}/users/{u['id']}/logout").json()["ok"]
    assert o.post(f"/api/owner/tenants/{tid}/logout-all").json()["users"] == 1
    acts = o.get("/api/owner/activity", params={"q": "anuncio"}).json()
    assert any("anuncio" in a["action"] for a in acts)
    assert o.get("/api/owner/activity", params={"tenant": tid}).status_code == 200
    assert client.get("/api/owner/activity").status_code == 403


def test_checklist_cada_usuario_edita_el_suyo_y_solo_admin_publica(client):
    """Un usuario común guarda su propia versión (la ve al instante y nadie más); publicar para todos o borrar es de administradores."""
    name = "ck" + uuid.uuid4().hex[:6]
    cr = client.post("/api/admin/users", json={"username": name, "password": "clave-larga-2", "role": "user"})
    assert cr.status_code in (200, 201), cr.text
    u, r = _login(name, "clave-larga-2")
    assert r.status_code == 200, r.text
    u.headers.update({"Authorization": "Bearer " + r.json()["token"]})
    tpl = client.get("/api/checklist/templates").json()[0]
    mine = u.get("/api/checklist/templates").json()[0]
    data = mine["data"]
    data["sections"][0]["items"].append({"id": "nuevo1", "nombre": "Mi comando", "modo": "texto", "cmd": "display version"})
    put = u.put(f"/api/checklist/templates/{tpl['id']}", json={"nombre": mine["nombre"], "data": data})
    assert put.status_code == 200, put.text
    assert put.json()["personal"] is True
    again = [t for t in u.get("/api/checklist/templates").json() if t["id"] == tpl["id"]][0]
    assert any(i["id"] == "nuevo1" for s in again["data"]["sections"] for i in s["items"])          # lo ve en «Ejecutar / Generar PDF»
    other = [t for t in client.get("/api/checklist/templates").json() if t["id"] == tpl["id"]][0]
    assert not any(i["id"] == "nuevo1" for s in other["data"]["sections"] for i in s["items"])      # y nadie más
    assert u.post(f"/api/checklist/templates/{tpl['id']}/publish", json={"nombre": mine["nombre"], "data": data}).status_code == 403
    assert u.delete(f"/api/checklist/templates/{tpl['id']}").status_code == 403
    assert u.post(f"/api/checklist/templates/{tpl['id']}/restore").status_code == 200


def test_fotos_por_carpeta_papelera_y_seleccion(client):
    """Archivos: las fotos van en «Fotos» > FOTOS_LADO_… (sin ZIP aparte), con nombres cortos; se pueden mandar a la papelera, restaurar y bajar elegidas."""
    import io
    import zipfile
    from PIL import Image
    sot = "88" + uuid.uuid4().hex[:5]
    buf = io.BytesIO(); Image.new("RGB", (60, 40), (200, 10, 10)).save(buf, "JPEG")
    names = []
    for i in range(2):
        up = client.post("/api/files/upload", files={"file": (f"foto{i}.jpg", buf.getvalue(), "image/jpeg")})
        assert up.status_code == 200, up.text
        names.append(up.json()["path"])
    state = {"extras": [
        {"id": "e1", "nombre": "serie router", "path": names[0], "url": "", "lado": "cliente"},
        {"id": "e2", "nombre": "serie router (original)", "path": names[1], "url": "", "lado": "cliente"},
    ]}
    r = client.put("/api/clients/workspace", json={"sot": sot, "key": "foto:fibra", "label": "Fotos · Fibra", "state": state, "nombre": "Cliente Fotos"})
    assert r.status_code == 200, r.text
    cid = next(c["id"] for c in client.get("/api/clients").json() if c.get("sot") == sot)
    path = None
    for _ in range(1):
        y = str(dt.date.today().year)
        users = client.get("/api/drive/list", params={"path": f"y:{y}"}).json()
        found = None
        for uf in users["folders"]:
            for mf in client.get("/api/drive/list", params={"path": uf["path"]}).json()["folders"]:
                for cf in client.get("/api/drive/list", params={"path": mf["path"]}).json()["folders"]:
                    if cf["key"] == cid:
                        found = cf["path"]
        assert found
        path = found
    top = client.get("/api/drive/list", params={"path": path}).json()
    assert [f["name"] for f in top["folders"]] == ["Fotos"]
    fotos = client.get("/api/drive/list", params={"path": path + "/g:fotos"}).json()
    assert [f["name"] for f in fotos["folders"]] == ["FOTOS_LADO_CLIENTE"]
    lado = client.get("/api/drive/list", params={"path": fotos["folders"][0]["path"]}).json()
    assert [f["label"] for f in lado["files"]] == ["serie_router.jpg"]               # nombre corto, unido con guion bajo
    assert [f["name"] for f in lado["folders"]] == ["Originales"]
    orig = client.get("/api/drive/list", params={"path": lado["folders"][0]["path"]}).json()
    assert [f["label"] for f in orig["files"]] == ["serie_router.jpg"]
    assert [c["name"] for c in orig["crumbs"][-3:]] == ["Fotos", "FOTOS_LADO_CLIENTE", "Originales"]
    # a la papelera, restaurar, y bajar elegidas
    assert client.post("/api/drive/files/trash", json={"client_id": cid, "names": [names[0]]}).json()["count"] == 1
    lado2 = client.get("/api/drive/list", params={"path": fotos["folders"][0]["path"]}).json()
    assert lado2["files"] == []
    top2 = client.get("/api/drive/list", params={"path": path}).json()
    tr = next(f for f in top2["folders"] if f["name"] == "Papelera")
    papelera = client.get("/api/drive/list", params={"path": tr["path"]}).json()
    assert [f["name"] for f in papelera["files"]] == [names[0]]
    z = client.get("/api/drive/files/zip", params={"client_id": cid, "names": names[0]})
    assert z.status_code == 200 and zipfile.ZipFile(io.BytesIO(z.content)).namelist() == ["serie_router.jpg"]
    assert client.post("/api/drive/files/restore", json={"client_id": cid, "names": [names[0]]}).json()["count"] == 1
    assert client.get("/api/drive/list", params={"path": fotos["folders"][0]["path"]}).json()["files"][0]["label"] == "serie_router.jpg"
    assert client.post("/api/drive/files/trash", json={"client_id": cid, "names": [names[0]]}).json()["count"] == 1
    assert client.post("/api/drive/files/purge", json={"client_id": cid, "names": [names[0]]}).json()["count"] == 1
    assert client.get("/api/drive/list", params={"path": path}).json()["folders"][0]["name"] == "Fotos"


def test_dueno_cambia_rol_y_elimina_contrata(client):
    o = _owner(client)
    n = "Contrata Borrable " + uuid.uuid4().hex[:5]
    t = o.post("/api/owner/tenants", json={"name": n, "admin_username": "sa" + uuid.uuid4().hex[:6], "admin_password": "clave-larga-1"}).json()
    nm = "u" + uuid.uuid4().hex[:7]
    u = o.post(f"/api/owner/tenants/{t['id']}/users", json={"username": nm, "password": "clave-larga-1", "role": "user"}).json()
    # pasar a superadmin y volver a usuario
    assert o.post(f"/api/owner/tenants/{t['id']}/users/{u['id']}/role", json={"role": "superadmin"}).json()["role"] == "superadmin"
    assert o.post(f"/api/owner/tenants/{t['id']}/users/{u['id']}/role", json={"role": "jefe"}).status_code == 400
    assert o.post(f"/api/owner/tenants/{t['id']}/users/{u['id']}/role", json={"role": "user"}).json()["role"] == "user"
    # eliminar: pide el nombre exacto
    assert o.request("DELETE", f"/api/owner/tenants/{t['id']}", json={"confirm": "otro"}).status_code == 400
    r = o.request("DELETE", f"/api/owner/tenants/{t['id']}", json={"confirm": n})
    assert r.status_code == 200 and r.json()["usuarios"] == 2
    assert all(x["id"] != t["id"] for x in o.get("/api/owner/dashboard").json()["tenants"])
