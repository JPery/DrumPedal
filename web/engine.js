'use strict';
/* DrumPedal — motor de la caja de ritmos (secuenciador + sintetizador + mezclador).
 *
 * Este archivo se carga como AudioWorklet en el navegador, de modo que el ritmo
 * corre en el hilo de audio con precisión de muestra y no le afectan los tirones
 * de la interfaz. También se puede cargar desde Node para los tests.
 */

// código: [nombre, ganancia, panorama -1..1]
const INSTRUMENTS = {
  bd: ['Bombo', 1.0, 0.0],
  sn: ['Caja', 0.85, 0.05],
  hh: ['Charles', 0.32, 0.3],
  oh: ['Charles abierto', 0.36, 0.3],
  cr: ['Crash', 0.5, -0.3],
  rd: ['Ride', 0.38, 0.4],
  t1: ['Tom agudo', 0.8, -0.3],
  t2: ['Tom medio', 0.8, 0.0],
  t3: ['Tom base', 0.85, 0.35],
  st: ['Baquetas', 0.6, 0.0],
};
const VELOCITY = { '.': 0.35, x: 0.7, X: 1.0 };
const STOPPED = 'stopped', COUNT_IN = 'count_in', PLAYING = 'playing', ENDING = 'ending';
const MIN_TEMPO = 30, MAX_TEMPO = 400;

// ------------------------------------------------------------------ sintetizador
const METAL = [205.3, 304.4, 369.6, 522.7, 540.0, 800.0];

function makeRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gen(dur, sr, fn) {
  const y = new Float64Array(Math.floor(dur * sr));
  for (let i = 0; i < y.length; i++) y[i] = fn(i / sr);
  return y;
}

/** Filtro biquad paso-bajo ('lp') o paso-alto ('hp'). */
function filter(x, type, freq, sr) {
  const w = (2 * Math.PI * Math.min(freq, sr * 0.45)) / sr;
  const c = Math.cos(w), alpha = Math.sin(w) / (2 * 0.7071);
  const b0 = type === 'lp' ? (1 - c) / 2 : (1 + c) / 2;
  const b1 = type === 'lp' ? 1 - c : -(1 + c);
  const a0 = 1 + alpha, a1 = -2 * c, a2 = 1 - alpha;
  const y = new Float64Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = (b0 * x[i] + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v;
    y[i] = v;
  }
  return y;
}

function decay(x, sr, tau, gain = 1) {
  for (let i = 0; i < x.length; i++) x[i] *= gain * Math.exp(-i / sr / tau);
  return x;
}

function add(a, b) {
  for (let i = 0; i < a.length; i++) a[i] += b[i];
  return a;
}

function sweep(dur, sr, f0, f1, tau) {
  let phase = 0;
  return gen(dur, sr, (t) => {
    phase += (2 * Math.PI * (f1 + (f0 - f1) * Math.exp(-t / tau))) / sr;
    return Math.sin(phase);
  });
}

function metal(dur, sr, scale) {
  return gen(dur, sr, (t) => {
    let s = 0;
    for (const f of METAL) s += Math.sign(Math.sin(2 * Math.PI * f * scale * t));
    return s / METAL.length;
  });
}

function synth(code, sr, rand) {
  const noise = (dur) => gen(dur, sr, () => rand() * 2 - 1);
  const sin = (f, t) => Math.sin(2 * Math.PI * f * t);
  switch (code) {
    case 'bd':
      return add(decay(sweep(0.5, sr, 160, 48, 0.035), sr, 0.14), decay(filter(noise(0.5), 'lp', 3000, sr), sr, 0.004, 0.25));
    case 'sn': {
      const tone = add(sweep(0.35, sr, 260, 180, 0.02), gen(0.35, sr, (t) => 0.5 * sin(330, t)));
      const wires = filter(filter(noise(0.35), 'hp', 1200, sr), 'lp', 9000, sr);
      return add(decay(tone, sr, 0.07, 0.5), decay(wires, sr, 0.11));
    }
    case 'hh':
    case 'oh': {
      const [dur, tau] = code === 'hh' ? [0.15, 0.035] : [0.8, 0.22];
      const x = add(metal(dur, sr, 8), decay(noise(dur), sr, 1e9, 0.6));
      return decay(filter(filter(x, 'hp', 7000, sr), 'hp', 7000, sr), sr, tau);
    }
    case 'cr': {
      const x = add(noise(2.0), decay(metal(2.0, sr, 7), sr, 1e9, 0.4));
      return decay(filter(filter(x, 'hp', 3500, sr), 'lp', 14000, sr), sr, 0.55);
    }
    case 'rd': {
      const body = decay(filter(metal(1.2, sr, 11), 'hp', 5000, sr), sr, 0.4);
      return add(body, decay(filter(noise(1.2), 'hp', 6000, sr), sr, 0.02, 0.7));
    }
    case 't1':
    case 't2':
    case 't3': {
      const f = { t1: 190, t2: 140, t3: 95 }[code];
      return add(decay(sweep(0.55, sr, f * 1.6, f, 0.04), sr, 0.17), decay(filter(noise(0.55), 'lp', 4000, sr), sr, 0.005, 0.1));
    }
    case 'st': {
      const tone = gen(0.08, sr, (t) => (sin(1700, t) + 0.5 * sin(2900, t)) * Math.exp(-t / 0.012));
      return add(tone, decay(filter(filter(noise(0.08), 'hp', 2000, sr), 'lp', 6000, sr), sr, 0.004, 0.5));
    }
  }
  throw new Error('Instrumento desconocido: ' + code);
}

/** Devuelve {código: {l, r}} con cada sonido ya nivelado y panoramizado. */
function buildKit(sr) {
  const rand = makeRandom(7);
  const fade = Math.floor(0.005 * sr);
  const kit = {};
  for (const [code, [, gain, pan]] of Object.entries(INSTRUMENTS)) {
    const x = synth(code, sr, rand);
    let peak = 0;
    for (const v of x) peak = Math.max(peak, Math.abs(v));
    const angle = ((pan + 1) * Math.PI) / 4;
    const gl = (gain / (peak || 1)) * Math.cos(angle) * Math.SQRT2;
    const gr = (gain / (peak || 1)) * Math.sin(angle) * Math.SQRT2;
    const l = new Float32Array(x.length), r = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) {
      const f = Math.min(1, (x.length - 1 - i) / fade);
      l[i] = x[i] * gl * f;
      r[i] = x[i] * gr * f;
    }
    kit[code] = { l, r, gl: 1, gr: 1 };
  }
  return kit;
}

// --------------------------------------------------------------------- canciones
function compilePattern(rows, steps) {
  const hits = Array.from({ length: steps }, () => []);
  for (const [inst, row] of Object.entries(rows || {})) {
    if (!INSTRUMENTS[inst]) continue;
    const grid = String(row).replace(/[| ]/g, '');
    for (let i = 0; i < Math.min(steps, grid.length); i++) {
      const vel = VELOCITY[grid[i]];
      if (vel) hits[i].push([inst, vel]);
    }
  }
  return hits;
}

function clamp(v, lo, hi, fallback) {
  v = Number(v);
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
}

function compileSong(song) {
  const beats = Math.round(clamp(song.beats, 1, 12, 4));
  const spb = Math.round(clamp(song.stepsPerBeat, 1, 8, 4));
  const steps = beats * spb;
  const sections = (song.sections && song.sections.length ? song.sections : [{ name: 'A', main: {} }]).map((s) => ({
    name: s.name || '',
    // Fill automático cada N compases de esta sección (0 = no). Los setlists antiguos lo guardaban por canción.
    autoFill: Math.round(clamp(s.autoFill != null ? s.autoFill : song.autoFill, 0, 64, 0)),
    autoNext: Math.round(clamp(s.autoNext, 0, 256, 0)), // pasa sola a la sección siguiente tras N compases (0 = no)
    main: compilePattern(s.main, steps),
    fills: (s.fills || []).map((f) => compilePattern(f, steps)), // puede quedar vacío: sección sin fills
  }));
  return {
    id: song.id,
    name: song.name || '',
    tempo: Math.round(clamp(song.tempo, MIN_TEMPO, MAX_TEMPO, 100)),
    beats, spb, steps,
    swing: clamp(song.swing, 0, 0.9, 0),
    countIn: song.countIn !== false,
    sections,
  };
}

// ------------------------------------------------------------------------- motor
class DrumEngine {
  constructor(sr, songs) {
    this.sr = sr;
    this.synthKit = buildKit(sr);
    this.kit = { ...this.synthKit };
    this.levels = {}; // volumen por instrumento (1 si no se indica)
    this.humanize = 0.06;
    this.fillLength = 'half'; // 'half' = el fill normal empieza a mitad de compás; 'beat' = solo el último tiempo
    this.master = 0.7;
    this.voices = [];
    this.chokeLen = Math.floor(0.004 * sr);
    this.songs = [];
    this.songIdx = 0;
    this.sectionIdx = 0;
    this.tempo = 100;
    this.state = STOPPED;
    this.step = 0; // siguiente paso a tocar dentro del compás
    this.posStep = 0; // último paso tocado (para la pantalla)
    this.bar = 0;
    this.fillSteps = 0; // nº de pasos finales del compás actual que usan el fill
    this.fillHeld = false; // botón de fill mantenido: el redoble se repite sin parar
    this.pendingAuto = false; // el cambio de sección pendiente lo ha pedido la propia sección, no el músico
    this.pendingSection = null;
    this.pendingSong = null;
    this.muted = false;
    this.queuedFill = 0;
    this.fillIdx = 0;
    this.countLeft = 0;
    this.sectionBars = 0; // compases tocados desde que empezó la sección (para el cambio automático)
    this.fillBars = 0; // compases desde el último fill, manual o automático (para el fill automático)
    this.next = 0; // muestras que faltan hasta el siguiente paso
    this.dirty = true;
    this.onTrigger = null; // para los tests
    if (songs) this.setSongs(songs);
  }

  get song() {
    return this.songs[this.songIdx];
  }

  /** Sustituye el setlist. Si la canción actual sigue en él (mismo id), no se interrumpe. */
  setSongs(rawSongs) {
    const prev = this.song;
    const pendingId = this.pendingSong != null ? this.songs[this.pendingSong].id : null;
    const songs = rawSongs.map(compileSong);
    this.dirty = true;
    if (!songs.length) {
      this.songs = [];
      this.songIdx = 0;
      this.halt();
      return;
    }
    let idx = prev ? songs.findIndex((s) => s.id === prev.id) : 0;
    const lost = idx < 0;
    if (lost) idx = Math.min(this.songIdx, songs.length - 1);
    this.songs = songs;
    this.songIdx = idx;
    const song = songs[idx];
    if (lost) {
      this.halt();
      this.sectionIdx = 0;
    }
    if (!prev || lost || prev.tempo !== song.tempo) this.tempo = song.tempo;
    this.sectionIdx = Math.min(this.sectionIdx, song.sections.length - 1);
    if (this.pendingSection != null && this.pendingSection >= song.sections.length) this.pendingSection = null;
    const p = pendingId == null ? -1 : songs.findIndex((s) => s.id === pendingId);
    this.pendingSong = p < 0 || p === idx ? null : p;
    if (this.step >= song.steps) this.step = 0;
    this.fillSteps = Math.min(this.fillSteps, song.steps);
  }

  /** Sustituye el sonido de un instrumento por una muestra propia (l = null vuelve al sintetizado).
   *  La muestra llega normalizada; aquí solo se le asigna el nivel y el panorama del instrumento. */
  setSample(inst, l, r) {
    if (!INSTRUMENTS[inst]) return;
    if (!l || !l.length) {
      this.kit[inst] = this.synthKit[inst];
      return;
    }
    const [, gain, pan] = INSTRUMENTS[inst];
    if (r && r.length === l.length) {
      this.kit[inst] = { l, r, gl: gain, gr: gain }; // estéreo: se respeta su propia imagen
    } else {
      const angle = ((pan + 1) * Math.PI) / 4;
      this.kit[inst] = { l, r: l, gl: gain * Math.cos(angle) * Math.SQRT2, gr: gain * Math.sin(angle) * Math.SQRT2 };
    }
  }

  /** Tras reordenar secciones en el editor: la que está sonando sigue siendo la misma. */
  remapSections(songId, map) {
    if (!this.song || this.song.id !== songId || !map) return;
    const move = (i) => (i != null && map[i] != null && map[i] < this.song.sections.length ? map[i] : i);
    this.sectionIdx = move(this.sectionIdx);
    this.pendingSection = move(this.pendingSection);
    if (this.pendingSection === this.sectionIdx) this.pendingSection = null;
    this.dirty = true;
  }

  send(command, value) {
    const fn = this['do_' + command];
    if (!fn) throw new Error('Orden desconocida: ' + command);
    if (!this.songs.length) return;
    fn.call(this, value);
    this.dirty = true;
  }

  status() {
    return {
      state: this.state,
      songIdx: this.songIdx,
      sectionIdx: this.sectionIdx,
      pendingSection: this.pendingSection,
      pendingSong: this.pendingSong,
      tempo: this.tempo,
      bar: this.bar,
      beat: this.song ? Math.floor(this.posStep / this.song.spb) : 0,
      fill: this.fillSteps > 0 || this.queuedFill > 0,
      sectionBars: this.sectionBars,
      muted: this.muted,
    };
  }

  /** Rellena los dos canales con audio. Es lo que llama la tarjeta de sonido. */
  render(L, R) {
    const frames = L.length;
    L.fill(0);
    R.fill(0);
    let pos = 0;
    while (pos < frames) {
      let n;
      if (this.state === STOPPED || !this.songs.length) {
        n = frames - pos;
      } else {
        if (this.next < 1) {
          this.onStep();
          continue;
        }
        n = Math.min(frames - pos, Math.floor(this.next));
        this.next -= n;
      }
      this.mix(L, R, pos, n);
      pos += n;
    }
    for (let i = 0; i < frames; i++) {
      L[i] = Math.tanh(L[i] * this.master); // limitador suave
      R[i] = Math.tanh(R[i] * this.master);
    }
  }

  // ---------------------------------------------------------------- órdenes
  do_start_stop() {
    if (this.state === STOPPED) {
      this.state = this.song.countIn ? COUNT_IN : PLAYING;
      this.countLeft = this.song.countIn ? 1 : 0;
      this.step = this.bar = this.fillSteps = this.queuedFill = this.sectionBars = this.fillBars = 0;
      this.next = 0;
    } else if (this.state === PLAYING && !this.muted) {
      // Final: fill hasta acabar el compás y remate en el 1 siguiente.
      this.state = ENDING;
      this.fillHeld = false;
      this.pendingSection = this.pendingSong = null;
      this.autoFill();
    } else {
      this.halt(); // claqueta, final en curso o silenciado: parada inmediata
    }
  }

  /** 1 pulsación: fill normal (ver baseFill). Cada pulsación más lo alarga, hasta el compás entero.
   *  Si el fill ya debería haber empezado, arranca en el paso siguiente. */
  do_fill() {
    if (this.state !== PLAYING) return;
    if (this.step === 0) this.queuedFill = this.longer(this.queuedFill); // compás ya acabado: va al siguiente
    else this.fillSteps = this.longer(this.fillSteps);
  }

  do_section(delta) {
    const n = this.song.sections.length;
    const base = this.pendingSection == null ? this.sectionIdx : this.pendingSection;
    this.gotoSection((((base + (delta || 1)) % n) + n) % n);
  }

  do_select_section(idx) {
    if (idx >= 0 && idx < this.song.sections.length) this.gotoSection(idx);
  }

  do_song(delta) {
    const n = this.songs.length;
    const base = this.pendingSong == null ? this.songIdx : this.pendingSong;
    this.gotoSong((((base + (delta || 1)) % n) + n) % n);
  }

  do_select_song(idx) {
    if (idx >= 0 && idx < this.songs.length) this.gotoSong(idx);
  }

  do_tempo(bpm) {
    this.tempo = Math.round(clamp(bpm, MIN_TEMPO, MAX_TEMPO, this.tempo)); // siempre BPM enteros
  }

  do_tempo_nudge(delta) {
    this.do_tempo(this.tempo + delta);
  }

  /** Botón de fill mantenido: el redoble (la segunda mitad del fill) suena ya y se repite hasta
   *  soltar. Al soltar, el compás en curso termina con el fill normal y vuelve el ritmo. */
  do_fill_hold(on) {
    if (on) {
      if (this.state !== PLAYING) return;
      this.fillHeld = true;
      this.queuedFill = 0;
      this.fillSteps = this.song.steps;
    } else if (this.fillHeld) {
      this.fillHeld = false;
      if (this.step === 0) this.fillSteps = this.song.steps; // soltado justo entre dos compases: plato y ritmo
    }
  }

  /** Deshace lo que esté pedido y aún no haya pasado: el fill de este compás (manual, automático
   *  o mantenido), el cambio de sección o de canción pendiente, y el final si se pulsó por error. */
  do_cancel() {
    if (this.state === ENDING) this.state = PLAYING;
    if (this.state !== PLAYING) return;
    // Si el cambio lo iba a hacer la sección sola, se queda otra vuelta completa en ella.
    if (this.pendingSection != null && this.pendingAuto) this.sectionBars = 0;
    this.pendingSection = this.pendingSong = null;
    this.pendingAuto = false;
    this.fillSteps = this.queuedFill = 0;
    this.fillHeld = false;
  }

  /** Hace sonar un instrumento suelto, para probarlo desde Ajustes. */
  do_audition(inst) {
    this.trigger(inst, 1.0);
  }

  /** Mute: el compás sigue contando pero la batería calla. */
  do_mute(on) {
    this.muted = on == null ? !this.muted : !!on;
  }

  // ------------------------------------------------------------ secuenciador
  gotoSection(target) {
    if (this.state === PLAYING) {
      this.pendingSection = target === this.sectionIdx ? null : target;
      this.pendingSong = null;
      this.pendingAuto = false;
      if (this.pendingSection != null) this.autoFill();
    } else if (this.state !== ENDING) {
      this.sectionIdx = target;
    }
  }

  gotoSong(target) {
    if (this.state === PLAYING) {
      this.pendingSong = target === this.songIdx ? null : target;
      this.pendingSection = null;
      if (this.pendingSong != null) this.autoFill();
    } else if (this.state === STOPPED) {
      this.setSong(target);
    }
  }

  /** Pasos de medio compás (en compases impares, la mitad corta: 1 tiempo en 3/4, 2 en 5/4). */
  halfBar() {
    const { spb, beats } = this.song;
    return Math.max(spb, Math.floor(beats / 2) * spb);
  }

  /** Duración del fill normal: desde la mitad del compás o solo el último tiempo, según el ajuste. */
  baseFill() {
    return this.fillLength === 'beat' ? this.song.spb : this.halfBar();
  }

  /** Cada pulsación más alarga el fill: normal -> medio compás -> compás entero. */
  longer(current) {
    if (current === 0) return this.baseFill();
    return current < this.halfBar() ? this.halfBar() : this.song.steps;
  }

  autoFill() {
    if (this.step !== 0 && this.fillSteps === 0) this.fillSteps = this.baseFill();
  }

  setSong(idx) {
    this.songIdx = idx;
    this.sectionIdx = 0;
    this.tempo = this.song.tempo;
    this.fillIdx = 0;
  }

  halt() {
    this.state = STOPPED;
    this.step = this.posStep = this.fillSteps = this.queuedFill = 0;
    this.pendingSection = this.pendingSong = null;
    this.muted = false;
    this.fillHeld = false;
    this.next = 0;
  }

  barStart() {
    if (this.state === COUNT_IN) {
      if (this.countLeft > 0) {
        this.countLeft--;
        return;
      }
      this.state = PLAYING;
    }
    if (this.state === ENDING) {
      this.trigger('cr', 1.0);
      this.trigger('bd', 1.0);
      this.halt();
      return;
    }
    const hadFill = this.fillSteps > 0;
    if (hadFill) this.fillBars = 0; // el fill automático cuenta desde el último fill, también si fue a mano
    let crash = hadFill && !this.fillHeld; // después de un fill, plato en el 1
    if (crash) this.fillIdx++; // el siguiente fill será otro distinto
    this.fillSteps = this.fillHeld ? this.song.steps : this.queuedFill; // mantenido: el redoble sigue
    this.queuedFill = 0;
    if (this.pendingSong != null) {
      this.setSong(this.pendingSong);
      crash = true;
    } else if (this.pendingSection != null) {
      this.sectionIdx = this.pendingSection;
      crash = true;
    }
    if (this.pendingSection != null || this.pendingSong != null) this.sectionBars = this.fillBars = 0; // la frase empieza de nuevo
    this.pendingSection = this.pendingSong = null;
    this.pendingAuto = false;
    this.bar++;
    this.sectionBars++;
    this.fillBars++;
    // Fill automático: cada N compases contados desde el último fill (o desde el inicio de la sección).
    const every = this.song.sections[this.sectionIdx].autoFill;
    if (every && this.fillBars % every === 0 && !this.fillSteps) this.fillSteps = this.baseFill();
    // Cambio automático: al empezar el último compás previsto de la sección se deja pedida la
    // siguiente, con su fill de transición, igual que si se pulsara SECCIÓN en ese momento.
    const section = this.song.sections[this.sectionIdx], count = this.song.sections.length;
    if (section.autoNext && this.sectionBars >= section.autoNext && count > 1 && this.pendingSection == null && this.pendingSong == null) {
      this.pendingSection = (this.sectionIdx + 1) % count;
      this.pendingAuto = true;
      if (!this.fillSteps) this.fillSteps = this.baseFill();
    }
    if (this.fillHeld) this.fillSteps = this.song.steps; // por si ha cambiado de canción con otro compás
    if (crash && !this.muted) this.trigger('cr', 0.9);
  }

  onStep() {
    const s = this.step;
    this.dirty = true;
    if (s === 0) {
      this.barStart();
      if (this.state === STOPPED) return;
    }
    const song = this.song;
    this.posStep = s;
    if (this.state === COUNT_IN) {
      if (s % song.spb === 0) this.trigger('st', s === 0 ? 1.0 : 0.7);
    } else if (!this.muted) {
      const section = song.sections[this.sectionIdx];
      const inFill = this.fillSteps && s >= song.steps - this.fillSteps;
      // Una sección sin fills no se inventa ninguno: el ritmo sigue tal cual y el «fill» se
      // queda en el plato del compás siguiente (ver barStart).
      const useFill = inFill && section.fills.length > 0;
      const pattern = useFill ? section.fills[this.fillIdx % section.fills.length] : section.main;
      let at = s;
      if (useFill && this.fillHeld) {
        // Mantenido: se repite en bucle la segunda mitad del fill, encajada con el final del compás.
        const half = this.halfBar(), start = song.steps - half;
        at = start + ((((s - start) % half) + half) % half);
      }
      for (const [inst, vel] of pattern[at]) {
        this.trigger(inst, vel * (1 + (Math.random() * 2 - 1) * this.humanize));
      }
    }
    let length = (this.sr * 60) / this.tempo / song.spb;
    if (song.swing && song.spb % 2 === 0) length *= s % 2 === 0 ? 1 + song.swing : 1 - song.swing;
    this.next += length;
    this.step = (s + 1) % song.steps;
  }

  // ----------------------------------------------------------------- mezcla
  trigger(inst, vel) {
    const sample = this.kit[inst];
    if (!sample) return;
    if (this.onTrigger) this.onTrigger(this.bar, this.step, inst);
    if (inst === 'hh') {
      // el charles cerrado corta al abierto
      for (const v of this.voices) if (v.inst === 'oh' && v.fade < 0) v.fade = this.chokeLen;
    }
    const level = this.levels[inst] == null ? 1 : this.levels[inst];
    const g = Math.pow(Math.min(vel, 1.2), 1.5) * level;
    this.voices.push({ inst, l: sample.l, r: sample.r, pos: 0, gl: g * sample.gl, gr: g * sample.gr, fade: -1 });
  }

  mix(L, R, pos, n) {
    for (let k = this.voices.length - 1; k >= 0; k--) {
      const v = this.voices[k];
      const m = Math.min(n, v.l.length - v.pos);
      for (let j = 0; j < m; j++) {
        let g = 1;
        if (v.fade >= 0) {
          g = v.fade / this.chokeLen;
          if (v.fade > 0) v.fade--;
        }
        L[pos + j] += v.l[v.pos + j] * v.gl * g;
        R[pos + j] += v.r[v.pos + j] * v.gr * g;
      }
      v.pos += m;
      if (v.pos >= v.l.length || v.fade === 0) this.voices.splice(k, 1);
    }
  }
}

// ------------------------------------------------------------- AudioWorklet
if (typeof registerProcessor === 'function') {
  registerProcessor(
    'drum-engine',
    class extends AudioWorkletProcessor {
      constructor() {
        super();
        this.engine = new DrumEngine(sampleRate);
        this.spare = new Float32Array(128);
        this.port.onmessage = (e) => {
          const m = e.data;
          if (m.type === 'songs') {
            this.engine.setSongs(m.songs);
            if (m.remap) this.engine.remapSections(m.remap.songId, m.remap.map);
          }
          else if (m.type === 'config') {
            if (m.humanize != null) this.engine.humanize = clamp(m.humanize, 0, 0.5, 0.06);
            if (m.fillLength) this.engine.fillLength = m.fillLength === 'beat' ? 'beat' : 'half';
          }
          else if (m.type === 'sample') this.engine.setSample(m.inst, m.l, m.r);
          else if (m.type === 'levels') this.engine.levels = m.levels || {};
          else this.engine.send(m.cmd, m.value);
        };
      }

      process(_inputs, outputs) {
        const out = outputs[0];
        if (this.spare.length !== out[0].length) this.spare = new Float32Array(out[0].length);
        this.engine.render(out[0], out[1] || this.spare);
        if (this.engine.dirty) {
          this.engine.dirty = false;
          this.port.postMessage(this.engine.status());
        }
        return true;
      }
    }
  );
}

if (typeof module !== 'undefined') {
  module.exports = { DrumEngine, INSTRUMENTS, buildKit, compileSong, STOPPED, COUNT_IN, PLAYING, ENDING };
}
