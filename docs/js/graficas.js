// Gráficas en SVG, hechas a mano (sin librerías).
// Reglas de diseño: líneas de 2 px, cuadrícula de 1 px muy suave, un solo eje Y
// por gráfica, el texto nunca va del color de la serie, y un cursor compartido:
// al mover el mouse (o el dedo) sobre una gráfica, todas marcan la misma hora y
// un solo cuadro muestra todos los valores de ese momento.

const NS = 'http://www.w3.org/2000/svg';

function el(tag, attrs = {}, padre) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  if (padre) padre.appendChild(e);
  return e;
}

function texto(padre, x, y, contenido, attrs = {}) {
  const t = el('text', { x, y, ...attrs }, padre);
  t.textContent = contenido;
  return t;
}

// ---------- Formatos ----------
const fmtHora = new Intl.DateTimeFormat('es-CO', { hour: 'numeric', minute: '2-digit' });
const fmtDia = new Intl.DateTimeFormat('es-CO', { weekday: 'short', day: 'numeric' });
const fmtDiaMes = new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short' });
const fmtCompleto = new Intl.DateTimeFormat('es-CO', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export const formatoFecha = (ts) => fmtCompleto.format(new Date(ts * 1000));
export const formatoHora = (ts) => fmtHora.format(new Date(ts * 1000));

export function num(v, decimales = 0) {
  if (v == null || Number.isNaN(v)) return '—';
  return v.toLocaleString('es-CO', { minimumFractionDigits: decimales, maximumFractionDigits: decimales });
}

// ---------- Escalas ----------
// Marcas "bonitas" del eje Y (números redondos)
export function ticksBonitos(min, max, cuantas = 4) {
  if (min === max) { min -= 1; max += 1; }
  const crudo = (max - min) / cuantas;
  const pot = Math.pow(10, Math.floor(Math.log10(crudo)));
  const paso = [1, 2, 2.5, 5, 10].map(f => f * pot).find(p => p >= crudo) || 10 * pot;
  const ini = Math.floor(min / paso) * paso, fin = Math.ceil(max / paso) * paso;
  const ticks = [];
  for (let v = ini; v <= fin + paso / 1000; v += paso) ticks.push(Math.round(v * 1000) / 1000);
  return { ticks, min: ini, max: fin };
}

// Marcas del eje de tiempo según el rango
function ticksTiempo(desde, hasta, ancho) {
  const pasos = [300, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172800, 604800];
  const maxTicks = Math.max(2, Math.floor(ancho / 80));
  const paso = pasos.find(p => (hasta - desde) / p <= maxTicks) || 604800;
  const offset = new Date().getTimezoneOffset() * 60;   // alinear a la hora local
  const ticks = [];
  let t = Math.ceil((desde - offset) / paso) * paso + offset;
  for (; t <= hasta; t += paso) ticks.push(t);
  const fmt = paso >= 86400
    ? (ts) => (hasta - desde > 8 * 86400 ? fmtDiaMes : fmtDia).format(new Date(ts * 1000))
    : (ts) => fmtHora.format(new Date(ts * 1000));
  return { ticks, fmt };
}

// Reduce puntos si hay más que píxeles (promedia por columna)
function reducir(serie, campo, desde, hasta, ancho) {
  const pts = serie.filter(m => m[campo] != null);
  const maxPts = Math.max(50, Math.floor(ancho / 1.5));
  if (pts.length <= maxPts) return pts.map(m => ({ ts: m.ts, v: m[campo] }));
  const tam = (hasta - desde) / maxPts;
  const grupos = new Map();
  for (const m of pts) {
    const k = Math.floor((m.ts - desde) / tam);
    const g = grupos.get(k) || { s: 0, n: 0, ts: 0 };
    g.s += m[campo]; g.n++; g.ts += m.ts;
    grupos.set(k, g);
  }
  return [...grupos.values()].map(g => ({ ts: g.ts / g.n, v: g.s / g.n })).sort((a, b) => a.ts - b.ts);
}

// Separación máxima entre puntos antes de cortar la línea (hueco = sin datos)
function huecoMaximo(pts) {
  if (pts.length < 3) return 1800;
  const difs = [];
  for (let i = 1; i < pts.length; i++) difs.push(pts[i].ts - pts[i - 1].ts);
  difs.sort((a, b) => a - b);
  return Math.max(900, difs[Math.floor(difs.length / 2)] * 3);
}

// Punto más cercano a una hora (o null si está muy lejos)
export function cercano(serie, ts, campo, tolerancia = 1800) {
  let mejor = null, dist = Infinity;
  for (const m of serie) {
    if (campo && m[campo] == null) continue;
    const d = Math.abs(m.ts - ts);
    if (d < dist) { dist = d; mejor = m; }
  }
  return dist <= tolerancia ? mejor : null;
}

// ---------- Cursor compartido + cuadro de valores ----------
export class Cursor {
  constructor(tooltip) {
    this.tooltip = tooltip;
    this.graficas = [];
    this.describir = null;   // función(ts) -> {titulo, filas:[{color, valor, etiqueta}]}
  }
  agregar(g) { this.graficas.push(g); g.cursor = this; }
  limpiar() { this.graficas = []; }

  mover(ts, x, y) {
    this.graficas.forEach(g => g.marcar(ts));
    if (!this.describir) return;
    const d = this.describir(ts);
    if (!d) return this.ocultar();
    const tt = this.tooltip;
    tt.replaceChildren();
    const tit = document.createElement('div');
    tit.className = 'tt-titulo';
    tit.textContent = d.titulo;
    tt.appendChild(tit);
    for (const f of d.filas) {
      const fila = document.createElement('div');
      fila.className = 'tt-fila';
      const clave = document.createElement('span');
      clave.className = 'tt-clave';
      if (f.color) clave.style.background = f.color; else clave.classList.add('tt-clave-vacia');
      const val = document.createElement('strong');
      val.textContent = f.valor;
      const et = document.createElement('span');
      et.className = 'tt-etiqueta';
      et.textContent = f.etiqueta;
      fila.append(clave, val, et);
      tt.appendChild(fila);
    }
    tt.hidden = false;
    // Posición: al lado del puntero, sin salirse de la pantalla
    const r = tt.getBoundingClientRect();
    let left = x + 16, top = y + 16;
    if (left + r.width > window.innerWidth - 8) left = x - r.width - 16;
    if (top + r.height > window.innerHeight - 8) top = y - r.height - 16;
    tt.style.left = Math.max(8, left) + 'px';
    tt.style.top = Math.max(8, top) + 'px';
  }

  ocultar() {
    this.tooltip.hidden = true;
    this.graficas.forEach(g => g.desmarcar());
  }
}

// ---------- Gráfica de línea (una variable) ----------
// opciones: {campo, color, unidad, decimales, alto, refs:[{y, etiqueta}], banda:{y0, y1, etiqueta},
//            yMin, yMax, marcas:[ts] (riegos), etiquetaMarcas, nombre}
export class GraficaLinea {
  constructor(contenedor, opciones) {
    this.cont = contenedor;
    this.op = { alto: 170, decimales: 0, ...opciones };
    this.cursor = null;
    this.svg = null;
    this.serie = [];
    this.pts = [];
    contenedor.classList.add('grafica');
    contenedor.tabIndex = 0;
    contenedor.setAttribute('role', 'img');
    this.instalarEventos();
  }

  dibujar(serie, desde, hasta) {
    const op = this.op;
    this.serie = serie; this.desde = desde; this.hasta = hasta;
    const ancho = Math.max(280, this.cont.clientWidth || 600);
    const alto = op.alto;
    const m = { izq: 38, der: 64, arr: 10, aba: 24 };
    this.m = m; this.ancho = ancho;
    const pts = reducir(serie, op.campo, desde, hasta, ancho - m.izq - m.der);
    this.pts = pts;

    // Dominio Y: datos + líneas de referencia, con márgenes
    const valores = pts.map(p => p.v);
    (op.refs || []).forEach(r => valores.push(r.y));
    if (op.banda) valores.push(op.banda.y0, op.banda.y1);
    let yMin = Math.min(...valores), yMax = Math.max(...valores);
    if (!isFinite(yMin)) { yMin = op.yMin ?? 0; yMax = op.yMax ?? 100; }
    if (op.yMin != null) yMin = Math.max(op.yMin, Math.min(yMin, op.yMin + 0));
    if (op.yMax != null) yMax = Math.min(op.yMax, yMax);
    const pad = (yMax - yMin) * 0.08 || 1;
    const esc = ticksBonitos(Math.max(op.yMin ?? -Infinity, yMin - pad), Math.min(op.yMax ?? Infinity, yMax + pad), 4);
    this.yMin = esc.min; this.yMax = esc.max;

    const X = (ts) => m.izq + (ts - desde) / (hasta - desde) * (ancho - m.izq - m.der);
    const Y = (v) => m.arr + (1 - (v - esc.min) / (esc.max - esc.min)) * (alto - m.arr - m.aba);
    this.X = X; this.Y = Y;

    const svg = el('svg', { viewBox: `0 0 ${ancho} ${alto}`, width: ancho, height: alto, class: 'svg-grafica' });

    // Banda ideal (rango recomendado para la planta)
    if (op.banda) {
      const y0 = Y(Math.min(op.banda.y1, esc.max)), y1 = Y(Math.max(op.banda.y0, esc.min));
      if (y1 > y0) {
        el('rect', { x: m.izq, y: y0, width: ancho - m.izq - m.der, height: y1 - y0, class: 'banda-ideal' }, svg);
        texto(svg, m.izq + 6, y0 + 13, op.banda.etiqueta, { class: 'txt-banda' });
      }
    }
    // Cuadrícula y eje Y
    for (const t of esc.ticks) {
      el('line', { x1: m.izq, x2: ancho - m.der, y1: Y(t), y2: Y(t), class: 'grid' }, svg);
      texto(svg, m.izq - 6, Y(t) + 4, num(t), { class: 'txt-eje', 'text-anchor': 'end' });
    }
    // Eje X
    const tt = ticksTiempo(desde, hasta, ancho - m.izq - m.der);
    el('line', { x1: m.izq, x2: ancho - m.der, y1: alto - m.aba, y2: alto - m.aba, class: 'eje' }, svg);
    for (const t of tt.ticks) {
      texto(svg, X(t), alto - 6, tt.fmt(t), { class: 'txt-eje', 'text-anchor': 'middle' });
    }
    // Líneas de referencia (umbrales del control), con etiqueta a la derecha.
    // Si dos etiquetas quedan muy juntas (p. ej. 29° y 27°), se separan:
    // la de arriba sube y la de abajo baja, para que no se pisen.
    const refs = (op.refs || []).filter(r => r.y >= esc.min && r.y <= esc.max)
      .map(r => ({ ...r, py: Y(r.y), ty: Y(r.y) + 4 })).sort((a, b) => a.py - b.py);
    for (let i = 1; i < refs.length; i++) {
      const falta = 12 - (refs[i].ty - refs[i - 1].ty);
      if (falta > 0) { refs[i - 1].ty -= falta / 2; refs[i].ty += falta / 2; }
    }
    for (const r of refs) {
      el('line', { x1: m.izq, x2: ancho - m.der, y1: r.py, y2: r.py, class: 'ref' }, svg);
      texto(svg, ancho - m.der + 6, r.ty, r.etiqueta, { class: 'txt-ref' });
    }
    // Marcas de riego (línea vertical tenue + gota abajo)
    for (const ts of op.marcas || []) {
      if (ts < desde || ts > hasta) continue;
      el('line', { x1: X(ts), x2: X(ts), y1: m.arr, y2: alto - m.aba, class: 'marca-linea' }, svg);
      el('path', { d: gota(X(ts), alto - m.aba - 2), class: 'marca-gota' }, svg);
    }

    // Línea + área suave (cortada en los huecos sin datos)
    const hueco = huecoMaximo(pts);
    let d = '', area = '', tramo = [];
    const cerrarTramo = () => {
      if (tramo.length === 0) return;
      const linea = tramo.map((p, i) => `${i ? 'L' : 'M'}${X(p.ts).toFixed(1)},${Y(p.v).toFixed(1)}`).join('');
      d += linea;
      area += linea + `L${X(tramo[tramo.length - 1].ts).toFixed(1)},${alto - m.aba}L${X(tramo[0].ts).toFixed(1)},${alto - m.aba}Z`;
      if (tramo.length === 1) d += `m-1,0h2`;   // punto suelto visible
      tramo = [];
    };
    pts.forEach((p, i) => {
      if (i && p.ts - pts[i - 1].ts > hueco) cerrarTramo();
      tramo.push(p);
    });
    cerrarTramo();
    el('path', { d: area, fill: op.color, class: 'area' }, svg);
    el('path', { d, stroke: op.color, class: 'linea' }, svg);

    // Punto final con su valor (etiqueta directa solo en el último dato)
    const ult = pts[pts.length - 1];
    if (ult) {
      el('circle', { cx: X(ult.ts), cy: Y(ult.v), r: 4, fill: op.color, class: 'punto' }, svg);
    }

    // Capa del cursor
    this.capaCursor = el('g', { class: 'capa-cursor', visibility: 'hidden' }, svg);
    this.lineaCursor = el('line', { y1: m.arr, y2: alto - m.aba, class: 'cursor-linea' }, this.capaCursor);
    this.puntoCursor = el('circle', { r: 4, fill: op.color, class: 'punto' }, this.capaCursor);

    if (!pts.length) {
      texto(svg, ancho / 2, alto / 2, 'Sin datos en este rango', { class: 'txt-vacio', 'text-anchor': 'middle' });
    }

    this.cont.replaceChildren(svg);
    this.svg = svg;
    const resumen = pts.length
      ? `${op.nombre}: ${pts.length} datos, de ${num(Math.min(...valores.slice(0, pts.length)), op.decimales)} a ${num(Math.max(...valores.slice(0, pts.length)), op.decimales)} ${op.unidad}`
      : `${op.nombre}: sin datos`;
    this.cont.setAttribute('aria-label', resumen + '. Usa las flechas para recorrer los datos.');
  }

  marcar(ts) {
    if (!this.svg || ts < this.desde || ts > this.hasta) return this.desmarcar();
    const x = this.X(ts);
    this.lineaCursor.setAttribute('x1', x);
    this.lineaCursor.setAttribute('x2', x);
    const p = cercanoPts(this.pts, ts, huecoMaximo(this.pts));
    if (p) {
      this.puntoCursor.setAttribute('cx', this.X(p.ts));
      this.puntoCursor.setAttribute('cy', this.Y(p.v));
      this.puntoCursor.setAttribute('visibility', 'visible');
    } else {
      this.puntoCursor.setAttribute('visibility', 'hidden');
    }
    this.capaCursor.setAttribute('visibility', 'visible');
  }

  desmarcar() { this.capaCursor?.setAttribute('visibility', 'hidden'); }

  // Hora correspondiente a una posición x del puntero
  tsDesdeX(clientX) {
    const r = this.svg.getBoundingClientRect();
    const x = (clientX - r.left) * (this.ancho / r.width);
    const frac = (x - this.m.izq) / (this.ancho - this.m.izq - this.m.der);
    return this.desde + Math.min(1, Math.max(0, frac)) * (this.hasta - this.desde);
  }

  instalarEventos() {
    const c = this.cont;
    c.addEventListener('pointermove', (e) => {
      if (!this.svg || !this.cursor) return;
      this.tsTeclado = null;
      this.cursor.mover(this.tsDesdeX(e.clientX), e.clientX, e.clientY);
    });
    c.addEventListener('pointerleave', () => this.cursor?.ocultar());
    // Teclado: flechas recorren los datos; Esc oculta
    c.addEventListener('keydown', (e) => {
      if (!this.cursor || !this.pts.length) return;
      if (e.key === 'Escape') { this.cursor.ocultar(); this.tsTeclado = null; return; }
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      let i = this.tsTeclado == null ? this.pts.length - 1
        : this.pts.findIndex(p => p.ts >= this.tsTeclado);
      if (this.tsTeclado != null) i += e.key === 'ArrowRight' ? 1 : -1;
      i = Math.max(0, Math.min(this.pts.length - 1, i));
      this.tsTeclado = this.pts[i].ts;
      const r = c.getBoundingClientRect();
      const x = r.left + this.X(this.tsTeclado) * (r.width / this.ancho);
      this.cursor.mover(this.tsTeclado, x, r.top + 20);
    });
    c.addEventListener('blur', () => { this.tsTeclado = null; this.cursor?.ocultar(); });
  }
}

function cercanoPts(pts, ts, tol) {
  let mejor = null, dist = Infinity;
  for (const p of pts) { const d = Math.abs(p.ts - ts); if (d < dist) { dist = d; mejor = p; } }
  return dist <= tol ? mejor : null;
}

function gota(x, y) {
  // Gota de agua pequeña (8 px de alto) apoyada en el eje
  return `M${x},${y - 9} C${x + 4},${y - 4} ${x + 4},${y} ${x},${y} C${x - 4},${y} ${x - 4},${y - 4} ${x},${y - 9}Z`;
}

// ---------- Franja de actividad: ventilador, riegos y movimiento ----------
export class FranjaActividad {
  constructor(contenedor) {
    this.cont = contenedor;
    contenedor.classList.add('grafica');
    contenedor.tabIndex = 0;
    contenedor.setAttribute('role', 'img');
    this.cursor = null;
    contenedor.addEventListener('pointermove', (e) => {
      if (!this.svg || !this.cursor) return;
      const r = this.svg.getBoundingClientRect();
      const x = (e.clientX - r.left) * (this.ancho / r.width);
      const frac = (x - this.m.izq) / (this.ancho - this.m.izq - this.m.der);
      this.cursor.mover(this.desde + Math.min(1, Math.max(0, frac)) * (this.hasta - this.desde), e.clientX, e.clientY);
    });
    contenedor.addEventListener('pointerleave', () => this.cursor?.ocultar());
  }

  // filas: [{nombre, tipo:'tramos'|'marcas', datos}] (tramos: [{ts, v(0-100)}], marcas: [ts])
  dibujar(filas, desde, hasta) {
    this.desde = desde; this.hasta = hasta;
    const ancho = Math.max(280, this.cont.clientWidth || 600);
    const altoFila = 26;
    const m = { izq: 92, der: 64, arr: 6, aba: 4 };
    this.m = m; this.ancho = ancho;
    const alto = m.arr + filas.length * altoFila + m.aba;
    const X = (ts) => m.izq + (ts - desde) / (hasta - desde) * (ancho - m.izq - m.der);
    this.X = X;
    const svg = el('svg', { viewBox: `0 0 ${ancho} ${alto}`, width: ancho, height: alto, class: 'svg-grafica' });
    filas.forEach((f, i) => {
      const y = m.arr + i * altoFila;
      texto(svg, 0, y + 17, f.nombre, { class: 'txt-fila' });
      el('rect', { x: m.izq, y: y + 7, width: ancho - m.izq - m.der, height: 12, rx: 3, class: 'pista' }, svg);
      if (f.tipo === 'tramos') {
        // cada dato pinta su tramo hasta el siguiente; la opacidad = % del tiempo prendido
        const d = f.datos;
        for (let k = 0; k < d.length; k++) {
          if (!d[k].v) continue;
          const fin = Math.min(d[k + 1]?.ts ?? d[k].ts + 300, d[k].ts + 900);
          const x0 = X(Math.max(desde, d[k].ts - (d[k].paso || 0))), x1 = X(Math.min(hasta, fin));
          if (x1 <= m.izq) continue;
          el('rect', { x: x0, y: y + 7, width: Math.max(1.5, x1 - x0), height: 12,
                       class: 'tramo-act', 'fill-opacity': (0.35 + 0.65 * d[k].v / 100).toFixed(2) }, svg);
        }
      } else {
        for (const ts of f.datos) {
          if (ts < desde || ts > hasta) continue;
          el('rect', { x: X(ts) - 1.5, y: y + 4, width: 3, height: 18, rx: 1.5, class: 'marca-act' }, svg);
        }
      }
      texto(svg, ancho - m.der + 6, y + 17, f.resumen || '', { class: 'txt-ref' });
    });
    this.capaCursor = el('line', { y1: 0, y2: alto, class: 'cursor-linea', visibility: 'hidden' }, svg);
    this.cont.replaceChildren(svg);
    this.svg = svg;
    this.cont.setAttribute('aria-label', 'Actividad: ' + filas.map(f => `${f.nombre} ${f.resumen || ''}`).join(', '));
  }

  marcar(ts) {
    if (!this.svg || ts < this.desde || ts > this.hasta) return this.desmarcar();
    this.capaCursor.setAttribute('x1', this.X(ts));
    this.capaCursor.setAttribute('x2', this.X(ts));
    this.capaCursor.setAttribute('visibility', 'visible');
  }
  desmarcar() { this.capaCursor?.setAttribute('visibility', 'hidden'); }
}

// ---------- Mini línea para las tarjetas (sparkline) ----------
export function sparkline(contenedor, serie, campo, color, desde, hasta) {
  const ancho = Math.max(120, contenedor.clientWidth), alto = 44;
  const pts = serie.filter(m => m[campo] != null);
  const svg = el('svg', { viewBox: `0 0 ${ancho} ${alto}`, width: ancho, height: alto, class: 'spark', 'aria-hidden': 'true' });
  if (pts.length >= 2) {
    const vals = pts.map(p => p[campo]);
    let min = Math.min(...vals), max = Math.max(...vals);
    if (max - min < 1) { min -= 0.5; max += 0.5; }
    const X = (ts) => 2 + (ts - desde) / (hasta - desde) * (ancho - 8);
    const Y = (v) => 4 + (1 - (v - min) / (max - min)) * (alto - 8);
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.ts).toFixed(1)},${Y(p[campo]).toFixed(1)}`).join('');
    const inicio = X(pts[0].ts);
    const fin = X(pts[pts.length - 1].ts);
    el('path', { d: d + ' L' + fin + ',' + alto + ' H' + inicio + ' Z', fill: color, opacity: 0.12 }, svg);
    el('path', { d, stroke: color, class: 'linea spark-linea' }, svg);
    const u = pts[pts.length - 1];
    el('circle', { cx: X(u.ts), cy: Y(u[campo]), r: 3, fill: color, class: 'punto' }, svg);
  }
  contenedor.replaceChildren(svg);
}

// ---------- Barra segmentada (partes de un todo: bajo / ideal / alto) ----------
export function barraSegmentos(contenedor, partes) {
  const total = partes.reduce((a, p) => a + p.valor, 0) || 1;
  const barra = document.createElement('div');
  barra.className = 'segmentos';
  barra.setAttribute('role', 'img');
  barra.setAttribute('aria-label', partes.map(p => `${p.nombre} ${Math.round(p.valor / total * 100)} %`).join(', '));
  for (const p of partes) {
    if (p.valor <= 0) continue;
    const s = document.createElement('span');
    s.style.flexGrow = p.valor;
    s.style.background = p.color;
    s.title = `${p.nombre}: ${Math.round(p.valor / total * 100)} %`;
    barra.appendChild(s);
  }
  const leyenda = document.createElement('div');
  leyenda.className = 'leyenda';
  for (const p of partes) {
    const item = document.createElement('span');
    const sw = document.createElement('i');
    sw.style.background = p.color;
    const t = document.createElement('span');
    t.textContent = `${p.nombre}: ${Math.round(p.valor / total * 100)} %`;
    item.append(sw, t);
    leyenda.appendChild(item);
  }
  contenedor.replaceChildren(barra, leyenda);
}

// ---------- Columnas por hora del día (perfil diario) ----------
export function columnasHora(contenedor, valores, { color, unidad, decimales = 1, resaltar }, tooltip) {
  const ancho = Math.max(280, contenedor.clientWidth || 600), alto = 170;
  const m = { izq: 34, der: 8, arr: 10, aba: 22 };
  const definidos = valores.filter(v => v != null);
  if (!definidos.length) {
    contenedor.replaceChildren(Object.assign(document.createElement('p'), { className: 'vacio', textContent: 'Todavía no hay datos suficientes.' }));
    return;
  }
  const esc = ticksBonitos(Math.min(...definidos) - 1, Math.max(...definidos) + 0.5, 4);
  const Y = (v) => m.arr + (1 - (v - esc.min) / (esc.max - esc.min)) * (alto - m.arr - m.aba);
  const banda = (ancho - m.izq - m.der) / 24;
  const anchoBarra = Math.min(24, banda - 2);
  const svg = el('svg', { viewBox: `0 0 ${ancho} ${alto}`, width: ancho, height: alto, class: 'svg-grafica' });
  for (const t of esc.ticks) {
    el('line', { x1: m.izq, x2: ancho - m.der, y1: Y(t), y2: Y(t), class: 'grid' }, svg);
    texto(svg, m.izq - 6, Y(t) + 4, num(t), { class: 'txt-eje', 'text-anchor': 'end' });
  }
  const base = alto - m.aba;
  el('line', { x1: m.izq, x2: ancho - m.der, y1: base, y2: base, class: 'eje' }, svg);
  valores.forEach((v, h) => {
    const cx = m.izq + banda * h + banda / 2;
    if (h % 3 === 0) texto(svg, cx, alto - 6, `${h}h`, { class: 'txt-eje', 'text-anchor': 'middle' });
    if (v == null) return;
    const y = Y(v), x = cx - anchoBarra / 2, r = Math.min(4, anchoBarra / 2, base - y);
    // columna con la punta redondeada (4 px) y la base recta
    const d = `M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + anchoBarra - r}Q${x + anchoBarra},${y} ${x + anchoBarra},${y + r}V${base}Z`;
    const col = el('path', { d, fill: color, class: 'columna' + (h === resaltar ? ' resaltada' : ''), tabindex: 0 }, svg);
    const golpe = el('rect', { x: m.izq + banda * h, y: m.arr, width: banda, height: base - m.arr, fill: 'transparent' }, svg);
    const mostrar = (e) => {
      tooltip.replaceChildren();
      const tit = document.createElement('div'); tit.className = 'tt-titulo'; tit.textContent = `${h}:00 – ${h}:59`;
      const fila = document.createElement('div'); fila.className = 'tt-fila';
      const cl = document.createElement('span'); cl.className = 'tt-clave'; cl.style.background = color;
      const val = document.createElement('strong'); val.textContent = `${num(v, decimales)} ${unidad}`;
      const et = document.createElement('span'); et.className = 'tt-etiqueta'; et.textContent = 'promedio';
      fila.append(cl, val, et);
      tooltip.append(tit, fila);
      tooltip.hidden = false;
      const rr = (e.clientX != null ? { x: e.clientX, y: e.clientY } : (() => { const b = col.getBoundingClientRect(); return { x: b.right, y: b.top }; })());
      tooltip.style.left = Math.min(window.innerWidth - 180, rr.x + 14) + 'px';
      tooltip.style.top = (rr.y + 14) + 'px';
      col.classList.add('hover');
    };
    const esconder = () => { tooltip.hidden = true; col.classList.remove('hover'); };
    golpe.addEventListener('pointermove', mostrar);
    golpe.addEventListener('pointerleave', esconder);
    col.addEventListener('focus', mostrar);
    col.addEventListener('blur', esconder);
  });
  contenedor.replaceChildren(svg);
}
