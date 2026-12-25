// Avisos del visor en el celular: corre aunque la página esté cerrada. Solo muestra lo que manda el servidor
// y abre el visor al tocarlo; no toca ningún pedido de la página ni guarda nada.
'use strict';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let n = null; try { n = e.data.json().notification; } catch { /* sin datos */ }
  // El iPhone desde iOS 18.4 muestra solo el aviso que mandó el servidor (ver lib/push.js): ahí no hay que hacer nada
  if (!n || e.notification || e.proposedNotification) return;
  e.waitUntil(self.registration.showNotification(n.title, { body: n.body, lang: 'es-AR' }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const abiertas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (abiertas.length) { try { return await abiertas[0].focus(); } catch { /* no se dejó: se abre otra */ } }
    return self.clients.openWindow('/');
  })());
});
