'use strict';
/* Ritmos de fábrica. Cada carácter es un paso:  - silencio   . suave   x normal   X acento
 * Las barras | solo separan los tiempos para leerlo mejor.
 * Los fills se escriben como un compás entero; al pisar el botón solo suena el final. */
const PRESETS = [
  {
    name: 'Rock', tempo: 108, beats: 4, stepsPerBeat: 4, swing: 0, countIn: true,
    sections: [
      {
        name: 'Estrofa',
        main: { hh: 'x-x-|x-x-|x-x-|x-x-', sn: '----|X---|----|X---', bd: 'X---|----|X-x-|----' },
        fills: [
          { sn: '----|X---|xxxx|----', t1: '----|----|----|xx--', t2: '----|----|----|--xX', bd: 'X---|----|X---|X---' },
          { sn: '----|X---|x-x-|X.xX', t3: '----|----|-x-x|----', bd: 'X---|----|X-x-|----' },
        ],
      },
      {
        name: 'Estribillo',
        main: { rd: 'X-x-|X-x-|X-x-|X-x-', sn: '----|X---|----|X---', bd: 'X-x-|----|X-x-|--x-' },
        fills: [
          { sn: '----|X---|X-X-|xxxX', bd: 'X-x-|----|X---|----' },
          { sn: '----|X---|----|----', t1: '----|----|xx--|----', t2: '----|----|--xx|----', t3: '----|----|----|xxxX', bd: 'X-x-|----|X---|X---' },
        ],
      },
    ],
  },
  {
    name: 'Funk', tempo: 96, beats: 4, stepsPerBeat: 4, swing: 0, countIn: true,
    sections: [
      {
        name: 'Estrofa',
        main: { hh: 'X.x.|X.x.|X.x.|X.--', oh: '----|----|----|--x-', sn: '----|X--.|-.--|X--.', bd: 'X--x|----|--X-|-x--' },
        fills: [
          { sn: '----|X--.|-.xx|X-xx', bd: 'X--x|----|--X-|-x--' },
          { sn: '----|X---|xx-x|x-xX', bd: 'X--x|----|X---|-x--' },
        ],
      },
      {
        // Sin fills: al pedir uno, el ritmo sigue y solo suena el plato en el compás siguiente.
        name: 'Estribillo',
        main: { hh: 'x---|x---|x---|x---', oh: '--x-|--x-|--x-|--x-', sn: '----|X--.|----|X-.-', bd: 'X--x|--x-|X--x|----' },
        fills: [],
      },
    ],
  },
  {
    // 12/8: cuatro tiempos de tres pasos (tresillos).
    name: 'Blues shuffle', tempo: 92, beats: 4, stepsPerBeat: 3, swing: 0, countIn: true,
    sections: [
      {
        name: 'Estrofa',
        main: { hh: 'x-x|x-x|x-x|x-x', sn: '---|X--|---|X--', bd: 'X--|--x|X--|---' },
        fills: [{ sn: '---|X--|xxx|---', t1: '---|---|---|xx-', t3: '---|---|---|--X', bd: 'X--|---|X--|---' }],
      },
      {
        name: 'Solo',
        main: { rd: 'X-x|X-x|X-x|X-x', sn: '---|X--|---|X--', bd: 'X--|--x|X-x|---' },
        fills: [{ sn: '---|X--|x-x|xxX', bd: 'X--|---|X--|---' }],
      },
    ],
  },
  {
    name: 'Balada', tempo: 72, beats: 4, stepsPerBeat: 4, swing: 0, countIn: true,
    sections: [
      {
        name: 'Estrofa',
        main: { hh: 'x-x-|x-x-|x-x-|x-x-', sn: '----|x---|----|x---', bd: 'X---|---x|X---|----' },
        fills: [
          { hh: 'x-x-|x-x-|x-x-|----', sn: '----|x---|----|----', t1: '----|----|----|x---', t2: '----|----|----|--x-', t3: '----|----|----|---x', bd: 'X---|---x|X---|----' },
        ],
      },
      {
        name: 'Estribillo',
        main: { rd: 'x-x-|x-x-|x-x-|x-x-', sn: '----|X---|----|X---', bd: 'X---|--xx|X---|--x-' },
        fills: [{ sn: '----|X---|--x-|x-xX', bd: 'X---|----|X---|----' }],
      },
    ],
  },
];

if (typeof module !== 'undefined') module.exports = { PRESETS };
