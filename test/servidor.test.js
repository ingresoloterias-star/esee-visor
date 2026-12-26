'use strict';
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto'), fs = require('fs'), net = require('net'), path = require('path');
const { levantar, hasta, espera } = require('./servidor-de-prueba');

const DIA = 86400000;
const celular = () => { const ec = crypto.createECDH('prime256v1'); ec.generateKeys(); return { endpoint: 'https://web.push.apple.com/' + crypto.randomBytes(9).toString('hex'), keys: { p256dh: ec.getPublicKey('base64url'), auth: crypto.randomBytes(16).toString('base64url') }, origen: 'https://casa.ejemplo.ts.net', nombre: 'iPhone' }; };

// Canales: 0 anda siempre · 1 se cae y vuelve · 2 está caída hace tres días · 4 se cae avisando · 5 se traba el video · 6 se cuelga · 7 le cambian la hora
// 8 está colgada desde hace tres días
describe('el visor contra un DVR de mentira', { concurrency: true }, () => {
  let v; const caida = Date.now() - 3 * DIA, anotado = celular();
  before(async () => {
    v = await levantar([0, 1, 2, 4, 5, 6, 7, 8], (dvr, carpeta) => {
      dvr.caer(2, { cuando: caida }); dvr.colgar(8, { cuando: caida });
      // la vigilancia ya la venía viendo caída hace diez minutos y todavía no había podido avisar
      fs.writeFileSync(path.join(carpeta, 'salud.json'), JSON.stringify({ caidas: { 2: { desde: caida, vista: Date.now() - 600000, avisada: false }, 8: { desde: caida, vista: caida, avisada: true } }, dvr: null }));
    });
    assert.equal((await v.api('/api/avisos/alta', anotado)).status, 200);
  });
  after(() => v.cerrar());

  test('la pantalla sabe enseguida cómo está todo, y se lo repiten aunque no haya imagen', async () => {
    const p = await v.mirar('2:1');
    await hasta('el primer dato', () => p.primero, 1000);
    assert.deepEqual([p.primero.tipo, p.primero.tag], [9, 255]);
    await espera(5300);
    assert.ok(p.estados >= 3, `llegaron ${p.estados}`); assert.equal(p.estado.dvr, 1);
    p.cerrar();
  });

  test('da la señal de cada cámara, solo a quien entró con el PIN', async () => {
    assert.equal((await v.api('/api/senal', undefined, false)).status, 401);
    v.dvr.camaras.get(0).nivel = 27;
    const r = await v.api('/api/senal'), s = await r.json();
    assert.equal(r.status, 200); assert.equal(s['0'], 27); assert.equal(s['7'], 40); assert.equal(s['2'], 0);
  });

  test('una cámara sin señal dice desde cuándo, y la placa negra del DVR no pasa por imagen', async () => {
    const p = await v.mirar('0:1,2:1'), d = new Date(caida);
    await hasta('el cartel', () => p.estado && p.estado.sin['1'], 4000);
    assert.match(p.estado.sin['1'], new RegExp(`^Sin señal desde el ${d.getDate()}/${d.getMonth() + 1} a las? \\d\\d:\\d\\d$`));
    await espera(2000);
    assert.equal(p.cuadros['1'], undefined); assert.equal(p.formatos['1'], undefined);
    assert.equal(p.estado.sin['0'], undefined); assert.ok(p.cuadros['0'].n > 20);
    const info = await (await v.api('/api/info')).json();
    assert.match(info.cameras.find((c) => c.channel === 2).sinSenal, /^Sin señal desde/); assert.equal(info.cameras.find((c) => c.channel === 0).sinSenal, '');
    p.cerrar();
  });

  test('si se cae mientras la miran lo dice, no afecta a las otras, y cuando vuelve sigue sola', async () => {
    const p = await v.mirar('0:1,1:1');
    await hasta('imagen de las dos', () => p.cuadros['0'] && p.cuadros['1'], 3000);
    v.dvr.caer(1);                                          // se queda callada: el DVR no dice nada
    await hasta('que diga que no hay señal', () => p.estado.sin['1'], 8000);
    assert.match(p.estado.sin['1'], /^Sin señal desde las? \d\d:\d\d$/);
    const tarde = await v.mirar('1:1'); await espera(1500);  // quien entra ahora no tiene que ver la imagen vieja
    assert.equal(tarde.cuadros['0'], undefined); assert.ok(tarde.estado.sin['0']); tarde.cerrar();
    const n = p.cuadros['1'].n; v.dvr.volver(1);
    await hasta('que vuelva la imagen', () => p.cuadros['1'].n > n + 20, 9000);
    await hasta('que se vaya el cartel', () => !p.estado.sin['1'], 3000);
    assert.ok(p.cuadros['1'].claveAlVolver, 'tiene que retomar en un cuadro completo');
    assert.ok(p.cuadros['0'].pausa < 1000, `la otra se cortó ${p.cuadros['0'].pausa} ms`);
    assert.ok(!p.cortada); p.cerrar();
  });

  test('un video trabado se pide de nuevo y sigue, y a quien entra mientras tanto no se le muestra lo viejo', async () => {
    const p = await v.mirar('5:1');
    await hasta('imagen', () => p.cuadros['0'] && p.cuadros['0'].n > 5, 3000);
    v.dvr.trabar(5); await espera(1500);
    const nuevo = await v.mirar('5:1'); await espera(400);
    assert.ok(nuevo.formatos['0']); assert.equal(nuevo.cuadros['0'], undefined);
    const n = p.cuadros['0'].n;
    await hasta('que siga', () => p.cuadros['0'].n > n + 20 && nuevo.cuadros['0'] && nuevo.cuadros['0'].n > 15, 6000);
    assert.ok(p.cuadros['0'].claveAlVolver, 'tiene que retomar en un cuadro completo'); assert.equal(p.formatos['0'], 1);
    assert.equal(p.estado.sin['0'], undefined); p.cerrar(); nuevo.cerrar();
  });

  test('lo viejo que manda el DVR de una cámara colgada no pasa por imagen nueva', async () => {
    const p = await v.mirar('6:1');
    await hasta('imagen', () => p.cuadros['0'] && p.cuadros['0'].n > 5, 3000);
    v.dvr.colgar(6); await espera(60); const n = p.cuadros['0'].n;
    await espera(4000);                                     // primero repite el último cuadro; cuando el visor la pide de nuevo, manda lo guardado
    assert.equal(p.cuadros['0'].n, n);
    v.dvr.volver(6); await hasta('que siga', () => p.cuadros['0'].n > n + 20, 6000); p.cerrar();
  });

  test('una cámara colgada no pasa por buena cuando alguien la abre', async () => {
    const p = await v.mirar('8:1');
    await hasta('lo que el DVR tenía guardado', () => p.cuadros['0'] && p.cuadros['0'].n > 10, 3000);
    for (let i = 0; i < 20; i++) { assert.match((await (await v.api('/api/info')).json()).cameras.find((c) => c.channel === 8).sinSenal, /^Sin señal desde el/); await espera(100); }
    p.cerrar();
  });

  test('si le atrasan la hora al DVR la imagen sigue', async () => {
    const p = await v.mirar('7:1');
    await hasta('imagen', () => p.cuadros['0'] && p.cuadros['0'].n > 20, 3000);
    for (const atraso of [15000, 3600000]) {
      v.dvr.camaras.get(7).reloj -= atraso; const n = p.cuadros['0'].n; await espera(1500);
      assert.ok(p.cuadros['0'].n > n + 12, `llegaron ${p.cuadros['0'].n - n}`); assert.ok(p.cuadros['0'].pausa < 1000);
    }
    p.cerrar();
  });

  test('si el DVR avisa que se cayó, el cartel sale enseguida', async () => {
    const p = await v.mirar('4:1');
    await hasta('imagen', () => p.cuadros['0'], 3000);
    v.dvr.caer(4, { avisa: true });
    await hasta('el cartel', () => p.estado.sin['0'], 4000); p.cerrar();
  });

  test('a los que se anotaron les llega el aviso de la cámara caída, una sola vez', async () => {
    await hasta('el aviso', () => v.cartas.includes(anotado.endpoint), 12000);
    await espera(1000);
    assert.equal(v.cartas.filter((x) => x === anotado.endpoint).length, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(v.carpeta, 'salud.json'), 'utf8')).caidas['2'].avisada, true);
  });

  test('una dirección imposible se rechaza, y el servidor sigue', async () => {
    for (const x of ['//', '///', 'http://[']) {
      const dice = await new Promise((ok) => { const s = net.connect(new URL(v.base).port, '127.0.0.1', () => s.write(`GET ${x} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`)); let t = ''; s.on('data', (d) => { t += d; }); s.on('close', () => ok(t)); s.on('error', () => ok(t)); });
      assert.match(dice, /^HTTP\/1\.1 400 /, x);
    }
    assert.equal((await v.api('/api/info')).status, 200);
  });

  test('para anotarse hay que haber entrado, y las direcciones raras se rechazan', async () => {
    const nuevo = celular();
    for (const r of ['/api/avisos/alta', '/api/avisos/baja', '/api/avisos/prueba']) assert.equal((await v.api(r, nuevo, false)).status, 401, r);
    assert.equal((await v.api('/api/avisos', undefined, false)).status, 401);
    assert.equal(Buffer.from((await (await v.api('/api/avisos')).json()).clave, 'base64url').length, 65);
    assert.equal((await v.api('/api/avisos/alta', { ...nuevo, endpoint: 'https://10.0.0.5/x' })).status, 400);
    assert.equal((await v.api('/api/avisos/alta', null)).status, 400);
    assert.equal((await v.api('/api/avisos/prueba', nuevo)).status, 404);   // sin anotarse no se le manda nada
    assert.equal(v.cartas.includes(nuevo.endpoint), false);
  });

  test('un celular se anota, prueba y se da de baja', async () => {
    const nuevo = celular();
    assert.equal((await v.api('/api/avisos/alta', nuevo)).status, 200);
    assert.equal((await v.api('/api/avisos/prueba', { endpoint: nuevo.endpoint })).status, 200);
    assert.equal(v.cartas.filter((x) => x === nuevo.endpoint).length, 1);
    assert.equal((await v.api('/api/avisos/baja', { endpoint: nuevo.endpoint })).status, 200);
    assert.equal((await v.api('/api/avisos/prueba', { endpoint: nuevo.endpoint })).status, 404);
  });

  test('el código que muestra los avisos se baja sin sesión; lo demás sigue cerrado', async () => {
    const r = await v.api('/sw.js', undefined, false);
    assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /javascript/);
    for (const x of ['/api/info', '/live?s=0:1', '/avisos.json', '/salud.json', '/../avisos.json', '/lib/push.js']) assert.equal((await v.api(x, undefined, false)).status, 401, x);
    for (const x of ['/avisos.json', '/salud.json', '/../avisos.json']) assert.equal((await v.api(x)).status, 404, x);   // ni con sesión
  });
});
