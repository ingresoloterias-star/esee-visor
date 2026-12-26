'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { levantar, hasta } = require('./servidor-de-prueba');

let v;
before(async () => { v = await levantar([0, 1]); });
after(() => v.cerrar());

test('si el DVR deja de contestar sin cortar la conexión, lo dice y se recupera solo', async () => {
  const p = await v.mirar('0:1,1:1');
  await hasta('imagen', () => p.cuadros['0'] && p.cuadros['1'] && p.estado.dvr === 1, 4000);
  v.dvr.mudo = true;                                        // como si se lo desenchufara: la conexión queda abierta y no llega nada más
  await hasta('que diga que el DVR no responde', () => p.estado.dvr === 0, 9000);
  assert.ok(!p.cortada, 'la conexión con la pantalla tiene que seguir');
  const senal = await v.api('/api/senal'); assert.equal(senal.status, 502); assert.match((await senal.json()).error, /señal/);
  const n = p.cuadros['0'].n; v.dvr.mudo = false;
  await hasta('que vuelva la imagen', () => p.cuadros['0'].n > n + 20 && p.cuadros['1'].n > 20 && p.estado.dvr === 1, 9000);
  assert.ok(p.formatos['0'] >= 2, 'la pantalla tiene que rearmar el video desde el principio');
  p.cerrar();
});
