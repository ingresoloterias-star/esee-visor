'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DvrFalso } = require('./dvr-falso');
const { Senal } = require('../lib/senal');

const espera = (ms) => new Promise((r) => setTimeout(r, ms));
// Los mismos tiempos de verdad, achicados: contesta en 400 ms o no contesta, lo leído vale 80 ms y a los 200 suelta la conexión
async function conDvr(prueba, clave = 'x') {
  const dvr = await new DvrFalso([0, 1, 4]).abrir();
  const s = new Senal({ cfg: { host: '127.0.0.1', port: dvr.puerto, user: 'x', password: clave }, limite: 400, vale: 80, suelta: 200 });
  try { await prueba(s, dvr); } finally { s.soltar(); await dvr.cerrar(); }
}

test('dice la señal de cada cámara, y 0 donde no hay ninguna conectada', () => conDvr(async (s, dvr) => {
  dvr.camaras.get(1).nivel = 27; dvr.caer(4);
  const r = await s.leer();
  assert.deepEqual([r[0], r[1], r[3], r[4]], [40, 27, 0, 0]);
}));

test('varias pantallas a la vez hacen un solo pedido, y lo recién leído no se pide de nuevo', () => conDvr(async (s, dvr) => {
  const r = await Promise.all([s.leer(), s.leer(), s.leer()]); await s.leer();
  assert.deepEqual(r.map((x) => x[0]), [40, 40, 40]); assert.equal(dvr.pedidosDeSenal, 1);
}));

test('mientras se sigue preguntando usa la misma conexión y trae el dato nuevo', () => conDvr(async (s, dvr) => {
  await s.leer(); dvr.camaras.get(0).nivel = 55; await espera(100);
  assert.equal((await s.leer())[0], 55); assert.equal(dvr.conexiones, 1);
}));

test('cuando ya nadie pregunta suelta la conexión, y si vuelven a preguntar abre otra', () => conDvr(async (s, dvr) => {
  await s.leer(); assert.equal(dvr.socks.size, 1);
  await espera(400); assert.equal(dvr.socks.size, 0);
  assert.equal((await s.leer())[0], 40); assert.equal(dvr.conexiones, 2);
}));

test('si el DVR no contesta lo dice, y cuando vuelve a contestar sigue', () => conDvr(async (s, dvr) => {
  await s.leer(); await espera(100); dvr.mudo = true;
  await assert.rejects(s.leer(), /no respondió/);
  dvr.mudo = false; assert.equal((await s.leer())[0], 40);
}));

test('si se corta la conexión entre una lectura y otra, la próxima abre una nueva', () => conDvr(async (s, dvr) => {
  await s.leer(); for (const k of dvr.socks) k.destroy(); await espera(100);                      // de golpe
  assert.equal((await s.leer())[0], 40); assert.equal(dvr.conexiones, 2);
  for (const k of dvr.socks) k.end(Buffer.from([0x88, 0])); await espera(100);                    // o la cierra el DVR
  assert.equal((await s.leer())[0], 40); assert.equal(dvr.conexiones, 3);
}));

test('si el DVR rechaza el pedido, lo dice en vez de dar todas las cámaras por desconectadas', () => conDvr(async (s) => {
  await assert.rejects(s.leer(), /-70/);
}, ''));

test('con el DVR apagado falla enseguida y no tira el servidor', () => conDvr(async (s, dvr) => {
  await s.leer(); await dvr.cerrar(); await espera(100);
  const t0 = Date.now(); await assert.rejects(s.leer()); await assert.rejects(s.leer());
  assert.ok(Date.now() - t0 < 1000);
}));
