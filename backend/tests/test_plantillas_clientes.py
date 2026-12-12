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


def test_endpoint_similar_y_catalogo(client):
    r = client.post("/api/clients/sync", json={"sot": "91683098", "nombre": "Maxi Mobility Peru", "cid": "5566"})
    assert r.status_code == 200, r.text
    # misma SOT: es el mismo cliente, no se pregunta
    assert client.post("/api/clients/similar", json={"sot": "91683098", "nombre": "Maxi Mobility Peru"}).json() == []
    # SOT con un dígito mal + mismo nombre -> pregunta
    s = client.post("/api/clients/similar", json={"sot": "91683099", "nombre": "Maxi Mobility Peru"}).json()
    assert len(s) == 1 and s[0]["sot"] == "91683098" and set(s[0]["coinciden"]) >= {"sot", "nombre"}
    # solo coincide una cosa: no pregunta
    assert client.post("/api/clients/similar", json={"sot": "11111111", "nombre": "Maxi Mobility Peru"}).json() == []
    # mismo nombre y mismo CID aunque la SOT sea otra
    assert client.post("/api/clients/similar", json={"sot": "22222222", "nombre": "Maxi Mobilty Peru", "cid": "5566"}).json()[0]["sot"] == "91683098"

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
