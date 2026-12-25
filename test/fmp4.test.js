'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Fmp4Muxer } = require('../lib/fmp4');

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

test('cortar antes de que haya video no rompe nada', () => {
  const m = new Fmp4Muxer(); m.cortar(); m.cortar();
  assert.equal(m.push(cuadro(5000, true)).newInit, true);
  assert.equal(m.push(cuadro(5100, false)).frags.length, 1);
});
