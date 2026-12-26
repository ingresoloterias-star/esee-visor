# Esee Visor

Mirá las cámaras de un DVR/NVR chino de los que usan la app **EseeCloud** (firmware Juan / dvr163, por ejemplo el K8210-3WS) desde la tele, el celular o la PC, dentro de tu red de casa y sin pasar por la nube.

Estos equipos no ofrecen RTSP ni ONVIF: solo hablan un protocolo propio ("kp2p") por WebSocket en el puerto 10000. Esee Visor es un servidor chico en Node.js que habla ese protocolo, convierte el video H.264 a MP4 fragmentado y lo muestra en una página web.

## Qué hace

- Grilla con todas las cámaras en vivo.
- Cámara a pantalla completa, en calidad baja o alta (HD).
- Movimiento (PTZ) y zoom, con botones en pantalla, teclado o control remoto.
- Velocidad PTZ ajustable por cámara desde el engranaje; el ajuste se comparte entre los dispositivos conectados al visor.
- Sonido en vivo de la cámara y botón para hablar por su parlante (requiere HTTPS).
- Grabaciones del disco del DVR: línea de tiempo por día con los tramos de movimiento marcados, salto entre eventos, velocidad y zoom de la línea de tiempo.
- Descarga de un tramo (marcar inicio y fin): al tocar "Descargar tramo" se elige de qué cámaras bajar ese mismo tramo. Con una cámara baja un `.mp4`; con varias, un solo `.zip` con un `.mp4` por cámara (útil cuando un evento lo toman varias cámaras). Si en el medio la cámara dejó de grabar un rato, la imagen queda quieta ese tiempo: así el video dura lo que se pidió y el sonido va a la par.
- Elegir qué cámaras se ven en la grilla (botón "▦ Cámaras" arriba a la derecha): de una sola hasta todas. Se guarda en cada dispositivo, así el Fire TV puede mostrar todas y el iPhone unas pocas; mostrar menos también baja la carga del DVR.
- Posiciones guardadas (presets PTZ) por cámara (botón "◎ Pos." en la vista de una cámara): guardás la posición actual con un nombre (la cámara guarda también el zoom) y después tocás el nombre para que vaya directo ahí. Se comparten entre dispositivos.
- Botones rápidos 1–4 arriba del zoom: en "◎ Pos." asignás cualquier posición a uno de esos botones, y después tocás el botón para ir directo a esa posición sin abrir el panel.
- Zoom a un recuadro: en la vista de una cámara tocás el botón "⬚ Zona" y después dibujás una zona con el dedo/mouse; se acerca ahí al instante (zoom digital de la imagen). El botón se desactiva solo después de dibujar uno, así no se activa al tocar la imagen sin querer. En las cámaras que mueven, el botón "Acercar cámara" lleva la cámara a ese punto con el motor y le da todo el zoom óptico (~3,9×). El motor no informa su posición y se mueve a saltos, así que el visor se guía por la imagen: recorta el punto marcado y, después de cada movimiento, lo vuelve a buscar en el video para saber dónde quedó. Lo lleva hacia el "eje del zoom" de esa cámara (el lente no acerca exactamente hacia el centro de la imagen; el visor lo mide solo y lo guarda por cámara), acerca, ubica dónde quedó el punto dentro de la imagen acercada y, si quedó lejos, lo corrige con el motor. El ajuste final lo da el zoom digital, centrado exactamente sobre el punto. Si la cámara llega al tope de su giro antes de alcanzarlo, acerca menos para que el punto no quede fuera de cuadro. Antes de mover guarda la posición, y el botón "↩ Volver" la devuelve exactamente a donde estaba. "Quitar zoom" o Atrás vuelve a la imagen completa. Funciona mejor sobre objetivos con detalle (una reja, un auto, una puerta); sobre follaje que se mueve, superficies lisas o algo que pasa por delante mientras centra, puede quedar algo corrido, y si no logra seguir el punto se detiene sin acercar.
- Imagen flotante (PiP) donde el navegador lo permite.
- Si lo que se ve deja de ser en vivo (se cortó el Wi-Fi, se apagó la PC o el DVR), a los 8 segundos oscurece la imagen, lo dice y sigue reintentando. Una cámara caída muestra desde cuándo está sin señal.
- Señal de cada cámara, tal como la informa el DVR, en ⚙ dentro de cualquier cámara. Se actualiza sola mientras está abierto: sirve para ver si mejora al mover la cámara o la antena.
- Avisos en el celular cuando una cámara lleva 5 minutos sin señal, y otro cuando vuelve (ver [Avisos](#avisos)).
- Se actualiza solo: el servidor baja las versiones nuevas desde GitHub y las pantallas abiertas se recargan.
- Sin dependencias: solo hace falta Node.js 22 o más nuevo.

## Instalación

Hace falta una computadora que quede encendida en la misma red que el DVR.

1. Instalá [Node.js](https://nodejs.org) y [Git](https://git-scm.com).
2. Cloná este repositorio.
3. Copiá `config.example.json` como `config.json` y completá la IP, el usuario y la clave del DVR. Ese archivo no se sube nunca a GitHub.
4. Ajustá `cameras.json` con los canales que tengas conectados (los canales empiezan en 0).
5. Ejecutá `iniciar.bat`. Muestra la dirección para abrir, por ejemplo `http://192.168.0.50:8080`.

### Dejarlo corriendo sin ventana

Cerrá `iniciar.bat` y ejecutá `instalar-inicio.bat` una vez: el servidor queda corriendo oculto y arranca solo cada vez que iniciás sesión en Windows. Lo que imprime queda en `servidor.log`. Con `detener.bat` se detiene y con `quitar-inicio.bat` deja de arrancar solo.

### Que arranque al encender la PC (sin iniciar sesión)

Ejecutá `instalar-servicio.bat`. Pide permiso de administrador y la clave de Windows del usuario, y crea una tarea programada ("EseeVisor") que arranca con la PC, aunque nadie inicie sesión. Reemplaza al arranque de `instalar-inicio.bat`. Se quita con `quitar-servicio.bat`. Después de `detener.bat`, vuelve a arrancar con `schtasks /Run /TN EseeVisor` o reiniciando la PC.

## Uso

Abrí esa dirección en el navegador del dispositivo.

- **Amazon Fire TV**: con el navegador Silk. Guardala en favoritos.
- **iPhone / iPad**: en Safari, Compartir → "Agregar a inicio" para tenerla como app a pantalla completa.
  - El ícono abre como app a pantalla completa. iOS no permite la imagen flotante (PiP) en ese modo; para usar PiP, tocá el botón **PiP** cuatro veces seguidas y la cámara se abre en Safari (ahí sí anda PiP). Si preferís tener siempre Safari, agregá a inicio la dirección terminada en `/safari`.

| Tecla / control | En la grilla | En una cámara |
|---|---|---|
| Flechas | Elegir cámara | Mover la cámara |
| OK / Enter | Abrir | Cambiar calidad baja / HD |
| + / − (o avance / retroceso) | — | Zoom |
| 1 a 9 | Abrir esa cámara | Cambiar a esa cámara |
| Atrás / Esc | — | Volver a la grilla |

## PIN de acceso

Agregá `"pin": "1234"` (el número que quieras) en `config.json` y reiniciá el servidor. Cada dispositivo lo pide una sola vez.

## Entrar con Face ID (o huella)

Con un PIN configurado, cada dispositivo puede registrar una llave de acceso y entrar con Face ID en vez del PIN. El navegador solo lo permite en páginas HTTPS con nombre, no por IP. La forma simple es Tailscale:

1. Instalá [Tailscale](https://tailscale.com/download) en la computadora del servidor y en el teléfono, con la misma cuenta.
2. En la computadora del servidor ejecutá `tailscale serve --bg 8080`. Si HTTPS no está habilitado en tu red de Tailscale, el comando muestra un enlace para activarlo. Al terminar informa la dirección, del tipo `https://nombre-pc.tu-red.ts.net`.
3. Abrí esa dirección en el teléfono, entrá con el PIN y tocá **Activar Face ID**.
4. En iPhone: Compartir → "Agregar a inicio". Desde ese ícono la app pide la cara al abrir y vuelve a pedirla tras 5 minutos fuera.

Las llaves registradas se guardan en `passkeys.json` (no se sube a GitHub). Para dar de baja un dispositivo, borrá su entrada de ese archivo y reiniciá.

## Seguridad

- Sin PIN, cualquiera conectado a tu red puede ver y mover las cámaras desde la página.
- No abras el puerto 8080 a internet. Para ver las cámaras desde afuera usá una VPN (por ejemplo Tailscale o WireGuard).

## Archivos

- `server.js`: servidor web y manejo de canales.
- `lib/kp2p.js`: cliente del protocolo del DVR.
- `lib/fmp4.js`: empaquetador de H.264 a MP4 fragmentado.
- `public/index.html`: la página del visor.
- `lib/recordings.js`: búsqueda y reproducción de grabaciones.
- `lib/salud.js`: vigilancia de las cámaras. Guarda lo que sabe en `salud.json` (no se sube a GitHub).
- `lib/push.js` y `public/sw.js`: notificaciones. La clave propia y los dispositivos anotados quedan en `avisos.json` (no se sube a GitHub).
- `test/`: pruebas automáticas, contra un DVR de mentira. Se corren con `npm test`.
- `tools/probe.js`: diagnóstico; conecta, lista códec y resolución por canal y guarda unos segundos de video.

## Avisos

El servidor revisa las cámaras una vez por minuto, aunque nadie las esté mirando. Si una lleva 5 minutos sin señal manda una notificación a los dispositivos que la pidieron, y otra cuando vuelve. Si lo que no responde es el DVR, avisa eso en lugar de una por cámara.

Se activa una vez en cada dispositivo: entrá a una cámara → ⚙ → "Avisos en este dispositivo" → **Activar avisos**. Llega uno de prueba en el momento. Hace falta la dirección HTTPS (la misma de Face ID) y, en iPhone, abrirlo desde el ícono agregado a inicio, con iOS 16.4 o más nuevo.

- Si se apaga la computadora del servidor, o se queda sin internet, no puede avisar. Los avisos pendientes salen cuando vuelve la conexión.
- Mientras se prepara una descarga la revisión espera: el DVR no puede con las dos cosas.
- Vigila que haya imagen: no avisa si el DVR deja de grabar mientras la cámara sigue dando señal, ni si la imagen va y viene sin llegar a 5 minutos seguidos de corte (eso se ve en la pantalla).
- Los avisos viajan por el servicio de notificaciones del teléfono o del navegador (Apple, Google, Mozilla o Microsoft), cifrados de punta a punta.

## Botón para abrir la reja o el portón (eWeLink)

Permite poner en la cámara que elijas un botón que acciona un dispositivo eWeLink (Sonoff y compatibles). Se configura desde la app y se puede cambiar de cámara cuando quieras.

Requisitos: tener un PIN configurado y HTTPS (Tailscale).

1. Creá la aplicación de desarrollador en [dev.ewelink.cc](https://dev.ewelink.cc). Como **dirección de redirección** poné la que muestra la app en Ajustes de cámara → "Botón para abrir" (algo como `https://tu-equipo.ts.net/ewelink/callback`).
2. Pegá el **APPID** y el **APP SECRET** en el archivo `ewelink.json` del servidor y reiniciá.
3. En la app, entrá a una cámara → ⚙ (Ajustes) → "Conectar ahora" e iniciá sesión en eWeLink (hacelo desde la PC del servidor).

La sincronización recorre todos tus "hogares" de eWeLink, así aparecen tus propios dispositivos aunque estén en distintos hogares. Si alguno igual no se lista (por ejemplo, marcas que la API no autoriza), agregá su ID de dispositivo a `includeDeviceIds` en `ewelink.json` para traerlo por ID. Los ID se obtienen en eWeLink → Ajustes del dispositivo → Información del dispositivo.
4. En cualquier cámara, ⚙ → elegí el dispositivo, el texto del botón y qué hace (pulso / alternar / encender / apagar) → **Guardar botón**. Aparece en esa cámara.

Para moverlo a otra cámara: en la cámara vieja ⚙ → **Quitar**; en la nueva ⚙ → elegí el dispositivo → Guardar. El botón pide un segundo toque antes de accionar, para no abrir por accidente. El control va primero por tu red local y, si falla, por la nube de eWeLink.

## Limitaciones conocidas

- El sonido de las grabaciones solo se escucha a velocidad 1x.
- La velocidad rápida de grabaciones depende de lo que entregue el DVR (en la práctica, unas 2 o 3 veces el tiempo real).
- La hora impresa en la imagen puede diferir unos segundos de la línea de tiempo: son relojes distintos (cámara y DVR).
- Hablar por el parlante solo aparece en páginas HTTPS (el navegador no da el micrófono de otra forma) y es de una vía por vez: mientras la cámara reproduce tu voz, silencia su propio micrófono. Si el sonido saliera con ruido, se puede probar otro formato agregando `"talkFormat": "V2"` (o `V3`, `V4`) en `cameras.json`.
- Las luces (infrarrojo y LED blanco) no se pueden manejar: el DVR acepta el ajuste `ModeSetting.IRCutFilterMode` pero no lo reenvía a las cámaras, y `ledPwm` vuelve vacío.
- Solo H.264. Las cámaras que transmitan en H.265 no se ven.
- En iPhone anterior a iOS 17.1 se usa HLS, con unos segundos de demora.
