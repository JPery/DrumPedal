"""Carga de canciones desde archivos TOML (ver songs/*.toml y el README)."""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

try:
    import tomllib
except ModuleNotFoundError:  # Python < 3.11: pip install tomli
    import tomli as tomllib

from .synth import INSTRUMENTS

# Carácter de la rejilla -> intensidad del golpe
VELOCITY = {".": 0.35, "x": 0.7, "X": 1.0}
REST = "-"


@dataclass
class Pattern:
    """Un compás: para cada paso, la lista de (instrumento, intensidad)."""

    hits: list[list[tuple[str, float]]]


@dataclass
class Section:
    name: str
    main: Pattern
    fills: list[Pattern]


@dataclass
class Song:
    name: str
    tempo: int
    beats: int = 4
    steps_per_beat: int = 4
    swing: float = 0.0
    count_in: bool = True
    sections: list[Section] = field(default_factory=list)

    @property
    def steps(self) -> int:
        return self.beats * self.steps_per_beat


class SongError(ValueError):
    pass


def parse_pattern(rows: dict[str, str], steps: int, where: str) -> Pattern:
    hits: list[list[tuple[str, float]]] = [[] for _ in range(steps)]
    for inst, row in rows.items():
        if inst not in INSTRUMENTS:
            raise SongError(f"{where}: instrumento desconocido '{inst}' (válidos: {', '.join(INSTRUMENTS)})")
        grid = row.replace("|", "").replace(" ", "")
        if len(grid) != steps:
            raise SongError(f"{where}: la línea '{inst}' tiene {len(grid)} pasos y deberían ser {steps}")
        for i, c in enumerate(grid):
            if c == REST:
                continue
            if c not in VELOCITY:
                raise SongError(f"{where}: carácter '{c}' no válido en '{inst}' (usa - . x X)")
            hits[i].append((inst, VELOCITY[c]))
    return Pattern(hits)


def default_fill(beats: int, steps_per_beat: int) -> Pattern:
    """Redoble genérico caja -> toms con crescendo, para secciones sin fills propios."""
    steps = beats * steps_per_beat
    hits: list[list[tuple[str, float]]] = []
    for i in range(steps):
        frac = i / steps
        inst = "sn" if frac < 0.5 else "t1" if frac < 0.75 else "t2" if frac < 0.875 else "t3"
        step = [(inst, 0.6 + 0.4 * frac)]
        if i % steps_per_beat == 0:
            step.append(("bd", 0.9))
        hits.append(step)
    return Pattern(hits)


def load_song(path: Path) -> Song:
    with open(path, "rb") as f:
        data = tomllib.load(f)
    song = Song(
        name=data.get("name", path.stem),
        tempo=int(round(data.get("tempo", 100))),
        beats=int(data.get("beats", 4)),
        steps_per_beat=int(data.get("steps_per_beat", 4)),
        swing=float(data.get("swing", 0.0)),
        count_in=bool(data.get("count_in", True)),
    )
    if not 0 <= song.swing < 0.9:
        raise SongError(f"{path.name}: swing debe estar entre 0 y 0.9")
    for n, sec in enumerate(data.get("section", []), 1):
        name = sec.get("name", f"Sección {n}")
        where = f"{path.name} [{name}]"
        if "main" not in sec:
            raise SongError(f"{where}: falta el patrón 'main'")
        fills = [parse_pattern(f, song.steps, f"{where} fill {i}") for i, f in enumerate(sec.get("fill", []), 1)]
        song.sections.append(
            Section(
                name=name,
                main=parse_pattern(sec["main"], song.steps, f"{where} main"),
                fills=fills or [default_fill(song.beats, song.steps_per_beat)],
            )
        )
    if not song.sections:
        raise SongError(f"{path.name}: la canción no tiene ninguna [[section]]")
    return song


def load_songs(folder: str | Path) -> list[Song]:
    """Carga todos los .toml de la carpeta, en orden alfabético (ese es el setlist)."""
    paths = sorted(Path(folder).glob("*.toml"))
    if not paths:
        raise SongError(f"No hay canciones (.toml) en {folder}")
    return [load_song(p) for p in paths]
