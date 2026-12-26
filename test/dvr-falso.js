// DVR de mentira para las pruebas: habla lo justo del protocolo kp2p (WebSocket, entrada, video en vivo e índice de
// grabaciones, y bajarlas) y deja provocar lo que en el de verdad no se puede: una cámara que se cae, un DVR que no contesta.
// Lo que se midió en el DVR real está imitado tal cual:
// - la placa de "sin señal" son 6 cuadros con hora 0 y después nada;
// - al abrir una cámara manda de una lo último que tenía guardado (de 10 a 30 cuadros, hasta 2,4 s) y después sigue en vivo;
// - cuando una cámara deja de mandar, antes de darla por caída repite unas veces el último cuadro, con la misma hora.
'use strict';
const http = require('http');
const crypto = require('crypto');
const { PPS } = require('./sps-reales');

const ARQ_OPEN_RES = Buffer.from('96d5390d12fcbe8f4790d932ccd849f3', 'hex');
const ARQ_PREFIX = Buffer.from('cefaeffe', 'hex');
const IOT_MAGIC = Buffer.from('abbccdde', 'hex');
const API_MAGIC = 0x4b503250, FRAME_MAGIC = 0x4652414d;
const IOT = { PING: 17, PONG: 18, DATA: 19, OPEN_REQ: 20, OPEN_RES: 21 };
const CMD = { AUTH_REQ: 10, AUTH_RSP: 11, LIVE_REQ: 30, LIVE_RSP: 31, REPLAY_REQ: 40, REPLAY_RSP: 41, SETUP_REQ: 80, SETUP_RSP: 81 };

// H.264 mínimo: alcanza para el empaquetador, que no decodifica
const nal = (...b) => Buffer.from([0, 0, 0, 1, ...b]);
const SPS_PPS = Buffer.concat([nal(0x67, 0x42, 0xc0, 0x1e, 0xda, 0x02), nal(0x68, 0xce, 0x3c, 0x80)]);
const CUADROS = Array.from({ length: 26 }, (_, i) => (i === 0
  ? { key: true, data: Buffer.concat([SPS_PPS, nal(0x65, 0x88, 0x84, 0x00, 0x10)]) }
  : { key: false, data: nal(0x41, 0x9a, 0x02, i) }));
const PLACA = Buffer.concat([SPS_PPS, nal(0x65, 0x88, 0x00, 0x00, 0x03)]);

const segundosDvr = (ms = Date.now()) => Math.floor(ms / 1000) - new Date(ms).getTimezoneOffset() * 60;

function trama(b) {
  const n = b.length; let h;
  if (n < 126) h = Buffer.from([0x82, n]);
  else if (n < 65536) { h = Buffer.alloc(4); h[0] = 0x82; h[1] = 126; h.writeUInt16BE(n, 2); }
  else { h = Buffer.alloc(10); h[0] = 0x82; h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([h, b]);
}
function iot(cmd, datos) {
  const h = Buffer.alloc(32); IOT_MAGIC.copy(h);
  h.writeUInt32LE(cmd, 4); h.writeUInt32LE(datos.length, 28);
  return Buffer.concat([h, datos]);
}
function api(cmd, datos, resultado = 0) {
  const h = Buffer.alloc(24);
  h.writeUInt32LE(API_MAGIC, 0); h.writeUInt32LE(1, 4); h.writeUInt32LE(cmd, 12); h.writeInt32LE(resultado, 16); h.writeUInt32LE(datos.length, 20);
  return iot(IOT.DATA, Buffer.concat([h, datos]));
}
// Un cuadro de una grabación (o un pedazo de sonido, tipo 0): igual que en vivo, con 8 bytes más antes del formato
function grabado(ch, tipo, formato, datos, ts, a, b, c) {
  const h = Buffer.alloc(24 + 16 + 24);
  h.writeUInt32LE(FRAME_MAGIC, 0); h.writeUInt32LE(1, 8); h.writeUInt32LE(datos.length, 12); h.writeBigUInt64LE(BigInt(Math.round(ts)), 16);
  h.writeUInt32LE(tipo, 24); h.writeUInt32LE(ch, 28); h.write(formato, 40, 'latin1');
  h.writeUInt32LE(a, 48); h.writeUInt32LE(b, 52); h.writeUInt32LE(c, 56);
  return iot(IOT.DATA, Buffer.concat([h, datos]));
}
function cuadro(ch, { key, data }, ts, fps, ancho, alto) {
  const h = Buffer.alloc(24 + 40);
  h.writeUInt32LE(FRAME_MAGIC, 0); h.writeUInt32LE(0, 8); h.writeUInt32LE(data.length, 12); h.writeBigUInt64LE(BigInt(ts), 16);
  h.writeUInt32LE(key ? 1 : 2, 24); h.writeUInt32LE(ch, 28); h.write('H264', 32, 'latin1');
  h.writeUInt32LE(fps, 40); h.writeUInt32LE(ancho, 44); h.writeUInt32LE(alto, 48);
  return iot(IOT.DATA, Buffer.concat([h, data]));
}

class DvrFalso {
  constructor(canales, { cuadros = CUADROS, ancho = 800, alto = 448, fps = 13, ping = 10000 } = {}) {
    Object.assign(this, { cuadros, ancho, alto, fps, ping });
    // senal: da imagen · grabado: hasta cuándo grabó, en ms (null = sigue grabando) · reloj: cuánto se le corrió la hora, en ms
    // nivel: la señal que informa el DVR
    this.camaras = new Map(canales.map((ch) => [ch, { senal: true, grabado: null, reloj: 0, nivel: 40 }]));
    this.mudo = false; this.conexiones = 0; this.pedidosDeVideo = []; this.socks = new Set();
    this.tropezon = 0;     // al mandar lo que tenía guardado se frena a la mitad este tiempo, en ms
    this.bajadasCortadas = 0; this.pedidosDeSenal = 0;
  }

  abrir(puerto = 0) {
    this.http = http.createServer((q, r) => r.end());
    this.http.on('upgrade', (req, sock) => this._entra(req, sock));
    return new Promise((ok) => this.http.listen(puerto, '127.0.0.1', () => { this.puerto = this.http.address().port; ok(this); }));
  }
  cerrar() { for (const s of this.socks) s.destroy(); return new Promise((ok) => this.http.close(() => ok())); }

  // La cámara deja de dar imagen. avisa: manda la placa en los videos abiertos; si no, se queda callada (el peor caso).
  caer(ch, { cuando = Date.now(), avisa = false } = {}) {
    Object.assign(this.camaras.get(ch), { senal: false, grabado: cuando });
    for (const s of this.socks) for (const v of s.videos.values()) if (v.ch === ch) { clearInterval(v.reloj); if (avisa) this._placa(s, v); }
  }
  // La cámara se cuelga: el DVR no la da por caída. Repite el último cuadro, y si se la pide de nuevo manda lo guardado y lo sigue
  // repitiendo un rato (el peor caso).
  colgar(ch, { cuando = Date.now() } = {}) {
    const cam = this.camaras.get(ch); Object.assign(cam, { colgada: true, hora: cam.hora || cuando, grabado: cuando });
    for (const s of this.socks) for (const v of s.videos.values()) if (v.ch === ch) this._repite(s, v);
  }
  // El video se queda trabado, pero la cámara anda: si se lo pide de nuevo, sigue.
  trabar(ch) { for (const s of this.socks) for (const v of s.videos.values()) if (v.ch === ch) clearInterval(v.reloj); }
  // Vuelve a dar imagen, pero en los videos que ya estaban abiertos no: hay que pedirlos de nuevo (el peor caso).
  volver(ch) { Object.assign(this.camaras.get(ch), { senal: true, colgada: false, grabado: null }); }

  _entra(req, sock) {
    const acepta = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + acepta + '\r\n\r\n');
    this.conexiones++; this.socks.add(sock); sock.videos = new Map(); sock.setNoDelay(true);
    const fin = () => { this.socks.delete(sock); clearInterval(ping); clearInterval(sock.bajada); for (const v of sock.videos.values()) clearInterval(v.reloj); };
    const ping = setInterval(() => this._manda(sock, iot(IOT.PING, Buffer.alloc(96))), this.ping);
    sock.on('close', fin); sock.on('error', fin);
    let buf = Buffer.alloc(0), primera = true;
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (buf.length < 2) return;
        const op = buf[0] & 15; let n = buf[1] & 127, o = 2;
        if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); o = 4; } else if (n === 127) { if (buf.length < 10) return; n = Number(buf.readBigUInt64BE(2)); o = 10; }
        if (buf.length < o + 4 + n) return;
        const m = buf.subarray(o, o + 4), p = Buffer.from(buf.subarray(o + 4, o + 4 + n));
        for (let i = 0; i < n; i++) p[i] ^= m[i & 3];
        buf = buf.subarray(o + 4 + n);
        if (op === 8) { sock.end(Buffer.from([0x88, 0])); return; }
        if (op !== 2) continue;
        if (primera) { primera = false; this._manda(sock, Buffer.concat([ARQ_OPEN_RES, p.subarray(16, 20)])); } else if (!p.subarray(0, 4).equals(ARQ_PREFIX)) this._mensaje(sock, p);
      }
    });
  }
  _manda(sock, b) { if (!this.mudo && !sock.destroyed) sock.write(trama(b)); }

  _mensaje(sock, p) {
    const cmd = p[4], cuerpo = p.subarray(32);
    if (cmd === IOT.OPEN_REQ) return this._manda(sock, iot(IOT.OPEN_RES, Buffer.alloc(8)));
    if (cmd === IOT.PING) return this._manda(sock, iot(IOT.PONG, Buffer.alloc(96)));
    if (cmd !== IOT.DATA) return;
    const c = cuerpo.readUInt32LE(12), d = cuerpo.subarray(24);
    // El peor caso: cualquier otro pedido corta la descarga que se está preparando
    if (c === CMD.LIVE_REQ || c === CMD.REPLAY_REQ || c === CMD.SETUP_REQ) for (const s of this.socks) if (s !== sock && s.bajada) { clearInterval(s.bajada); s.bajada = null; this.bajadasCortadas++; s.end(Buffer.from([0x88, 0])); }
    if (c === CMD.AUTH_REQ) this._manda(sock, api(CMD.AUTH_RSP, Buffer.alloc(0)));
    else if (c === CMD.LIVE_REQ) this._video(sock, d.readUInt32LE(0), d.readUInt32LE(4), d.readUInt32LE(8), d);
    else if (c === CMD.REPLAY_REQ && d.readUInt32LE(0) === 1) this._busca(sock, d);
    else if (c === CMD.REPLAY_REQ && d.readUInt32LE(0) === 3) this._graba(sock, d);
    else if (c === CMD.REPLAY_REQ && d.readUInt32LE(0) === 2) { clearInterval(sock.bajada); sock.bajada = null; }
    else if (c === CMD.SETUP_REQ) this._senal(sock, d);
  }

  // La señal de cada cámara. Como el de verdad: sin usuario y clave en el pedido contesta -70 y nada más, y en un canal
  // sin cámara informa 1.
  _senal(sock, d) {
    const q = JSON.parse(d.toString('utf8', 4, 4 + d.readUInt32LE(0))), a = q.Authorization; this.pedidosDeSenal++;
    if (!a || !a.username || !a.password || !q.IPCam.ChannelStatus) return this._manda(sock, api(CMD.SETUP_RSP, Buffer.alloc(4), -70));
    const estado = Array.from({ length: 10 }, (_, ch) => { const c = this.camaras.get(ch); return { Channel: ch, Signal: c && c.senal ? c.nivel : ch < 8 ? 1 : 0 }; });
    const t = Buffer.from(JSON.stringify({ Version: '1.2.0', Method: 'get', IPCam: { ChannelStatus: estado }, Authorization: a })), n = Buffer.alloc(4); n.writeUInt32LE(t.length);
    this._manda(sock, api(CMD.SETUP_RSP, Buffer.concat([n, t])));
  }

  _video(sock, ch, calidad, orden, d) {
    const k = ch + ':' + calidad, v0 = sock.videos.get(k);
    if (v0) { clearInterval(v0.reloj); sock.videos.delete(k); }
    if (!this.mudo) this.pedidosDeVideo.push({ ch, calidad, abre: orden === 2, cuando: Date.now() });
    this._manda(sock, api(CMD.LIVE_RSP, Buffer.from(d.subarray(0, 12))));
    if (orden !== 2) return;
    const v = { ch, reloj: null }; sock.videos.set(k, v);
    const cam = this.camaras.get(ch);
    if (!cam || !cam.senal) return this._placa(sock, v);
    let i = 0;
    const uno = (hora) => { this._manda(sock, cuadro(ch, this.cuadros[i % this.cuadros.length], hora, this.fps, this.ancho, this.alto)); i++; };
    if (!cam.colgada) cam.hora = Date.now() + cam.reloj;
    const guardado = Array.from({ length: 15 }, (_, n) => Math.round(cam.hora - (14 - n) * 1000 / this.fps));
    const resto = () => {
      guardado.forEach(uno);
      if (cam.colgada) this._repite(sock, v, 400);
      else v.reloj = setInterval(() => { cam.hora = Date.now() + cam.reloj; uno(cam.hora); }, 1000 / this.fps);
    };
    if (!this.tropezon) return resto();
    guardado.splice(0, 7).forEach(uno); v.reloj = setTimeout(resto, this.tropezon);
  }
  // Baja una grabación, 20 veces más rápido de lo que dura. Lo que le haya pasado a la cámara va en su "grabacion", en segundos
  // desde el principio: huecos (lo que no llegó a grabar; el DVR lo saltea, imagen y sonido), formatos (desde cuándo manda cada
  // SPS) y sonido.
  _graba(sock, d) {
    let ch = -1; for (let i = 0; i < 128; i++) if (d[8 + (i >> 3)] & (1 << (i & 7))) { ch = i; break; }
    const desde = d.readUInt32LE(32) * 1000, { huecos = [], formatos = [], sonido = false } = (this.camaras.get(ch) || {}).grabacion || {};
    const falta = (s) => huecos.some(([a, b]) => s >= a && s < b); let i = 0, n = 0;
    const uno = () => {
      while (falta(i / this.fps)) i++;
      const s = i / this.fps, c = this.cuadros[i++ % this.cuadros.length], f = formatos.filter((x) => s >= x.desde).pop() || {};
      this._manda(sock, grabado(ch, c.key ? 1 : 2, 'H264', c.key && f.sps ? Buffer.concat([f.sps, PPS, nal(0x65, 0x88, 0x84)]) : c.data, desde + s * 1000, this.fps, f.ancho || 1920, f.alto || 1080));
      for (; sonido && n * 0.04 < i / this.fps; n++) if (!falta(n * 0.04)) this._manda(sock, grabado(ch, 0, 'G711A', Buffer.alloc(320, 0xd5), desde + n * 40, 8000, 16, 1));
    };
    sock.bajada = setInterval(() => { for (let k = 0; k < 26; k++) uno(); }, 100);
  }
  _placa(sock, v) { this._varias(v, 6, () => this._manda(sock, cuadro(v.ch, { key: true, data: PLACA }, 0, 0, 704, 480))); }
  _repite(sock, v, cada) { const { hora } = this.camaras.get(v.ch); this._varias(v, 5, () => this._manda(sock, cuadro(v.ch, this.cuadros[0], hora, this.fps, this.ancho, this.alto)), cada); }
  _varias(v, veces, mandar, cada = 110) { let n = 0; clearInterval(v.reloj); v.reloj = setInterval(() => { mandar(); if (++n >= veces) clearInterval(v.reloj); }, cada); }

  _busca(sock, d) {
    let ch = -1; for (let i = 0; i < 128; i++) if (d[8 + (i >> 3)] & (1 << (i & 7))) { ch = i; break; }
    const desde = d.readUInt32LE(32), hasta = d.readUInt32LE(36), indice = d.readUInt32LE(44), max = d.readUInt32LE(48);
    const cam = this.camaras.get(ch), tramos = [];
    if (cam) { // tramos de una hora durante los últimos 15 días, hasta que dejó de grabar
      const fin = segundosDvr(cam.grabado === null ? Date.now() : cam.grabado), piso = segundosDvr() - 15 * 86400;
      for (let a = Math.max(piso, Math.floor(desde / 3600) * 3600); a < Math.min(fin, hasta); a += 3600) { const b = Math.min(a + 3600, fin); if (b > desde) tramos.push([a, b]); }
    }
    const pag = tramos.slice(indice, indice + max), r = Buffer.alloc(52 + pag.length * 20);
    d.copy(r, 0, 0, 52); r.writeUInt32LE(pag.length, 44); r.writeUInt32LE(tramos.length, 48);
    pag.forEach(([a, b], i) => { r.writeUInt32LE(1, 52 + i * 20 + 4); r.writeUInt32LE(a, 52 + i * 20 + 8); r.writeUInt32LE(b, 52 + i * 20 + 12); });
    this._manda(sock, api(CMD.REPLAY_RSP, r));
  }
}

module.exports = { DvrFalso };
