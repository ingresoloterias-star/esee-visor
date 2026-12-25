'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto'), fs = require('fs'), os = require('os'), path = require('path');
const { Avisos, cifrar } = require('../lib/push');

const b64 = (s) => Buffer.from(s, 'base64url');
const temporal = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'esee-prueba-')), 'avisos.json');

// Un celular de mentira: tiene sus claves y sabe abrir lo que le llega (cuenta aparte, no usa el código que se prueba)
function celular(endpoint = 'https://web.push.apple.com/' + crypto.randomBytes(12).toString('hex')) {
  const ec = crypto.createECDH('prime256v1'); ec.generateKeys();
  const auth = crypto.randomBytes(16);
  return {
    alta: { endpoint, keys: { p256dh: ec.getPublicKey('base64url'), auth: auth.toString('base64url') }, origen: 'https://casa.ejemplo.ts.net', nombre: 'iPhone' },
    abrir(cuerpo) {
      const sal = cuerpo.subarray(0, 16), largo = cuerpo[20], servidor = cuerpo.subarray(21, 21 + largo), cifrado = cuerpo.subarray(21 + largo);
      const hmac = (k, ...d) => crypto.createHmac('sha256', k).update(Buffer.concat(d.map((x) => Buffer.from(x)))).digest();
      const prkClave = hmac(auth, ec.computeSecret(servidor)), ikm = hmac(prkClave, 'WebPush: info\0', ec.getPublicKey(), servidor, [1]);
      const prk = hmac(sal, ikm), clave = hmac(prk, 'Content-Encoding: aes128gcm\0', [1]).subarray(0, 16), nonce = hmac(prk, 'Content-Encoding: nonce\0', [1]).subarray(0, 12);
      const d = crypto.createDecipheriv('aes-128-gcm', clave, nonce); d.setAuthTag(cifrado.subarray(-16));
      const claro = Buffer.concat([d.update(cifrado.subarray(0, -16)), d.final()]);
      assert.equal(claro[claro.length - 1], 2);            // marca de último registro
      return JSON.parse(claro.subarray(0, -1).toString('utf8'));
    },
  };
}
// El servicio de notificaciones (Apple, Google…): anota lo que recibe y contesta lo que se le diga
function correo(respuesta = () => 201) {
  const c = { cartas: [] };
  c.fetch = async (url, o) => { c.cartas.push({ url, ...o }); const r = respuesta(url, c.cartas.length); if (r instanceof Error) throw r; return new Response(r === 201 ? null : 'motivo', { status: r }); };
  return c;
}

test('cifra igual que el ejemplo oficial (RFC 8291, sección 5)', () => {
  const claves = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
  const cuerpo = cifrar('When I grow up, I want to be a watermelon', claves, { sal: b64('DGv6ra1nlYgDCS1FRnbzlw'), privada: b64('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw') });
  assert.equal(cuerpo.toString('base64url'), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('el aviso llega cifrado, y el celular lo abre y lee título y texto', async () => {
  const c = correo(), a = new Avisos({ archivo: temporal(), fetch: c.fetch }), cel = celular(); a.alta(cel.alta);
  assert.equal(await a.enviar({ titulo: 'Cámara 1 sin señal', texto: 'Desde las 02:44.' }), 1);
  const [carta] = c.cartas;
  assert.equal(carta.url, cel.alta.endpoint); assert.equal(carta.method, 'POST');
  assert.equal(carta.headers['Content-Encoding'], 'aes128gcm');
  assert.ok(Number(carta.headers.TTL) >= 3600);           // si el celular está apagado, que lo espere
  assert.ok(!Buffer.from(carta.body).includes('Cámara'));
  const m = cel.abrir(Buffer.from(carta.body));
  assert.equal(m.web_push, 8030);                          // formato que el iPhone muestra aunque no corra el código de la página
  assert.equal(m.notification.title, 'Cámara 1 sin señal'); assert.equal(m.notification.body, 'Desde las 02:44.');
  assert.equal(m.notification.navigate, 'https://casa.ejemplo.ts.net/');
});

test('cada pedido va firmado con la clave que el celular aceptó, para ese destino y por un rato', async () => {
  const c = correo(), t = Date.UTC(2026, 11, 25, 20), a = new Avisos({ archivo: temporal(), fetch: c.fetch, ahora: () => t }); a.alta(celular().alta);
  await a.enviar({ titulo: 'x', texto: 'y' });
  const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(c.cartas[0].headers.Authorization);
  assert.ok(m); assert.equal(m[4], a.clave);
  const p = b64(a.clave); assert.equal(p.length, 65); assert.equal(p[0], 4);
  const publica = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: p.subarray(1, 33).toString('base64url'), y: p.subarray(33).toString('base64url') } });
  assert.ok(crypto.verify('sha256', Buffer.from(m[1] + '.' + m[2]), { key: publica, dsaEncoding: 'ieee-p1363' }, b64(m[3])));
  assert.equal(JSON.parse(b64(m[1])).alg, 'ES256');
  const datos = JSON.parse(b64(m[2]));
  assert.equal(datos.aud, 'https://web.push.apple.com');
  assert.ok(datos.exp > t / 1000 && datos.exp <= t / 1000 + 86400);
  assert.match(datos.sub, /^(mailto:|https:)/);
});

test('solo acepta direcciones de los servicios de notificaciones', () => {
  const a = new Avisos({ archivo: temporal(), fetch: correo().fetch });
  const con = (endpoint) => ({ ...celular().alta, endpoint });
  for (const buena of ['https://web.push.apple.com/abc', 'https://fcm.googleapis.com/fcm/send/abc', 'https://updates.push.services.mozilla.com/wpush/v2/abc', 'https://wns2-by3p.notify.windows.com/w/?token=abc']) a.alta(con(buena));
  assert.equal(a.cantidad, 4);
  for (const mala of ['http://web.push.apple.com/abc', 'https://10.0.0.5/abc', 'https://localhost/abc', 'https://web.push.apple.com.otro.com/abc', 'https://otro.com/web.push.apple.com', 'https://web.push.apple.com:8443/abc', 'https://x:y@web.push.apple.com/abc', 'https://notify.windows.com.ar/x', 'file:///c:/x', 'hola', '', null, undefined, 5, {}]) assert.throws(() => a.alta(con(mala)), String(mala));
  assert.equal(a.cantidad, 4);
});

test('rechaza claves que no sirven, sin tirar el servidor', () => {
  const a = new Avisos({ archivo: temporal(), fetch: correo().fetch }), ok = celular().alta;
  const fuera = Buffer.concat([Buffer.from([4]), crypto.randomBytes(64)]).toString('base64url'); // largo justo, pero no es un punto de la curva
  for (const mala of [null, undefined, 'x', {}, { ...ok, keys: undefined }, { ...ok, keys: { ...ok.keys, p256dh: 'AAAA' } }, { ...ok, keys: { ...ok.keys, p256dh: fuera } }, { ...ok, keys: { ...ok.keys, auth: 'AAAA' } }, { ...ok, keys: { p256dh: 5, auth: {} } }]) assert.throws(() => a.alta(mala));
  assert.equal(a.cantidad, 0);
});

test('si la página manda un origen raro, el aviso abre la raíz igual', async () => {
  for (const origen of ['javascript:alert(1)', 'http://otro.com', '', undefined, 7]) {
    const c = correo(), a = new Avisos({ archivo: temporal(), fetch: c.fetch }), cel = celular(); a.alta({ ...cel.alta, origen });
    await a.enviar({ titulo: 'x', texto: 'y' });
    assert.equal(cel.abrir(Buffer.from(c.cartas[0].body)).notification.navigate, '/', String(origen));
  }
});

test('el mismo celular se anota una sola vez y se puede dar de baja', async () => {
  const c = correo(), a = new Avisos({ archivo: temporal(), fetch: c.fetch }), cel = celular();
  a.alta(cel.alta); a.alta(cel.alta); assert.equal(a.cantidad, 1); assert.ok(a.tiene(cel.alta.endpoint));
  a.baja(cel.alta.endpoint); assert.equal(a.cantidad, 0); assert.ok(!a.tiene(cel.alta.endpoint));
  assert.equal(await a.enviar({ titulo: 'x', texto: 'y' }), 0); assert.equal(c.cartas.length, 0);
});

test('un celular que ya no existe se borra solo; los demás reciben igual', async () => {
  const viejo = celular(), roto = celular(), sano = celular(), archivo = temporal();
  const c = correo((url) => (url === viejo.alta.endpoint ? 410 : url === roto.alta.endpoint ? 500 : 201)), a = new Avisos({ archivo, fetch: c.fetch, reintentos: [5, 5] });
  for (const x of [viejo, roto, sano]) a.alta(x.alta);
  assert.equal(await a.enviar({ titulo: 'x', texto: 'y' }), 1);
  assert.deepEqual([viejo, roto, sano].map((x) => a.tiene(x.alta.endpoint)), [false, true, true]); // el 500 es pasajero
  assert.ok(!new Avisos({ archivo, fetch: c.fetch }).tiene(viejo.alta.endpoint));
});

test('si a uno no le sale por algo pasajero se insiste, sin mandarle dos veces a los demás', async () => {
  for (const falla of [500, 429, new TypeError('fetch failed')]) {
    const flojo = celular(), sano = celular(); let van = 0;
    const c = correo((url) => (url === flojo.alta.endpoint && ++van < 3 ? falla : 201)), a = new Avisos({ archivo: temporal(), fetch: c.fetch, reintentos: [5, 5] }); a.alta(flojo.alta); a.alta(sano.alta);
    assert.equal(await a.enviar({ titulo: 'x', texto: 'y' }), 2, String(falla));
    assert.deepEqual([flojo, sano].map((x) => c.cartas.filter((y) => y.url === x.alta.endpoint).length), [3, 1]);
  }
});

test('si el servicio rechaza el aviso no se insiste', async () => {
  for (const no of [400, 403, 404, 410, 413]) {
    const c = correo(() => no), a = new Avisos({ archivo: temporal(), fetch: c.fetch, reintentos: [5, 5] }); a.alta(celular().alta);
    assert.equal(await a.enviar({ titulo: 'x', texto: 'y' }), 0); assert.equal(c.cartas.length, 1, String(no));
  }
});

test('la prueba que se pide desde la pantalla contesta enseguida, sin insistir', async () => {
  const c = correo(() => 500), a = new Avisos({ archivo: temporal(), fetch: c.fetch }), cel = celular(); a.alta(cel.alta);
  const t0 = Date.now(); assert.equal(await a.enviar({ titulo: 'x', texto: 'y' }, cel.alta.endpoint), 0);
  assert.equal(c.cartas.length, 1); assert.ok(Date.now() - t0 < 1000);
});

test('sin internet no tira el servidor: dice que no le llegó a nadie', async () => {
  const c = correo(() => new TypeError('fetch failed')), a = new Avisos({ archivo: temporal(), fetch: c.fetch, reintentos: [5, 5] }), cel = celular(); a.alta(cel.alta);
  assert.equal(await a.enviar({ titulo: 'x', texto: 'y' }), 0);
  assert.ok(a.tiene(cel.alta.endpoint));
});

test('se puede mandar a un solo celular', async () => {
  const c = correo(), a = new Avisos({ archivo: temporal(), fetch: c.fetch }), uno = celular(), otro = celular(); a.alta(uno.alta); a.alta(otro.alta);
  assert.equal(await a.enviar({ titulo: 'Prueba', texto: 'y' }, otro.alta.endpoint), 1);
  assert.deepEqual(c.cartas.map((x) => x.url), [otro.alta.endpoint]);
});

test('reiniciar conserva la clave y los celulares anotados', async () => {
  const archivo = temporal(), cel = celular(), a = new Avisos({ archivo, fetch: correo().fetch }); a.alta(cel.alta);
  const c = correo(), b = new Avisos({ archivo, fetch: c.fetch });
  assert.equal(b.clave, a.clave);
  assert.equal(await b.enviar({ titulo: 'x', texto: 'y' }), 1);
  assert.equal(cel.abrir(Buffer.from(c.cartas[0].body)).notification.title, 'x');
});

test('un archivo roto arranca de cero en vez de impedir que ande el visor', () => {
  for (const roto of ['', '{', '[]', 'null', '{"clave":{"kty":"EC"},"celulares":[null,{"endpoint":"https://otro.com/x"}]}', '{"clave":5,"celulares":{}}']) {
    const archivo = temporal(); fs.writeFileSync(archivo, roto);
    const a = new Avisos({ archivo, fetch: correo().fetch });
    assert.equal(b64(a.clave).length, 65, roto); assert.equal(a.cantidad, 0, roto);
    a.alta(celular().alta); assert.equal(new Avisos({ archivo, fetch: correo().fetch }).cantidad, 1);
  }
});

test('no junta celulares sin límite: queda el más nuevo', () => {
  const a = new Avisos({ archivo: temporal(), fetch: correo().fetch }), todos = Array.from({ length: 40 }, () => celular());
  for (const x of todos) a.alta(x.alta);
  assert.ok(a.cantidad <= 20); assert.ok(a.tiene(todos[39].alta.endpoint)); assert.ok(!a.tiene(todos[0].alta.endpoint));
});
