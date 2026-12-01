"""Entradas de control: teclado, MIDI (USB o Bluetooth) y pulsadores GPIO.

Todas acaban en `Controller.press(acción)` / `Controller.release(acción)`.
"""
from __future__ import annotations

import sys
import threading
import time

from .engine import Engine

ACTIONS = {
    "start_stop": "Arrancar (con claqueta) / terminar con remate",
    "fill": "Fill al final del compás (pulsa más veces = fill más largo)",
    "next_section": "Sección siguiente (con fill de transición)",
    "prev_section": "Sección anterior",
    "next_song": "Canción siguiente",
    "prev_song": "Canción anterior",
    "tap": "Tap tempo",
    "tempo_up": "Tempo +1",
    "tempo_down": "Tempo -1",
    "mute": "Mute: silencio mientras se mantiene pulsado",
    "mute_toggle": "Mute: silenciar / volver",
    "quit": "Salir",
}

KEYS = {
    " ": "start_stop",
    "f": "fill",
    "n": "next_section",
    "b": "prev_section",
    "]": "next_song",
    "[": "prev_song",
    "t": "tap",
    "+": "tempo_up",
    "=": "tempo_up",
    "-": "tempo_down",
    "m": "mute_toggle",
    "q": "quit",
}


class TapTempo:
    """Media de los últimos intervalos; se reinicia tras 2 s sin pulsar."""

    def __init__(self):
        self.times: list[float] = []

    def tap(self, now: float) -> float | None:
        if self.times and now - self.times[-1] > 2.0:
            self.times = []
        self.times = (self.times + [now])[-5:]
        if len(self.times) < 2:
            return None
        return 60.0 * (len(self.times) - 1) / (self.times[-1] - self.times[0])


class Controller:
    def __init__(self, engine: Engine):
        self.engine = engine
        self.quit = threading.Event()
        self._tap = TapTempo()

    def press(self, action: str) -> None:
        e = self.engine
        if action == "tap":
            bpm = self._tap.tap(time.monotonic())
            if bpm:
                e.send("tempo", bpm)
        elif action in ("start_stop", "fill"):
            e.send(action)
        elif action in ("next_section", "prev_section"):
            e.send("section", 1 if action.startswith("next") else -1)
        elif action in ("next_song", "prev_song"):
            e.send("song", 1 if action.startswith("next") else -1)
        elif action in ("tempo_up", "tempo_down"):
            e.send("tempo_nudge", 1 if action.endswith("up") else -1)
        elif action == "mute":
            e.send("mute", True)
        elif action == "mute_toggle":
            e.send("mute", None)
        elif action == "quit":
            self.quit.set()

    def release(self, action: str) -> None:
        if action == "mute":
            self.engine.send("mute", False)


def check_mapping(mapping: dict[str, str], where: str) -> None:
    for key, action in mapping.items():
        if action not in ACTIONS:
            raise ValueError(f"{where}: acción desconocida '{action}' en '{key}' (válidas: {', '.join(ACTIONS)})")


# ---------------------------------------------------------------------- MIDI
def midi_key(msg) -> tuple[str, bool] | None:
    """Convierte un mensaje MIDI en (clave de mapeo, ¿pulsado?)."""
    if msg.type == "note_on":
        return f"note:{msg.note}", msg.velocity > 0
    if msg.type == "note_off":
        return f"note:{msg.note}", False
    if msg.type == "control_change":
        return f"cc:{msg.control}", msg.value > 0
    if msg.type == "program_change":
        return f"pc:{msg.program}", True
    return None


def midi_inputs(port_filter: str = "") -> list[str]:
    import mido

    names = list(dict.fromkeys(mido.get_input_names()))
    if port_filter:
        return [n for n in names if port_filter.lower() in n.lower()]
    return [n for n in names if "midi through" not in n.lower()]


def open_midi(controller: Controller, mapping: dict[str, str], port_filter: str = "") -> list:
    """Abre los puertos de entrada que coincidan. Devuelve los puertos abiertos."""
    import mido

    def on_message(msg):
        key = midi_key(msg)
        if key and key[0] in mapping:
            (controller.press if key[1] else controller.release)(mapping[key[0]])

    return [mido.open_input(name, callback=on_message) for name in midi_inputs(port_filter)]


def midi_monitor(port_filter: str = "") -> None:
    """Muestra lo que envía el controlador, para saber qué poner en config.toml."""
    import mido

    names = midi_inputs(port_filter)
    if not names:
        print("No hay puertos MIDI de entrada.")
        return
    print("Escuchando en:", ", ".join(names), "\nPisa los botones del controlador (Ctrl+C para salir).")
    ports = [mido.open_input(n) for n in names]
    try:
        while True:
            for port in ports:
                for msg in port.iter_pending():
                    key = midi_key(msg)
                    if key:
                        print(f'  "{key[0]}"  {"pulsado" if key[1] else "soltado"}   ({msg})')
            time.sleep(0.01)
    except KeyboardInterrupt:
        pass


# ---------------------------------------------------------------------- GPIO
def open_gpio(controller: Controller, mapping: dict[str, str]) -> list:
    """Pulsadores entre el pin GPIO (numeración BCM) y masa, en una Raspberry Pi."""
    from gpiozero import Button

    buttons = []
    for pin, action in mapping.items():
        button = Button(int(pin), pull_up=True, bounce_time=0.03)
        button.when_pressed = lambda a=action: controller.press(a)
        button.when_released = lambda a=action: controller.release(a)
        buttons.append(button)
    return buttons


# -------------------------------------------------------------------- teclado
class Keyboard:
    """Lee teclas sueltas del terminal sin esperar a Intro."""

    def __enter__(self):
        self.active = sys.stdin.isatty()
        if self.active and sys.platform != "win32":
            import termios
            import tty

            self._fd = sys.stdin.fileno()
            self._saved = termios.tcgetattr(self._fd)
            tty.setcbreak(self._fd)
        return self

    def __exit__(self, *exc):
        if self.active and sys.platform != "win32":
            import termios

            termios.tcsetattr(self._fd, termios.TCSADRAIN, self._saved)

    def read(self, timeout: float) -> str | None:
        if not self.active:
            time.sleep(timeout)
            return None
        if sys.platform == "win32":
            import msvcrt

            end = time.monotonic() + timeout
            while time.monotonic() < end:
                if msvcrt.kbhit():
                    return msvcrt.getwch()
                time.sleep(0.005)
            return None
        import os
        import select

        if select.select([sys.stdin], [], [], timeout)[0]:
            return os.read(self._fd, 1).decode(errors="ignore")
        return None
