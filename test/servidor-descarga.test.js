'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { levantar, hasta, espera } = require('./servidor-de-prueba');

// Tres cámaras caídas y alguien mirando la grilla: el visor las vuelve a pedir cada tanto, y la vigilancia pasa seguido
let v, tele;
before(async () => { v = await levantar([0, 1, 2, 4], (dvr) => { for (const ch of [1, 2, 4]) dvr.caer(ch, { cuando: Date.now() - 3600000 }); }, [['lib/salud.js', 'Math.max(5000, cada - (Date.now() - t0))', '700']]); tele = await v.mirar('0:1,1:1,2:1,4:1'); });
after(() => { tele.cerrar(); return v.cerrar(); });
const reaperturas = () => v.dvr.pedidosDeVideo.filter((x) => x.abre).slice(4);
const segundosDvr = () => Math.floor(Date.now() / 1000) - new Date().getTimezoneOffset() * 60;

test('las cámaras caídas se vuelven a pedir de a una', async () => {
  await hasta('que las pida a las tres', () => new Set(reaperturas().map((x) => x.ch)).size === 3, 9000);
  const h = reaperturas().map((x) => x.cuando); for (let i = 1; i < h.length; i++) assert.ok(h[i] - h[i - 1] > 150, `dos juntas: ${h[i] - h[i - 1]} ms`);
});

test('una descarga sale completa aunque haya cámaras caídas y alguien mirando', async () => {
  const fin = segundosDvr() - 600, ini = fin - 120;
  const { id } = await (await v.api('/api/rec/export', { chans: [0], start: ini, end: fin })).json(), antes = v.dvr.pedidosDeVideo.length;
  const ajustes = await v.api('/api/senal');               // alguien abre los ajustes justo ahora
  assert.equal(ajustes.status, 503); assert.match((await ajustes.json()).error, /descarga/); assert.equal(v.dvr.pedidosDeSenal, 0);
  let e; await hasta('que termine', async () => { e = await (await v.api('/api/rec/export/status?id=' + id)).json(); return e.status !== 'preparing'; }, 25000);
  assert.equal(e.status, 'ready'); assert.equal(v.dvr.bajadasCortadas, 0, 'mientras tanto no hay que pedirle nada al DVR');
  await hasta('que después las siga pidiendo', () => v.dvr.pedidosDeVideo.length > antes, 6000);
  assert.equal((await v.api('/api/senal')).status, 200);
});
