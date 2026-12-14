// Transport bar: play/pause, rounds, kills, speed, time, view toggles, camera, aspect, volume.
// The buttons use the game's own demo player icons (valve/resource/icon_*.tga).
import type { StudioApp } from '../app/app.ts';
import type { CameraControl } from '../app/cameracontrol.ts';
import { SPEEDS } from '../app/app.ts';
import { isLiveRound, nextKill, nextRound, prevKill, prevRound } from '../app/nav.ts';
import { h, setText, formatDuration } from './dom.ts';
import { iconImg } from './gameres.ts';
import { roundName } from './roundslist.ts';
import type { Aspect } from './viewarea.ts';
import { button, checkBox, ToggleGroup } from './widgets.ts';

export class TransportBar {
  readonly el: HTMLElement;
  /** View aspect and volume, shown in the top bar. */
  readonly extras: HTMLElement;
  private app: StudioApp;
  private playBtn: HTMLButtonElement;
  private playIcon: HTMLImageElement;
  private pauseIcon: HTMLImageElement;
  private playText: HTMLElement;
  private time: HTMLElement;
  private round: HTMLElement;
  private speed: ToggleGroup<number>;
  private cam: ToggleGroup<'pov' | 'chase' | 'free'>;
  private xray: ReturnType<typeof checkBox>;
  private hud: ReturnType<typeof checkBox>;
  private vm: ReturnType<typeof checkBox>;
  private radar: ReturnType<typeof checkBox>;
  private scores: ReturnType<typeof checkBox>;
  private whiteout: ReturnType<typeof checkBox>;
  private volume: HTMLInputElement;
  private sound: HTMLElement;
  private demoButtons: HTMLButtonElement[] = [];
  private lastTimeText = '';

  constructor(app: StudioApp, cams: CameraControl, aspect: Aspect, onAspect: (a: Aspect) => void) {
    this.app = app;
    const fs = app.fs;
    const iconButton = (icon: Parameters<typeof iconImg>[1], text: string, title: string, fn: () => void, textAfter = false) => {
      const img = iconImg(fs, icon);
      const b = button(textAfter ? [img, text] : [text, img], fn, { title, cls: 'transport-btn' });
      if (!textAfter) b.classList.add('icon-right');
      return b;
    };
    const prevR = iconButton('start', 'Round', 'Previous round (Page Up)', () => prevRound(app), true);
    const prevK = iconButton('stepb', 'Kill', 'Previous kill of the watched player (Shift+Left)', () => prevKill(app), true);
    this.playIcon = iconImg(fs, 'play');
    this.pauseIcon = iconImg(fs, 'pause');
    this.playText = h('span', null, 'Play');
    this.playBtn = button([this.playIcon, this.pauseIcon, this.playText], () => app.togglePlay(), { title: 'Play / pause (Space)', cls: 'transport-play' });
    const nextK = iconButton('stepf', 'Kill', 'Next kill of the watched player (Shift+Right)', () => nextKill(app));
    const nextR = iconButton('end', 'Round', 'Next round (Page Down)', () => nextRound(app));
    this.demoButtons = [prevR, prevK, nextK, nextR];

    this.speed = new ToggleGroup(SPEEDS.map((s) => ({ value: s, label: `${s}x`, title: `Play at ${s}x speed` })), app.state.speed, (s) => app.set({ speed: s }));
    this.time = h('span.transport-time', { title: 'Time since the start of the demo / length of the demo' }, '0:00 / 0:00');
    this.round = h('span.transport-round.vg-label-dim');

    this.xray = checkBox('X-ray', app.state.xray, (v) => app.set({ xray: v }), 'Show players through walls in team colours (X)');
    this.hud = checkBox('HUD', app.state.showHud, (v) => app.set({ showHud: v }), 'Draw the CS 1.6 HUD (H)');
    this.vm = checkBox('Weapon', app.state.showViewModel, (v) => app.set({ showViewModel: v }), 'Draw the first person weapon');
    this.radar = checkBox('Radar', app.state.showRadar, (v) => app.set({ showRadar: v }), 'Draw the radar with the HUD');
    this.scores = checkBox('Scoreboard', app.state.showScoreboard, (v) => app.set({ showScoreboard: v }),
      'Draw the scoreboard where the player had it open while recording, in the view and in videos');
    this.whiteout = checkBox('Whiteout', app.state.showWhiteout, (v) => app.set({ showWhiteout: v }),
      'Turn the picture white when a flashbang blinds a player the demo holds no whiteout for (HLTV demos), in the view and in videos. The game shows none there');

    this.cam = new ToggleGroup<'pov' | 'chase' | 'free'>([
      { value: 'pov', label: 'First person', title: 'Through the watched player\'s eyes' },
      { value: 'chase', label: 'Chase', title: 'Behind the watched player; drag to orbit, wheel for distance (C)' },
      { value: 'free', label: 'Free', title: 'Fly around: drag to look, W A S D to move, Q / E down / up, Shift faster (F)' },
    ], app.state.camera.mode, (m) => cams.setMode(m));

    const aspectGroup = new ToggleGroup<Aspect>([
      { value: '16:9', label: '16:9', title: 'Wide picture (the game at 16:9 sees more at the sides)' },
      { value: '4:3', label: '4:3', title: 'The game\'s classic 4:3 picture' },
    ], aspect, (a) => { aspectGroup.set(a); onAspect(a); });

    this.volume = h('input.vg-slider.transport-volume', { type: 'range', min: 0, max: 100, step: 1, title: 'Game sound volume' });
    this.volume.value = String(Math.round(app.state.volume * 100));
    this.volume.addEventListener('input', () => app.set({ volume: Number(this.volume.value) / 100 }));
    this.sound = h('span.vg-label-dim.transport-sound');

    const sep = () => h('span.vg-divider.is-vertical');
    this.el = h('div.transport',
      null,
      h('span.transport-group', null, prevR, prevK, this.playBtn, nextK, nextR),
      sep(),
      h('span.transport-group', null, h('span.vg-label-dim', null, 'Speed'), this.speed.el),
      sep(),
      h('span.transport-group', null, this.time, this.round),
      h('span.transport-spacer'),
      h('span.transport-group', null, this.xray.el, this.hud.el, this.radar.el, this.scores.el, this.whiteout.el, this.vm.el),
      sep(),
      h('span.transport-group', null, h('span.vg-label-dim', null, 'Camera'), this.cam.el),
    );
    this.extras = h('span.transport-group', null,
      h('span.vg-label-dim', null, 'View'), aspectGroup.el,
      sep(),
      h('span.vg-label-dim', null, 'Volume'), this.volume, this.sound,
      sep(),
    );
    app.on('state', () => this.sync());
    app.on('timeline', () => this.sync());
    app.on('tick', () => this.tick());
    this.sync();
  }

  private sync(): void {
    const app = this.app, s = app.state;
    const hasDemo = !!app.timeline, clip = !!app.frameSource; // a highlight plays in the view
    this.playIcon.hidden = s.playing;
    this.pauseIcon.hidden = !s.playing;
    // keep the loaded/not-loaded icon visibility from iconImg (display none until the TGA is read)
    setText(this.playText, s.playing ? 'Pause' : 'Play');
    this.playBtn.disabled = !hasDemo && !clip;
    for (const b of this.demoButtons) b.disabled = !hasDemo || clip;
    this.speed.set(s.speed);
    this.speed.setEnabled(hasDemo && !clip);
    this.cam.set(s.camera.mode);
    this.cam.setEnabled(hasDemo && !clip);
    this.xray.checked = s.xray;
    this.hud.checked = s.showHud;
    this.vm.checked = s.showViewModel;
    this.radar.checked = s.showRadar;
    this.scores.checked = s.showScoreboard;
    this.whiteout.checked = s.showWhiteout;
    if (document.activeElement !== this.volume) this.volume.value = String(Math.round(s.volume * 100));
    let sound = '';
    if (app.muted) sound = 'muted';
    else if (app.problems.audio) sound = 'no sound';
    else if (hasDemo && !app.audio) sound = 'no sound';
    setText(this.sound, sound);
    this.sound.title = app.problems.audio ?? (app.muted ? 'Started with ?mute=1: no sound is played.' : '');
    this.lastTimeText = '';
    this.tick();
  }

  private tick(): void {
    const app = this.app;
    let text = '0:00 / 0:00', round = '';
    if (app.frameSource) {
      text = `${formatDuration(app.frameTime)} / ${formatDuration(app.frameSource.duration)}`;
      round = app.state.screen === 'clips' ? 'clip' : 'preview';
    } else if (app.timeline) {
      const info = app.timeline.info;
      text = `${formatDuration(app.state.time - info.startTime)} / ${formatDuration(info.endTime - info.startTime)}`;
      const r = app.stats?.roundAt(app.state.time);
      if (r && !isLiveRound(r)) {
        round = 'Warmup';
      } else if (r) {
        let phase = '';
        try {
          const clock = app.timeline.roundClockAt(app.state.time);
          phase = clock.phase === 'freeze' ? ', freeze time' : clock.phase === 'bomb' ? ', bomb planted' : clock.phase === 'over' ? ', round over' : '';
        } catch { /* clock not available */ }
        round = `Round ${roundName(r)}${phase}`;
      }
    }
    const key = text + round;
    if (key === this.lastTimeText) return;
    this.lastTimeText = key;
    setText(this.time, text);
    setText(this.round, round);
  }
}
