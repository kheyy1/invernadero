// Galería de fotos guardada en el navegador (IndexedDB: una base de datos del
// navegador que acepta archivos grandes como imágenes). Guarda las últimas 40.
// Las fotos se guardan YA descifradas, solo en este dispositivo.
// También en modo demostración se usan estas fotos reales (la demo solo simula el historial).
// persistente = false deja las fotos solo en memoria (por si no hay IndexedDB).

const MAX_FOTOS = 40;

export class Galeria {
  constructor(persistente) {
    this.persistente = persistente && 'indexedDB' in window;
    this.memoria = new Map();
    this.db = this.persistente ? abrir() : null;
  }

  async guardar(foto) {   // foto = {id, ts, motivo, estado, ia, datos, w, h, jpeg (Blob)}
    this.memoria.set(foto.id, foto);
    if (!this.db) return this.podarMemoria();
    try {
      const db = await this.db;
      await tx(db, 'readwrite', s => s.put(foto));
      const todas = await this.listar();
      for (const f of todas.slice(MAX_FOTOS)) await tx(db, 'readwrite', s => s.delete(f.id));
    } catch { /* sin almacenamiento: queda en memoria */ }
  }

  podarMemoria() {
    const ordenadas = [...this.memoria.values()].sort((a, b) => b.ts - a.ts);
    for (const f of ordenadas.slice(MAX_FOTOS)) this.memoria.delete(f.id);
  }

  async listar() {
    let lista = [...this.memoria.values()];
    if (this.db) {
      try {
        const db = await this.db;
        const guardadas = await tx(db, 'readonly', s => s.getAll());
        const ids = new Set(lista.map(f => f.id));
        lista = lista.concat(guardadas.filter(f => !ids.has(f.id)));
      } catch { /* solo memoria */ }
    }
    return lista.sort((a, b) => (b.ts - a.ts) || String(b.id).localeCompare(String(a.id)));
  }

  async borrarTodas() {
    this.memoria.clear();
    if (!this.db) return;
    try { const db = await this.db; await tx(db, 'readwrite', s => s.clear()); } catch { /* nada */ }
  }
}

function abrir() {
  return new Promise((ok, mal) => {
    const pedido = indexedDB.open('invernadero', 1);
    pedido.onupgradeneeded = () => pedido.result.createObjectStore('fotos', { keyPath: 'id' });
    pedido.onsuccess = () => ok(pedido.result);
    pedido.onerror = () => mal(pedido.error);
  });
}

function tx(db, modo, accion) {
  return new Promise((ok, mal) => {
    const t = db.transaction('fotos', modo);
    const pedido = accion(t.objectStore('fotos'));
    t.oncomplete = () => ok(pedido?.result);
    t.onerror = () => mal(t.error);
  });
}
