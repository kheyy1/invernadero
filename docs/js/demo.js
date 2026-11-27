// MODO DEMOSTRACIÓN: un invernadero simulado dentro del navegador.
// Tiene la misma "forma" que ConexionMqtt (mismos eventos y comando()), así que
// la página funciona igual. Sirve para ver la página con el hardware apagado.
// Usa los mismos umbrales que la DevKit (riego < 45 %, ventilador 29/27 °C, 80/75 %).

import { Emisor } from './conexion.js';

const CFG = { planta: 'cebolla', sueloMin: 45, riegoS: 3, esperaMin: 20, bombaMaxS: 15,
              tOn: 29, tOff: 27, hOn: 80, hOff: 75, pasoHist: 300, sueloSeco: 4095, sueloMojado: 1500 };

// Números "al azar" repetibles (así la demo se ve igual cada vez)
function azar(semilla) {
  let s = semilla >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

class Simulador {
  constructor(inicioTs) {
    this.rnd = azar(2026);
    this.ts = inicioTs;
    this.t = 20; this.h = 78; this.s = 62;
    this.vent = false; this.bomba = false; this.auto = true;
    this.finRiego = 0; this.ultimoRiegoFin = -1e9; this.riegos = 0;
    this.eventos = [];
    this.mov = false;
  }

  // Avanza dt segundos
  paso(dt) {
    this.ts += dt;
    const hora = new Date(this.ts * 1000).getHours() + new Date(this.ts * 1000).getMinutes() / 60;
    // Ocaña: días tibios y noches frescas; el invernadero suma calor al mediodía
    const dia = Math.sin((hora - 9) / 24 * 2 * Math.PI);
    const nubes = 1.4 * Math.sin(this.ts / 9000) + 0.8 * Math.sin(this.ts / 2300);
    let objetivoT = 22.5 + 7 * dia + nubes - (this.vent ? 2.2 : 0);
    const k = Math.min(1, dt / 1200);
    this.t += (objetivoT - this.t) * k + (this.rnd() - 0.5) * 0.15 * Math.sqrt(dt / 10);
    let objetivoH = 84 - 1.9 * (this.t - 17) - (this.vent ? 4 : 0) + (this.bomba ? 3 : 0);
    this.h += (objetivoH - this.h) * k + (this.rnd() - 0.5) * 0.5 * Math.sqrt(dt / 10);
    this.h = Math.max(35, Math.min(97, this.h));
    // El suelo se seca más rápido con calor
    const secado = (0.9 + Math.max(0, this.t - 20) * 0.12) / 3600;   // puntos por segundo
    this.s -= secado * dt;
    if (this.bomba) this.s += 4.2 * Math.min(dt, 3);
    this.s = Math.max(0, Math.min(100, this.s));

    // Bomba: se apaga sola
    if (this.bomba && this.ts >= this.finRiego) { this.bomba = false; this.ultimoRiegoFin = this.ts; }
    // Control automático (igual que la DevKit)
    if (this.auto) {
      if (!this.bomba && this.s < CFG.sueloMin && this.ts - this.ultimoRiegoFin >= CFG.esperaMin * 60) {
        this.regar(true);
      }
      if (!this.vent && (this.t > CFG.tOn || this.h > CFG.hOn)) {
        this.vent = true; this.evento('vent_on', 'Ventilador prendido (automatico: calor/humedad alta)');
      } else if (this.vent && this.t <= CFG.tOff && this.h <= CFG.hOff) {
        this.vent = false; this.evento('vent_off', 'Ventilador apagado (automatico: ya bajo)');
      }
    }
    // Movimiento: unas 5 veces por día, solo de día
    this.mov = hora > 7 && hora < 19 && this.rnd() < 1.2e-4 * dt;
    if (this.mov) this.evento('movimiento', 'Movimiento detectado');
  }

  regar(automatico) {
    this.bomba = true; this.finRiego = this.ts + CFG.riegoS; this.riegos++;
    this.evento(automatico ? 'riego_auto' : 'riego_manual',
      `Riego ${automatico ? 'automático' : 'manual'} ${CFG.riegoS} s (suelo al ${Math.round(this.s)} %)`);
  }

  evento(tipo, txt) { this.eventos.push([Math.round(this.ts), tipo, txt]); if (this.eventos.length > 400) this.eventos.shift(); }

  estado() {
    const prox = this.auto && !this.bomba ? Math.max(0, Math.round(CFG.esperaMin * 60 - (this.ts - this.ultimoRiegoFin))) : 0;
    const crudo = Math.round(CFG.sueloSeco - this.s / 100 * (CFG.sueloSeco - CFG.sueloMojado));
    return { ts: Math.round(this.ts), t: Math.round(this.t * 10) / 10, h: Math.round(this.h), s: Math.round(this.s),
             sc: crudo, mov: this.mov, pir: true, b: this.bomba, v: this.vent, a: this.auto, r: this.riegos,
             prox: Math.min(prox, CFG.esperaMin * 60), up: 86400 * 3 + 5231, rssi: -58, red: 'casa' };
  }
}

export class ConexionDemo extends Emisor {
  constructor() {
    super();
    this.estadoConexion = 'desconectado';
    this.demo = true;
  }

  iniciar() {
    this.estadoConexion = 'conectado';
    this.emitir('conexion', 'conectado');
    const ahora = Math.round(Date.now() / 1000);
    const dias = 7;
    const sim = new Simulador(ahora - dias * 86400);
    this.sim = sim;
    // 7 días de historial: se simula de a 60 s y se guarda una muestra cada 5 min
    const m = [];
    let acum = [];
    while (sim.ts < ahora - 60) {
      sim.paso(60);
      acum.push(sim.estado());
      if (acum.length === 5) {
        const p = (c) => acum.reduce((a, x) => a + x[c], 0) / acum.length;
        m.push([sim.ts, Math.round(p('t') * 10), Math.round(p('h')), Math.round(p('s')),
                Math.round(acum.filter(x => x.v).length / acum.length * 100),
                0, acum.some(x => x.mov) ? 1 : 0]);
        acum = [];
      }
    }
    // riegos por muestra (a partir de los eventos)
    const riegoTs = sim.eventos.filter(e => e[1].startsWith('riego')).map(e => e[0]);
    for (const fila of m) fila[5] = riegoTs.filter(ts => ts > fila[0] - 300 && ts <= fila[0]).length;

    setTimeout(() => {
      this.emitir('online', 'devkit', true);
      this.emitir('online', 'cam', true);
      this.emitir('config', CFG);
      this.emitir('historial', { paso: 300, m });
      this.emitir('eventos', sim.eventos.slice(-120));
      this.emitir('estado', sim.estado());
      this.tomarFoto('foto', 'listo');
    }, 300);

    // En vivo: cada 3 s
    this.reloj = setInterval(() => {
      const antes = sim.eventos.length;
      sim.paso(3);
      this.emitir('estado', sim.estado());
      if (sim.eventos.length !== antes) this.emitir('eventos', sim.eventos.slice(-40));
      if (sim.mov) this.tomarFoto('movimiento', 'listo');
    }, 3000);
  }

  detener() {
    clearInterval(this.reloj);
    this.estadoConexion = 'desconectado';
  }

  async comando(c) {
    const s = this.sim;
    await new Promise(r => setTimeout(r, 350 + Math.random() * 300));   // como si viajara por internet
    let res;
    switch (c) {
      case 'estado': res = { ok: true, txt: 'Estado actualizado.' }; break;
      case 'regar':
        if (s.bomba) { res = { ok: false, txt: 'La bomba ya está regando.' }; break; }
        s.regar(false); res = { ok: true, txt: `Regando ${CFG.riegoS} s.` }; break;
      case 'vent_on':
        if (!s.vent) { s.vent = true; s.evento('vent_on', 'Ventilador prendido (desde la página)'); }
        res = { ok: true, txt: s.auto ? 'Ventilador prendido. Ojo: el modo automático está activo y puede apagarlo.' : 'Ventilador prendido.' }; break;
      case 'vent_off':
        if (s.vent) { s.vent = false; s.evento('vent_off', 'Ventilador apagado (desde la página)'); }
        res = { ok: true, txt: s.auto ? 'Ventilador apagado. Ojo: el modo automático está activo y puede prenderlo.' : 'Ventilador apagado.' }; break;
      case 'auto_on': s.auto = true; s.evento('auto_on', 'Modo automático activado (página)'); res = { ok: true, txt: 'Modo automático activado.' }; break;
      case 'auto_off': s.auto = false; s.evento('auto_off', 'Modo automático desactivado (página)'); res = { ok: true, txt: 'Modo automático desactivado. Bomba y ventilador solo se mueven con comandos.' }; break;
      case 'foto': setTimeout(() => this.tomarFoto('foto', 'listo'), 1500); res = { ok: true, txt: 'Tomando foto...' }; break;
      case 'planta': {
        const id = this.tomarFoto('planta', 'analizando');
        setTimeout(() => this.tomarFoto('planta', 'listo', id), 5000);
        res = { ok: true, txt: 'Analizando la planta con IA... (puede tardar hasta 40 s)' }; break;
      }
      default: res = { ok: false, txt: 'Comando desconocido.' };
    }
    this.emitir('estado', s.estado());
    this.emitir('eventos', s.eventos.slice(-40));
    return res;
  }

  // Dibuja una "foto" ilustrada de una planta de cebolla (no es una cámara real)
  tomarFoto(motivo, estado, idFijo) {
    const id = idFijo || `demo-${Date.now()}`;
    const e = this.sim.estado();
    const lienzo = document.createElement('canvas');
    lienzo.width = 800; lienzo.height = 600;
    const g = lienzo.getContext('2d');
    const cielo = g.createLinearGradient(0, 0, 0, 600);
    cielo.addColorStop(0, '#dfe9df'); cielo.addColorStop(1, '#b9c7b4');
    g.fillStyle = cielo; g.fillRect(0, 0, 800, 600);
    // estructura del invernadero
    g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = 6;
    for (let x = 60; x < 800; x += 170) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 600); g.stroke(); }
    // maceta y tierra
    g.fillStyle = '#9a5b3c'; g.beginPath(); g.moveTo(230, 430); g.lineTo(570, 430); g.lineTo(530, 590); g.lineTo(270, 590); g.closePath(); g.fill();
    g.fillStyle = e.s > 45 ? '#3f2b1d' : '#6b5039'; g.fillRect(238, 418, 324, 26);
    // hojas de cebolla (tubos verdes)
    const verde = e.s > 40 ? '#3f8f3a' : '#7b9a3d';
    for (let i = 0; i < 7; i++) {
      const x0 = 360 + i * 14, ang = -0.5 + i * 0.17;
      g.strokeStyle = verde; g.lineWidth = 11; g.lineCap = 'round';
      g.beginPath(); g.moveTo(x0, 420);
      g.quadraticCurveTo(x0 + Math.sin(ang) * 120, 260, x0 + Math.sin(ang) * 230, 90 + Math.abs(i - 3) * 22);
      g.stroke();
    }
    // bulbo
    g.fillStyle = '#e9d8b4'; g.beginPath(); g.ellipse(402, 418, 44, 26, 0, Math.PI, 0); g.fill();
    // marca de demostración
    g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(0, 548, 800, 52);
    g.fillStyle = '#fff'; g.font = '600 22px system-ui, sans-serif';
    g.fillText('Imagen de demostración · ' + new Date().toLocaleTimeString('es-CO'), 20, 582);
    lienzo.toBlob((jpeg) => {
      const info = { id, ts: Math.round(Date.now() / 1000), motivo, estado, w: 800, h: 600 };
      if (motivo === 'planta') {
        info.datos = `temperatura del aire ${e.t} °C, humedad del aire ${e.h} %, humedad del suelo ${e.s} %`;
        if (estado === 'listo') info.ia = textoIaDemo(e);
      }
      this.emitir('foto', { info, jpeg });
    }, 'image/jpeg', 0.85);
    return id;
  }
}

function textoIaDemo(e) {
  const agua = e.s < 45 ? 'El sustrato se ve seco en la superficie; conviene regar.' :
               e.s > 85 ? 'El sustrato se ve muy húmedo; espera antes de regar para no pudrir el bulbo.' :
               'El sustrato tiene buena humedad.';
  return `(Texto de demostración) Las hojas tubulares se ven verdes y erguidas, sin manchas ni amarillamiento visibles. ` +
    `${agua} No se observan hongos ni plagas. Con ${e.t} °C y ${e.h} % de humedad, ` +
    `${e.h > 80 ? 'ventila para evitar mildiú.' : 'las condiciones son adecuadas.'} Recomendación: mantener el riego automático y revisar el envés de las hojas cada semana.`;
}
