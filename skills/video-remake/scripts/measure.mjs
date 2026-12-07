#!/usr/bin/env node
// A video measured in time, for an agent that sees still pictures: where it cuts, what moves when and at what pace,
// how its camera moves, the text on it, where it holds still, what its sound is and where it hits. And a remake
// measured against it, frame by frame.
//
//   node measure.mjs study <video> [--out <folder>]
//   node measure.mjs sheet <video> [<from>-<to>] [--every <seconds> | --all] [--cols <n>] [--cell <px>] [--words <vtt>] [--out <file.jpg>]
//   node measure.mjs motion <video> <from>-<to> [--box <x,y,w,h>] [--out <folder>]
//   node measure.mjs compare <reference> <remake> [--fit | --map <ref:remake,…>] [--part <from>-<to>]
//                    [--only time,look,camera,text,sound] [--allow pictures,sound,files,words] [--out <folder>] [--film <film.html>] [--no-video]
//   node measure.mjs captions <video> [--out <folder>]
//   node measure.mjs alike <picture> <candidate>…
//
// study writes study.md (to read) and study.json (every number) into --out, by default a folder named after the video
// beside it: cuts, each shot's camera, changes and holds, the text on screen, and the sound (loudness, where a voice
// speaks and music plays, beat, hits; the words when a transcript .vtt is beside the video). sheet puts frames of a
// stretch on one picture, each with its time and frame number. motion measures a stretch's camera frame by frame and
// writes it as CSS keyframes for a picture to move the same way. compare writes compare.md, compare.json, side-by-side
// pictures (reference left, remake right) and side.mp4, by default into compare/ beside the reference: --fit compares a
// remake of another length with its times scaled, --map with its times anchored at moments that are the same in both,
// --part a stretch of the reference, --only what was asked. It also says what of the reference is in the remake, and
// exits 1 when a picture, a sound or a file of it is, unless --allow names it; --film is the remake's film.html when it
// is not in a folder above the render. alike ranks pictures by how alike they are to one (a font, a crop). Needs
// ffmpeg and ffprobe on the PATH, as OpenFilm does.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';

/* the size every frame is measured at: small enough to be fast and to forgive a pixel's difference */
const AREA = 128 * 72;
const GRID = 8;
const BINS = 32;
/* sound: samples per second, and the window and hop of its spectrum (a hop is about 12 ms, under a frame) */
const RATE = 22050;
const WINDOW = 1024;
const HOP = 256;

const fail = (/** @type {string} */ why) => { console.error(`measure: ${why}`); process.exit(1); };
const round = (/** @type {number} */ n, d = 3) => Math.round(n * 10 ** d) / 10 ** d;
const fmt = (/** @type {number} */ t) => t.toFixed(3);
/** A time put on the whole millisecond at or before it: a clip placed there covers the frame that starts there. */
const floorMs = (/** @type {number} */ t) => Math.floor(t * 1000 + 1e-6) / 1000;

// ---------------------------------------------------------------- reading a video

/** What ffprobe says of a file: its picture's size, rate and length, and whether it has sound. @param {string} file */
function probe(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { encoding: 'utf8' });
  if (r.error) fail(`ffprobe: ${/** @type {NodeJS.ErrnoException} */ (r.error).code === 'ENOENT' ? 'not found on the PATH (it comes with ffmpeg)' : r.error.message}`);
  if (r.status !== 0) fail(`cannot read ${file}: ${r.stderr.trim()}`);
  const info = JSON.parse(r.stdout);
  const video = info.streams.find((/** @type {any} */ s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  if (!video) fail(`${file} has no picture`);
  const rate = (/** @type {string | undefined} */ q) => {
    const [a, b] = String(q ?? '0/1').split('/').map(Number);
    return b ? a / b : 0;
  };
  let fps = rate(video.avg_frame_rate);
  if (!(fps > 1 && fps < 241)) fps = rate(video.r_frame_rate);
  if (!(fps > 1 && fps < 241)) fps = 30;
  const rotation = Math.abs(Number(video.side_data_list?.find((/** @type {any} */ d) => d.rotation !== undefined)?.rotation ?? video.tags?.rotate ?? 0)) % 180;
  const [width, height] = rotation === 90 ? [video.height, video.width] : [video.width, video.height];
  const duration = Number(info.format?.duration ?? video.duration ?? 0);
  if (!(duration > 0)) fail(`${file} has no length`);
  const sound = info.streams.some((/** @type {any} */ s) => s.codec_type === 'audio');
  return { width, height, fps: round(fps, 3), duration, sound };
}

/** The size frames of this shape are measured at. @param {number} width @param {number} height */
function analysisSize(width, height) {
  const aspect = width / height;
  const w = Math.max(16, Math.round(Math.sqrt(AREA * aspect) / 2) * 2);
  const h = Math.max(16, Math.round(w / aspect / 2) * 2);
  return { w, h };
}

/**
 * Every frame of a video at `fps`, measured: how much each one differs from the one before, overall (`d`, 0–255) and in
 * each cell of a GRID×GRID (`cells`), and its brightness histogram (`hist`). With `keep`, each frame's grey picture
 * and a 4×-smaller colour one are kept too, for comparing pictures.
 * @param {string} file @param {{ fps: number, w: number, h: number, keep?: boolean }} o
 */
function readFrames(file, { fps, w, h, keep = false }) {
  return new Promise((done, failed) => {
    const size = w * h * 3;
    const proc = spawn('ffmpeg', ['-v', 'error', '-i', file, '-an', '-vf', `fps=${fps},scale=${w}:${h}:flags=area,format=rgb24`, '-f', 'rawvideo', '-'], { stdio: ['ignore', 'pipe', 'pipe'] });
    /** @type {number[]} */ const d = [];
    /** @type {Float32Array[]} */ const cells = [];
    /** @type {Float32Array[]} */ const hist = [];
    /** @type {Uint8Array[]} */ const grey = [];
    /** @type {Uint8Array[]} */ const colour = [];
    let pending = Buffer.alloc(0);
    /** @type {Uint8Array | null} */ let previous = null;
    let errors = '';
    const cw = w / GRID;
    const ch = h / GRID;
    const frame = (/** @type {Buffer} */ rgb) => {
      const g = new Uint8Array(w * h);
      for (let i = 0, j = 0; i < g.length; i++, j += 3) g[i] = (rgb[j] * 77 + rgb[j + 1] * 150 + rgb[j + 2] * 29) >> 8;
      const hs = new Float32Array(BINS);
      for (let i = 0; i < g.length; i++) hs[(g[i] * BINS) >> 8]++;
      for (let b = 0; b < BINS; b++) hs[b] /= g.length;
      const cs = new Float32Array(GRID * GRID);
      let sum = 0;
      if (previous) {
        for (let y = 0; y < h; y++) {
          const row = Math.min(GRID - 1, Math.floor(y / ch)) * GRID;
          for (let x = 0; x < w; x++) {
            const v = Math.abs(g[y * w + x] - previous[y * w + x]);
            sum += v;
            cs[row + Math.min(GRID - 1, Math.floor(x / cw))] += v;
          }
        }
        const per = (w * h) / (GRID * GRID);
        for (let c = 0; c < cs.length; c++) cs[c] /= per;
      }
      d.push(previous ? sum / (w * h) : 0);
      cells.push(cs);
      hist.push(hs);
      if (keep) {
        grey.push(g);
        const sw = w / 4;
        const sh = h / 4;
        const small = new Uint8Array(Math.floor(sw) * Math.floor(sh) * 3);
        for (let y = 0; y < Math.floor(sh); y++) {
          for (let x = 0; x < Math.floor(sw); x++) {
            for (let k = 0; k < 3; k++) {
              let s = 0;
              for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) s += rgb[((y * 4 + dy) * w + x * 4 + dx) * 3 + k];
              small[(y * Math.floor(sw) + x) * 3 + k] = s >> 4;
            }
          }
        }
        colour.push(small);
      }
      previous = g;
    };
    proc.stdout.on('data', (/** @type {Buffer} */ chunk) => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length >= size) {
        frame(pending.subarray(0, size));
        pending = pending.subarray(size);
      }
    });
    proc.stderr.on('data', (chunk) => { errors += chunk; });
    proc.on('error', (e) => failed(new Error(`ffmpeg: ${/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT' ? 'not found on the PATH' : e.message}`)));
    proc.on('close', (code) => {
      if (code !== 0 || !d.length) failed(new Error(`ffmpeg could not read ${file}: ${errors.trim()}`));
      else done({ d, cells, hist, grey, colour, w, h });
    });
  });
}

/** A file's sound, mono at `rate`, or null when it has none. @param {string} file @returns {Promise<Float32Array | null>} */
function readSound(file, rate = RATE) {
  return new Promise((done) => {
    const proc = spawn('ffmpeg', ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(rate), '-f', 'f32le', '-'], { stdio: ['ignore', 'pipe', 'ignore'] });
    /** @type {Buffer[]} */ const parts = [];
    proc.stdout.on('data', (c) => parts.push(c));
    proc.on('error', () => done(null));
    proc.on('close', (code) => {
      const all = Buffer.concat(parts);
      if (code !== 0 || all.length < 4 * WINDOW) return done(null);
      const copy = new Uint8Array(all.length - (all.length % 4));
      copy.set(all.subarray(0, copy.length));
      done(new Float32Array(copy.buffer));
    });
  });
}

// ---------------------------------------------------------------- what happens in the picture

const median = (/** @type {number[]} */ xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const percentile = (/** @type {number[]} */ xs, /** @type {number} */ p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0;
};
const histDistance = (/** @type {Float32Array} */ a, /** @type {Float32Array} */ b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / 2;
};

/**
 * The cuts: frames unlike the one before in a way motion does not make (the brightness histogram jumps, or the
 * picture changes far more than in the frames around it). → frame numbers, each the first frame of a new shot.
 * @param {{ d: number[], hist: Float32Array[] }} m
 */
function findCuts({ d, hist }) {
  /** @type {number[]} */ const cuts = [];
  for (let i = 1; i < d.length; i++) {
    const hd = histDistance(hist[i], hist[i - 1]);
    const around = [];
    for (let k = i - 6; k <= i + 6; k++) if (k > 0 && k < d.length && Math.abs(k - i) > 1) around.push(d[k]);
    const local = Math.max(1, median(around));
    /* a cut: the brightness histogram jumps, or the picture changes far more than around it; a punch-in (the same
       take cut closer, its colours kept) shows only as that one-frame spike */
    const cut = (hd > 0.3 && d[i] > 6) || (d[i] > 10 && d[i] > 4 * local && hd > 0.08) || (d[i] > 12 && d[i] > 7 * local);
    if (!cut) continue;
    const last = cuts[cuts.length - 1];
    if (last !== undefined && i - last < 3) { if (d[i] > d[last]) cuts[cuts.length - 1] = i; continue; }
    cuts.push(i);
  }
  return cuts;
}

/** The change below which a frame counts as still: what compression and grain alone make. @param {number[]} d @param {Set<number>} cuts */
function stillFloor(d, cuts) {
  const calm = d.filter((_, i) => i > 0 && !cuts.has(i));
  return Math.max(0.35, percentile(calm, 0.1) * 1.6 + 0.25);
}

/**
 * How the pace of a change goes over its span, from the change of each frame (`pace`):
 * → its shape in ten digits (0–9, its fastest frame 9), and in words.
 * @param {number[]} pace
 */
function describePace(pace) {
  const max = Math.max(...pace, 1e-9);
  const digits = Array.from({ length: Math.min(10, pace.length) }, (_, k) => {
    const n = Math.min(10, pace.length);
    const a = Math.floor((k * pace.length) / n);
    const b = Math.max(a + 1, Math.floor(((k + 1) * pace.length) / n));
    const v = pace.slice(a, b).reduce((s, x) => s + x, 0) / (b - a);
    return Math.round((v / max) * 9);
  }).join('');
  if (pace.length <= 2) return { digits, words: 'at once', half: 0.5, spread: 0 };
  const total = pace.reduce((s, x) => s + x, 0);
  let acc = 0;
  let half = 0;
  for (let i = 0; i < pace.length; i++) { acc += pace[i]; if (acc >= total / 2) { half = (i + 0.5) / pace.length; break; } }
  const mean = total / pace.length;
  const spread = Math.sqrt(pace.reduce((s, x) => s + (x - mean) ** 2, 0) / pace.length) / (mean || 1);
  /* pulses: peaks over 0.6 of the fastest, each pair parted by a dip under 0.6 of the smaller, on a smoothed pace */
  const smooth = pace.map((x, i) => ((pace[i - 1] ?? x) + 2 * x + (pace[i + 1] ?? x)) / 4);
  const top = Math.max(...smooth);
  let peaks = 0;
  let last = -1;
  let dip = Infinity;
  for (let i = 0; i < smooth.length; i++) {
    dip = Math.min(dip, smooth[i]);
    const isPeak = smooth[i] >= (smooth[i - 1] ?? 0) && smooth[i] >= (smooth[i + 1] ?? 0) && smooth[i] > 0.6 * top;
    if (!isPeak) continue;
    if (last < 0 || dip < 0.6 * Math.min(smooth[i], smooth[last])) { peaks++; last = i; dip = Infinity; }
    else if (smooth[i] > smooth[last]) last = i;
  }
  let words;
  if (peaks >= 3) words = `${peaks} pulses`;
  else if (spread < 0.25) words = 'steady pace';
  else if (half < 0.4) words = 'fast start, slow settle';
  else if (half > 0.6) words = 'slow start, fast finish';
  else words = 'slow start and settle';
  return { digits, words, half: round(half, 2), spread: round(spread, 2) };
}

/**
 * Everything that happens in the picture: its cuts, its shots, and in each shot the stretches where it holds still and
 * the changes between them, each with where in the frame it happens and its pace.
 * @param {{ d: number[], cells: Float32Array[], hist: Float32Array[] }} m @param {{ fps: number, width: number, height: number }} v
 */
function analyse(m, { fps, width, height }) {
  const n = m.d.length;
  const cuts = findCuts(m);
  const cutSet = new Set(cuts);
  /* a frame changes when the frame does as a whole, or any one cell of it does: a few letters typed count */
  const floor = stillFloor(m.d, cutSet);
  const peak = m.cells.map((c) => Math.max(...c));
  const cellFloor = Math.max(1.2, stillFloor(peak, cutSet) * 2);
  const active = m.d.map((x, i) => i > 0 && !cutSet.has(i) && (x > floor || peak[i] > cellFloor));
  /* close gaps of a frame or two inside a change */
  for (let i = 1; i < n - 1; i++) {
    if (active[i] || cutSet.has(i)) continue;
    let j = i;
    while (j < n && !active[j] && !cutSet.has(j) && j - i < 2) j++;
    if (j < n && active[j] && active[i - 1] && j - i <= 2) for (let k = i; k < j; k++) active[k] = true;
  }
  const bounds = [0, ...cuts, n];
  const shots = [];
  /** @type {any[]} */ const changes = [];
  /** @type {any[]} */ const holds = [];
  for (let s = 0; s < bounds.length - 1; s++) {
    const a = bounds[s];
    const b = bounds[s + 1];
    const shot = { from: floorMs(a / fps), to: floorMs(b / fps), firstFrame: a, holds: /** @type {any[]} */ ([]), changes: /** @type {any[]} */ ([]) };
    let i = a + 1;
    let stillFrom = a;
    while (i < b) {
      if (!active[i]) { i++; continue; }
      let j = i;
      while (j + 1 < b && active[j + 1]) j++;
      if (j - i + 1 >= 1) {
        if (i - 1 - stillFrom >= Math.max(3, Math.round(fps * 0.2))) shot.holds.push(hold(stillFrom, i - 1));
        const change = describeChange(m, i, j, { fps, width, height, a, b });
        if (change) shot.changes.push(change);
        stillFrom = j;
      }
      i = j + 1;
    }
    if (b - 1 - stillFrom >= Math.max(3, Math.round(fps * 0.2))) shot.holds.push(hold(stillFrom, b - 1));
    shots.push(shot);
    changes.push(...shot.changes);
    holds.push(...shot.holds);
  }
  function hold(/** @type {number} */ x, /** @type {number} */ y) {
    return { from: round(x / fps), to: round(y / fps), look: round(Math.round((x + y) / 2) / fps) };
  }
  return { fps, frames: n, floor: round(floor, 2), cellFloor: round(cellFloor, 2), cuts: cuts.map((i) => ({ at: floorMs(i / fps), frame: i })), shots, changes, holds, active };
}

/**
 * One change: frames i to j change, so the picture of frame i − 1 becomes that of frame j.
 * @param {{ d: number[], cells: Float32Array[], hist: Float32Array[] }} m @param {number} i @param {number} j
 * @param {{ fps: number, width: number, height: number, a: number, b: number }} o
 */
function describeChange(m, i, j, { fps, width, height }) {
  const sums = new Float32Array(GRID * GRID);
  for (let k = i; k <= j; k++) for (let c = 0; c < sums.length; c++) sums[c] += m.cells[k][c];
  const top = Math.max(...sums);
  let x0 = GRID, y0 = GRID, x1 = -1, y1 = -1, count = 0;
  for (let c = 0; c < sums.length; c++) {
    if (sums[c] < 0.2 * top) continue;
    count++;
    const x = c % GRID;
    const y = Math.floor(c / GRID);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  /* its pace: the change of the cells it happens in, frame by frame */
  const pace = [];
  for (let k = i; k <= j; k++) {
    let v = 0, on = 0;
    for (let c = 0; c < sums.length; c++) if (sums[c] >= 0.2 * top) { v += m.cells[k][c]; on++; }
    pace.push(on ? v / on : 0);
  }
  const { digits, words } = describePace(pace);
  const whole = count >= GRID * GRID * 0.7;
  const before = m.hist[Math.max(0, i - 1)];
  const after = m.hist[j];
  const long = (j - i + 1) / fps > 3;
  const kind = whole && long ? 'continuous' : whole && histDistance(before, after) > 0.25 ? 'whole picture' : 'change';
  return {
    from: round((i - 1) / fps),
    to: round(j / fps),
    frames: [i - 1, j],
    region: {
      x: Math.round((x0 / GRID) * width), y: Math.round((y0 / GRID) * height),
      w: Math.round(((x1 - x0 + 1) / GRID) * width), h: Math.round(((y1 - y0 + 1) / GRID) * height),
      cells: [...sums].map((v) => v >= 0.2 * top),
    },
    pace: digits,
    shape: words,
    kind,
  };
}

/** Where in the frame a region is, in a few words. @param {{ x: number, y: number, w: number, h: number }} r @param {number} width @param {number} height */
function place(r, width, height) {
  if (r.w >= width * 0.85 && r.h >= height * 0.85) return 'whole frame';
  const cx = (r.x + r.w / 2) / width;
  const cy = (r.y + r.h / 2) / height;
  const across = cx < 0.36 ? 'left' : cx > 0.64 ? 'right' : 'centre';
  const down = cy < 0.36 ? 'top' : cy > 0.64 ? 'bottom' : 'middle';
  return across === 'centre' && down === 'middle' ? 'centre' : `${down} ${across}`;
}

// ---------------------------------------------------------------- what happens in the sound

/** In-place radix-2 FFT. @param {Float64Array} re @param {Float64Array} im */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

/**
 * The sound's hits (onsets: where new sound starts, from the rise of its spectrum), its quiet stretches, and its
 * tempo and beats when it has a steady one.
 * @param {Float32Array} samples
 */
function listen(samples) {
  const hann = Float64Array.from({ length: WINDOW }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WINDOW));
  const frames = Math.floor((samples.length - WINDOW) / HOP) + 1;
  const flux = new Float64Array(frames);
  const level = new Float64Array(frames);
  let previous = new Float64Array(WINDOW / 2);
  const re = new Float64Array(WINDOW);
  const im = new Float64Array(WINDOW);
  for (let f = 0; f < frames; f++) {
    let power = 0;
    for (let i = 0; i < WINDOW; i++) {
      const s = samples[f * HOP + i];
      re[i] = s * hann[i];
      im[i] = 0;
      power += s * s;
    }
    level[f] = 10 * Math.log10(power / WINDOW + 1e-12);
    fft(re, im);
    const mag = new Float64Array(WINDOW / 2);
    let rise = 0;
    for (let k = 0; k < WINDOW / 2; k++) {
      mag[k] = Math.log1p(100 * Math.hypot(re[k], im[k]));
      if (f > 0) rise += Math.max(0, mag[k] - previous[k]);
    }
    flux[f] = rise;
    previous = mag;
  }
  const hopTime = HOP / RATE;
  const top = Math.max(...flux, 1e-9);
  /* a hit: the rise is the largest around it and well over what is usual near it */
  /** @type {Array<{ at: number, strength: number }>} */ const hits = [];
  for (let f = 1; f < frames - 1; f++) {
    let biggest = true;
    for (let k = Math.max(0, f - 4); k <= Math.min(frames - 1, f + 4); k++) if (flux[k] > flux[f]) { biggest = false; break; }
    if (!biggest) continue;
    const near = [];
    for (let k = Math.max(0, f - 40); k <= Math.min(frames - 1, f + 10); k++) near.push(flux[k]);
    if (flux[f] < median(near) * 1.5 + 0.08 * top || level[f] < -60) continue;
    const last = hits[hits.length - 1];
    if (last && f * hopTime - last.at < 0.06) continue;
    hits.push({ at: round(f * hopTime + WINDOW / RATE / 4), strength: round(flux[f] / top, 2) });
  }
  /* quiet: 0.3 s or more under -50 dBFS */
  /** @type {Array<{ from: number, to: number }>} */ const quiet = [];
  let q = -1;
  for (let f = 0; f <= frames; f++) {
    const silent = f < frames && level[f] < -50;
    if (silent && q < 0) q = f;
    if (!silent && q >= 0) {
      if ((f - q) * hopTime >= 0.3) quiet.push({ from: round(q * hopTime), to: round(f * hopTime) });
      q = -1;
    }
  }
  /* tempo: the beat period whose repeats line up the rises best, 60 to 180 a minute, nearer 120 preferred */
  const mean = flux.reduce((s, x) => s + x, 0) / frames;
  const centred = Float64Array.from(flux, (x) => x - mean);
  const lagOf = (/** @type {number} */ bpm) => Math.round(60 / bpm / hopTime);
  let best = 0, bestScore = -Infinity, zero = 0;
  for (let i = 0; i < frames; i++) zero += centred[i] * centred[i];
  /** @type {Map<number, number>} */ const ac = new Map();
  for (let lag = lagOf(180); lag <= lagOf(60); lag++) {
    let s = 0;
    for (let i = 0; i + lag < frames; i++) s += centred[i] * centred[i + lag];
    s /= frames - lag;
    ac.set(lag, s);
    const bpm = 60 / (lag * hopTime);
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.9) ** 2);
    if (s * prior > bestScore) { bestScore = s * prior; best = lag; }
  }
  const clarity = zero > 0 ? (/** @type {number} */ (ac.get(best)) * frames) / zero : 0;
  /** @type {{ bpm: number, clarity: number, beats: number[] } | null} */ let tempo = null;
  if (best && clarity > 0.12 && frames * hopTime > 4) {
    let phase = 0, phaseScore = -Infinity;
    for (let p = 0; p < best; p++) {
      let s = 0;
      for (let i = p; i < frames; i += best) s += flux[i];
      if (s > phaseScore) { phaseScore = s; phase = p; }
    }
    const beats = [];
    for (let i = phase; i < frames; i += best) beats.push(round(i * hopTime + WINDOW / RATE / 4));
    tempo = { bpm: round(60 / (best * hopTime), 1), clarity: round(clarity, 2), beats };
  }
  return { hits, quiet, tempo };
}

// ---------------------------------------------------------------- study

/** @param {string} file @param {string} [out] */
async function study(file, out) {
  const video = probe(file);
  const size = analysisSize(video.width, video.height);
  const [m, camera, lines] = /** @type {[any, Awaited<ReturnType<typeof measureCamera>>, Awaited<ReturnType<typeof readText>>]} */ (await Promise.all([
    readFrames(file, { fps: video.fps, ...size }), measureCamera(file, video), readText(file, video),
  ]));
  const pic = analyse(m, video);
  const samples = video.sound ? await readSound(file) : null;
  const sound = samples ? listen(samples) : null;
  const kinds = samples ? soundKinds(samples) : [];
  const loud = video.sound ? loudness(file) : null;
  const vtt = transcriptOf(file);
  const words = existsSync(vtt) ? vttWords(readFileSync(vtt, 'utf8')) : null;
  const folder = resolve(out ?? join(dirname(file), basename(file, extname(file))));
  mkdirSync(folder, { recursive: true });

  /* each shot's camera: the steps between its own frames; and what its middle frame's pixels say of how it was made */
  const middles = pic.shots.map((shot) => Math.round((shot.firstFrame + Math.max(shot.firstFrame + 1, Math.round(shot.to * video.fps))) / 2));
  const firsts = pic.shots.map((shot) => {
    const last = Math.max(shot.firstFrame + 1, Math.round(shot.to * video.fps));
    return Math.min(last - 1, shot.firstFrame + Math.min(2, Math.floor((last - shot.firstFrame) / 4)));
  });
  const look = shortSide(video.width, video.height, 360);
  const unpicked = (/** @type {Error} */ e) => { console.error(`measure: the shots' pictures could not be taken: ${String(e.message).slice(0, 300)}`); return new Map(); };
  const picked = await pickFrames(file, [...middles, ...firsts], look.w, look.h).catch(unpicked);
  /* four frames across each shot, for its strip: near its start, a third in, two thirds in, near its end */
  const across = pic.shots.map((shot, k) => {
    const last = Math.max(shot.firstFrame + 1, Math.round(shot.to * video.fps));
    const n = last - shot.firstFrame;
    return [firsts[k], shot.firstFrame + Math.floor(n / 3), shot.firstFrame + Math.floor((2 * n) / 3), Math.max(shot.firstFrame, last - 1 - Math.min(2, Math.floor(n / 4)))];
  });
  const small = shortSide(video.width, video.height, 180);
  const pickedSmall = await pickFrames(file, across.flat(), small.w, small.h).catch(unpicked);
  const shots = pic.shots.map((shot, k) => {
    const last = Math.max(shot.firstFrame + 1, Math.round(shot.to * video.fps));
    const steps = camera.steps.slice(shot.firstFrame, last - 1);
    const px = picked.get(middles[k]);
    const traits = px ? pictureTraits(px, look.w, look.h) : null;
    const cadence = repeatCadence(m.d, shot.firstFrame, last);
    return {
      ...shot, camera: steps.length ? describeCamera(cameraPath(steps, camera.w, camera.h), video.fps) : null,
      made: traits ? { ...traits, repeats: cadence, kind: madeKind(traits), words: madeHint(traits, cadence) } : null,
    };
  });
  /* a picture moving inside a frame that holds still (a screenshot pushed in between a template's title and captions)
     is measured inside that frame: measured whole, the still parts hold its move back */
  for (const shot of shots) {
    const cam = shot.camera;
    if (!cam || cam.residual < MOVING || shot.to - shot.from < 0.4) continue;
    const box = await stillFrame(file, video, shot.from, shot.to).catch(() => null);
    if (!box) continue;
    const inner = await measureCamera(file, video, { from: shot.from, to: shot.to, box }).catch(() => null);
    if (!inner?.steps.length) continue;
    const said = describeCamera(cameraPath(inner.steps, inner.w, inner.h), video.fps);
    if (said.words.startsWith('camera not measurable') || said.residual >= cam.residual) continue;
    const at = `x ${Math.round(box.x * 100)}–${Math.round((box.x + box.w) * 100)}%, y ${Math.round(box.y * 100)}–${Math.round((box.y + box.h) * 100)}%`;
    shot.camera = { ...said, words: `inside a frame that holds still (${at}): ${said.words.replace(/; if a part moves on its own[^)]*\)/, ')')}`, box: { x: round(box.x, 3), y: round(box.y, 3), w: round(box.w, 3), h: round(box.h, 3) }, whole: cam };
  }
  const groups = textGroups(lines);
  for (const g of groups.slice(0, 4)) {
    const longest = lines.filter((l) => Math.abs(l.y - g.y) < 0.05).sort((x, y) => (y.to - y.from) - (x.to - x.from))[0];
    if (longest) Object.assign(g, { colours: await textColours(file, (longest.from + longest.to) / 2, longest, video) });
  }
  const voice = stretchesOf(kinds, 'voice', video.duration);
  const music = stretchesOf(kinds, 'music', video.duration);
  const heard = kinds.filter((k) => k.kind !== 'quiet').length || 1;
  const share = (/** @type {string} */ kind) => kinds.filter((k) => k.kind === kind).length / heard;

  const { active, ...picture } = pic;
  const json = {
    file: resolve(file),
    width: video.width, height: video.height, fps: video.fps, duration: round(video.duration), frames: pic.frames,
    picture: { ...picture, changes: undefined, holds: undefined, shots: shots.map((s) => ({ ...s, changes: s.changes.map(({ region: { cells, ...r }, ...c }) => ({ ...c, region: r })) })) },
    text: { groups, lines },
    sound: sound && { ...sound, loudness: loud, voice, music, kinds },
    words,
  };
  writeFileSync(join(folder, 'study.json'), `${JSON.stringify(json, null, 1)}\n`);
  const boards = shotPictures(shots, picked, middles, firsts, look, video, folder);
  shotStrips(shots, pickedSmall, across, small, video.fps, folder);
  const pct = (/** @type {number} */ x) => `${round(x * 100, 1)}%`;
  const lines2 = [
    `# ${basename(file)}`,
    '',
    `${video.width}×${video.height}, ${video.fps} fps, ${fmt(video.duration)} s (${pic.frames} frames), ${video.sound ? 'with sound' : 'no sound'}.`,
    'Times are seconds from the start; a cut\'s time is the whole millisecond at or before its frame (n ÷ fps), where a clip can start.',
    'A change "from a to b" turns the picture at a into the picture at b. Pace: how much the picture changes each frame across it, in ten steps (9 its fastest).',
    'Camera: how the picture moves in the frame over the shot (a still pushed in, a pan, a hand-held shake); "things move" when more than the camera does.',
    '',
    '## Storyboard',
    '',
    boards.length
      ? `${boards.map((b) => relative(folder, b)).join(', ')}: every shot's middle frame with its number, start and length. The band under each says how its pixels were made: `
        + 'blue drawn or rendered, green photographic, teal smooth and grainless, grey mixed, purple frames repeating as generated video\'s do. '
        + 'Each shot\'s first and middle frames: shots/NN-first.jpg and shots/NN.jpg (NN its number), for a shot table; '
        + 'shots/NN-strip.jpg, four frames across it with their times, to see what changes in it.'
      : 'Could not be drawn.',
    '',
    `## Cuts (${pic.cuts.length})`,
    '',
    pic.cuts.length ? pic.cuts.map((c) => `${fmt(c.at)} (frame ${c.frame})`).join(' · ') : 'None: one shot.',
    '',
  ];
  shots.forEach((shot, k) => {
    lines2.push(`## Shot ${k + 1}: ${fmt(shot.from)}–${fmt(shot.to)}`, '');
    if (shot.camera) lines2.push(`- camera: ${shot.camera.words}`);
    if (shot.made) lines2.push(`- made: ${shot.made.words}`);
    const nn = String(k + 1).padStart(2, '0');
    lines2.push(`- pictures: shots/${nn}-first.jpg, shots/${nn}.jpg, shots/${nn}-strip.jpg`);
    const events = [
      ...shot.holds.map((h) => ({ at: h.from, line: `- holds ${fmt(h.from)}–${fmt(h.to)} (look at ${fmt(h.look)})` })),
      ...shot.changes.map((c) => ({
        at: c.from,
        line: `- ${c.kind === 'change' ? 'changes' : c.kind === 'continuous' ? 'moves throughout' : 'the whole picture changes'} ${fmt(c.from)}–${fmt(c.to)}`
          + `, ${place(c.region, video.width, video.height)} (x ${c.region.x}–${c.region.x + c.region.w}, y ${c.region.y}–${c.region.y + c.region.h})`
          + `, pace ${c.pace}, ${c.shape}`,
      })),
    ].sort((a, b) => a.at - b.at);
    lines2.push(...(events.length ? events.map((e) => e.line) : ['- nothing measured inside it']), '');
  });
  lines2.push('## Text on screen', '');
  if (!groups.length) lines2.push('None found (lines of sharp-edged text; small or soft text may be missed).');
  const singles = groups.filter((g) => g.lines === 1).sort((x, y) => (y.to - y.from) - (x.to - x.from));
  const listed = [...groups.filter((g) => g.lines > 1), ...singles.slice(0, 10)];
  for (const g of listed) {
    const what = g.lines >= 3 ? `${g.lines} lines, one after another (captions, likely)` : g.lines === 1 ? 'one line (a title or label, likely)' : `${g.lines} lines`;
    const colours = /** @type {any} */ (g).colours;
    lines2.push(`- ${what}: ${pct(g.y)}–${pct(g.y + g.height)} down, ${g.across}; a line ${g.lineHeight} px high (${pct(g.short)} of the short side)`
      + `${colours ? `; light ${colours.light} against dark ${colours.dark} at its edges` : ''}; ${g.enter}; ${fmt(g.from)}–${fmt(g.to)}, each ${g.each[0]}–${g.each[1]} s`
      + `${g.changes.length ? `; next line at ${g.changes.slice(0, 24).map(fmt).join(', ')}${g.changes.length > 24 ? ` and ${g.changes.length - 24} more` : ''}` : ''}`);
  }
  if (singles.length > 10) lines2.push(`- and ${singles.length - 10} more single lines (study.json)`);
  lines2.push('', '## Sound', '');
  if (!sound) lines2.push(video.sound ? 'Could not be read.' : 'None.');
  else {
    if (loud?.lufs != null) lines2.push(`Loudness ${loud.lufs} LUFS${loud.peak != null ? `, peak ${loud.peak} dBFS` : ''}.`, '');
    lines2.push(voice.length
      ? `A voice, speaking or singing (its pitch glides as a voice's does), ${pct(share('voice'))} of what is heard: ${voice.map((x) => `${fmt(x.from)}–${fmt(x.to)}`).join(' · ')}.`
      : 'No voice (no pitch that glides as a voice\'s does).');
    lines2.push(music.length
      ? `Music (notes held, then jumping to the next), ${pct(share('music'))} of what is heard: ${music.map((x) => `${fmt(x.from)}–${fmt(x.to)}`).join(' · ')}${voice.length ? '; music under a voice is not told apart' : ''}.`
      : `No music${voice.length ? ' heard apart from the voice (music under a voice is not told apart)' : ''}.`);
    if (words) lines2.push('', `Words (${basename(vtt)}): ${words.length} timed; the first: ${words.slice(0, 12).map((w) => `${fmt(w.t)} ${w.text}`).join(' · ')}`);
    else lines2.push(`Words: not read; to time them, \`npx openfilm media get asr --src ${file}\` (or any transcriber writing ${basename(vtt)} beside it).`);
    lines2.push('');
    if (sound.tempo) lines2.push(`A steady beat: ${sound.tempo.bpm} a minute (clarity ${sound.tempo.clarity}), the first at ${fmt(sound.tempo.beats[0])}, then every ${fmt(60 / sound.tempo.bpm)} s.`);
    else lines2.push('No steady beat.');
    const strong = sound.hits.filter((h) => h.strength >= 0.5);
    lines2.push('', `Hits: ${sound.hits.length}, every one in study.json. The strongest (strength 0.5 to 1): ${strong.map((h) => `${fmt(h.at)} (${h.strength})`).join(' · ') || 'none'}`);
    if (sound.quiet.length) lines2.push('', `Quiet: ${sound.quiet.map((q) => `${fmt(q.from)}–${fmt(q.to)}`).join(' · ')}`);
  }
  lines2.push('');
  writeFileSync(join(folder, 'study.md'), lines2.join('\n'));
  console.log(`${pic.cuts.length} cuts, ${pic.changes.length} changes, ${pic.holds.length} holds, ${lines.length} lines of text${sound ? `, ${sound.hits.length} sound hits${sound.tempo ? `, ${sound.tempo.bpm} bpm` : ''}${voice.length ? ', a voice' : ', no voice'}${music.length ? ', music' : ''}` : ''}`);
  console.log(`→ ${relative(process.cwd(), join(folder, 'study.md')) || join(folder, 'study.md')}`);
}

/** The colour of the band under a shot on the storyboard, by how its pixels were made. */
const MADE_COLOUR = /** @type {Record<string, number[]>} */ ({ drawn: [66, 133, 244], photo: [52, 168, 83], smooth: [0, 172, 193], mixed: [150, 150, 150], repeats: [171, 71, 188] });

/** Rgb pixels at half the size, each the mean of four. @param {Uint8Array} px @param {number} w @param {number} h */
function halfRgb(px, w, h) {
  const W = w >> 1, H = h >> 1, out = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      for (let c = 0; c < 3; c++) {
        const i = ((2 * y) * w + 2 * x) * 3 + c;
        out[(y * W + x) * 3 + c] = (px[i] + px[i + 3] + px[i + w * 3] + px[i + w * 3 + 3] + 2) >> 2;
      }
    }
  }
  return { px: out, w: W, h: H };
}

/** Rgb pixels written as jpegs, one ffmpeg for all, in order: names[k] gets frames[k]. */
function writeJpegs(/** @type {Uint8Array[]} */ frames, /** @type {number} */ w, /** @type {number} */ h, /** @type {string[]} */ names) {
  if (!frames.length) return;
  const dir = dirname(names[0]);
  const tmp = join(dir, `.pictures-${process.pid}`);
  mkdirSync(tmp, { recursive: true });
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${w}x${h}`, '-i', '-', '-q:v', '4', '-start_number', '0', join(tmp, '%05d.jpg')], { input: Buffer.concat(frames.map((f) => Buffer.from(f.buffer, f.byteOffset, f.byteLength))), maxBuffer: 1 << 26 });
  if (r.status === 0) frames.forEach((_, k) => { try { renameSync(join(tmp, `${String(k).padStart(5, '0')}.jpg`), names[k]); } catch {} });
  rmSync(tmp, { recursive: true, force: true });
}

/**
 * Each shot's first and middle frames as pictures (shots/NN-first.jpg, shots/NN.jpg), and a storyboard: every shot's
 * middle frame with its number, start and length, over a band in the colour of how it was made. → the storyboards.
 */
function shotPictures(/** @type {any[]} */ shots, /** @type {Map<number, Uint8Array>} */ picked, /** @type {number[]} */ middles, /** @type {number[]} */ firsts, /** @type {{ w: number, h: number }} */ look, /** @type {{ width: number, height: number }} */ video, /** @type {string} */ folder) {
  const dir = join(folder, 'shots');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const nn = (/** @type {number} */ k) => String(k + 1).padStart(2, '0');
  const frames = [], names = [];
  shots.forEach((_, k) => {
    const a = picked.get(firsts[k]), b = picked.get(middles[k]);
    if (a) { frames.push(a); names.push(join(dir, `${nn(k)}-first.jpg`)); }
    if (b) { frames.push(b); names.push(join(dir, `${nn(k)}.jpg`)); }
  });
  writeJpegs(frames, look.w, look.h, names);

  const upright = video.height > video.width;
  const cols = upright ? 10 : 6, gap = 6, band = 10, k = 2;
  const tiles = shots.map((shot, i) => {
    const px = picked.get(middles[i]);
    return px ? { shot, i, ...halfRgb(px, look.w, look.h) } : null;
  }).filter((t) => t !== null);
  if (!tiles.length) return [];
  const tw = tiles[0].w, th = tiles[0].h;
  const rowH = th + band + gap;
  const perBoard = cols * Math.max(1, Math.floor(2400 / rowH));
  const written = [];
  for (let s = 0; s * perBoard < tiles.length; s++) {
    const part = tiles.slice(s * perBoard, (s + 1) * perBoard);
    const rows = Math.ceil(part.length / cols);
    const W = cols * tw + (cols + 1) * gap, H = rows * rowH + gap;
    const px = new Uint8Array(W * H * 3).fill(28);
    for (const t of part) {
      const n = part.indexOf(t);
      const ox = gap + (n % cols) * (tw + gap), oy = gap + Math.floor(n / cols) * rowH;
      for (let y = 0; y < th; y++) px.set(t.px.subarray(y * tw * 3, (y + 1) * tw * 3), ((oy + y) * W + ox) * 3);
      const made = t.shot.made;
      const colour = MADE_COLOUR[made?.repeats && made.repeats.count >= 3 && made.repeats.share >= 0.12 ? 'repeats' : made?.kind ?? 'mixed'] ?? MADE_COLOUR.mixed;
      for (let y = oy + th; y < oy + th + band; y++) for (let x = ox; x < ox + tw; x++) px.set(colour, (y * W + x) * 3);
      writeOn(px, W, H, ox + 2, oy + 2, `#${t.i + 1} ${t.shot.from.toFixed(1)}s`, k);
      const len = `${(t.shot.to - t.shot.from).toFixed(1)}s`;
      writeOn(px, W, H, ox + tw - (len.length * 6 + 2) * k - 2, oy + th - 9 * k - 2, len, k);
    }
    const name = join(folder, `storyboard${tiles.length > perBoard ? `-${s + 1}` : ''}.jpg`);
    const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-i', '-', '-q:v', '3', name], { input: px, maxBuffer: 1 << 26 });
    if (r.status === 0) written.push(name);
  }
  return written;
}

/**
 * Each shot's strip, shots/NN-strip.jpg: its four frames side by side, each with its time.
 * @param {any[]} shots @param {Map<number, Uint8Array>} picked @param {number[][]} across @param {{ w: number, h: number }} size @param {number} fps @param {string} folder
 */
function shotStrips(shots, picked, across, size, fps, folder) {
  const gap = 4, k = 2;
  const W = 4 * size.w + 5 * gap, H = size.h + 2 * gap;
  const strips = [], names = [];
  shots.forEach((_, i) => {
    const px = new Uint8Array(W * H * 3).fill(28);
    let any = false;
    across[i].forEach((n, j) => {
      const f = picked.get(n);
      if (!f) return;
      any = true;
      const ox = gap + j * (size.w + gap);
      for (let y = 0; y < size.h; y++) px.set(f.subarray(y * size.w * 3, (y + 1) * size.w * 3), ((gap + y) * W + ox) * 3);
      writeOn(px, W, H, ox + 2, gap + 2, `${(n / fps).toFixed(2)}s`, k);
    });
    if (any) { strips.push(px); names.push(join(folder, 'shots', `${String(i + 1).padStart(2, '0')}-strip.jpg`)); }
  });
  if (strips.length) writeJpegs(strips, W, H, names);
}

// ---------------------------------------------------------------- compare

/** How alike two grey pictures are: SSIM over 8×8 blocks, 1 the same. @param {Uint8Array} a @param {Uint8Array} b @param {number} w @param {number} h */
function ssim(a, b, w, h) {
  const C1 = (0.01 * 255) ** 2;
  const C2 = (0.03 * 255) ** 2;
  let total = 0, blocks = 0;
  for (let by = 0; by + 8 <= h; by += 4) {
    for (let bx = 0; bx + 8 <= w; bx += 4) {
      let ma = 0, mb = 0;
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { const i = (by + y) * w + bx + x; ma += a[i]; mb += b[i]; }
      ma /= 64; mb /= 64;
      let va = 0, vb = 0, cov = 0;
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
        const i = (by + y) * w + bx + x;
        va += (a[i] - ma) ** 2; vb += (b[i] - mb) ** 2; cov += (a[i] - ma) * (b[i] - mb);
      }
      va /= 63; vb /= 63; cov /= 63;
      total += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
      blocks++;
    }
  }
  return blocks ? total / blocks : 1;
}

/** How alike two colour pictures are: 1 less their mean difference. @param {Uint8Array} a @param {Uint8Array} b */
const colourMatch = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return 1 - s / a.length / 255;
};

/* a palette's bins: 12 hues × 2 saturations × 3 brightnesses for colours, and 4 brightnesses for greys */
const BINS_COLOUR = 72;
/** A colour picture's palette: the share of its pixels in each bin, by hue, saturation and brightness. @param {Uint8Array} rgb */
function palette(rgb) {
  const bins = new Float64Array(BINS_COLOUR + 4);
  for (let i = 0; i < rgb.length; i += 3) {
    const r = rgb[i] / 255, g = rgb[i + 1] / 255, b = rgb[i + 2] / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    const sat = max ? d / max : 0;
    if (sat < 0.06 || d < 0.03) { bins[BINS_COLOUR + Math.min(3, Math.floor(max * 4))]++; continue; }
    let hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    hue = (hue * 60 + 360) % 360;
    bins[(Math.floor(hue / 30) * 2 + (sat < 0.35 ? 0 : 1)) * 3 + Math.min(2, Math.floor(max * 3))]++;
  }
  const n = rgb.length / 3;
  for (let q = 0; q < bins.length; q++) bins[q] /= n;
  return bins;
}

/** A grey picture's layout: where it is light and dark, as a 16 × 9 grid of mean brightness. @param {Uint8Array} g @param {number} w @param {number} h */
function layout(g, w, h) {
  const out = new Float64Array(16 * 9);
  const count = new Float64Array(16 * 9);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = Math.min(8, Math.floor((y * 9) / h)) * 16 + Math.min(15, Math.floor((x * 16) / w));
      out[c] += g[y * w + x];
      count[c]++;
    }
  }
  for (let c = 0; c < out.length; c++) out[c] /= count[c] || 1;
  return [...out];
}

/** Pearson correlation of two series of the same length. @param {number[]} a @param {number[]} b */
function correlation(a, b) {
  const n = Math.min(a.length, b.length);
  if (n < 3) return 0;
  const ma = a.slice(0, n).reduce((s, x) => s + x, 0) / n;
  const mb = b.slice(0, n).reduce((s, x) => s + x, 0) / n;
  let cov = 0, va = 0, vb = 0;
  for (let i = 0; i < n; i++) { cov += (a[i] - ma) * (b[i] - mb); va += (a[i] - ma) ** 2; vb += (b[i] - mb) ** 2; }
  return va && vb ? cov / Math.sqrt(va * vb) : 0;
}

/**
 * Each reference time matched to a remake time within `within` seconds, each used once: the closest pairs first, so a
 * moment one of them lacks does not pull its neighbours' partners away.
 * @param {number[]} ref @param {number[]} remake @param {number} within
 */
function match(ref, remake, within) {
  /** @type {[number, number, number][]} */ const candidates = [];
  for (let i = 0; i < ref.length; i++) {
    for (let j = 0; j < remake.length; j++) {
      const off = remake[j] - ref[i];
      if (Math.abs(off) <= within) candidates.push([Math.abs(off), i, j]);
    }
  }
  candidates.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const mineUsed = new Set(), refUsed = new Map();
  for (const [, i, j] of candidates) {
    if (refUsed.has(i) || mineUsed.has(j)) continue;
    refUsed.set(i, j);
    mineUsed.add(j);
  }
  const pairs = [];
  const missing = [];
  ref.forEach((t, i) => {
    const j = refUsed.get(i);
    if (j === undefined) missing.push(t);
    else pairs.push({ ref: t, remake: remake[j], off: remake[j] - t });
  });
  const extra = remake.filter((_, j) => !mineUsed.has(j));
  return { pairs, missing, extra };
}

/** A side-by-side picture, the reference at `a` on the left and the remake at `b` on the right. */
function sideBySide(/** @type {string} */ refFile, /** @type {number} */ a, /** @type {string} */ remakeFile, /** @type {number} */ b, /** @type {string} */ out, /** @type {{ width: number, height: number }} */ v) {
  const long = 640;
  const pw = v.width >= v.height ? long : Math.round((long * v.width) / v.height / 2) * 2;
  const ph = v.width >= v.height ? Math.round((long * v.height) / v.width / 2) * 2 : long;
  const fit = `scale=${pw}:${ph}:force_original_aspect_ratio=decrease,pad=${pw}:${ph}:-1:-1:color=gray`;
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-ss', String(a), '-i', refFile, '-ss', String(b), '-i', remakeFile,
    '-filter_complex', `[0:v]${fit}[a];[1:v]${fit}[b];[a][b]hstack=inputs=2`, '-frames:v', '1', out], { encoding: 'utf8' });
  return r.status === 0;
}

// ---------------------------------------------------------------- the reference in the remake

/* frames are hashed squeezed to this square, whatever their shape */
const SIDE = 256;
/* a frame of the reference: hashes this close (of 63 bits), then high-passed pixels this alike, on a frame with this much detail */
const HASH_NEAR = 12;
const PIXEL_ALIKE = 0.8;
const DETAIL = 6;
/* its sound, at 16 kHz with a 32 ms window every 10 ms: this many landmarks at one offset within LEAK_SPAN seconds */
const LEAK_RATE = 16000;
const LEAK_WINDOW = 512;
const LEAK_HOP = 160;
const LEAK_BINS = LEAK_WINDOW / 2 + 1;
const LANDMARKS = 12;
const LEAK_SPAN = 3;
/* a run of its words worth naming, in characters (CJK) or words */
const RUN_CJK = 12;
const RUN_WORDS = 8;

/**
 * @typedef {{ x: number, y: number, w: number, h: number }} Crop
 * @typedef {{ t: number, hash: Uint32Array, small: Uint8Array, cropHash?: Uint32Array, cropSmall?: Uint8Array }} Print
 * @typedef {{ t: number, end: number, text: string }} Word
 */

/** Box-averages `crop` of a size × size grey picture into out × out. @param {Uint8Array} src @param {number} size @param {Crop} crop @param {number} out */
function shrink(src, size, crop, out) {
  const dst = new Uint8Array(out * out);
  const x0 = crop.x * size, y0 = crop.y * size, cw = (crop.w * size) / out, ch = (crop.h * size) / out;
  for (let oy = 0; oy < out; oy++) {
    const ya = Math.floor(y0 + oy * ch), yb = Math.max(ya + 1, Math.floor(y0 + (oy + 1) * ch));
    for (let ox = 0; ox < out; ox++) {
      const xa = Math.floor(x0 + ox * cw), xb = Math.max(xa + 1, Math.floor(x0 + (ox + 1) * cw));
      let sum = 0;
      for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) sum += src[y * size + x];
      dst[oy * out + ox] = Math.round(sum / ((yb - ya) * (xb - xa)));
    }
  }
  return dst;
}

const COS = Array.from({ length: 8 }, (_, k) => Float64Array.from({ length: 32 }, (_, n) => Math.cos((Math.PI * (2 * n + 1) * k) / 64)));

/** A 63-bit perceptual hash (the lowest 8 × 8 DCT terms against their median, DC left out) of a 32 × 32 picture. @param {Uint8Array} px */
function phash(px) {
  const rows = new Float64Array(32 * 8);
  for (let y = 0; y < 32; y++) {
    for (let k = 0; k < 8; k++) {
      let s = 0;
      for (let x = 0; x < 32; x++) s += px[y * 32 + x] * COS[k][x];
      rows[y * 8 + k] = s;
    }
  }
  const terms = new Float64Array(64);
  for (let ky = 0; ky < 8; ky++) {
    for (let kx = 0; kx < 8; kx++) {
      let s = 0;
      for (let y = 0; y < 32; y++) s += COS[ky][y] * rows[y * 8 + kx];
      terms[ky * 8 + kx] = s;
    }
  }
  const middle = [...terms.subarray(1)].sort((a, b) => a - b)[31];
  const hash = new Uint32Array(2);
  for (let i = 1; i < 64; i++) if (terms[i] > middle) hash[i >> 5] |= 1 << (i & 31);
  return hash;
}

const bits = (/** @type {number} */ v) => { v -= (v >>> 1) & 0x55555555; v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };
const distance = (/** @type {Uint32Array} */ a, /** @type {Uint32Array} */ b) => bits(a[0] ^ b[0]) + bits(a[1] ^ b[1]);

/**
 * Every frame's hash and 48 × 48 grey copy; `crop` adds those of that part, to find one video shown inside the other.
 * @param {string} file @param {number} fps @param {Crop} [crop] @returns {Promise<Print[]>}
 */
function readPrints(file, fps, crop) {
  return new Promise((done, failed) => {
    const size = SIDE * SIDE;
    const whole = { x: 0, y: 0, w: 1, h: 1 };
    /** @type {Print[]} */ const prints = [];
    const take = (/** @type {Uint8Array} */ g) => {
      /** @type {Print} */
      const print = { t: prints.length / fps, hash: phash(shrink(g, SIDE, whole, 32)), small: shrink(g, SIDE, whole, 48) };
      if (crop) { print.cropHash = phash(shrink(g, SIDE, crop, 32)); print.cropSmall = shrink(g, SIDE, crop, 48); }
      prints.push(print);
    };
    const proc = spawn('ffmpeg', ['-v', 'error', '-i', file, '-an', '-vf', `fps=${fps},scale=${SIDE}:${SIDE}:flags=area,format=gray`, '-f', 'rawvideo', '-'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let pending = Buffer.alloc(0);
    let errors = '';
    proc.stdout.on('data', (/** @type {Buffer} */ chunk) => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      let at = 0;
      for (; at + size <= pending.length; at += size) take(pending.subarray(at, at + size));
      pending = pending.subarray(at);
    });
    proc.stderr.on('data', (chunk) => { errors += chunk; });
    proc.on('error', (e) => failed(new Error(`ffmpeg: ${e.message}`)));
    proc.on('close', (code) => (code === 0 ? done(prints) : failed(new Error(`ffmpeg could not read ${file}: ${errors.trim()}`))));
  });
}

/** A 48 × 48 grey picture less its 3 × 3 blur, and how much detail that leaves. @param {Uint8Array} px */
function highPass(px) {
  const out = new Float32Array(48 * 48);
  let energy = 0;
  for (let y = 0; y < 48; y++) {
    for (let x = 0; x < 48; x++) {
      let sum = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const yy = y + dy, xx = x + dx;
          if (yy < 0 || yy >= 48 || xx < 0 || xx >= 48) continue;
          sum += px[yy * 48 + xx];
          n++;
        }
      }
      const v = px[y * 48 + x] - sum / n;
      out[y * 48 + x] = v;
      energy += v * v;
    }
  }
  return { px: out, detail: energy / out.length };
}

const alike = (/** @type {Float32Array} */ a, /** @type {Float32Array} */ b) => {
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { ab += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
};

/** Times within `gap` of each other as spans: where they are in the reference, how many, their best score. */
function spans(/** @type {{ t: number, refT: number, score: number }[]} */ hits, /** @type {number} */ gap) {
  /** @type {{ from: number, to: number, refFrom: number, count: number, score: number }[]} */
  const out = [];
  for (const h of hits.sort((a, b) => a.t - b.t)) {
    const last = out[out.length - 1];
    if (last && h.t - last.to <= gap) { last.to = h.t; last.count++; last.score = Math.max(last.score, h.score); }
    else out.push({ from: h.t, to: h.t, refFrom: h.refT, count: 1, score: h.score });
  }
  return out;
}

/** The remake's frames that are frames of the reference, whole or cropped either way, as spans. @param {Print[]} ref @param {Print[]} remake */
function leakedPictures(ref, remake) {
  const cache = new Map();
  const hp = (/** @type {Uint8Array} */ px) => { let v = cache.get(px); if (!v) cache.set(px, (v = highPass(px))); return v; };
  const hits = [];
  for (const f of remake) {
    let best = { score: 0, refT: 0 };
    for (const [hash, small, refHash, refSmall] of /** @type {any[]} */ ([[f.hash, f.small, 'hash', 'small'], [f.hash, f.small, 'cropHash', 'cropSmall'], [f.cropHash, f.cropSmall, 'hash', 'small']])) {
      if (!hash) continue;
      const mine = hp(small);
      if (mine.detail < DETAIL) continue;
      for (const r of /** @type {any[]} */ (ref)) {
        if (!r[refHash] || distance(hash, r[refHash]) > HASH_NEAR) continue;
        const theirs = hp(r[refSmall]);
        if (theirs.detail < DETAIL) continue;
        const score = alike(mine.px, theirs.px);
        if (score > best.score) best = { score, refT: r.t };
      }
    }
    if (best.score >= PIXEL_ALIKE) hits.push({ t: f.t, refT: best.refT, score: best.score });
  }
  return spans(hits, 0.25);
}

/** Log magnitudes of a sound, one row per step. @param {Float32Array | null} samples */
function spectrum(samples) {
  const steps = samples && samples.length >= LEAK_WINDOW ? Math.floor((samples.length - LEAK_WINDOW) / LEAK_HOP) + 1 : 0;
  const mags = new Float32Array(steps * LEAK_BINS);
  const hann = Float64Array.from({ length: LEAK_WINDOW }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / LEAK_WINDOW));
  const re = new Float64Array(LEAK_WINDOW), im = new Float64Array(LEAK_WINDOW);
  for (let s = 0; s < steps; s++) {
    for (let i = 0; i < LEAK_WINDOW; i++) { re[i] = /** @type {Float32Array} */ (samples)[s * LEAK_HOP + i] * hann[i]; im[i] = 0; }
    fft(re, im);
    for (let f = 0; f < LEAK_BINS; f++) mags[s * LEAK_BINS + f] = Math.log1p((100 * Math.hypot(re[f], im[f])) / (LEAK_WINDOW / 2));
  }
  return { steps, mags };
}

/** Spectral landmarks: pairs of peaks, as key → the steps where they start. @param {{ steps: number, mags: Float32Array }} s */
function landmarks({ steps, mags }) {
  /** @type {{ s: number, f: number, v: number }[][]} */
  const byStep = [];
  for (let s = 0; s < steps; s++) {
    const row = mags.subarray(s * LEAK_BINS, (s + 1) * LEAK_BINS);
    const mean = row.reduce((a, b) => a + b, 0) / LEAK_BINS;
    const local = [];
    for (let f = 6; f < 200; f++) {
      if (row[f] < mean + 0.5) continue;
      let peak = true;
      for (let g = f - 3; g <= f + 3; g++) if (g !== f && row[g] >= row[f]) peak = false;
      if (peak) local.push({ s, f, v: row[f] });
    }
    byStep.push(local.sort((a, b) => b.v - a.v).slice(0, 5));
  }
  const kept = [];
  for (let s = 0; s < steps; s++) {
    for (const p of byStep[s]) {
      let best = true;
      for (let r = Math.max(0, s - 4); r <= Math.min(steps - 1, s + 4) && best; r++) {
        for (const q of byStep[r]) if (q !== p && Math.abs(q.f - p.f) <= 3 && q.v > p.v) { best = false; break; }
      }
      if (best) kept.push(p);
    }
  }
  /** @type {Map<number, number[]>} */
  const keys = new Map();
  for (let i = 0; i < kept.length; i++) {
    let made = 0;
    for (let j = i + 1; j < kept.length && made < 5; j++) {
      const dt = kept[j].s - kept[i].s;
      if (dt > 48) break;
      if (dt < 2 || Math.abs(kept[j].f - kept[i].f) > 32) continue;
      const key = (kept[i].f << 14) | (kept[j].f << 6) | dt;
      const list = keys.get(key);
      if (list) list.push(kept[i].s); else keys.set(key, [kept[i].s]);
      made++;
    }
  }
  return keys;
}

/** The stretches of the remake whose sound is the reference's: many landmarks at one offset. @param {Map<number, number[]>} ref @param {Map<number, number[]>} remake */
function leakedSound(ref, remake) {
  const stepTime = (/** @type {number} */ s) => (s * LEAK_HOP + LEAK_WINDOW / 2) / LEAK_RATE;
  /** @type {Map<number, number[]>} */
  const byOffset = new Map();
  for (const [key, steps] of remake) {
    const theirs = ref.get(key);
    if (!theirs) continue;
    for (const s of steps) {
      for (const r of theirs) {
        const list = byOffset.get(r - s);
        if (list) list.push(s); else byOffset.set(r - s, [s]);
      }
    }
  }
  const span = (LEAK_SPAN * LEAK_RATE) / LEAK_HOP;
  const hits = [];
  for (const [off, steps] of byOffset) {
    const near = [...new Set([...steps, ...(byOffset.get(off - 1) ?? []), ...(byOffset.get(off + 1) ?? [])])].sort((a, b) => a - b);
    if (near.length < LANDMARKS) continue;
    const inside = new Uint8Array(near.length);
    for (let i = 0, j = 0; j < near.length; j++) {
      while (near[j] - near[i] > span) i++;
      if (j - i + 1 >= LANDMARKS) inside.fill(1, i, j + 1);
    }
    near.forEach((s, k) => { if (inside[k]) hits.push({ t: stepTime(s), refT: stepTime(s + off), score: 1 }); });
  }
  return spans(hits, LEAK_SPAN).map((s) => ({ ...s, to: s.to + LEAK_WINDOW / LEAK_RATE }));
}

/** `00:00:01.250` or `00:01.250` → seconds. @param {string} stamp */
const seconds = (stamp) => {
  const parts = stamp.trim().split(':').map(Number);
  return parts.length < 2 || parts.some((n) => !Number.isFinite(n)) ? NaN : parts.reduce((acc, n) => acc * 60 + n, 0);
};

/** The words a WebVTT times: a cue's timestamp tags start its words; a cue without them is one. @param {string} body */
function vttWords(body) {
  /** @type {Word[]} */
  const words = [];
  for (const block of body.replace(/^\uFEFF/, '').replace(/\r/g, '').split(/\n{2,}/)) {
    const rows = block.split('\n');
    const timing = rows.findIndex((r) => r.includes('-->'));
    if (timing < 0 || /^(NOTE|STYLE|REGION)\b/.test(rows[0] ?? '')) continue;
    const [a, b] = rows[timing].split('-->');
    const start = seconds(a), end = seconds(b.trim().split(/\s+/)[0] ?? '');
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    /** @type {Word[]} */
    const cue = [];
    let at = start, fresh = true;
    for (const [, tag, chunk] of rows.slice(timing + 1).join(' ').matchAll(/<([^>]*)>|([^<]+)/g)) {
      if (tag !== undefined) {
        const s = seconds(tag);
        if (Number.isFinite(s)) { at = s; fresh = true; }
        continue;
      }
      const text = chunk.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
      if (!text.trim()) continue;
      if (fresh || !cue.length) cue.push({ t: at, end, text: text.trim() });
      else cue[cue.length - 1].text += text;
      fresh = false;
    }
    cue.forEach((w, i) => { w.end = i + 1 < cue.length ? cue[i + 1].t : Math.max(end, w.t); w.text = w.text.replace(/\s+/g, ' ').trim(); });
    words.push(...cue);
  }
  return words.sort((x, y) => x.t - y.t);
}

/** A media file's transcript: the WebVTT beside it with the same name. @param {string} file */
const transcriptOf = (file) => file.slice(0, file.length - extname(file).length) + '.vtt';

/** film.html's clips: element, file (relative to film.html), in and out points, place, speed, shown, heard. @param {string} html */
function clips(html) {
  const body = readFileSync(html, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  /* attributes; a quoted value may hold a ">" (the person's overrides) */
  const attrs = String.raw`((?:[^>"']|"[^"]*"|'[^']*')*)`;
  const has = (/** @type {string} */ text, /** @type {string} */ name) => new RegExp(`(?:^|\\s)${name}(?=[\\s=>]|$)`).test(text);
  const out = [];
  for (const [, track, inner] of body.matchAll(new RegExp(String.raw`<section\b${attrs}>([\s\S]*?)<\/section>`, 'g'))) {
    for (const [, tag, own] of inner.matchAll(new RegExp(String.raw`<(iframe|video|img|audio)\b${attrs}>`, 'g'))) {
      const attr = (/** @type {string} */ name) => {
        const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`).exec(own);
        return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
      };
      const src = attr('src');
      if (!src) continue;
      const [path, fragment = ''] = src.split('#');
      const t = /t=([\d.]*)(?:,([\d.]+))?/.exec(fragment);
      let file = path.replace(/&amp;/g, '&');
      try { file = decodeURI(file); } catch { /* an escape that is not one: the path as written */ }
      out.push({
        tag, path: file, from: Number(t?.[1] || 0), to: t?.[2] ? Number(t[2]) : Infinity,
        at: Number(attr('at') ?? 0), speed: Number(attr('speed') ?? 1),
        shown: !has(track, 'hidden') && !has(own, 'hidden'),
        heard: !has(track, 'hidden') && !has(track, 'muted') && !has(own, 'muted') && Number(attr('volume') ?? 1) > 0,
      });
    }
  }
  return out;
}

/** The remake's words: its clips' transcripts, placed where the clips play. @param {string} html */
function filmWords(html) {
  /** @type {Word[]} */
  const words = [];
  for (const c of clips(html)) {
    if (!c.heard || (c.tag !== 'audio' && c.tag !== 'video')) continue;
    const vtt = join(dirname(html), transcriptOf(c.path));
    if (!existsSync(vtt)) continue;
    for (const w of vttWords(readFileSync(vtt, 'utf8'))) {
      if (w.t < c.from || w.t >= c.to) continue;
      words.push({ text: w.text, t: c.at + (w.t - c.from) / c.speed, end: c.at + (Math.min(w.end, c.to) - c.from) / c.speed });
    }
  }
  return words.sort((a, b) => a.t - b.t);
}

/** film.html for a render: the folder it is in or any above it, else the working folder. @param {string} video */
function findFilm(video) {
  for (let dir = dirname(resolve(video)); ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'film.html'))) return join(dir, 'film.html');
    if (dirname(dir) === dir) break;
  }
  return existsSync('film.html') ? resolve('film.html') : null;
}

/** Clips in film.html that are the reference: under references/, the same bytes, or a page that names references/. @param {string} html @param {string} reference */
function leakedFiles(html, reference) {
  const dir = dirname(html);
  const size = statSync(reference).size;
  const digest = (/** @type {string} */ f) => createHash('sha1').update(readFileSync(f)).digest('hex');
  let refDigest = '';
  const found = [];
  for (const c of clips(html)) {
    const file = resolve(dir, c.path);
    const rel = relative(dir, file).replace(/\\/g, '/');
    if (rel.startsWith('references/') || file === resolve(reference)) { found.push(rel); continue; }
    if (!existsSync(file) || !statSync(file).isFile()) continue;
    if (c.tag === 'iframe') {
      if (/["'(/]references\//.test(readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, ''))) found.push(rel);
      continue;
    }
    if (statSync(file).size !== size) continue;
    refDigest ||= digest(reference);
    if (digest(file) === refDigest) found.push(rel);
  }
  return [...new Set(found)];
}

/** The tokens words are compared by: each CJK character, each other word, lowercased, no punctuation. @param {Word[]} words */
function tokens(words) {
  const out = [];
  for (const w of words) {
    for (const m of w.text.toLowerCase().matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}]+/gu)) {
      out.push({ text: m[0], t: w.t, cjk: m[0].length === 1 && /[^\p{Script=Latin}\p{N}]/u.test(m[0]) });
    }
  }
  return out;
}

/** How much of the remake's wording is the reference's: its shared 6-token runs, and the longest run. @param {Word[]} ref @param {Word[]} remake */
function sharedWords(ref, remake) {
  const a = tokens(ref), b = tokens(remake);
  const grams = (/** @type {{ text: string }[]} */ list) => list.slice(0, Math.max(0, list.length - 5)).map((_, i) => list.slice(i, i + 6).map((x) => x.text).join(' '));
  const refGrams = new Set(grams(a));
  const mine = grams(b);
  const shared = mine.filter((g) => refGrams.has(g)).length;
  let best = { length: 0, i: 0, j: 0 };
  let prev = new Uint32Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    const row = new Uint32Array(b.length + 1);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1].text !== b[j - 1].text) continue;
      row[j] = prev[j - 1] + 1;
      if (row[j] > best.length) best = { length: row[j], i: i - row[j], j: j - row[j] };
    }
    prev = row;
  }
  const run = b.slice(best.j, best.j + best.length);
  const cjk = run.filter((x) => x.cjk).length > run.length / 2;
  return {
    share: round(mine.length ? shared / mine.length : 0, 2), run: run.map((x) => x.text).join(cjk ? '' : ' '), length: best.length, cjk,
    at: round(run[0]?.t ?? 0), refAt: round(a[best.i]?.t ?? 0), long: best.length >= (cjk ? RUN_CJK : RUN_WORDS),
  };
}

/**
 * What of the reference is in the remake: its frames (re-encoded, cropped to fill or fitted with bars), its sound, a
 * clip pointing into references/, and runs of its words. A frame that alike where only pages play is told apart: a
 * copy drawn frame for frame, not the reference's footage.
 * @param {string} refFile @param {string} remakeFile @param {{ width: number, height: number, fps: number, sound: boolean }} ref
 * @param {{ width: number, height: number, sound: boolean }} mine @param {string} [film]
 */
async function findLeaks(refFile, remakeFile, ref, mine, film) {
  const ratio = (mine.width / mine.height) / (ref.width / ref.height);
  /* the reference cropped to fill the remake's frame, and the part of the remake a whole reference with bars would take */
  const fill = Math.abs(ratio - 1) < 0.03 ? undefined : ratio < 1 ? { x: (1 - ratio) / 2, y: 0, w: ratio, h: 1 } : { x: 0, y: (1 - 1 / ratio) / 2, w: 1, h: 1 / ratio };
  const fit = !fill ? undefined : ratio < 1 ? { x: 0, y: (1 - ratio) / 2, w: 1, h: ratio } : { x: (1 - 1 / ratio) / 2, y: 0, w: 1 / ratio, h: 1 };
  const html = film ? resolve(film) : findFilm(remakeFile);
  if (html && !existsSync(html)) throw new Error(`${html}: no such file`);
  const [refPrints, minePrints] = await Promise.all([readPrints(refFile, ref.fps, fill), readPrints(remakeFile, ref.fps, fit)]);
  const footage = html ? clips(html).filter((c) => c.shown && (c.tag === 'video' || c.tag === 'img')) : [];
  const playsAt = (/** @type {{ from: number, to: number }} */ p) => footage.some((c) => c.at <= p.to + 0.1 && c.at + (c.to - c.from) / c.speed >= p.from - 0.1);
  const seen = leakedPictures(refPrints, minePrints);
  const pictures = seen.filter((p) => !html || playsAt(p));
  const drawn = seen.filter((p) => html && !playsAt(p));
  let sound = /** @type {ReturnType<typeof leakedSound>} */ ([]);
  if (ref.sound && mine.sound) {
    const [a, b] = await Promise.all([readSound(refFile, LEAK_RATE), readSound(remakeFile, LEAK_RATE)]);
    sound = leakedSound(landmarks(spectrum(a)), landmarks(spectrum(b)));
  }
  const refVtt = transcriptOf(refFile), mineVtt = transcriptOf(remakeFile);
  const refWords = existsSync(refVtt) ? vttWords(readFileSync(refVtt, 'utf8')) : null;
  let mineWords = existsSync(mineVtt) ? vttWords(readFileSync(mineVtt, 'utf8')) : html ? filmWords(html) : null;
  if (mineWords && !mineWords.length) mineWords = null;
  const span = (/** @type {{ from: number, to: number, refFrom: number, count: number, score: number }} */ s) => ({ from: round(s.from), to: round(s.to), refFrom: round(s.refFrom), count: s.count, score: round(s.score, 2) });
  return {
    film: html, frames: minePrints.length,
    pictures: pictures.map(span), drawn: drawn.map(span), sound: sound.map(span), files: html ? leakedFiles(html, refFile) : [],
    words: refWords && mineWords ? sharedWords(refWords, mineWords) : null,
    wordsMissing: !refWords ? refVtt : !mineWords ? mineVtt : null,
  };
}

/**
 * How the remake's time maps onto the reference's: the same seconds; `fit`, scaled to the reference's length; or
 * `anchors`, moments that are the same in both ("refT:remakeT", e.g. where each sentence starts), straight between
 * them. → toRemake (a reference time as the remake's) and toRef (back).
 * @param {{ fit: boolean, anchors?: string, ref: number, mine: number }} o
 */
function timeMap({ fit, anchors, ref, mine }) {
  if (anchors) {
    const pts = anchors.split(',').map((x) => x.split(':').map(Number)).filter((x) => x.length === 2 && x.every(Number.isFinite)).sort((x, y) => x[0] - y[0]);
    if (!pts.length) fail(`--map takes reference:remake times, like 0:0,3.2:2.9,8:8.4, not ${anchors}`);
    if (pts[0][0] > 0 || pts[0][1] > 0) pts.unshift([0, 0]);
    if (pts.length === 1) pts.push([ref, mine]);
    const along = (/** @type {number} */ t, /** @type {number} */ i, /** @type {number} */ j) => {
      let k = 1;
      while (k < pts.length - 1 && t > pts[k][i]) k++;
      const [p, q] = [pts[k - 1], pts[k]];
      const slope = (q[j] - p[j]) / ((q[i] - p[i]) || 1e-9);
      return p[j] + (t - p[i]) * slope;
    };
    return { toRemake: (/** @type {number} */ t) => along(t, 0, 1), toRef: (/** @type {number} */ t) => along(t, 1, 0), how: `mapped at ${pts.map((x) => `${x[0]}→${x[1]}`).join(', ')}` };
  }
  const scale = fit ? mine / ref : 1;
  return { toRemake: (/** @type {number} */ t) => t * scale, toRef: (/** @type {number} */ t) => t / scale, how: scale === 1 ? 'compared at the same times' : `the remake's times scaled by ${round(scale, 4)} to the reference's` };
}

/** A palette of a whole stretch: the share of its pixels in each bin, over its frames. @param {Uint8Array[]} frames */
function paletteOf(frames) {
  const sum = new Float64Array(BINS_COLOUR + 4);
  for (const f of frames) palette(f).forEach((v, q) => { sum[q] += v; });
  return sum.map((v) => v / (frames.length || 1));
}
/** The share of colours two palettes have in common (1 the same). */
const sharedPalette = (/** @type {Float64Array} */ a, /** @type {Float64Array} */ b) => a.reduce((s, v, q) => s + Math.min(v, b[q]), 0);

/** A side-by-side film: the reference left, the remake right, at one height, with the remake's sound. */
function sideFilm(/** @type {string} */ refFile, /** @type {string} */ remakeFile, /** @type {string} */ out, /** @type {{ width: number, height: number, duration: number }} */ ref, /** @type {{ duration: number }} */ mine, /** @type {{ from: number, to: number, scale: number }} */ o) {
  const height = ref.height >= ref.width ? 640 : 360;
  const fit = `scale=-2:${height},setsar=1`;
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y',
    '-ss', String(o.from), '-t', String(o.to - o.from), '-i', refFile,
    '-ss', String(o.from * o.scale), '-t', String((o.to - o.from) * o.scale), '-i', remakeFile,
    '-filter_complex', `[0:v]${fit},setpts=PTS-STARTPTS[a];[1:v]${fit},setpts=(PTS-STARTPTS)/${o.scale}[b];[a][b]hstack=inputs=2:shortest=1,pad=ceil(iw/2)*2:ceil(ih/2)*2[v]`,
    '-map', '[v]', '-map', '1:a?', '-af', `atempo=${Math.min(2, Math.max(0.5, 1 / o.scale))}`, '-c:v', 'libx264', '-crf', '23', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', out], { encoding: 'utf8' });
  return r.status === 0;
}

/**
 * @param {string} refFile @param {string} remakeFile
 * @param {{ out?: string, fit?: boolean, film?: string, map?: string, part?: string, only?: string, allow?: string, noVideo?: boolean }} o
 */
async function compare(refFile, remakeFile, { out, fit = false, film, map, part, only, allow, noVideo = false }) {
  const ref = probe(refFile);
  const mine = probe(remakeFile);
  const size = analysisSize(ref.width, ref.height);
  const asked = new Set((only ?? 'time,look,camera,text,sound').split(',').map((x) => x.trim()).filter(Boolean));
  for (const x of asked) if (!['time', 'look', 'camera', 'text', 'sound'].includes(x)) fail(`--only takes time, look, camera, text and sound, not ${x}`);
  const allowed = new Set((allow ?? '').split(',').map((x) => x.trim()).filter(Boolean));
  for (const x of allowed) if (!['pictures', 'sound', 'files', 'words'].includes(x)) fail(`--allow takes pictures, sound, files and words, not ${x}`);
  const whole = !only;
  const tm = timeMap({ fit, anchors: map, ref: ref.duration, mine: mine.duration });
  const range = span(part, ref.duration);
  const inPart = (/** @type {number} */ t) => t >= range.from - 1e-6 && t < range.to - 1e-6;
  const [a, b] = /** @type {any[]} */ (await Promise.all([
    readFrames(refFile, { fps: ref.fps, ...size, keep: true }),
    readFrames(remakeFile, { fps: ref.fps, ...size, keep: true }),
  ]));
  const pa = analyse(a, ref);
  const pb = analyse(b, { ...mine, fps: ref.fps, width: ref.width, height: ref.height });
  const frame = 1 / ref.fps;
  /** the remake's frame shown at the reference's frame i */
  const at = (/** @type {number} */ i) => Math.max(0, Math.min(b.grey.length - 1, Math.round(tm.toRemake(i / ref.fps) * ref.fps)));
  const folder = resolve(out ?? join(dirname(refFile), 'compare'));
  mkdirSync(folder, { recursive: true });

  /* timing: cuts, the starts and settles of changes, and sound hits, in the reference's time and the part asked */
  const starts = (/** @type {any} */ p) => p.changes.filter((/** @type {any} */ c) => c.kind !== 'continuous').map((/** @type {any} */ c) => c.from);
  const ends = (/** @type {any} */ p) => p.changes.filter((/** @type {any} */ c) => c.kind !== 'continuous').map((/** @type {any} */ c) => c.to);
  const back = (/** @type {number[]} */ ts) => ts.map(tm.toRef);
  const theirs = (/** @type {number[]} */ ts) => ts.filter(inPart);
  const near = (/** @type {number[]} */ ts) => ts.filter((t) => t >= range.from - 0.3 && t < range.to + 0.3);
  const cuts = match(theirs(pa.cuts.map((/** @type {any} */ c) => c.at)), near(back(pb.cuts.map((/** @type {any} */ c) => c.at))), 0.25);
  const moveStarts = match(theirs(starts(pa)), near(back(starts(pb))), 0.3);
  const moveEnds = match(theirs(ends(pa)), near(back(ends(pb))), 0.3);
  const [sa, sb] = ref.sound && mine.sound ? await Promise.all([readSound(refFile), readSound(remakeFile)]) : [null, null];
  const heardA = sa ? listen(sa) : null, heardB = sb ? listen(sb) : null;
  /* the sound's hits, after the remake's sound is moved by the one delay it has throughout (an encoder's, a clip placed late), which is said apart */
  let soundDelay = 0;
  let hits = null;
  if (heardA && heardB) {
    const refHits = theirs(heardA.hits.filter((h) => h.strength >= 0.2).map((h) => h.at));
    const mineHits = near(back(heardB.hits.filter((h) => h.strength >= 0.2).map((h) => h.at)));
    const first = match(refHits, mineHits, 0.15);
    const offs = first.pairs.map((x) => x.off).sort((x, y) => x - y);
    soundDelay = offs.length >= 5 ? offs[Math.floor(offs.length / 2)] : 0;
    hits = Math.abs(soundDelay) >= 0.008 ? match(refHits, mineHits.map((t) => t - soundDelay), 0.15) : first;
  }

  /* rhythm: whether the two change at the same moments, over the part */
  const ia = Math.max(0, Math.round(range.from * ref.fps)), ib = Math.min(a.d.length, Math.round(range.to * ref.fps));
  const curve = (/** @type {number[]} */ d) => d.map((x, i) => Math.log1p((d[i - 1] ?? x) / 3 + x / 3 + (d[i + 1] ?? x) / 3));
  const ca = curve(a.d);
  const cbRaw = curve(b.d);
  const cb = ca.map((_, i) => cbRaw[at(i)] ?? 0);
  const rhythm = correlation(ca.slice(ia, ib), cb.slice(ia, ib));

  /* motion: each change of the reference, paired with the remake's change that overlaps it most near the same time;
     their pace and length compared over the reference's part of the frame */
  const motion = [];
  const tolerance = Math.round(0.3 * ref.fps);
  const sum = (/** @type {number[]} */ xs) => xs.reduce((s, x) => s + x, 0);
  for (const c of pa.changes) {
    if (c.kind === 'continuous' || !inPart(c.from)) continue;
    const [i, j] = c.frames;
    const cells = c.region.cells;
    const paceIn = (/** @type {any} */ m, /** @type {number} */ x, /** @type {number} */ y) => {
      const out = [];
      for (let k = Math.max(1, x + 1); k <= Math.min(m.d.length - 1, y); k++) {
        let s = 0, n = 0;
        for (let q = 0; q < cells.length; q++) if (cells[q]) { s += m.cells[k][q]; n++; }
        out.push(n ? s / n : 0);
      }
      return out;
    };
    const refPace = paceIn(a, i, j);
    const ri = at(i);
    const rj = Math.max(ri + 1, at(j));
    /** @type {any} */ let partner = null;
    let overlapBest = -Infinity;
    for (const r of pb.changes) {
      const [x, y] = r.frames;
      if (y < ri - tolerance || x > rj + tolerance) continue;
      const shared = r.region.cells.filter((/** @type {boolean} */ on, /** @type {number} */ q) => on && cells[q]).length;
      if (!shared) continue;
      const score = -(Math.abs(x - ri) + Math.abs(y - rj)) + shared / 64;
      if (partner === null || score > overlapBest) { overlapBest = score; partner = r; }
    }
    const pace = describePace(refPace);
    const length = round(c.to - c.from);
    let issue = null;
    /** @type {any} */ let ours = null;
    let theirLength = null;
    if (!partner) {
      const around = paceIn(b, Math.max(0, ri - tolerance), rj + tolerance);
      issue = sum(around) < 0.15 * sum(refPace) ? 'still in the remake' : 'the remake changes here, but not as one change';
    } else {
      ours = describePace(paceIn(b, partner.frames[0], partner.frames[1]));
      theirLength = round(tm.toRef(partner.to) - tm.toRef(partner.from));
      const notes = [];
      if (Math.abs(theirLength - length) > Math.max(2 / ref.fps, 0.25 * length)) notes.push(`takes ${fmt(theirLength)} s, the reference ${fmt(length)} s`);
      const eased = (/** @type {any} */ p) => p.spread >= 0.25;
      if (pace.words !== 'at once' && ours.words !== 'at once' && (Math.abs(pace.half - ours.half) > 0.15 || eased(pace) !== eased(ours))) {
        notes.push(`pace ${ours.digits} (${ours.words}), the reference ${pace.digits} (${pace.words})`);
      }
      if (notes.length) issue = notes.join('; ');
    }
    motion.push({ from: c.from, to: c.to, where: place(c.region, ref.width, ref.height), reference: { ...pace, length }, remake: ours && { ...ours, length: theirLength }, issue });
  }

  /* pictures: frame by frame at the same times */
  const perFrame = [];
  for (let i = ia; i < ib && i < a.grey.length; i++) {
    const k = at(i);
    perFrame.push({ i, ssim: ssim(a.grey[i], b.grey[k], a.w, a.h), colour: colourMatch(a.colour[i], b.colour[k]) });
  }
  const mean = (/** @type {number[]} */ xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
  /* each shot's look whatever is in it: its palette (the share of colours both have) and its layout (where it is
     light and dark), over the shot's frames together; they hold when the content changes and the look does not */
  const shots = pa.shots.filter((/** @type {any} */ s) => s.to > range.from && s.from < range.to).map((/** @type {any} */ s) => {
    const first = Math.max(ia, s.firstFrame);
    const last = Math.min(ib, a.grey.length, Math.max(first + 1, Math.round(s.to * ref.fps)));
    const fs = perFrame.filter((f) => f.i >= first && f.i < last);
    const pa2 = new Float64Array(BINS_COLOUR + 4), pb2 = new Float64Array(BINS_COLOUR + 4);
    const la = new Array(144).fill(0), lb = new Array(144).fill(0);
    for (let i = first; i < last; i++) {
      const k = at(i);
      palette(a.colour[i]).forEach((v, q) => { pa2[q] += v; });
      palette(b.colour[k]).forEach((v, q) => { pb2[q] += v; });
      layout(a.grey[i], a.w, a.h).forEach((v, q) => { la[q] += v; });
      layout(b.grey[k], b.w, b.h).forEach((v, q) => { lb[q] += v; });
    }
    const frames = Math.max(1, last - first);
    let shared = 0;
    for (let q = 0; q < pa2.length; q++) shared += Math.min(pa2[q], pb2[q]) / frames;
    return {
      from: s.from, to: s.to, firstFrame: s.firstFrame, ssim: round(mean(fs.map((f) => f.ssim))), colour: round(mean(fs.map((f) => f.colour))),
      palette: round(shared, 2), layout: round(correlation(la, lb), 2),
    };
  });
  /* the look whatever the time: the whole palette, and each of the remake's shots against the reference's most like it */
  const lookFree = (() => {
    const refFrames = a.colour.slice(ia, ib);
    const k0 = at(ia), k1 = Math.max(k0 + 1, at(Math.max(ia, ib - 1)) + 1);
    const mineFrames = b.colour.slice(k0, k1);
    const refShots = pa.shots.filter((/** @type {any} */ s) => s.to > range.from && s.from < range.to).map((/** @type {any} */ s) => paletteOf(a.colour.slice(Math.max(ia, s.firstFrame), Math.min(ib, Math.round(s.to * ref.fps)))));
    const myShots = pb.shots.filter((/** @type {any} */ s) => s.firstFrame < k1 && Math.round(s.to * ref.fps) > k0).map((/** @type {any} */ s) => paletteOf(b.colour.slice(Math.max(k0, s.firstFrame), Math.min(k1, Math.round(s.to * ref.fps)))));
    const best = myShots.map((p) => Math.max(0, ...refShots.map((q) => sharedPalette(p, q))));
    return { palette: round(sharedPalette(paletteOf(refFrames), paletteOf(mineFrames)), 2), shots: round(mean(best), 2) };
  })();
  /* the least alike moments, half a second apart at least */
  const worst = [];
  for (const f of [...perFrame].sort((x, y) => x.ssim - y.ssim)) {
    if (worst.length >= 6) break;
    if (worst.some((w) => Math.abs(w.i - f.i) < ref.fps / 2)) continue;
    worst.push(f);
  }

  /* the camera, shot by shot: how the picture moves in each of the reference's shots and in the remake over the same time */
  /** @type {any[]} */ let cameras = [];
  if (asked.has('camera')) {
    const [ca2, cb2] = await Promise.all([measureCamera(refFile, ref), measureCamera(remakeFile, { ...mine, fps: ref.fps })]);
    cameras = pa.shots.filter((/** @type {any} */ s) => s.to > range.from && s.from < range.to && s.to - s.from >= 0.3).map((/** @type {any} */ s) => {
      const i0 = s.firstFrame, i1 = Math.max(i0 + 1, Math.round(s.to * ref.fps));
      const theirsCam = describeCamera(cameraPath(ca2.steps.slice(i0, i1 - 1), ca2.w, ca2.h), ref.fps);
      const k0 = at(i0), k1 = Math.max(k0 + 1, at(i1 - 1) + 1);
      const oursCam = describeCamera(cameraPath(cb2.steps.slice(k0, k1 - 1), cb2.w, cb2.h), ref.fps);
      /* a shot whose camera cannot be told (animation changing in jumps, or too plain) is not compared */
      if (theirsCam.words.startsWith('camera not measurable') || theirsCam.jumps > 0) return { from: s.from, to: s.to, reference: theirsCam.words, remake: oursCam.words, issue: null, skipped: true };
      const notes = [];
      if (Math.abs(theirsCam.zoom - oursCam.zoom) > Math.max(0.03, 0.2 * Math.abs(theirsCam.zoom - 1))) notes.push(`zoom ×${oursCam.zoom}, the reference ×${theirsCam.zoom}`);
      if (Math.hypot(theirsCam.x - oursCam.x, theirsCam.y - oursCam.y) > Math.max(0.03, 0.25 * Math.hypot(theirsCam.x, theirsCam.y))) notes.push(`slides ${round(oursCam.x * 100, 1)}%, ${round(oursCam.y * 100, 1)}%; the reference ${round(theirsCam.x * 100, 1)}%, ${round(theirsCam.y * 100, 1)}%`);
      if ((theirsCam.shake >= STILL.shake) !== (oursCam.shake >= STILL.shake) || Math.abs(theirsCam.shake - oursCam.shake) > Math.max(0.002, theirsCam.shake * 0.6)) notes.push(`shake ±${round(oursCam.shake * 100, 2)}%, the reference ±${round(theirsCam.shake * 100, 2)}%`);
      return { from: s.from, to: s.to, reference: theirsCam.words, remake: oursCam.words, issue: notes.join('; ') || null, skipped: false };
    });
  }

  /* the text on screen: where its main lines sit, how high, their colours and how they come in */
  /** @type {any} */ let text = null;
  if (asked.has('text')) {
    const [la2, lb2] = await Promise.all([readText(refFile, ref), readText(remakeFile, mine)]);
    const pick = (/** @type {any[]} */ lines) => lines.filter((l) => l.to > range.from && l.from < range.to);
    const ga = textGroups(pick(la2)), gb = textGroups(lb2.filter((l) => l.to > tm.toRemake(range.from) && l.from < tm.toRemake(range.to)));
    /* the reference's main lines (the most of them), and the remake's nearest them in place: the remake's own main lines may be others */
    const ta = ga[0] ?? null;
    const centre = (/** @type {any} */ g) => g.y + g.height / 2;
    const nearBy = ta ? gb.filter((g) => Math.abs(centre(g) - centre(ta)) < 0.1).sort((x, y) => y.lines - x.lines) : [];
    const tb = nearBy[0] ?? null;
    const elsewhere = ta && !tb && gb[0] ? gb[0] : null;
    if (ta) {
      const longest = (/** @type {any[]} */ lines, /** @type {any} */ g) => lines.filter((l) => Math.abs(l.y - g.y) < 0.05).sort((x, y) => (y.to - y.from) - (x.to - x.from))[0];
      ta.colours = await textColours(refFile, (longest(la2, ta).from + longest(la2, ta).to) / 2, longest(la2, ta), ref);
      if (tb) tb.colours = await textColours(remakeFile, (longest(lb2, tb).from + longest(lb2, tb).to) / 2, longest(lb2, tb), mine);
    }
    const hexDistance = (/** @type {string} */ x, /** @type {string} */ y) => {
      const p = (/** @type {string} */ h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
      const [u, v] = [p(x), p(y)];
      return Math.round(Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]));
    };
    const notes = [];
    if (ta && tb) {
      const dy = (tb.y + tb.height / 2) - (ta.y + ta.height / 2);
      if (Math.abs(dy) > 0.02) notes.push(`sits ${round(Math.abs(dy) * 100, 1)}% of the height ${dy > 0 ? 'lower' : 'higher'}`);
      const size = tb.short / ta.short;
      if (Math.abs(size - 1) > 0.12) notes.push(`lines ×${round(size, 2)} as high`);
      if (ta.across !== tb.across) notes.push(`${tb.across}, the reference ${ta.across}`);
      if (ta.colours && tb.colours) {
        const dl = hexDistance(ta.colours.light, tb.colours.light), dd = hexDistance(ta.colours.dark, tb.colours.dark);
        if (dl > 60 || dd > 60) notes.push(`colours ${tb.colours.light}/${tb.colours.dark}, the reference ${ta.colours.light}/${ta.colours.dark}`);
      }
      if (ta.enter.startsWith('most come in at once') !== tb.enter.startsWith('most come in at once')) notes.push(`${tb.enter}; the reference: ${ta.enter}`);
    }
    text = { reference: ta, remake: tb ?? elsewhere, issue: ta && !tb ? (elsewhere ? `no lines where the reference's are; the remake's main text is ${round(elsewhere.y * 100, 1)}–${round((elsewhere.y + elsewhere.height) * 100, 1)}% down` : 'no such lines of text in the remake') : notes.join('; ') || null };
  }

  /* the sound: loudness, a voice and music where the reference has them */
  /** @type {any} */ let soundCompare = null;
  if (asked.has('sound') && sa) {
    const ka = soundKinds(sa), kb = sb ? soundKinds(sb) : [];
    const share = (/** @type {any[]} */ ks, /** @type {string} */ kind) => (ks.filter((k) => k.kind !== 'quiet').length ? ks.filter((k) => k.kind === kind).length / ks.filter((k) => k.kind !== 'quiet').length : 0);
    soundCompare = {
      loudness: [loudness(refFile)?.lufs ?? null, mine.sound ? loudness(remakeFile)?.lufs ?? null : null],
      voice: [round(share(ka, 'voice'), 2), round(share(kb, 'voice'), 2)], music: [round(share(ka, 'music'), 2), round(share(kb, 'music'), 2)],
      tempo: [heardA?.tempo?.bpm ?? null, heardB?.tempo?.bpm ?? null],
    };
  }

  /* side-by-side pictures: the least alike moments, and the reference's changes the remake misses or paces otherwise */
  /** @type {Map<number, string>} */ const pictures = new Map();
  const picture = (/** @type {number} */ t) => {
    const key = round(t);
    if (pictures.has(key)) return pictures.get(key);
    const name = `${fmt(key)}.png`;
    if (sideBySide(refFile, key, remakeFile, tm.toRemake(key), join(folder, name), ref)) pictures.set(key, name);
    return pictures.get(key);
  };
  const worstShown = worst.map((f) => ({ at: round(f.i / ref.fps), ssim: round(f.ssim), colour: round(f.colour), picture: picture(f.i / ref.fps) }));
  const issues = motion.filter((m) => m.issue).slice(0, 8).map((m) => ({ ...m, picture: picture((m.from + m.to) / 2) }));
  const missedCuts = cuts.missing.slice(0, 4).map((t) => ({ at: t, picture: picture(t + frame / 2) }));

  const leaks = await findLeaks(refFile, remakeFile, ref, mine, film);
  const counts = (/** @type {string} */ kind) => !allowed.has(kind);
  const leaked = (counts('pictures') && leaks.pictures.length > 0) || (counts('sound') && leaks.sound.length > 0) || (counts('files') && leaks.files.length > 0);
  const scale = tm.toRemake(1000) / 1000;
  const video = noVideo ? null : sideFilm(refFile, remakeFile, join(folder, 'side.mp4'), ref, mine, { from: range.from, to: range.to, scale: map ? 1 : scale }) ? 'side.mp4' : null;

  const frames = (/** @type {number} */ s) => Math.abs(s) * ref.fps;
  const within = (/** @type {{ pairs: Array<{ off: number }> }} */ m, /** @type {number} */ k) => m.pairs.filter((p) => frames(p.off) <= k + 0.1).length;
  const summary = (/** @type {{ pairs: Array<{ off: number }>, missing: number[], extra: number[] }} */ m, /** @type {number} */ total, /** @type {number} */ k) => {
    const offs = m.pairs.map((p) => frames(p.off));
    return { total, within: within(m, k), frames: k, matched: m.pairs.length, mean: round(mean(offs), 1), worst: round(Math.max(0, ...offs), 1), missing: m.missing.map((t) => round(t)), extra: m.extra.map((t) => round(t)) };
  };
  const json = {
    reference: resolve(refFile), remake: resolve(remakeFile), part: [round(range.from), round(range.to)], only: [...asked], allowed: [...allowed],
    lengths: [round(ref.duration), round(mine.duration)], time: tm.how, fps: ref.fps,
    timing: {
      cuts: summary(cuts, theirs(pa.cuts.map((/** @type {any} */ c) => c.at)).length, 1),
      starts: summary(moveStarts, theirs(starts(pa)).length, 2),
      settles: summary(moveEnds, theirs(ends(pa)).length, 2),
      hits: hits && { ...summary(hits, hits.pairs.length + hits.missing.length, 2), delay: round(soundDelay) },
      rhythm: round(rhythm, 2),
    },
    motion,
    pictures: {
      ssim: round(mean(perFrame.map((f) => f.ssim))), colour: round(mean(perFrame.map((f) => f.colour))),
      palette: round(mean(shots.map((x) => x.palette)), 2), layout: round(mean(shots.map((x) => x.layout)), 2), anyTime: lookFree, shots, worst: worstShown,
    },
    camera: cameras, text, sound: soundCompare, video,
    leaks,
  };
  writeFileSync(join(folder, 'compare.json'), `${JSON.stringify(json, null, 1)}\n`);

  const t = json.timing;
  const line = (/** @type {string} */ name, /** @type {any} */ s) => {
    if (!s || !s.total) return `- ${name}: none in the reference${part ? ' part' : ''}`;
    let text = `- ${name}: ${s.within} of ${s.total} within ${s.frames} frame${s.frames > 1 ? 's' : ''}${s.matched ? ` (mean ${s.mean}, worst ${s.worst})` : ''}`;
    if (s.missing.length) text += `; none near ${s.missing.slice(0, 8).map(fmt).join(', ')}${s.missing.length > 8 ? ` and ${s.missing.length - 8} more` : ''}`;
    if (s.extra.length) text += `; ${s.extra.length} the reference does not have${s.extra.length <= 6 ? ` (${s.extra.map(fmt).join(', ')})` : ''}`;
    return text;
  };
  const lines = [
    `# ${basename(remakeFile)} against ${basename(refFile)}`,
    '',
    `Lengths ${fmt(ref.duration)} and ${fmt(mine.duration)} s; ${tm.how}, at ${ref.fps} fps${part ? `; the reference's ${fmt(range.from)}–${fmt(range.to)} only` : ''}${only ? `; only ${[...asked].join(', ')}` : ''}.`,
    'Offsets are in frames; times are the reference\'s. Pictures: reference on the left, remake on the right.',
    ...(video ? [`Watch them side by side: ${video}.`] : []),
    '',
  ];
  if (asked.has('time')) {
    const delayed = t.hits && Math.abs(t.hits.delay) >= 0.008 ? ` (the remake's sound is ${Math.round(Math.abs(t.hits.delay) * 1000)} ms ${t.hits.delay > 0 ? 'late' : 'early'} throughout, taken out first)` : '';
    lines.push('## Timing', '', line('Cuts', t.cuts), line('Changes start', t.starts), line('Changes settle', t.settles), ...(t.hits ? [line('Sound hits', t.hits) + delayed] : []),
      `- Rhythm: ${t.rhythm} (1 when both change at the same moments, as much)`, '',
      '## Motion', '',
      `${motion.filter((m) => !m.issue).length} of ${motion.length} changes of the reference happen in the remake at the same pace.`,
      ...issues.map((m) => `- ${fmt(m.from)}–${fmt(m.to)}, ${m.where}: ${m.issue}${m.picture ? ` (${m.picture})` : ''}`),
      ...(missedCuts.length ? ['', ...missedCuts.map((c) => `- cut at ${fmt(c.at)} missing${c.picture ? ` (${c.picture})` : ''}`)] : []),
      '');
  }
  const measured = cameras.filter((c) => !c.skipped);
  if (asked.has('camera') && cameras.length) {
    lines.push('## Camera', '', `${measured.filter((c) => !c.issue).length} of ${measured.length} shots move as the reference's do${cameras.length > measured.length ? ` (${cameras.length - measured.length} not compared: animation changing in jumps, or too plain to tell)` : ''}.`);
    for (const c of cameras) lines.push(`- ${fmt(c.from)}–${fmt(c.to)}: the reference ${c.reference}${c.skipped ? ' — not compared' : c.issue ? `; the remake ${c.remake}: ${c.issue}` : ' — the same'}`);
    lines.push('');
  }
  if (asked.has('text')) {
    lines.push('## Text on screen', '');
    const g = (/** @type {any} */ x) => x ? `${round(x.y * 100, 1)}–${round((x.y + x.height) * 100, 1)}% down, ${x.across}, lines ${round(x.short * 100, 1)}% of the short side${x.colours ? `, ${x.colours.light} on ${x.colours.dark}` : ''}, ${x.enter} (${x.lines} line${x.lines > 1 ? 's' : ''})` : 'none';
    lines.push(`- reference: ${g(text?.reference)}`, `- remake: ${g(text?.remake)}`, `- ${text?.issue ? `differs: ${text.issue}` : text?.reference ? 'the same in place, size, colour and entrance' : 'no text in the reference to compare'}`, '');
  }
  if (asked.has('look')) {
    lines.push('## Pictures', '',
      `The look, shot by shot, whatever is in it: palette ${json.pictures.palette} (the share of colours both have), layout ${json.pictures.layout} (where both are light and dark, 1 alike). They hold when only the content changed.`,
      `Whatever the time: palette ${lookFree.palette} over all of it; each of the remake's shots against the reference's most like it, ${lookFree.shots} (for a look taken from a reference whose time is not kept).`,
      `Frame by frame: SSIM ${json.pictures.ssim}, colour ${json.pictures.colour} (1 is the same; these fall as the content changes, and matter for a frame-for-frame copy).`,
      '',
      ...shots.map((s, k) => `- shot ${k + 1} ${fmt(s.from)}–${fmt(s.to)}: palette ${s.palette}, layout ${s.layout}; SSIM ${s.ssim}, colour ${s.colour}`),
      '',
      `Least alike: ${worstShown.map((w) => `${fmt(w.at)} (${w.ssim}${w.picture ? `, ${w.picture}` : ''})`).join(' · ')}`,
      '');
  }
  if (asked.has('sound') && soundCompare) {
    const v2 = (/** @type {(number | null)[]} */ x, /** @type {string} */ unit = '') => `the reference ${x[0] ?? '—'}${unit}, the remake ${x[1] ?? '—'}${unit}`;
    lines.push('## Sound', '', `- loudness: ${v2(soundCompare.loudness, ' LUFS')}`, `- a voice, share of what is heard: ${v2(soundCompare.voice)}`,
      `- music (held notes), share of what is heard: ${v2(soundCompare.music)}`, `- steady beat: ${v2(soundCompare.tempo, ' a minute')}`, '');
  }
  lines.push('## The reference in the remake', '');
  if (leaked) lines.push('None of this goes in unless the person said it may:', '');
  else if (leaks.pictures.length + leaks.sound.length + leaks.files.length) lines.push(`What is here, the person allowed (${[...allowed].join(', ')}):`, '');
  else lines.push(`No picture, sound or file of the reference (${leaks.frames} frames checked, ${leaks.film ? 'film.html read' : 'no film.html found'}).`, '');
  for (const f of leaks.files) lines.push(`- file: film.html plays ${f}`);
  for (const p of leaks.pictures) lines.push(`- picture: ${fmt(p.from)}–${fmt(p.to)} shows the reference's frames from ${fmt(p.refFrom)} (pixels ${p.score} alike)`);
  for (const s of leaks.sound) lines.push(`- sound: ${fmt(s.from)}–${fmt(s.to)} plays the reference's sound from ${fmt(s.refFrom)} (${s.count} landmarks)`);
  for (const p of leaks.drawn) lines.push(`- drawn: ${fmt(p.from)}–${fmt(p.to)} is as alike as its frames from ${fmt(p.refFrom)}, with only pages playing: a copy drawn frame for frame`);
  if (leaks.words) {
    const said = leaks.words.length ? `longest shared run ${leaks.words.length} ${leaks.words.cjk ? 'characters' : 'words'} at ${fmt(leaks.words.at)}, "${leaks.words.run}"` : 'no shared run';
    lines.push(`- words: ${Math.round(leaks.words.share * 100)}% of the remake's 6-token runs are the reference's; ${said}${leaks.words.long || leaks.words.share > 0.2 ? '. Only right when the person asked for the same words' : ''}`);
  } else {
    lines.push(`- words: not measured, no ${leaks.wordsMissing} (npx openfilm media get asr)`);
  }
  lines.push('');
  writeFileSync(join(folder, 'compare.md'), lines.join('\n'));
  const said = [];
  if (asked.has('time')) said.push(`cuts ${t.cuts.within}/${t.cuts.total}, starts ${t.starts.within}/${t.starts.total}, rhythm ${t.rhythm}`);
  if (asked.has('look')) said.push(`palette ${json.pictures.palette}, layout ${json.pictures.layout}, SSIM ${json.pictures.ssim}${whole ? '' : `, palette any time ${lookFree.palette}/${lookFree.shots}`}`);
  if (asked.has('camera') && measured.length) said.push(`camera ${measured.filter((c) => !c.issue).length}/${measured.length}`);
  if (asked.has('text') && text?.reference) said.push(`text ${text.issue ? 'differs' : 'same'}`);
  console.log(said.join(', '));
  if (leaked) console.log(`THE REFERENCE IS IN THE REMAKE: ${leaks.files.length} file, ${leaks.pictures.length} picture, ${leaks.sound.length} sound; see its section`);
  console.log(`→ ${relative(process.cwd(), join(folder, 'compare.md')) || join(folder, 'compare.md')}${video ? `, ${video}` : ''}`);
  if (leaked) process.exitCode = 1;
}

// ---------------------------------------------------------------- reading part of a video

/** A video's size with its short side `short`, in even pixels. @param {number} width @param {number} height @param {number} short */
function shortSide(width, height, short) {
  const k = short / Math.min(width, height);
  return { w: Math.max(16, Math.round((width * k) / 2) * 2), h: Math.max(16, Math.round((height * k) / 2) * 2) };
}

/**
 * A video's frames one by one at `fps`, from `from` to `to` seconds (the whole when not given), as grey (a byte a
 * pixel) or rgb24 at w × h, each handed to `each` with its number counted from `from`.
 * `crop` takes only that part of the frame (shares of its width and height) before the scale.
 * @param {string} file @param {{ w: number, h: number, fps: number, from?: number, to?: number, format?: 'gray' | 'rgb24', crop?: { x: number, y: number, w: number, h: number } }} o
 * @param {(px: Uint8Array, k: number) => void} each @returns {Promise<number>} how many frames
 */
function eachFrame(file, { w, h, fps, from, to, format = 'gray', crop }, each) {
  return new Promise((done, failed) => {
    const size = w * h * (format === 'gray' ? 1 : 3);
    const args = ['-v', 'error'];
    if (from) args.push('-ss', String(from));
    args.push('-i', file);
    if (to !== undefined) args.push('-t', String(Math.max(1 / fps, to - (from ?? 0))));
    const cut = crop ? `crop=iw*${crop.w}:ih*${crop.h}:iw*${crop.x}:ih*${crop.y},` : '';
    args.push('-an', '-vf', `fps=${fps},${cut}scale=${w}:${h}:flags=area,format=${format}`, '-f', 'rawvideo', '-');
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let pending = Buffer.alloc(0);
    let count = 0;
    let errors = '';
    proc.stdout.on('data', (/** @type {Buffer} */ chunk) => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      let at = 0;
      for (; at + size <= pending.length; at += size) each(new Uint8Array(pending.subarray(at, at + size)), count++);
      pending = pending.subarray(at);
    });
    proc.stderr.on('data', (c) => { errors += c; });
    proc.on('error', (e) => failed(new Error(`ffmpeg: ${e.message}`)));
    proc.on('close', (code) => (code === 0 && count ? done(count) : failed(new Error(`ffmpeg could not read ${file}${from !== undefined || to !== undefined ? ` from ${from ?? 0} to ${to ?? 'its end'}` : ''}: ${errors.trim() || 'no frames there'}`))));
  });
}

/** "a-b" (seconds) → { from, to } within a video of `duration`. @param {string | undefined} text @param {number} duration */
function span(text, duration) {
  if (!text) return { from: 0, to: duration };
  const m = /^\s*([\d.]+)\s*[-–—]\s*([\d.]*)\s*$/.exec(text);
  if (!m) fail(`a stretch is written from-to in seconds, like 3.2-5.6, not ${text}`);
  const from = Math.max(0, Number(m[1]));
  const to = m[2] ? Math.min(duration, Number(m[2])) : duration;
  if (!(to > from)) fail(`${text}: it ends before it starts`);
  return { from, to };
}

// ---------------------------------------------------------------- the camera

/* the camera is measured on frames this many pixels on their short side (study), or this many (motion) */
const CAMERA_SHORT = 144;
const MOTION_SHORT = 216;
const BLOCK = 12;

/** A grey picture halved, each pixel the mean of four. @param {Uint8Array} g @param {number} w @param {number} h */
function halve(g, w, h) {
  const w2 = w >> 1, h2 = h >> 1;
  const out = new Uint8Array(w2 * h2);
  for (let y = 0; y < h2; y++) {
    for (let x = 0; x < w2; x++) {
      const i = 2 * y * w + 2 * x;
      out[y * w2 + x] = (g[i] + g[i + 1] + g[i + w] + g[i + w + 1] + 2) >> 2;
    }
  }
  return { g: out, w: w2, h: h2 };
}

/**
 * The shift that lays b over a best as a whole (b at x + dx, y + dy is a at x, y), searched ±r around `guess`.
 * @param {Uint8Array} a @param {Uint8Array} b @param {number} w @param {number} h @param {number} r @param {{ x: number, y: number }} [guess]
 */
function wholeShift(a, b, w, h, r, guess = { x: 0, y: 0 }) {
  const m = r + Math.max(Math.abs(guess.x), Math.abs(guess.y));
  if (w - 2 * m < 8 || h - 2 * m < 8) return { ...guess };
  let best = Infinity, bx = guess.x, by = guess.y;
  for (let dy = guess.y - r; dy <= guess.y + r; dy++) {
    for (let dx = guess.x - r; dx <= guess.x + r; dx++) {
      let s = 0;
      for (let y = m; y < h - m && s < best; y++) {
        const ra = y * w, rb = (y + dy) * w + dx;
        for (let x = m; x < w - m; x++) s += Math.abs(a[ra + x] - b[rb + x]);
      }
      if (s < best) { best = s; bx = dx; by = dy; }
    }
  }
  return { x: bx, y: by };
}

/**
 * Where a block of a is in b: its shift to a fraction of a pixel, searched ±r around `guess`; null for a block too
 * plain to tell (no detail across both ways).
 * @param {Uint8Array} a @param {Uint8Array} b @param {number} w @param {number} h @param {number} bx @param {number} by
 * @param {{ x: number, y: number }} guess @param {number} r
 */
function blockShift(a, b, w, h, bx, by, guess, r) {
  let sxx = 0, syy = 0, sxy = 0;
  for (let y = by; y < by + BLOCK; y++) {
    for (let x = bx; x < bx + BLOCK; x++) {
      const i = y * w + x;
      const gx = a[i + 1] - a[i - 1], gy = a[i + w] - a[i - w];
      sxx += gx * gx; syy += gy * gy; sxy += gx * gy;
    }
  }
  const half = (sxx + syy) / 2;
  if ((half - Math.sqrt(((sxx - syy) / 2) ** 2 + sxy * sxy)) / (BLOCK * BLOCK) < 30) return null;
  const inside = (/** @type {number} */ dx, /** @type {number} */ dy) => bx + dx >= 1 && by + dy >= 1 && bx + dx + BLOCK < w - 1 && by + dy + BLOCK < h - 1;
  const sad = (/** @type {number} */ dx, /** @type {number} */ dy) => {
    let s = 0;
    for (let y = 0; y < BLOCK; y++) {
      const ra = (by + y) * w + bx, rb = (by + y + dy) * w + bx + dx;
      for (let x = 0; x < BLOCK; x++) s += Math.abs(a[ra + x] - b[rb + x]);
    }
    return s;
  };
  let best = Infinity, ox = 0, oy = 0;
  for (let dy = guess.y - r; dy <= guess.y + r; dy++) {
    for (let dx = guess.x - r; dx <= guess.x + r; dx++) {
      if (!inside(dx, dy)) continue;
      const s = sad(dx, dy);
      if (s < best) { best = s; ox = dx; oy = dy; }
    }
  }
  if (!Number.isFinite(best)) return null;
  /* a fraction of a pixel: the parabola through the best and its neighbours */
  const sub = (/** @type {number} */ m, /** @type {number} */ c, /** @type {number} */ p) => { const d = m - 2 * c + p; return d > 0 ? Math.max(-0.5, Math.min(0.5, (m - p) / (2 * d))) : 0; };
  const fx = inside(ox - 1, oy) && inside(ox + 1, oy) ? sub(sad(ox - 1, oy), best, sad(ox + 1, oy)) : 0;
  const fy = inside(ox, oy - 1) && inside(ox, oy + 1) ? sub(sad(ox, oy - 1), best, sad(ox, oy + 1)) : 0;
  return { x: bx + BLOCK / 2, y: by + BLOCK / 2, dx: ox + fx, dy: oy + fy };
}

/** Solves a 4 × 4 system given as rows of 5 (the last its right side). @param {Float64Array[]} m */
function solve4(m) {
  for (let c = 0; c < 4; c++) {
    let p = c;
    for (let r = c + 1; r < 4; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    if (Math.abs(m[p][c]) < 1e-9) return null;
    [m[c], m[p]] = [m[p], m[c]];
    for (let r = 0; r < 4; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k < 5; k++) m[r][k] -= f * m[c][k];
    }
  }
  return [0, 1, 2, 3].map((i) => m[i][4] / m[i][i]);
}

/**
 * The camera's move between two frames, as a zoom and turn about the middle and a shift (x' = a·x − b·y + tx,
 * y' = b·x + a·y + ty), fitted to the blocks' shifts with those that disagree (things moving on their own) left out.
 * @param {{ x: number, y: number, dx: number, dy: number }[]} points @param {number} w @param {number} h
 */
function fitMove(points, w, h) {
  let use = points.map((p) => ({ x: p.x - w / 2, y: p.y - h / 2, X: p.x + p.dx - w / 2, Y: p.y + p.dy - h / 2 }));
  /** @type {{ a: number, b: number, tx: number, ty: number } | null} */ let move = null;
  for (let pass = 0; pass < 4 && use.length >= 4; pass++) {
    const m = Array.from({ length: 4 }, () => new Float64Array(5));
    for (const p of use) {
      for (const row of [[p.x, -p.y, 1, 0, p.X], [p.y, p.x, 0, 1, p.Y]]) {
        for (let i = 0; i < 4; i++) for (let j = 0; j < 5; j++) m[i][j] += row[i] * row[j];
      }
    }
    const u = solve4(m);
    if (!u) break;
    const fit = { a: u[0], b: u[1], tx: u[2], ty: u[3] };
    move = fit;
    const misses = use.map((p) => Math.hypot(fit.a * p.x - fit.b * p.y + fit.tx - p.X, fit.b * p.x + fit.a * p.y + fit.ty - p.Y));
    const limit = Math.max(0.6, 2.5 * median(misses));
    const kept = use.filter((_, i) => misses[i] <= limit);
    if (kept.length === use.length) break;
    use = kept;
  }
  return move && { ...move, agree: use.length };
}

/** What changes besides the camera: the mean difference of b from a moved by the camera, in its middle. */
function leftOver(/** @type {Uint8Array} */ a, /** @type {Uint8Array} */ b, /** @type {number} */ w, /** @type {number} */ h, /** @type {{ a: number, b: number, tx: number, ty: number }} */ m) {
  const s2 = m.a * m.a + m.b * m.b;
  if (!(s2 > 0)) return 0;
  let sum = 0, n = 0;
  for (let Y = Math.round(h * 0.1); Y < h * 0.9; Y += 2) {
    for (let X = Math.round(w * 0.1); X < w * 0.9; X += 2) {
      const u = X - w / 2 - m.tx, v = Y - h / 2 - m.ty;
      const x = (m.a * u + m.b * v) / s2 + w / 2, y = (-m.b * u + m.a * v) / s2 + h / 2;
      if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) continue;
      const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, i = yi * w + xi;
      const was = a[i] * (1 - fx) * (1 - fy) + a[i + 1] * fx * (1 - fy) + a[i + w] * (1 - fx) * fy + a[i + w + 1] * fx * fy;
      sum += Math.abs(was - b[Y * w + X]);
      n++;
    }
  }
  return n ? sum / n : 0;
}

/** Solves an n × n system given as rows of n + 1 (the last its right side); null when it has no one answer. @param {Float64Array[]} m */
function solveN(m) {
  const n = m.length;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    if (Math.abs(m[p][c]) < 1e-9) return null;
    [m[c], m[p]] = [m[p], m[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k];
    }
  }
  return Array.from({ length: n }, (_, i) => m[i][n] / m[i][i]);
}

/**
 * The move from a to b made exact on the pixels themselves (Gauss–Newton on their brightness, a fraction of a pixel
 * true, where matching blocks rounds small moves towards none), from a first guess; pixels that disagree (things
 * moving on their own) count less. Also a brightness offset, for a picture that brightens or dims.
 * @param {Uint8Array} a @param {Uint8Array} b @param {number} w @param {number} h @param {{ a: number, b: number, tx: number, ty: number }} start
 */
function refineMove(a, b, w, h, start) {
  const gx = new Float32Array(w * h), gy = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; gx[i] = (b[i + 1] - b[i - 1]) / 2; gy[i] = (b[i + w] - b[i - w]) / 2; }
  const cx = w / 2, cy = h / 2;
  /** @type {number[]} */ const pts = [];
  for (let y = Math.round(h * 0.04) + 1; y < h * 0.96 - 1; y += 2) {
    for (let x = Math.round(w * 0.04) + 1; x < w * 0.96 - 1; x += 2) {
      const i = y * w + x;
      if (Math.abs(a[i + 1] - a[i - 1]) + Math.abs(a[i + w] - a[i - w]) >= 6) pts.push(i);
    }
  }
  if (pts.length < 200) return null;
  const bil = (/** @type {ArrayLike<number>} */ px, /** @type {number} */ x, /** @type {number} */ y) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, i = yi * w + xi;
    return px[i] * (1 - fx) * (1 - fy) + px[i + 1] * fx * (1 - fy) + px[i + w] * (1 - fx) * fy + px[i + w + 1] * fx * fy;
  };
  let m = { ...start }, bias = 0, sigma = 12, spread = 0;
  for (let iter = 0; iter < 10; iter++) {
    const M = Array.from({ length: 5 }, () => new Float64Array(6));
    /** @type {number[]} */ const misses = [];
    for (const i of pts) {
      const x = (i % w) - cx, y = Math.floor(i / w) - cy;
      const X = m.a * x - m.b * y + m.tx + cx, Y = m.b * x + m.a * y + m.ty + cy;
      if (X < 1 || Y < 1 || X >= w - 2 || Y >= h - 2) continue;
      const r = bil(b, X, Y) + bias - a[i];
      misses.push(Math.abs(r));
      const ix = bil(gx, X, Y), iy = bil(gy, X, Y);
      const J = [ix * x + iy * y, -ix * y + iy * x, ix, iy, 1];
      const k = 1.345 * sigma;
      const wt = Math.abs(r) <= k ? 1 : k / Math.abs(r);
      for (let p = 0; p < 5; p++) {
        for (let q = p; q < 5; q++) M[p][q] += wt * J[p] * J[q];
        M[p][5] -= wt * J[p] * r;
      }
    }
    if (misses.length < 200) return null;
    for (let p = 0; p < 5; p++) for (let q = 0; q < p; q++) M[p][q] = M[q][p];
    const d = solveN(M);
    if (!d) return null;
    m = { a: m.a + d[0], b: m.b + d[1], tx: m.tx + d[2], ty: m.ty + d[3] };
    bias += d[4];
    sigma = Math.max(2, 1.4826 * median(misses));
    spread = misses.reduce((s2, x) => s2 + x, 0) / misses.length;
    if (Math.abs(d[2]) + Math.abs(d[3]) < 0.005 && Math.abs(d[0]) + Math.abs(d[1]) < 1e-5) break;
  }
  return { ...m, residual: spread };
}

/** The camera from frame a to frame b: its move, and what else changes. @param {Uint8Array} a @param {Uint8Array} b @param {number} w @param {number} h */
function cameraStep(a, b, w, h) {
  const a1 = halve(a, w, h), b1 = halve(b, w, h);
  const a2 = halve(a1.g, a1.w, a1.h), b2 = halve(b1.g, b1.w, b1.h);
  const s2 = wholeShift(a2.g, b2.g, a2.w, a2.h, 6);
  const s1 = wholeShift(a1.g, b1.g, a1.w, a1.h, 2, { x: s2.x * 2, y: s2.y * 2 });
  const guess = { x: s1.x * 2, y: s1.y * 2 };
  const r = 3;
  const margin = r + Math.max(Math.abs(guess.x), Math.abs(guess.y)) + 2;
  const nx = w >= h ? 12 : 8;
  const ny = Math.max(3, Math.round((nx * h) / w));
  /** @type {{ x: number, y: number, dx: number, dy: number }[]} */ const points = [];
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const bx = Math.round(margin + ((w - 2 * margin - BLOCK) * (i + 0.5)) / nx);
      const by = Math.round(margin + ((h - 2 * margin - BLOCK) * (j + 0.5)) / ny);
      if (bx < margin || by < margin || bx + BLOCK > w - margin || by + BLOCK > h - margin) continue;
      const p = blockShift(a, b, w, h, bx, by, guess, r);
      if (p) points.push(p);
    }
  }
  const fit = points.length >= 6 ? fitMove(points, w, h) : null;
  const first = fit && fit.agree >= 5 ? fit : { a: 1, b: 0, tx: guess.x, ty: guess.y, agree: 0 };
  const exact = refineMove(a, b, w, h, first);
  /* the exact move, unless it wandered far from what the blocks saw (then the blocks' own) */
  const sane = exact && Math.abs(exact.tx - first.tx) < 3 && Math.abs(exact.ty - first.ty) < 3 && Math.abs(Math.hypot(exact.a, exact.b) - Math.hypot(first.a, first.b)) < 0.03;
  const move = sane ? /** @type {NonNullable<typeof exact>} */ (exact) : first;
  return { a: move.a, b: move.b, tx: move.tx, ty: move.ty, sure: Boolean(sane) || first.agree >= 5, residual: sane ? /** @type {NonNullable<typeof exact>} */ (exact).residual : leftOver(a, b, w, h, move) };
}

/**
 * Each frame's place against the first, from the steps between them: how far the picture has slid (x, y: shares of the
 * frame's width and height), how much bigger it is (zoom), how far it has turned (degrees), and what changed besides.
 * @param {ReturnType<typeof cameraStep>[]} steps @param {number} w @param {number} h
 */
function cameraPath(steps, w, h) {
  let M = { a: 1, b: 0, tx: 0, ty: 0 };
  const path = [{ x: 0, y: 0, zoom: 1, turn: 0, residual: 0, sure: true, jump: false }];
  /* a step whose picture changes far more than the shot's usual is a jump (a change at once inside the shot), not the camera */
  const usual = median(steps.map((s) => s.residual));
  for (const s of steps) {
    const jump = s.residual > Math.max(12, 4 * usual);
    if (s.sure && !jump) M = { a: s.a * M.a - s.b * M.b, b: s.b * M.a + s.a * M.b, tx: s.a * M.tx - s.b * M.ty + s.tx, ty: s.b * M.tx + s.a * M.ty + s.ty };
    path.push({ x: M.tx / w, y: M.ty / h, zoom: Math.hypot(M.a, M.b), turn: (Math.atan2(M.b, M.a) * 180) / Math.PI, residual: s.residual, sure: s.sure, jump });
  }
  return path;
}

/* below these the camera is still: a slide of 1.5% of the frame, a zoom of 2%, a turn of 1°, a shake of 0.15% */
const STILL = { slide: 0.015, zoom: 0.02, turn: 1, shake: 0.0015 };
/* what changes besides the camera (mean grey difference a frame) above which things move in the shot */
const MOVING = 3;

/**
 * A shot's camera in numbers and words: where the picture ends against where it starts, its shake (what the slide
 * does beyond its own 0.4 s average) and what moves in it besides.
 * @param {ReturnType<typeof cameraPath>} path @param {number} fps
 */
function describeCamera(path, fps) {
  const last = path[path.length - 1];
  /* the slide's own course near each frame: a straight line fitted to the frames within 0.2 s, so a steady pan is no shake */
  const k = Math.max(2, Math.round(fps * 0.2));
  const smooth = (/** @type {number[]} */ v) => v.map((_, i) => {
    let n = 0, sj = 0, sv = 0, sjj = 0, sjv = 0;
    for (let j = Math.max(0, i - k); j <= Math.min(v.length - 1, i + k); j++) { n++; sj += j; sv += v[j]; sjj += j * j; sjv += j * v[j]; }
    const det = n * sjj - sj * sj;
    if (Math.abs(det) < 1e-9) return sv / n;
    const slope = (n * sjv - sj * sv) / det;
    return (sv - slope * sj) / n + slope * i;
  });
  const xs = path.map((p) => p.x), ys = path.map((p) => p.y);
  const sx = smooth(xs), sy = smooth(ys);
  let e = 0;
  for (let i = 0; i < xs.length; i++) e += (xs[i] - sx[i]) ** 2 + (ys[i] - sy[i]) ** 2;
  const shake = Math.sqrt(e / xs.length);
  const steps = path.slice(1);
  const residual = steps.length ? steps.reduce((s, p) => s + p.residual, 0) / steps.length : 0;
  const unsure = steps.filter((p) => !p.sure).length;
  const words = [];
  if (Math.abs(last.zoom - 1) >= STILL.zoom) words.push(last.zoom > 1 ? `pushes in to ×${round(last.zoom, 2)}` : `pulls out to ×${round(last.zoom, 2)}`);
  const slide = Math.hypot(last.x, last.y);
  if (slide >= STILL.slide) {
    const across = Math.abs(last.x) >= Math.abs(last.y) * 0.5 ? (last.x > 0 ? 'right' : 'left') : '';
    const down = Math.abs(last.y) >= Math.abs(last.x) * 0.5 ? (last.y > 0 ? 'down' : 'up') : '';
    words.push(`the picture slides ${[down, across].filter(Boolean).join(' and ')} ${Math.round(slide * 100)}% of the frame`);
  }
  if (Math.abs(last.turn) >= STILL.turn) words.push(`turns ${round(last.turn, 1)}°`);
  if (shake >= STILL.shake) words.push(`hand-held, shaking ±${round(shake * 100, 1)}%`);
  const jumps = steps.filter((p) => p.jump).length;
  const seconds = steps.length / fps;
  const camera = unsure > steps.length / 2 ? 'camera not measurable (too plain, or all of it moves)'
    : jumps >= Math.max(3, seconds) ? 'camera not measurable (the picture changes in jumps: animation, not a camera)'
    : words.length ? words.join(', ') : 'camera still';
  const things = residual >= MOVING ? `; things move in it (${round(residual, 1)}${residual >= 3 * MOVING ? '; if a part moves on its own, as a picture inside a still frame, measure it with motion --box' : ''})` : '';
  return {
    words: `${camera}${things}${jumps ? `; ${jumps} jump${jumps > 1 ? 's' : ''} inside` : ''}`,
    x: round(last.x, 4), y: round(last.y, 4), zoom: round(last.zoom, 4), turn: round(last.turn, 2),
    shake: round(shake, 4), residual: round(residual, 2), unsure, jumps,
  };
}

/**
 * The camera over a stretch, frame by frame. @param {string} file @param {{ width: number, height: number, fps: number }} v
 * @param {{ from?: number, to?: number, short?: number, box?: { x: number, y: number, w: number, h: number } }} [o]
 */
async function measureCamera(file, v, { from, to, short = CAMERA_SHORT, box } = {}) {
  const { w, h } = shortSide(v.width * (box?.w ?? 1), v.height * (box?.h ?? 1), short);
  /** @type {ReturnType<typeof cameraStep>[]} */ const steps = [];
  /** @type {Uint8Array | null} */ let previous = null;
  await eachFrame(file, { w, h, fps: v.fps, from, to, crop: box }, (g) => {
    if (previous) steps.push(cameraStep(previous, g, w, h));
    previous = g;
  });
  return { steps, w, h };
}

/**
 * Where a picture moves inside a frame that holds still over a stretch (a template's border, title and caption bands
 * around a screenshot pushed in, bars around a film): the box, as shares of the frame, outside which no pixel changes
 * while inside it they do; null when the whole frame moves or nothing does.
 * @param {string} file @param {{ width: number, height: number, fps: number }} v @param {number} from @param {number} to
 */
async function stillFrame(file, v, from, to) {
  const { w, h } = shortSide(v.width, v.height, 96);
  const changed = new Uint8Array(w * h);
  /** @type {Uint8Array | null} */ let previous = null;
  await eachFrame(file, { w, h, fps: v.fps, from, to }, (g) => {
    if (previous) for (let i = 0; i < g.length; i++) if (Math.abs(g[i] - previous[i]) > 10) changed[i] = 1;
    previous = g;
  });
  const cols = new Float64Array(w), rows = new Float64Array(h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (changed[y * w + x]) { cols[x]++; rows[y]++; }
  for (let x = 0; x < w; x++) cols[x] /= h;
  for (let y = 0; y < h; y++) rows[y] /= w;
  const first = (/** @type {Float64Array} */ p) => p.findIndex((c) => c >= 0.08);
  const last = (/** @type {Float64Array} */ p) => p.length - 1 - [...p].reverse().findIndex((c) => c >= 0.08);
  const x0 = first(cols), x1 = last(cols), y0 = first(rows), y1 = last(rows);
  if (x0 < 0 || y0 < 0) return null;
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  /* still outside: hardly a pixel there ever changes */
  let outside = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (changed[y * w + x] && (x < x0 || x > x1 || y < y0 || y > y1)) outside++;
  const area = (bw * bh) / (w * h);
  const inset = Math.max(x0 / w, (w - 1 - x1) / w, y0 / h, (h - 1 - y1) / h);
  if (outside > 0.004 * w * h || area > 0.94 || area < 0.12 || inset < 0.03) return null;
  return { x: x0 / w, y: y0 / h, w: bw / w, h: bh / h };
}

/**
 * How much bigger than the frame a picture must be to move like `path` and never show its edge: for every frame, the
 * frame's corners taken back through the move must stay on the picture. @param {ReturnType<typeof cameraPath>} path
 */
function coverFor(path) {
  let need = 1;
  for (const p of path) {
    const t = (p.turn * Math.PI) / 180;
    const a = p.zoom * Math.cos(t), b = p.zoom * Math.sin(t), s2 = p.zoom * p.zoom;
    for (const [cx, cy] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) {
      const u = cx - p.x, v = cy - p.y;
      const x = (a * u + b * v) / s2, y = (-b * u + a * v) / s2;
      need = Math.max(need, 2 * Math.abs(x), 2 * Math.abs(y));
    }
  }
  return need;
}

// ---------------------------------------------------------------- words on screen

/* on-screen text is looked for on frames this many pixels on their short side */
const TEXT_SHORT = 360;
/* a sharp edge: neighbours this far apart in grey; a row of text: this share of its pixels on such edges */
const EDGE = 40;
const DENSE = 0.06;

/**
 * One frame's lines of text: bands of rows dense with sharp edges, each with where across it is and its edges.
 * @param {Uint8Array} g @param {number} w @param {number} h
 */
function textBands(g, w, h) {
  const edges = new Uint8Array(w * h);
  const on = new Array(h).fill(false);
  for (let y = 0; y < h; y++) {
    let n = 0;
    const o = y * w;
    for (let x = 1; x < w; x++) if (Math.abs(g[o + x] - g[o + x - 1]) > EDGE) { edges[o + x] = 1; n++; }
    on[y] = n / w >= DENSE;
  }
  /* gaps of a row or two inside a line close */
  for (let y = 1; y < h - 1; y++) {
    if (on[y] || !on[y - 1]) continue;
    let k = y;
    while (k < h && !on[k] && k - y < 3) k++;
    if (k < h && on[k] && k - y <= 2) for (let q = y; q < k; q++) on[q] = true;
  }
  /** @type {{ y0: number, y1: number, x0: number, x1: number, count: number }[]} */ const bands = [];
  const minRows = Math.max(3, Math.round(h * 0.01));
  for (let y = 0; y < h;) {
    if (!on[y]) { y++; continue; }
    let e = y;
    while (e < h && on[e]) e++;
    if (e - y >= minRows && e - y <= h * 0.2) {
      const cols = new Float32Array(w);
      let total = 0;
      for (let yy = y; yy < e; yy++) for (let x = 0; x < w; x++) if (edges[yy * w + x]) { cols[x]++; total++; }
      let acc = 0, x0 = 0, x1 = w;
      for (let x = 0; x < w; x++) { acc += cols[x]; if (acc >= total * 0.02) { x0 = x; break; } }
      acc = 0;
      for (let x = w - 1; x >= 0; x--) { acc += cols[x]; if (acc >= total * 0.02) { x1 = x + 1; break; } }
      if (x1 - x0 >= w * 0.04) bands.push({ y0: y, y1: e, x0, x1, count: total });
    }
    y = e;
  }
  return { bands, edges };
}

/** How alike two frames' edges are in a box: shared over either (1 the same). */
function edgeOverlap(/** @type {Uint8Array} */ a, /** @type {Uint8Array} */ b, /** @type {number} */ w, /** @type {{ y0: number, y1: number, x0: number, x1: number }} */ box) {
  let both = 0, either = 0;
  for (let y = box.y0; y < box.y1; y++) {
    for (let x = box.x0; x < box.x1; x++) {
      const i = y * w + x;
      /* an edge counts as kept when the other has one within a pixel across */
      const ea = a[i], eb = b[i] || b[i - 1] || b[i + 1];
      const fa = a[i] || a[i - 1] || a[i + 1];
      if (ea || b[i]) either++;
      if ((ea && eb) || (b[i] && fa)) both++;
    }
  }
  return either ? Math.min(1, both / either) : 1;
}

/** The edges in a box, kept apart from their frame. */
function cropEdges(/** @type {Uint8Array} */ edges, /** @type {number} */ w, /** @type {{ y0: number, y1: number, x0: number, x1: number }} */ box) {
  const out = new Uint8Array(edges.length);
  for (let y = box.y0; y < box.y1; y++) for (let x = box.x0; x < box.x1; x++) out[y * w + x] = edges[y * w + x];
  return out;
}

/**
 * The text on screen over time: each line of it from when it is there to when it goes or changes, where it is, how
 * high, and how it comes in. A line that changes in place (the next caption) ends and the next begins.
 * @param {string} file @param {{ width: number, height: number, fps: number, duration: number }} v
 */
async function readText(file, v) {
  const { w, h } = shortSide(v.width, v.height, TEXT_SHORT);
  /** @type {any[]} */ const open = [];
  /** @type {any[]} */ const done = [];
  const box = (/** @type {any} */ a, /** @type {any} */ b) => ({ y0: Math.min(a.y0, b.y0), y1: Math.max(a.y1, b.y1), x0: Math.max(1, Math.min(a.x0, b.x0)), x1: Math.min(w - 1, Math.max(a.x1, b.x1)) });
  const overlapY = (/** @type {any} */ a, /** @type {any} */ b) => (Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)) / Math.max(1, Math.min(a.y1 - a.y0, b.y1 - b.y0));
  await eachFrame(file, { w, h, fps: v.fps }, (g, k) => {
    const { bands, edges } = textBands(g, w, h);
    const taken = new Set();
    for (const item of [...open]) {
      let best = -1, bestScore = 0;
      bands.forEach((b, i) => {
        if (taken.has(i) || overlapY(item, b) < 0.5) return;
        const score = edgeOverlap(item.last, edges, w, box(item, b));
        if (score > bestScore) { bestScore = score; best = i; }
      });
      const b = best >= 0 ? bands[best] : null;
      /* the same text (most of its edges kept), or text still coming in (what was there is all still there) */
      const kept = b ? edgeOverlap(item.last, edges, w, box(item, b)) : 0;
      let grows = false;
      if (b && kept < 0.45 && k - item.first <= Math.round(v.fps * 0.8)) {
        let had = 0, still = 0;
        const bx = box(item, b);
        for (let y = bx.y0; y < bx.y1; y++) for (let x = bx.x0; x < bx.x1; x++) {
          const i = y * w + x;
          if (item.last[i]) { had++; if (edges[i] || edges[i - 1] || edges[i + 1]) still++; }
        }
        grows = had > 0 && still / had >= 0.7;
      }
      /* a line replaced by another of the same style in the same place keeps about half its edges: a sharp drop from
         what this line has kept frame to frame is a new line, not the same one */
      const recent = item.history.slice(-6).map((/** @type {any} */ x) => x.kept).filter((/** @type {number} */ x) => x > 0);
      const usual = recent.length >= 3 ? median(recent) : 0;
      const replaced = usual >= 0.8 && kept < 0.7 && kept < usual * 0.75;
      if (b && !replaced && (kept >= 0.45 || grows)) {
        taken.add(best);
        const bx = box(item, b);
        Object.assign(item, { y0: Math.round((item.y0 * 3 + b.y0) / 4), y1: Math.round((item.y1 * 3 + b.y1) / 4), x0: Math.min(item.x0, b.x0), x1: Math.max(item.x1, b.x1) });
        item.lastFrame = k;
        item.last = cropEdges(edges, w, bx);
        item.history.push({ k, count: b.count, x0: b.x0, x1: b.x1, kept });
      } else {
        open.splice(open.indexOf(item), 1);
        done.push(item);
      }
    }
    bands.forEach((b, i) => {
      if (taken.has(i)) return;
      open.push({ ...b, first: k, lastFrame: k, last: cropEdges(edges, w, b), history: [{ k, count: b.count, x0: b.x0, x1: b.x1, kept: 0 }] });
    });
  });
  done.push(...open);
  const minFrames = Math.max(4, Math.round(v.fps * 0.25));
  return done.filter((it) => it.lastFrame - it.first + 1 >= minFrames).map((it) => describeText(it, v, w, h)).sort((a, b) => a.from - b.from);
}

/** One line of text in the reference's numbers: when, where (shares of the frame), how high and how it comes in. */
function describeText(/** @type {any} */ it, /** @type {{ width: number, height: number, fps: number }} */ v, /** @type {number} */ w, /** @type {number} */ h) {
  const counts = it.history.map((x) => x.count);
  const full = Math.max(...counts);
  const settle = it.history.findIndex((x) => x.count >= 0.85 * full);
  const inFrames = Math.max(0, settle);
  let enter = 'at once';
  if (inFrames >= 2) {
    const first = it.history[0], at = it.history[settle];
    const fromLeft = first.x1 < at.x1 - (at.x1 - at.x0) * 0.25 && Math.abs(first.x0 - at.x0) < (at.x1 - at.x0) * 0.1;
    enter = `${fromLeft ? 'writes in from the left' : 'comes in'} over ${inFrames} frames`;
  }
  return {
    from: floorMs(it.first / v.fps), to: floorMs((it.lastFrame + 1) / v.fps),
    y: round(it.y0 / h, 3), height: round((it.y1 - it.y0) / h, 3), x: round(it.x0 / w, 3), width: round((it.x1 - it.x0) / w, 3),
    lineHeight: round(((it.y1 - it.y0) / h) * v.height), short: round(((it.y1 - it.y0) / h) * v.height / Math.min(v.width, v.height), 3),
    enter, inFrames,
  };
}

/** How most lines of a group come in: at once, or over how many frames (the middle of those that do not). @param {{ enter: string, inFrames: number }[]} lines */
function usualEnter(lines) {
  const slow = lines.filter((l) => l.inFrames >= 2);
  if (slow.length <= lines.length / 2) return `most come in at once (${lines.length - slow.length} of ${lines.length})`;
  const left = slow.filter((l) => l.enter.startsWith('writes')).length;
  return `most come in over about ${median(slow.map((l) => l.inFrames))} frames${left > slow.length / 2 ? ', written from the left' : ''} (${slow.length} of ${lines.length})`;
}

/**
 * Lines of text in groups by where they sit and how high they are: captions are a group of many in one place.
 * @param {ReturnType<typeof describeText>[]} lines
 */
function textGroups(lines) {
  /** @type {{ y: number, height: number, lines: ReturnType<typeof describeText>[] }[]} */ const groups = [];
  for (const l of lines) {
    const g = groups.find((x) => Math.abs(x.y + x.height / 2 - (l.y + l.height / 2)) < 0.04 && Math.abs(x.height - l.height) < Math.max(0.012, x.height * 0.35));
    if (g) g.lines.push(l);
    else groups.push({ y: l.y, height: l.height, lines: [l] });
  }
  return groups.map((g) => {
    const mid = (/** @type {(l: ReturnType<typeof describeText>) => number} */ f) => median(g.lines.map(f));
    const x = mid((l) => l.x), width = mid((l) => l.width);
    const centred = Math.abs(x + width / 2 - 0.5) < 0.06;
    return {
      lines: g.lines.length, y: round(mid((l) => l.y), 3), height: round(mid((l) => l.height), 3), short: round(mid((l) => l.short), 3),
      lineHeight: Math.round(mid((l) => l.lineHeight)), across: centred ? 'centred' : x + width / 2 < 0.5 ? 'left' : 'right',
      from: g.lines[0].from, to: g.lines[g.lines.length - 1].to,
      each: [round(Math.min(...g.lines.map((l) => l.to - l.from)), 2), round(Math.max(...g.lines.map((l) => l.to - l.from)), 2)],
      enter: usualEnter(g.lines),
      changes: g.lines.slice(1).map((l) => l.from),
    };
  }).sort((a, b) => b.lines - a.lines);
}

/** A colour picture's two main colours in a box: its light and dark sides of the sharp edges there (text and its edge or box). */
async function textColours(/** @type {string} */ file, /** @type {number} */ t, /** @type {{ x: number, y: number, width: number, height: number }} */ at, /** @type {{ width: number, height: number, fps: number }} */ v) {
  const { w, h } = shortSide(v.width, v.height, TEXT_SHORT * 2);
  /** @type {Uint8Array | null} */ let px = null;
  /* a few frames' worth, from the frame at or after t: a window of one frame can fall between two */
  await eachFrame(file, { w, h, fps: v.fps, from: Math.max(0, t - 0.5 / v.fps), to: t + 3 / v.fps, format: 'rgb24' }, (p) => { px ??= p; });
  if (!px) return null;
  const p = /** @type {Uint8Array} */ (px);
  const x0 = Math.max(1, Math.floor(at.x * w)), x1 = Math.min(w - 1, Math.ceil((at.x + at.width) * w));
  const y0 = Math.max(0, Math.floor(at.y * h)), y1 = Math.min(h, Math.ceil((at.y + at.height) * h));
  /* across each sharp edge, two pixels on: the inside of the stroke and what is beyond it, not the blend between */
  /** @type {{ g: number, i: number }[]} */ const lights = [];
  /** @type {{ g: number, i: number }[]} */ const darks = [];
  const grey = (/** @type {number} */ i) => p[i] * 0.3 + p[i + 1] * 0.59 + p[i + 2] * 0.11;
  for (let y = y0; y < y1; y++) {
    for (let x = x0 + 2; x < x1 - 3; x++) {
      const i = (y * w + x) * 3, j = i + 3;
      if (Math.abs(grey(i) - grey(j)) < EDGE) continue;
      const [l, d] = grey(i) > grey(j) ? [i - 3, j + 3] : [j + 3, i - 3];
      lights.push({ g: grey(l), i: l });
      darks.push({ g: grey(d), i: d });
    }
  }
  if (lights.length < 8) return null;
  const typical = (/** @type {{ g: number, i: number }[]} */ list, /** @type {boolean} */ top) => {
    const sorted = [...list].sort((a, b) => (top ? b.g - a.g : a.g - b.g)).slice(0, Math.max(1, Math.floor(list.length / 2)));
    const mid = sorted[Math.floor(sorted.length / 2)].i;
    return `#${[0, 1, 2].map((c) => p[mid + c].toString(16).padStart(2, '0')).join('')}`;
  };
  return { light: typical(lights, true), dark: typical(darks, false) };
}

// ---------------------------------------------------------------- captions: the reference's caption track, to read and reuse

/**
 * The reference's captions as a WebVTT: every line of its main caption group with its own times, its style in a NOTE
 * (place, size, colours, how lines come in), and the words left for whoever reads them; plus pictures of every line,
 * cropped and stacked with its number and time, to read the words from at once.
 * @param {string} file @param {string} [out]
 */
async function captionsCommand(file, out) {
  const v = probe(file);
  const lines = await readText(file, v);
  const groups = textGroups(lines);
  const members = (/** @type {ReturnType<typeof textGroups>[number]} */ g) => lines.filter((l) => Math.abs(l.y + l.height / 2 - (g.y + g.height / 2)) < 0.05 && Math.abs(l.height - g.height) < Math.max(0.015, g.height * 0.4));
  /* captions stay on screen through most of the film, one line after another, and appear at once (or fade or type in
     quickly); a screenshot's or a page's lines are there only while it is, and text a push-in carries through a place
     slides in over many frames. So a group counts by how much of the film its lines cover, more when they pop in */
  const captionLike = (/** @type {ReturnType<typeof textGroups>[number]} */ g) => {
    const own = members(g).sort((a, b) => a.from - b.from);
    let covered = 0, end = -1;
    for (const l of own) { const a = Math.max(l.from, end); if (l.to > a) covered += l.to - a; end = Math.max(end, l.to); }
    const quick = own.filter((l) => l.inFrames <= 8 || l.enter.startsWith('writes')).length / (own.length || 1);
    return (covered / v.duration) * (0.5 + 0.5 * quick);
  };
  const main = groups.filter((g) => g.lines >= 3).map((g) => ({ g, score: captionLike(g) })).sort((a, b) => b.score - a.score)[0]?.g ?? groups[0];
  if (!main) fail(`${file}: no lines of text found`);
  const mine = members(main);
  const longest = [...mine].sort((a, b) => (b.to - b.from) - (a.to - a.from))[0];
  const colours = longest ? await textColours(file, (longest.from + longest.to) / 2, longest, v) : null;
  const folder = resolve(out ?? join(dirname(file), basename(file, extname(file))));
  mkdirSync(folder, { recursive: true });
  const stamp = (/** @type {number} */ t) => {
    const ms = Math.round(t * 1000);
    const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
  };
  const style = `${round(main.y * 100, 1)}–${round((main.y + main.height) * 100, 1)}% down, ${main.across}, a line ${main.lineHeight} px high at ${v.width}×${v.height} (${round(main.short * 100, 1)}% of the short side)`
    + `${colours ? `, light ${colours.light} against dark ${colours.dark} at its edges` : ''}; ${main.enter}`;
  const vtt = ['WEBVTT', '', `NOTE ${basename(file)}: ${mine.length} caption lines, ${style}. Each cue's words are to be read from captions-*.jpg (its number and start time are on it).`, ''];
  mine.forEach((l, k) => vtt.push(`${k + 1}`, `${stamp(l.from)} --> ${stamp(l.to)}`, `[${k + 1}]`, ''));
  writeFileSync(join(folder, 'captions.vtt'), vtt.join('\n'));
  /* pictures of the lines: one box for all (the group's place), each line's middle frame */
  const big = shortSide(v.width, v.height, Math.min(720, Math.min(v.width, v.height)));
  const fps = v.fps;
  const picked = await pickFrames(file, mine.map((l) => Math.round(((l.from + l.to) / 2) * fps)), big.w, big.h);
  const x0 = Math.max(0, Math.floor((Math.min(...mine.map((l) => l.x)) - 0.03) * big.w));
  const x1 = Math.min(big.w, Math.ceil((Math.max(...mine.map((l) => l.x + l.width)) + 0.03) * big.w));
  const y0 = Math.max(0, Math.floor((main.y - main.height * 0.6) * big.h));
  const y1 = Math.min(big.h, Math.ceil((main.y + main.height * 1.6) * big.h));
  const cw = x1 - x0, ch = y1 - y0, label = 150, gap = 4;
  const perSheet = Math.max(1, Math.floor(2400 / (ch + gap)));
  const written = [];
  for (let s = 0; s * perSheet < mine.length; s++) {
    const part = mine.slice(s * perSheet, (s + 1) * perSheet);
    const W = label + cw, H = part.length * (ch + gap) + gap;
    const px = new Uint8Array(W * H * 3).fill(30);
    part.forEach((l, i) => {
      const src = picked.get(Math.round(((l.from + l.to) / 2) * fps));
      const oy = gap + i * (ch + gap);
      if (src) for (let y = 0; y < ch; y++) px.set(src.subarray(((y0 + y) * big.w + x0) * 3, ((y0 + y) * big.w + x1) * 3), ((oy + y) * W + label) * 3);
      writeOn(px, W, H, 4, oy + 2, `${s * perSheet + i + 1}`, 2);
      writeOn(px, W, H, 4, oy + 24, fmt(l.from), 2);
    });
    const name = join(folder, `captions-${s + 1}.jpg`);
    const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-i', '-', '-q:v', '3', name], { input: px });
    if (r.status !== 0) fail(`could not write ${name}: ${String(r.stderr).trim()}`);
    written.push(name);
  }
  console.log(`${mine.length} caption lines: ${style}`);
  console.log(`→ ${relative(process.cwd(), join(folder, 'captions.vtt')) || join(folder, 'captions.vtt')} (times and style; the words to fill in), ${written.map((w) => basename(w)).join(', ')} (every line, to read)`);
}

// ---------------------------------------------------------------- how a picture was made: the evidence

/**
 * Frames of a video by number (at its own rate), as rgb24 at w × h, in one pass. → frame number → pixels.
 * @param {string} file @param {number[]} numbers @param {number} w @param {number} h @returns {Promise<Map<number, Uint8Array>>}
 */
async function pickFrames(file, numbers, w, h) {
  const want = [...new Set(numbers.filter((n) => n >= 0))].sort((a, b) => a - b);
  /** @type {Map<number, Uint8Array>} */ const got = new Map();
  /* ffmpeg's select takes at most 100 terms: ask for 90 frames at a time */
  for (let i = 0; i < want.length; i += 90) for (const [n, px] of await pickSome(file, want.slice(i, i + 90), w, h)) got.set(n, px);
  return got;
}

/** Frames `want` (sorted, each once) of a video at w × h, rgb24. @param {string} file @param {number[]} want @param {number} w @param {number} h @returns {Promise<Map<number, Uint8Array>>} */
function pickSome(file, want, w, h) {
  return new Promise((done, failed) => {
    if (!want.length) return done(new Map());
    const size = w * h * 3;
    const expr = want.map((n) => `eq(n\\,${n})`).join('+');
    const proc = spawn('ffmpeg', ['-v', 'error', '-i', file, '-an', '-vf', `select=${expr},scale=${w}:${h}:flags=area,format=rgb24`, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], { stdio: ['ignore', 'pipe', 'pipe'] });
    /** @type {Map<number, Uint8Array>} */ const got = new Map();
    let pending = Buffer.alloc(0), k = 0, errors = '';
    proc.stdout.on('data', (/** @type {Buffer} */ chunk) => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      let at = 0;
      for (; at + size <= pending.length; at += size) { if (k < want.length) got.set(want[k], new Uint8Array(pending.subarray(at, at + size))); k++; }
      pending = pending.subarray(at);
    });
    proc.stderr.on('data', (c) => { errors += c; });
    proc.on('error', (e) => failed(new Error(`ffmpeg: ${e.message}`)));
    proc.on('close', (code) => (code === 0 ? done(got) : failed(new Error(`ffmpeg could not pick frames of ${file}: ${errors.trim()}`))));
  });
}

/**
 * What a picture's pixels say of how it was made: the share of perfectly flat 4 × 4 blocks (drawn graphics have many),
 * the grain left in its smooth areas (a camera's sensor leaves some, even after compression; drawn and rendered
 * pictures leave none), and how many colours it has (at 5 bits a channel; graphics use few).
 * @param {Uint8Array} px rgb24 @param {number} w @param {number} h
 */
function pictureTraits(px, w, h) {
  const g = new Float32Array(w * h);
  /** @type {Set<number>} */ const colours = new Set();
  for (let i = 0, j = 0; i < g.length; i++, j += 3) {
    g[i] = px[j] * 0.299 + px[j + 1] * 0.587 + px[j + 2] * 0.114;
    colours.add(((px[j] >> 3) << 10) | ((px[j + 1] >> 3) << 5) | (px[j + 2] >> 3));
  }
  let flat = 0, blocks = 0;
  for (let by = 0; by + 4 <= h; by += 4) {
    for (let bx = 0; bx + 4 <= w; bx += 4) {
      let lo = 255, hi = 0;
      for (let y = by; y < by + 4; y++) for (let x = bx; x < bx + 4; x++) { const v = g[y * w + x]; if (v < lo) lo = v; if (v > hi) hi = v; }
      blocks++;
      if (hi - lo <= 1) flat++;
    }
  }
  /** @type {number[]} */ const grain = [];
  for (let y = 1; y < h - 1; y += 2) {
    for (let x = 1; x < w - 1; x += 2) {
      const i = y * w + x;
      const gx = g[i + 1] - g[i - 1], gy = g[i + w] - g[i - w];
      if (Math.abs(gx) + Math.abs(gy) > 8) continue;
      grain.push(Math.abs(4 * g[i] - g[i + 1] - g[i - 1] - g[i + w] - g[i - w]));
    }
  }
  return { flat: round(blocks ? flat / blocks : 0, 2), grain: round(median(grain), 2), colours: colours.size };
}

/**
 * Frames that repeat the one before inside a shot's motion: a picture made at 24 frames a second and turned into 30
 * repeats one frame in five (generated video and film often do), 15 into 30 one in two. → their share and spacing.
 * @param {number[]} d each frame's change from the one before @param {number} a @param {number} b the shot's frames
 */
function repeatCadence(d, a, b) {
  const inside = [];
  for (let i = a + 1; i < b; i++) inside.push(i);
  const moving = inside.filter((i) => d[i] > 1);
  if (moving.length < 12) return null;
  const usual = median(moving.map((i) => d[i]));
  const repeats = inside.filter((i) => i > a + 1 && i < b - 1 && d[i] < Math.min(0.35, usual * 0.06) && d[i - 1] > usual * 0.3 && d[i + 1] > usual * 0.3);
  const gaps = repeats.slice(1).map((x, k) => x - repeats[k]);
  return { share: round(repeats.length / moving.length, 2), every: gaps.length ? median(gaps) : null, count: repeats.length };
}

/** Which way the pixels lean: drawn, photo, smooth or mixed (the words below say it with its numbers). @param {ReturnType<typeof pictureTraits>} t */
function madeKind(t) {
  return t.flat >= 0.3 && t.grain < 0.8 ? 'drawn' : t.grain >= 1.2 && t.flat < 0.12 ? 'photo' : t.grain < 0.8 && t.flat < 0.12 ? 'smooth' : 'mixed';
}

/** The evidence in words, with what it usually means. @param {ReturnType<typeof pictureTraits>} t @param {ReturnType<typeof repeatCadence>} r */
function madeHint(t, r) {
  const said = [];
  if (t.flat >= 0.3 && t.grain < 0.8) said.push(`drawn or rendered, no camera grain (${Math.round(t.flat * 100)}% flat, ${t.colours} colours): a page, 2D or 3D animation, or a still`);
  else if (t.grain >= 1.2 && t.flat < 0.12) said.push(`photographic (grain ${t.grain}, ${t.colours} colours): camera footage or generated video`);
  else if (t.grain < 0.8 && t.flat < 0.12) said.push(`smooth and grainless (grain ${t.grain}): rendered, generated or heavily processed`);
  else said.push(`mixed (flat ${Math.round(t.flat * 100)}%, grain ${t.grain}, ${t.colours} colours): footage with graphics, or graphics over footage`);
  if (r && r.count >= 3 && r.every && r.share >= 0.12) said.push(`1 frame in ${r.every} repeats in its motion (${r.every === 5 ? 'made at 24 fps and turned into 30: generated video and film often show this' : r.every === 2 ? 'made at half the frame rate' : 'made at a lower frame rate'})`);
  return said.join('; ');
}

// ---------------------------------------------------------------- what kind of sound

/**
 * Each second of the sound (half a second apart): whether a voice speaks or sings, music plays, or neither.
 * A voice's pitch glides: from one moment to the next it slides a little, up and down, as it speaks. An instrument holds
 * its note and then jumps to the next. So the pitch is followed through the sound (the autocorrelation of each moment,
 * its peak between 75 and 400 Hz), and each second is told by how much of its pitched sound glides and how much holds.
 * Held notes over time (the spectrum's peaks still there a moment later) are music too, with or without a pitch.
 * @param {Float32Array} samples
 */
function soundKinds(samples) {
  const hann = Float64Array.from({ length: WINDOW }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WINDOW));
  const frames = Math.floor((samples.length - WINDOW) / HOP) + 1;
  if (frames < 100) return [];
  /* the window's own autocorrelation, to undo its taper */
  const wr = new Float64Array(WINDOW), wi = new Float64Array(WINDOW);
  for (let i = 0; i < WINDOW; i++) wr[i] = hann[i];
  fft(wr, wi);
  const pw = Float64Array.from({ length: WINDOW }, (_, k) => wr[k] * wr[k] + wi[k] * wi[k]);
  const wAuto = new Float64Array(WINDOW), wAi = new Float64Array(WINDOW);
  for (let k = 0; k < WINDOW; k++) { wAuto[k] = pw[k]; wAi[k] = 0; }
  fft(wAuto, wAi);
  const level = new Float64Array(frames);
  const pitch = new Float64Array(frames);
  /** @type {number[][]} */ const peaks = [];
  const re = new Float64Array(WINDOW), im = new Float64Array(WINDOW);
  const ar = new Float64Array(WINDOW), ai = new Float64Array(WINDOW);
  const bin = (/** @type {number} */ hz) => Math.round((hz * WINDOW) / RATE);
  const [p0, p1] = [bin(150), bin(4000)];
  const [lag0, lag1] = [Math.floor(RATE / 400), Math.ceil(RATE / 75)];
  for (let f = 0; f < frames; f++) {
    let power = 0, mean = 0;
    for (let i = 0; i < WINDOW; i++) mean += samples[f * HOP + i];
    mean /= WINDOW;
    for (let i = 0; i < WINDOW; i++) { const x = samples[f * HOP + i] - mean; re[i] = x * hann[i]; im[i] = 0; power += x * x; }
    level[f] = 10 * Math.log10(power / WINDOW + 1e-12);
    fft(re, im);
    /* the spectrum's clear peaks, for held notes */
    let avg = 0;
    for (let k = p0; k <= p1; k++) avg += Math.hypot(re[k], im[k]);
    avg /= p1 - p0 + 1;
    const list = [];
    for (let k = p0 + 1; k < p1; k++) {
      const m = Math.hypot(re[k], im[k]);
      if (m > Math.hypot(re[k - 1], im[k - 1]) && m >= Math.hypot(re[k + 1], im[k + 1]) && m > 4 * avg) list.push(k);
    }
    peaks.push(list);
    /* the pitch: the autocorrelation (back from the power spectrum), its window's taper undone, its first high peak */
    if (level[f] < -45) continue;
    for (let k = 0; k < WINDOW; k++) { ar[k] = re[k] * re[k] + im[k] * im[k]; ai[k] = 0; }
    fft(ar, ai);
    const r0 = ar[0] / wAuto[0];
    if (!(r0 > 0)) continue;
    const r = (/** @type {number} */ lag) => ar[lag] / wAuto[lag] / r0;
    let top = 0;
    for (let lag = lag0; lag <= lag1; lag++) top = Math.max(top, r(lag));
    if (top < 0.5) continue;
    let best = -1;
    for (let lag = lag0 + 1; lag < lag1; lag++) {
      const v = r(lag);
      if (v >= 0.9 * top && v >= r(lag - 1) && v >= r(lag + 1)) { best = lag; break; }
    }
    if (best < 0) continue;
    const [y0, y1, y2] = [r(best - 1), r(best), r(best + 1)];
    const den = y0 - 2 * y1 + y2;
    const exact = best + (den < 0 ? (y0 - y2) / (2 * den) : 0);
    pitch[f] = RATE / exact;
  }
  const perSecond = Math.round(RATE / HOP);
  const out = [];
  for (let start = 0; start + perSecond <= frames; start += Math.round(perSecond / 2)) {
    const end = start + perSecond;
    const at = round((start * HOP) / RATE, 2);
    const loud = Math.max(...level.subarray(start, end));
    if (loud < -50) { out.push({ at, kind: 'quiet', voiced: 0, glide: 0, hold: 0, steady: 0 }); continue; }
    /* the pitch from one moment to the next: holding (under a twentieth of a semitone), gliding (up to a semitone), or jumping */
    let pitched = 0, steps = 0, glide = 0, hold = 0;
    for (let f = start; f < end; f++) {
      if (!pitch[f]) continue;
      pitched++;
      if (!pitch[f - 1]) continue;
      const d = Math.abs(12 * Math.log2(pitch[f] / pitch[f - 1]));
      steps++;
      if (d < 0.05) hold++;
      else if (d < 1) glide++;
    }
    /* held notes: peaks still there (within a bin) three moments later */
    let held = 0, total = 0;
    for (let f = start; f < end - 3; f++) {
      for (const k of peaks[f]) {
        total++;
        if (peaks[f + 3].some((q) => Math.abs(q - k) <= 1)) held++;
      }
    }
    const voiced = pitched / (end - start);
    const glides = steps ? glide / steps : 0, holds = steps ? hold / steps : 0;
    const steady = total ? held / total : 0;
    const kind = voiced >= 0.15 && steps >= 8 && glides >= 0.55 && holds < 0.3 ? 'voice' : steady >= 0.62 || (voiced >= 0.15 && holds >= 0.3) ? 'music' : 'sound';
    out.push({ at, kind, voiced: round(voiced, 2), glide: round(glides, 2), hold: round(holds, 2), steady: round(steady, 2) });
  }
  /* a lone second unlike both its neighbours takes theirs */
  for (let i = 1; i < out.length - 1; i++) if (out[i - 1].kind === out[i + 1].kind && out[i].kind !== out[i - 1].kind) out[i].kind = out[i - 1].kind;
  return out;
}

/**
 * The stretches of one kind of sound, from soundKinds: each second's kind, joined where the next goes on.
 * @param {ReturnType<typeof soundKinds>} kinds @param {string} kind @param {number} duration
 */
function stretchesOf(kinds, kind, duration) {
  /** @type {{ from: number, to: number }[]} */ const out = [];
  for (const k of kinds) {
    if (k.kind !== kind) continue;
    const from = k.at + 0.25, to = Math.min(duration, k.at + 0.75);
    const last = out[out.length - 1];
    if (last && from - last.to <= 0.6) last.to = to;
    else out.push({ from: k.at === 0 ? 0 : from, to });
  }
  return out.map((x) => ({ from: round(x.from, 2), to: round(Math.min(duration, x.to + (x.to >= duration - 0.8 ? 1 : 0)), 2) }));
}

// ---------------------------------------------------------------- loudness

/** The integrated loudness (LUFS) and true peak (dBTP) of a file's sound, by ffmpeg's EBU R128 meter; null without sound. @param {string} file */
function loudness(file) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-'], { encoding: 'utf8' });
  const text = r.stderr ?? '';
  const at = text.lastIndexOf('Summary:');
  if (at < 0) return null;
  const tail = text.slice(at);
  const num = (/** @type {RegExp} */ re) => { const m = re.exec(tail); return m ? Number(m[1]) : null; };
  return { lufs: num(/I:\s*(-?[\d.]+)\s*LUFS/), range: num(/LRA:\s*(-?[\d.]+)\s*LU/), peak: num(/Peak:\s*(-?[\d.]+)\s*dBFS/) };
}

// ---------------------------------------------------------------- motion: a stretch's camera, to put on a picture

/**
 * The camera over a stretch, frame by frame, and the same move as CSS keyframes for a picture that fills the frame.
 * @param {string} file @param {string | undefined} range @param {string} [out]
 */
async function motion(file, range, out, boxText) {
  const v = probe(file);
  const { from, to } = span(range, v.duration);
  /* a part of the frame (a picture moving inside a frame whose titles stay put): shares of it, or pixels */
  let box;
  if (boxText) {
    const n = boxText.split(',').map(Number);
    if (n.length !== 4 || n.some((x) => !Number.isFinite(x) || x < 0)) fail(`--box is x,y,w,h (shares of the frame, or pixels), not ${boxText}`);
    const px = n.some((x) => x > 1);
    box = px ? { x: n[0] / v.width, y: n[1] / v.height, w: n[2] / v.width, h: n[3] / v.height } : { x: n[0], y: n[1], w: n[2], h: n[3] };
    box = { x: Math.min(0.99, box.x), y: Math.min(0.99, box.y), w: Math.min(1 - box.x, box.w), h: Math.min(1 - box.y, box.h) };
  }
  const cam = await measureCamera(file, v, { from, to, short: MOTION_SHORT, box });
  if (!cam.steps.length) fail(`${range}: too short to see a move`);
  const path = cameraPath(cam.steps, cam.w, cam.h);
  const said = describeCamera(path, v.fps);
  const cover = Math.ceil(coverFor(path) * 1000) / 1000;
  const jumps = path.map((p, i) => (p.jump ? round(from + i / v.fps) : null)).filter((x) => x !== null);
  const folder = resolve(out ?? join(dirname(file), basename(file, extname(file))));
  mkdirSync(folder, { recursive: true });
  const name = `motion-${fmt(from)}-${fmt(to)}${box ? `-box` : ''}`;
  const n = path.length;
  const every = n > 240 ? 3 : n > 120 ? 2 : 1;
  const keep = path.map((_, i) => i).filter((i) => i % every === 0 || i === n - 1);
  const pctOf = (/** @type {number} */ i) => `${round(n > 1 ? (i / (n - 1)) * 100 : 0, 3)}%`;
  const id = name.replace(/\./g, '_');
  const css = [
    `/* ${basename(file)} ${fmt(from)}–${fmt(to)} s (${n} frames at ${v.fps} fps): ${said.words}.`,
    box ? `   Measured inside x ${round(box.x * 100, 1)}%, y ${round(box.y * 100, 1)}%, ${round(box.w * 100, 1)}% × ${round(box.h * 100, 1)}% of the frame: for a picture or clip in that place, the shifts are shares of its own size; its time starting at the clip's at:`
      : `   For a picture or clip that fills the frame (object-fit: cover), its time starting at the clip's at:`,
    `   style="animation: ${id} ${round(to - from, 3)}s linear both"`,
    `   It is ×${cover} throughout so its edge never shows. */`,
    `@keyframes ${id} {`,
    ...keep.map((i) => {
      const p = path[i];
      const [ux, uy] = box ? ['%', '%'] : ['vw', 'vh'];
      return `  ${pctOf(i)} { translate: ${round(p.x * 100, 3)}${ux} ${round(p.y * 100, 3)}${uy}; rotate: ${round(p.turn, 3)}deg; scale: ${round(p.zoom * cover, 4)}; }`;
    }),
    '}',
    '',
  ].join('\n');
  writeFileSync(join(folder, `${name}.css`), css);
  writeFileSync(join(folder, `${name}.json`), `${JSON.stringify({
    file: resolve(file), from, to, fps: v.fps, cover, said,
    frames: path.map((p, i) => ({ t: round(from + i / v.fps), x: round(p.x, 5), y: round(p.y, 5), zoom: round(p.zoom, 5), turn: round(p.turn, 3), residual: round(p.residual, 2), ...(p.jump ? { jump: true } : {}) })),
  }, null, 1)}\n`);
  console.log(`${fmt(from)}–${fmt(to)}: ${said.words}`);
  console.log(`ends at: slide x ${round(said.x * 100, 2)}%, y ${round(said.y * 100, 2)}%, zoom ×${said.zoom}, turn ${said.turn}°; shake ±${round(said.shake * 100, 2)}%`);
  if (jumps.length) console.log(`jumps (the picture changes at once, not the camera; measure each side alone): ${jumps.map(fmt).join(', ')}`);
  console.log(`a picture moved like this needs to be ×${cover} the frame`);
  console.log(`→ ${relative(process.cwd(), join(folder, `${name}.css`)) || join(folder, `${name}.css`)} (keyframes), ${name}.json (every frame)`);
}

// ---------------------------------------------------------------- sheet: frames with their times, on one picture

/* 5 × 7 dots for the times written on a sheet */
const GLYPH = /** @type {Record<string, number[]>} */ ({
  0: [14, 17, 19, 21, 25, 17, 14], 1: [4, 12, 4, 4, 4, 4, 14], 2: [14, 17, 1, 2, 4, 8, 31], 3: [31, 2, 4, 2, 1, 17, 14],
  4: [2, 6, 10, 18, 31, 2, 2], 5: [31, 16, 30, 1, 1, 17, 14], 6: [6, 8, 16, 30, 17, 17, 14], 7: [31, 1, 2, 4, 8, 8, 8],
  8: [14, 17, 17, 14, 17, 17, 14], 9: [14, 17, 17, 15, 1, 2, 12], '.': [0, 0, 0, 0, 0, 12, 12], '#': [10, 10, 31, 10, 31, 10, 10],
  ' ': [0, 0, 0, 0, 0, 0, 0], s: [0, 0, 14, 16, 14, 1, 30],
});

/** Writes `text` on an rgb picture at x, y, `k` pixels a dot, white on a darkened box. */
function writeOn(/** @type {Uint8Array} */ px, /** @type {number} */ w, /** @type {number} */ h, /** @type {number} */ x, /** @type {number} */ y, /** @type {string} */ text, /** @type {number} */ k) {
  const bw = text.length * 6 * k + 2 * k, bh = 9 * k;
  for (let yy = y; yy < Math.min(h, y + bh); yy++) for (let xx = x; xx < Math.min(w, x + bw); xx++) for (let c = 0; c < 3; c++) px[(yy * w + xx) * 3 + c] *= 0.25;
  [...text].forEach((ch, n) => {
    const rows = GLYPH[ch];
    if (!rows) return;
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 5; c++) {
        if (!(rows[r] & (16 >> c))) continue;
        for (let dy = 0; dy < k; dy++) {
          for (let dx = 0; dx < k; dx++) {
            const xx = x + k + n * 6 * k + c * k + dx, yy = y + k + r * k + dy;
            if (xx < w && yy < h) px.fill(255, (yy * w + xx) * 3, (yy * w + xx) * 3 + 3);
          }
        }
      }
    }
  });
}

/**
 * Frames of a stretch on one picture (or a few), each with its time and frame number written on it: every frame, every
 * `every` seconds, or as many as fit (24). With a transcript beside the video (or --words), what is said at each.
 * @param {string} file @param {string | undefined} range @param {{ every?: string, all?: boolean, cols?: string, cell?: string, words?: string, out?: string }} o
 */
async function sheet(file, range, o) {
  const v = probe(file);
  const { from, to } = span(range, v.duration);
  const total = Math.max(1, Math.round((to - from) * v.fps));
  const step = o.all ? 1 : o.every ? Math.max(1, Math.round(Number(o.every) * v.fps)) : Math.max(1, Math.ceil(total / 24));
  const pick = new Set();
  for (let k = 0; k < total; k += step) pick.add(k);
  const upright = v.height > v.width;
  const cell = Number(o.cell ?? (upright ? 240 : 360));
  const tw = upright ? Math.round((cell * v.width) / v.height / 2) * 2 : cell;
  const th = upright ? cell : Math.round((cell * v.height) / v.width / 2) * 2;
  const cols = Number(o.cols ?? (upright ? 8 : 5));
  /** @type {{ k: number, px: Uint8Array }[]} */ const tiles = [];
  await eachFrame(file, { w: tw, h: th, fps: v.fps, from, to, format: 'rgb24' }, (px, k) => { if (pick.has(k)) tiles.push({ k, px }); });
  const words = o.words ? vttWords(readFileSync(o.words, 'utf8')) : existsSync(transcriptOf(file)) ? vttWords(readFileSync(transcriptOf(file), 'utf8')) : null;
  const gap = 4;
  const perSheet = cols * Math.max(1, Math.floor(2400 / (th + gap)));
  const base = o.out ? resolve(o.out).replace(/\.(jpe?g|png)$/i, '') : join(dirname(resolve(file)), `${basename(file, extname(file))}-sheet-${fmt(from)}-${fmt(to)}`);
  mkdirSync(dirname(base), { recursive: true });
  const written = [];
  const k = th >= 200 ? 2 : 1;
  for (let s = 0; s * perSheet < tiles.length; s++) {
    const part = tiles.slice(s * perSheet, (s + 1) * perSheet);
    const rows = Math.ceil(part.length / cols);
    const W = cols * tw + (cols + 1) * gap, H = rows * th + (rows + 1) * gap;
    const px = new Uint8Array(W * H * 3).fill(40);
    part.forEach((t, i) => {
      const ox = gap + (i % cols) * (tw + gap), oy = gap + Math.floor(i / cols) * (th + gap);
      for (let y = 0; y < th; y++) px.set(t.px.subarray(y * tw * 3, (y + 1) * tw * 3), ((oy + y) * W + ox) * 3);
      const frameNo = Math.round(from * v.fps) + t.k;
      writeOn(px, W, H, ox + 2, oy + 2, `${fmt(from + t.k / v.fps)} #${frameNo}`, k);
    });
    const name = `${base}${tiles.length > perSheet ? `-${s + 1}` : ''}.jpg`;
    const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-i', '-', '-q:v', '3', name], { input: px });
    if (r.status !== 0) fail(`could not write ${name}: ${String(r.stderr).trim()}`);
    written.push(name);
  }
  console.log(`${tiles.length} frames of ${fmt(from)}–${fmt(to)}${step > 1 ? `, every ${step} frames (${fmt(step / v.fps)} s)` : ', every frame'}; each says its time and frame number`);
  if (words) {
    for (const t of tiles) {
      const at = from + t.k / v.fps;
      const said = words.filter((w) => w.t <= at + 0.25 && w.end >= at - 0.25).map((w) => w.text).join(' ');
      if (said) console.log(`  ${fmt(at)}: ${said}`);
    }
  }
  for (const name of written) console.log(`→ ${relative(process.cwd(), name) || name}`);
}

// ---------------------------------------------------------------- alike: which of some pictures is most like one

/** A picture as grey pixels at w × h. @param {string} file @param {number} w @param {number} h */
function greyPicture(file, w, h) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', `scale=${w}:${h}:flags=area,format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 1 << 26 });
  if (r.status !== 0 || r.stdout.length < w * h) fail(`cannot read ${file}: ${String(r.stderr).trim()}`);
  return new Uint8Array(r.stdout.subarray(0, w * h));
}

/**
 * How alike each candidate is to a target picture (a crop of the reference: a word in its font, a colour, a frame),
 * each fitted to the target's size: SSIM, and how alike their edges are. Best first.
 * @param {string} target @param {string[]} candidates
 */
function alikeCommand(target, candidates) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', target], { encoding: 'utf8' });
  const [tw0, th0] = r.stdout.trim().split(',').map(Number);
  if (!(tw0 > 0 && th0 > 0)) fail(`cannot read ${target}`);
  const k = Math.min(1, 256 / Math.max(tw0, th0));
  const w = Math.max(16, Math.round(tw0 * k)), h = Math.max(16, Math.round(th0 * k));
  const edges = (/** @type {Uint8Array} */ g) => Float32Array.from(g, (_, i) => {
    const x = i % w, y = Math.floor(i / w);
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1) return 0;
    return Math.hypot(g[i + 1] - g[i - 1], g[i + w] - g[i - w]);
  });
  const t = greyPicture(target, w, h);
  const te = edges(t);
  const rows = candidates.map((c) => {
    const g = greyPicture(c, w, h);
    return { file: c, ssim: round(ssim(t, g, w, h)), edges: round(alike(te, edges(g)), 3) };
  }).sort((a, b) => b.ssim + b.edges - (a.ssim + a.edges));
  for (const x of rows) console.log(`${x.ssim.toFixed(3)} SSIM, ${x.edges.toFixed(3)} edges  ${x.file}`);
}

// ---------------------------------------------------------------- command

const args = process.argv.slice(2);
const flag = (/** @type {string} */ name) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const toggle = (/** @type {string} */ name) => {
  const i = args.indexOf(name);
  if (i >= 0) args.splice(i, 1);
  return i >= 0;
};
const fitIt = toggle('--fit');
const noVideo = toggle('--no-video');
const all = toggle('--all');
const out = flag('--out');
const film = flag('--film');
const map = flag('--map');
const part = flag('--part');
const only = flag('--only');
const allow = flag('--allow');
const every = flag('--every');
const cols = flag('--cols');
const cell = flag('--cell');
const words = flag('--words');
const boxArg = flag('--box');
const [command, ...files] = args;
const USAGE = `node measure.mjs study <video> [--out <folder>]
       node measure.mjs sheet <video> [<from>-<to>] [--every <seconds> | --all] [--cols <n>] [--cell <px>] [--words <vtt>] [--out <file.jpg>]
       node measure.mjs motion <video> <from>-<to> [--box <x,y,w,h>] [--out <folder>]
       node measure.mjs compare <reference> <remake> [--fit | --map <ref:remake,…>] [--part <from>-<to>] [--only time,look,camera,text,sound] [--allow pictures,sound,files,words] [--out <folder>] [--film <film.html>] [--no-video]
       node measure.mjs captions <video> [--out <folder>]
       node measure.mjs alike <picture> <candidate>…`;
try {
  if (command === 'study' && files.length === 1) await study(files[0], out);
  else if (command === 'sheet' && (files.length === 1 || files.length === 2)) await sheet(files[0], files[1], { every, all, cols, cell, words, out });
  else if (command === 'motion' && files.length === 2) await motion(files[0], files[1], out, boxArg);
  else if (command === 'compare' && files.length === 2) await compare(files[0], files[1], { out, fit: fitIt, film, map, part, only, allow, noVideo });
  else if (command === 'alike' && files.length >= 2) alikeCommand(files[0], files.slice(1));
  else if (command === 'captions' && files.length === 1) await captionsCommand(files[0], out);
  else fail(USAGE);
} catch (e) {
  fail(e instanceof Error ? e.message : String(e));
}
