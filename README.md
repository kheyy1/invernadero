# Invernadero inteligente (ESP32) · página web

Página para monitorear y controlar un invernadero de cebolla hecho con una
ESP32 DevKit (sensores y relés) y una ESP32-CAM. Proyecto de electrónica universitario.

**Funciones:** datos en vivo (temperatura, humedad del aire y del suelo), riego y
ventilador manuales, modo automático, fotos y análisis de la planta con IA,
historial con gráficas, y recomendaciones según los rangos de la cebolla.

## Cómo funciona

```
Página (GitHub Pages) ⇄ broker MQTT público (WebSocket seguro) ⇄ ESP32 DevKit ──HTTP local──> ESP32-CAM
                                                                ESP32-CAM ──(foto cifrada)──> broker
```

- La DevKit publica su estado cada 10 s y un historial de 24 h; la página los
  guarda en el navegador para acumular más tiempo.
- Los comandos van **firmados** (HMAC-SHA256) con una clave que solo conoce el
  dueño; la DevKit rechaza los que no tienen la firma correcta.
- Las fotos van **cifradas** (AES-256-GCM): sin la clave no se pueden ver.
- La clave se escribe en *Ajustes* y se guarda solo en el navegador; no está en este repositorio.

**Modo demostración:** en *Ajustes* (o abriendo la página con `?demo`) se
simula un invernadero con 7 días de datos para ver la página sin el hardware.

La página está en la carpeta `docs/` (HTML, CSS y JavaScript sin dependencias,
salvo la librería MQTT.js incluida en `docs/vendor/`).
