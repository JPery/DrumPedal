"""Kit de batería.

Por defecto todos los sonidos se sintetizan al arrancar, así el pedal funciona
sin ningún archivo de audio. Si se indica una carpeta de kit, cualquier
`<código>.wav` que haya dentro (bd.wav, sn.wav, ...) sustituye al sintetizado.
"""
from __future__ import annotations

import wave
from pathlib import Path

import numpy as np

# código: (nombre, ganancia, panorama -1..1)
INSTRUMENTS: dict[str, tuple[str, float, float]] = {
    "bd": ("Bombo", 1.00, 0.00),
    "sn": ("Caja", 0.85, 0.05),
    "hh": ("Charles cerrado", 0.32, 0.30),
    "oh": ("Charles abierto", 0.36, 0.30),
    "cr": ("Crash", 0.50, -0.30),
    "rd": ("Ride", 0.38, 0.40),
    "t1": ("Tom agudo", 0.80, -0.30),
    "t2": ("Tom medio", 0.80, 0.00),
    "t3": ("Tom base", 0.85, 0.35),
    "st": ("Baquetas", 0.60, 0.00),
}

_METAL = (205.3, 304.4, 369.6, 522.7, 540.0, 800.0)


def _t(dur: float, sr: int) -> np.ndarray:
    return np.arange(int(dur * sr)) / sr


def _band(x: np.ndarray, sr: int, lo: float | None = None, hi: float | None = None) -> np.ndarray:
    """Filtro pasa-banda suave aplicado en frecuencia."""
    spec = np.fft.rfft(x)
    f = np.maximum(np.fft.rfftfreq(len(x), 1 / sr), 1e-9)
    mask = np.ones_like(f)
    if lo:
        mask *= 1 / (1 + (lo / f) ** 4)
    if hi:
        mask *= 1 / (1 + (f / hi) ** 4)
    return np.fft.irfft(spec * mask, len(x))


def _sweep(t: np.ndarray, f0: float, f1: float, tau: float, sr: int) -> np.ndarray:
    f = f1 + (f0 - f1) * np.exp(-t / tau)
    return np.sin(2 * np.pi * np.cumsum(f) / sr)


def _metal(t: np.ndarray, scale: float = 1.0) -> np.ndarray:
    return sum(np.sign(np.sin(2 * np.pi * f * scale * t)) for f in _METAL) / len(_METAL)


def _synth(code: str, sr: int, rng: np.random.Generator) -> np.ndarray:
    def noise(t):
        return rng.uniform(-1, 1, len(t))

    if code == "bd":
        t = _t(0.5, sr)
        return _sweep(t, 160, 48, 0.035, sr) * np.exp(-t / 0.14) + 0.25 * _band(
            noise(t), sr, hi=3000
        ) * np.exp(-t / 0.004)
    if code == "sn":
        t = _t(0.35, sr)
        tone = (_sweep(t, 260, 180, 0.02, sr) + 0.5 * np.sin(2 * np.pi * 330 * t)) * np.exp(-t / 0.07)
        return 0.5 * tone + _band(noise(t), sr, 1200, 9000) * np.exp(-t / 0.11)
    if code in ("hh", "oh"):
        dur, decay = (0.15, 0.035) if code == "hh" else (0.8, 0.22)
        t = _t(dur, sr)
        return _band(_metal(t, 8) + 0.6 * noise(t), sr, lo=7000) * np.exp(-t / decay)
    if code == "cr":
        t = _t(2.0, sr)
        return _band(noise(t) + 0.4 * _metal(t, 7), sr, 3500, 14000) * np.exp(-t / 0.55)
    if code == "rd":
        t = _t(1.2, sr)
        body = _band(_metal(t, 11), sr, lo=5000) * np.exp(-t / 0.4)
        ping = _band(noise(t), sr, lo=6000) * np.exp(-t / 0.02)
        return body + 0.7 * ping
    if code in ("t1", "t2", "t3"):
        f = {"t1": 190.0, "t2": 140.0, "t3": 95.0}[code]
        t = _t(0.55, sr)
        return _sweep(t, f * 1.6, f, 0.04, sr) * np.exp(-t / 0.17) + 0.1 * _band(
            noise(t), sr, hi=4000
        ) * np.exp(-t / 0.005)
    if code == "st":
        t = _t(0.08, sr)
        tone = np.sin(2 * np.pi * 1700 * t) + 0.5 * np.sin(2 * np.pi * 2900 * t)
        return tone * np.exp(-t / 0.012) + 0.5 * _band(noise(t), sr, 2000, 6000) * np.exp(-t / 0.004)
    raise KeyError(code)


def _load_wav(path: Path, sr: int) -> np.ndarray:
    """Lee un WAV PCM (16/24/32 bits) y lo devuelve en mono a la frecuencia `sr`."""
    with wave.open(str(path), "rb") as w:
        width, ch, rate = w.getsampwidth(), w.getnchannels(), w.getframerate()
        raw = w.readframes(w.getnframes())
    if width == 2:
        x = np.frombuffer(raw, "<i2").astype(np.float64) / 32768
    elif width == 3:
        b = np.frombuffer(raw, np.uint8).reshape(-1, 3).astype(np.int32)
        v = b[:, 0] | (b[:, 1] << 8) | (b[:, 2] << 16)
        x = np.where(v >= 1 << 23, v - (1 << 24), v) / float(1 << 23)
    elif width == 4:
        x = np.frombuffer(raw, "<i4").astype(np.float64) / float(1 << 31)
    else:
        raise ValueError(f"{path.name}: solo se admiten WAV PCM de 16, 24 o 32 bits")
    x = x.reshape(-1, ch).mean(axis=1)
    if rate != sr and len(x) > 1:
        n = int(len(x) * sr / rate)
        x = np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x)
    return x


def build_kit(sr: int = 44100, kit_dir: str | Path | None = None) -> dict[str, np.ndarray]:
    """Devuelve {código: muestra estéreo float32 (n, 2)} lista para mezclar."""
    rng = np.random.default_rng(7)
    fade = np.linspace(1, 0, int(0.005 * sr))
    kit = {}
    for code, (_name, gain, pan) in INSTRUMENTS.items():
        wav = Path(kit_dir) / f"{code}.wav" if kit_dir else None
        x = _load_wav(wav, sr) if wav and wav.exists() else _synth(code, sr, rng)
        x = x / (np.max(np.abs(x)) or 1.0) * gain
        x[-len(fade):] *= fade
        angle = (pan + 1) * np.pi / 4
        kit[code] = np.stack([x * np.cos(angle), x * np.sin(angle)], axis=1).astype(np.float32) * np.float32(
            np.sqrt(2)
        )
    return kit
