'use strict';
// Tests del secuenciador. Ejecutar con:  node --test web/test/
const test = require('node:test');
const assert = require('node:assert/strict');
const { DrumEngine, INSTRUMENTS, buildKit, STOPPED, PLAYING, ENDING } = require('../engine.js');
const { PRESETS } = require('../presets.js');

const SR = 44100;
const songs = (countIn = false) => PRESETS.map((s, i) => ({ ...s, id: 'p' + i, countIn }));

function make(countIn = false) {
  const e = new DrumEngine(SR, songs(countIn));
  e.humanize = 0;
  e.fillLength = 'beat'; // la mayoría de tests comprueban el fill corto (último tiempo)
  e.log = [];
  e.onTrigger = (bar, step, inst) => e.log.push([bar, step, inst]);
  return e;
}

/** Avanza exactamente n pasos del secuenciador; devuelve las muestras generadas. */
function runSteps(e, n) {
  const L = new Float32Array(64), R = new Float32Array(64);
  let frames = 0, peak = 0;
  for (let k = 0; k < n; k++) {
    const target = e.step;
    for (;;) {
      e.render(L, R);
      frames += 64;
      for (const v of L) peak = Math.max(peak, Math.abs(v));
      if (e.state === STOPPED || (e.step !== target && e.next >= 1)) break;
    }
  }
  return { frames, peak };
}

const hits = (e, bar, inst) => e.log.filter(([b, , i]) => b === bar && i === inst).map(([, s]) => s);

test('kit completo y sin valores raros', () => {
  const kit = buildKit(SR);
  assert.deepEqual(Object.keys(kit).sort(), Object.keys(INSTRUMENTS).sort());
  for (const { l, r } of Object.values(kit)) {
    assert.equal(l.length, r.length);
    assert.ok(l.every(Number.isFinite) && r.every(Number.isFinite));
    assert.ok(Math.max(...l.map(Math.abs)) > 0.05);
  }
});

test('ritmo base y duración de los pasos', () => {
  const e = make();
  e.send('start_stop');
  const { frames, peak } = runSteps(e, 32);
  assert.deepEqual(hits(e, 1, 'bd'), [0, 8, 10]);
  assert.deepEqual(hits(e, 1, 'sn'), [4, 12]);
  assert.deepEqual(hits(e, 2, 'cr'), []);
  // runSteps para justo al sonar el paso 32: han pasado 31 semicorcheas a 108 BPM
  assert.ok(Math.abs(frames - (31 * SR * 60) / 108 / 4) < 200);
  assert.ok(peak > 0.1 && peak <= 1);
});

test('fill en el último tiempo y plato en el 1', () => {
  const e = make();
  e.send('start_stop');
  runSteps(e, 6);
  e.send('fill');
  runSteps(e, 26);
  assert.deepEqual(hits(e, 1, 'sn'), [4]);
  assert.deepEqual(hits(e, 1, 't1'), [12, 13]);
  assert.deepEqual(hits(e, 1, 't2'), [14, 15]);
  assert.deepEqual(hits(e, 1, 'hh'), [0, 2, 4, 6, 8, 10]);
  assert.deepEqual(hits(e, 2, 'cr'), [0]);
  assert.deepEqual(hits(e, 2, 'sn'), [4, 12]);
  assert.deepEqual(hits(e, 2, 't1'), []);
});

test('doble pulsación = medio compás, y los fills se alternan', () => {
  const e = make();
  e.send('start_stop');
  runSteps(e, 2);
  e.send('fill');
  e.send('fill');
  runSteps(e, 16);
  assert.deepEqual(hits(e, 1, 'sn'), [4, 8, 9, 10, 11]);
  runSteps(e, 2);
  e.send('fill');
  runSteps(e, 14);
  assert.deepEqual(hits(e, 2, 'sn'), [4, 12, 13, 14, 15]);
});

test('el cambio de sección cae en la barra de compás', () => {
  const e = make();
  e.send('start_stop');
  runSteps(e, 5);
  e.send('section', 1);
  assert.equal(e.status().pendingSection, 1);
  assert.equal(e.sectionIdx, 0);
  runSteps(e, 27);
  assert.deepEqual(hits(e, 1, 't1'), [12, 13]);
  assert.equal(e.sectionIdx, 1);
  assert.deepEqual(hits(e, 2, 'cr'), [0]);
  assert.ok(hits(e, 2, 'rd').length && !hits(e, 2, 'hh').length);
});

test('final con remate', () => {
  const e = make();
  e.send('start_stop');
  runSteps(e, 20);
  e.send('start_stop');
  assert.equal(e.state, ENDING);
  runSteps(e, 20);
  assert.equal(e.state, STOPPED);
  assert.deepEqual(e.log.slice(-2), [[2, 0, 'cr'], [2, 0, 'bd']]);
  assert.deepEqual(hits(e, 2, 't1'), [12, 13]);
});

test('el break mantiene el compás', () => {
  const e = make();
  e.send('start_stop');
  runSteps(e, 16);
  e.send('mute', true);
  runSteps(e, 16);
  e.send('mute', false);
  runSteps(e, 16);
  assert.equal(e.log.filter(([b]) => b === 2).length, 0);
  assert.deepEqual(hits(e, 3, 'bd'), [0, 8, 10]);
  assert.equal(e.bar, 3);
});

test('claqueta, cambio de canción y 12/8', () => {
  const e = make(true);
  e.send('song', 2);
  assert.equal(e.song.name, 'Blues shuffle');
  assert.equal(e.tempo, 92);
  e.send('start_stop');
  runSteps(e, 12);
  assert.notEqual(e.state, PLAYING);
  assert.deepEqual(e.log.map(([, s, i]) => [s, i]), [[0, 'st'], [3, 'st'], [6, 'st'], [9, 'st']]);
  runSteps(e, 1);
  assert.equal(e.state, PLAYING);
  assert.equal(e.bar, 1);
  // cambio de canción en marcha: entra en el compás siguiente con su tempo
  e.send('select_song', 0);
  runSteps(e, 12);
  assert.equal(e.song.name, 'Rock');
  assert.equal(e.tempo, 108);
});

test('BPM siempre enteros y dentro de límites', () => {
  const e = make();
  e.send('tempo', 999);
  assert.equal(e.tempo, 400);
  e.send('tempo', 1);
  assert.equal(e.tempo, 30);
  e.send('tempo', 117.6);
  assert.equal(e.tempo, 118);
  e.send('tempo_nudge', -1);
  assert.equal(e.tempo, 117);
});

test('editar el setlist en marcha no interrumpe la canción actual', () => {
  const e = make();
  e.send('select_song', 1);
  e.send('start_stop');
  runSteps(e, 8);
  const list = songs();
  const reordered = [list[3], list[1], list[0], list[2]];
  reordered[1] = { ...reordered[1], tempo: 101 };
  e.setSongs(reordered);
  assert.equal(e.state, PLAYING);
  assert.equal(e.song.name, 'Funk');
  assert.equal(e.songIdx, 1);
  assert.equal(e.tempo, 101);
  e.setSongs([list[0]]); // la canción actual desaparece: se para
  assert.equal(e.state, STOPPED);
  assert.equal(e.song.name, 'Rock');
  e.setSongs([]);
  e.send('start_stop');
  e.render(new Float32Array(64), new Float32Array(64));
  assert.equal(e.state, STOPPED);
});

test('el charles cerrado corta al abierto', () => {
  const e = make();
  e.trigger('oh', 1);
  e.render(new Float32Array(64), new Float32Array(64));
  e.trigger('hh', 1);
  const L = new Float32Array(1024), R = new Float32Array(1024);
  e.render(L, R);
  assert.deepEqual(e.voices.map((v) => v.inst), ['hh']);
});

test('sonidos propios, volumen por instrumento y vuelta al sintetizado', () => {
  const e = make();
  const render = () => {
    const L = new Float32Array(256), R = new Float32Array(256);
    e.render(L, R);
    e.voices = [];
    return [Math.max(...L.map(Math.abs)), Math.max(...R.map(Math.abs))];
  };
  const ones = new Float32Array(256).fill(1);
  e.setSample('bd', ones, null); // mono: nivel y panorama del bombo (centrado)
  e.send('audition', 'bd');
  let [l, r] = render();
  assert.ok(Math.abs(l - Math.tanh(0.7)) < 1e-3 && Math.abs(l - r) < 1e-6);
  e.levels = { bd: 0.5 };
  e.send('audition', 'bd');
  [l] = render();
  assert.ok(Math.abs(l - Math.tanh(0.35)) < 1e-3);
  e.levels = {};
  e.setSample('hh', ones, new Float32Array(256)); // estéreo: no se panoramiza
  e.send('audition', 'hh');
  [l, r] = render();
  assert.ok(l > 0.2 && r === 0);
  e.setSample('bd', null);
  assert.equal(e.kit.bd, e.synthKit.bd);
  e.setSample('zz', ones, null); // instrumento inexistente: se ignora
  assert.equal(e.kit.zz, undefined);
});

test('fill automático cada N compases, contando desde el inicio de la sección', () => {
  const list = songs();
  list[0] = { ...list[0], autoFill: 4 };
  const e = new DrumEngine(SR, list);
  e.humanize = 0;
  e.fillLength = 'beat';
  e.log = [];
  e.onTrigger = (bar, step, inst) => e.log.push([bar, step, inst]);
  const fillBars = () => [...new Set(e.log.filter(([, s, i]) => s >= 12 && /^t[123]$/.test(i)).map(([b]) => b))];
  e.send('start_stop');
  runSteps(e, 16 * 5 + 1);
  assert.deepEqual(fillBars(), [4]);
  assert.deepEqual(hits(e, 4, 't1'), [12, 13]); // solo el último tiempo
  assert.deepEqual(hits(e, 5, 'cr'), [0]);
  assert.deepEqual(hits(e, 3, 'sn'), [4, 12]);
  // cambio de sección pedido en el compás 7: entra en el 8 y la cuenta empieza de nuevo
  runSteps(e, 16 + 4);
  e.send('section', 1);
  runSteps(e, 16 * 5);
  assert.equal(e.sectionIdx, 1);
  assert.deepEqual(hits(e, 8, 'cr'), [0]);
  assert.deepEqual(hits(e, 8, 'sn'), [4, 12]); // el compás 8 ya no lleva fill automático
  assert.deepEqual(hits(e, 10, 'sn'), [4, 12]);
  assert.deepEqual(hits(e, 11, 'sn'), [4, 12, 13, 14, 15]); // 4º compás del estribillo
  assert.deepEqual(hits(e, 12, 'cr'), [0]);
  // por defecto está desactivado
  assert.equal(new DrumEngine(SR, songs()).song.sections[0].autoFill, 0);
});

test('reordenar secciones en marcha no cambia la que suena', () => {
  const list = songs();
  const e = new DrumEngine(SR, list);
  e.send('start_stop');
  runSteps(e, 4);
  const [a, b] = list[0].sections;
  list[0] = { ...list[0], sections: [b, a] };
  e.setSongs(list);
  e.remapSections('p0', { 0: 1, 1: 0 });
  assert.equal(e.song.sections[e.sectionIdx].name, 'Estrofa');
  assert.equal(e.sectionIdx, 1);
  e.remapSections('otra', { 0: 1, 1: 0 }); // otra canción: no afecta
  assert.equal(e.sectionIdx, 1);
});

test('por defecto el fill empieza a mitad de compás; pulsado tarde, empieza al momento', () => {
  const e = new DrumEngine(SR, songs());
  assert.equal(e.fillLength, 'half');
  e.humanize = 0;
  e.log = [];
  e.onTrigger = (bar, step, inst) => e.log.push([bar, step, inst]);
  e.send('start_stop');
  runSteps(e, 3);
  e.send('fill');
  assert.equal(e.fillSteps, 8);
  runSteps(e, 13);
  assert.deepEqual(hits(e, 1, 'sn'), [4, 8, 9, 10, 11]); // fill 1 del Rock desde el tiempo 3
  assert.deepEqual(hits(e, 1, 't1'), [12, 13]);
  assert.deepEqual(hits(e, 1, 'hh'), [0, 2, 4, 6]);
  // segundo compás: se pulsa ya dentro del 4º tiempo -> solo suena lo que queda del fill
  runSteps(e, 13);
  assert.deepEqual(hits(e, 2, 'cr'), [0]);
  e.send('fill');
  runSteps(e, 4);
  assert.deepEqual(hits(e, 2, 'sn'), [4, 12, 13, 14, 15]); // el 12 es del ritmo; 13-15, del fill 2
  assert.deepEqual(hits(e, 2, 'hh'), [0, 2, 4, 6, 8, 10, 12]);
  assert.deepEqual(hits(e, 3, 'cr'), [0]);
  // segunda pulsación: compás entero; transición y final también usan medio compás
  e.send('fill');
  e.send('fill');
  assert.equal(e.fillSteps, 16);
  runSteps(e, 16);
  e.send('section', 1);
  assert.equal(e.fillSteps, 8);
  // con el ajuste corto vuelve a ser el último tiempo
  e.fillLength = 'beat';
  runSteps(e, 16);
  e.send('fill');
  assert.equal(e.fillSteps, 4);
  // 3/4: medio compás y último tiempo coinciden
  const waltz = new DrumEngine(SR, [{ ...songs()[0], beats: 3 }]);
  waltz.send('start_stop');
  runSteps(waltz, 2);
  waltz.send('fill');
  assert.equal(waltz.fillSteps, 4);
});

test('fill mantenido: el redoble se repite hasta soltar y luego vuelve el ritmo', () => {
  const e = make();
  e.send('start_stop');
  runSteps(e, 3);
  e.send('fill'); // la pulsación corta llega primero...
  e.send('fill_hold', true); // ...y al rato, el aviso de que sigue pulsado
  runSteps(e, 13 + 16 + 5); // resto del compás 1, compás 2 entero y 5 pasos del 3
  // compás 1: el redoble (pasos 8-15 del fill 1) empieza al momento, desde el paso 3
  assert.deepEqual(hits(e, 1, 'sn'), [3, 8, 9, 10, 11]);
  assert.deepEqual(hits(e, 1, 't1'), [4, 5, 12, 13]);
  assert.deepEqual(hits(e, 1, 'hh'), [0, 2]);
  // compás 2: redoble en bucle, sin plato en el 1 y sin charles
  assert.deepEqual(hits(e, 2, 'cr'), []);
  assert.deepEqual(hits(e, 2, 'hh'), []);
  assert.deepEqual(hits(e, 2, 'sn'), [0, 1, 2, 3, 8, 9, 10, 11]);
  assert.deepEqual(hits(e, 2, 't2'), [6, 7, 14, 15]);
  assert.equal(e.status().fill, true);
  // se suelta en el compás 3: acaba con el fill normal y en el 4 vuelve el ritmo con plato
  e.send('fill_hold', false);
  runSteps(e, 11 + 16);
  assert.deepEqual(hits(e, 3, 'cr'), []);
  assert.deepEqual(hits(e, 3, 'sn'), [0, 1, 2, 3, 8, 9, 10, 11]);
  assert.deepEqual(hits(e, 3, 't1'), [4, 12, 13]);
  assert.deepEqual(hits(e, 4, 'cr'), [0]);
  assert.deepEqual(hits(e, 4, 'sn'), [4, 12]);
  assert.deepEqual(hits(e, 4, 'hh'), [0, 2, 4, 6, 8, 10, 12, 14]);
  assert.equal(e.fillIdx, 1); // un solo fill gastado, por largo que haya sido
  // parado no hace nada, y parar mientras se mantiene lo suelta
  e.send('fill_hold', true);
  e.send('start_stop');
  assert.equal(e.fillHeld, false);
  runSteps(e, 20);
  assert.equal(e.state, STOPPED);
  e.send('fill_hold', true);
  assert.equal(e.fillHeld, false);
});

test('sección sin fills: no se inventa ninguno, solo el plato en el compás siguiente', () => {
  const list = songs();
  list[0] = { ...list[0], sections: list[0].sections.map((s) => ({ ...s, fills: [] })) };
  const e = new DrumEngine(SR, list);
  e.humanize = 0;
  e.log = [];
  e.onTrigger = (bar, step, inst) => e.log.push([bar, step, inst]);
  const bar = (b) => e.log.filter(([x]) => x === b).map(([, s, i]) => s + i).join(' ');
  e.send('start_stop');
  runSteps(e, 16 + 3);
  e.send('fill');
  runSteps(e, 13 + 16);
  assert.equal(bar(2), bar(1)); // el compás del «fill» suena exactamente como el ritmo
  assert.deepEqual(hits(e, 3, 'cr'), [0]);
  assert.equal(bar(3).replace('0cr ', ''), bar(1));
  // mantenido y cambio de sección: tampoco hay redoble, y el final sigue rematando
  e.send('fill_hold', true);
  runSteps(e, 16);
  e.send('fill_hold', false);
  e.send('section', 1);
  runSteps(e, 16 * 2);
  assert.equal(e.log.filter(([, , i]) => /^t[123]$/.test(i)).length, 0);
  assert.equal(e.sectionIdx, 1);
  e.send('start_stop');
  runSteps(e, 20);
  assert.equal(e.state, STOPPED);
  assert.deepEqual(e.log.slice(-2).map(([, s, i]) => s + i), ['0cr', '0bd']);
});

test('fill auto en una sección sin fills = plato cada N compases', () => {
  const list = songs();
  list[0] = { ...list[0], autoFill: 2, sections: list[0].sections.map((s) => ({ ...s, fills: [] })) };
  const e = new DrumEngine(SR, list);
  e.humanize = 0;
  e.log = [];
  e.onTrigger = (bar, step, inst) => e.log.push([bar, step, inst]);
  e.send('start_stop');
  runSteps(e, 16 * 6 + 1);
  assert.deepEqual(e.log.filter(([, , i]) => i === 'cr').map(([b, s]) => b + ':' + s), ['3:0', '5:0', '7:0']);
  assert.equal(e.log.filter(([, , i]) => /^t[123]$/.test(i)).length, 0);
  assert.deepEqual(hits(e, 2, 'sn'), [4, 12]);
});

test('el fill auto es de cada sección (y los setlists antiguos, por canción, se respetan)', () => {
  const list = songs();
  const [verse, chorus] = list[0].sections;
  list[0] = { ...list[0], sections: [{ ...verse, autoFill: 2 }, { ...chorus, autoFill: 0 }] };
  list[1] = { ...list[1], autoFill: 8 }; // formato antiguo
  const e = new DrumEngine(SR, list);
  assert.deepEqual(e.songs[0].sections.map((s) => s.autoFill), [2, 0]);
  assert.deepEqual(e.songs[1].sections.map((s) => s.autoFill), [8, 8]);
  e.humanize = 0;
  e.fillLength = 'beat';
  e.log = [];
  e.onTrigger = (bar, step, inst) => e.log.push([bar, step, inst]);
  const fillBars = () => [...new Set(e.log.filter(([, s, i]) => s >= 12 && (/^t[123]$/.test(i) || (i === 'sn' && s > 12))).map(([b]) => b))];
  e.send('start_stop');
  runSteps(e, 16 * 4 + 3); // estrofa: fills en los compases 2 y 4
  assert.deepEqual(fillBars(), [2, 4]);
  e.send('section', 1); // fill de transición en el 5; estribillo desde el 6, sin fill auto
  runSteps(e, 13 + 16 * 5);
  assert.deepEqual(fillBars(), [2, 4, 5]);
});

test('cambio automático a la sección siguiente tras N compases', () => {
  const list = songs();
  const [verse, chorus] = list[0].sections;
  list[0] = { ...list[0], sections: [{ ...verse, autoNext: 2 }, { ...chorus, autoNext: 3 }] };
  const e = make();
  e.setSongs(list);
  e.send('start_stop');
  const seen = [];
  for (let i = 0; i < 16 * 9; i++) {
    runSteps(e, 1);
    if (e.posStep === 0) seen.push(`${e.bar}:${e.song.sections[e.sectionIdx].name}`);
  }
  assert.deepEqual(seen, ['1:Estrofa', '2:Estrofa', '3:Estribillo', '4:Estribillo', '5:Estribillo', '6:Estrofa', '7:Estrofa', '8:Estribillo', '9:Estribillo']);
  assert.deepEqual(hits(e, 1, 't1'), []); // el primer compás, entero con el ritmo
  assert.deepEqual(hits(e, 2, 't1'), [12, 13]); // fill de transición en el último compás de la estrofa
  assert.deepEqual(hits(e, 3, 'cr'), [0]);
  assert.equal(e.status().sectionBars, 2);
  // el pedal sigue mandando: se puede adelantar el cambio, y la cuenta empieza de nuevo
  e.send('section', 1); // estamos en el compás 9 (2º del estribillo): vuelve a la estrofa en el 10
  runSteps(e, 16);
  assert.equal(e.song.sections[e.sectionIdx].name, 'Estrofa');
  assert.equal(e.status().sectionBars, 1);
  // con una sola sección no hay a dónde ir
  const solo = new DrumEngine(SR, [{ ...list[0], sections: [{ ...verse, autoNext: 1 }] }]);
  solo.send('start_stop');
  runSteps(solo, 40);
  assert.equal(solo.pendingSection, null);
});

test('tras un fill manual, el automático cuenta desde ahí', () => {
  const list = songs();
  list[0] = { ...list[0], sections: list[0].sections.map((s) => ({ ...s, autoFill: 4 })) };
  const e = make();
  e.setSongs(list);
  const fillBars = () => [...new Set(e.log.filter(([, s, i]) => s >= 12 && (/^t[123]$/.test(i) || (i === 'sn' && s > 12))).map(([b]) => b))];
  e.send('start_stop');
  runSteps(e, 16 + 5);
  e.send('fill'); // fill a mano en el compás 2
  runSteps(e, 11 + 16 * 9);
  // sin el manual habrían sido el 4 y el 8; ahora 2 (manual), 6 y 10
  assert.deepEqual(fillBars(), [2, 6, 10]);
  assert.deepEqual(e.log.filter(([, , i]) => i === 'cr').map(([b]) => b), [3, 7, 11]);
});

test('cancelar: fill, cambio de sección (manual o automático) y final', () => {
  const list = songs();
  const [verse, chorus] = list[0].sections;
  list[0] = { ...list[0], sections: [{ ...verse, autoFill: 2, autoNext: 4 }, chorus] };
  const e = make();
  e.setSongs(list);
  const toms = (bar) => e.log.filter(([b, , i]) => b === bar && /^t[123]$/.test(i)).length;
  const crash = (bar) => hits(e, bar, 'cr').length;
  e.send('start_stop');
  runSteps(e, 3);
  e.send('fill'); // fill manual pedido en el compás 1...
  e.send('cancel'); // ...y cancelado
  runSteps(e, 13 + 3);
  assert.equal(toms(1), 0);
  assert.equal(crash(2), 0);
  assert.deepEqual(hits(e, 1, 'sn'), [4, 12]);
  // compás 2: fill automático (cada 2); se cancela antes de que empiece
  assert.equal(e.status().fill, true);
  e.send('cancel');
  runSteps(e, 13 + 16 + 3); // hasta dentro del compás 4
  assert.equal(toms(2), 0);
  assert.equal(crash(3), 0);
  // compás 4: toca fill automático y, además, la sección quiere pasar al estribillo
  assert.equal(e.status().pendingSection, 1);
  e.send('cancel');
  runSteps(e, 13 + 16 * 3 + 3); // compases 5, 6, 7 y parte del 8
  assert.equal(e.sectionIdx, 0);
  assert.equal(toms(4), 0);
  assert.equal(e.status().sectionBars, 4); // otra vuelta entera: vuelve a pedir el cambio en su 4º compás
  assert.equal(e.status().pendingSection, 1);
  // cambio manual pedido y cancelado: la cuenta de la sección no se reinicia
  e.send('cancel');
  runSteps(e, 16 * 2); // compás 10 (2º de la nueva vuelta)
  e.send('section', 1);
  e.send('cancel');
  assert.equal(e.status().pendingSection, null);
  assert.equal(e.status().sectionBars, 2);
  // final pulsado por error
  e.send('start_stop');
  assert.equal(e.state, ENDING);
  e.send('cancel');
  assert.equal(e.state, PLAYING);
  runSteps(e, 16);
  assert.equal(e.state, PLAYING);
  // fill mantenido
  e.send('fill_hold', true);
  e.send('cancel');
  assert.equal(e.fillHeld, false);
  assert.equal(e.fillSteps, 0);
  // parado no hace nada
  e.send('start_stop');
  runSteps(e, 40);
  e.send('cancel');
  assert.equal(e.state, STOPPED);
});
