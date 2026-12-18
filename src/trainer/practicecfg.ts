// The practice config (docs/DESIGN.md, "The practice config"): kz_practice.cfg in cstrike, for a
// local server on the map just played. It only sets round rules of the game (long rounds, no freeze
// time, full money) and prints the drill steps in the console. It never binds keys and never
// touches the mouse, video or sound. Every command in it is a stock CS 1.6 command (checked
// against the game's own mp.dll and hw.dll), each with a comment.
//
// The server (server/practice.ts) checks a file with checkPracticeCfg before it writes it, and only
// replaces a kz_practice.cfg whose first line is PRACTICE_MARKER.
import type { Drill } from './drills.ts';

export const PRACTICE_CFG_NAME = 'kz_practice.cfg';
/** The first line. A file without it was not written by this program and is never replaced. */
export const PRACTICE_MARKER = '// kz_practice.cfg, written by Kill-Zone Demo Studio. Saving a practice config again replaces this file.';
/** Files the program never writes, whatever it is asked. */
export const NEVER_WRITTEN = ['config.cfg', 'autoexec.cfg', 'userconfig.cfg', 'server.cfg'];

/** The game rules the file sets, each with its comment. Only these commands and echo may be in it. */
export const PRACTICE_SETTINGS: readonly { command: string; value: string; comment: string }[] = [
  { command: 'mp_freezetime', value: '0', comment: 'No freeze time at the start of a round.' },
  { command: 'mp_roundtime', value: '9', comment: 'Rounds of 9 minutes, the longest the game allows.' },
  { command: 'mp_buytime', value: '9', comment: 'Buying stays open for the whole round (minutes).' },
  { command: 'mp_startmoney', value: '16000', comment: 'Full money, enough to buy grenades again and again.' },
  { command: 'mp_timelimit', value: '0', comment: 'The map never changes by itself.' },
  { command: 'mp_limitteams', value: '0', comment: 'Join either team.' },
  { command: 'mp_autoteambalance', value: '0', comment: 'Never moved to the other team.' },
  { command: 'mp_autokick', value: '0', comment: 'Never kicked for standing still.' },
  { command: 'sv_restart', value: '1', comment: 'Restart the round in 1 second so the money and times above apply.' },
];

const ALLOWED = new Set(['echo', ...PRACTICE_SETTINGS.map((s) => s.command)]);
const MAX_SIZE = 16 * 1024;
const MAX_LINE = 240;

/** Text for one echo line. It is printed in quotes (one argument, so the console prints : ' ( and ,
 *  as they are), so it may have no ", no ; (ends the command) and no //. */
export function echoSafe(text: string): string {
  return text.replace(/[;"]/g, ',').replace(/\/{2,}/g, '/').replace(/[^\x20-\x7e]/g, '').replace(/\s+/g, ' ').trim();
}

/** Map names as the game takes them after "map". */
export const isMapName = (m: string): boolean => /^[a-z0-9_.-]{1,48}$/i.test(m);

/** The file's text for the given drills (worst first), on `map`. Lines end in CRLF like the game's own. */
export function practiceCfg(map: string, drills: readonly Drill[]): string {
  const out: string[] = [
    PRACTICE_MARKER,
    `// Practice on ${isMapName(map) ? map : 'the map you played'}. Start a local server on it, then type: exec ${PRACTICE_CFG_NAME}`,
    '// No bots, no key, mouse, video or sound changes. Your own config files are left as they are.',
    '',
  ];
  for (const s of PRACTICE_SETTINGS) out.push(`// ${s.comment}`, `${s.command} ${s.value}`);
  out.push('');
  out.push('// Print the drills in the console.');
  const echo = (t: string) => out.push(`echo "${echoSafe(t).slice(0, MAX_LINE - 8)}"`);
  echo('Kill-Zone Demo Studio practice:');
  drills.forEach((d, i) => {
    echo(`Drill ${i + 1}: ${d.habit}`);
    d.steps.forEach((s, j) => echo(`  ${j + 1}. ${s.text} (${s.minutes} min)`));
    echo(`  Passed: ${d.pass}`);
  });
  return out.join('\r\n') + '\r\n';
}

/** What to type in the game's console to start the practice on `map`. */
export function startCommands(map: string): { command: string; comment: string }[] {
  return [
    { command: 'disconnect', comment: 'Leave the server or demo you are on.' },
    { command: 'maxplayers 2', comment: 'A local game with room for you.' },
    { command: 'sv_lan 1', comment: 'Local only: nobody from the internet can join.' },
    { command: `map ${isMapName(map) ? map : '<map>'}`, comment: 'Start the map you played.' },
    { command: `exec ${PRACTICE_CFG_NAME}`, comment: 'Once you are in the game: the practice rules and drills.' },
  ];
}

/** Why a text may not be written as the practice config, or null when it may. The server runs this
 *  on every write, so nothing but comments, echo and the settings above ever reaches the file. */
export function checkPracticeCfg(text: string): string | null {
  if (typeof text !== 'string') return 'The practice config must be text.';
  if (text.length > MAX_SIZE) return 'The practice config is too long.';
  const lines = text.split(/\r?\n/);
  if (lines[0] !== PRACTICE_MARKER) return 'The practice config must start with the program\'s marker line.';
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('//')) continue;
    if (line.length > MAX_LINE) return 'A line of the practice config is too long.';
    if (/[;\x00-\x1f\x7f]/.test(line)) return 'The practice config may not have ; in a command.';
    const word = line.split(/\s+/)[0].toLowerCase();
    if (!ALLOWED.has(word)) return `"${word}" is not one of the practice config's commands.`;
    if (word === 'echo') {
      if (!/^echo "[^"]*"$/.test(line) || line.includes('//')) return 'An echo line must be one quoted text without // in it.';
    } else {
      const s = PRACTICE_SETTINGS.find((x) => x.command === word)!;
      if (line !== `${s.command} ${s.value}`) return `${s.command} may only be set to ${s.value}.`;
    }
  }
  return null;
}

/** Whether a file's text was written by this program (its first line is the marker). */
export const writtenByUs = (text: string): boolean => text.split(/\r?\n/, 1)[0] === PRACTICE_MARKER;
