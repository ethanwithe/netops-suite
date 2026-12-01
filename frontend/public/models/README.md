# Modelo del escáner (opcional)

Coloca aquí `docaligner.onnx` (DocAligner `fastvit_t8_h_e_bifpn_256_fp32.onnx`, licencia Apache-2.0,
https://github.com/DocsaidLab/DocAligner) renombrado a `docaligner.onnx`.

Con el archivo presente, el escáner detecta la hoja con una red neuronal (funciona con poca luz y con hoja blanca sobre
fondo blanco). Sin el archivo usa el detector clásico.
