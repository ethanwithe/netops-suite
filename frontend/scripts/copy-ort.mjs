// Copia el motor de la red neuronal del escáner (onnxruntime-web, WebAssembly) a public/ort/, para que la app lo
// sirva ella misma y funcione sin Internet. Se ejecuta antes de «npm run build» y «npm run dev».
import fs from "node:fs";
import path from "node:path";

const SRC = path.resolve("node_modules/onnxruntime-web/dist");
const OUT = path.resolve("public/ort");
if (!fs.existsSync(SRC)) { console.log("onnxruntime-web no está instalado: se omite (el escáner usará el detector clásico)."); process.exit(0); }
fs.mkdirSync(OUT, { recursive: true });
let n = 0;
for (const f of fs.readdirSync(SRC)) {
  if (/^ort-wasm-simd-threaded\.(mjs|wasm)$/.test(f)) { fs.copyFileSync(path.join(SRC, f), path.join(OUT, f)); n++; }
}
console.log(`onnxruntime-web: ${n} archivo(s) copiados a public/ort`);
