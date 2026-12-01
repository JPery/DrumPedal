# DrumPedal — pedal de caja de ritmos para directo

Caja de ritmos pensada para manejarse con el pie: arranca con claqueta, mete
fills al final del compás, cambia de sección y termina con remate.

Hay dos versiones con el mismo motor:

- **Web** (`web/`): funciona en el navegador, se instala como app y trabaja sin
  conexión. Incluye editor de setlist, editor de ritmos y mapeo de controlador
  MIDI por aprendizaje. Es la recomendada.
- **Python** (`drumpedal/`): para terminal o para una Raspberry Pi con
  pulsadores GPIO. Se configura con archivos de texto.

## Versión web

```bash
python -m http.server 8000 -d web
```

Abre <http://localhost:8000> en Chrome, Edge o Firefox. El sonido se activa
con la primera pulsación en la página (ratón, pantalla o teclado); un pedal
MIDI no le vale al navegador como primera pulsación.
No hay nada que instalar ni compilar: son archivos estáticos.

Para usarla desde otro dispositivo (tablet, móvil) hay que servirla por HTTPS,
porque el navegador solo permite MIDI y la instalación como app en `localhost`
o en sitios seguros. Lo más cómodo es publicar la carpeta `web/` en GitHub
Pages o similar; una vez abierta, se puede instalar y usar sin conexión.

- **Fills**: en la web, el fill normal empieza a mitad de compás y una segunda
  pulsación lo alarga al compás entero; en Ajustes se puede cambiar a solo el
  último tiempo, que es como funciona la versión Python. Manteniendo pulsado
  el fill, el redoble se repite hasta soltar.
- **Mute**: en la web, un toque corto lo deja puesto y otro lo quita;
  mantenido, dura hasta soltar.
- **Cancelar** (botón, tecla C o Esc, o acción MIDI): deshace el fill de
  este compás, el cambio de sección o canción pendiente, o un final pulsado
  por error.
- **Directo**: botones grandes de inicio/final, fill, sección y mute; tap
  tempo, BPM (siempre enteros) y casilla de cuenta de entrada por canción. Mismos atajos de teclado que abajo.
- **Setlist**: título y BPM de cada canción editables en la lista, reordenar
  arrastrando o con las flechas, duplicar, borrar y añadir a partir de un ritmo. «Ritmo» abre el
  editor de pasos de esa canción (secciones que se pueden mover, duplicar y
  borrar; fills, compás, swing). Cada sección tiene su «Fill auto», que mete
  un fill sola cada 2, 4, 8, 12 o 16 compases; si la sección no tiene fills,
  el ritmo no cambia y solo suena el plato en el compás siguiente. También
  puede pasar sola a la sección siguiente tras N compases, para programar la
  estructura de la canción. Los cambios se oyen al momento, sin parar la
  música.
- **Ajustes**: en cada acción, pulsa «Aprender» y pisa el botón del
  controlador MIDI. En «Sonidos» puedes probar cada instrumento, ajustar su
  volumen y sustituirlo por un archivo de audio tuyo. Volumen general y
  humanización.

El setlist y el mapeo MIDI se guardan en el navegador. «Exportar copia»
descarga un archivo JSON para llevarlos a otro dispositivo o tener un respaldo.
Los sonidos propios también se guardan en el navegador, pero no van en esa
copia: en Ajustes, «Descargar kit» los guarda todos en un ZIP y «Cargar kit»
los recupera. El ZIP también se puede preparar a mano con archivos llamados
`bd.wav`, `sn.wav`, `hh.wav`… (los mismos nombres que usa la versión Python).

Web MIDI no existe en Safari ni en ningún navegador de iPhone/iPad. El
controlador Bluetooth se empareja desde el sistema operativo y el navegador lo
ve como un dispositivo MIDI más.

Tests del motor: `node --test web/test/engine.test.js`

## Versión Python

### Puesta en marcha

Necesita Python 3.8 o superior y PortAudio.

```bash
sudo apt install libportaudio2          # Debian / Ubuntu / Raspberry Pi OS
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python -m drumpedal
```

Para oír cómo suena sin configurar nada de audio:

```bash
python -m drumpedal --demo demo.wav --song 1
```

## Controles (las dos versiones)

| Tecla     | Acción (`config.toml`) | Qué hace |
|-----------|------------------------|----------|
| espacio   | `start_stop`   | Parado: un compás de claqueta y arranca. Sonando: fill hasta el final del compás, remate de plato y bombo en el 1 y se para. Si lo pulsas otra vez durante el final, corta en seco. |
| `f`       | `fill`         | Fill en el último tiempo del compás, y plato en el 1 siguiente. Dos pulsaciones: medio compás. Tres: desde ya hasta el final del compás. |
| `n` / `b` | `next_section` / `prev_section` | Cambia de sección (estrofa, estribillo…) al empezar el compás siguiente, con fill de transición automático. |
| `]` / `[` | `next_song` / `prev_song` | Canción siguiente / anterior. Sonando, entra en el compás siguiente con su tempo. |
| `t`       | `tap`          | Tap tempo (media de las últimas pulsaciones). |
| `+` / `-` | `tempo_up` / `tempo_down` | Tempo ±1 BPM. |
| `m`       | `mute_toggle`  | Mute: la batería calla pero el compás sigue contando; al volver entra en su sitio. |
| —         | `mute`         | Igual, pero solo mientras mantienes el botón pisado (MIDI y GPIO). |
| `q`       | `quit`         | Salir. |

Detalles del fill: los cambios caen siempre en la rejilla, así que no hace
falta pisar con precisión. Si pisas cuando el compás ya está en su última
semicorchea, el fill se guarda para el compás siguiente. Cada sección puede
tener varios fills y se van alternando.

### Controlador MIDI (USB o Bluetooth)

1. Conecta el controlador. Por Bluetooth, emparéjalo desde el sistema; en
   Linux aparece como un puerto MIDI normal (hace falta BlueZ con soporte
   MIDI, que es lo habitual en las distribuciones actuales).
2. `python -m drumpedal --midi-monitor` y pisa cada botón: verás qué envía
   (`"cc:20"`, `"note:60"`, `"pc:1"`…).
3. Pon esas claves en `[midi.map]` de `config.toml` con la acción que quieras.

Configura el controlador en modo momentáneo (envía un valor al pisar y 0 al
soltar), no en modo interruptor.

### Canciones

Cada archivo de `songs/` es una canción y el orden alfabético es el setlist.
Mira `songs/01_rock.toml` como plantilla: cada línea es un instrumento y cada
carácter un paso (`-` silencio, `.` suave, `x` normal, `X` acento).

Opciones de la cabecera: `name`, `tempo`, `beats` (tiempos por compás),
`steps_per_beat` (4 = semicorcheas, 3 = tresillos), `swing` (0 a 0.5, retrasa
las semicorcheas pares) y `count_in` (claqueta sí/no).

Para usar tus propios sonidos, pon una carpeta con `bd.wav`, `sn.wav`,
`hh.wav`, `oh.wav`, `cr.wav`, `rd.wav`, `t1.wav`, `t2.wav`, `t3.wav`, `st.wav`
(los que tengas) e indícala en `kit` dentro de `config.toml`.

### En una Raspberry Pi

- Cualquier Pi 3, 4, 5 o Zero 2 W con Raspberry Pi OS Bookworm sirve.
- La salida de auriculares integrada tiene ruido: mejor un DAC I2S
  (tipo HiFiBerry DAC+ o PCM5102) o una interfaz USB.
- Pulsadores de pedal (momentáneos, normalmente abiertos) entre el pin GPIO y
  GND; no hacen falta resistencias. Descomenta `[gpio.map]` en `config.toml`
  e instala `gpiozero` y `lgpio`.
- Sin pantalla ni teclado el programa funciona igual, solo con MIDI o GPIO.
  Para que arranque al encender, crea un servicio de systemd de usuario que
  ejecute `python -m drumpedal` en esta carpeta.

## Estructura

- `web/engine.js` — motor de la versión web (secuenciador, sintetizador y mezcla en un AudioWorklet).
- `web/app.js` — interfaz: directo, setlist, editor y MIDI.
- `web/presets.js` — ritmos de fábrica.
- `drumpedal/engine.py` — secuenciador y mezclador (toda la lógica de directo).
- `drumpedal/synth.py` — sonidos de batería sintetizados y carga de WAV.
- `drumpedal/songs.py` — formato de canciones.
- `drumpedal/controls.py` — teclado, MIDI y GPIO.
- `tests/` — `python -m pytest`.

## Ideas pendientes

Salida de reloj MIDI para sincronizar un looper, pantalla OLED y LED de tempo,
secuencia de secciones programada por canción (que cambie sola a los N
compases) y metrónomo por auriculares separado de la salida principal.
