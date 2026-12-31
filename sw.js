// ─── SERVICE WORKER — Programación Diaria ────────────────────────────────────
// Se usa la versión en red si responde rápido; una red lenta no bloquea
// el arranque si quedó una copia de la interfaz en este dispositivo.
// Los datos de Firebase (turnos, PD, tareas) NUNCA pasan por este caché: la
// programación offline vive en pd_cache:* (localStorage) con su TTL de 12 h.
//
// Al publicar una versión nueva hay que subir el número de VERSION: eso borra
// los cachés viejos y fuerza a los clientes a tomar los recursos nuevos.

const VERSION = '2.0-offline.1';
const ESPERA_HTML_MS = 650;
const CACHE_PREFIX = `alisteo:${self.registration.scope}:`;
const CACHE_APP = `${CACHE_PREFIX}${VERSION}-app`;
const CACHE_VENDOR = `${CACHE_PREFIX}${VERSION}-vendor`;

// Recursos propios del proyecto. Se cachean primero y se revalidan por detrás.
const PRECACHE = [
  './index.html',
  './manifest.json?v=20261020',
  './icons/icon-192.png?v=20261020',
  './icons/icon-512.png?v=20261020',
  './icons/icon-maskable-512.png?v=20261020',
  './icons/apple-touch-icon.png?v=20261020',
  './icons/favicon-20261020.png',
  './icons/share-ios.png',
  './favicon-20261020.ico',
  './icons/alisteo-logo.svg',
  './latam-airlines-logo.svg',
];

// Mismos módulos que se importan en index.html. Guardarlos al instalar permite
// reabrir la app aunque la primera visita aún no estuviera controlada por el SW.
const SDK = ['app', 'database', 'auth'].map(
  modulo => `https://www.gstatic.com/firebasejs/12.13.0/firebase-${modulo}.js`
);

// Todo lo que toca Firebase/Google NO se cachea ni se intercepta: son peticiones
// de datos en vivo y una respuesta cacheada sería un turno falso.
const NUNCA_CACHEAR = [
  'firebaseio.com',
  'firebasedatabase.app',
  'firebaseapp.com',
  'web.app',
  'identitytoolkit.googleapis.com',
  'securetoken.googleapis.com',
  'googleapis.com',
  'oauth2.googleapis.com',
];

async function guardarRecursos(nombre, urls) {
  const cache = await caches.open(nombre);
  await Promise.all(urls.map(url => cache.add(new Request(url, { cache: 'reload' })).catch(err => {
    console.warn('[sw] no se pudo cachear', url, err);
  })));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all([
      // Si no se puede completar el arranque offline, conservar el worker anterior.
      caches.open(CACHE_APP).then(cache => cache.add(new Request('./index.html', { cache: 'reload' }))),
      caches.open(CACHE_VENDOR).then(cache => cache.addAll(SDK.map(url => new Request(url, { cache: 'reload' })))),
      guardarRecursos(CACHE_APP, PRECACHE.slice(1))
    ]).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter(k => k.startsWith(CACHE_PREFIX) && k !== CACHE_APP && k !== CACHE_VENDOR)
          .map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

// Permite forzar la actualización desde la app: postMessage({tipo:'actualizar'})
self.addEventListener('message', (event) => {
  if (event.data && event.data.tipo === 'actualizar') self.skipWaiting();
});

function esDeFirebase(url) {
  return NUNCA_CACHEAR.some((h) => url.hostname === h || url.hostname.endsWith('.' + h));
}

// La red sigue actualizando la copia en segundo plano si el usuario arrancó
// con el respaldo. Sin respaldo se espera la red en lugar de inventar una app.
function abrirApp(event, forzada) {
    const cache = caches.open(CACHE_APP);
    const descarga = fetch(event.request, { cache: 'no-cache' });
    event.waitUntil(descarga.then(respuesta => {
        if (!respuesta.ok) return;
        const copia = respuesta.clone();
        return cache.then(c => c.put('./index.html', copia));
    }).catch(() => {}));
    return cache.then(c => c.match('./index.html')).then(guardada => {
        if (!guardada) return descarga;
        return new Promise(resolve => {
            const plazo = setTimeout(() => resolve(guardada), forzada ? 2000 : ESPERA_HTML_MS);
            const listo = respuesta => { clearTimeout(plazo); resolve(respuesta); };
            descarga.then(respuesta => listo(respuesta.ok ? respuesta : guardada), () => listo(guardada));
        });
    }, () => descarga);
}

// Activos de interfaz y SDK versionado; no incluye datos de usuarios.
async function recursoCachePrimero(event, nombre) {
    const request = event.request;
    const cache = await caches.open(nombre);
    const guardada = await cache.match(request);
    if (guardada) return guardada;
    const respuesta = await fetch(request);
    if (respuesta.ok) event.waitUntil(cache.put(request, respuesta.clone()).catch(() => {}));
    return respuesta;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;

  if (request.method !== 'GET') return;

  let url;
  try { url = new URL(request.url); } catch (e) { return; }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  if (esDeFirebase(url)) return;

  // Navegación = abrir la app.
  const alcance = new URL(self.registration.scope);
  if (request.mode === 'navigate' && url.origin === alcance.origin
      && (url.pathname === alcance.pathname || url.pathname === alcance.pathname + 'index.html')) {
    event.respondWith(abrirApp(event, url.searchParams.has('_v')));
    return;
  }

  // Manifiesto, iconos y logos propios: no bloquear el arranque si la red es lenta.
  const esPropio = url.origin === self.location.origin
    && (url.pathname.endsWith('/manifest.json') || url.pathname.includes('/icons/') || url.pathname.endsWith('/favicon-20261020.ico') || url.pathname.endsWith('.svg'));
  if (esPropio) {
    event.respondWith(recursoCachePrimero(event, CACHE_APP));
    return;
  }

  if (request.destination === 'script' && SDK.includes(url.href)) {
    event.respondWith(recursoCachePrimero(event, CACHE_VENDOR));
  }
});
