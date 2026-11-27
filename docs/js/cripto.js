// Criptografía del navegador (Web Crypto). Hace lo mismo que las placas:
//  - firmar(): HMAC-SHA256(clave, "comando:numero") -> la DevKit lo comprueba.
//  - descifrarFoto(): AES-256-GCM con clave = SHA-256("foto:" + clave) -> lo que cifra la CAM.

const texto = new TextEncoder();
const lector = new TextDecoder();

let claveGuardada = null;   // texto de la clave
let claveHmac = null;       // CryptoKey para firmar
let claveAes = null;        // CryptoKey para descifrar fotos

export async function usarClave(clave) {
  claveGuardada = clave || null;
  claveHmac = claveAes = null;
  if (!clave) return;
  claveHmac = await crypto.subtle.importKey('raw', texto.encode(clave),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const hash = await crypto.subtle.digest('SHA-256', texto.encode('foto:' + clave));
  claveAes = await crypto.subtle.importKey('raw', hash, 'AES-GCM', false, ['decrypt']);
}

export const hayClave = () => !!claveGuardada;

export async function firmar(comando, numero) {
  if (!claveHmac) throw new Error('sin clave');
  const firma = await crypto.subtle.sign('HMAC', claveHmac, texto.encode(`${comando}:${numero}`));
  return [...new Uint8Array(firma)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// Mensaje de la CAM: [12 bytes nonce][cifrado + 16 de sello]
// Descifrado: [2 bytes largo JSON][JSON][JPEG]
export async function descifrarFoto(bytes) {
  if (!claveAes) throw new Error('sin clave');
  const iv = bytes.slice(0, 12);
  const plano = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, claveAes, bytes.slice(12)));
  const largo = (plano[0] << 8) | plano[1];
  const info = JSON.parse(lector.decode(plano.slice(2, 2 + largo)));
  const jpeg = new Blob([plano.slice(2 + largo)], { type: 'image/jpeg' });
  return { info, jpeg };
}
