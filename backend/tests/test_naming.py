"""Nombres de archivo: CID_SOT con 0 delante y plantillas editables (para todos / solo yo)."""
import datetime as dt

from app.services.naming import DEFAULT_TEMPLATES, clean_template, render_name

NOW = dt.datetime(2026, 12, 8, 10, 30, 5)


def test_recorrido_cid_primero_sot_despues_con_cero():
    d = {"sot": "SOT-2334", "cid": "9866", "version": "1"}
    assert render_name(None, "recorrido", d, ".pdf", NOW) == "ISD-RECORRIDO-09866_02334-01.pdf"


def test_recorrido_sin_datos_usa_fecha_y_sin_cid_omite_parte():
    assert render_name(None, "recorrido", {}, ".pdf", NOW).startswith("ISD-RECORRIDO")
    assert "20261208_103005" in render_name(None, "recorrido", {}, ".pdf", NOW)
    assert render_name(None, "recorrido", {"sot": "2334", "version": "01"}, ".pdf", NOW) == "ISD-RECORRIDO-02334-01.pdf"


def test_otros_documentos_conservan_su_formato():
    d = {"sot": "SOT 98", "cliente": "Acme", "sede": "Lima"}
    assert render_name(None, "pj", d, ".pdf", NOW) == "ID_SOT-98_Lima.pdf"
    assert render_name(None, "checklist", d, ".docx", NOW) == "checklist_sot_98-Acme.docx"


def test_plantilla_propia_y_validacion():
    assert render_name("{cliente}_{fecha}", "grafica", {"cliente": "Acme"}, ".pptx", NOW) == "Acme_20261208.pptx"
    assert clean_template("{inventado}") == ""
    assert clean_template("ABC{sot}.pdf") == "ABC{sot}"
    assert set(DEFAULT_TEMPLATES) == {"recorrido", "pj", "checklist", "grafica"}


def test_api_para_todos_y_solo_yo(client):
    r = client.get("/api/naming")
    assert r.status_code == 200 and r.json()["can_edit_all"] is True
    assert r.json()["kinds"]["recorrido"]["effective"] == DEFAULT_TEMPLATES["recorrido"]
    assert client.put("/api/naming/recorrido", json={"template": "{nada}", "scope": "me"}).status_code == 400
    r = client.put("/api/naming/pj", json={"template": "PJ-{sot}", "scope": "me"})
    assert r.json()["kinds"]["pj"]["mine"] == "PJ-{sot}" and r.json()["kinds"]["pj"]["effective"] == "PJ-{sot}"
    r = client.put("/api/naming/pj", json={"template": "BASE-{sede}", "scope": "all"})
    k = r.json()["kinds"]["pj"]
    assert k["base"] == "BASE-{sede}" and k["mine"] == "" and k["effective"] == "BASE-{sede}"
    r = client.delete("/api/naming/pj", params={"scope": "all"})
    assert r.json()["kinds"]["pj"]["effective"] == DEFAULT_TEMPLATES["pj"]
    p = client.post("/api/naming/preview", json={"template": "{cid0}_{sot0}", "kind": "recorrido"})
    assert p.json()["name"] == "09866_02334.pdf"


def test_ventana_nueva_copia_los_items_del_tipo_elegido(client):
    def cats(win_id):
        return {i["categoria"] for i in client.get("/api/photos/items", params={"tipo": win_id}).json()}
    ids = {}
    for base in ("fibra", "gpon_ont"):
        r = client.post("/api/photos/windows", json={"nombre": "T " + base, "config": {}, "copiar_de": base})
        assert r.status_code == 200, r.text
        ids[base] = r.json()["id"]
    assert "INSTALACION Y IDENTIFICACION DE EQUIPOS" in cats(ids["gpon_ont"])
    assert "INSTALACION Y IDENTIFICACION DE EQUIPOS" not in cats(ids["fibra"])


def test_ventana_copia_otra_ventana_y_su_diseno(client):
    r = client.post("/api/photos/windows", json={"nombre": "Origen", "config": {"proy": "P1"}, "copiar_de": "gpon_ont"})
    src = r.json()["id"]
    assert client.put(f"/api/designs/rf/{src}", json={"sections": [{"lado": "cliente", "cells": [{"descripcion": "Foto A"}]}], "opciones": []}).status_code == 200
    r2 = client.post("/api/photos/windows", json={"nombre": "Copia", "config": {}, "copiar_de": src})
    new = r2.json()["id"]
    a = {(i["categoria"], i["nombre"]) for i in client.get("/api/photos/items", params={"tipo": src}).json()}
    b = {(i["categoria"], i["nombre"]) for i in client.get("/api/photos/items", params={"tipo": new}).json()}
    assert a and a == b
    assert client.get(f"/api/designs/rf/{new}").json()["base"]["sections"][0]["cells"][0]["descripcion"] == "Foto A"


def test_ventana_copia_sus_valores_por_defecto(client):
    src = client.post("/api/photos/windows", json={"nombre": "Con datos", "config": {"proy": "PX", "contrata": "ACME"}, "copiar_de": "fibra"}).json()["id"]
    new = client.post("/api/photos/windows", json={"nombre": "Simple", "config": {}, "copiar_de": src}).json()
    assert new["config"]["proy"] == "PX" and new["config"]["contrata"] == "ACME"
