"""Pedal de caja de ritmos. Uso: python -m drumpedal [opciones]"""
from __future__ import annotations

import argparse
import sys
import wave
from pathlib import Path

try:
    import tomllib
except ModuleNotFoundError:  # Python < 3.11: pip install tomli
    import tomli as tomllib

import numpy as np

from .controls import ACTIONS, KEYS, Controller, Keyboard, check_mapping, midi_inputs, midi_monitor, open_gpio, open_midi
from .engine import COUNT_IN, ENDING, STOPPED, Engine
from .songs import SongError, load_songs
from .synth import build_kit


def status_line(st: dict) -> str:
    icon = {STOPPED: "■", COUNT_IN: "…", ENDING: "▶"}.get(st["state"], "▶")
    section = st["section"] + (f" → {st['next_section']}" if st["next_section"] else "")
    song = st["song"] + (f" → {st['next_song']}" if st["next_song"] else "")
    if st["state"] == STOPPED:
        beats = "○ " * st["beats"]
    else:
        beats = "".join("● " if i == st["beat"] else "○ " for i in range(st["beats"]))
    flags = ("FILL " if st["fill"] else "") + ("MUTE " if st["muted"] else "") + ("FINAL" if st["state"] == ENDING else "")
    return f"{icon} {song} │ {section} │ {st['tempo']:3d} BPM │ compás {st['bar']:3d} │ {beats}│ {flags}"


def render_demo(engine: Engine, path: str) -> None:
    """Graba un WAV de demostración sin tarjeta de sonido: claqueta, fills, cambio y final."""
    song = engine.song
    bar = 60.0 / song.tempo * song.beats
    # (momento en compases desde el arranque, orden) — el compás 0 es la claqueta
    script = [
        (0.0, ("start_stop", None)),
        (2.5, ("fill", None)),  # fill corto: último tiempo
        (4.3, ("fill", None)),
        (4.4, ("fill", None)),  # dos pulsaciones: medio compás
        (6.5, ("section", 1)),  # cambio de sección con fill de transición
        (8.5, ("fill", None)),
        (10.5, ("start_stop", None)),  # final con remate
    ]
    block, t, chunks = 256, 0.0, []
    total = bar * 12.5
    while t < total:
        while script and script[0][0] * bar <= t:
            engine.send(*script.pop(0)[1])
        chunks.append(engine.render(block))
        t += block / engine.sr
    audio = (np.concatenate(chunks) * 32767).astype("<i2")
    with wave.open(path, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(engine.sr)
        w.writeframes(audio.tobytes())
    print(f"Demo de '{song.name}' guardada en {path}")


def main() -> int:
    ap = argparse.ArgumentParser(prog="drumpedal", description="Pedal de caja de ritmos para directo")
    ap.add_argument("--config", default="config.toml", help="archivo de configuración")
    ap.add_argument("--songs", default="songs", help="carpeta con las canciones (.toml)")
    ap.add_argument("--device", help="dispositivo de salida de audio (nombre o número)")
    ap.add_argument("--list-devices", action="store_true", help="lista dispositivos de audio y MIDI")
    ap.add_argument("--midi-monitor", action="store_true", help="muestra lo que envía el controlador MIDI")
    ap.add_argument("--demo", metavar="WAV", help="graba una demo en un WAV y sale (no necesita audio)")
    ap.add_argument("--song", type=int, default=1, help="canción inicial (1 = la primera)")
    args = ap.parse_args()

    cfg = {}
    if Path(args.config).exists():
        with open(args.config, "rb") as f:
            cfg = tomllib.load(f)
    audio, midi, gpio = cfg.get("audio", {}), cfg.get("midi", {}), cfg.get("gpio", {})

    if args.list_devices:
        import sounddevice as sd

        print(sd.query_devices())
        try:
            print("\nEntradas MIDI:", *(midi_inputs() or ["(ninguna)"]), sep="\n  ")
        except Exception as exc:  # mido / rtmidi sin instalar
            print(f"\nMIDI no disponible: {exc}")
        return 0
    if args.midi_monitor:
        midi_monitor(midi.get("port", ""))
        return 0

    try:
        songs = load_songs(args.songs)
        check_mapping(midi.get("map", {}), "[midi.map]")
        check_mapping(gpio.get("map", {}), "[gpio.map]")
    except (SongError, ValueError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    sr = int(audio.get("samplerate", 44100))
    engine = Engine(
        songs,
        build_kit(sr, audio.get("kit") or None),
        sr=sr,
        humanize=float(audio.get("humanize", 0.06)),
        master=float(audio.get("master", 0.7)),
    )
    if not 1 <= args.song <= len(songs):
        print(f"Error: --song debe estar entre 1 y {len(songs)}", file=sys.stderr)
        return 1
    if args.song > 1:
        engine.send("song", args.song - 1)  # avanza desde la primera
        engine.render(0)  # aplica la orden antes de empezar

    if args.demo:
        render_demo(engine, args.demo)
        return 0

    import sounddevice as sd

    controller = Controller(engine)
    handles = []  # mantener vivas las referencias a puertos y pulsadores
    if midi.get("map"):
        try:
            ports = open_midi(controller, midi["map"], midi.get("port", ""))
            handles += ports
            print("MIDI:", ", ".join(p.name for p in ports) if ports else "ningún controlador encontrado")
        except Exception as exc:
            print(f"MIDI no disponible: {exc}")
    if gpio.get("map"):
        try:
            handles += open_gpio(controller, gpio["map"])
            print("GPIO: pulsadores activos en pines", ", ".join(gpio["map"]))
        except Exception as exc:
            print(f"GPIO no disponible: {exc}")

    def callback(outdata, frames, _time, _status):
        outdata[:] = engine.render(frames)

    device = args.device or audio.get("device") or None
    if isinstance(device, str) and device.isdigit():
        device = int(device)
    stream = sd.OutputStream(
        samplerate=sr,
        channels=2,
        dtype="float32",
        blocksize=int(audio.get("blocksize", 256)),
        latency="low",
        device=device,
        callback=callback,
    )

    print("Teclas:")
    for key, action in KEYS.items():
        if key != "=":
            print(f"  {'espacio' if key == ' ' else key:8s}{ACTIONS[action]}")
    print()
    show = sys.stdout.isatty()
    with stream, Keyboard() as keyboard:
        try:
            while not controller.quit.is_set():
                key = keyboard.read(0.04)
                if key and key.lower() in KEYS:
                    controller.press(KEYS[key.lower()])
                if show:
                    print("\r\033[K" + status_line(engine.status()), end="", flush=True)
        except KeyboardInterrupt:
            pass
    print()
    return 0


if __name__ == "__main__":
    sys.exit(main())
