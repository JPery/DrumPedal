"""Motor de la caja de ritmos: secuenciador + mezclador.

Todo el estado se modifica dentro de `render()`, que es lo que llama la tarjeta
de sonido. Los controles (teclado, MIDI, GPIO) solo encolan órdenes con
`send()`, así no hay carreras entre hilos y los cambios caen exactos en el paso.
"""
from __future__ import annotations

import collections
import random

import numpy as np

from .songs import Song

STOPPED, COUNT_IN, PLAYING, ENDING = "stopped", "count_in", "playing", "ending"
MIN_TEMPO, MAX_TEMPO = 40, 240

COMMANDS = {"start_stop", "fill", "section", "song", "tempo", "tempo_nudge", "mute"}


class Engine:
    def __init__(
        self,
        songs: list[Song],
        kit: dict[str, np.ndarray],
        sr: int = 44100,
        humanize: float = 0.06,
        master: float = 0.7,
        seed: int | None = None,
    ):
        self.songs, self.kit, self.sr = songs, kit, sr
        self.humanize, self.master = humanize, master
        self._rng = random.Random(seed)
        self._cmds: collections.deque = collections.deque()
        self._voices: list[list] = []  # [instrumento, muestra, posición, ganancia]
        self._choke = np.linspace(1, 0, int(0.004 * sr), dtype=np.float32)[:, None]

        self.song_idx = 0
        self.section_idx = 0
        self.tempo = songs[0].tempo
        self.state = STOPPED
        self.step = 0  # siguiente paso a tocar dentro del compás
        self.pos_step = 0  # último paso tocado (para la pantalla)
        self.bar = 0
        self.fill_steps = 0  # nº de pasos finales del compás actual que usan el fill
        self.pending_section: int | None = None
        self.pending_song: int | None = None
        self.muted = False
        self._queued_fill = 0
        self._fill_idx = 0
        self._count_left = 0
        self._next = 0.0  # muestras que faltan hasta el siguiente paso

    # ------------------------------------------------------------ API pública
    @property
    def song(self) -> Song:
        return self.songs[self.song_idx]

    def send(self, command: str, value=None) -> None:
        """Encola una orden (seguro desde cualquier hilo)."""
        if command not in COMMANDS:
            raise ValueError(f"Orden desconocida: {command}")
        self._cmds.append((command, value))

    def status(self) -> dict:
        song = self.song
        return {
            "state": self.state,
            "song": song.name,
            "section": song.sections[self.section_idx].name,
            "next_section": None if self.pending_section is None else song.sections[self.pending_section].name,
            "next_song": None if self.pending_song is None else self.songs[self.pending_song].name,
            "tempo": self.tempo,
            "bar": self.bar,
            "beat": self.pos_step // song.steps_per_beat,
            "beats": song.beats,
            "fill": self.fill_steps > 0 or self._queued_fill > 0,
            "muted": self.muted,
        }

    def render(self, frames: int) -> np.ndarray:
        """Genera `frames` muestras estéreo (float32). Es el callback de audio."""
        while self._cmds:
            command, value = self._cmds.popleft()
            getattr(self, "_do_" + command)(value)
        out = np.zeros((frames, 2), np.float32)
        pos = 0
        while pos < frames:
            if self.state == STOPPED:
                n = frames - pos
            else:
                if self._next < 1.0:
                    self._on_step()
                    continue
                n = min(frames - pos, int(self._next))
                self._next -= n
            self._mix(out[pos : pos + n])
            pos += n
        np.tanh(out * self.master, out=out)  # limitador suave
        return out

    # ---------------------------------------------------------------- órdenes
    def _do_start_stop(self, _):
        if self.state == STOPPED:
            self.state = COUNT_IN if self.song.count_in else PLAYING
            self._count_left = 1 if self.song.count_in else 0
            self.step = self.bar = self.fill_steps = self._queued_fill = 0
            self._next = 0.0
        elif self.state == PLAYING and not self.muted:
            # Final: fill hasta acabar el compás y remate en el 1 siguiente.
            self.state = ENDING
            self.pending_section = self.pending_song = None
            self._auto_fill()
        else:  # claqueta, final en curso o silenciado: parada inmediata
            self._halt()

    def _do_fill(self, _):
        """1 pulsación: último tiempo. 2: medio compás. 3: lo que queda de compás."""
        if self.state != PLAYING:
            return
        if self.step == 0:  # el compás ya se ha acabado: el fill va al siguiente
            self._queued_fill = self._longer(self._queued_fill)
        else:
            self.fill_steps = self._longer(self.fill_steps)

    def _do_section(self, delta):
        n = len(self.song.sections)
        base = self.section_idx if self.pending_section is None else self.pending_section
        target = (base + (delta or 1)) % n
        if self.state == PLAYING:
            self.pending_section = None if target == self.section_idx else target
            self.pending_song = None
            if self.pending_section is not None:
                self._auto_fill()
        elif self.state != ENDING:
            self.section_idx = target

    def _do_song(self, delta):
        base = self.song_idx if self.pending_song is None else self.pending_song
        target = (base + (delta or 1)) % len(self.songs)
        if self.state == PLAYING:
            self.pending_song = None if target == self.song_idx else target
            self.pending_section = None
            if self.pending_song is not None:
                self._auto_fill()
        elif self.state == STOPPED:
            self._set_song(target)

    def _do_tempo(self, bpm):
        self.tempo = min(MAX_TEMPO, max(MIN_TEMPO, int(round(bpm))))  # siempre BPM enteros

    def _do_tempo_nudge(self, delta):
        self._do_tempo(self.tempo + delta)

    def _do_mute(self, on):
        """Break: el compás sigue contando pero la batería calla."""
        self.muted = (not self.muted) if on is None else bool(on)

    # ------------------------------------------------------------- secuenciador
    def _longer(self, current: int) -> int:
        song = self.song
        half = max(song.steps_per_beat, (song.beats // 2) * song.steps_per_beat)
        if current == 0:
            return song.steps_per_beat
        return half if current < half else song.steps

    def _auto_fill(self):
        if self.step != 0 and self.fill_steps == 0:
            self.fill_steps = self.song.steps_per_beat

    def _set_song(self, idx: int):
        self.song_idx = idx
        self.section_idx = 0
        self.tempo = self.song.tempo
        self._fill_idx = 0

    def _halt(self):
        self.state = STOPPED
        self.step = self.pos_step = self.fill_steps = self._queued_fill = 0
        self.pending_section = self.pending_song = None
        self.muted = False
        self._next = 0.0

    def _bar_start(self):
        if self.state == COUNT_IN:
            if self._count_left > 0:
                self._count_left -= 1
                return
            self.state = PLAYING
        if self.state == ENDING:
            self._trigger("cr", 1.0)
            self._trigger("bd", 1.0)
            self._halt()
            return
        crash = self.fill_steps > 0  # después de un fill, plato en el 1
        if crash:
            self._fill_idx += 1  # el siguiente fill será otro distinto
        self.fill_steps, self._queued_fill = self._queued_fill, 0
        if self.pending_song is not None:
            self._set_song(self.pending_song)
            crash = True
        elif self.pending_section is not None:
            self.section_idx = self.pending_section
            crash = True
        self.pending_section = self.pending_song = None
        self.bar += 1
        if crash and not self.muted:
            self._trigger("cr", 0.9)

    def _on_step(self):
        s = self.step
        if s == 0:
            self._bar_start()
            if self.state == STOPPED:
                return
        song = self.song
        spb = song.steps_per_beat
        self.pos_step = s
        if self.state == COUNT_IN:
            if s % spb == 0:
                self._trigger("st", 1.0 if s == 0 else 0.7)
        elif not self.muted:
            section = song.sections[self.section_idx]
            if self.fill_steps and s >= song.steps - self.fill_steps:
                pattern = section.fills[self._fill_idx % len(section.fills)]
            else:
                pattern = section.main
            for inst, vel in pattern.hits[s]:
                self._trigger(inst, vel * (1 + self._rng.uniform(-self.humanize, self.humanize)))
        length = self.sr * 60.0 / self.tempo / spb
        if song.swing and spb % 2 == 0:  # swing: alarga los pasos pares y acorta los impares
            length *= (1 + song.swing) if s % 2 == 0 else (1 - song.swing)
        self._next += length
        self.step = (s + 1) % song.steps

    # ----------------------------------------------------------------- mezcla
    def _trigger(self, inst: str, vel: float):
        sample = self.kit.get(inst)
        if sample is None:
            return
        if inst == "hh":  # el charles cerrado corta al abierto
            for v in self._voices:
                if v[0] == "oh":
                    tail = v[1][v[2] : v[2] + len(self._choke)]
                    v[1], v[2] = tail * self._choke[: len(tail)], 0
        self._voices.append([inst, sample, 0, min(vel, 1.2) ** 1.5])

    def _mix(self, out: np.ndarray):
        n = len(out)
        alive = []
        for v in self._voices:
            chunk = v[1][v[2] : v[2] + n]
            out[: len(chunk)] += chunk * v[3]
            v[2] += n
            if v[2] < len(v[1]):
                alive.append(v)
        self._voices = alive
