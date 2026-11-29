// Programa principal de la página: une la conexión, los datos y la interfaz.
//
// Flujo:  conexión (MQTT o demo) --eventos--> datos --> pintar la vista activa
//         botón --> conexion.comando('regar') --> respuesta --> aviso (toast)

import { CONFIG, CULTIVO } from './config.js';
import { usarClave, hayClave, descifrarFoto } from './cripto.js';
import { ConexionMqtt } from './conexion.js';
import { historialDemo } from './demo.js';
import { Datos, aCsv } from './datos.js';
import { Galeria } from './fotos.js';
import { GraficaLinea, FranjaActividad, Cursor, sparkline, barraSegmentos, columnasHora,
         num, formatoFecha, formatoHora, cercano } from './graficas.js';
import { analizar, horasRiego, horasMovimiento } from './analisis.js';

// ---------- Utilidades ----------
const $ = (sel, raiz = document) => raiz.querySelector(sel);
const $$ = (sel, raiz = document) => [...raiz.querySelectorAll(sel)];
const css = (nombre) => getComputedStyle(document.documentElement).getPropertyValue(nombre).trim();

// Crea un elemento: h('p', {class: 'x'}, 'texto', otroElemento)
function h(tag, props = {}, ...hijos) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of hijos.flat()) if (c != null && c !== false) e.append(c instanceof Node ? c : String(c));
  return e;
}
function icono(nombre, clase = '') {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  if (clase) s.setAttribute('class', clase);
  s.setAttribute('aria-hidden', 'true');
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', '#i-' + nombre);
  s.appendChild(u);
  return s;
}
function hace(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `hace ${s} s`;
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${num(s / 3600, s < 36000 ? 1 : 0)} h`;
  return `hace ${num(s / 86400, 1)} días`;
}
function duracion(seg) {
  if (seg < 60) return `${seg} s`;
  if (seg < 3600) return `${Math.ceil(seg / 60)} min`;
  return `${num(seg / 3600, 1)} h`;
}
const ahoraS = () => Math.round(Date.now() / 1000);

// ---------- Estado de la aplicación ----------
const ui = {
  vista: 'panel',
  rangoHist: 86400,
  rangoAna: 7 * 86400,
  tabla: false,
  filtroEv: 'todos',
  online: { devkit: null, cam: null },
  pendientes: new Set(),       // comandos esperando respuesta
  fotos: [],                   // galería (más nueva primero)
  fotoSel: null,               // id de la foto que se ve en grande
  fotoCifrada: null,           // última foto que no se pudo descifrar (sin clave o clave mala)
  fotoError: null,
  urls: new Map(),             // id -> URL de la imagen (para no recrearla)
  inicioRiego: null,           // cuándo vimos la bomba prenderse (para la barra de progreso)
  esperaPlanta: false,
};
// datos = lo que se MUESTRA. datosReales = lo que mandó el invernadero (se guarda en el navegador).
// Sin demo son el mismo objeto. Con demo, "datos" tiene el historial simulado + lo real en vivo,
// y "datosReales" sigue guardando todo lo real por debajo (exportar, CSV y borrar usan ese).
let conexion, datos, datosReales, galeria, modoDemo = false;
let demo = null;   // con demo: { hasta (s, fin de la simulación), pendientes: eventos que llegaron antes }

const RANGOS_HIST = [[3600, '1 h'], [6 * 3600, '6 h'], [86400, '24 h'], [7 * 86400, '7 días'], [30 * 86400, '30 días']];
const RANGOS_ANA = [[86400, '24 h'], [7 * 86400, '7 días'], [30 * 86400, '30 días']];

// ======================================================================
//  ARRANQUE
// ======================================================================
async function iniciar() {
  aplicarTema(localStorage.getItem('inv.tema') || 'sistema');
  const clave = localStorage.getItem('inv.clave');
  if (clave) { await usarClave(clave); $('#inClave').value = clave; }
  modoDemo = localStorage.getItem('inv.demo') === '1' || location.search.includes('demo');
  instalarInterfaz();
  conectar();
  irA(location.hash.slice(1) || 'panel');
  setInterval(() => pintar(), 1000);              // relojes "hace X s", barra de riego
  setInterval(() => { if (ui.vista === 'historial') pintarHistorial(); if (ui.vista === 'analisis') pintarAnalisis(); }, 30000);
}

function conectar() {
  if (conexion) conexion.detener();
  ui.online = { devkit: null, cam: null };
  ui.fotos = []; ui.fotoSel = null; ui.fotoCifrada = null; ui.fotoError = null;
  if (demo) clearTimeout(demo.espera);
  datosReales = new Datos('inv');
  datos = modoDemo ? new Datos(null) : datosReales;   // null = la demo no se guarda
  galeria = new Galeria(true);                         // las fotos siempre son las reales
  conexion = new ConexionMqtt();                       // siempre el invernadero real
  demo = null;
  if (modoDemo) {
    demo = { hasta: null, pendientes: [] };
    // Si en 5 s no llega ninguna lectura real, se arma la demo igual (sin empalme)
    demo.espera = setTimeout(() => armarDemo(null), 5000);
  }
  const conDemo = () => datos !== datosReales;

  conexion
    .on('conexion', () => pintar())
    .on('estado', (e) => {
      const antes = datos.estado;
      if (conDemo()) {
        datosReales.ponerEstado(e);
        if (!demo.hasta) armarDemo(e);   // la primera lectura real marca dónde termina la simulación
        if (e.ts && e.ts < demo.hasta) {  // lectura vieja (invernadero apagado): solo para el panel
          datos.estado = e; datos.estadoRecibido = e.ts * 1000;
        } else datos.ponerEstado(e);
      } else datos.ponerEstado(e);
      if (e.b && !antes?.b) ui.inicioRiego = Date.now();
      if (!e.b) ui.inicioRiego = null;
      pintar(); pintarDiferido();
    })
    .on('config', (c) => { datos.ponerConfig(c); if (conDemo()) datosReales.ponerConfig(c); pintar(); })
    .on('historial', (hst) => {
      // Con demo, el historial real se guarda pero no se muestra (se muestra el simulado)
      (conDemo() ? datosReales : datos).ponerHistorial(hst);
      pintarDiferido();
    })
    .on('eventos', (lista) => {
      if (conDemo()) {
        datosReales.ponerEventos(lista);
        // Se muestran solo los eventos reales de después de la simulación
        if (!demo.hasta) demo.pendientes.push(...lista);
        else datos.ponerEventos(lista.filter(([ts]) => ts > demo.hasta));
      } else datos.ponerEventos(lista);
      pintarEventos();
    })
    .on('online', (quien, valor) => { ui.online[quien] = valor; pintar(); })
    .on('foto', (f) => recibirFoto(f))
    .on('fotoCifrada', (bytes) => recibirFotoCifrada(bytes));

  conexion.iniciar();
  cargarGaleria();
  $('#swDemo').setAttribute('aria-checked', String(modoDemo));
  pintarTodo();
}

// Arma el historial simulado de la demo. Termina en la primera lectura real (si
// es reciente) y se empalma con sus valores, para que la gráfica siga sin saltos.
function armarDemo(e) {
  if (!demo || demo.hasta) return;
  clearTimeout(demo.espera);
  const ahora = ahoraS();
  const reciente = e && e.ts > 1700000000 && ahora - e.ts < 1800;
  demo.hasta = reciente ? e.ts : ahora;
  const { m, eventos } = historialDemo({ hasta: demo.hasta, final: reciente ? e : null, cfg: datos.config || {} });
  datos.ponerHistorial({ paso: 300, m });
  datos.ponerEventos(eventos);
  datos.ponerEventos(demo.pendientes.filter(([ts]) => ts > demo.hasta));
  demo.pendientes = [];
  pintarTodo();
}

// ======================================================================
//  NAVEGACIÓN
// ======================================================================
function irA(vista) {
  if (!['panel', 'historial', 'analisis', 'camara', 'ajustes'].includes(vista)) vista = 'panel';
  ui.vista = vista;
  $$('.vista').forEach(s => { s.hidden = s.id !== 'vista-' + vista; });
  $$('.pestanas a').forEach(a => {
    if (a.dataset.vista === vista) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  $('#tooltip').hidden = true;
  pintarTodo();
  window.scrollTo({ top: 0, behavior: 'instant' });
}
window.addEventListener('hashchange', () => irA(location.hash.slice(1)));

// ======================================================================
//  INTERFAZ: botones y controles (se instalan una vez)
// ======================================================================
function instalarInterfaz() {
  // Botones de comando: cualquier [data-cmd]
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cmd]');
    if (b && !b.disabled) ejecutar(b.dataset.cmd);
  });
  $('#swAuto').addEventListener('click', () => ejecutar(datos.estado?.a ? 'auto_off' : 'auto_on'));

  // Rangos de tiempo
  for (const cont of $$('[data-rangos]')) {
    const cual = cont.dataset.rangos;
    const lista = cual === 'historial' ? RANGOS_HIST : RANGOS_ANA;
    for (const [seg, nombre] of lista) {
      cont.append(h('button', { type: 'button', role: 'radio', 'data-seg': seg, onclick: () => {
        if (cual === 'historial') ui.rangoHist = seg; else ui.rangoAna = seg;
        pintarRangos(); cual === 'historial' ? pintarHistorial() : pintarAnalisis();
      } }, nombre));
    }
  }
  // Filtro de eventos
  const filtros = [['todos', 'Todos'], ['riego', 'Riegos'], ['vent', 'Ventilador'], ['movimiento', 'Movimiento'], ['auto', 'Modo'], ['sistema', 'Sistema']];
  for (const [id, nombre] of filtros) {
    $('#filtroEventos').append(h('button', { type: 'button', role: 'radio', class: 'chip-filtro', 'data-f': id,
      onclick: () => { ui.filtroEv = id; pintarEventos(); } }, nombre));
  }

  $('#btnTabla').addEventListener('click', () => { ui.tabla = !ui.tabla; pintarHistorial(); });
  $('#btnCsv').addEventListener('click', () => descargarCsv(ahoraS() - ui.rangoHist));
  $('#btnCsv2').addEventListener('click', () => descargarCsv(0));

  // Tema
  $('#btnTema').addEventListener('click', () => {
    const oscuro = document.documentElement.dataset.theme === 'dark' ||
      (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
    aplicarTema(oscuro ? 'claro' : 'oscuro');
  });
  $$('#selTema button').forEach(b => b.addEventListener('click', () => aplicarTema(b.dataset.tema)));
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => pintarTodo());

  // Clave
  $('#formClave').addEventListener('submit', async (e) => {
    e.preventDefault();
    const clave = $('#inClave').value.trim();
    if (!clave) return aviso('Escribe la clave primero.', 'error');
    localStorage.setItem('inv.clave', clave);
    await usarClave(clave);
    aviso('Clave guardada en este dispositivo.', 'ok');
    if (ui.fotoCifrada) recibirFotoCifrada(ui.fotoCifrada);
    pintarTodo();
  });
  $('#btnVerClave').addEventListener('click', () => {
    const i = $('#inClave');
    i.type = i.type === 'password' ? 'text' : 'password';
    $('#btnVerClave').textContent = i.type === 'password' ? 'Mostrar' : 'Ocultar';
  });
  $('#btnProbarClave').addEventListener('click', () => ejecutar('estado'));
  $('#btnOlvidarClave').addEventListener('click', async () => {
    localStorage.removeItem('inv.clave');
    $('#inClave').value = '';
    await usarClave(null);
    aviso('Clave borrada de este dispositivo.');
    pintarTodo();
  });

  // Demo
  $('#swDemo').addEventListener('click', () => cambiarDemo(!modoDemo));

  // Borrar datos (dos toques: el primero pide confirmar)
  let confirmar = 0;
  $('#btnBorrarDatos').addEventListener('click', async (e) => {
    if (Date.now() - confirmar > 4000) {
      confirmar = Date.now();
      e.currentTarget.textContent = 'Toca otra vez para confirmar';
      setTimeout(() => { $('#btnBorrarDatos').textContent = 'Borrar datos guardados'; }, 4000);
      return;
    }
    datosReales.borrarTodo(); await galeria.borrarTodas(); ui.fotos = [];
    $('#btnBorrarDatos').textContent = 'Borrar datos guardados';
    aviso('Datos borrados de este dispositivo.', 'ok');
    pintarTodo();
  });

  // Respaldo: pasar el historial guardado a otro computador
  $('#btnExportarRespaldo').addEventListener('click', exportarRespaldo);
  $('#btnImportarRespaldo').addEventListener('click', () => $('#inRespaldo').click());   // abre el selector de archivos
  $('#inRespaldo').addEventListener('change', async (e) => {
    const archivo = e.target.files[0];
    e.target.value = '';        // así se puede volver a elegir el mismo archivo
    if (archivo) await importarRespaldo(archivo);
  });

  // Redibujar gráficas si cambia el ancho
  let anchoPrevio = 0;
  new ResizeObserver(([e]) => {
    const w = Math.round(e.contentRect.width);
    if (Math.abs(w - anchoPrevio) > 8) { anchoPrevio = w; pintarDiferido(true); }
  }).observe($('#principal'));

  $('#infoBroker').textContent = `Servidor: ${CONFIG.broker.replace('wss://', '').replace('/mqtt', '')} · Canal: ${CONFIG.prefijo}`;
}

function cambiarDemo(activar) {
  modoDemo = activar;
  localStorage.setItem('inv.demo', activar ? '1' : '0');
  if (!activar && location.search.includes('demo')) history.replaceState(null, '', location.pathname + location.hash);
  conectar();
  aviso(activar ? 'Modo demostración: historial simulado; el estado en vivo y las fotos son reales.' : 'Mostrando solo los datos reales.', 'ok');
}

function aplicarTema(tema) {
  localStorage.setItem('inv.tema', tema);
  const raiz = document.documentElement;
  if (tema === 'claro') raiz.dataset.theme = 'light';
  else if (tema === 'oscuro') raiz.dataset.theme = 'dark';
  else delete raiz.dataset.theme;
  $$('#selTema button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.tema === tema)));
  const oscuro = raiz.dataset.theme === 'dark' || (!raiz.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
  $('#btnTema use').setAttribute('href', oscuro ? '#i-sol' : '#i-luna');
  pintarDiferido(true);
}

// ======================================================================
//  COMANDOS
// ======================================================================
const NOMBRES_CMD = { regar: 'Regar', vent_on: 'Prender ventilador', vent_off: 'Apagar ventilador',
  auto_on: 'Activar automático', auto_off: 'Desactivar automático', foto: 'Foto', planta: 'Análisis', estado: 'Prueba' };

async function ejecutar(c) {
  if (!hayClave()) {   // también en demo: los controles mueven el invernadero real
    aviso('Para controlar el invernadero escribe la clave en Ajustes.', 'error');
    location.hash = 'ajustes';
    setTimeout(() => $('#inClave').focus(), 100);
    return;
  }
  if (ui.pendientes.has(c)) return;
  ui.pendientes.add(c);
  if (c === 'planta') ui.esperaPlanta = true;
  pintar();
  const r = await conexion.comando(c);
  ui.pendientes.delete(c);
  if (c === 'planta' && !r.ok) ui.esperaPlanta = false;
  aviso(c === 'estado' && r.ok ? 'La clave es correcta: el invernadero respondió.' : r.txt, r.ok ? 'ok' : 'error');
  pintar();
}

// ---------- Avisos (toasts) ----------
function aviso(texto, tipo = 'info') {
  const t = h('div', { class: `toast ${tipo}`, role: tipo === 'error' ? 'alert' : 'status' },
    icono(tipo === 'ok' ? 'ok' : tipo === 'error' ? 'serio' : 'chispa', 'toast-icono'), h('span', {}, texto));
  $('#toasts').append(t);
  setTimeout(() => t.classList.add('sale'), 4200);
  setTimeout(() => t.remove(), 4600);
}

// ======================================================================
//  FOTOS
// ======================================================================
async function recibirFotoCifrada(bytes) {
  if (!hayClave()) { ui.fotoCifrada = bytes; ui.fotoError = 'sin-clave'; pintarFotos(); return; }
  try {
    const f = await descifrarFoto(bytes);
    ui.fotoCifrada = null; ui.fotoError = null;
    recibirFoto(f);
  } catch {
    ui.fotoCifrada = bytes; ui.fotoError = 'clave';
    pintarFotos();
  }
}

async function recibirFoto({ info, jpeg }) {
  const foto = { ...info, ts: info.ts || ahoraS(), jpeg };
  const previa = ui.fotos.find(f => f.id === foto.id);
  if (previa && previa.estado === 'listo' && foto.estado !== 'listo') return;   // mensaje retenido viejo
  ui.fotos = [foto, ...ui.fotos.filter(f => f.id !== foto.id)].sort((a, b) => b.ts - a.ts);
  if (ui.urls.has(foto.id)) { URL.revokeObjectURL(ui.urls.get(foto.id)); ui.urls.delete(foto.id); }
  ui.fotoSel = foto.id;
  if (foto.motivo === 'planta' && foto.estado !== 'analizando' && ui.esperaPlanta) {
    ui.esperaPlanta = false;
    aviso(foto.estado === 'listo' ? 'Análisis de la planta listo.' : 'No se pudo analizar la planta.', foto.estado === 'listo' ? 'ok' : 'error');
  }
  await galeria.guardar(foto);
  pintarFotos();
}

async function cargarGaleria() {
  const lista = await galeria.listar();
  const ids = new Set(ui.fotos.map(f => f.id));
  ui.fotos = ui.fotos.concat(lista.filter(f => !ids.has(f.id))).sort((a, b) => b.ts - a.ts);
  if (!ui.fotoSel && ui.fotos[0]) ui.fotoSel = ui.fotos[0].id;
  pintarFotos();
}

function urlFoto(f) {
  if (!ui.urls.has(f.id)) ui.urls.set(f.id, URL.createObjectURL(f.jpeg));
  return ui.urls.get(f.id);
}

const MOTIVOS = { foto: 'Foto pedida', movimiento: 'Movimiento detectado', planta: 'Análisis de la planta' };

// ======================================================================
//  PINTAR (actualizar la pantalla)
// ======================================================================
let diferido = null, forzarGraficas = false;
function pintarDiferido(graficas = false) {
  forzarGraficas ||= graficas;
  if (diferido) return;
  diferido = setTimeout(() => {
    diferido = null;
    if (ui.vista === 'panel') pintarPanel();
    if (ui.vista === 'historial') pintarHistorial();
    if (ui.vista === 'analisis' && forzarGraficas) pintarAnalisis();
    forzarGraficas = false;
  }, 400);
}

function pintarTodo() {
  pintar();
  pintarRangos();
  pintarEventos();
  pintarFotos();
  if (ui.vista === 'panel') pintarPanel();
  if (ui.vista === 'historial') pintarHistorial();
  if (ui.vista === 'analisis') pintarAnalisis();
  if (ui.vista === 'ajustes') pintarAjustes();
}

// Lo que cambia seguido: barra superior, aviso, controles, métricas
function pintar() {
  pintarConexiones();
  pintarAviso();
  pintarControles();
  pintarMetricas();
  if (ui.vista === 'ajustes') pintarAjustes();
}

// ¿El invernadero está conectado? Dato reciente Y el broker no avisó que se desconectó
function fresco() { return datos.estadoFresco(CONFIG.segundosSinDatos) && ui.online.devkit !== false; }

function pintarConexiones() {
  const c = conexion.estadoConexion;
  const fr = fresco();
  const items = [
    ['Servidor', c === 'conectado' ? 'ok' : c === 'conectando' ? 'espera' : 'mal',
      c === 'conectado' ? 'Conectado al servidor MQTT' : c === 'conectando' ? 'Conectando al servidor…' : 'Sin conexión con el servidor'],
    ['Invernadero', fr && ui.online.devkit !== false ? 'ok' : ui.online.devkit ? 'espera' : 'mal',
      fr ? 'La DevKit está enviando datos' : 'La DevKit no está enviando datos'],
    ['Cámara', ui.online.cam ? 'ok' : 'mal', ui.online.cam ? 'La cámara está conectada' : 'La cámara está desconectada'],
  ];
  const cont = $('#conexiones');
  cont.replaceChildren(...items.map(([nombre, est, titulo]) =>
    h('span', { class: `pastilla ${est}`, title: titulo }, h('i', { 'aria-hidden': 'true' }), h('span', {}, nombre),
      h('span', { class: 'solo-lector' }, `: ${titulo}`))));
  if (modoDemo) cont.prepend(h('span', { class: 'pastilla demo' }, 'DEMO'));
}

function pintarAviso() {
  const a = $('#aviso');
  let contenido = null, tipo = 'info';
  if (modoDemo) {
    const desde = demo?.hasta ? ` hasta las ${formatoHora(demo.hasta)}` : '';
    contenido = [h('span', {}, h('strong', {}, 'Modo demostración: '),
      `el historial${desde} (gráficas, eventos pasados y análisis) es simulado. El estado en vivo, los controles y las fotos son reales.`,
      fresco() ? '' : ' Ahora el invernadero no está enviando datos.'),
      h('button', { class: 'btn chico', type: 'button', onclick: () => cambiarDemo(false) }, 'Ver solo datos reales')];
  } else if (conexion.estadoConexion !== 'conectado') {
    contenido = [h('span', {}, conexion.estadoConexion === 'error'
      ? 'No se pudo cargar la librería de conexión. Revisa tu internet y recarga la página.'
      : 'Conectando con el servidor…')];
    tipo = 'espera';
  } else if (!fresco()) {
    const ultimo = datos.estado ? ` Último dato ${hace(Date.now() - datos.estadoRecibido)}.` : ' Todavía no ha llegado ningún dato.';
    contenido = [h('span', {}, h('strong', {}, 'El invernadero no está enviando datos.'), ` Puede estar apagado o sin internet.${ultimo}`),
      h('button', { class: 'btn chico', type: 'button', onclick: () => cambiarDemo(true) }, 'Ver demostración')];
    tipo = 'alerta';
  }
  if (!contenido) { a.hidden = true; return; }
  a.hidden = false;
  a.className = `banner ${tipo}`;
  a.replaceChildren(...contenido);
}

// ---------- Nivel de una variable respecto al rango de la cebolla ----------
function nivel(campo, v) {
  if (v == null) return null;
  const r = CULTIVO[{ t: 'temp', h: 'hum', s: 'suelo' }[campo]];
  if (campo === 't') {
    if (v >= r.critico) return ['critico', 'Muy caliente'];
    if (v > r.ideal[1]) return ['aviso', 'Cálido'];
    if (v < r.ideal[0]) return ['aviso', 'Frío'];
    return ['ok', 'Ideal'];
  }
  if (campo === 'h') {
    if (v >= r.critico) return ['serio', 'Muy húmedo'];
    if (v > r.ideal[1]) return ['aviso', 'Húmedo'];
    if (v < r.ideal[0]) return ['aviso', 'Seco'];
    return ['ok', 'Ideal'];
  }
  if (v >= r.critico) return ['serio', 'Encharcado'];
  if (v > r.ideal[1]) return ['aviso', 'Muy húmedo'];
  if (v < r.ideal[0]) return ['serio', 'Seco'];
  return ['ok', 'Ideal'];
}
const ICONO_NIVEL = { ok: 'ok', aviso: 'aviso', serio: 'serio', critico: 'critico' };

function pintarMetricas() {
  const e = datos.estado;
  const fr = fresco();
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  const serieHoy = datos.serie(hoy.getTime() / 1000, ahoraS());
  for (const art of $$('.metrica')) {
    const campo = art.dataset.var;
    const v = e ? e[campo] : null;
    const dec = campo === 't' ? 1 : 0;
    $('[data-valor]', art).textContent = v == null ? (e && campo !== 's' ? 'Error' : '—') : num(v, dec);
    art.classList.toggle('viejo', !fr);
    const chip = $('[data-chip]', art);
    const nv = nivel(campo, v);
    // Crudo al máximo (4095): con este sensor es lo normal EN EL AIRE (o desconectado)
    if (campo === 's' && e && e.sc >= 4050) {
      chip.className = 'chip serio'; chip.replaceChildren(icono('serio'), 'Seco · ¿en el aire?');
    } else if (campo !== 's' && e && v == null) {
      chip.className = 'chip critico'; chip.replaceChildren(icono('critico'), 'Error DHT11');
    } else if (nv) {
      chip.className = `chip ${nv[0]}`; chip.replaceChildren(icono(ICONO_NIVEL[nv[0]]), nv[1]);
    } else { chip.className = 'chip'; chip.replaceChildren(); }
    // Rango del día y mini gráfica de las últimas 6 h
    const vals = serieHoy.map(m => m[campo]).filter(x => x != null);
    const r = CULTIVO[{ t: 'temp', h: 'hum', s: 'suelo' }[campo]];
    $('[data-sub]', art).textContent = (vals.length ? `Hoy ${num(Math.min(...vals), dec)}–${num(Math.max(...vals), dec)}` : 'Hoy sin datos')
      + ` · ideal ${r.ideal[0]}–${r.ideal[1]}`;
    const desde = ahoraS() - 6 * 3600;
    const color = css({ t: '--s-temp', h: '--s-hum', s: '--s-suelo' }[campo]);
    if (ui.vista === 'panel') sparkline($('[data-spark]', art), datos.serie(desde, ahoraS()), campo, color, desde, ahoraS());
  }
}

function pintarControles() {
  const e = datos.estado;
  const cfg = { riegoS: 3, sueloMin: 45, esperaMin: 20, tOn: 29, tOff: 27, hOn: 80, hOff: 75, ...(datos.config || {}) };
  const fr = fresco();
  const sinClave = !hayClave();
  const listo = fr && conexion.estadoConexion === 'conectado';

  // Botones con comando: deshabilitados si el invernadero no está, y "ocupados" mientras esperan respuesta
  for (const b of $$('[data-cmd]')) {
    const c = b.dataset.cmd;
    const esCam = c === 'foto' || c === 'planta';
    b.disabled = !listo || (esCam && ui.online.cam === false) || (c === 'regar' && e?.b);
    b.classList.toggle('ocupado', ui.pendientes.has(c) || (c === 'planta' && ui.esperaPlanta));
    b.setAttribute('aria-busy', String(ui.pendientes.has(c)));
  }
  $('#btnRegar span').textContent = e?.b ? 'Regando…' : `Regar ${cfg.riegoS} s`;

  // Modo automático
  const sw = $('#swAuto');
  sw.setAttribute('aria-checked', String(!!e?.a));
  sw.disabled = !listo;
  sw.classList.toggle('ocupado', ui.pendientes.has('auto_on') || ui.pendientes.has('auto_off'));
  $('#autoDesc').textContent = !e ? '—' : e.a
    ? `Riega si el suelo baja de ${cfg.sueloMin} % y ventila sobre ${num(cfg.tOn)} °C o ${num(cfg.hOn)} % de humedad.`
    : 'Apagado: bomba y ventilador solo se mueven con los botones.';

  // Riego
  let riego = '—';
  if (e) {
    if (e.b) riego = 'La bomba está regando.';
    else if (!e.a) riego = 'Riego automático apagado.';    else if (e.prox > 0) riego = `El riego automático podrá volver a regar en ${duracion(e.prox)} (espera ${cfg.esperaMin} min entre riegos).`;
    else riego = `Riega solo cuando el suelo baje de ${cfg.sueloMin} %.`;
  }
  $('#riegoDesc').textContent = riego;
  const prog = $('#progresoRiego');
  if (e?.b && ui.inicioRiego) {
    prog.hidden = false;
    const frac = Math.min(1, (Date.now() - ui.inicioRiego) / (cfg.riegoS * 1000));
    prog.firstElementChild.style.width = `${Math.round(frac * 100)}%`;
  } else prog.hidden = true;

  // Ventilador
  $$('.segmentado [data-cmd^="vent"]').forEach(b => {
    b.setAttribute('aria-pressed', String(!!e && (b.dataset.cmd === 'vent_on') === !!e.v));
  });
  $('#iconoVent').classList.toggle('girando', !!e?.v && fr);
  $('#ventDesc').textContent = !e ? '—' : (e.v ? 'Prendido.' : 'Apagado.') +
    (e.a ? ` El automático lo prende sobre ${num(cfg.tOn)} °C / ${num(cfg.hOn)} % y lo apaga en ${num(cfg.tOff)} °C y ${num(cfg.hOff)} %.` : '');

  // Nota bajo los controles
  const nota = $('#notaControles');
  if (sinClave) {
    nota.hidden = false;
    nota.replaceChildren(icono('candado', 'icono-linea'), 'Para controlar, escribe la clave en ', h('a', { href: '#ajustes' }, 'Ajustes'), '.');
  } else if (!fr) {
    nota.hidden = false;
    nota.replaceChildren('Los controles se activan cuando el invernadero esté conectado.');
  } else nota.hidden = true;
  $('#ctrlEstado').textContent = e ? (fr ? `Actualizado ${hace(Date.now() - datos.estadoRecibido)}` : 'Sin conexión') : '';
}

function pintarPanel() {
  pintarMetricas();
  pintarControles();
  pintarSistema();
  pintarEventos();
}

function pintarSistema() {
  const e = datos.estado;
  const filas = [];
  if (e) {
    const senal = e.rssi >= -60 ? 'buena' : e.rssi >= -72 ? 'regular' : 'débil';
    filas.push(['Red', `${e.red === 'iphone' ? 'iPhone (datos móviles)' : 'WiFi de casa'} · señal ${senal} (${e.rssi} dBm)`]);
    filas.push(['Encendido', duracion(e.up)]);
    if (e.arr) filas.push(['Último arranque', e.nr ? `${e.arr} · ${e.nr} reinicio${e.nr === 1 ? '' : 's'} seguidos ⚠` : e.arr]);
    filas.push(['Riegos desde que encendió', String(e.r)]);
    filas.push(['Sensor de movimiento', !e.pir ? 'Estabilizándose…' : e.mov ? 'Detectando movimiento' : 'Sin movimiento']);
    filas.push(['Sensor de suelo (crudo)', `${e.sc} de 4095${e.sc >= 4050 ? ' · al máximo (¿en el aire?)' : ''}`]);
  }
  filas.push(['Datos guardados', `${datos.muestras5.length + datos.vivo.length} lecturas`]);
  $('#sistema').replaceChildren(...filas.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
}

// ---------- Eventos ----------
const TIPOS_EV = {
  riego_auto: ['gota', 'riego'], riego_manual: ['gota', 'riego'], vent_on: ['ventilador', 'vent'], vent_off: ['ventilador', 'vent'],
  movimiento: ['persona', 'movimiento'], auto_on: ['auto', 'auto'], auto_off: ['auto', 'auto'],
  inicio: ['hoja', 'sistema'], seguridad: ['critico', 'sistema'],
};
function filaEvento(ev) {
  const [ic] = TIPOS_EV[ev.tipo] || ['chispa'];
  return h('li', { class: `ev ev-${ev.tipo}` },
    h('span', { class: 'ev-icono' }, icono(ic)),
    h('span', { class: 'ev-txt' }, ev.txt),
    h('time', { datetime: new Date(ev.ts * 1000).toISOString(), title: formatoFecha(ev.ts) },
      ev.ts > ahoraS() - 86400 ? formatoHora(ev.ts) : formatoFecha(ev.ts)));
}
function pintarEventos() {
  const recientes = datos.eventos.slice(-6).reverse();
  $('#eventosPanel').replaceChildren(...(recientes.length ? recientes.map(filaEvento) : [h('li', { class: 'vacio' }, 'Sin eventos todavía.')]));
  $$('#filtroEventos button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.f === ui.filtroEv)));
  if (ui.vista !== 'historial') return;
  const desde = ahoraS() - ui.rangoHist;
  const lista = datos.eventosEntre(desde, ahoraS() + 60)
    .filter(ev => ui.filtroEv === 'todos' || (TIPOS_EV[ev.tipo] || [])[1] === ui.filtroEv)
    .reverse().slice(0, 200);
  $('#eventosHist').replaceChildren(...(lista.length ? lista.map(filaEvento) : [h('li', { class: 'vacio' }, 'No hay eventos de este tipo en el rango elegido.')]));
}

function pintarRangos() {
  $$('[data-rangos="historial"] button').forEach(b => b.setAttribute('aria-checked', String(Number(b.dataset.seg) === ui.rangoHist)));
  $$('[data-rangos="analisis"] button').forEach(b => b.setAttribute('aria-checked', String(Number(b.dataset.seg) === ui.rangoAna)));
}

// ======================================================================
//  HISTORIAL
// ======================================================================
let graficas = null;
const cursor = new Cursor(document.getElementById('tooltip'));

function pintarHistorial() {
  if (ui.vista !== 'historial') return;
  const cfg = { tOn: 29, tOff: 27, hOn: 80, hOff: 75, sueloMin: 45, ...(datos.config || {}) };
  const hasta = ahoraS(), desde = hasta - ui.rangoHist;
  const serie = datos.serie(desde, hasta);
  const eventos = datos.eventosEntre(desde, hasta);
  const riegos = horasRiego(serie, eventos);
  const movs = horasMovimiento(serie, eventos);

  if (!graficas) {
    graficas = {
      t: new GraficaLinea($('#gT'), { campo: 't', nombre: 'Temperatura', unidad: '°C', decimales: 1 }),
      h: new GraficaLinea($('#gH'), { campo: 'h', nombre: 'Humedad del aire', unidad: '%', yMin: 0, yMax: 100 }),
      s: new GraficaLinea($('#gS'), { campo: 's', nombre: 'Humedad del suelo', unidad: '%', yMin: 0, yMax: 100 }),
      act: new FranjaActividad($('#gAct')),
    };
    Object.values(graficas).forEach(g => cursor.agregar(g));
  }
  const c = { t: css('--s-temp'), h: css('--s-hum'), s: css('--s-suelo') };
  Object.assign(graficas.t.op, { color: c.t, banda: { y0: CULTIVO.temp.ideal[0], y1: CULTIVO.temp.ideal[1], etiqueta: 'Ideal cebolla' },
    refs: [{ y: cfg.tOn, etiqueta: `${num(cfg.tOn)}° prende` }, { y: cfg.tOff, etiqueta: `${num(cfg.tOff)}° apaga` }] });
  Object.assign(graficas.h.op, { color: c.h, banda: { y0: CULTIVO.hum.ideal[0], y1: CULTIVO.hum.ideal[1], etiqueta: 'Ideal cebolla' },
    refs: [{ y: cfg.hOn, etiqueta: `${num(cfg.hOn)} % prende` }, { y: cfg.hOff, etiqueta: `${num(cfg.hOff)} % apaga` }] });
  Object.assign(graficas.s.op, { color: c.s, banda: { y0: CULTIVO.suelo.ideal[0], y1: CULTIVO.suelo.ideal[1], etiqueta: 'Ideal cebolla' },
    refs: [{ y: cfg.sueloMin, etiqueta: `${num(cfg.sueloMin)} % riega` }], marcas: riegos });
  graficas.t.dibujar(serie, desde, hasta);
  graficas.h.dibujar(serie, desde, hasta);
  graficas.s.dibujar(serie, desde, hasta);

  // Franja de actividad
  let ventS = 0;
  serie.forEach((m, i) => { const sig = serie[i + 1]; ventS += (m.v || 0) / 100 * Math.min(sig ? sig.ts - m.ts : 300, 900); });
  graficas.act.dibujar([
    { nombre: 'Ventilador', tipo: 'tramos', datos: serie.map(m => ({ ts: m.ts, v: m.v })), resumen: `${num(ventS / 3600, 1)} h` },
    { nombre: 'Riegos', tipo: 'marcas', datos: riegos, resumen: String(riegos.length) },
    { nombre: 'Movimiento', tipo: 'marcas', datos: movs, resumen: String(movs.length) },
  ], desde, hasta);

  // Resúmenes junto al título (mín – máx)
  for (const [campo, id, dec, u] of [['t', '#resT', 1, '°C'], ['h', '#resH', 0, '%'], ['s', '#resS', 0, '%']]) {
    const v = serie.map(m => m[campo]).filter(x => x != null);
    $(id).textContent = v.length ? `mín ${num(Math.min(...v), dec)} · máx ${num(Math.max(...v), dec)} ${u}` : '';
  }

  // Cuadro del cursor: todos los valores a esa hora
  cursor.describir = (ts) => {
    const p = cercano(serie, ts, null, ui.rangoHist / 60 + 600);
    if (!p) return null;
    const filas = [
      { color: c.t, valor: p.t == null ? '—' : `${num(p.t, 1)} °C`, etiqueta: 'Temperatura' },
      { color: c.h, valor: p.h == null ? '—' : `${num(p.h)} %`, etiqueta: 'Humedad aire' },
      { color: c.s, valor: p.s == null ? '—' : `${num(p.s)} %`, etiqueta: 'Suelo' },
      { color: null, valor: p.v ? (p.v === 100 ? 'Prendido' : `${num(p.v)} % del tiempo`) : 'Apagado', etiqueta: 'Ventilador' },
    ];
    const rg = riegos.filter(t => Math.abs(t - p.ts) <= Math.max(300, ui.rangoHist / 120));
    if (rg.length) filas.push({ color: null, valor: rg.length === 1 ? 'Riego' : `${rg.length} riegos`, etiqueta: formatoHora(rg[0]) });
    return { titulo: formatoFecha(p.ts), filas };
  };

  pintarTabla(serie);
  $('#btnTabla').setAttribute('aria-pressed', String(ui.tabla));
  $('#btnTabla span').textContent = ui.tabla ? 'Ocultar tabla' : 'Ver tabla';
  pintarEventos();
}

function pintarTabla(serie) {
  const cont = $('#tablaHist');
  cont.hidden = !ui.tabla;
  if (!ui.tabla) return;
  const filas = serie.slice().reverse().slice(0, 500);
  const tabla = h('table', { class: 'tabla' },
    h('caption', {}, `Datos del rango (${filas.length}${serie.length > 500 ? ` de ${serie.length}` : ''}, más recientes primero)`),
    h('thead', {}, h('tr', {}, ['Fecha', 'Temp. (°C)', 'Hum. aire (%)', 'Suelo (%)', 'Ventilador', 'Riegos'].map(t => h('th', { scope: 'col' }, t)))),
    h('tbody', {}, filas.map(m => h('tr', {},
      h('td', {}, formatoFecha(m.ts)), h('td', {}, num(m.t, 1)), h('td', {}, num(m.h)), h('td', {}, num(m.s)),
      h('td', {}, m.v ? `${num(m.v)} %` : 'apagado'), h('td', {}, m.r ? String(m.r) : '')))));
  cont.replaceChildren(h('div', { class: 'tabla-scroll' }, tabla));
}

function descargarCsv(desde) {
  // Siempre los datos reales: un CSV con datos simulados se podría confundir con mediciones
  const serie = datosReales.serie(desde, ahoraS() + 60);
  if (modoDemo && serie.length) aviso('En modo demostración el CSV trae solo los datos reales, no los simulados.');
  if (!serie.length) return aviso('No hay datos para descargar.', 'error');
  const blob = new Blob(['﻿' + aCsv(serie)], { type: 'text/csv;charset=utf-8' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `invernadero-${new Date().toISOString().slice(0, 10)}.csv` });
  document.body.append(a); a.click(); a.remove();
}

// Descarga un archivo .json con todo el historial guardado en este navegador.
// Usa siempre los datos reales (aunque esté la demo): lo simulado nunca sale en un respaldo.
function exportarRespaldo() {
  if (!datosReales.muestras5.length && !datosReales.vivo.length) return aviso('No hay datos para exportar.', 'error');
  const blob = new Blob([JSON.stringify(datosReales.respaldo())], { type: 'application/json' });
  // Fecha y hora LOCAL en el nombre (toISOString daría la hora UTC, 5 h adelantada)
  const d = new Date(), dos = (n) => String(n).padStart(2, '0');
  const fecha = `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}_${dos(d.getHours())}-${dos(d.getMinutes())}`;
  const a = h('a', { href: URL.createObjectURL(blob), download: `invernadero-respaldo-${fecha}.json` });
  document.body.append(a); a.click(); a.remove();
  aviso('Respaldo descargado. Impórtalo en el otro computador desde Ajustes.', 'ok');
}

// Lee un respaldo .json y lo junta con los datos de este navegador.
async function importarRespaldo(archivo) {
  try {
    const r = JSON.parse(await archivo.text());
    const n = datosReales.importar(r);   // se junta con los datos reales (con demo no se ve hasta salir de ella)
    aviso(`Respaldo importado: ${n.muestras} muestras de 5 min, ${n.vivo} lecturas en vivo y ${n.eventos} eventos nuevos.`, 'ok');
    pintarTodo();
  } catch (err) {
    aviso(err instanceof SyntaxError ? 'El archivo no es un respaldo válido.' : err.message, 'error');
  }
}

// ======================================================================
//  ANÁLISIS
// ======================================================================
function pintarAnalisis() {
  if (ui.vista !== 'analisis') return;
  const hasta = ahoraS(), desde = hasta - ui.rangoAna;
  const serie = datos.serie(desde, hasta);
  const r = analizar({ serie, eventos: datos.eventosEntre(desde, hasta), desde, hasta, config: datos.config, estado: datos.estado });

  // Veredicto
  const v = r.veredicto;
  $('#veredicto').className = `tarjeta veredicto ${v.nivel}`;
  $('#veredicto').replaceChildren(
    h('span', { class: 'veredicto-icono' }, icono(ICONO_NIVEL[v.nivel])),
    h('div', {}, h('p', { class: 'veredicto-etiqueta' }, `Estado general · ${RANGOS_ANA.find(x => x[0] === ui.rangoAna)[1]}`),
      h('h2', {}, v.titulo), h('p', {}, v.texto)));

  // Tarjetas (tiles)
  const c = { t: css('--s-temp'), h: css('--s-hum'), s: css('--s-suelo') };
  const colorBajo = css('--parte-bajo'), colorIdeal = css('--parte-ideal'), colorAlto = css('--parte-alto');
  const tiles = [];
  for (const [clave, campo, nombre, u, dec] of [['temp', 't', 'Temperatura', '°C', 1], ['hum', 'h', 'Humedad del aire', '%', 0], ['suelo', 's', 'Humedad del suelo', '%', 0]]) {
    const st = r[clave];
    const barra = h('div', { class: 'tile-barra' });
    const tend = { t: r.tendT, h: r.tendH, s: r.tendS }[campo];
    tiles.push(h('article', { class: 'tile' },
      h('header', {}, h('span', { class: 'clave-serie', style: `--c:${c[campo]}` }), h('h3', {}, nombre)),
      h('p', { class: 'tile-valor' }, st ? num(st.prom, dec) : '—', h('span', { class: 'unidad' }, ` ${u} prom.`)),
      h('p', { class: 'sub' }, st ? `Mín ${num(st.min, dec)} · máx ${num(st.max, dec)}${tend != null ? ` · ${tend > 0.05 ? '↗' : tend < -0.05 ? '↘' : '→'} ${num(Math.abs(tend), 1)}/h` : ''}` : 'Sin datos'),
      barra));
    if (st) {
      const r0 = CULTIVO[clave].ideal;
      barraSegmentos(barra, [
        { nombre: `Menos de ${r0[0]}`, valor: st.bajo, color: colorBajo },
        { nombre: 'Ideal', valor: st.ideal, color: colorIdeal },
        { nombre: `Más de ${r0[1]}`, valor: st.alto, color: colorAlto },
      ]);
    }
  }
  tiles.push(h('article', { class: 'tile' }, h('header', {}, icono('gota', 'tile-ic'), h('h3', {}, 'Riegos')),
    h('p', { class: 'tile-valor' }, String(r.riegos.length)),
    h('p', { class: 'sub' }, `${num(r.riegosPorDia, 1)} por día${r.efect ? ` · +${num(r.efect.prom, 1)} pts por riego` : ''}`)));
  tiles.push(h('article', { class: 'tile' }, h('header', {}, icono('ventilador', 'tile-ic'), h('h3', {}, 'Ventilador')),
    h('p', { class: 'tile-valor' }, num(r.ventHoras, 1), h('span', { class: 'unidad' }, ' h')),
    h('p', { class: 'sub' }, `${num(r.ventHoras / Math.max(r.horasDatos, 0.01) * 100)} % del tiempo con datos`)));
  tiles.push(h('article', { class: 'tile' }, h('header', {}, icono('persona', 'tile-ic'), h('h3', {}, 'Movimiento')),
    h('p', { class: 'tile-valor' }, String(r.movs.length)),
    h('p', { class: 'sub' }, r.movs.length ? `Último: ${formatoFecha(r.movs[r.movs.length - 1])}` : 'Sin detecciones')));
  $('#tiles').replaceChildren(...tiles);

  // Recomendaciones (ícono + etiqueta: nunca solo color)
  const ETQ = { ok: 'Bien', aviso: 'Vigilar', serio: 'Corregir', critico: 'Urgente' };
  $('#recomendaciones').replaceChildren(...(r.recomendaciones.length ? r.recomendaciones.map(x =>
    h('li', { class: `rec ${x.nivel}` }, h('span', { class: 'rec-icono' }, icono(ICONO_NIVEL[x.nivel])),
      h('div', {}, h('p', { class: 'rec-tit' }, h('strong', {}, x.titulo), h('span', { class: 'rec-nivel' }, ETQ[x.nivel])), h('p', {}, x.texto))))
    : [h('li', { class: 'vacio' }, 'Sin datos suficientes para recomendar.')]));
  $('#interpretacion').replaceChildren(...(r.interpretacion.length ? r.interpretacion.map(t => h('p', {}, t)) : [h('p', { class: 'vacio' }, 'Sin datos suficientes.')]));

  // Perfil diario de temperatura
  const perfil = r.perfilT;
  const def = perfil.map((x, i) => [x, i]).filter(([x]) => x != null);
  let resaltar = null;
  if (def.length) {
    const [maxV, maxH] = def.reduce((a, b) => (b[0] > a[0] ? b : a));
    const [minV, minH] = def.reduce((a, b) => (b[0] < a[0] ? b : a));
    resaltar = maxH;
    $('#perfilTxt').textContent = `Más caliente a las ${maxH}:00 (${num(maxV, 1)} °C) · más fresco a las ${minH}:00 (${num(minV, 1)} °C)`;
  } else $('#perfilTxt').textContent = '';
  columnasHora($('#gPerfil'), perfil, { color: c.t, unidad: '°C', decimales: 1, resaltar }, $('#tooltip'));

  $('#referencias').replaceChildren(...[['temp', 'Temperatura'], ['hum', 'Humedad del aire'], ['suelo', 'Humedad del suelo']].map(([k, n]) =>
    h('li', {}, h('strong', {}, `${n}: ${CULTIVO[k].ideal[0]}–${CULTIVO[k].ideal[1]} ${CULTIVO[k].unidad}. `), CULTIVO[k].nota)));
}

// ======================================================================
//  CÁMARA
// ======================================================================
function pintarFotos() {
  const sel = ui.fotos.find(f => f.id === ui.fotoSel) || ui.fotos[0];
  const bloqueo = (grande) => {
    if (ui.fotoError === 'sin-clave') return h('div', { class: 'foto-vacia' }, icono('candado'),
      h('p', {}, 'Hay una foto nueva, pero está cifrada.'), h('a', { class: 'btn chico', href: '#ajustes' }, 'Escribir la clave'));
    if (ui.fotoError === 'clave') return h('div', { class: 'foto-vacia' }, icono('candado'),
      h('p', {}, 'No se pudo descifrar la foto: la clave no coincide con la de la cámara.'), h('a', { class: 'btn chico', href: '#ajustes' }, 'Revisar la clave'));
    return h('div', { class: 'foto-vacia' }, icono('camara'), h('p', {}, grande ? 'Todavía no hay fotos. Toca “Tomar foto”.' : 'Sin fotos todavía'));
  };
  const contenido = (f, grande) => {
    if (!f) return bloqueo(grande);
    const img = h('img', { src: urlFoto(f), alt: `${MOTIVOS[f.motivo] || 'Foto'} del invernadero, ${formatoFecha(f.ts)}`, loading: 'lazy' });
    const partes = [img];
    if (f.estado === 'analizando') partes.push(h('span', { class: 'foto-sello' }, h('i', { class: 'girar' }), 'Analizando…'));
    partes.push(h('figcaption', {}, `${MOTIVOS[f.motivo] || 'Foto'} · ${hace(Date.now() - f.ts * 1000)}`));
    return partes;
  };
  const mini = $('#fotoMini');
  mini.replaceChildren(...[contenido(ui.fotos[0], false)].flat());
  const grande = $('#fotoGrande');
  grande.replaceChildren(...[contenido(sel, true)].flat());

  const meta = $('#fotoMeta');
  const desc = $('#btnDescargarFoto');
  if (sel) {
    meta.replaceChildren(h('strong', {}, MOTIVOS[sel.motivo] || 'Foto'), ` · ${formatoFecha(sel.ts)} · ${sel.w}×${sel.h}`);
    // Hay fotos guardadas, pero la más nueva de la cámara no se pudo abrir: avisarlo igual
    if (ui.fotoError) meta.append(h('p', { class: 'nota' }, icono('candado', 'icono-linea'),
      ui.fotoError === 'clave' ? 'La foto más nueva no se pudo descifrar: la clave no coincide. ' : 'Hay una foto nueva cifrada. ',
      h('a', { href: '#ajustes' }, ui.fotoError === 'clave' ? 'Revisar la clave' : 'Escribir la clave')));
    desc.hidden = false; desc.href = urlFoto(sel); desc.download = `invernadero-${sel.id}.jpg`;
  } else { meta.replaceChildren(); desc.hidden = true; }

  // Texto de la IA
  const ia = $('#iaTexto');
  if (sel?.motivo === 'planta' && sel.estado === 'analizando') {
    ia.replaceChildren(h('div', { class: 'cargando' }, h('i', { class: 'girar' }), h('p', {}, 'La IA está mirando la foto… (hasta 40 s)')));
  } else if (sel?.ia) {
    ia.replaceChildren(...sel.ia.split('\n').filter(Boolean).map(l => h('p', {}, l)),
      sel.datos ? h('p', { class: 'nota' }, `Datos usados: ${sel.datos}.`) : '');
  } else {
    const ultimaIa = ui.fotos.find(f => f.ia);
    ia.replaceChildren(h('p', { class: 'vacio' }, ultimaIa && ultimaIa !== sel
      ? 'Esta foto no tiene análisis. Elige en la galería una marcada con ✦ o toca “Analizar planta con IA”.'
      : 'Toca “Analizar planta con IA”: la cámara toma una foto, la IA la revisa junto con los datos de los sensores y el resultado aparece aquí.'));
  }

  // Galería
  $('#cuentaFotos').textContent = ui.fotos.length ? `${ui.fotos.length} guardada${ui.fotos.length === 1 ? '' : 's'} en este dispositivo` : '';
  $('#galeria').replaceChildren(...(ui.fotos.length ? ui.fotos.map(f => h('button', {
    type: 'button', class: 'miniatura', 'aria-pressed': String(f.id === sel?.id),
    'aria-label': `${MOTIVOS[f.motivo] || 'Foto'}, ${formatoFecha(f.ts)}`,
    onclick: () => { ui.fotoSel = f.id; pintarFotos(); },
  }, h('img', { src: urlFoto(f), alt: '', loading: 'lazy' }),
    h('span', {}, `${f.ia ? '✦ ' : ''}${formatoHora(f.ts)}`))) : [h('p', { class: 'vacio' }, 'Las fotos que tomes se guardan aquí.')]));
}

// ======================================================================
//  AJUSTES
// ======================================================================
function pintarAjustes() {
  const est = $('#estadoClave');
  if (hayClave()) { est.replaceChildren(icono('ok', 'icono-linea ok'), 'Clave guardada en este dispositivo.'); }
  else est.replaceChildren(icono('aviso', 'icono-linea aviso'), 'Sin clave: solo puedes ver los datos.');
  $('#btnProbarClave').disabled = !fresco();
  // Siempre los datos REALES guardados (la demo no se guarda)
  const r = datosReales;
  const dias = r.primerTs() < Infinity ? (ahoraS() - r.primerTs()) / 86400 : 0;
  $('#infoDatos').textContent = `Datos reales: ${r.muestras5.length} muestras de 5 min y ${r.vivo.length} lecturas en vivo` +
    (dias ? ` (desde hace ${num(dias, 1)} días)` : '') + `, ${r.eventos.length} eventos y ${ui.fotos.length} fotos.` +
    (modoDemo ? ' El historial simulado de la demostración no se guarda.' : '');
}

iniciar();
