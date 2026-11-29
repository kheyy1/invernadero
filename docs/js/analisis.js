// Análisis de los datos: estadísticas, interpretaciones en palabras y recomendaciones.
// Todo se calcula en el navegador a partir del historial.
//
// "Ponderado por tiempo": cada dato vale según cuánto tiempo representa. Así,
// mezclar datos cada 10 s (en vivo) con datos cada 5 min (historial) no
// desequilibra los promedios.

import { CULTIVO } from './config.js';
import { num, formatoHora } from './graficas.js';

// Peso (segundos) de cada punto de la serie
function pesos(serie) {
  const w = [];
  for (let i = 0; i < serie.length; i++) {
    const sig = serie[i + 1];
    w.push(sig ? Math.min(sig.ts - serie[i].ts, 900) : Math.min(300, w[i - 1] ?? 300));
  }
  return w;
}

// Estadísticas de una variable: promedio, mín, máx, % del tiempo bajo/ideal/alto
function estadVariable(serie, w, campo, rango) {
  let suma = 0, pesoTotal = 0, min = Infinity, max = -Infinity, tsMin = 0, tsMax = 0;
  let bajo = 0, ideal = 0, alto = 0;
  serie.forEach((m, i) => {
    const v = m[campo];
    if (v == null) return;
    suma += v * w[i]; pesoTotal += w[i];
    if (v < min) { min = v; tsMin = m.ts; }
    if (v > max) { max = v; tsMax = m.ts; }
    if (v < rango.ideal[0]) bajo += w[i];
    else if (v > rango.ideal[1]) alto += w[i];
    else ideal += w[i];
  });
  if (!pesoTotal) return null;
  return {
    prom: suma / pesoTotal, min, max, tsMin, tsMax,
    bajo: bajo / pesoTotal, ideal: ideal / pesoTotal, alto: alto / pesoTotal,
    horas: pesoTotal / 3600,
  };
}

// Tiempo (fracción) por encima de un valor
function fraccionSobre(serie, w, campo, valor) {
  let s = 0, t = 0;
  serie.forEach((m, i) => { if (m[campo] == null) return; t += w[i]; if (m[campo] > valor) s += w[i]; });
  return t ? s / t : 0;
}

// Tendencia de la última(s) hora(s): pendiente por regresión lineal (unidades por hora)
function tendencia(serie, campo, horas = 2) {
  if (!serie.length) return null;
  const fin = serie[serie.length - 1].ts;
  const pts = serie.filter(m => m.ts >= fin - horas * 3600 && m[campo] != null);
  if (pts.length < 4) return null;
  const n = pts.length;
  const mx = pts.reduce((a, p) => a + p.ts, 0) / n;
  const my = pts.reduce((a, p) => a + p[campo], 0) / n;
  let num_ = 0, den = 0;
  for (const p of pts) { num_ += (p.ts - mx) * (p[campo] - my); den += (p.ts - mx) ** 2; }
  return den ? (num_ / den) * 3600 : null;
}

// Promedio por hora del día (0-23), hora local
export function perfilDiario(serie, campo) {
  const suma = Array(24).fill(0), cuenta = Array(24).fill(0);
  for (const m of serie) {
    if (m[campo] == null) continue;
    const h = new Date(m.ts * 1000).getHours();
    suma[h] += m[campo]; cuenta[h]++;
  }
  return suma.map((s, h) => (cuenta[h] ? s / cuenta[h] : null));
}

// Riegos del rango: por eventos; si no hay eventos (historial viejo), por el contador de las muestras
export function horasRiego(serie, eventos) {
  const porEvento = eventos.filter(e => e.tipo.startsWith('riego')).map(e => e.ts);
  const extra = serie.filter(m => m.r > 0 && !porEvento.some(ts => Math.abs(ts - m.ts) < 330)).map(m => m.ts);
  return porEvento.concat(extra).sort((a, b) => a - b);
}

export function horasMovimiento(serie, eventos) {
  const porEvento = eventos.filter(e => e.tipo === 'movimiento').map(e => e.ts);
  const extra = serie.filter(m => m.mv && !porEvento.some(ts => Math.abs(ts - m.ts) < 330)).map(m => m.ts);
  return porEvento.concat(extra).sort((a, b) => a - b);
}

// ¿Sube el suelo después de regar? (promedio antes vs. 5-30 min después)
function efectividadRiego(serie, riegos) {
  const subidas = [];
  for (const ts of riegos) {
    const antes = serie.filter(m => m.s != null && m.ts >= ts - 600 && m.ts <= ts);
    const despues = serie.filter(m => m.s != null && m.ts >= ts + 300 && m.ts <= ts + 1800);
    if (!antes.length || !despues.length) continue;
    const a = antes.reduce((x, m) => x + m.s, 0) / antes.length;
    const d = despues.reduce((x, m) => x + m.s, 0) / despues.length;
    subidas.push(d - a);
  }
  if (!subidas.length) return null;
  return { prom: subidas.reduce((a, b) => a + b, 0) / subidas.length, n: subidas.length };
}

// ======================================================================
//  Análisis completo
// ======================================================================
export function analizar({ serie, eventos, desde, hasta, config, estado }) {
  const cfg = { tOn: 29, tOff: 27, hOn: 80, hOff: 75, sueloMin: 45, riegoS: 3, esperaMin: 20, ...(config || {}) };
  const w = pesos(serie);
  const temp = estadVariable(serie, w, 't', CULTIVO.temp);
  const hum = estadVariable(serie, w, 'h', CULTIVO.hum);
  const suelo = estadVariable(serie, w, 's', CULTIVO.suelo);
  const horasDatos = w.reduce((a, b) => a + b, 0) / 3600;
  const horasRango = (hasta - desde) / 3600;

  // Ventilador: horas prendido
  let ventS = 0;
  serie.forEach((m, i) => { ventS += w[i] * (m.v || 0) / 100; });
  const riegos = horasRiego(serie, eventos);
  const movs = horasMovimiento(serie, eventos);
  // Días que abarcan los datos: del primer dato al último (muestras y riegos).
  // No sirve dividir por las horas CON muestras: los eventos llegan aunque la
  // página no haya estado abierta, y daba cifras absurdas (p. ej. "555 riegos por día"
  // con 94 riegos repartidos en 3 días pero solo 6 h de muestras).
  const tiempos = serie.map(m => m.ts).concat(riegos);
  const abarca = tiempos.length ? (Math.max(...tiempos) - Math.min(...tiempos)) / 3600 : 0;
  const dias = Math.max(horasDatos, abarca) / 24 || 1 / 24;
  const efect = efectividadRiego(serie, riegos);

  // Fracción de lecturas sin DHT11 (error del sensor)
  const conTH = serie.filter(m => m.t != null).length;
  const errDht = serie.length ? 1 - conTH / serie.length : 0;
  const humAlta = fraccionSobre(serie, w, 'h', 80);
  const tempCritica = fraccionSobre(serie, w, 't', CULTIVO.temp.critico);

  const r = {
    temp, hum, suelo, horasDatos, horasRango,
    ventHoras: ventS / 3600, riegos, movs,
    riegosPorDia: riegos.length / Math.max(dias, 1 / 24), efect, errDht, humAlta, tempCritica,
    tendT: tendencia(serie, 't'), tendH: tendencia(serie, 'h'), tendS: tendencia(serie, 's'),
    perfilT: perfilDiario(serie, 't'), perfilH: perfilDiario(serie, 'h'),
    recomendaciones: [], interpretacion: [], veredicto: null,
  };
  generarTextos(r, cfg, estado);
  return r;
}

// ======================================================================
//  Interpretaciones y recomendaciones (reglas)
// ======================================================================
// nivel: 'ok' (bien), 'aviso' (vigilar), 'serio' (actuar), 'critico' (urgente)
function generarTextos(r, cfg, estado) {
  const rec = r.recomendaciones, txt = r.interpretacion;
  const pct = (x) => `${num(x * 100)} %`;

  if (!r.temp && !r.suelo) {
    r.veredicto = { nivel: 'aviso', titulo: 'Sin datos suficientes', texto: 'Todavía no hay datos en este rango. Deja el invernadero encendido y conectado un rato.' };
    return;
  }
  if (r.horasDatos < r.horasRango * 0.6) {
    txt.push(`Hay datos de ${num(r.horasDatos, 1)} h de las ${num(r.horasRango)} h del rango: el invernadero estuvo apagado o sin internet parte del tiempo, así que el análisis es parcial.`);
  }

  // ----- Diagnóstico de sensores (primero: si un sensor falla, lo demás no vale) -----
  const sueloRoto = estado && estado.sc >= 4050 && estado.s === 0;
  const sueloPegado = r.suelo && r.suelo.max - r.suelo.min < 1 && r.horasDatos > 1;
  if (sueloRoto) {
    rec.push({ nivel: 'serio', titulo: '¿El sensor de suelo está en la tierra?',
      texto: `Marca 0 % (valor crudo ${estado.sc}, el máximo). Con este sensor eso es lo normal si la sonda está en el aire; también pasa si está desconectado o la tierra está completamente seca. Mientras marque 0 %, el modo automático riega ${cfg.riegoS} s cada ${cfg.esperaMin} min: entierra la sonda junto a la planta o apaga el modo automático.` });
  } else if (sueloPegado) {
    rec.push({ nivel: 'serio', titulo: 'El sensor de suelo no cambia',
      texto: `La humedad del suelo se quedó en ${num(r.suelo.prom)} % todo el tiempo, incluso después de regar. Revisa la conexión del sensor (GPIO 34) y su calibración.` });
  }
  if (estado && estado.arr === 'bajo voltaje') {
    rec.push({ nivel: 'critico', titulo: 'La DevKit se reinicia por bajo voltaje',
      texto: `Su último arranque fue por un corte de voltaje${estado.nr ? ` (${estado.nr} reinicios seguidos)` : ''}. Suele pasar cuando arranca la bomba o el ventilador y la fuente no alcanza. Revisa el cargador (5 V, 3 A), que los cables de la bornera estén firmes y cortos, y los condensadores junto a la DevKit.` });
  }
  if (r.errDht > 0.15) {
    rec.push({ nivel: 'serio', titulo: 'El DHT11 falla seguido',
      texto: `${pct(r.errDht)} de las lecturas de temperatura y humedad salieron con error. Revisa el cable de datos (GPIO 33) y la alimentación de 3,3 V. Sin esas lecturas el ventilador automático no actúa.` });
  }
  if (r.efect && r.efect.n >= 2 && r.efect.prom < 2 && !sueloRoto && !sueloPegado) {
    rec.push({ nivel: 'serio', titulo: 'Regar casi no sube la humedad',
      texto: `Después de ${r.efect.n} riegos el suelo subió en promedio ${num(r.efect.prom, 1)} puntos. Revisa que la manguera llegue a la planta, que la bomba tenga agua, o que el sensor esté cerca de la zona que se moja.` });
  }

  // ----- Temperatura -----
  if (r.temp) {
    const t = r.temp;
    txt.push(`La temperatura promedió ${num(t.prom, 1)} °C (mínima ${num(t.min, 1)} °C a las ${formatoHora(t.tsMin)}, máxima ${num(t.max, 1)} °C a las ${formatoHora(t.tsMax)}). Estuvo en el rango ideal para cebolla (${CULTIVO.temp.ideal[0]}–${CULTIVO.temp.ideal[1]} °C) el ${pct(t.ideal)} del tiempo.`);
    if (r.tempCritica > 0.05) {
      rec.push({ nivel: 'critico', titulo: 'Calor excesivo',
        texto: `Pasó ${pct(r.tempCritica)} del tiempo sobre ${CULTIVO.temp.critico} °C, donde la cebolla se estresa. Abre ventilación, da sombra en las horas de más sol (malla o tela clara) o baja el umbral del ventilador (hoy prende a ${num(cfg.tOn)} °C).` });
    } else if (t.alto > 0.3) {
      rec.push({ nivel: 'aviso', titulo: 'Varias horas de calor',
        texto: `El ${pct(t.alto)} del tiempo estuvo sobre ${CULTIVO.temp.ideal[1]} °C. El ventilador prende a ${num(cfg.tOn)} °C; si se repite, considera prenderlo antes (por ejemplo a 26 °C) o sombrear al mediodía.` });
    } else if (t.bajo > 0.4) {
      rec.push({ nivel: 'aviso', titulo: 'Noches frías',
        texto: `El ${pct(t.bajo)} del tiempo estuvo bajo ${CULTIVO.temp.ideal[0]} °C: la planta crece más lento. Cierra el invernadero de noche para guardar calor.` });
    } else {
      rec.push({ nivel: 'ok', titulo: 'Temperatura adecuada', texto: `La mayor parte del tiempo estuvo dentro del rango de la cebolla.` });
    }
  }

  // ----- Humedad del aire -----
  if (r.hum) {
    const h = r.hum;
    txt.push(`La humedad del aire promedió ${num(h.prom)} % (entre ${num(h.min)} % y ${num(h.max)} %).${r.humAlta > 0 ? ` Estuvo sobre 80 % el ${pct(r.humAlta)} del tiempo.` : ''}`);
    if (r.humAlta > 0.25) {
      rec.push({ nivel: 'serio', titulo: 'Riesgo de hongos',
        texto: `La humedad pasó mucho tiempo sobre 80 % (${pct(r.humAlta)}). En cebolla eso favorece mildiú velloso y botrytis: mejora la ventilación, riega temprano (no de noche) y revisa si hay manchas blanquecinas o moho gris en las hojas.` });
    } else if (h.bajo > 0.4) {
      rec.push({ nivel: 'aviso', titulo: 'Aire seco',
        texto: `La humedad estuvo bajo ${CULTIVO.hum.ideal[0]} % el ${pct(h.bajo)} del tiempo. Con aire seco la planta transpira más: vigila que el suelo no se seque rápido.` });
    } else {
      rec.push({ nivel: 'ok', titulo: 'Humedad del aire adecuada', texto: 'Sin riesgo alto de hongos por humedad.' });
    }
  }

  // ----- Suelo y riego -----
  if (r.suelo && !sueloRoto) {
    const s = r.suelo;
    txt.push(`El suelo promedió ${num(s.prom)} % según el sensor. Hubo ${r.riegos.length} riego${r.riegos.length === 1 ? '' : 's'} (${num(r.riegosPorDia, 1)} por día)${r.efect ? `, y cada riego subió el suelo en promedio ${num(r.efect.prom, 1)} puntos` : ''}.`);
    if (s.alto > 0.5) {
      rec.push({ nivel: 'serio', titulo: 'Suelo muy húmedo',
        texto: `Pasó el ${pct(s.alto)} del tiempo sobre ${CULTIVO.suelo.ideal[1]} %. La cebolla no tolera el encharcamiento (se pudre el bulbo): revisa el drenaje de la maceta y considera bajar el umbral de riego.` });
    } else if (s.bajo > 0.3 && r.riegosPorDia > 30) {
      rec.push({ nivel: 'serio', titulo: 'Riega sin parar y sigue seco',
        texto: `Riega ${num(r.riegosPorDia)} veces por día y el suelo sigue bajo ${cfg.sueloMin} % el ${pct(s.bajo)} del tiempo. Probablemente el sensor está mal calibrado o desconectado, o el agua no llega a la raíz.` });
    } else if (s.bajo > 0.3) {
      rec.push({ nivel: 'aviso', titulo: 'Suelo seco seguido',
        texto: `Estuvo bajo ${cfg.sueloMin} % el ${pct(s.bajo)} del tiempo. Si el modo automático está activo, 3 s de bomba pueden quedarse cortos: considera subir TIEMPO_RIEGO_MS (máximo 15 s).` });
    } else {
      rec.push({ nivel: 'ok', titulo: 'Riego adecuado', texto: 'La humedad del suelo se mantiene en rango la mayor parte del tiempo.' });
    }
  }

  // ----- Ventilador -----
  if (r.ventHoras > 0) {
    txt.push(`El ventilador estuvo prendido ${num(r.ventHoras, 1)} h en total (${num(r.ventHoras / Math.max(r.horasDatos, 1) * 100)} % del tiempo con datos).`);
    if (r.ventHoras / Math.max(r.horasDatos, 1) > 0.6) {
      rec.push({ nivel: 'aviso', titulo: 'El ventilador casi no se apaga',
        texto: `Estuvo prendido más del 60 % del tiempo: el invernadero se calienta o se humedece más de lo que el ventilador puede sacar. Abre una entrada de aire para que circule.` });
    }
  }

  // ----- Movimiento -----
  if (r.movs.length) {
    txt.push(`El sensor de movimiento detectó ${r.movs.length} evento${r.movs.length === 1 ? '' : 's'} (el último: ${formatoHora(r.movs[r.movs.length - 1])}).`);
    if (r.movs.length / Math.max(r.horasDatos / 24, 1) > 40) {
      rec.push({ nivel: 'aviso', titulo: 'Muchas alertas de movimiento',
        texto: 'Más de 40 detecciones por día: puede ser el ventilador o el sol moviendo cosas frente al PIR. Gira el sensor o baja su sensibilidad (perilla "Sx" del HC-SR501).' });
    }
  }

  // ----- Tendencia reciente -----
  const tend = [];
  if (r.tendT != null && Math.abs(r.tendT) >= 0.5) tend.push(`la temperatura ${r.tendT > 0 ? 'sube' : 'baja'} ${num(Math.abs(r.tendT), 1)} °C por hora`);
  if (r.tendS != null && Math.abs(r.tendS) >= 2) tend.push(`el suelo ${r.tendS > 0 ? 'se humedece' : 'se seca'} ${num(Math.abs(r.tendS), 1)} puntos por hora`);
  if (tend.length) txt.push(`En las últimas 2 horas ${tend.join(' y ')}.`);

  // ----- Veredicto general: el peor nivel de las recomendaciones -----
  const orden = { ok: 0, aviso: 1, serio: 2, critico: 3 };
  rec.sort((a, b) => orden[b.nivel] - orden[a.nivel]);
  const peor = rec[0]?.nivel || 'ok';
  const titulos = {
    ok: 'Todo en orden',
    aviso: 'Bien, con detalles por vigilar',
    serio: 'Hay algo que corregir',
    critico: 'Requiere atención ya',
  };
  const problemas = rec.filter(x => x.nivel !== 'ok').map(x => x.titulo.toLowerCase());
  r.veredicto = {
    nivel: peor,
    titulo: titulos[peor],
    texto: problemas.length ? `Principal: ${problemas.slice(0, 2).join(' y ')}.` : 'Las condiciones estuvieron dentro de lo esperado para la cebolla.',
  };
}
