// The start-up splash. Plays a few made-up loading lines while electron/main.ts checks for an
// update, then either asks about the update or tears out like a tape and lets the program open.
// Messages from the program (window.splash.onState):
//   { kind: 'version', current }            the installed version
//   { kind: 'check', result: 'none' }        up to date, or no answer in time
//   { kind: 'check', result: 'found', version }
//   { kind: 'ready' }                        the main window can be shown
//   { kind: 'progress', percent }            downloading the update
//   { kind: 'failed' }                       the download failed
//   { kind: 'installing' }                   the program closes to install
// Answers: splash.choose('update' | 'later' | 'retry'), splash.done() once the tear has played.
'use strict';

const LINES = [
  'PLANTING THE BOMB...', 'RUSHING B...', 'BUYING DEFUSE KIT...', 'RELOADING THE AWP...', 'REWINDING THE TAPE...',
  'CHECKING FOR WALLHACKS...', 'COUNTING HEADSHOTS...', 'WAITING FOR HLTV...', 'FIRE IN THE HOLE!',
];
const WINS = ['COUNTER-TERRORISTS WIN', 'TERRORISTS WIN'];
const LINE_MS = 500;      // each made-up line
const FIRST_LINES = 3;    // shown before anything else may happen
const WIN_MS = 650;       // the round-end line before the tear
const TEAR_MS = 260;      // matches the tear animation in splash.css
const BLOCKS = 20;

const $ = (id) => document.getElementById(id);
const bridge = window.splash;
const s = {
  current: '',
  check: null,          // null | 'none' | 'found'
  version: '',          // the new version
  answered: false,      // the update question has had its answer
  pageReady: false,
  linesShown: 0,
  firstDone: false,     // the first lines have all been on screen for their time
  mode: 'lines',        // lines | menu | download | failed | win | leaving
  sel: 0,
};

// ---------------------------------------------------------------- picture

for (let i = 0; i < BLOCKS; i++) $('bar').appendChild(document.createElement('i'));
function bar(frac) {
  const on = Math.round(Math.max(0, Math.min(1, frac)) * BLOCKS);
  $('bar').querySelectorAll('i').forEach((b, i) => b.classList.toggle('on', i < on));
}
const start = performance.now();
setInterval(() => {
  const sec = Math.floor((performance.now() - start) / 1000);
  $('counter').textContent = `0:${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}, 250);

function setBody(cls) { document.body.className = cls; }

// ---------------------------------------------------------------- made-up loading lines

const deck = LINES.slice().sort(() => Math.random() - 0.5);
let lineTimer = 0;
function nextLine() {
  if (s.mode !== 'lines') return;
  $('line').textContent = deck[s.linesShown % deck.length];
  s.linesShown++;
  // the bar fills over the first lines, then creeps while the program is still busy
  bar(s.linesShown <= FIRST_LINES ? s.linesShown / FIRST_LINES * 0.85 : 0.85 + 0.1 * (1 - 1 / (s.linesShown - FIRST_LINES + 1)));
  lineTimer = setTimeout(() => {
    if (s.linesShown >= FIRST_LINES) s.firstDone = true;
    decide();
    nextLine();
  }, LINE_MS);
}

/** What comes after the lines, once enough of them were shown. */
function decide() {
  if (s.mode !== 'lines' || !s.firstDone) return;
  if (s.check === 'found' && !s.answered) { ask(); return; }
  if ((s.check === 'none' || s.answered) && s.pageReady) win();
}

// ---------------------------------------------------------------- the question

function ask() {
  clearTimeout(lineTimer);
  s.mode = 'menu';
  menu(`NEW TAPE: v${s.version}`, `YOU HAVE v${s.current}`, ['UPDATE NOW', 'LATER'], false);
}

function failed() {
  s.mode = 'failed';
  menu('TRACKING ERROR', 'THE UPDATE DID NOT DOWNLOAD', ['RETRY', 'LATER'], true);
}

function menu(head, note, items, error) {
  setBody('asking');
  $('line').textContent = '';
  $('percent').textContent = '';
  $('bar').hidden = true;
  $('menu').hidden = false;
  $('menu-head').textContent = head;
  $('menu-head').className = error ? 'error' : '';
  $('menu-note').textContent = note;
  document.querySelectorAll('#menu .item').forEach((el, i) => { el.textContent = items[i]; });
  select(0);
}

function select(i) {
  s.sel = i;
  document.querySelectorAll('#menu .item').forEach((el, j) => el.classList.toggle('sel', j === i));
}

function pick(i) {
  if (s.mode !== 'menu' && s.mode !== 'failed') return;
  if (i === 1) { later(); return; }
  bridge.choose(s.mode === 'menu' ? 'update' : 'retry');
  downloading(0);
}

function later() {
  bridge.choose('later');
  s.answered = true;
  $('menu').hidden = true;
  $('bar').hidden = false;
  setBody('');
  s.mode = 'lines';
  nextLine();
}

document.addEventListener('keydown', (ev) => {
  if (s.mode !== 'menu' && s.mode !== 'failed') return;
  if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown' || ev.key === 'Tab') { ev.preventDefault(); select(1 - s.sel); }
  else if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(s.sel); }
  else if (ev.key === 'Escape') { ev.preventDefault(); pick(1); }
});
document.querySelectorAll('#menu .item').forEach((el, i) => {
  el.addEventListener('mouseenter', () => select(i));
  el.addEventListener('click', () => pick(i));
});

// ---------------------------------------------------------------- downloading

function downloading(percent) {
  s.mode = 'download';
  setBody('asking downloading');
  $('menu').hidden = true;
  $('bar').hidden = false;
  $('line').textContent = `REWINDING NEW TAPE v${s.version}...`;
  $('percent').textContent = `${Math.floor(percent)}%`;
  bar(percent / 100);
}

// ---------------------------------------------------------------- leaving

function win() {
  s.mode = 'win';
  $('line').textContent = WINS[Math.floor(Math.random() * WINS.length)];
  bar(1);
  setTimeout(() => {
    s.mode = 'leaving';
    setBody('leaving');
    setTimeout(() => bridge.done(), TEAR_MS);
  }, WIN_MS);
}

// ---------------------------------------------------------------- messages

bridge.onState((m) => {
  switch (m.kind) {
    case 'version': s.current = m.current; $('version').textContent = m.current; break;
    case 'check': if (s.check === null) { s.check = m.result; s.version = m.version || ''; decide(); } break;
    case 'ready': s.pageReady = true; decide(); break;
    case 'progress': if (s.mode === 'download') downloading(m.percent); break;
    case 'failed': if (s.mode === 'download') failed(); break;
    case 'installing':
      s.mode = 'installing';
      $('line').textContent = 'EJECTING...';
      $('percent').textContent = '100%';
      bar(1);
      break;
  }
});

nextLine();
