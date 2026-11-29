// MODO DEMOSTRACIÓN: genera un HISTORIAL simulado (los días anteriores a ahora).
// Todo lo demás sigue siendo el invernadero real: estado en vivo, controles, fotos
// y los eventos que pasen desde que se activa la demo (ver app.js).
//
// La simulación usa las mismas reglas que la DevKit (riego si el suelo baja de 45 %,
// 3 s de bomba, mínimo 20 min entre riegos; ventilador a 29/27 °C y 80/75 %) y un
// clima parecido al medido en el invernadero (≈21-30 °C, 60-82 % de humedad).
// Al final se empalma con la lectura real de ahora, para que la gráfica no dé un salto.

const PASO_SIM = 60;    // se simula de a 1 minuto
const PASO_HIST = 300;  // se guarda una muestra cada 5 min (igual que la DevKit)

// Números "al azar" repetibles: con la misma semilla sale siempre la misma serie
function azar(semilla) {
  let s = semilla >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

// Forma del día: -1 a las 6:00 (lo más fresco) y +1 a las 14:30 (lo más caliente).
// Se calienta rápido en la mañana y se enfría despacio en la tarde y la noche.
function formaDia(hora) {
  if (hora >= 6 && hora <= 14.5) return -Math.cos(Math.PI * (hora - 6) / 8.5);
  const desdeMax = (hora - 14.5 + 24) % 24;          // 0 a 15,5 h
  return Math.cos(Math.PI * desdeMax / 15.5);
}

// Devuelve { m, eventos }:
//   m: muestras de 5 min [[ts, t*10, h, suelo, vent %, riegos, mov], ...] (formato del "historial")
//   eventos: [[ts, tipo, texto], ...] con los mismos textos que usa la DevKit
// hasta: hora (s) en que termina la simulación. final: estado real de ahora (o null).
export function historialDemo({ hasta, dias = 10, final = null, cfg = {} }) {
  const c = { sueloMin: 45, riegoS: 3, esperaMin: 20, tOn: 29, tOff: 27, hOn: 80, hOff: 75, ...cfg };
  // Semilla = el día: durante el mismo día la demo se ve igual cada vez que se abre
  const rnd = azar(Math.floor(hasta / 86400) * 7919 + 2026);
  const desde = Math.floor((hasta - dias * 86400) / PASO_HIST) * PASO_HIST;

  // Cada día tiene su clima: más o menos sol y un aire más seco o más húmedo
  const climas = new Map();
  const climaDe = (fecha) => {
    const k = fecha.toDateString();
    if (!climas.has(k)) climas.set(k, { sol: 0.75 + rnd() * 0.45, base: 24.6 + (rnd() - 0.5) * 1.4, aire: (rnd() - 0.5) * 6 });
    return climas.get(k);
  };

  // Estado inicial: hace 10 días la tierra recién regada a mano (como al plantar)
  let t = 22, h = 74, s = 84, agua = 0;   // agua = lo que falta por filtrarse hasta el sensor
  let vent = false, bomba = 0, finUltimoRiego = -Infinity, ultimoMov = -Infinity;
  const eventos = [];
  const m = [];
  let acum = [];

  for (let ts = desde; ts < hasta; ts += PASO_SIM) {
    const fecha = new Date(ts * 1000);
    const hora = fecha.getHours() + fecha.getMinutes() / 60;
    const clima = climaDe(fecha);

    // --- Temperatura: ciclo del día + nubes que pasan; el ventilador enfría un poco ---
    const nubes = 0.6 * Math.sin(ts / 5400) + 0.35 * Math.sin(ts / 1700);
    // De día sube hasta ~4 °C sobre la base (más si hay sol); de noche baja ~3 °C
    // (está bajo techo: no se enfría tanto como afuera)
    const f = formaDia(hora);
    const objT = clima.base + (f > 0 ? 4.1 * clima.sol : 3.0) * f + nubes - (vent ? 1.6 : 0);
    t += (objT - t) * Math.min(1, PASO_SIM / 1500) + (rnd() - 0.5) * 0.08;

    // --- Humedad del aire: baja cuando calienta; sube un poco al regar ---
    const objH = 69 - 2.0 * (t - 25) + clima.aire - (vent ? 3 : 0) + (bomba > 0 ? 4 : 0);
    h += (objH - h) * Math.min(1, PASO_SIM / 1200) + (rnd() - 0.5) * 0.4;
    h = Math.max(45, Math.min(95, h));

    // --- Suelo: se seca más rápido con calor y con el ventilador ---
    const secadoPorHora = 0.55 + Math.max(0, t - 22) * 0.09 + (vent ? 0.15 : 0);
    s -= secadoPorHora * PASO_SIM / 3600;
    const filtra = agua * 0.12;          // el agua del riego llega al sensor en varios minutos
    s += filtra; agua -= filtra;
    s = Math.max(0, Math.min(100, s));

    // --- Bomba: 3 s, y se apaga sola ---
    if (bomba > 0) { bomba -= PASO_SIM; if (bomba <= 0) finUltimoRiego = ts; }

    // --- Control automático (las mismas reglas que devkit.ino) ---
    if (bomba <= 0 && s < c.sueloMin && ts - finUltimoRiego >= c.esperaMin * 60) {
      bomba = c.riegoS; agua += 5 + rnd() * 1.5;
      eventos.push([ts, 'riego_auto', `Riego automático ${c.riegoS} s (suelo al ${Math.round(s)} %)`]);
    }
    // De vez en cuando alguien riega desde la página, de día y si no está empapado
    if (bomba <= 0 && hora > 8 && hora < 18 && s < 70 && rnd() < 0.0007) {
      bomba = c.riegoS; agua += 5 + rnd() * 1.5;
      eventos.push([ts, 'riego_manual', `Riego manual ${c.riegoS} s (suelo al ${Math.round(s)} %)`]);
    }
    if (!vent && (t > c.tOn || h > c.hOn)) {
      vent = true; eventos.push([ts, 'vent_on', 'Ventilador prendido (automatico: calor/humedad alta)']);
    } else if (vent && t <= c.tOff && h <= c.hOff) {
      vent = false; eventos.push([ts, 'vent_off', 'Ventilador apagado (automatico: ya bajo)']);
    }

    // --- Movimiento (PIR): de día, más al llegar y al irse (7-8 h y 17-18 h) ---
    const gente = hora > 6.5 && hora < 19 ? (Math.abs(hora - 7.5) < 1 || Math.abs(hora - 17.5) < 1 ? 0.02 : 0.004) : 0;
    const mov = ts - ultimoMov > 600 && rnd() < gente;
    if (mov) { ultimoMov = ts; eventos.push([ts, 'movimiento', 'Movimiento detectado']); }

    // --- Una muestra cada 5 min (promedio de los 5 minutos) ---
    acum.push({ t, h, s, vent, mov });
    if (acum.length * PASO_SIM >= PASO_HIST) {
      const prom = (k) => acum.reduce((a, x) => a + x[k], 0) / acum.length;
      const tsM = ts + PASO_SIM;
      m.push([tsM, Math.round(prom('t') * 10), Math.round(prom('h')), Math.round(prom('s')),
              Math.round(acum.filter(x => x.vent).length / acum.length * 100), 0, acum.some(x => x.mov) ? 1 : 0]);
      acum = [];
    }
  }

  // Riegos de cada muestra (a partir de los eventos)
  const riegos = eventos.filter(e => e[1].startsWith('riego')).map(e => e[0]);
  for (const fila of m) fila[5] = riegos.filter(ts => ts > fila[0] - PASO_HIST && ts <= fila[0]).length;

  // Empalme con la lectura real: en las últimas horas la simulación se acerca
  // poco a poco al valor real de ahora (temperatura y aire en 2 h, suelo en 45 min).
  if (final) {
    const mezclar = (fila, i, valor, ventana) => {
      if (valor == null) return;
      const a = Math.max(0, Math.min(1, (fila[0] - (hasta - ventana)) / ventana));
      fila[i] = Math.round(fila[i] * (1 - a) + valor * a);
    };
    for (const fila of m) {
      mezclar(fila, 1, final.t == null ? null : final.t * 10, 7200);
      mezclar(fila, 2, final.h, 7200);
      mezclar(fila, 3, final.s, 2700);
    }
  }
  return { m, eventos };
}
