"""Tests del secuenciador. Ejecutar con: python -m pytest"""
from pathlib import Path

import numpy as np
import pytest

from drumpedal.controls import TapTempo
from drumpedal.engine import ENDING, PLAYING, STOPPED, Engine
from drumpedal.songs import SongError, load_songs, parse_pattern
from drumpedal.synth import INSTRUMENTS, build_kit

ROOT = Path(__file__).resolve().parent.parent
SR = 44100


@pytest.fixture(scope="module")
def kit():
    return build_kit(SR)


@pytest.fixture
def eng(kit):
    """Motor con la canción Rock, sin claqueta, que anota cada golpe en eng.log."""
    songs = load_songs(ROOT / "songs")
    for s in songs:
        s.count_in = False
    e = Engine(songs, kit, sr=SR, humanize=0, seed=1)
    e.log = []
    original = e._trigger

    def spy(inst, vel):
        e.log.append((e.bar, e.step, inst))
        original(inst, vel)

    e._trigger = spy
    return e


def run_steps(e, n):
    """Avanza exactamente n pasos del secuenciador."""
    out = []
    for _ in range(n):
        target = e.step
        while True:
            out.append(e.render(64))
            if e.state == STOPPED or (e.step != target and e._next >= 1):
                break
    return np.concatenate(out)


def hits(e, bar, inst):
    return [s for b, s, i in e.log if b == bar and i == inst]


def test_kit_and_songs(kit):
    assert set(kit) == set(INSTRUMENTS)
    for sample in kit.values():
        assert sample.ndim == 2 and sample.shape[1] == 2 and np.isfinite(sample).all()
    songs = load_songs(ROOT / "songs")
    assert len(songs) == 4 and songs[2].steps == 12


def test_bad_pattern():
    with pytest.raises(SongError):
        parse_pattern({"sn": "x-x"}, 16, "t")
    with pytest.raises(SongError):
        parse_pattern({"zz": "-" * 16}, 16, "t")


def test_main_groove_and_timing(eng):
    eng.send("start_stop")
    audio = run_steps(eng, 32)
    assert hits(eng, 1, "bd") == [0, 8, 10] and hits(eng, 1, "sn") == [4, 12]
    assert hits(eng, 2, "bd") == [0, 8, 10] and not hits(eng, 2, "cr")
    # run_steps para justo al sonar el paso 32: han pasado 31 semicorcheas a 108 BPM
    expected = 31 * SR * 60 / 108 / 4
    assert abs(len(audio) - expected) < 200
    assert np.abs(audio).max() > 0.1 and np.abs(audio).max() <= 1.0


def test_fill_last_beat_then_crash(eng):
    eng.send("start_stop")
    run_steps(eng, 6)
    eng.send("fill")
    run_steps(eng, 26)
    assert hits(eng, 1, "sn") == [4]  # el fill sustituye a la caja del 4º tiempo
    assert hits(eng, 1, "t1") == [12, 13] and hits(eng, 1, "t2") == [14, 15]
    assert hits(eng, 1, "hh") == [0, 2, 4, 6, 8, 10]
    assert hits(eng, 2, "cr") == [0]
    assert hits(eng, 2, "sn") == [4, 12] and not hits(eng, 2, "t1")  # vuelve al ritmo


def test_double_press_is_half_bar_and_fills_rotate(eng):
    eng.send("start_stop")
    run_steps(eng, 2)
    eng.send("fill")
    eng.send("fill")
    run_steps(eng, 16)
    assert hits(eng, 1, "sn") == [4, 8, 9, 10, 11]
    run_steps(eng, 2)
    eng.send("fill")
    run_steps(eng, 14)
    assert hits(eng, 2, "sn") == [4, 12, 13, 14, 15]  # segundo fill de la sección


def test_section_change_on_bar_line(eng):
    eng.send("start_stop")
    run_steps(eng, 5)
    eng.send("section", 1)
    run_steps(eng, 1)
    assert eng.status()["next_section"] == "Estribillo" and eng.section_idx == 0
    run_steps(eng, 26)
    assert hits(eng, 1, "t1") == [12, 13]  # fill de transición
    assert eng.section_idx == 1 and hits(eng, 2, "cr") == [0]
    assert hits(eng, 2, "rd") and not hits(eng, 2, "hh")


def test_ending(eng):
    eng.send("start_stop")
    run_steps(eng, 20)
    eng.send("start_stop")
    run_steps(eng, 1)
    assert eng.state == ENDING
    run_steps(eng, 20)
    assert eng.state == STOPPED
    assert eng.log[-2:] == [(2, 0, "cr"), (2, 0, "bd")]
    assert hits(eng, 2, "t1") == [12, 13]


def test_mute_keeps_time(eng):
    eng.send("start_stop")
    run_steps(eng, 16)
    eng.send("mute", True)
    run_steps(eng, 16)
    eng.send("mute", False)
    run_steps(eng, 16)
    assert not [x for x in eng.log if x[0] == 2]
    assert hits(eng, 3, "bd") == [0, 8, 10] and eng.bar == 3


def test_song_change_and_count_in(kit):
    songs = load_songs(ROOT / "songs")
    e = Engine(songs, kit, sr=SR)
    e.send("song", 2)
    e.send("start_stop")
    e.render(64)
    assert e.song.name == "Blues shuffle" and e.tempo == 92 and e.state != PLAYING
    run_steps(e, 13)
    assert e.state == PLAYING and e.bar == 1


def test_tempo_and_tap(eng):
    eng.send("tempo", 999)
    eng.render(16)
    assert eng.tempo == 240
    eng.send("tempo", 117.6)  # el tap tempo da decimales: se redondea
    eng.render(16)
    assert eng.tempo == 118 and isinstance(eng.tempo, int)
    eng.send("tempo_nudge", -1)
    eng.render(16)
    assert eng.tempo == 117
    tap = TapTempo()
    assert tap.tap(0.0) is None
    assert tap.tap(0.5) == pytest.approx(120)
    assert tap.tap(1.0) == pytest.approx(120)
    assert tap.tap(5.0) is None  # pausa larga: empieza de nuevo
