"""Informe Poder Judicial: subtítulos sueltos entre celdas y textos largos."""
import os

from PIL import Image

from app.schemas import PJCell
from app.services.pdf_poder_judicial import build_pj_report_pdf


def test_celda_acepta_kind():
    assert PJCell(caption="x").kind == "cell"
    assert PJCell(kind="title", caption="T").kind == "title"


def test_pdf_con_titulos_y_texto_largo(tmp_path):
    im = str(tmp_path / "a.jpg")
    Image.new("RGB", (800, 600), (120, 160, 200)).save(im)
    largo = "Texto largo de prueba. " * 40
    cells = [{"caption": largo, "images": [im]} for _ in range(6)]
    cells.insert(2, {"kind": "title", "caption": "Subtítulo", "images": []})
    cells.insert(5, {"kind": "title", "caption": "Otro", "images": []})
    d = {"sede": "X", "portada_lineas": ["a"], "subtitulo_lineas": ["b"], "version": "1", "periodo": "", "cambios": [],
         "ubicacion_titulo": "U", "sections": [{"title": "Equipos", "cells": cells}], "conclusiones": ["x"],
         "conclusiones_intro": "", "logo": None, "foto_ubicacion": im}
    out = str(tmp_path / "o.pdf")
    res = build_pj_report_pdf(d, out)
    assert os.path.getsize(res[0]) > 1000
