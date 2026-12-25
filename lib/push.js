// Avisos al celular (Web Push), sin dependencias. El servidor tiene su propia clave (VAPID, RFC 8292), cifra cada
// mensaje para el celular que lo va a recibir (RFC 8291: ni Apple ni Google pueden leerlo) y se lo deja al servicio
// de notificaciones de ese navegador, que lo entrega aunque la página esté cerrada.
'use strict';
const crypto = require('crypto');
const fs = require('fs');

// Únicos destinos posibles: la dirección la manda el navegador, y el servidor no tiene que poder pedir cualquier cosa
const SERVICIOS = [/(^|\.)push\.apple\.com$/, /^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
const CONTACTO = 'mailto:webpush@example.com';   // la norma pide un contacto; va uno genérico para no mandar datos de nadie
const MAX = 20;                                  // celulares anotados
const b64 = (x) => Buffer.from(x, 'base64url');
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

// Mensaje cifrado con formato aes128gcm. `sal` y `privada` solo se fijan en las pruebas.
function cifrar(texto, { p256dh, auth }, { sal = crypto.randomBytes(16), privada = null } = {}) {
  const suya = b64(p256dh), ec = crypto.createECDH('prime256v1');
  if (privada) ec.setPrivateKey(privada); else ec.generateKeys();
  const mia = ec.getPublicKey(), hkdf = (ikm, s, info, n) => Buffer.from(crypto.hkdfSync('sha256', ikm, s, info, n));
  const ikm = hkdf(ec.computeSecret(suya), b64(auth), Buffer.concat([Buffer.from('WebPush: info\0'), suya, mia]), 32);
  const c = crypto.createCipheriv('aes-128-gcm', hkdf(ikm, sal, 'Content-Encoding: aes128gcm\0', 16), hkdf(ikm, sal, 'Content-Encoding: nonce\0', 12));
  const cifrado = Buffer.concat([c.update(Buffer.concat([Buffer.from(texto), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const cabeza = Buffer.alloc(21); sal.copy(cabeza); cabeza.writeUInt32BE(4096, 16); cabeza[20] = mia.length;
  return Buffer.concat([cabeza, mia, cifrado]);
}

// Revisa lo que mandó el navegador y se queda solo con lo que hace falta; si algo no sirve, tira un error
function validar(q) {
  const { endpoint, p256dh, auth } = { ...(q || {}), ...((q && q.keys) || {}) };
  if (typeof endpoint !== 'string' || endpoint.length > 1000) throw new Error('dirección de avisos inválida');
  const u = new URL(endpoint);
  if (u.protocol !== 'https:' || u.port || u.username || u.password || !SERVICIOS.some((r) => r.test(u.hostname))) throw new Error('servicio de avisos desconocido');
  if (typeof p256dh !== 'string' || typeof auth !== 'string' || b64(p256dh).length !== 65 || b64(auth).length !== 16) throw new Error('claves inválidas');
  cifrar('', { p256dh, auth });   // si la clave no es un punto de la curva, falla acá y no al avisar
  let origen = ''; try { const o = new URL(q.origen); if (o.protocol === 'https:') origen = o.origin; } catch { /* se abre la raíz */ }
  return { endpoint, p256dh, auth, origen, nombre: String(q.nombre || 'dispositivo').slice(0, 60) };
}

class Avisos {
  constructor({ archivo, fetch = globalThis.fetch, log = () => {}, ahora = Date.now, reintentos = [3000, 15000] }) {
    Object.assign(this, { archivo, fetch, log, ahora, reintentos, celulares: [] });
    let j = null; try { j = JSON.parse(fs.readFileSync(archivo, 'utf8')); } catch { /* todavía no hay */ }
    try { this.privada = crypto.createPrivateKey({ key: j.clave, format: 'jwk' }); } catch { this.privada = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey; }
    this.jwk = this.privada.export({ format: 'jwk' });
    for (const c of (j && Array.isArray(j.celulares) ? j.celulares : [])) { try { this.celulares.push(validar(c)); } catch { /* entrada rota */ } }
    if (!j || !j.clave || j.clave.d !== this.jwk.d) this._guardar();
  }

  get clave() { return Buffer.concat([Buffer.from([4]), b64(this.jwk.x), b64(this.jwk.y)]).toString('base64url'); }
  get cantidad() { return this.celulares.length; }
  tiene(endpoint) { return this.celulares.some((c) => c.endpoint === endpoint); }

  alta(q) {
    const c = validar(q), ya = this.celulares.find((x) => x.endpoint === c.endpoint);
    if (ya && JSON.stringify(ya) === JSON.stringify(c)) return;
    this.celulares = this.celulares.filter((x) => x !== ya).concat([c]).slice(-MAX);
    this._guardar();
  }
  baja(endpoint) {
    if (!this.tiene(endpoint)) return;
    this.celulares = this.celulares.filter((c) => c.endpoint !== endpoint); this._guardar();
  }

  // Manda a todos (o a uno solo) y devuelve a cuántos les llegó. Si a uno no le sale por algo pasajero se insiste un par de veces:
  // con que a otro le llegue, el aviso se da por mandado y ese se quedaría sin enterarse. Con uno solo no: hay alguien esperando.
  async enviar({ titulo, texto }, solo = null) {
    const r = await Promise.all(this.celulares.filter((c) => !solo || c.endpoint === solo).map(async (c) => {
      let llego = await this._uno(c, titulo, texto);
      for (const ms of solo ? [] : this.reintentos) { if (llego !== null) break; await espera(ms); llego = await this._uno(c, titulo, texto); }
      return llego;
    }));
    return r.filter(Boolean).length;
  }

  // true: lo recibió el servicio · false: lo rechazó · null: no salió, pero más tarde puede salir
  async _uno(c, titulo, texto) {
    try {
      // Este formato (web_push: 8030) lo muestra solo el iPhone desde iOS 18.4; en el resto lo muestra public/sw.js
      const mensaje = JSON.stringify({ web_push: 8030, notification: { title: titulo, body: texto, lang: 'es-AR', navigate: c.origen + '/' } });
      const pedir = this.fetch, r = await pedir(c.endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000), body: cifrar(mensaje, c),
        headers: { Authorization: this._firma(new URL(c.endpoint).origin), TTL: '86400', Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream' } });
      const motivo = (await r.text()).slice(0, 200);
      if (r.ok) return true;
      this.log(`aviso a ${c.nombre}: el servicio respondió ${r.status} ${motivo}`);
      if (r.status === 404 || r.status === 410) this.baja(c.endpoint);   // desinstaló la app o apagó los avisos
      return r.status === 429 || r.status >= 500 ? null : false;
    } catch (e) { this.log(`aviso a ${c.nombre}: ${(e.cause && e.cause.code) || e.message}`); return null; }
  }

  _firma(destino) {
    const parte = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const datos = parte({ typ: 'JWT', alg: 'ES256' }) + '.' + parte({ aud: destino, exp: Math.floor(this.ahora() / 1000) + 12 * 3600, sub: CONTACTO });
    return `vapid t=${datos}.${crypto.sign('sha256', Buffer.from(datos), { key: this.privada, dsaEncoding: 'ieee-p1363' }).toString('base64url')}, k=${this.clave}`;
  }

  // Primero en un archivo aparte: si se corta la luz a mitad de camino, no se pierde la clave (y con ella todos los celulares)
  _guardar() {
    const s = JSON.stringify({ clave: this.jwk, celulares: this.celulares }, null, 2) + '\n';
    try { fs.writeFileSync(this.archivo + '.tmp', s); fs.renameSync(this.archivo + '.tmp', this.archivo); } catch (e) { this.log('no pude guardar los avisos:', e.message); }
  }
}

module.exports = { Avisos, cifrar };
