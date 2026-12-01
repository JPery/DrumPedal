'use strict';
/* DrumPedal — interfaz: directo, setlist, editor de ritmos y mapeo MIDI.
 * El sonido lo genera engine.js en un AudioWorklet; aquí solo se le mandan órdenes. */

const ACTIONS = {
  start_stop: 'Inicio / final',
  fill: 'Fill',
  next_section: 'Sección siguiente',
  prev_section: 'Sección anterior',
  next_song: 'Canción siguiente',
  prev_song: 'Canción anterior',
  cancel: 'Cancelar fill / cambio pendiente',
  tap: 'Tap tempo',
  tempo_up: 'Tempo +1',
  tempo_down: 'Tempo −1',
  mute: 'Mute (toque: se queda · mantener: hasta soltar)',
  mute_toggle: 'Mute (alternar siempre)',
};
const KEYS = {
  ' ': 'start_stop', f: 'fill', n: 'next_section', b: 'prev_section', ']': 'next_song', '[': 'prev_song', c: 'cancel', Escape: 'cancel',
  t: 'tap', '+': 'tempo_up', '=': 'tempo_up', '-': 'tempo_down', m: 'mute',
};
// Filas del editor, de arriba abajo (las baquetas solo se usan en la claqueta).
const ROWS = [['cr', 'Crash'], ['rd', 'Ride'], ['oh', 'Charles ab.'], ['hh', 'Charles'], ['t1', 'Tom agudo'], ['t2', 'Tom medio'], ['t3', 'Tom base'], ['sn', 'Caja'], ['bd', 'Bombo']];
// Sonidos del kit, en el orden en que aparecen en Ajustes.
const KIT = [['bd', 'Bombo'], ['sn', 'Caja'], ['hh', 'Charles'], ['oh', 'Charles abierto'], ['cr', 'Crash'], ['rd', 'Ride'], ['t1', 'Tom agudo'], ['t2', 'Tom medio'], ['t3', 'Tom base'], ['st', 'Baquetas (cuenta)']];
const MAX_SAMPLE_SECONDS = 8;
const CYCLE = { '-': 'x', x: 'X', X: '.', '.': '-' };
const STORE_KEY = 'drumpedal.v1';
const MIN_BPM = 30, MAX_BPM = 400; // los mismos límites que el motor (engine.js)

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 10);
const clampInt = (v, lo, hi, fallback) => (Number.isFinite(+v) && v !== '' ? Math.min(hi, Math.max(lo, Math.round(+v))) : fallback);

// ------------------------------------------------------------------- datos
/** Deja una canción con todos sus campos y todas las filas con la longitud del compás. */
function normalizeSong(raw) {
  const song = {
    id: raw.id || uid(),
    name: String(raw.name || 'Sin título'),
    tempo: clampInt(raw.tempo, MIN_BPM, MAX_BPM, 100),
    beats: clampInt(raw.beats, 1, 12, 4),
    stepsPerBeat: clampInt(raw.stepsPerBeat, 1, 8, 4),
    swing: Math.min(0.5, Math.max(0, +raw.swing || 0)),
    countIn: raw.countIn !== false,
    sections: [],
  };
  const steps = song.beats * song.stepsPerBeat;
  // Al cambiar el compás, el ritmo se ajusta por el final (se recorta o se alarga por la derecha),
  // pero un fill se ajusta por el principio: lo que suena de un fill es su final y tiene que
  // seguir pegado a la barra de compás.
  const fit = (pattern, isFill, main) => {
    const rows = {};
    let oldLen = 0; // longitud que tenía el compás antes del cambio
    for (const [inst] of ROWS) {
      const row = String((pattern && pattern[inst]) || '').replace(/[| ]/g, '').replace(/[^.xX-]/g, '-');
      if (row) rows[inst] = row;
      oldLen = Math.max(oldLen, row.length);
    }
    // Al cambiar la duración del compás:
    //  - El ritmo se recorta por el final o, si crece, se repite para llenar los tiempos nuevos.
    //  - De un fill se conserva el redoble (su media vuelta final, que es lo que suena) pegado a
    //    la barra de compás, y todo lo anterior pasa a ser una copia exacta del ritmo nuevo.
    const spb = song.stepsPerBeat;
    const half = (len) => Math.max(spb, Math.floor(Math.round(len / spb) / 2) * spb);
    const roll = Math.min(half(oldLen), half(steps), oldLen, steps);
    const out = {};
    for (const [inst] of ROWS) {
      let row = (rows[inst] || '').padEnd(oldLen, '-');
      if (!oldLen) row = '';
      else if (oldLen === steps) row = row.slice(0, steps); // sin cambio de compás: se deja como está
      else if (isFill) row = ((main && main[inst]) || '').padEnd(steps, '-').slice(0, steps - roll) + row.slice(oldLen - roll);
      else row = row.repeat(Math.ceil(steps / oldLen)).slice(0, steps);
      if (/[.xX]/.test(row)) out[inst] = row;
    }
    return out;
  };
  for (const s of Array.isArray(raw.sections) ? raw.sections : []) {
    const main = fit(s.main, false);
    song.sections.push({ name: String(s.name || ''), autoFill: clampInt(s.autoFill != null ? s.autoFill : raw.autoFill, 0, 64, 0), autoNext: clampInt(s.autoNext, 0, 256, 0), main, fills: (Array.isArray(s.fills) ? s.fills : []).map((f) => fit(f, true, main)) });
  }
  if (!song.sections.length) song.sections.push({ name: 'A', autoFill: 0, autoNext: 0, main: {}, fills: [] });
  return song;
}

function defaults() {
  return { songs: PRESETS.map((p) => normalizeSong(p)), midiMap: {}, master: 0.8, humanize: 0.06, fillLength: 'half', levels: {} };
}

function loadStore() {
  try {
    const data = JSON.parse(localStorage.getItem(STORE_KEY));
    if (data && Array.isArray(data.songs) && data.songs.length) {
      return { ...defaults(), ...data, songs: data.songs.map(normalizeSong), midiMap: data.midiMap || {}, levels: data.levels || {} };
    }
  } catch (_) { /* almacenamiento vacío, bloqueado o corrupto: empezamos de cero */ }
  return defaults();
}

function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
  } catch (_) { /* sin almacenamiento: los cambios duran hasta cerrar la página */ }
}

const store = loadStore();
let status = { state: 'stopped', songIdx: 0, sectionIdx: 0, pendingSection: null, pendingSong: null, tempo: store.songs[0].tempo, bar: 0, beat: 0, fill: false, muted: false };

// ------------------------------------------------------------------- audio
let ctx = null, node = null, gain = null;

function post(msg) {
  if (node) node.port.postMessage(msg);
}
const cmd = (c, value) => post({ cmd: c, value });
const pushSongs = (remap) => post({ type: 'songs', songs: store.songs, remap });

/** Guarda y manda el setlist al motor (lo que suena se actualiza al momento). */
function commit(remap) {
  save();
  pushSongs(remap);
}

/** Prepara el motor nada más abrir la página. El navegador lo deja en pausa hasta la
 *  primera pulsación (ratón, pantalla o teclado); las órdenes dadas antes quedan en cola. */
async function initAudio() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC || !window.AudioWorkletNode) throw new Error('este navegador no soporta AudioWorklet');
    ctx = new AC({ latencyHint: 'interactive' });
    ctx.onstatechange = showAudioHint;
    await ctx.audioWorklet.addModule('engine.js');
    node = new AudioWorkletNode(ctx, 'drum-engine', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
    gain = ctx.createGain();
    gain.gain.value = store.master;
    node.connect(gain).connect(ctx.destination);
    node.port.onmessage = (e) => {
      status = e.data;
      renderLive();
    };
    pushSongs();
    post({ type: 'config', humanize: store.humanize, fillLength: store.fillLength });
    post({ type: 'levels', levels: store.levels });
    renderKit();
    restoreSamples();
    showAudioHint();
  } catch (err) {
    showAudioHint('No se puede usar el audio: ' + err.message + '.');
  }
}

/** Aviso mientras el audio sigue en pausa: un pedal MIDI no cuenta como pulsación para el navegador. */
function showAudioHint(error) {
  const hint = $('#audio-hint');
  if (typeof error === 'string') hint.textContent = error;
  hint.hidden = typeof error !== 'string' && !!ctx && ctx.state === 'running';
}

/** Primera pulsación del usuario: el navegador ya permite sonar. */
function unlock() {
  if (!ctx || ctx.state === 'running') return;
  ctx.resume().then(() => {
    keepAwake();
    if (midi.state !== 'ok' && midi.state !== 'unsupported') initMidi(); // algunos navegadores solo dan MIDI tras una pulsación
  }).catch(() => {});
}
// En pantallas táctiles el navegador solo da por buena la pulsación al levantar el dedo.
for (const type of ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown']) {
  document.addEventListener(type, unlock, { capture: true, passive: true });
}

let wakeLock = null;
async function keepAwake() {
  try {
    if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
  } catch (_) { /* no pasa nada si no se puede */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !ctx) return;
  keepAwake();
  if (ctx.state !== 'running') ctx.resume();
});

// ----------------------------------------------------------------- avisos
// Ventanas propias en lugar de confirm()/alert(): las del navegador congelan la página
// entera mientras están abiertas, y con ella el sonido.
function showModal(text, { ok = 'Aceptar', cancel = 'Cancelar', danger = false } = {}) {
  const dlg = $('#modal');
  if (dlg.open) dlg.close('cancel'); // una pregunta anterior sin contestar cuenta como «no»
  $('#modal-text').textContent = text;
  const okBtn = $('#modal-ok'), cancelBtn = $('#modal-cancel');
  okBtn.textContent = ok;
  okBtn.className = danger ? 'danger-fill' : 'primary';
  cancelBtn.hidden = cancel == null;
  if (cancel != null) cancelBtn.textContent = cancel;
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
    dlg.returnValue = '';
    dlg.showModal();
    (cancel == null ? okBtn : cancelBtn).focus(); // por defecto, lo que no borra nada
  });
}
const askConfirm = (text, ok, danger = true) => showModal(text, { ok, danger });
const notify = (text) => showModal(text, { cancel: null });

$('#modal-ok').addEventListener('click', () => $('#modal').close('ok'));
$('#modal-cancel').addEventListener('click', () => $('#modal').close('cancel'));
$('#modal').addEventListener('click', (e) => { // tocar fuera de la ventana = cancelar
  if (e.target === e.currentTarget) e.currentTarget.close('cancel');
});

// ----------------------------------------------------------------- acciones
const FILL_HOLD_MS = 350; // a partir de aquí una pulsación de fill cuenta como «mantenida»
const fillHold = { timer: 0, on: false };
const MUTE_HOLD_MS = 350; // un mute pulsado más tiempo que esto se quita al soltar
const muteHold = { t0: 0, engaged: false };
let taps = [];
function tapTempo(now) {
  if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
  taps = [...taps, now].slice(-5);
  return taps.length < 2 ? null : (60000 * (taps.length - 1)) / (taps[taps.length - 1] - taps[0]);
}

function press(action) {
  switch (action) {
    case 'tap': {
      const bpm = tapTempo(performance.now());
      if (bpm) cmd('tempo', bpm);
      break;
    }
    case 'start_stop': cmd(action); break;
    case 'fill':
      cmd('fill'); // la pulsación cuenta al instante...
      clearTimeout(fillHold.timer);
      fillHold.timer = setTimeout(() => { // ...y si sigue pulsado, el redoble se mantiene hasta soltar
        fillHold.on = true;
        cmd('fill_hold', true);
      }, FILL_HOLD_MS);
      break;
    case 'next_section': cmd('section', 1); break;
    case 'prev_section': cmd('section', -1); break;
    case 'cancel': cmd('cancel'); break;
    case 'next_song': cmd('song', 1); break;
    case 'prev_song': cmd('song', -1); break;
    case 'tempo_up': cmd('tempo_nudge', 1); break;
    case 'tempo_down': cmd('tempo_nudge', -1); break;
    case 'mute':
      // Toque corto: el mute se queda puesto (otro toque lo quita). Mantenido: dura hasta soltar.
      muteHold.t0 = performance.now();
      muteHold.engaged = !status.muted;
      cmd('mute', muteHold.engaged);
      break;
    case 'mute_toggle': cmd('mute', null); break;
  }
}

function release(action) {
  if (action === 'mute') {
    if (muteHold.engaged && performance.now() - muteHold.t0 >= MUTE_HOLD_MS) cmd('mute', false);
    muteHold.engaged = false;
  }
  else if (action === 'fill') {
    clearTimeout(fillHold.timer);
    if (fillHold.on) cmd('fill_hold', false);
    fillHold.on = false;
  }
}

/** Ilumina un momento el botón de pantalla cuando la acción llega por MIDI o teclado. */
function flash(action) {
  for (const b of $$(`[data-act="${action}"]`)) {
    b.classList.add('hit');
    setTimeout(() => b.classList.remove('hit'), 120);
  }
}

document.addEventListener('pointerdown', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  e.preventDefault();
  press(b.dataset.act);
  if (b.dataset.act === 'mute' || b.dataset.act === 'fill') {
    const action = b.dataset.act;
    const up = () => {
      release(action);
      removeEventListener('pointerup', up);
      removeEventListener('pointercancel', up);
    };
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
  }
});

document.addEventListener('keydown', (e) => {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || !node) return;
  if ($('#modal').open) return; // con un aviso abierto, el teclado es para contestarlo
  // Los atajos solo se apartan mientras se escribe; una casilla o un deslizador con el foco no los bloquean.
  const t = e.target;
  if ((t.closest && t.closest('textarea, select')) || (t.tagName === 'INPUT' && !['checkbox', 'range', 'button', 'file'].includes(t.type))) return;
  const action = KEYS[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (!action) return;
  e.preventDefault();
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); // que el espacio no «pulse» un botón
  press(action);
  flash(action);
});

// Soltar la tecla cuenta igual que soltar el botón o el pedal (fill y mute mantenidos).
document.addEventListener('keyup', (e) => {
  const action = KEYS[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (action === 'fill' || action === 'mute') release(action);
});
addEventListener('blur', () => { // si la ventana pierde el foco, nada se queda «pulsado»
  release('fill');
  release('mute');
});

// ------------------------------------------------------------------ vistas
let view = 'live';
function show(name) {
  view = name;
  for (const v of $$('.view')) v.hidden = v.id !== 'view-' + name;
  for (const b of $$('nav button')) b.classList.toggle('on', b.dataset.view === (name === 'editor' ? 'setlist' : name));
  if (name === 'setlist') renderSetlist();
  if (name === 'settings') renderSettings();
  if (name === 'editor') renderEditor();
}
$('nav').addEventListener('click', (e) => {
  const b = e.target.closest('[data-view]');
  if (b) show(b.dataset.view);
});

// ------------------------------------------------------- arrastrar y soltar
/** Permite reordenar con el ratón o el dedo los elementos `itemSel` de `container`,
 *  agarrándolos por `handleSel`. Llama a onMove(desde, hasta) al soltar. */
function sortable(container, itemSel, handleSel, vertical, onMove) {
  container.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    const handle = e.target.closest(handleSel);
    const item = handle && handle.closest(itemSel);
    if (!item || !container.contains(item)) return;
    const items = () => $$(itemSel, container);
    const from = items().indexOf(item);
    const x0 = e.clientX, y0 = e.clientY;
    const scroller = $('main');
    let dragging = false, target = null, after = false;
    const clear = () => items().forEach((el) => el.classList.remove('drop-before', 'drop-after'));

    const move = (ev) => {
      if (!dragging) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 8) return; // aún puede ser una pulsación normal
        dragging = true;
        item.classList.add('dragging');
        document.body.classList.add('sorting');
      }
      const box = scroller.getBoundingClientRect(); // desplaza la lista al acercarse a los bordes
      if (ev.clientY < box.top + 50) scroller.scrollTop -= 14;
      else if (ev.clientY > box.bottom - 50) scroller.scrollTop += 14;
      clear();
      const under = document.elementFromPoint(ev.clientX, ev.clientY);
      target = under && under.closest(itemSel);
      if (!target || !container.contains(target)) return (target = null);
      const r = target.getBoundingClientRect();
      after = vertical ? ev.clientY > r.top + r.height / 2 : ev.clientX > r.left + r.width / 2;
      if (target !== item) target.classList.add(after ? 'drop-after' : 'drop-before');
    };

    const end = (ev) => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', end);
      removeEventListener('pointercancel', end);
      if (!dragging) return;
      clear();
      item.classList.remove('dragging');
      document.body.classList.remove('sorting');
      // Que soltar no cuente además como un clic sobre lo arrastrado.
      const swallow = (c) => c.stopPropagation();
      addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => removeEventListener('click', swallow, { capture: true }), 0);
      if (ev.type !== 'pointerup' || !target) return;
      let to = items().indexOf(target) + (after ? 1 : 0);
      if (from < to) to--;
      if (to !== from) onMove(from, to);
    };

    addEventListener('pointermove', move);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
  });
}

// ----------------------------------------------------------------- directo
let shownCurrent = -1;
function renderLive() {
  const song = store.songs[status.songIdx] || store.songs[0];
  if (!song) return;
  const section = song.sections[status.sectionIdx] || song.sections[0];
  const nextSong = status.pendingSong != null && store.songs[status.pendingSong];
  const nextSection = status.pendingSection != null && song.sections[status.pendingSection];
  $('#l-num').textContent = `${status.songIdx + 1} / ${store.songs.length}`;
  $('#l-song').textContent = song.name + (nextSong ? ` → ${nextSong.name}` : '');
  $('#l-section').textContent = section.name + (nextSection ? ` → ${nextSection.name}` : '');
  $('#l-bpm').textContent = status.tempo;
  $('#l-countin').checked = song.countIn;

  const running = status.state !== 'stopped';
  const beats = $('#l-beats');
  if (beats.children.length !== song.beats) beats.innerHTML = '<i></i>'.repeat(song.beats);
  [...beats.children].forEach((dot, i) => dot.classList.toggle('on', running && i === status.beat));

  const flags = [];
  if (status.state === 'count_in') flags.push('CUENTA');
  if (status.fill) flags.push('FILL');
  if (status.muted) flags.push('MUTE');
  if (status.state === 'ending') flags.push('FINAL');
  // Con cambio automático de sección se ve por dónde va la cuenta: «sección 3/8».
  const count = running && status.state !== 'count_in' && section.autoNext && song.sections.length > 1 ? ` · sección ${Math.min(status.sectionBars || 1, section.autoNext)}/${section.autoNext}` : '';
  $('#l-flags').innerHTML = (running ? `compás ${status.bar}${count}` : 'parado') + flags.map((f) => `<b>${f}</b>`).join('');

  const start = $('#l-start');
  start.textContent = status.state === 'stopped' ? 'INICIO' : status.state === 'playing' && !status.muted ? 'FINAL' : 'PARAR';
  start.classList.toggle('running', running);
  $('.pad[data-act="fill"]').classList.toggle('active', status.fill);
  $('.pad[data-act="mute"]').classList.toggle('active', status.muted);
  $('.pad[data-act="next_section"]').classList.toggle('active', !!nextSection);
  $('.pad[data-act="cancel"]').classList.toggle('armed', status.state === 'ending' || (status.state === 'playing' && (status.fill || !!nextSection || !!nextSong)));

  if (shownCurrent !== status.songIdx) {
    shownCurrent = status.songIdx;
    $$('#setlist li').forEach((li, i) => li.classList.toggle('current', i === status.songIdx));
  }
}

// La cuenta de entrada se guarda en cada canción (también está en su editor).
$('#l-countin').addEventListener('change', (e) => {
  const song = store.songs[status.songIdx];
  if (!song) return;
  song.countIn = e.target.checked;
  commit();
});

// ----------------------------------------------------------------- setlist
function describe(song) {
  const sig = song.stepsPerBeat === 3 ? `${song.beats * 3}/8` : `${song.beats}/4`;
  return `${sig} · ${song.sections.map((s) => s.name || '—').join(', ')}`;
}

function renderSetlist() {
  const n = store.songs.length;
  $('#setlist').innerHTML = store.songs.map((song, i) => `
    <li data-i="${i}" class="${i === status.songIdx ? 'current' : ''}">
      <span class="grip" title="Arrastra para mover" aria-hidden="true">⠿</span>
      <button class="num" data-do="pick" title="Poner como canción actual">${i + 1}</button>
      <div class="fields">
        <input class="name" type="text" value="${esc(song.name)}" aria-label="Título" maxlength="60">
        <input class="bpm-in" type="number" min="${MIN_BPM}" max="${MAX_BPM}" step="1" inputmode="numeric" value="${song.tempo}" aria-label="BPM">
        <span class="muted unit">BPM</span>
      </div>
      <div class="tools">
        <span class="muted info" title="${esc(describe(song))}">${esc(describe(song))}</span>
        <button data-do="up" ${i === 0 ? 'disabled' : ''} aria-label="Subir">▲</button>
        <button data-do="down" ${i === n - 1 ? 'disabled' : ''} aria-label="Bajar">▼</button>
        <button data-do="edit">Ritmo</button>
        <button data-do="copy">Duplicar</button>
        <button data-do="del" class="danger" ${n === 1 ? 'disabled' : ''}>Borrar</button>
      </div>
    </li>`).join('');
  shownCurrent = status.songIdx;
  const styles = $('#new-style');
  if (!styles.options.length) {
    styles.innerHTML = PRESETS.map((p, i) => `<option value="${i}">Ritmo: ${esc(p.name)}</option>`).join('') + '<option value="-1">Ritmo vacío</option>';
  }
}

sortable($('#setlist'), 'li', '.grip', true, (from, to) => {
  store.songs.splice(to, 0, store.songs.splice(from, 1)[0]);
  commit(); // el motor sigue con la misma canción aunque cambie de puesto
  renderSetlist();
  renderLive();
});

$('#setlist').addEventListener('click', (e) => {
  const b = e.target.closest('[data-do]');
  if (!b) return;
  const i = +b.closest('li').dataset.i;
  const songs = store.songs;
  switch (b.dataset.do) {
    case 'pick': cmd('select_song', i); return;
    case 'edit': openEditor(songs[i].id); return;
    case 'up': [songs[i - 1], songs[i]] = [songs[i], songs[i - 1]]; break;
    case 'down': [songs[i + 1], songs[i]] = [songs[i], songs[i + 1]]; break;
    case 'copy': songs.splice(i + 1, 0, normalizeSong({ ...JSON.parse(JSON.stringify(songs[i])), id: uid(), name: songs[i].name + ' (copia)' })); break;
    case 'del': {
      const song = songs[i];
      askConfirm(`¿Borrar «${song.name}» del setlist?`, 'Borrar').then((yes) => {
        const at = store.songs.indexOf(song); // la lista puede haber cambiado mientras se preguntaba
        if (!yes || at < 0 || store.songs.length < 2) return;
        store.songs.splice(at, 1);
        commit();
        renderSetlist();
        renderLive();
      });
      return;
    }
  }
  commit();
  renderSetlist();
});

$('#setlist').addEventListener('input', (e) => {
  const li = e.target.closest('li');
  if (!li) return;
  const song = store.songs[+li.dataset.i];
  if (e.target.classList.contains('name')) song.name = e.target.value;
  else if (e.target.classList.contains('bpm-in')) {
    const bpm = clampInt(e.target.value, MIN_BPM, MAX_BPM, null);
    if (bpm == null || bpm !== +e.target.value) return; // a medio escribir o fuera de rango: se corrige al salir
    song.tempo = bpm;
  } else return;
  commit();
  if (view === 'setlist') renderLive();
});

$('#setlist').addEventListener('change', (e) => {
  const li = e.target.closest('li');
  if (!e.target.classList.contains('bpm-in')) return;
  const song = store.songs[+li.dataset.i];
  song.tempo = clampInt(e.target.value, MIN_BPM, MAX_BPM, song.tempo); // BPM siempre enteros y dentro de límites
  e.target.value = song.tempo;
  commit();
});

$('#add-song').addEventListener('click', () => {
  const i = +$('#new-style').value;
  const base = i >= 0 ? PRESETS[i] : { tempo: 100, sections: [{ name: 'A', main: {}, fills: [] }] };
  store.songs.push(normalizeSong({ ...JSON.parse(JSON.stringify(base)), id: uid(), name: 'Canción nueva' }));
  commit();
  renderSetlist();
  const input = $('#setlist li:last-child .name');
  input.focus();
  input.select();
});

$('#export').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify({ app: 'drumpedal', version: 1, songs: store.songs, midiMap: store.midiMap }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'drumpedal-setlist.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

$('#import').addEventListener('click', () => $('#import-file').click());
$('#import-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data || !Array.isArray(data.songs) || !data.songs.length) throw new Error('no contiene canciones');
    if (!(await askConfirm(`¿Sustituir el setlist actual por las ${data.songs.length} canciones de «${file.name}»?`, 'Sustituir'))) return;
    store.songs = data.songs.map(normalizeSong);
    if (data.midiMap && typeof data.midiMap === 'object') store.midiMap = data.midiMap;
    commit();
    renderSetlist();
    renderLive();
  } catch (err) {
    notify('No se pudo importar: ' + err.message);
  }
});

// ------------------------------------------------------------------ editor
const ed = { id: null, section: 0, pattern: 'main' }; // pattern: 'main' o índice de fill

function openEditor(id) {
  ed.id = id;
  ed.section = 0;
  ed.pattern = 'main';
  cmd('select_song', store.songs.findIndex((s) => s.id === id));
  show('editor');
}

const edSong = () => store.songs.find((s) => s.id === ed.id);

function edPattern(song) {
  const section = song.sections[ed.section];
  return ed.pattern === 'main' ? section.main : section.fills[ed.pattern];
}

/** Crea un fill ya escrito y distinto cada vez: el ritmo de la sección con un redoble al azar
 *  en la segunda mitad del compás. El azar está acotado para que siempre suene a fill: el
 *  último tiempo (lo que suena con el fill corto) va cargado y el compás acaba en acento. */
function randomFill(song, section, rand) {
  const spb = song.stepsPerBeat, steps = song.beats * spb;
  const zone = Math.min(steps, Math.max(spb, Math.floor(song.beats / 2) * spb)); // medio compás: lo que suena con el fill normal
  const from = steps - zone, last = steps - spb;
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const rows = {};
  for (const [inst] of ROWS) rows[inst] = [...(section.main[inst] || '').padEnd(steps, '-').slice(0, steps)];
  for (const [inst] of ROWS) for (let i = from; i < steps; i++) rows[inst][i] = '-';

  // 1) En qué pasos se golpea: más hueco al principio, más denso en el último tiempo.
  let hits = [];
  for (let i = from; i < steps; i++) {
    const onBeat = i % spb === 0, lastBeat = i >= last;
    const chance = i === steps - 1 ? 1 : lastBeat ? (onBeat ? 0.9 : 0.8) : onBeat ? 0.85 : 0.5;
    if (rand() < chance) hits.push(i);
  }
  for (let i = last; i < steps && hits.filter((s) => s >= last).length < Math.ceil(spb * 0.6); i++) {
    if (!hits.includes(i)) hits.push(i);
  }
  hits.sort((a, b) => a - b);

  // 2) Con qué se golpea: bajada de caja a toms, solo toms, solo caja o caja y tom alternados.
  const mode = pick(['descend', 'descend', 'toms', 'snare', 'alternate', 'alternate']);
  const tom = pick(['t1', 't2', 't3']);
  const ladder = mode === 'toms' ? ['t1', 't2', 't3'] : ['sn', 't1', 't2', 't3'];
  hits.forEach((i, k) => {
    const progress = hits.length > 1 ? k / (hits.length - 1) : 1;
    const onBeat = i % spb === 0, end = i === steps - 1;
    let inst;
    if (mode === 'snare') inst = end && rand() < 0.4 ? 't3' : 'sn';
    else if (mode === 'alternate') inst = k % 2 === 0 ? 'sn' : tom;
    else inst = ladder[Math.min(ladder.length - 1, Math.floor(progress * ladder.length))];
    const soft = inst === 'sn' && !onBeat && progress < 0.5 && rand() < 0.3;
    rows[inst][i] = end || (onBeat && rand() < 0.5) ? 'X' : soft ? '.' : 'x';
  });

  // 3) Bombo: sujeta los tiempos y, a veces, rellena algún hueco.
  for (let i = from; i < steps - 1; i++) {
    if (i % spb === 0) { if (i === from || rand() < 0.7) rows.bd[i] = i === from ? 'X' : 'x'; }
    else if (!hits.includes(i) && rand() < 0.15) rows.bd[i] = 'x';
  }

  const out = {};
  for (const [inst] of ROWS) if (rows[inst].some((c) => c !== '-')) out[inst] = rows[inst].join('');
  return out;
}

function generateFill(song, section, rand = Math.random) {
  const existing = new Set(section.fills.map((f) => JSON.stringify(f)));
  let fill = randomFill(song, section, rand);
  for (let tries = 0; tries < 10 && existing.has(JSON.stringify(fill)); tries++) fill = randomFill(song, section, rand); // que no repita uno que ya está
  return fill;
}

function renderEditor() {
  const song = edSong();
  if (!song) return show('setlist');
  ed.section = Math.min(ed.section, song.sections.length - 1);
  const section = song.sections[ed.section];
  if (ed.pattern !== 'main' && ed.pattern >= section.fills.length) ed.pattern = 'main';
  const pattern = edPattern(song);
  const steps = song.beats * song.stepsPerBeat;

  const grid = ROWS.map(([inst, label]) => {
    const row = pattern[inst] || '-'.repeat(steps);
    const cells = [...row].map((v, i) =>
      `<td class="${i && i % song.stepsPerBeat === 0 ? 'beat' : ''}"><button class="cell" data-inst="${inst}" data-step="${i}" data-v="${v}" aria-label="${label}, paso ${i + 1}"></button></td>`).join('');
    return `<tr><th>${label}</th>${cells}</tr>`;
  }).join('');
  // Cabecera con el número de cada tiempo, para orientarse en compases largos.
  const numbers = Array.from({ length: steps }, (_, i) =>
    `<td class="${i && i % song.stepsPerBeat === 0 ? 'beat' : ''}">${i % song.stepsPerBeat === 0 ? i / song.stepsPerBeat + 1 : ''}</td>`).join('');

  $('#view-editor').innerHTML = `
    <div class="ed-head">
      <button data-ed="back">← Setlist</button>
      <h2>${esc(song.name)}</h2>
      <button data-act="start_stop" class="primary">Inicio / final</button>
      <button data-act="fill">Fill</button>
    </div>
    <div class="ed-opts">
      <label>Tiempos por compás <input data-opt="beats" type="number" min="1" max="12" step="1" value="${song.beats}"></label>
      <label>Subdivisión
        <select data-opt="stepsPerBeat">
          ${[[2, 'Corcheas'], [3, 'Tresillos (12/8)'], [4, 'Semicorcheas']].map(([v, t]) => `<option value="${v}" ${v === song.stepsPerBeat ? 'selected' : ''}>${t}</option>`).join('')}
        </select>
      </label>
      <label>Swing <input data-opt="swing" type="range" min="0" max="0.5" step="0.05" value="${song.swing}"></label>
      <label class="check"><input data-opt="countIn" type="checkbox" ${song.countIn ? 'checked' : ''}> Cuenta de entrada</label>
    </div>

    <div class="tabs">
      ${song.sections.map((s, i) => `<button data-ed="section" data-i="${i}" class="${i === ed.section ? 'on' : ''}">${esc(s.name || 'Sección ' + (i + 1))}</button>`).join('')}
      <button data-ed="add-section">+ sección</button>
    </div>
    <div class="row wrap" style="margin-bottom:.8rem">
      <input data-opt="sectionName" type="text" value="${esc(section.name)}" aria-label="Nombre de la sección" maxlength="30" style="flex:1 1 11rem">
      <select data-opt="autoFill" aria-label="Fill automático" title="Mete un fill solo al final de cada N compases de esta sección; si la sección no tiene fills, solo el plato">
        ${[0, 2, 4, 8, 12, 16].concat([0, 2, 4, 8, 12, 16].includes(section.autoFill || 0) ? [] : [section.autoFill]).map((n) => `<option value="${n}" ${n === (section.autoFill || 0) ? 'selected' : ''}>${n ? `Fill auto: cada ${n} compases` : 'Fill auto: no'}</option>`).join('')}
      </select>
      <label class="auto-next" title="Al cumplir esos compases pasa sola a la sección siguiente, con su fill de transición. Vacío: solo cambia cuando tú lo pidas.">
        Siguiente sección tras
        <input data-opt="autoNext" type="number" min="0" max="256" step="1" inputmode="numeric" placeholder="—" value="${section.autoNext || ''}" aria-label="Compases antes de pasar a la sección siguiente">
        compases
      </label>
      <span class="sec-tools">
        <button data-ed="move-left" ${ed.section === 0 ? 'disabled' : ''} aria-label="Mover la sección antes" title="Mover antes">◀</button>
        <button data-ed="move-right" ${ed.section === song.sections.length - 1 ? 'disabled' : ''} aria-label="Mover la sección después" title="Mover después">▶</button>
        <button data-ed="dup-section">Duplicar</button>
        <button data-ed="del-section" class="danger" ${song.sections.length === 1 ? 'disabled' : ''}>Borrar</button>
      </span>
    </div>

    <div class="tabs">
      <button data-ed="pattern" data-i="main" class="${ed.pattern === 'main' ? 'on' : ''}">Ritmo</button>
      ${section.fills.map((_, i) => `<button data-ed="pattern" data-i="${i}" class="${ed.pattern === i ? 'on' : ''}">Fill ${i + 1}</button>`).join('')}
      <button data-ed="add-fill">+ fill</button>
      ${ed.pattern !== 'main' ? '<button data-ed="del-fill" class="danger">Borrar fill</button>' : ''}
    </div>
    <div class="grid-wrap"><table class="grid" style="--steps:${steps};--beats:${song.beats}"><tr class="beat-nums"><th></th>${numbers}</tr>${grid}</table></div>
    <div class="legend muted">
      <span><i class="cell" data-v="."></i> suave</span><span><i class="cell" data-v="x"></i> normal</span><span><i class="cell" data-v="X"></i> acento</span>
      <span>Toca una casilla para cambiarla; con clic derecho se vacía. Las secciones se reordenan arrastrando su pestaña.</span>
    </div>
    <p class="muted">${ed.pattern === 'main'
      ? (section.fills.length ? '' : 'Esta sección no tiene fills: al pedir uno, el ritmo sigue igual y solo suena el plato en el compás siguiente. Con «Fill auto» eso da un plato cada N compases. Para tener redoble, añade uno con «+ fill».')
      : 'Un fill se escribe como un compás entero, pero al pisar el botón solo suena su final: normalmente la segunda mitad del compás, o el compás entero si pisas dos veces.'}</p>`;
}

/** Cambia una casilla de la rejilla al valor `v` ('-' la vacía). */
function setCell(song, cell, v) {
  if (cell.dataset.v === v) return;
  const pattern = edPattern(song);
  const steps = song.beats * song.stepsPerBeat;
  const row = [...(pattern[cell.dataset.inst] || '-'.repeat(steps))];
  row[+cell.dataset.step] = v;
  if (row.some((c) => c !== '-')) pattern[cell.dataset.inst] = row.join('');
  else delete pattern[cell.dataset.inst];
  cell.dataset.v = v;
  commit();
}

// Clic derecho (o pulsación larga en pantallas táctiles): vacía la casilla directamente.
$('#view-editor').addEventListener('contextmenu', (e) => {
  const cell = e.target.closest('.cell[data-inst]');
  const song = edSong();
  if (!cell || !song) return;
  e.preventDefault();
  setCell(song, cell, '-');
});

// Las pestañas de sección se pueden arrastrar para reordenarlas.
sortable($('#view-editor'), '[data-ed="section"]', '[data-ed="section"]', false, (from, to) => {
  const song = edSong();
  if (!song) return;
  const before = [...song.sections];
  const selected = before[ed.section];
  song.sections.splice(to, 0, song.sections.splice(from, 1)[0]);
  const map = {};
  before.forEach((s, i) => (map[i] = song.sections.indexOf(s)));
  ed.section = song.sections.indexOf(selected);
  commit({ songId: song.id, map }); // lo que suena no cambia
  renderEditor();
});

$('#view-editor').addEventListener('click', (e) => {
  const song = edSong();
  if (!song) return;
  const cell = e.target.closest('.cell[data-inst]');
  if (cell) return setCell(song, cell, CYCLE[cell.dataset.v]);
  const b = e.target.closest('[data-ed]');
  if (!b) return;
  const section = song.sections[ed.section];
  switch (b.dataset.ed) {
    case 'back': return show('setlist');
    case 'section':
      ed.section = +b.dataset.i;
      ed.pattern = 'main';
      cmd('select_section', ed.section);
      break;
    case 'add-section': // vacía; para partir de una existente está «Duplicar»
      song.sections.push({ name: 'Sección ' + (song.sections.length + 1), autoFill: 0, autoNext: 0, main: {}, fills: [] });
      ed.section = song.sections.length - 1;
      ed.pattern = 'main';
      commit();
      cmd('select_section', ed.section);
      break;
    case 'dup-section': {
      // La copia va justo detrás; las secciones siguientes se desplazan un puesto.
      const copy = { name: (section.name || 'Sección') + ' (copia)', autoFill: section.autoFill || 0, autoNext: section.autoNext || 0, main: { ...section.main }, fills: section.fills.map((f) => ({ ...f })) };
      song.sections.splice(ed.section + 1, 0, copy);
      const map = {};
      for (let i = ed.section + 1; i < song.sections.length - 1; i++) map[i] = i + 1;
      ed.section += 1;
      ed.pattern = 'main';
      commit({ songId: song.id, map });
      cmd('select_section', ed.section);
      break;
    }
    case 'move-left':
    case 'move-right': {
      const to = ed.section + (b.dataset.ed === 'move-left' ? -1 : 1);
      if (to < 0 || to >= song.sections.length) return;
      [song.sections[ed.section], song.sections[to]] = [song.sections[to], song.sections[ed.section]];
      commit({ songId: song.id, map: { [ed.section]: to, [to]: ed.section } }); // lo que suena no cambia
      ed.section = to;
      break;
    }
    case 'del-section':
      askConfirm(`¿Borrar la sección «${section.name}»?`, 'Borrar').then((yes) => {
        const at = song.sections.indexOf(section);
        if (!yes || at < 0 || song.sections.length < 2) return;
        song.sections.splice(at, 1);
        if (ed.id === song.id) {
          if (ed.section >= at) ed.section = Math.max(0, ed.section - 1);
          ed.pattern = 'main';
        }
        commit();
        if (view === 'editor') renderEditor();
      });
      return;
    case 'pattern': ed.pattern = b.dataset.i === 'main' ? 'main' : +b.dataset.i; break;
    case 'add-fill':
      section.fills.push(generateFill(song, section)); // ya trae un redoble; se retoca a mano si hace falta
      ed.pattern = section.fills.length - 1;
      commit();
      break;
    case 'del-fill':
      section.fills.splice(ed.pattern, 1);
      ed.pattern = 'main';
      commit();
      break;
  }
  renderEditor();
});

$('#view-editor').addEventListener('input', (e) => {
  const song = edSong();
  const opt = e.target.dataset.opt;
  if (!song || !opt) return;
  if (opt === 'sectionName') {
    song.sections[ed.section].name = e.target.value;
    $$('#view-editor [data-ed="section"]')[ed.section].textContent = e.target.value || 'Sección ' + (ed.section + 1);
  } else if (opt === 'swing') song.swing = +e.target.value;
  else if (opt === 'countIn') song.countIn = e.target.checked;
  else return; // tiempos y subdivisión se aplican en 'change', cuando el valor ya es definitivo
  commit();
  renderLive();
});

$('#view-editor').addEventListener('change', (e) => {
  const song = edSong();
  const opt = e.target.dataset.opt;
  if (song && opt === 'autoNext') {
    const bars = clampInt(e.target.value, 0, 256, 0); // vacío o 0 = cambio manual
    song.sections[ed.section].autoNext = bars;
    e.target.value = bars || '';
    return commit();
  }
  if (song && opt === 'autoFill') {
    song.sections[ed.section].autoFill = clampInt(e.target.value, 0, 64, 0);
    return commit();
  }
  if (!song || (opt !== 'beats' && opt !== 'stepsPerBeat')) return;
  song[opt] = clampInt(e.target.value, 1, 12, song[opt]);
  Object.assign(song, normalizeSong(song)); // reajusta la longitud de todas las filas
  commit();
  renderEditor();
  renderLive();
});

// ---------------------------------------------------------- sonidos propios
// Los archivos originales se guardan en IndexedDB (son demasiado grandes para
// localStorage) y se decodifican al activar el audio.
const customNames = {}; // instrumento -> nombre del archivo cargado
let kitTarget = null;

function samplesDb(mode, run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('drumpedal', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('samples');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('samples', mode);
      const req = run(tx.objectStore('samples'));
      tx.oncomplete = () => resolve(req && req.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    };
  });
}

/** Decodifica un archivo de audio y lo manda al motor ya recortado y normalizado. */
async function applySample(inst, data) {
  const audio = await ctx.decodeAudioData(data.slice(0)); // el navegador lo convierte a la frecuencia de la tarjeta
  const stereo = audio.numberOfChannels > 1;
  let l = audio.getChannelData(0), r = stereo ? audio.getChannelData(1) : null;
  let peak = 0;
  for (let i = 0; i < l.length; i++) peak = Math.max(peak, Math.abs(l[i]), r ? Math.abs(r[i]) : 0);
  if (!peak) throw new Error('el archivo está en silencio');
  // Quita el silencio inicial para que el golpe caiga a tiempo.
  let start = 0;
  while (start < l.length && Math.abs(l[start]) < peak * 0.01 && (!r || Math.abs(r[start]) < peak * 0.01)) start++;
  const end = Math.min(l.length, start + Math.floor(MAX_SAMPLE_SECONDS * audio.sampleRate));
  const fade = Math.min(end - start, Math.floor(0.005 * audio.sampleRate));
  const cut = (ch) => {
    const out = ch.slice(start, end);
    for (let i = 0; i < out.length; i++) out[i] *= Math.min(1, (out.length - 1 - i) / fade) / peak;
    return out;
  };
  l = cut(l);
  r = r && cut(r);
  node.port.postMessage({ type: 'sample', inst, l, r }, r ? [l.buffer, r.buffer] : [l.buffer]);
}

async function restoreSamples() {
  try {
    const saved = (await samplesDb('readonly', (s) => s.getAll())) || [];
    for (const item of saved) {
      try {
        await applySample(item.inst, item.data);
        customNames[item.inst] = item.name;
      } catch (_) { /* archivo guardado ilegible: se queda el sintetizado */ }
    }
  } catch (_) { /* sin IndexedDB: solo sonidos sintetizados */ }
  renderKit();
}

function renderKit() {
  $('#kit').innerHTML = KIT.map(([inst, label]) => {
    const name = customNames[inst];
    const level = store.levels[inst] == null ? 1 : store.levels[inst];
    return `<li data-inst="${inst}">
      <span>${label}</span>
      <input type="range" min="0" max="1.5" step="0.05" value="${level}" aria-label="Volumen de ${label}">
      <span class="btns">
        <button data-kit="play" ${node ? '' : 'disabled'}>Probar</button>
        <button data-kit="load" ${node ? '' : 'disabled'}>Cargar</button>
        <button data-kit="reset" ${name ? '' : 'disabled'} aria-label="Volver al sonido sintetizado de ${label}">Quitar</button>
      </span>
      <span class="src muted ${name ? 'custom' : ''}" title="${esc(name || '')}">${name ? esc(name) : 'Sintetizado'}</span>
    </li>`;
  }).join('');
  $('#kit-import').disabled = !node;
  $('#kit-export').disabled = !Object.keys(customNames).length;
}

$('#kit').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-kit]');
  if (!b) return;
  const inst = b.closest('li').dataset.inst;
  if (b.dataset.kit === 'play') cmd('audition', inst);
  else if (b.dataset.kit === 'load') {
    kitTarget = inst;
    $('#kit-file').click();
  } else if (b.dataset.kit === 'reset') {
    await resetSample(inst);
    renderKit();
  }
});

$('#kit').addEventListener('input', (e) => {
  if (e.target.type !== 'range') return;
  store.levels[e.target.closest('li').dataset.inst] = +e.target.value;
  post({ type: 'levels', levels: store.levels });
  save();
});

$('#kit-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  const inst = kitTarget;
  e.target.value = '';
  if (!file || !inst || !node) return;
  try {
    if (file.size > 20 * 1024 * 1024) throw new Error('el archivo pesa más de 20 MB');
    const data = await file.arrayBuffer();
    await applySample(inst, data);
    customNames[inst] = file.name;
    renderKit();
    cmd('audition', inst);
    try {
      await saveSample(inst, file.name, data);
    } catch (_) {
      notify('El sonido funciona ahora, pero no se ha podido guardar en el navegador: tendrás que cargarlo otra vez la próxima vez.');
    }
  } catch (err) {
    notify(`No se pudo cargar «${file.name}»: ${err.message || 'formato de audio no reconocido'}`);
  }
});

// ------------------------------------------------------- kit en un archivo
// Un kit es un ZIP normal con los archivos de audio originales (bd.wav, sn.mp3…) y un
// kit.json con sus nombres y volúmenes. También vale un ZIP hecho a mano con esos nombres.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Crea un ZIP sin comprimir (el audio apenas se comprime) con [{name, data: Uint8Array}]. */
function zipFiles(files) {
  const encoder = new TextEncoder();
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [], central = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(file.name);
    const crc = crc32(file.data), size = file.data.length;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // nombres en UTF-8
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, size, true);
    local.setUint32(22, size, true);
    local.setUint16(26, name.length, true);
    parts.push(local.buffer, name, file.data);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint16(6, 20, true);
    entry.setUint16(8, 0x0800, true);
    entry.setUint16(12, time, true);
    entry.setUint16(14, date, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, size, true);
    entry.setUint32(24, size, true);
    entry.setUint16(28, name.length, true);
    entry.setUint32(42, offset, true);
    central.push(entry.buffer, name);
    offset += 30 + name.length + size;
  }
  const centralSize = central.reduce((n, part) => n + part.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

/** Lee un ZIP (sin comprimir o con la compresión normal) y devuelve [{name, data: Uint8Array}]. */
async function unzipFiles(buffer) {
  const view = new DataView(buffer), bytes = new Uint8Array(buffer);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error('no es un archivo ZIP');
  const count = view.getUint16(end + 10, true);
  let p = view.getUint32(end + 16, true);
  const files = [];
  for (let n = 0; n < count; n++) {
    if (p + 46 > bytes.length || view.getUint32(p, true) !== 0x02014b50) throw new Error('el ZIP está dañado');
    const method = view.getUint16(p + 10, true), size = view.getUint32(p + 20, true), local = view.getUint32(p + 42, true);
    const nameLen = view.getUint16(p + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
    if (name.endsWith('/')) continue; // carpeta
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = bytes.subarray(start, start + size);
    let data;
    if (method === 0) data = raw.slice();
    else if (method === 8) {
      if (!window.DecompressionStream) throw new Error('este navegador no sabe descomprimir el ZIP; créalo sin compresión');
      const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      data = new Uint8Array(await new Response(stream).arrayBuffer());
    } else throw new Error('el ZIP usa una compresión no soportada');
    files.push({ name, data });
  }
  return files;
}

async function saveSample(inst, name, data) {
  await samplesDb('readwrite', (s) => s.put({ inst, name, data }, inst));
}

async function resetSample(inst) {
  post({ type: 'sample', inst, l: null });
  delete customNames[inst];
  try {
    await samplesDb('readwrite', (s) => s.delete(inst));
  } catch (_) { /* nada que borrar */ }
}

async function exportKit() {
  const saved = ((await samplesDb('readonly', (s) => s.getAll())) || []).filter((item) => KIT.some(([inst]) => inst === item.inst));
  if (!saved.length) return notify('Todavía no has cargado ningún sonido propio.');
  const sounds = {};
  const files = saved.map((item) => {
    const ext = (/\.[a-z0-9]{1,5}$/i.exec(item.name) || ['.wav'])[0].toLowerCase();
    sounds[item.inst] = { file: item.inst + ext, name: item.name };
    return { name: item.inst + ext, data: new Uint8Array(item.data) };
  });
  const manifest = { app: 'drumpedal-kit', version: 1, sounds, levels: store.levels };
  files.push({ name: 'kit.json', data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(zipFiles(files));
  a.download = 'drumpedal-kit.zip';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Carga un kit completo: los instrumentos que trae sustituyen a los actuales y el resto
 *  vuelve al sonido sintetizado, para que el kit suene igual en cualquier dispositivo. */
async function importKit(file) {
  const entries = (await unzipFiles(await file.arrayBuffer())).filter((f) => !f.name.startsWith('__MACOSX/'));
  const base = (name) => name.split('/').pop();
  let manifest = null;
  const manifestFile = entries.find((f) => base(f.name).toLowerCase() === 'kit.json');
  if (manifestFile) {
    try {
      manifest = JSON.parse(new TextDecoder().decode(manifestFile.data));
    } catch (_) { /* kit.json ilegible: se emparejan los archivos por su nombre */ }
  }
  const found = {};
  for (const [inst] of KIT) {
    const listed = manifest && manifest.sounds && manifest.sounds[inst];
    const entry = listed
      ? entries.find((f) => base(f.name) === listed.file)
      : entries.find((f) => base(f.name).toLowerCase().replace(/\.[^.]*$/, '') === inst && !base(f.name).startsWith('.'));
    if (entry) found[inst] = { data: entry.data, name: (listed && listed.name) || base(entry.name) };
  }
  if (!Object.keys(found).length) throw new Error('no contiene sonidos reconocibles (bd.wav, sn.wav, hh.wav…)');
  if (Object.keys(customNames).length && !(await askConfirm(`¿Sustituir los sonidos actuales por los de «${file.name}»?`, 'Sustituir'))) return;

  const failed = [];
  for (const [inst, label] of KIT) {
    const sound = found[inst];
    if (!sound) {
      await resetSample(inst);
      continue;
    }
    try {
      const data = sound.data.buffer.slice(sound.data.byteOffset, sound.data.byteOffset + sound.data.byteLength);
      await applySample(inst, data);
      customNames[inst] = sound.name;
      await saveSample(inst, sound.name, data).catch(() => {});
    } catch (_) {
      failed.push(label);
      await resetSample(inst);
    }
  }
  if (manifest && manifest.levels && typeof manifest.levels === 'object') {
    store.levels = {};
    for (const [inst] of KIT) {
      const level = +manifest.levels[inst];
      if (Number.isFinite(level)) store.levels[inst] = Math.min(1.5, Math.max(0, level));
    }
    post({ type: 'levels', levels: store.levels });
    save();
  }
  renderKit();
  if (failed.length) notify('No se pudieron leer estos sonidos del kit y se han dejado sintetizados: ' + failed.join(', ') + '.');
}

$('#kit-export').addEventListener('click', () => exportKit().catch((err) => notify('No se pudo descargar el kit: ' + err.message)));
$('#kit-import').addEventListener('click', () => $('#kit-zip').click());
$('#kit-zip').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file || !node) return;
  try {
    if (file.size > 150 * 1024 * 1024) throw new Error('el archivo pesa más de 150 MB');
    await importKit(file);
  } catch (err) {
    notify(`No se pudo cargar el kit «${file.name}»: ${err.message}`);
  }
});

// -------------------------------------------------------------------- MIDI
const midi = { state: 'idle', inputs: [], learning: null, last: '' };

function midiKey(data) {
  const type = data[0] & 0xf0;
  if (type === 0x90) return [`note:${data[1]}`, data[2] > 0];
  if (type === 0x80) return [`note:${data[1]}`, false];
  if (type === 0xb0) return [`cc:${data[1]}`, data[2] > 0];
  if (type === 0xc0) return [`pc:${data[1]}`, true];
  return null;
}

function onMidi(e) {
  const key = midiKey(e.data);
  if (!key) return;
  const [name, pressed] = key;
  midi.last = `${name} ${pressed ? 'pulsado' : 'soltado'}`;
  if (midi.learning && pressed) {
    store.midiMap[name] = midi.learning; // una señal solo puede hacer una cosa; una acción admite varias señales
    midi.learning = null;
    save();
  } else {
    const action = store.midiMap[name];
    // Con el audio aún en pausa no se acumulan órdenes del pedal: sonarían todas de golpe al activarlo.
    if (action && ACTIONS[action] && ctx && ctx.state === 'running') {
      if (pressed) {
        press(action);
        flash(action);
        if (name.startsWith('pc:')) release(action); // un cambio de programa no avisa al soltar
      } else release(action);
    }
  }
  if (view === 'settings') renderSettings();
}

async function initMidi() {
  if (!navigator.requestMIDIAccess) {
    midi.state = 'unsupported';
    return renderSettings();
  }
  try {
    const access = await navigator.requestMIDIAccess();
    const hook = () => {
      midi.inputs = [];
      for (const input of access.inputs.values()) {
        input.onmidimessage = onMidi;
        if (input.state !== 'disconnected') midi.inputs.push(input.name || 'Dispositivo MIDI');
      }
      renderSettings();
    };
    access.onstatechange = hook;
    midi.state = 'ok';
    hook();
  } catch (_) {
    midi.state = 'denied';
    renderSettings();
  }
}

function renderSettings() {
  $('#midi-status').textContent = {
    idle: 'Buscando controladores…',
    unsupported: 'Este navegador no soporta Web MIDI. Usa Chrome, Edge o Firefox (en iPhone y iPad no está disponible).',
    denied: 'El navegador ha denegado el permiso de MIDI. Actívalo en los permisos del sitio y recarga la página.',
    ok: midi.inputs.length ? 'Conectado: ' + midi.inputs.join(', ') : 'No hay ningún controlador conectado. Conéctalo (o emparéjalo por Bluetooth en el sistema) y aparecerá aquí.',
  }[midi.state];
  $('#midi-map').innerHTML = Object.entries(ACTIONS).map(([action, label]) => {
    const keys = Object.keys(store.midiMap).filter((k) => store.midiMap[k] === action);
    const learning = midi.learning === action;
    return `<tr>
      <td>${label}</td>
      <td>${keys.map((k) => `<span class="chip">${esc(k)}</span>`).join('') || '<span class="muted">—</span>'}</td>
      <td><button data-learn="${action}" class="${learning ? 'learning' : ''}" ${midi.state === 'ok' ? '' : 'disabled'}>${learning ? 'Pisa el botón…' : 'Aprender'}</button>
          <button data-clear="${action}" ${keys.length ? '' : 'disabled'} aria-label="Quitar asignación de ${label}">Quitar</button></td>
    </tr>`;
  }).join('');
  $('#midi-last').textContent = midi.last ? 'Última señal recibida: ' + midi.last : '';
  renderKit();
  $('#set-master').value = store.master;
  $('#set-humanize').value = store.humanize;
  $('#set-fill').value = store.fillLength === 'beat' ? 'beat' : 'half';
  renderLatency();
}

$('#midi-map').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.learn) midi.learning = midi.learning === b.dataset.learn ? null : b.dataset.learn;
  if (b.dataset.clear) {
    for (const k of Object.keys(store.midiMap)) if (store.midiMap[k] === b.dataset.clear) delete store.midiMap[k];
    save();
  }
  renderSettings();
});

$('#set-master').addEventListener('input', (e) => {
  store.master = +e.target.value;
  if (gain) gain.gain.value = store.master;
  save();
});
/** Retraso entre que el motor genera el sonido y que sale por el altavoz, según el navegador. */
function renderLatency() {
  const el = $('#latency');
  if (!ctx || ctx.state !== 'running') return void (el.textContent = 'Retraso del audio: se mide cuando el sonido está activo.');
  const buffer = (ctx.baseLatency || 0) * 1000, output = (ctx.outputLatency || 0) * 1000;
  const total = Math.round(buffer + output + 3); // +3 ms: lo que tarda la orden en llegar al motor
  let text = `Retraso del audio: unos ${total} ms (búfer ${Math.round(buffer)} ms`;
  text += ctx.outputLatency == null ? '; este navegador no informa del retraso del dispositivo).' : ` + dispositivo de salida ${Math.round(output)} ms).`;
  if (total > 40) text += ' Es bastante: lo pone el sistema de sonido o el dispositivo (los auriculares y altavoces Bluetooth son lo peor), no la web.';
  el.textContent = text;
}
setInterval(() => view === 'settings' && renderLatency(), 1000);

$('#set-fill').addEventListener('change', (e) => {
  store.fillLength = e.target.value === 'beat' ? 'beat' : 'half';
  post({ type: 'config', fillLength: store.fillLength });
  save();
});
$('#set-humanize').addEventListener('input', (e) => {
  store.humanize = +e.target.value;
  post({ type: 'config', humanize: store.humanize });
  save();
});

// ------------------------------------------------------------------ inicio
initAudio();
initMidi();
renderLive();
renderSettings();
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
window.drumpedal = { store, midi, onMidi, get status() { return status; }, get ctx() { return ctx; }, get gain() { return gain; } }; // para depurar desde la consola
