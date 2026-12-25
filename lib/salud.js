// Vigilancia de las cámaras: cada minuto revisa que todas den señal. Si una lleva 5 minutos caída avisa una vez,
// y otra cuando vuelve. También sabe desde cuándo está sin señal, para el cartel de la pantalla.
'use strict';
const fs = require('fs');
const { Kp2pClient } = require('./kp2p');
const { RecSearch, dvrNow } = require('./recordings');

const MIN = 60000;
const AVISAR = 5 * MIN;          // cuánto tiene que durar una caída para avisar
const FRESCO = 150;              // s. Lo último grabado aparece en el índice del DVR con hasta 67 s de atraso (medido)
const OLVIDAR = 24 * 60 * MIN;   // un "volvió" que no se pudo mandar en un día ya no le sirve a nadie
// Al abrir una cámara, el DVR manda de una lo que tenía guardado (hasta 2,4 s, medido) aunque esté colgada. Que la cámara anda
// se sabe recién cuando lo que llega abarca más que esto, en ms de la hora del DVR.
const GUARDADO = 3000;

const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const p2 = (n) => String(n).padStart(2, '0');
// "las 17:32" si fue hoy, "el 10/12 a las 02:44" si fue otro día
function cuando(ms, ahora) {
  const d = new Date(ms), hora = (d.getHours() === 1 ? 'la ' : 'las ') + p2(d.getHours()) + ':' + p2(d.getMinutes());
  return d.toDateString() === new Date(ahora).toDateString() ? hora : `el ${d.getDate()}/${d.getMonth() + 1} a ${hora}`;
}
function duracion(ms) {
  const m = Math.max(1, Math.round(ms / MIN));
  if (m < 60) return m + ' min';
  if (m < 48 * 60) return Math.floor(m / 60) + ' h' + (m % 60 ? ` ${m % 60} min` : '');
  return Math.round(m / 1440) + ' días';
}
const enLista = (a) => (a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' y ' + a[a.length - 1]);
// Hora del DVR (hora de pared como si fuera UTC) a hora real
function aReal(s) { const d = new Date(s * 1000); return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()).getTime(); }

// ---------- Decide qué está caído y qué hay que avisar ----------
class Vigia {
  // revisor: { revisar(canal), ultimaGrabacion(canal), soltar() } · avisar({ titulo, texto }) -> true si a alguien le llegó
  constructor({ camaras, revisor, avisar, archivo = null, ocupado = () => false, ahora = Date.now, pausa = 1000, log = () => {} }) {
    Object.assign(this, { camaras, revisor, avisar, archivo, ocupado, ahora, pausa, log });
    this.caidas = new Map();     // canal -> { desde, vista, avisada, volvio }. vista: cuándo la encontró caída la vigilancia
    this.dvr = null;             // lo mismo, cuando el que no responde es el DVR
    this.dvrBien = 0;            // última ronda en que el DVR contestó
    this.bien = new Map();       // canal -> hasta cuándo se sabe que dio señal, desde que arrancó el servidor o volvió el DVR
    this.buenas = new Map();     // canal -> { n, desde }: rondas buenas seguidas
    this.medidas = new Set();    // caídas cuya hora ya se buscó en las grabaciones
    this._leer();
  }

  caida(ch) { const c = this.caidas.get(ch); return !!c && !c.volvio; }
  // Lo que se muestra sobre una cámara sin señal. visto: última imagen que se vio, por si todavía no se la revisó
  texto(ch, visto = 0) { const desde = this.caida(ch) ? this.caidas.get(ch).desde : visto; return 'Sin señal' + (desde ? ' desde ' + cuando(desde, this.ahora()) : ''); }

  iniciar(cada = MIN) {
    const sigue = async () => {
      const t0 = Date.now();
      try { await this.ronda(); } catch (e) { this.log('vigilancia:', e.message); }
      setTimeout(sigue, Math.max(5000, cada - (Date.now() - t0)));
    };
    setTimeout(sigue, 10000);
  }

  async ronda() {
    let contesta = false, muerto = false;
    try {
      for (const { channel } of this.camaras) {
        if (this.ocupado()) return;                        // hay una descarga en curso: se sigue en la próxima ronda
        try {
          const { estado, visto } = await this.revisor.revisar(channel);
          if (estado === 'dvr') muerto = true;
          else if (estado) { contesta = true; await this._anotar(channel, estado, visto); }
        } catch (e) { this.log(`vigilancia del canal ${channel + 1}:`, e.message); }
        if (this.pausa) await espera(this.pausa);          // de a poco: las consultas seguidas le frenan el vivo al DVR
      }
    } finally { this.revisor.soltar(); }
    if (contesta) this._dvrResponde(); else if (muerto) this._dvrCaido();
    await this._avisos();
    this._guardar();
  }

  async _anotar(ch, estado, visto) {
    const t = this.ahora(); let c = this.caidas.get(ch);
    if (estado === 'bien') {
      const b = this.buenas.get(ch) || { n: 0, desde: t };
      b.n++; this.buenas.set(ch, b); this.bien.set(ch, Math.max(this.bien.get(ch) || 0, visto));
      if (!c || c.volvio) return;
      if (!c.avisada) this.caidas.delete(ch);     // no llegó a los 5 minutos: si se vuelve a caer, se cuenta de nuevo
      else if (b.n >= 2) c.volvio = b.desde;      // dos rondas seguidas: una sola puede ser un parpadeo
      return;
    }
    this.buenas.delete(ch);
    if (!c || c.volvio) { c = { desde: 0, vista: t, avisada: false, volvio: 0 }; this.caidas.set(ch, c); this.medidas.delete(ch); }
    if (this.medidas.has(ch)) return;
    // La hora exacta de la caída es la de lo último que grabó, salvo que se la haya visto bien después
    let graba = 0;
    try { graba = await this.revisor.ultimaGrabacion(ch); this.medidas.add(ch); } catch (e) { this.log(`última grabación del canal ${ch + 1}:`, e.message); }
    const real = Math.min(Math.max(graba, this.bien.get(ch) || 0), t); // el reloj del DVR puede estar adelantado
    if (c.avisada && real > c.desde + AVISAR) { c.avisada = false; c.vista = t; } // volvió y se cayó otra vez con el servidor apagado
    c.desde = real || c.desde || t;
  }

  _dvrResponde() {
    this.dvrBien = this.ahora();
    if (this.dvr && !this.dvr.volvio) { if (this.dvr.avisada) this.dvr.volvio = this.dvrBien; else this.dvr = null; }
  }
  _dvrCaido() {
    const t = this.ahora();
    if (!this.dvr || this.dvr.volvio) this.dvr = { desde: this.dvrBien || t, vista: t, avisada: false, volvio: 0 };
    // Cuando vuelva, las cámaras tardan en volver: que cada una cuente de nuevo sus 5 minutos
    this.bien.clear(); this.buenas.clear();
    for (const [ch, c] of this.caidas) if (!c.avisada) this.caidas.delete(ch);
  }

  async _avisos() {
    const t = this.ahora(), cayeron = [], volvieron = [];
    for (const { channel, name } of this.camaras) {
      const c = this.caidas.get(channel);
      if (!c) continue;
      if (c.volvio) { if (t - c.volvio > OLVIDAR) this.caidas.delete(channel); else volvieron.push({ channel, name, c }); }
      // si se la vio bien, cuenta desde que se cayó; si no (recién arranca, o volvió la luz), desde que se la encontró caída
      else if (!c.avisada && t - (this.bien.has(channel) ? c.desde : c.vista) >= AVISAR) cayeron.push({ channel, name, c });
    }
    const varias = cayeron.length > 1, varias2 = volvieron.length > 1;
    if (cayeron.length && await this._mandar(varias ? `${cayeron.length} cámaras sin señal` : `${cayeron[0].name} sin señal`,
      varias ? enLista(cayeron.map((x) => `${x.name} (desde ${cuando(x.c.desde, t)})`)) + '. Te aviso cuando vuelvan.' : `Desde ${cuando(cayeron[0].c.desde, t)}. Te aviso cuando vuelva.`)) { for (const x of cayeron) x.c.avisada = true; this._guardar(); }
    if (volvieron.length && await this._mandar(varias2 ? `${volvieron.length} cámaras volvieron` : `${volvieron[0].name} volvió`,
      varias2 ? 'Tiempo sin señal: ' + enLista(volvieron.map((x) => `${x.name}, ${duracion(x.c.volvio - x.c.desde)}`)) + '.' : `Estuvo sin señal ${duracion(volvieron[0].c.volvio - volvieron[0].c.desde)}.`)) for (const x of volvieron) this.caidas.delete(x.channel);
    const d = this.dvr;
    if (!d) return;
    if (d.volvio) { if (t - d.volvio > OLVIDAR || await this._mandar('El DVR volvió a responder', `Estuvo ${duracion(d.volvio - d.desde)} sin responder.`)) this.dvr = null; }
    else if (!d.avisada && t - d.vista >= AVISAR) d.avisada = await this._mandar('El DVR no responde', `Desde ${cuando(d.desde, t)} no llega imagen de ninguna cámara. Te aviso cuando vuelva.`);
  }
  async _mandar(titulo, texto) {
    try { return !!(await this.avisar({ titulo, texto })); } catch (e) { this.log('no se pudo avisar:', e.message); return false; }
  }

  // Se guarda para que reiniciar el servidor (cada actualización lo hace) no repita avisos ni pierda desde cuándo
  _guardar() {
    if (!this.archivo) return;
    const s = JSON.stringify({ caidas: Object.fromEntries(this.caidas), dvr: this.dvr });
    if (s === this.guardado) return;
    try { fs.writeFileSync(this.archivo, s + '\n'); this.guardado = s; } catch (e) { this.log('no pude guardar el estado de las cámaras:', e.message); }
  }
  _leer() {
    let j = null; try { j = JSON.parse(fs.readFileSync(this.archivo, 'utf8')); } catch { return; }
    const limpia = (c) => (c && Number.isFinite(c.desde) && Number.isFinite(c.vista) ? { desde: c.desde, vista: c.vista, avisada: !!c.avisada, volvio: Number(c.volvio) || 0 } : null);
    for (const { channel } of this.camaras) { const c = limpia(j && j.caidas && j.caidas[channel]); if (c) this.caidas.set(channel, c); }
    this.dvr = limpia(j && j.dvr);
  }
}

// ---------- Le pregunta al DVR ----------
// Con el menor trabajo posible. Medido: abrirle las siete cámaras juntas frena el vivo hasta 7 segundos, así que
// 1) si alguien la está mirando no se pregunta nada; 2) si no, alcanza con que esté grabando;
// 3) y solo si no graba se le pide video, a esa cámara sola.
class Revisor {
  constructor({ cfg, enVivo = () => '', ocupado = () => false, espera: limite = 8000 }) { Object.assign(this, { cfg, enVivo, ocupado, limite, busca: null, muerto: false }); }

  // estado: 'bien', 'sin' (sin señal), 'dvr' (el DVR no responde) o null (no se sabe). visto: de cuándo es lo último
  // bueno que se sabe de la cámara, porque lo que grabó puede ser de hace un par de minutos y haberse caído después
  async revisar(ch) {
    const vivo = this.enVivo(ch);
    if (vivo) return { estado: vivo, visto: Date.now() };
    if (this.muerto) return { estado: 'dvr' };   // ya no contestó en esta ronda
    let contesta = false;
    try {
      const t = dvrNow(), tramos = await this._buscar(ch, t - 600, t + 60), fin = Math.max(0, ...tramos.map((x) => x[1]));
      contesta = true;
      if (t - fin <= FRESCO) return { estado: 'bien', visto: aReal(fin) };
    } catch { /* queda pedirle video */ }
    const estado = await this._pedirImagen(ch);
    if (estado !== 'dvr') return { estado, visto: Date.now() };
    if (contesta) return { estado: null };       // contestó la búsqueda pero no abrió el video: no alcanza para darlo por caído
    this.muerto = true; return { estado };
  }

  // Hasta cuándo grabó (hora real en ms), o 0 si no quedó nada en el disco (guarda unos 15 días)
  async ultimaGrabacion(ch) {
    const t = dvrNow(), hoy = Math.floor(t / 86400) * 86400, tandas = [[t - 3600, t + 60]];
    for (let d = 0; d < 17; d++) tandas.push([hoy - d * 86400, Math.min(hoy - (d - 1) * 86400, t + 60)]);
    for (const [a, b] of tandas) {
      if (this.ocupado()) throw new Error('hay una descarga en curso'); // muchas búsquedas seguidas la cortan (medido): queda para después
      const tramos = await this._buscar(ch, a, b);
      if (tramos.length) return aReal(Math.max(...tramos.map((x) => x[1])));
    }
    return 0;
  }

  soltar() { this.muerto = false; if (this.busca) { this.busca.drop(); this.busca = null; } }

  // La búsqueda no tiene límite para conectarse: si el DVR acepta y no contesta, se descarta esa conexión
  async _buscar(ch, desde, hasta) {
    const b = this.busca = this.busca || new RecSearch(this.cfg); let reloj;
    try { return await Promise.race([b.search(ch, desde, hasta), new Promise((_, no) => { reloj = setTimeout(() => no(new Error('el DVR no respondió')), this.limite); })]); }
    catch (e) { b.drop(); if (this.busca === b) this.busca = null; throw e; } finally { clearTimeout(reloj); }
  }

  _pedirImagen(ch) {
    return new Promise((ok) => {
      const c = new Kp2pClient(this.cfg); let entro = false, primera = 0, hora = 0;
      const fin = (r) => { clearTimeout(reloj); ok(r); c.close(); };
      const reloj = setTimeout(() => fin(entro ? 'sin' : 'dvr'), this.limite);
      c.on('error', () => fin('dvr')); c.on('close', () => fin('dvr'));
      c.on('login', (r) => { if (r !== 0) return fin('dvr'); entro = true; c.openStream(ch, 1); });
      c.on('video', (v) => {
        if (v.channel !== ch) return;
        if (v.ts === 0) return fin('sin');                  // la placa de "sin señal"
        primera = primera || v.ts; hora = Math.max(hora, v.ts);
        if (hora - primera > GUARDADO) fin('bien');
      });
      c.connect();
    });
  }
}

module.exports = { Vigia, Revisor, GUARDADO };
