// Señal de cada cámara, tal como la informa el DVR (renueva el dato cada 5 o 6 segundos, medido). Usa una conexión aparte
// de las del video: se abre con el primer pedido y se suelta cuando ya nadie pregunta.
'use strict';
const { Kp2pClient } = require('./kp2p');

class Senal {
  // En ms. limite: cuánto se espera al DVR · vale: por cuánto sirve lo leído · suelta: cuándo se cierra la conexión sin uso
  constructor({ cfg, limite = 5000, vale = 2000, suelta = 15000 }) {
    Object.assign(this, { cfg, limite, vale, suelta, cliente: null, entro: false, pendiente: null, leyendo: null, ultima: null, cuando: 0, reloj: null });
  }

  // { canal: señal }, con 0 donde no hay una cámara conectada
  leer() {
    if (this.ultima && Date.now() - this.cuando < this.vale) return Promise.resolve(this.ultima);
    if (!this.leyendo) this.leyendo = this._pedir().finally(() => { this.leyendo = null; });
    return this.leyendo;
  }

  soltar() { clearTimeout(this.reloj); const c = this.cliente; this.cliente = null; this.entro = false; if (c) c.close(); }

  _pedir() {
    clearTimeout(this.reloj);
    return new Promise((ok, no) => {
      this.pendiente = { ok, no, tope: setTimeout(() => this._falla(new Error('el DVR no respondió')), this.limite) };
      if (!this.cliente) this._conectar(); else if (this.entro) this._preguntar();
    });
  }

  _conectar() {
    const c = this.cliente = new Kp2pClient(this.cfg), mio = (f) => (...a) => { if (this.cliente === c) f(...a); };
    c.on('login', mio((r) => { if (r !== 0) return this._falla(new Error('el DVR rechazó la clave')); this.entro = true; this._preguntar(); }));
    c.on('setup', mio((texto, r) => this._llego(texto, r)));
    c.on('error', mio((e) => this._falla(e))); c.on('close', mio(() => this._falla(new Error('se cortó la conexión con el DVR'))));
    c.connect();
  }

  // Sin usuario y clave en el pedido, el DVR contesta -70 aunque la conexión ya haya entrado
  _preguntar() {
    this.cliente.remoteSetup(JSON.stringify({ Version: '1.3.0', Method: 'get', IPCam: { ChannelStatus: [] }, Authorization: { Verify: '', username: this.cfg.user, password: this.cfg.password } }));
  }

  _llego(texto, r) {
    let lista = null; try { lista = JSON.parse(texto.split('\0')[0]).IPCam.ChannelStatus; } catch { /* no es lo que se pidió */ }
    if (!Array.isArray(lista) || !this.pendiente) return this._falla(new Error('el DVR contestó ' + r));
    // En un canal sin cámara el DVR informa 1
    this.ultima = Object.fromEntries(lista.map((x) => [Number(x.Channel), Number(x.Signal) > 1 ? Number(x.Signal) : 0])); this.cuando = Date.now();
    const { ok, tope } = this.pendiente; this.pendiente = null; clearTimeout(tope);
    this.reloj = setTimeout(() => this.soltar(), this.suelta); ok(this.ultima);
  }

  _falla(e) {
    this.soltar();
    if (this.pendiente) { const { no, tope } = this.pendiente; this.pendiente = null; clearTimeout(tope); no(e); }
  }
}

module.exports = { Senal };
