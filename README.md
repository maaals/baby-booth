# Baby Booth

Una mesa de mezclas de DJ para dormir a un bebé. Es una web app instalable (PWA), pensada para el móvil, que funciona sin conexión y no necesita servidor: todo el sonido se genera en el propio teléfono.

> «Para TRIMI, el mejor DJ de GALA»

## Qué hace

- **6 canales**: ruido blanco, ruido rosa, ruido marrón, lluvia, olas y latido de corazón (con control de BPM de 50 a 90). Cada canal tiene fader de volumen, botón de mute y vúmetro de LEDs.
- **Master** y un botón grande de **Play/Stop**.
- **Temporizador de sueño**: 15, 30, 45 o 60 minutos, o sin límite. En los últimos 5 minutos el volumen baja poco a poco hasta el silencio y la app se para sola. Si hace falta más tiempo, toca otra duración o vuelve a tocar la que está encendida: la cuenta empieza de nuevo y, si el volumen ya estaba bajando, vuelve a subir despacio (unos segundos), nunca de golpe.
- **Sets**: guarda la mezcla actual con un nombre, cárgala, renómbrala o bórrala. Vienen tres de fábrica: **Warm up** (rosa + latido), **Peak time** (blanco + lluvia) y **Closing set** (marrón + olas). Un set guarda los canales y el BPM del latido, no el master: cargar un set nunca cambia el volumen general que tengas puesto.
- **Modo noche**: la pantalla se queda casi en negro, solo con el tiempo restante y un botón de stop, para no deslumbrar en la habitación. Con un doble toque en la pantalla se vuelve a la mesa sin parar el sonido.
- **Segundo plano**: controles de reproducción en la pantalla de bloqueo (Media Session) y opción de mantener la pantalla encendida (Wake Lock).
- **Pantalla de bienvenida** la primera vez que se abre, con la dedicatoria.

Todo lo que ajustas (mezcla, sets, temporizador) se guarda en el propio dispositivo (`localStorage`). No hay cuentas ni se envía nada a ningún sitio.

## Requisitos

- [Node.js](https://nodejs.org) 20.19+ o 22.12+ (recomendado: la LTS actual, 22 o 24). Incluye `npm`.

## Arrancar en local

```bash
npm install
npm run dev
```

Abre la dirección que aparece en la terminal (normalmente `http://localhost:5173`).

### Abrirlo desde el móvil (misma wifi)

```bash
npm run dev -- --host
```

La terminal mostrará una dirección de red, del tipo `http://192.168.1.23:5173`. Ábrela en el navegador del móvil.

**Aviso:** instalar la app, el modo sin conexión y mantener la pantalla encendida solo funcionan con **HTTPS** o en `localhost`. Por una dirección `http://192.168…` el sonido y los controles se pueden probar, pero no la instalación. Para probar la app completa en el móvil, despliégala (ver más abajo).

Además, el servidor de desarrollo no usa el service worker. Para probar en el ordenador el modo sin conexión y la instalación:

```bash
npm run build
npm run preview
```

y abre `http://localhost:4173`.

### Modo de prueba rápido: `?fast=1`

Añade `?fast=1` a la dirección (por ejemplo `http://localhost:5173/?fast=1`) y cada minuto del temporizador durará un segundo: el de 15 min dura 15 s y el fade out ocupa los últimos 5 s. Sirve para comprobar el temporizador sin esperar.

## Cambiar los nombres

Los nombres de la dedicatoria están en un único archivo, [`src/config.ts`](src/config.ts):

```ts
export const DJ_NAME = 'TRIMI';
export const BABY_NAME = 'GALA';
```

Cambia esos dos textos, guarda y vuelve a generar y publicar la app (`npm run build` y el despliegue que uses). En ese mismo archivo están la frase de bienvenida y otros ajustes (opciones del temporizador, minutos de fade out, rango de BPM). Las opciones del temporizador se muestran todas en una fila: mejor no pasar de 4 o 5.

La pantalla de bienvenida solo sale la primera vez. Para volver a verla, borra los datos del sitio en el navegador o desinstala y reinstala la app.

## Generar la versión para publicar

```bash
npm run build
```

El resultado queda en la carpeta `dist/`: son archivos estáticos que se pueden subir a cualquier alojamiento. Las rutas son relativas, así que funciona igual en la raíz de un dominio que en una subcarpeta (por ejemplo `usuario.github.io/baby-booth/`), sin configurar nada.

## Desplegar

En los tres casos: comando de build `npm run build`, carpeta de salida `dist`.

### Vercel

1. Sube el proyecto a un repositorio de GitHub.
2. En [vercel.com](https://vercel.com), **Add New → Project** e importa el repositorio.
3. Vercel detecta Vite solo. Pulsa **Deploy**.

Sin repositorio: `npx vercel --prod` desde la carpeta del proyecto.

### Netlify

- Con repositorio: **Add new site → Import an existing project**, comando `npm run build`, directorio de publicación `dist`.
- Sin repositorio: ejecuta `npm run build` y arrastra la carpeta `dist` a [app.netlify.com/drop](https://app.netlify.com/drop).

### GitHub Pages

1. Sube el proyecto a un repositorio de GitHub.
2. En el repositorio: **Settings → Pages → Source: GitHub Actions**.
3. Sube el código a la rama `main`. El proyecto ya incluye el archivo `.github/workflows/deploy.yml`, que publica la app en cada subida, con este contenido:

```yaml
name: Deploy to GitHub Pages

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: pages
  cancel-in-progress: true

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npm run build
      - uses: actions/upload-pages-artifact@v4
        with:
          path: dist

  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - id: deployment
        uses: actions/deploy-pages@v4
```

La app quedará en `https://TU-USUARIO.github.io/NOMBRE-DEL-REPO/`. Si GitHub avisa de que alguna acción está obsoleta, sube su número de versión.

### Actualizaciones

Al publicar una versión nueva, la app instalada la descarga en segundo plano la próxima vez que se abre con conexión y la usa **a partir del siguiente arranque**. Nunca se recarga sola mientras está abierta, para no cortar el sonido con el bebé dormido. Si acabas de publicar un cambio y no lo ves: abre la app, ciérrala del todo y vuelve a abrirla.

## El código QR

Con la app ya publicada, crea un QR que apunte a su dirección (la `https://…` del despliegue). Dos formas sencillas:

- En Chrome de escritorio: abre la dirección, haz clic derecho sobre la página y elige **Crear código QR para esta página**.
- Desde la terminal, con el generador incluido en el proyecto (sin instalar nada): `npm run qr -- "https://tu-direccion"`. Crea `baby-booth-qr.png` y `baby-booth-qr.svg` (este último, vectorial, es el mejor para imprimir).

Prueba el QR con un móvil antes de imprimirlo.

## Instalar en el móvil

- **iPhone (Safari)**: abre la dirección, pulsa **Compartir** y luego **Añadir a pantalla de inicio**.
- **Android (Chrome)**: abre la dirección, menú **⋮** y **Instalar aplicación** (o **Añadir a pantalla de inicio**).

Una vez instalada se abre a pantalla completa, como una app más, y funciona sin conexión después de abrirla una vez con conexión.

En **iPhone** conviene saber tres cosas:

- La app instalada guarda sus datos aparte de Safari. Los sets que guardes en la pestaña de Safari **no pasan** a la app instalada (y volverá a salir la bienvenida): instala primero y crea los sets dentro de la app.
- La primera vez que abras la app instalada tiene que haber conexión; a partir de ahí funciona sin ella.
- Si solo se usa en una pestaña de Safari, sin instalar, iOS puede borrar los datos del sitio (sets incluidos) tras unos siete días sin abrirlo. La app instalada no tiene ese límite.

La app instalada en iPhone arranca con una pantalla de inicio oscura (las imágenes de `public/splash/`), para no deslumbrar al abrirla de noche. iOS la guarda en el momento de añadir la app a la pantalla de inicio: si cambias esas imágenes, hay que quitar la app y volver a añadirla.

Si la app está abierta a la vez en dos sitios que comparten datos (por ejemplo, una pestaña de Chrome y la app instalada en Android), los sets se sincronizan entre ambos; la mezcla de cada uno es independiente.

## Cómo se genera el sonido

No hay ningún archivo de audio: todo se sintetiza en el propio teléfono con la Web Audio API del navegador, sin librerías.

- **Ruido blanco, rosa y marrón**: se generan por código en bucles largos (de 10 a 14 segundos, cada uno de una duración distinta) con la unión tratada para que no se aprecie.
- **Lluvia y olas**: ruido filtrado y modulado con osciladores lentos (LFO).
- **Latido**: osciladores con una envolvente, al tempo que marque el control de BPM: un golpe grave para altavoces de verdad y unos parciales más agudos y muy cortos para que también se oiga por el altavoz del móvil.
- Los canales con el fader a cero o en mute dejan de generarse al cabo de un momento, para gastar menos batería.
- Todos los cambios de volumen (play, stop, mute, faders, fade out del temporizador) se hacen con rampas suaves, sin clics.

El sonido solo arranca después de que toques un botón: es un requisito de los navegadores, sobre todo de Safari en iOS.

## Pantalla bloqueada y segundo plano

La app usa **Media Session** (título y botones de play/pausa en la pantalla de bloqueo) y, si lo activas, **Wake Lock** para que la pantalla no se apague. Límites que conviene conocer:

- Quien decide si una web sigue sonando con la pantalla bloqueada es el sistema del teléfono. En Android con Chrome suele funcionar bien. iOS es más estricto y puede pausar el sonido al bloquear o al cambiar de app, según la versión: para que siga sonando con el iPhone bloqueado hace falta **iOS 17.5 o posterior**.
- Si el sistema corta el sonido (una llamada, otra app que se pone a sonar, unos auriculares que se desconectan), la app queda en pausa con el botón PLAY. Tras un corte breve el sonido vuelve solo, con una entrada suave. Si pasan más de un par de minutos, o si fue otra app la que se quedó con el audio, ya no arranca sola al volver a mirar la pantalla: hay que tocar PLAY.
- Si en tu teléfono se corta al bloquear, la alternativa fiable es dejar la app abierta en **modo noche** con la opción de mantener la pantalla encendida: la pantalla queda casi negra y el sonido no se interrumpe. Mejor con el móvil enchufado.
- Wake Lock no existe en todos los navegadores y el sistema puede desactivarlo con poca batería.
- En iPhone, si no suena nada, comprueba el volumen multimedia y el interruptor de silencio.

## Estructura del proyecto

```text
index.html               Página única: metadatos de PWA e iconos
vite.config.ts           Configuración de Vite y generación del service worker (sw.js)
public/
  manifest.webmanifest   Manifiesto de la app instalable
  favicon.ico
  icons/                 Iconos (SVG y PNG)
  splash/                Pantallas de inicio oscuras para iPhone
scripts/
  gen-icons.mjs          Genera los iconos y las pantallas de inicio (npm run icons)
src/
  config.ts              Nombres de la dedicatoria y ajustes ← lo que se cambia
  types.ts               Tipos compartidos
  main.tsx               Punto de entrada
  App.tsx                Pantalla principal: bienvenida, mesa y modo noche
  audio/                 Motor de sonido (Web Audio), Media Session y Wake Lock
  state/                 Estado de la app, sets guardados y persistencia
  components/            Interfaz: canales, faders, vúmetros, temporizador, modo noche…
  styles/                Hojas de estilo
  pwa/                   Registro del service worker
```

## Comandos

| Comando             | Qué hace                                                   |
| ------------------- | ---------------------------------------------------------- |
| `npm run dev`       | Servidor de desarrollo                                     |
| `npm run build`     | Comprueba los tipos y genera `dist/`                       |
| `npm run preview`   | Sirve `dist/` en local para probar la versión final        |
| `npm run typecheck` | Solo comprueba los tipos                                   |
| `npm run icons`     | Regenera iconos y pantallas de inicio (`scripts/gen-icons.mjs`) |
| `npm run qr -- URL` | Genera el código QR de esa dirección (`scripts/gen-qr.mjs`)      |
