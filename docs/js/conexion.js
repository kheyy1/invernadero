// Conexión con el invernadero a través del broker MQTT (por WebSocket seguro).
// Temas (todos empiezan con el prefijo de config.js):
//   estado, config, historial, eventos  <- los publica la DevKit (retenidos)
//   devkit/online, cam/online           <- "1" / "0" (el broker pone "0" si se cae)
//   foto                                <- la CAM: foto cifrada (retenida)
//   cmd  -> comandos firmados que manda esta página
//   resp <- respuestas de la DevKit a esos comandos

import { CONFIG } from './config.js';
import { firmar, hayClave } from './cripto.js';

export class Emisor {
  constructor() { this.oyentes = {}; }
  on(evento, fn) { (this.oyentes[evento] ||= []).push(fn); return this; }
  emitir(evento, ...args) { (this.oyentes[evento] || []).forEach(fn => fn(...args)); }
}

const lector = new TextDecoder();

export class ConexionMqtt extends Emisor {
  constructor() {
    super();
    this.estadoConexion = 'desconectado';
    this.pendientes = new Map();   // id del comando -> {resolver, temporizador}
    this.ultimoNumero = 0;
    this.cliente = null;
  }

  tema(sufijo) { return `${CONFIG.prefijo}/${sufijo}`; }

  iniciar() {
    if (!window.mqtt) {
      this.cambiarEstado('error');
      return;
    }
    this.cambiarEstado('conectando');
    const id = 'inv-web-' + Math.random().toString(16).slice(2, 10);
    this.cliente = window.mqtt.connect(CONFIG.broker, {
      clientId: id, clean: true, reconnectPeriod: 4000, connectTimeout: 12000, keepalive: 45,
    });
    this.cliente.on('connect', () => {
      this.cambiarEstado('conectado');
      const temas = ['estado', 'config', 'historial', 'eventos', 'devkit/online', 'cam/online', 'foto', 'resp'];
      this.cliente.subscribe(temas.map(t => this.tema(t)), { qos: 0 });
    });
    this.cliente.on('reconnect', () => this.cambiarEstado('conectando'));
    this.cliente.on('offline', () => this.cambiarEstado('desconectado'));
    this.cliente.on('error', () => this.cambiarEstado('desconectado'));
    this.cliente.on('message', (tema, datos) => this.recibir(tema, datos));
  }

  detener() {
    if (this.cliente) this.cliente.end(true);
    this.cliente = null;
    this.cambiarEstado('desconectado');
  }

  cambiarEstado(e) {
    if (this.estadoConexion === e) return;
    this.estadoConexion = e;
    this.emitir('conexion', e);
  }

  recibir(tema, datos) {
    const sufijo = tema.slice(CONFIG.prefijo.length + 1);
    if (sufijo === 'foto') {
      if (datos.length > 28) this.emitir('fotoCifrada', new Uint8Array(datos));
      return;
    }
    const txt = lector.decode(datos);
    if (sufijo === 'devkit/online' || sufijo === 'cam/online') {
      this.emitir('online', sufijo.split('/')[0], txt === '1');
      return;
    }
    let obj;
    try { obj = JSON.parse(txt); } catch { return; }   // mensaje roto o ajeno: ignorar
    if (sufijo === 'resp') {
      const p = this.pendientes.get(String(obj.n));
      if (p) {
        clearTimeout(p.temporizador);
        this.pendientes.delete(String(obj.n));
        p.resolver({ ok: !!obj.ok, txt: String(obj.txt || '') });
      }
      return;
    }
    if (['estado', 'config', 'historial', 'eventos'].includes(sufijo)) this.emitir(sufijo, obj);
  }

  // Envía un comando firmado. Devuelve una promesa con {ok, txt}.
  async comando(c) {
    if (!hayClave()) return { ok: false, txt: 'Primero escribe la clave en Ajustes.' };
    if (this.estadoConexion !== 'conectado') return { ok: false, txt: 'Sin conexión con el servidor.' };
    // Número = hora en ms (la DevKit rechaza números viejos o repetidos)
    const n = String(Math.max(Date.now(), this.ultimoNumero + 1));
    this.ultimoNumero = Number(n);
    const f = await firmar(c, n);
    return new Promise(resolver => {
      const temporizador = setTimeout(() => {
        this.pendientes.delete(n);
        resolver({ ok: false, txt: 'La DevKit no respondió. ¿Está encendida y con internet?' });
      }, 15000);
      this.pendientes.set(n, { resolver, temporizador });
      this.cliente.publish(this.tema('cmd'), JSON.stringify({ c, n, f }), { qos: 0 });
    });
  }
}
