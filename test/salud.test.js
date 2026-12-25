'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { Vigia, Revisor } = require('../lib/salud');
const { DvrFalso } = require('./dvr-falso');

const CAMARAS = [{ channel: 0, name: 'Cámara 1' }, { channel: 1, name: 'Cámara 2' }, { channel: 4, name: 'Cámara 5' }];
const hora = (h, m, s = 0) => new Date(2026, 11, 25, h, m, s).getTime();

// Una casa con el reloj en la mano: estado de cada cámara, y rondas de a un minuto.
function casa({ archivo, t = hora(17, 30), entrega = () => true } = {}) {
  const c = { t, estado: { 0: 'bien', 1: 'bien', 4: 'bien' }, grabado: {}, avisos: [], intentos: 0 };
  // estado: 'bien' | 'sin' | 'dvr' | null, o { estado, visto } si lo último bueno que se sabe de la cámara no es de ahora
  const revisor = { revisar: async (ch) => { const x = typeof c.estado[ch] === 'function' ? c.estado[ch]() : c.estado[ch]; return x && x.estado ? x : { estado: x, visto: c.t }; }, ultimaGrabacion: async (ch) => c.grabado[ch] || 0, soltar() {} };
  c.vigia = new Vigia({ camaras: CAMARAS, revisor, archivo, ahora: () => c.t, pausa: 0, ocupado: () => !!c.ocupado, avisar: async (a) => { c.intentos++; if (!entrega(c)) return false; c.avisos.push(a); return true; } });
  c.minutos = async (n) => { for (let i = 0; i < n; i++) { c.t += 60000; await c.vigia.ronda(); } };
  c.caer = (ch, ms = c.t) => { c.estado[ch] = 'sin'; c.grabado[ch] = ms; };
  return c;
}
const temporal = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'esee-prueba-')), 'salud.json');

test('una cámara caída se avisa una sola vez, cuando pasaron 5 minutos', async () => {
  const c = casa(); await c.minutos(2);
  c.caer(0, hora(17, 32, 10));
  await c.minutos(5);                                   // 17:37:00, todavía faltan 10 segundos
  assert.equal(c.avisos.length, 0);
  await c.minutos(1);
  assert.equal(c.avisos.length, 1);
  assert.match(c.avisos[0].titulo, /Cámara 1/);
  assert.match(c.avisos[0].texto, /17:32/);
  await c.minutos(60);
  assert.equal(c.avisos.length, 1);
});

test('si vuelve antes de los 5 minutos no avisa nada', async () => {
  const c = casa(); await c.minutos(1);
  c.caer(0); await c.minutos(4);
  c.estado[0] = 'bien'; await c.minutos(10);
  assert.deepEqual(c.avisos, []);
});

test('cuando vuelve avisa una vez y dice cuánto estuvo sin señal', async () => {
  const c = casa(); await c.minutos(1);
  c.caer(0); await c.minutos(200);
  c.avisos.length = 0;
  c.estado[0] = 'bien'; await c.minutos(10);
  assert.equal(c.avisos.length, 1);
  assert.match(c.avisos[0].titulo, /Cámara 1/);
  assert.match(c.avisos[0].texto, /3 h 2\d min/);
});

test('una cámara que parpadea no manda un aviso atrás de otro', async () => {
  const c = casa(); await c.minutos(1);
  c.caer(0); await c.minutos(10);
  assert.equal(c.avisos.length, 1);
  for (let i = 0; i < 10; i++) { c.estado[0] = 'bien'; await c.minutos(1); c.estado[0] = 'sin'; await c.minutos(3); }
  assert.equal(c.avisos.length, 1);
});

test('una cámara que va y viene, sin estar nunca 5 minutos seguidos caída, no se avisa', async () => {
  const c = casa(); await c.minutos(1);
  for (let i = 0; i < 10; i++) { c.caer(0); await c.minutos(4); c.estado[0] = 'bien'; await c.minutos(1); }
  assert.deepEqual(c.avisos, []);
  c.caer(0); await c.minutos(6);                         // 18:21: ahora sí, y cuenta desde esta caída
  assert.equal(c.avisos.length, 1); assert.match(c.avisos[0].texto, /18:21/);
});

test('las que se caen juntas van en un solo aviso', async () => {
  const c = casa(); await c.minutos(1);
  c.caer(0); c.caer(4); await c.minutos(10);
  assert.equal(c.avisos.length, 1);
  assert.match(c.avisos[0].texto, /Cámara 1/); assert.match(c.avisos[0].texto, /Cámara 5/);
  assert.doesNotMatch(c.avisos[0].texto, /Cámara 2/);
});

test('si el que no responde es el DVR avisa eso, no cámara por cámara', async () => {
  const c = casa(); await c.minutos(1);
  c.estado = { 0: 'dvr', 1: 'dvr', 4: 'dvr' }; await c.minutos(10);
  assert.equal(c.avisos.length, 1);
  assert.match(c.avisos[0].titulo, /DVR/);
  c.estado = { 0: 'bien', 1: 'bien', 4: 'bien' }; await c.minutos(5);
  assert.equal(c.avisos.length, 2);
  assert.match(c.avisos[1].titulo, /DVR/);
});

test('después de un corte de luz les da 5 minutos a las cámaras para volver', async () => {
  const c = casa(); await c.minutos(1);
  c.estado = { 0: 'dvr', 1: 'dvr', 4: 'dvr' }; await c.minutos(90);
  c.avisos.length = 0;
  for (const ch of [0, 1, 4]) { c.estado[ch] = 'sin'; c.grabado[ch] = hora(17, 31); } // última grabación: antes del corte
  await c.minutos(3);
  c.estado = { 0: 'bien', 1: 'bien', 4: 'bien' }; await c.minutos(5);
  assert.deepEqual(c.avisos.filter((a) => /Cámara/.test(a.titulo + a.texto)), []);
});

test('si el servidor recién arranca, también espera 5 minutos', async () => {
  const c = casa(); c.caer(0, hora(9, 0));
  await c.minutos(4); assert.equal(c.avisos.length, 0);
  await c.minutos(3); assert.equal(c.avisos.length, 1);
  assert.match(c.avisos[0].texto, /09:00/);
});

test('un aviso que no se pudo mandar se reintenta hasta que sale', async () => {
  const c = casa({ entrega: (x) => x.hayInternet }); await c.minutos(1);
  c.caer(0); await c.minutos(20);
  assert.equal(c.avisos.length, 0); assert.ok(c.intentos > 5);
  c.hayInternet = true; await c.minutos(3);
  assert.equal(c.avisos.length, 1);
  c.hayInternet = false; c.estado[0] = 'bien'; await c.minutos(5);
  assert.equal(c.avisos.length, 1);
  c.hayInternet = true; await c.minutos(3);
  assert.equal(c.avisos.length, 2);
  assert.match(c.avisos[1].texto, /24 min|25 min/);     // lo que duró la caída, no lo que tardó en salir el aviso
});

test('reiniciar el servidor no repite el aviso ni pierde desde cuándo', async () => {
  const archivo = temporal();
  const a = casa({ archivo }); await a.minutos(1);
  a.caer(0, hora(17, 31)); await a.minutos(10);
  assert.equal(a.avisos.length, 1);
  const b = casa({ archivo, t: a.t }); b.caer(0, 0);     // el DVR ya no guarda grabaciones de esa cámara
  assert.equal(b.vigia.texto(0), 'Sin señal desde las 17:31');
  await b.minutos(20);
  assert.deepEqual(b.avisos, []);
  assert.equal(b.vigia.texto(0), 'Sin señal desde las 17:31');
  b.estado[0] = 'bien'; await b.minutos(3);
  assert.equal(b.avisos.length, 1);
});

test('si volvió y se cayó con el servidor apagado, dice la hora nueva', async () => {
  const archivo = temporal();
  const a = casa({ archivo }); a.caer(0, hora(9, 0)); await a.minutos(10);
  assert.equal(a.avisos.length, 1);
  const b = casa({ archivo, t: hora(22, 0) }); b.caer(0, hora(20, 15)); await b.minutos(1);
  assert.equal(b.vigia.texto(0), 'Sin señal desde las 20:15');
  await b.minutos(10);                                   // es otra caída: se avisa de nuevo, una vez
  assert.equal(b.avisos.length, 1);
  assert.match(b.avisos[0].texto, /20:15/);
});

test('un aviso que ya salió queda guardado antes de mandar el siguiente', async () => {
  const archivo = temporal(); let guardado = null;       // si se corta la luz en el medio, al volver no se repite
  const c = casa({ archivo, entrega: (x) => { if (x.avisos.length === 2) guardado = JSON.parse(fs.readFileSync(archivo, 'utf8')); return true; } });
  await c.minutos(1); c.caer(0); await c.minutos(6);
  c.caer(1); await c.minutos(3); c.estado[0] = 'bien'; await c.minutos(2);
  assert.deepEqual(c.avisos.map((x) => x.titulo), ['Cámara 1 sin señal', 'Cámara 2 sin señal', 'Cámara 1 volvió']);
  assert.equal(guardado.caidas['1'].avisada, true);
});

test('un archivo de estado roto o con cualquier cosa no impide vigilar', async () => {
  for (const roto of ['{"caidas":{"0":', '[]', 'null', '{"caidas":{"0":{"desde":"x"},"1":null,"99":{"desde":5,"vista":5}},"dvr":"no"}']) {
    const archivo = temporal(); fs.writeFileSync(archivo, roto);
    const c = casa({ archivo }); await c.minutos(1);
    c.caer(0); await c.minutos(10);
    assert.equal(c.avisos.length, 1, roto);
    assert.match(c.avisos[0].titulo, /Cámara 1/);
  }
});

test('el cartel dice la hora si fue hoy y la fecha si fue otro día', async () => {
  const c = casa(); await c.minutos(1);
  assert.equal(c.vigia.texto(0), 'Sin señal');           // el video ya avisó, pero la ronda todavía no la revisó
  c.caer(0, hora(1, 5)); c.caer(1, new Date(2026, 11, 10, 2, 44, 20).getTime()); c.caer(4, new Date(2026, 11, 24, 1, 9).getTime());
  c.vigia = null; const d = casa(); d.estado = c.estado; d.grabado = c.grabado; await d.minutos(1);
  assert.equal(d.vigia.texto(0), 'Sin señal desde la 01:05');
  assert.equal(d.vigia.texto(1), 'Sin señal desde el 10/12 a las 02:44');
  assert.equal(d.vigia.texto(4), 'Sin señal desde el 24/12 a la 01:09');
});

test('recién caída, antes de la primera revisión, dice la hora de la última imagen que se vio', async () => {
  const c = casa({ t: hora(17, 33) });
  assert.equal(c.vigia.texto(0), 'Sin señal');
  assert.equal(c.vigia.texto(0, hora(17, 32, 40)), 'Sin señal desde las 17:32');
  c.caer(0, hora(17, 31, 50)); await c.minutos(1);          // después manda lo que averiguó la vigilancia
  assert.equal(c.vigia.texto(0, hora(17, 32, 40)), 'Sin señal desde las 17:31');
});

test('cuenta desde lo último que grabó, no desde que se la dio por buena por esa grabación', async () => {
  const c = casa({ t: hora(17, 32) }), corte = hora(17, 32, 10);
  c.estado[0] = { estado: 'bien', visto: corte }; c.grabado[0] = corte;
  await c.minutos(2);                                   // 17:34: lo último que grabó todavía es reciente
  c.estado[0] = 'sin'; await c.minutos(3);              // 17:37:00, faltan 10 segundos
  assert.equal(c.vigia.texto(0), 'Sin señal desde las 17:32'); assert.equal(c.avisos.length, 0);
  await c.minutos(1); assert.equal(c.avisos.length, 1);
});

test('si se la vio bien después de lo último que grabó, cuenta desde que se la vio', async () => {
  const c = casa({ t: hora(17, 31) }), grabo = hora(17, 31, 20); await c.minutos(1);   // 17:32, alguien la mira y anda
  c.estado[0] = { estado: 'bien', visto: grabo }; await c.minutos(1);                  // ya no la mira nadie: queda lo grabado
  c.caer(0, grabo); await c.minutos(1);
  assert.equal(c.vigia.texto(0), 'Sin señal desde las 17:32');
});

test('con el reloj del DVR adelantado no cuenta desde una hora que todavía no llegó', async () => {
  const c = casa({ t: hora(17, 31) }), futuro = hora(17, 40);
  c.estado[0] = { estado: 'bien', visto: futuro }; await c.minutos(1);
  c.caer(0, futuro); await c.minutos(1);
  assert.equal(c.vigia.texto(0), 'Sin señal desde las 17:33');
});

test('una cámara que solo graba con movimiento cuenta desde la última vez que se la vio bien', async () => {
  const c = casa(); await c.minutos(5);                  // 17:35, última ronda buena
  c.caer(0, hora(12, 0)); await c.minutos(1);
  assert.equal(c.vigia.texto(0), 'Sin señal desde las 17:35');
});

test('sin respuesta clara no cambia nada', async () => {
  const c = casa(); await c.minutos(1);
  c.caer(0); await c.minutos(10);
  c.avisos.length = 0; c.estado[0] = null; await c.minutos(10);
  assert.deepEqual(c.avisos, []);
  assert.match(c.vigia.texto(0), /desde/);
});

test('un error en una revisión no corta la ronda ni tira el servidor', async () => {
  const c = casa(); await c.minutos(1);
  c.estado[0] = () => { throw new Error('se rompió'); }; c.caer(1);
  await c.minutos(10);
  assert.equal(c.avisos.length, 1);
  assert.match(c.avisos[0].titulo, /Cámara 2/);
});

test('mientras se prepara una descarga no se le pide nada al DVR', async () => {
  const c = casa(); let revisadas = 0; c.estado[0] = () => { revisadas++; return 'bien'; };
  c.ocupado = true; await c.minutos(5); assert.equal(revisadas, 0);
  c.ocupado = false; await c.minutos(1); assert.equal(revisadas, 1);
});

test('durante una descarga larga no avisa por una cámara que no pudo volver a mirar', async () => {
  const c = casa(); await c.minutos(1);
  c.caer(0); await c.minutos(2);
  c.ocupado = true; await c.minutos(10); assert.deepEqual(c.avisos, []);
  c.ocupado = false; c.estado[0] = 'bien'; await c.minutos(3); assert.deepEqual(c.avisos, []);
});

test('si la descarga empieza a mitad de una ronda, se frena ahí', async () => {
  const c = casa(), revisadas = [];
  for (const ch of [0, 1, 4]) c.estado[ch] = () => { revisadas.push(ch); if (ch === 0) c.ocupado = true; return 'bien'; };
  await c.minutos(1); assert.deepEqual(revisadas, [0]);
});

// ---------- Contra el DVR de mentira ----------
const ver = async (r, ch) => (await r.revisar(ch)).estado;
async function conDvr(fn, { espera = 700, enVivo } = {}) {
  const dvr = await new DvrFalso([0, 1]).abrir();
  const revisor = new Revisor({ cfg: { host: '127.0.0.1', port: dvr.puerto, user: 'x', password: 'x' }, espera, enVivo });
  try { await fn(dvr, revisor); } finally { revisor.soltar(); await dvr.cerrar(); }
}

test('si la cámara está grabando, está bien y no hace falta pedir video', () => conDvr(async (dvr, r) => {
  assert.equal(await ver(r, 0), 'bien');
  assert.deepEqual(dvr.pedidosDeVideo, []);
}));

test('dice de cuándo es lo último bueno que sabe de la cámara', () => conDvr(async (dvr, r) => {
  const corte = Date.now() - 100000; dvr.caer(0, { cuando: corte });
  const x = await r.revisar(0);                         // grabó hasta hace menos de dos minutos y medio: todavía cuenta como bien
  assert.equal(x.estado, 'bien'); assert.ok(Math.abs(x.visto - corte) <= 1000, String(x.visto - corte));
}));

test('si no está grabando pero da imagen, está bien; solo se le pide video a esa', () => conDvr(async (dvr, r) => {
  dvr.camaras.get(0).grabado = Date.now() - 3600000;
  assert.equal(await ver(r, 0), 'bien');
  assert.deepEqual([...new Set(dvr.pedidosDeVideo.map((x) => x.ch))], [0]);
}, { espera: 4000 }));

test('si no graba y el DVR manda la placa, está sin señal', () => conDvr(async (dvr, r) => {
  dvr.caer(0, { cuando: Date.now() - 200000 });         // grabó hasta hace poco más de tres minutos
  assert.equal(await ver(r, 0), 'sin');
  assert.equal(await ver(r, 1), 'bien');
}));

test('una cámara colgada, de la que el DVR solo manda lo que tenía guardado, está sin señal', () => conDvr(async (dvr, r) => {
  dvr.colgar(0, { cuando: Date.now() - 200000 });
  assert.equal(await ver(r, 0), 'sin');
}, { espera: 1500 }));

test('una cámara colgada no pasa por buena aunque el DVR se frene en la mitad de lo que tenía guardado', () => conDvr(async (dvr, r) => {
  dvr.colgar(0, { cuando: Date.now() - 200000 }); dvr.tropezon = 1300;
  assert.equal(await ver(r, 0), 'sin');
}, { espera: 3000 }));

test('si alguien la está mirando no se molesta al DVR', () => conDvr(async (dvr, r) => {
  assert.equal(await ver(r, 0), 'bien'); assert.equal(await ver(r, 1), 'sin');
  assert.equal(dvr.conexiones, 0);
}, { enVivo: (ch) => (ch === 0 ? 'bien' : 'sin') }));

test('un DVR que acepta la conexión pero no contesta cuenta como que no responde', () => conDvr(async (dvr, r) => {
  dvr.mudo = true; const t = Date.now();
  assert.equal(await ver(r, 0), 'dvr');
  assert.ok(Date.now() - t < 4000);
  const conexiones = dvr.conexiones;
  assert.equal(await ver(r, 1), 'dvr');                // con las demás no insiste en la misma ronda
  assert.equal(dvr.conexiones, conexiones);
  dvr.mudo = false; r.soltar();
  assert.equal(await ver(r, 0), 'bien');               // y en la siguiente prueba de nuevo
}));

test('si la búsqueda contesta pero el video no abre, no alcanza para dar por caído al DVR', () => conDvr(async (dvr, r) => {
  dvr.caer(0, { cuando: Date.now() - 200000 }); r._pedirImagen = async () => 'dvr';
  assert.equal(await ver(r, 0), null);
  assert.equal(await ver(r, 1), 'bien');               // sigue con las demás
}));

test('un DVR apagado cuenta como que no responde', () => conDvr(async (dvr, r) => {
  const puerto = dvr.puerto; await dvr.cerrar();
  assert.equal(await ver(r, 0), 'dvr');
  await dvr.abrir(puerto); r.soltar();
  assert.equal(await ver(r, 0), 'bien');
}));

test('si empieza una descarga mientras busca hasta cuándo grabó, deja de preguntar', () => conDvr(async (dvr) => {
  dvr.camaras.get(0).grabado = Date.now() - 10 * 86400000; let van = 0;
  const r = new Revisor({ cfg: { host: '127.0.0.1', port: dvr.puerto, user: 'x', password: 'x' }, ocupado: () => van >= 3 }), buscar = r._buscar; r._buscar = function (...x) { van++; return buscar.apply(this, x); };
  await assert.rejects(r.ultimaGrabacion(0), /descarga/); assert.equal(van, 3); r.soltar();
}));

test('encuentra hasta cuándo grabó, aunque haya sido hace días', () => conDvr(async (dvr, r) => {
  const hace = (d) => Math.floor((Date.now() - d * 86400000) / 1000) * 1000;
  dvr.caer(0, { cuando: hace(0.01) }); assert.equal(await r.ultimaGrabacion(0), hace(0.01));
  dvr.caer(0, { cuando: hace(6.3) }); assert.equal(await r.ultimaGrabacion(0), hace(6.3));
  dvr.caer(0, { cuando: hace(40) }); assert.equal(await r.ultimaGrabacion(0), 0);
}));
