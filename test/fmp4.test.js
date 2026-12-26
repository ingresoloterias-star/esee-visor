'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Fmp4Muxer } = require('../lib/fmp4');
const { CAUDALES, CHICA, PPS } = require('./sps-reales');

const nal = (...b) => Buffer.from([0, 0, 0, 1, ...b]);
const clave = Buffer.concat([nal(0x67, 0x42, 0xc0, 0x1e, 0xda), nal(0x68, 0xce, 0x3c, 0x80), nal(0x65, 0x88, 0x84)]);
const cuadro = (ts, key) => ({ ts, key, fps: 10, width: 800, height: 448, data: key ? clave : nal(0x41, 0x9a, 0x02) });

test('después de un corte retoma en un cuadro completo y sin dejar un hueco en el video', () => {
  const m = new Fmp4Muxer(), salen = [];
  const entra = (...a) => salen.push(...m.push(cuadro(...a)).frags);
  entra(1000, true); entra(1100, false); entra(1200, false);
  m.cortar();
  entra(1250, false); entra(1300, false);                   // les falta la parte que se perdió: no sirven
  assert.equal(salen.length, 2);
  entra(60000, true); entra(60100, false); entra(60200, false);
  assert.equal(salen.length, 4);
  assert.deepEqual(salen.map((f) => f.key), [true, false, true, false]);
  for (let i = 1; i < salen.length; i++) assert.equal(salen[i].dts, salen[i - 1].dts + salen[i - 1].duration, `hueco antes del cuadro ${i}`);
});

const conSps = (ts, sps, width = 1920, height = 1080) => ({ ts, key: true, fps: 10, width, height, data: Buffer.concat([sps, PPS, nal(0x65, 0x88, 0x84)]) });
test('si la cámara solo cambia el caudal que declara, sigue siendo el mismo video', () => {
  const m = new Fmp4Muxer(), salen = []; let inicios = 0;
  CAUDALES.forEach((sps, i) => { for (const f of [conSps(1000 + i * 200, sps), cuadro(1100 + i * 200, false)]) { const r = m.push(f); inicios += r.newInit; salen.push(...r.frags); } });
  assert.equal(inicios, 1); assert.deepEqual(salen.map((f) => f.dts / 90), [0, 100, 200, 300, 400]);
});

test('si cambia el tamaño, o algo del formato que no se entiende, es otro video', () => {
  const m = new Fmp4Muxer(), raro = (ts, x, pps) => ({ ...cuadro(ts, true), data: Buffer.concat([nal(0x67, 0x42, 0xc0, 0x1e, x), pps, nal(0x65, 0x88, 0x84)]) }), otra = nal(0x68, 0xce, 0x3c, 0x80);
  const llegan = [conSps(1000, CAUDALES[0]), conSps(1100, CHICA), conSps(1200, CHICA, 800, 448), raro(1300, 0xda, otra), raro(1400, 0xdb, otra), raro(1500, 0xdb, PPS)];
  assert.deepEqual(llegan.map((f) => m.push(f).newInit), [true, true, true, true, true, true]);
});

const conHueco = (m) => [[1000, true], [1100, false], [6100, true], [6200, false]].map(([ts, key]) => m.push(cuadro(ts, key)));
test('en un archivo para bajar, lo que la cámara no grabó deja la imagen quieta el tiempo que faltó', () => {
  const salen = conHueco(new Fmp4Muxer(10 * 90000)).flatMap((r) => r.frags);
  assert.deepEqual(salen.map((f) => [f.dts / 90, f.duration / 90]), [[0, 100], [100, 5000], [5100, 100]]);
});

test('en vivo y en la línea de tiempo lo que falta se saltea, avisando a qué hora sigue', () => {
  const r = conHueco(new Fmp4Muxer());
  assert.deepEqual(r.flatMap((x) => x.frags).map((f) => [f.dts / 90, f.duration / 90]), [[0, 100], [100, 100], [200, 100]]);
  assert.deepEqual(r[2].jump, { media: 0.2, ts: 6100 });
});

test('cortar antes de que haya video no rompe nada', () => {
  const m = new Fmp4Muxer(); m.cortar(); m.cortar();
  assert.equal(m.push(cuadro(5000, true)).newInit, true);
  assert.equal(m.push(cuadro(5100, false)).frags.length, 1);
});
