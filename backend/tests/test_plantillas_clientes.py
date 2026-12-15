"""Variables {…} de las plantillas y detección de clientes parecidos (evita duplicados)."""
from app.services import client_match as cm
from app.services import config_builder as cb


def test_cualquier_texto_entre_llaves_es_variable():
    f = [{"texto": "ip {IP_WAN} y {ip_lan} y {Nombre sede} y {SOT-1}"}]
    assert cb.find_placeholders_in_fragments(f) == {"IP_WAN", "ip_lan", "Nombre sede", "SOT-1"}
    out = cb._safe_substitute("a {ip_lan} b {Nombre sede}", {"ip_lan": "10.0.0.1", "Nombre sede": "Lima"})
    assert out == "a 10.0.0.1 b Lima"


def test_sot_con_un_digito_mal_o_invertido():
    assert cm._same_sot("91683098", "91683099")
    assert cm._same_sot("91683098", "91683908")
    assert not cm._same_sot("9168309", "91683098")          # a medio escribir
    assert not cm._same_sot("91683098", "81683099")


def test_nombre_con_una_letra_de_menos():
    assert cm._same_text("Maxi Mobility Peru", "Maxi Mobilty Peru")
    assert not cm._same_text("Maxi Mobility", "Funeraria Sac")
    assert not cm._same_text("", "Algo largo")


def test_repetidos_admin_editar_y_papelera(client):
    a = client.post("/api/clients/sync", json={"sot": "91683098", "nombre": "Maxi Mobility Peru", "cid": "5566"}).json()
    b = client.post("/api/clients/sync", json={"sot": "91683099", "nombre": "Maxi Mobilty Peru"}).json()
    client.post("/api/clients/sync", json={"sot": "11111111", "nombre": "Otro distinto", "cid": "1"})
    g = client.get("/api/admin/clients/duplicates").json()
    ids = [{c["id"] for c in x["clientes"]} for x in g]
    assert {a["id"], b["id"]} in ids and all("11111111" not in [c["sot"] for c in x["clientes"]] for x in g)
    assert all(c["owner_name"] for x in g for c in x["clientes"])
    r = client.put("/api/admin/clients/" + b["id"], json={"sot": "91683098", "nombre": "Maxi Mobility Peru"})
    assert r.status_code == 409
    r = client.put("/api/admin/clients/" + b["id"], json={"sot": "91683097", "nombre": "Maxi Mobility Peru", "cid": "5566"})
    assert r.status_code == 200 and r.json()["sot"] == "91683097"
    assert client.delete("/api/admin/clients/" + b["id"]).status_code == 200
    assert b["id"] not in [c["id"] for c in client.get("/api/admin/clients").json()]
    assert b["id"] in [c["id"] for c in client.get("/api/admin/clients", params={"deleted": True}).json()]


def test_catalogo_plantillas(client):
    cat = client.put("/api/templates/catalog/marca", json={"label": "Mikrotik Pro"}).json()
    assert any(m["key"] == "mikrotik_pro" and m["custom"] for m in cat["marcas"])
    cat = client.put("/api/templates/catalog/modelos", json={"marca": "mikrotik_pro", "modelos": ["RB4011", "rb4011", "CCR1036"]}).json()
    assert cat["modelos"]["mikrotik_pro"] == ["RB4011", "CCR1036"]
    k = next(m["key"] for m in cat["marcas"] if not m["custom"])
    cat = client.put("/api/templates/catalog/marca", json={"key": k, "label": "Nombre nuevo"}).json()
    assert next(m for m in cat["marcas"] if m["key"] == k)["label"] == "Nombre nuevo"
    # una marca con plantillas configuradas no se puede borrar
    fr = client.post("/api/templates/fragments", json={"nombre": "F", "marca": "mikrotik_pro", "servicios": ["x_svc"], "texto": "{A}"}).json()
    assert client.delete("/api/templates/catalog/marca/mikrotik_pro").status_code == 400
    client.delete("/api/templates/fragments/" + fr["id"])
    assert client.delete("/api/templates/catalog/marca/mikrotik_pro").status_code == 200
    # las de fábrica solo se ocultan en Plantillas
    cat = client.delete("/api/templates/catalog/marca/" + k).json()
    assert all(m["key"] != k for m in cat["marcas"])
    # opciones de una variable
    cat = client.put("/api/templates/catalog/opciones", json={"variable": "IP_WAN", "opciones": [{"d": "Descripción 1", "vs": ["10.0.0.1", " 190.1.1.1 ", ""]}, {"d": "", "vs": []}, {"d": "viejo", "v": "9.9.9.9"}]}).json()
    assert "opciones" in cat, cat
    assert cat["opciones"]["IP_WAN"] == [{"d": "Descripción 1", "vs": ["10.0.0.1", "190.1.1.1"]}, {"d": "viejo", "vs": ["9.9.9.9"]}]
    assert "IP_WAN" not in client.put("/api/templates/catalog/opciones", json={"variable": "IP_WAN", "opciones": []}).json()["opciones"]
    # servicios: se borra solo si nadie lo usa
    client.post("/api/services", json={"clave": "svc_tmp", "etiqueta": "Tmp"})
    fr = client.post("/api/templates/fragments", json={"nombre": "G", "marca": "cisco_ios", "servicios": ["svc_tmp"], "texto": "x"}).json()
    assert client.delete("/api/services/svc_tmp").status_code == 400
    client.delete("/api/templates/fragments/" + fr["id"])
    assert client.delete("/api/services/svc_tmp").status_code == 200


def test_servicios_por_marca(client):
    client.post("/api/services", json={"clave": "svc_m1", "etiqueta": "M1"})
    client.put("/api/templates/catalog/marca", json={"label": "Marca Prueba"})
    m = "marca_prueba"
    cat = client.put("/api/templates/catalog/servicios", json={"marca": m, "servicios": ["svc_m1"]}).json()
    assert cat["servicios"][m] == ["svc_m1"] and "svc_m1" not in cat["servicios"].get("cisco_ios", [])
    fr = client.post("/api/templates/fragments", json={"nombre": "H", "marca": m, "servicios": ["svc_m1"], "texto": "x"}).json()
    assert client.put("/api/templates/catalog/servicios", json={"marca": m, "servicios": []}).status_code == 400
    client.delete("/api/templates/fragments/" + fr["id"])
    assert client.put("/api/templates/catalog/servicios", json={"marca": m, "servicios": []}).json()["servicios"][m] == []


def test_fragmento_para_todos_o_solo_yo(client):
    f = client.post("/api/templates/fragments", json={"nombre": "Prueba X", "marca": "cisco", "servicios": ["mra"], "texto": "hola"}).json()
    assert f["owner_id"] is None                      # el admin crea para todos
    r = client.put(f"/api/templates/fragments/{f['id']}/compartir", json={"todos": False}).json()
    assert r["owner_id"] and r["owner_name"]
    assert f["id"] in [x["id"] for x in client.get("/api/templates/fragments").json()]
    r = client.put(f"/api/templates/fragments/{f['id']}/compartir", json={"todos": True}).json()
    assert r["owner_id"] is None
