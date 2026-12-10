// Export endpoint test (module D). Starts server/main.ts on a spare port (no window), sends
// 60 generated frames out of order + a WAV, finishes, and checks the MP4 with ffprobe.
//   node test/ui-export.ts [--png]
// Writes into StudioConfig.outputDir unless STUDIO_TEST_OUT is set (then it only reads the result).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 27181;
const BASE = `http://127.0.0.1:${PORT}`;
const usePng = process.argv.includes('--png');
const W = 640, H = 360, FPS = 30, N = 60;

function fail(msg: string): never {
  console.error('FAIL:', msg);
  process.exitCode = 1;
  throw new Error(msg);
}

/** Frame i as an image made by ffmpeg (testsrc2 + frame number), JPEG or PNG. */
function makeFrames(dir: string): Buffer[] {
  const ext = usePng ? 'png' : 'jpg';
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=${W}x${H}:rate=${FPS}`,
    '-frames:v', String(N), ...(usePng ? [] : ['-q:v', '3']), path.join(dir, `f%03d.${ext}`)]);
  if (r.status !== 0) fail('ffmpeg could not make test frames: ' + r.stderr.toString());
  const out: Buffer[] = [];
  for (let i = 1; i <= N; i++) out.push(readFileSync(path.join(dir, `f${String(i).padStart(3, '0')}.${ext}`)));
  return out;
}

/** 2 s stereo 48 kHz 16-bit WAV with a 440 Hz tone (never played, only muxed). */
function makeWav(seconds: number): Buffer {
  const rate = 48000, ch = 2, n = Math.round(rate * seconds);
  const b = Buffer.alloc(44 + n * ch * 2);
  b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(36 + n * ch * 2, 4); b.write('WAVE', 8, 'latin1');
  b.write('fmt ', 12, 'latin1'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(ch, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * ch * 2, 28); b.writeUInt16LE(ch * 2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36, 'latin1'); b.writeUInt32LE(n * ch * 2, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 8000);
    b.writeInt16LE(v, 44 + i * 4); b.writeInt16LE(v, 46 + i * 4);
  }
  return b;
}

async function post(p: string, body?: Buffer | string, type = 'application/octet-stream'): Promise<Response> {
  const data = typeof body === 'string' || body === undefined ? body : new Uint8Array(body);
  return fetch(BASE + p, { method: 'POST', body: data, headers: { 'Content-Type': type } });
}

async function main(): Promise<void> {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'studio-export-test-'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server', 'main.ts'), '--no-open', '--no-build', '--stay', '--port', String(PORT)], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  try {
    for (let i = 0; i < 100; i++) {
      try { if ((await fetch(BASE + '/api/config')).ok) break; } catch { /* starting */ }
      await new Promise((r) => setTimeout(r, 300));
      if (i === 99) fail('server did not start:\n' + log);
    }
    const t0 = Date.now();
    const frames = makeFrames(tmp);
    console.log(`made ${frames.length} ${usePng ? 'PNG' : 'JPEG'} frames, ${(frames.reduce((s, f) => s + f.length, 0) / 1024).toFixed(0)} KB`);

    // rejects bad input
    const bad = await post('/api/export/begin', JSON.stringify({ name: 'x', width: 0, height: 10, fps: 30, frameFormat: 'jpeg' }), 'application/json');
    if (bad.status !== 400) fail(`bad begin gave ${bad.status}`);

    const name = `Demo Studio export test: rook <ACE> round 14?`;
    const b = await post('/api/export/begin', JSON.stringify({ name, width: W, height: H, fps: FPS, frameFormat: usePng ? 'png' : 'jpeg' }), 'application/json');
    if (!b.ok) fail(`begin: ${b.status} ${await b.text()}`);
    const { id } = await b.json() as { id: string };

    // wrong image type is refused
    const wrong = await post(`/api/export/frame?id=${id}&n=0`, Buffer.from('not an image'));
    if (wrong.status !== 400) fail(`wrong frame type gave ${wrong.status}`);

    // send in a shuffled order, 4 at a time (frames arrive out of order)
    const order = [...Array(N).keys()];
    for (let i = order.length - 1; i > 0; i--) { const j = (i * 7919 + 13) % (i + 1); [order[i], order[j]] = [order[j], order[i]]; }
    const statuses: number[] = [];
    for (let i = 0; i < order.length; i += 4) {
      const batch = order.slice(i, i + 4);
      const rs = await Promise.all(batch.map((n) => post(`/api/export/frame?id=${id}&n=${n}`, frames[n], usePng ? 'image/png' : 'image/jpeg')));
      for (const r of rs) statuses.push(r.status);
    }
    if (statuses.some((s) => s !== 204)) fail(`frame statuses ${[...new Set(statuses)].join(',')}`);
    console.log(`sent ${N} frames in shuffled order, first ten: ${order.slice(0, 10).join(' ')}`);

    const a = await post(`/api/export/audio?id=${id}`, makeWav(N / FPS), 'audio/wav');
    if (a.status !== 204) fail(`audio: ${a.status} ${await a.text()}`);
    const e = await post(`/api/export/end?id=${id}`);
    if (!e.ok) fail(`end: ${e.status} ${await e.text()}`);
    const res = await e.json() as { file: string; frames: number; missingFrames: number };
    console.log(`end -> ${res.file} (${res.frames} frames, ${res.missingFrames} repeated) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    if (!existsSync(res.file)) fail('output file missing');
    if (path.basename(res.file).match(/[<>:"/\\|?*]/)) fail('unsafe file name ' + res.file);

    // probe
    const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,codec_type,width,height,pix_fmt,r_frame_rate,nb_frames,sample_rate,channels,bit_rate:format=duration',
      '-of', 'json', res.file]);
    const info = JSON.parse(probe.stdout.toString()) as { streams: Record<string, string | number>[]; format: { duration: string } };
    console.log(JSON.stringify(info));
    const v = info.streams.find((s) => s.codec_type === 'video');
    const au = info.streams.find((s) => s.codec_type === 'audio');
    if (!v || v.codec_name !== 'h264' || v.pix_fmt !== 'yuv420p' || v.width !== W || v.height !== H || v.r_frame_rate !== `${FPS}/1` || Number(v.nb_frames) !== N) fail('video stream wrong');
    if (!au || au.codec_name !== 'aac' || Number(au.sample_rate) !== 48000) fail('audio stream wrong');
    if (Math.abs(Number(info.format.duration) - N / FPS) > 0.08) fail(`duration ${info.format.duration}`);

    // frames are in order: frame k of the video must match source frame k (testsrc2 shows a running counter)
    const cmp = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', res.file, '-framerate', String(FPS), '-i', path.join(tmp, `f%03d.${usePng ? 'png' : 'jpg'}`),
      '-filter_complex', '[0:v]format=yuv420p[a];[1:v]format=yuv420p[b];[a][b]psnr=stats_file=-', '-f', 'null', '-'], { maxBuffer: 1 << 24 });
    const psnr = cmp.stdout.toString().split(/\r?\n/).filter(Boolean).map((l) => Number(/psnr_avg:([\d.inf]+)/.exec(l)?.[1] ?? 0));
    const minPsnr = Math.min(...psnr.map((p) => (Number.isFinite(p) ? p : 99)));
    console.log(`per-frame PSNR vs the source frames: ${psnr.length} frames, min ${minPsnr.toFixed(1)} dB`);
    if (psnr.length !== N || minPsnr < 30) fail('frames out of order or damaged');

    // a second export with the same name gets " (2)"; a missing frame (2) repeats frame 1, no sound
    const fmt = usePng ? 'png' : 'jpeg', mime = usePng ? 'image/png' : 'image/jpeg';
    const b3 = await post('/api/export/begin', JSON.stringify({ name, width: W, height: H, fps: FPS, frameFormat: fmt }), 'application/json');
    const { id: id3 } = await b3.json() as { id: string };
    for (const n of [3, 0, 1, 4]) await post(`/api/export/frame?id=${id3}&n=${n}`, frames[n], mime);
    const e3 = await post(`/api/export/end?id=${id3}`);
    const res3 = await e3.json() as { file: string; frames: number; missingFrames: number };
    const probe3 = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_type,nb_read_frames', '-of', 'csv=p=0', res3.file]).stdout.toString().trim();
    console.log(`second export -> ${path.basename(res3.file)}: ${res3.frames} frames, ${res3.missingFrames} repeated, streams: ${probe3.replace(/\r?\n/g, ' | ')}`);
    if (!res3.file.endsWith(' (2).mp4') || res3.frames !== 5 || res3.missingFrames !== 1 || probe3 !== 'video,5') fail('second export wrong');
    await fsp.rm(res3.file, { force: true });

    // cancel cleans up
    const b2 = await post('/api/export/begin', JSON.stringify({ name, width: W, height: H, fps: FPS, frameFormat: fmt }), 'application/json');
    const { id: id2 } = await b2.json() as { id: string };
    await post(`/api/export/frame?id=${id2}&n=0`, frames[0], mime);
    const tmpDirs = (await fsp.readdir(path.join(ROOT, 'data', 'tmp'))).filter((d) => d.endsWith(id2));
    const c = await post(`/api/export/cancel?id=${id2}`);
    const after = (await fsp.readdir(path.join(ROOT, 'data', 'tmp'))).filter((d) => d.endsWith(id2));
    console.log(`cancel: ${c.status}, temp dir before ${tmpDirs.length}, after ${after.length}`);
    if (c.status !== 204 || tmpDirs.length !== 1 || after.length !== 0) fail('cancel did not clean up');
    const gone = await post(`/api/export/frame?id=${id2}&n=1`, frames[1], mime);
    if (gone.status !== 404) fail(`frame after cancel gave ${gone.status}`);

    // reveal: command only (?dry=1), nothing is opened
    const rv = await fetch(`${BASE}/api/reveal?dry=1&path=${encodeURIComponent(res.file)}`, { method: 'POST' });
    console.log('reveal (dry run):', (await rv.json() as { command: string }).command);

    // foreign origin is refused
    const foreign = await fetch(BASE + '/api/config', { headers: { Origin: 'http://evil.example' } });
    if (foreign.status !== 403) fail(`foreign origin gave ${foreign.status}`);

    if (!process.env.STUDIO_TEST_KEEP) await fsp.rm(res.file, { force: true });
    console.log('PASS');
  } finally {
    server.kill();
    await fsp.rm(tmp, { recursive: true, force: true });
    if (process.exitCode) console.log('server log:\n' + log);
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
