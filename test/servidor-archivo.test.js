'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { levantar, hasta } = require('./servidor-de-prueba');
const leerMp4 = require('./leer-mp4');
const { CAUDALES, CHICA } = require('./sps-reales');

// Lo que le pasó a cada cámara mientras grababa el tramo que se baja, en segundos desde el principio
let v;
before(async () => {
  v = await levantar([0, 1, 2, 3], (dvr) => {
    dvr.camaras.get(0).grabacion = { sonido: true, formatos: [{ desde: 0, sps: CAUDALES[0] }, { desde: 4, sps: CAUDALES[1] }, { desde: 8, sps: CAUDALES[2] }], huecos: [[10, 16]] };
    dvr.camaras.get(1).grabacion = { huecos: [[10, 14]] };
    dvr.camaras.get(2).grabacion = { formatos: [{ desde: 0, sps: CAUDALES[0] }, { desde: 6, sps: CHICA, ancho: 800, alto: 448 }] };
    dvr.camaras.get(3).grabacion = { huecos: [[0, 60]] };
  }, [['lib/recordings.js', 'gap = 3000', 'gap = 100'], ['server.js', 'await delay(2000)', 'await delay(50)']]);
});
after(() => v.cerrar());

async function bajar(ch, segundos, audio) {
  const ini = Math.floor(Date.now() / 1000) - new Date().getTimezoneOffset() * 60 - 3600;
  const { id } = await (await v.api('/api/rec/export', { chans: [ch], start: ini, end: ini + segundos, audio })).json();
  let e; await hasta('que termine', async () => { e = await (await v.api('/api/rec/export/status?id=' + id)).json(); return e.status !== 'preparing'; }, 15000);
  assert.equal(e.status, 'ready', e.error);
  return leerMp4(Buffer.from(await (await v.api('/api/rec/export/file?id=' + id)).arrayBuffer()));
}
const cerca = (a, b, que) => assert.ok(Math.abs(a - b) < 0.1, `${que}: ${a.toFixed(2)} s en vez de ${b} s`);
const termina = (x) => x[x.length - 1].t + x[x.length - 1].dura;

test('dura lo que se pidió y el sonido va a la par, aunque la cámara cambie el caudal y se corte', async () => {
  const { formatos, imagen, sonido } = await bajar(0, 24, true);
  assert.equal(formatos, 1);
  for (let i = 1; i < imagen.length; i++) cerca(imagen[i].t, imagen[i - 1].t + imagen[i - 1].dura, `el cuadro ${i} no sigue al anterior`);
  cerca(termina(imagen), 24, 'la imagen termina'); cerca(termina(sonido), 24, 'el sonido termina');
  cerca(imagen.find((x) => x.t > 11).t, 16, 'la imagen vuelve del corte'); cerca(sonido.find((x) => x.t > 11).t, 16, 'el sonido vuelve del corte');
});

test('si el tramo termina en medio de un corte, el archivo no se pasa del final', async () => cerca(termina((await bajar(1, 12)).imagen), 12, 'la imagen termina'));

test('si en el tramo no hay nada grabado, lo dice', () => assert.rejects(bajar(3, 12), /No se encontró video en el tramo elegido/));

test('si la imagen cambia de tamaño, el archivo llega hasta ahí y se puede ver', async () => {
  const { formatos, imagen } = await bajar(2, 12);
  assert.equal(formatos, 1); cerca(termina(imagen), 6, 'la imagen termina');
});
