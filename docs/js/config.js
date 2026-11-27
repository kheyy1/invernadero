// Configuración de la página. Esto NO es secreto: cualquiera puede ver el código
// de una página de GitHub Pages. La clave secreta NUNCA va aquí: se escribe en
// la pestaña Ajustes y se guarda solo en tu navegador.

export const CONFIG = {
  // Broker MQTT público, por WebSocket seguro (la página es https, así que tiene que ser wss)
  broker: 'wss://broker.hivemq.com:8884/mqtt',
  // Debe coincidir con MQTT_PREFIJO de secrets.h
  prefijo: 'invernadero-525e9b7597',
  // Si no llega un estado en este tiempo, se considera que el invernadero está desconectado
  segundosSinDatos: 90,
};

// Rangos ORIENTATIVOS para cebolla (Allium cepa) en invernadero pequeño.
// Sirven para colorear el estado e interpretar los datos; no reemplazan el
// criterio de un agrónomo. El suelo es el % del sensor capacitivo (relativo a
// la calibración seco/mojado), no humedad volumétrica real.
export const CULTIVO = {
  nombre: 'Cebolla',
  temp:  { bajo: 13, ideal: [13, 24], alto: 24, critico: 30, unidad: '°C',
           nota: 'La cebolla crece mejor entre 13 y 24 °C; sobre 30 °C se estresa y el bulbo se forma mal.' },
  hum:   { bajo: 55, ideal: [55, 75], alto: 75, critico: 85, unidad: '%',
           nota: 'Con el aire sobre 80 % por horas aparecen hongos como mildiú velloso y botrytis.' },
  suelo: { bajo: 45, ideal: [45, 80], alto: 80, critico: 90, unidad: '%',
           nota: 'Raíces poco profundas: necesita humedad constante pero sin encharcar (se pudre el bulbo).' },
};
