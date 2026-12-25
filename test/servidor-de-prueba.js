// Levanta el visor entero en una carpeta temporal (con su propia configuración y sus propios archivos de estado)
// contra el DVR de mentira, y trae un "navegador" que se conecta a /live y anota lo que le llega.
'use strict';
const fs = require('fs'), net = require('net'), path = require('path');
const { DvrFalso } = require('./dvr-falso');
const nuevaCarpeta = require('./carpeta');

const PIN = '2468', pedir = globalThis.fetch;
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
async function hasta(que, prueba, ms) { const t0 = Date.now(); for (;;) { const r = await prueba(); if (r) return Date.now() - t0; if (Date.now() - t0 > ms) throw new Error(`en ${ms / 1000} s no pasó: ${que}`); await espera(50); } }
const puertoLibre = () => new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

// Las mismas reglas con esperas más cortas, para no tardar minutos: se cambian en la copia, no en el servidor de verdad
const RAPIDO = [
  ['server.js', 'const VIEJO_MS = 8000;', 'const VIEJO_MS = 900;'],
  ['server.js', 'const CALLADO_MS = 12000;', 'const CALLADO_MS = 2500;'], ['server.js', 'const SIN_SENAL_MS = 20000;', 'const SIN_SENAL_MS = 3500;'],
  ['server.js', 'const DVR_MUDO_MS = 20000;', 'const DVR_MUDO_MS = 3500;'], ['server.js', 'l.sweep()), 3000);', 'l.sweep()), 300);'],
  ['lib/salud.js', 'setTimeout(sigue, 10000);', 'setTimeout(sigue, 1500);'], ['lib/salud.js', 'pausa = 1000', 'pausa = 200'],
  ['lib/salud.js', 'espera: limite = 8000', 'espera: limite = 3500'],
];

// canales: los de las cámaras · preparar(dvr, carpeta): lo que tiene que estar así antes de arrancar · mas: otros cambios como los de arriba
async function levantar(canales, preparar = () => {}, mas = []) {
  const dvr = await new DvrFalso(canales, { ping: 1200 }).abrir(), carpeta = nuevaCarpeta();
  for (const x of ['server.js', 'lib', 'public', 'package.json']) fs.cpSync(path.join(__dirname, '..', x), path.join(carpeta, x), { recursive: true });
  for (const [x, de, a] of [...RAPIDO, ...mas]) {
    const f = path.join(carpeta, x), s = fs.readFileSync(f, 'utf8');
    if (s.split(de).length !== 2) throw new Error(`en ${x} ya no está "${de}"`);
    fs.writeFileSync(f, s.replace(de, a));
  }
  fs.writeFileSync(path.join(carpeta, 'config.json'), JSON.stringify({ host: '127.0.0.1', port: dvr.puerto, user: 'x', password: 'x', pin: PIN }));
  fs.writeFileSync(path.join(carpeta, 'cameras.json'), JSON.stringify({ port: 1, cameras: canales.map((ch) => ({ channel: ch, name: 'Cámara ' + (ch + 1), ptz: true })) }));
  await preparar(dvr, carpeta);

  // Lo que el servidor le manda a los servicios de avisos no sale a internet: se anota acá
  const cartas = []; globalThis.fetch = async (url, o) => { if (!/push\.apple\.com/.test(String(url))) return pedir(url, o); cartas.push(String(url)); return new Response(null, { status: 201 }); };
  const consola = []; console.log = (...a) => { consola.push(a.join(' ')); };
  const puerto = await puertoLibre(), base = `http://127.0.0.1:${puerto}`;
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = carpeta;   // los videos que prepara para descargar, también ahí
  process.env.PORT = String(puerto); delete process.env.ESEE_AUTOUPDATE; delete process.env.ESEE_PIN;
  require(path.join(carpeta, 'server.js'));
  await hasta('que arranque el servidor', () => pedir(base + '/').then((r) => r.ok, () => false), 5000);
  const r = await pedir(base + '/api/login', { method: 'POST', body: JSON.stringify({ pin: PIN }) }), cookie = r.headers.get('set-cookie').split(';')[0];

  const api = (ruta, cuerpo, sesion = true) => pedir(base + ruta, { method: cuerpo === undefined ? 'GET' : 'POST', headers: sesion ? { cookie } : {}, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  async function mirar(specs) {
    const corte = new AbortController(), v = { t0: Date.now(), estado: null, estados: 0, primero: null, cuadros: {}, formatos: {}, cortada: false, cerrar: () => corte.abort() };
    const resp = await pedir(`${base}/live?s=${specs}`, { headers: { cookie }, signal: corte.signal });
    (async () => {
      let buf = Buffer.alloc(0);
      for await (const x of resp.body) {
        buf = Buffer.concat([buf, x]);
        while (buf.length >= 6) {
          const n = buf.readUInt32BE(0); if (buf.length < 4 + n) break;
          const tipo = buf[4], tag = buf[5], datos = buf.subarray(6, 4 + n); buf = buf.subarray(4 + n);
          if (!v.primero) v.primero = { tipo, tag, ms: Date.now() - v.t0 };
          if (tipo === 9 && tag === 255) { v.estado = JSON.parse(datos); v.estados++; }
          else if (tipo === 0) v.formatos[tag] = (v.formatos[tag] || 0) + 1;
          else if (tipo === 2 || tipo === 3) { const c = v.cuadros[tag] = v.cuadros[tag] || { n: 0, ultimo: 0, pausa: 0, claveAlVolver: true }; const t = Date.now(); if (c.ultimo) { const p = t - c.ultimo; c.pausa = Math.max(c.pausa, p); if (p > 1500) c.claveAlVolver = c.claveAlVolver && tipo === 3; } c.ultimo = t; c.n++; }
        }
      }
    })().catch(() => {}).finally(() => { v.cortada = true; });
    return v;
  }
  const cerrar = async () => { await dvr.cerrar(); setTimeout(() => process.exit(), 500).unref(); }; // el servidor no tiene "apagar"
  return { dvr, carpeta, base, api, mirar, cartas, consola, cerrar };
}

module.exports = { levantar, hasta, espera };
