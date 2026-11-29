// Almacén de datos de la página.
//  - muestras5: una muestra cada 5 min (la manda la DevKit en "historial"; 24 h).
//    La página la va GUARDANDO en el navegador: así junta semanas de historial,
//    aunque la DevKit solo recuerde 24 h (y las pierda al reiniciarse).
//  - vivo: cada estado que llega (~cada 10 s), solo las últimas 6 h. Sirve para
//    ver con detalle la última hora. Al pasar 6 h se resume en muestras de 5 min.
//  - eventos: riegos, ventilador, movimiento... (los últimos 1000).
// Formato de una muestra: {ts (segundos), t, h, s, v (% ventilador), r (riegos), mv (movimiento)}

const PASO = 300;                 // 5 min
const VIVO_MAX_S = 6 * 3600;      // 6 h de detalle
const GUARDAR_MAX_S = 45 * 86400; // se guardan 45 días
const MAX_EVENTOS = 1000;

// Quita eventos repetidos y los deja ordenados por hora.
// Por qué: la DevKit reenvía sus últimos 40 eventos cada vez que pasa algo nuevo,
// y la hora de cada uno puede variar ±1 s entre un envío y otro (web.ino la
// calcula juntando millis() y time(), que no avanzan sincronizados). Así, el
// mismo riego llegaba con 1 s de diferencia y se contaba dos o tres veces.
// Regla: mismo tipo y mismo texto a 2 s o menos = es el mismo evento.
function sinRepetidos(eventos) {
  const ordenados = eventos.slice().sort((a, b) => a.ts - b.ts);
  const ultimaHora = new Map();   // "tipo|texto" -> hora del último que se guardó
  const salida = [];
  for (const e of ordenados) {
    const k = `${e.tipo}|${e.txt}`;
    const previa = ultimaHora.get(k);
    if (previa != null && e.ts - previa <= 2) continue;   // repetido: se salta
    ultimaHora.set(k, e.ts);
    salida.push(e);
  }
  return salida;
}

export class Datos {
  // espacio: nombre para localStorage ('inv' real, null = no guardar, p. ej. demo)
  constructor(espacio) {
    this.espacio = espacio;
    this.muestras5 = [];
    this.vivo = [];
    this.eventos = [];
    this.estado = null;
    this.estadoRecibido = 0;   // ms (Date.now) en que llegó el último estado
    this.config = null;
    this.ultimoVivoRiegos = null;
    this.temporizadorGuardar = null;
    this.cargar();
  }

  // ---------- Persistencia ----------
  clave(nombre) { return `${this.espacio}.${nombre}`; }

  cargar() {
    if (!this.espacio) return;
    try {
      this.muestras5 = JSON.parse(localStorage.getItem(this.clave('muestras5')) || '[]');
      this.vivo = JSON.parse(localStorage.getItem(this.clave('vivo')) || '[]');
      // sinRepetidos: limpia también los repetidos que se guardaron antes del arreglo
      this.eventos = sinRepetidos(JSON.parse(localStorage.getItem(this.clave('eventos')) || '[]'));
      this.config = JSON.parse(localStorage.getItem(this.clave('config')) || 'null');
      const e = JSON.parse(localStorage.getItem(this.clave('estado')) || 'null');
      if (e) { this.estado = e.estado; this.estadoRecibido = e.recibido; }
    } catch {
      this.muestras5 = []; this.vivo = []; this.eventos = [];
    }
  }

  guardarPronto() {
    if (!this.espacio || this.temporizadorGuardar) return;
    this.temporizadorGuardar = setTimeout(() => {
      this.temporizadorGuardar = null;
      this.guardarYa();
    }, 2000);
  }

  guardarYa() {
    if (!this.espacio) return;
    try {
      localStorage.setItem(this.clave('muestras5'), JSON.stringify(this.muestras5));
      localStorage.setItem(this.clave('vivo'), JSON.stringify(this.vivo));
      localStorage.setItem(this.clave('eventos'), JSON.stringify(this.eventos));
      localStorage.setItem(this.clave('config'), JSON.stringify(this.config));
      localStorage.setItem(this.clave('estado'), JSON.stringify({ estado: this.estado, recibido: this.estadoRecibido }));
    } catch { /* almacenamiento lleno: se sigue funcionando en memoria */ }
  }

  borrarTodo() {
    this.muestras5 = []; this.vivo = []; this.eventos = [];
    if (this.espacio) ['muestras5', 'vivo', 'eventos', 'estado'].forEach(n => localStorage.removeItem(this.clave(n)));
  }

  // ---------- Respaldo (pasar el historial a otro navegador o computador) ----------
  // Arma un objeto con todo lo guardado. NO incluye la clave MQTT (esa se escribe
  // a mano en Ajustes), así que el archivo se puede pasar sin riesgo.
  respaldo() {
    return { formato: 'invernadero-respaldo', version: 1, creado: Math.round(Date.now() / 1000),
             muestras5: this.muestras5, vivo: this.vivo, eventos: this.eventos, config: this.config };
  }

  // Junta un respaldo con lo que ya hay, sin duplicar. Lo que ya estaba en este
  // navegador se conserva; del respaldo solo se agregan los datos que faltan.
  // Devuelve cuántos datos se agregaron de cada tipo.
  importar(r) {
    if (!r || r.formato !== 'invernadero-respaldo') throw new Error('El archivo no es un respaldo del invernadero.');
    const numero = (x) => (typeof x === 'number' && isFinite(x) ? x : null);
    // Deja solo los campos conocidos (por si el archivo trae algo raro)
    const limpiar = (m) => ({ ts: m.ts, t: numero(m.t), h: numero(m.h), s: numero(m.s),
                              v: numero(m.v) ?? 0, r: numero(m.r) ?? 0, mv: numero(m.mv) ?? 0 });
    const validas = (lista) => (Array.isArray(lista) ? lista : [])
      .filter(m => m && typeof m.ts === 'number' && m.ts > 1700000000).map(limpiar);

    // Muestras de 5 min: se agrega una si no hay ya otra a menos de medio paso (2,5 min)
    const casillas = new Set(this.muestras5.map(m => Math.round(m.ts / PASO)));
    let nMuestras = 0;
    for (const m of validas(r.muestras5)) {
      const k = Math.round(m.ts / PASO);
      if (casillas.has(k)) continue;
      casillas.add(k); this.muestras5.push(m); nMuestras++;
    }
    this.muestras5.sort((a, b) => a.ts - b.ts);

    // Lecturas en vivo: se agrega una si no hay otra en el mismo segundo
    const segundos = new Set(this.vivo.map(m => m.ts));
    let nVivo = 0;
    for (const m of validas(r.vivo)) {
      if (segundos.has(m.ts)) continue;
      segundos.add(m.ts); this.vivo.push(m); nVivo++;
    }
    this.vivo.sort((a, b) => a.ts - b.ts);

    // Eventos: misma regla que ponerEventos()
    const antes = this.eventos.length;
    const lista = (Array.isArray(r.eventos) ? r.eventos : [])
      .filter(e => e && typeof e.ts === 'number' && typeof e.txt === 'string')
      .map(e => [e.ts, String(e.tipo ?? ''), e.txt]);
    this.ponerEventos(lista);
    const nEventos = this.eventos.length - antes;

    if (!this.config && r.config && typeof r.config === 'object') this.config = r.config;
    this.podar();
    this.podarVivo(Math.round(Date.now() / 1000));   // lo de más de 6 h pasa a muestras de 5 min
    this.guardarYa();
    return { muestras: nMuestras, vivo: nVivo, eventos: nEventos };
  }

  // ---------- Entradas ----------
  ponerConfig(c) { this.config = c; this.guardarPronto(); }

  // Estado en vivo de la DevKit
  ponerEstado(e) {
    const ahora = Date.now();
    this.estado = e;
    // Hora del dato = la que puso la DevKit (no la de llegada): el broker guarda el
    // último estado y lo entrega al abrir la página aunque tenga horas de viejo.
    this.estadoRecibido = e.ts > 1700000000 ? Math.min(ahora, e.ts * 1000) : ahora;
    // Hora del dato: la de la DevKit si la tiene; si no, la de llegada
    const ts = e.ts > 1700000000 ? e.ts : Math.round(ahora / 1000);
    const ultimo = this.vivo[this.vivo.length - 1];
    if (!ultimo || ts - ultimo.ts >= 8) {
      const r = this.ultimoVivoRiegos == null ? 0 : Math.max(0, (e.r ?? 0) - this.ultimoVivoRiegos);
      this.ultimoVivoRiegos = e.r ?? this.ultimoVivoRiegos;
      this.vivo.push({ ts, t: e.t ?? null, h: e.h ?? null, s: e.s ?? null, v: e.v ? 100 : 0, r, mv: e.mov ? 1 : 0 });
      this.podarVivo(ts);
    }
    this.guardarPronto();
  }

  // Historial de 24 h de la DevKit: {paso, m: [[ts, t*10, h, s, v, r, mv], ...]}
  ponerHistorial(hist) {
    if (!hist || !Array.isArray(hist.m) || hist.m.length === 0) return;
    const nuevas = hist.m.map(([ts, t10, h, s, v, r, mv]) =>
      ({ ts, t: t10 == null ? null : t10 / 10, h: h ?? null, s, v, r, mv }));
    const desde = nuevas[0].ts - 1, hasta = nuevas[nuevas.length - 1].ts;
    // Lo que manda la DevKit manda: reemplaza lo que había en ese tramo
    this.muestras5 = this.muestras5.filter(m => m.ts < desde || m.ts > hasta).concat(nuevas);
    this.muestras5.sort((a, b) => a.ts - b.ts);
    this.podar();
    this.guardarPronto();
  }

  // Eventos: [[ts, tipo, texto], ...]
  ponerEventos(lista) {
    if (!Array.isArray(lista)) return;
    for (const [ts, tipo, txt] of lista) this.eventos.push({ ts, tipo, txt });
    this.eventos = sinRepetidos(this.eventos);
    if (this.eventos.length > MAX_EVENTOS) this.eventos = this.eventos.slice(-MAX_EVENTOS);
    this.guardarPronto();
  }

  // Lo que sale de las 6 h de "vivo" se resume en muestras de 5 min (si no hay ya)
  podarVivo(ahoraTs) {
    const limite = ahoraTs - VIVO_MAX_S;
    if (!this.vivo.length || this.vivo[0].ts >= limite) return;
    const viejas = this.vivo.filter(m => m.ts < limite);
    this.vivo = this.vivo.filter(m => m.ts >= limite);
    const grupos = new Map();
    for (const m of viejas) {
      const k = Math.floor(m.ts / PASO);
      (grupos.get(k) || grupos.set(k, []).get(k)).push(m);
    }
    for (const [k, g] of grupos) {
      const ts = k * PASO + PASO;
      if (this.muestras5.some(m => Math.abs(m.ts - ts) < PASO / 2)) continue;
      this.muestras5.push(resumir(g, ts));
    }
    this.muestras5.sort((a, b) => a.ts - b.ts);
  }

  podar() {
    const limite = Date.now() / 1000 - GUARDAR_MAX_S;
    if (this.muestras5.length && this.muestras5[0].ts < limite) this.muestras5 = this.muestras5.filter(m => m.ts >= limite);
  }

  // ---------- Consultas ----------
  // Serie entre dos horas (segundos): muestras de 5 min + el detalle "vivo" donde lo haya
  serie(desde, hasta) {
    const vivo = this.vivo.filter(m => m.ts >= desde && m.ts <= hasta);
    const corte = vivo.length ? vivo[0].ts - 1 : Infinity;
    const cinco = this.muestras5.filter(m => m.ts >= desde && m.ts <= hasta && m.ts < corte);
    return cinco.concat(vivo);
  }

  eventosEntre(desde, hasta) {
    return this.eventos.filter(e => e.ts >= desde && e.ts <= hasta);
  }

  // Hora del dato más reciente (segundos)
  ultimoTs() {
    const a = this.vivo[this.vivo.length - 1]?.ts || 0;
    const b = this.muestras5[this.muestras5.length - 1]?.ts || 0;
    return Math.max(a, b);
  }

  primerTs() {
    const a = this.muestras5[0]?.ts ?? Infinity;
    const b = this.vivo[0]?.ts ?? Infinity;
    return Math.min(a, b);
  }

  // ¿El estado es reciente? (si no, el invernadero está apagado o sin internet)
  estadoFresco(segundos) {
    return this.estado && Date.now() - this.estadoRecibido < segundos * 1000;
  }
}

// Promedia un grupo de muestras en una sola
export function resumir(grupo, ts) {
  const prom = (campo) => {
    const v = grupo.map(m => m[campo]).filter(x => x != null);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  const t = prom('t');
  return {
    ts,
    t: t == null ? null : Math.round(t * 10) / 10,
    h: prom('h') == null ? null : Math.round(prom('h')),
    s: prom('s') == null ? null : Math.round(prom('s')),
    v: Math.round(prom('v') ?? 0),
    r: grupo.reduce((a, m) => a + (m.r || 0), 0),
    mv: grupo.some(m => m.mv) ? 1 : 0,
  };
}

// Exportar a CSV (para Excel). Usa ; porque en español la coma es decimal.
export function aCsv(serie) {
  const fila = (m) => [
    new Date(m.ts * 1000).toLocaleString('es-CO'),
    m.t == null ? '' : String(m.t).replace('.', ','),
    m.h ?? '', m.s ?? '', m.v ?? '', m.r ?? '', m.mv ?? '',
  ].join(';');
  return 'Fecha;Temperatura (°C);Humedad aire (%);Humedad suelo (%);Ventilador (% del tiempo);Riegos;Movimiento\n' +
    serie.map(fila).join('\n');
}
