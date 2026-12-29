/* Pulse — Apple Health data (what Zepp syncs from the Helio Strap into Apple Health).
   Two ways in, both read on this phone only:
   1. The Health app's "Export All Health Data" file (export.zip or export.xml): full history, streamed so large files work.
   2. The "Pulse Sync" Shortcut: copies recent samples as text lines  Type|Start|End|Value|Unit  to the clipboard.
   Raw samples are boiled down to one summary per day and one summary per night (localStorage pl_health). */
(function(){
'use strict';
const K = 'pl_health';
const pad = n => String(n).padStart(2, '0');
const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const read = raw => { try{ return Object.assign({days: {}, nights: {}, workouts: [], last: 0, lastSrc: ''}, JSON.parse(raw) || {}); }catch(e){ return {days: {}, nights: {}, workouts: [], last: 0}; } };
// Charts ask for this hundreds of times a screen, so parse again only when the saved text changes. Treat the result as read-only.
let seen = {raw: undefined, db: null};
const load = () => { let raw = null; try{ raw = localStorage.getItem(K); }catch(e){} if (raw !== seen.raw) seen = {raw, db: read(raw)}; return seen.db; };
const save = d => { try{ localStorage.setItem(K, JSON.stringify(d)); return true; }catch(e){ return false; } };
const KEEP_DAYS = 400;

// ---------- sample types we keep (Health export ids and Shortcut names) ----------
// m = metric key; how = avg | sum | last | cat (sleep)
const TYPES = [
  ['HeartRateVariabilitySDNN', /variab/i, 'hrv', 'avg'],
  ['RestingHeartRate', /resting/i, 'rhr', 'avg'],
  ['WalkingHeartRateAverage', /walking heart/i, 'whr', 'avg'],
  ['HeartRate', /^heart rate$/i, 'hr', 'avg'],
  ['OxygenSaturation', /oxygen/i, 'spo2', 'avg'],
  ['RespiratoryRate', /respirat/i, 'resp', 'avg'],
  ['StepCount', /^steps?$/i, 'steps', 'sum'],
  ['ActiveEnergyBurned', /active (energy|calories)/i, 'kcal', 'sum'],
  ['BasalEnergyBurned', /resting energy|basal/i, 'bmr', 'sum'],
  ['DistanceWalkingRunning', /walking \+ running|distance/i, 'dist', 'sum'],
  ['AppleStandHour', /stand/i, null, null],
  ['VO2Max', /vo2/i, 'vo2', 'last'],
  ['AppleSleepingWristTemperature', /temperature/i, 'temp', 'avg'],
  ['BodyTemperature', /body temp/i, 'temp', 'avg'],
  ['BodyMass', /weight|body mass/i, 'weight', 'last'],
  ['SleepAnalysis', /sleep/i, 'sleep', 'cat']
];
const BY_ID = {}; TYPES.forEach(t => { BY_ID['HKQuantityTypeIdentifier' + t[0]] = t; BY_ID['HKCategoryTypeIdentifier' + t[0]] = t; });
function typeOf(name){
  if (BY_ID[name]) return BY_ID[name];
  const n = String(name).trim();
  return TYPES.find(t => t[1].test(n)) || null;
}
function sleepStage(v){
  v = String(v).toLowerCase();
  if (/deep/.test(v)) return 'deep';
  if (/rem/.test(v)) return 'rem';
  if (/core|light/.test(v)) return 'core';
  if (/awake/.test(v)) return 'awake';
  if (/inbed|in bed/.test(v)) return 'inbed';
  if (/asleep|unspecified/.test(v) || v === '1') return 'asleep';
  if (v === '0') return 'inbed';
  if (v === '2') return 'awake';
  return null;
}
// "2026-12-09 07:01:02 +1100" or ISO 8601
function parseDate(s){
  s = String(s || '').trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?$/);
  if (m){ let z = m[3] || ''; if (z && z !== 'Z' && !z.includes(':')) z = z.slice(0, 3) + ':' + z.slice(3); return new Date(`${m[1]}T${m[2].length === 5 ? m[2] + ':00' : m[2]}${z}`); }
  const d = new Date(s); return isNaN(d) ? null : d;
}
const num = v => { const n = parseFloat(String(v).replace(',', '.').replace(/[^\d.\-eE]/g, '')); return isFinite(n) ? n : null; };

// ---------- collector: raw samples → daily/nightly summaries ----------
function collector(){
  const c = {q: {}, sleep: {}, workouts: [], n: 0, minT: Infinity, maxT: 0};
  c.add = (typeName, start, end, value, unit, source) => {
    const t = typeOf(typeName); if (!t || !t[2]) return;
    const s = parseDate(start), e = parseDate(end) || s; if (!s) return;
    if (Date.now() - s > KEEP_DAYS * 864e5) return;
    c.n++; c.minT = Math.min(c.minT, +s); c.maxT = Math.max(c.maxT, +e);
    const src = source || 'Health';
    if (t[3] === 'cat'){ const st = sleepStage(value); if (st) (c.sleep[src] = c.sleep[src] || []).push([+s, +e, st]); return; }
    let v = num(value); if (v == null) return;
    if (t[2] === 'spo2' && v <= 1) v *= 100;
    if (t[2] === 'dist' && /mi/i.test(unit || '')) v *= 1.609;
    if (t[2] === 'dist' && /^m$/i.test(unit || '')) v /= 1000;
    if (t[2] === 'kcal' || t[2] === 'bmr'){ if (/kj/i.test(unit || '')) v /= 4.184; }
    if (t[2] === 'temp' && /f/i.test(unit || '') && v > 50) v = (v - 32) / 1.8;
    const k = dayKey(s), d = c.q[k] = c.q[k] || {};
    const cell = d[t[2]] = d[t[2]] || {how: t[3], src: {}};
    const a = cell.src[src] = cell.src[src] || {sum: 0, n: 0, min: Infinity, max: -Infinity, last: null, lastT: 0};
    a.sum += v; a.n++; a.min = Math.min(a.min, v); a.max = Math.max(a.max, v);
    if (+s >= a.lastT){ a.last = v; a.lastT = +s; }
    if (t[2] === 'hr'){                                   // overnight low (midnight–6 am) for sleeping heart rate
      const h = s.getHours(); if (h < 6){ a.night = Math.min(a.night ?? Infinity, v); }
    }
  };
  c.workout = w => { if (w && w.start && Date.now() - w.start < KEEP_DAYS * 864e5) c.workouts.push(w); };
  return c;
}

// Merge a finished collector into storage. A new value replaces an old one only when it's at least as complete,
// so overlapping imports never double count.
function commit(c, label){
  const db = structuredClone(load());   // own copy, because this one is changed
  Object.entries(c.q).forEach(([k, d]) => {
    const day = db.days[k] = db.days[k] || {};
    Object.entries(d).forEach(([m, cell]) => {
      // pick one source per metric per day: the one with the most samples (stops phone + strap steps adding up)
      const best = Object.values(cell.src).sort((a, b) => b.n - a.n)[0]; if (!best) return;
      const val = cell.how === 'sum' ? best.sum : cell.how === 'last' ? best.last : best.sum / best.n;
      const old = day[m];
      if (old && old.n > best.n && cell.how !== 'last') return;
      const o = {v: Math.round(val * 10) / 10, n: best.n};
      if (m === 'hr' || m === 'spo2'){ o.min = Math.round(best.min); o.max = Math.round(best.max); }
      if (m === 'hr' && best.night != null && isFinite(best.night)) o.night = Math.round(best.night);
      day[m] = o;
    });
  });
  // sleep: per source, sort segments, split into sessions at gaps over 3 h, keep the longest per wake-up day
  const nights = {};
  Object.entries(c.sleep).forEach(([src, segs]) => {
    segs.sort((a, b) => a[0] - b[0]);
    let cur = null; const sessions = [];
    segs.forEach(sg => { if (!cur || sg[0] - cur.end > 3 * 3600e3){ cur = {start: sg[0], end: sg[1], segs: []}; sessions.push(cur); } cur.segs.push(sg); cur.end = Math.max(cur.end, sg[1]); });
    sessions.forEach(s => {
      const n = summariseNight(s, src); if (!n || n.asleep < 60) return;
      const k = dayKey(new Date(s.end)), prev = nights[k];
      if (!prev || n.score.stages > prev.score.stages || (n.score.stages === prev.score.stages && n.asleep > prev.asleep)) nights[k] = n;
    });
  });
  Object.entries(nights).forEach(([k, n]) => { const old = db.nights[k]; if (!old || n.asleep >= old.asleep - 5 || n.score.stages > old.score.stages) db.nights[k] = n; });
  // workouts: de-duplicate by start time
  const seen = new Set(db.workouts.map(w => Math.round(w.start / 60000)));
  c.workouts.forEach(w => { const key = Math.round(w.start / 60000); if (!seen.has(key)){ seen.add(key); db.workouts.push(w); } });
  db.workouts.sort((a, b) => b.start - a.start); db.workouts = db.workouts.slice(0, 600);
  // trim old days
  const cut = dayKey(new Date(Date.now() - KEEP_DAYS * 864e5));
  Object.keys(db.days).forEach(k => { if (k < cut) delete db.days[k]; });
  Object.keys(db.nights).forEach(k => { if (k < cut) delete db.nights[k]; });
  // keep the detailed sleep timeline only for the last 60 nights (storage space)
  Object.keys(db.nights).sort().slice(0, -60).forEach(k => { delete db.nights[k].segs; });
  db.last = Date.now(); db.lastSrc = label;
  if (!save(db)) throw new Error('Not enough space on this phone to save the data');
  return {samples: c.n, days: Object.keys(c.q).length, nights: Object.keys(nights).length, workouts: c.workouts.length,
    from: isFinite(c.minT) ? c.minT : null, to: c.maxT || null};
}

function summariseNight(s, src){
  const mins = {deep: 0, core: 0, rem: 0, awake: 0, asleep: 0, inbed: 0};
  // stage segments take priority over "in bed"; count each minute once by painting a minute grid
  const t0 = Math.floor(s.start / 60000), t1 = Math.ceil(s.end / 60000), L = t1 - t0;
  if (L <= 0 || L > 24 * 60) return null;
  const rank = {inbed: 1, asleep: 2, awake: 3, core: 4, rem: 5, deep: 6};
  const grid = new Array(L).fill(null);
  s.segs.forEach(([a, b, st]) => { for (let i = Math.max(0, Math.floor(a / 60000) - t0); i < Math.min(L, Math.ceil(b / 60000) - t0); i++) if (!grid[i] || rank[st] > rank[grid[i]]) grid[i] = st; });
  grid.forEach(g => { if (g) mins[g]++; });
  const staged = mins.deep + mins.core + mins.rem;
  const asleep = staged + mins.asleep;
  // compress the grid into [startMinuteOffset, length, stage]
  const segs = []; grid.forEach((g, i) => { const l = segs[segs.length - 1]; if (l && l[2] === (g || 'gap')) l[1]++; else segs.push([i, 1, g || 'gap']); });
  const firstSleep = grid.findIndex(g => g && g !== 'inbed' && g !== 'awake');
  let lastSleep = -1; for (let i = L - 1; i >= 0; i--) if (grid[i] && grid[i] !== 'inbed' && grid[i] !== 'awake'){ lastSleep = i; break; }
  let wakeups = 0; for (let i = 1; i < L; i++) if (grid[i] === 'awake' && grid[i - 1] !== 'awake' && i > firstSleep && i < lastSleep) wakeups++;
  const inBed = L - grid.filter(g => !g).length;
  const n = {start: s.start, end: s.end, src, inBed, asleep, deep: mins.deep, core: mins.core, rem: mins.rem, awake: mins.awake,
    latency: firstSleep > 0 ? firstSleep : 0, wakeups, segs};
  n.score = sleepScore(n);
  return n;
}

// ---------- scores ----------
// Sleep score 0–100: duration 40, efficiency 20, deep 15, REM 15, restfulness 10 (stages missing → duration + efficiency only)
function sleepScore(n, need){
  need = need || 480;
  const has = n.deep + n.core + n.rem > 0;
  const dur = Math.max(0, Math.min(1, n.asleep / need)) - Math.max(0, (n.asleep - 600) / 600);
  const eff = n.inBed ? n.asleep / n.inBed : 0, effS = Math.max(0, Math.min(1, (eff - .75) / .2));
  const band = (p, lo, hi) => p >= lo && p <= hi ? 1 : p < lo ? Math.max(0, p / lo) : Math.max(0, 1 - (p - hi) / hi);
  const deepS = has ? band(n.deep / n.asleep, .13, .25) : 0, remS = has ? band(n.rem / n.asleep, .18, .27) : 0;
  const restS = Math.max(0, 1 - n.wakeups / 8 - n.awake / 120);
  const total = has ? dur * 40 + effS * 20 + deepS * 15 + remS * 15 + restS * 10 : (dur * 40 + effS * 20 + restS * 10) / 70 * 100;
  return {total: Math.round(Math.max(0, Math.min(100, total))), dur: Math.round(dur * 100), eff: Math.round(eff * 100), deep: Math.round(deepS * 100), rem: Math.round(remS * 100), rest: Math.round(restS * 100), stages: has ? 1 : 0};
}

// Baseline from the 30 days before `k` (not including k)
function baseline(metric, k, getter){
  const db = load(), vals = [];
  for (let i = 1; i <= 30; i++){ const d = new Date(k + 'T12:00:00'); d.setDate(d.getDate() - i); const v = getter(db, dayKey(d)); if (v != null) vals.push(v); }
  if (vals.length < 4) return null;
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length) || mean * .08;
  return {mean, sd, n: vals.length};
}
const getHrv = (db, k) => db.days[k] && db.days[k].hrv ? db.days[k].hrv.v : null;
const getRhr = (db, k) => db.days[k] && db.days[k].rhr ? db.days[k].rhr.v : null;

// Recovery 0–100: HRV vs your normal (50%), resting HR vs your normal (25%), last night's sleep (25%)
function recovery(k){
  const db = load(), hrv = getHrv(db, k), rhr = getRhr(db, k), night = db.nights[k];
  const bh = baseline('hrv', k, getHrv), br = baseline('rhr', k, getRhr);
  const parts = [];
  if (hrv != null && bh) parts.push([50, Math.max(0, Math.min(1, .5 + (hrv - bh.mean) / bh.sd / 4))]);
  if (rhr != null && br) parts.push([25, Math.max(0, Math.min(1, .5 - (rhr - br.mean) / br.sd / 4))]);
  if (night) parts.push([25, night.score.total / 100]);
  if (!parts.length || (!bh && !br)) return {score: null, hrv, rhr, bh, br, night, building: true};
  const w = parts.reduce((a, p) => a + p[0], 0);
  return {score: Math.round(parts.reduce((a, p) => a + p[0] * p[1], 0) / w * 100), hrv, rhr, bh, br, night};
}

// ---------- 1) Health app export (zip or xml), streamed ----------
async function importExport(file, progress){
  const c = collector();
  let stream, total = file.size;
  if (/\.zip$/i.test(file.name) || (await file.slice(0, 2).text()) === 'PK'){
    const ent = await findZipEntry(file, /(^|\/)export\.xml$/i);
    if (!ent) throw new Error('No export.xml inside that zip');
    const raw = file.slice(ent.dataStart, ent.dataStart + ent.csize);
    total = ent.csize;
    let done = 0;
    const counter = new TransformStream({transform(ch, ctl){ done += ch.byteLength; progress && progress(done / total); ctl.enqueue(ch); }});
    stream = raw.stream().pipeThrough(counter);
    if (ent.method === 8){
      if (typeof DecompressionStream === 'undefined') throw new Error('Update iOS to open zip files, or unzip it in Files first');
      stream = stream.pipeThrough(new DecompressionStream('deflate-raw'));
    } else if (ent.method !== 0) throw new Error('Unsupported zip format');
  } else {
    let done = 0;
    stream = file.stream().pipeThrough(new TransformStream({transform(ch, ctl){ done += ch.byteLength; progress && progress(done / total); ctl.enqueue(ch); }}));
  }
  await parseXmlStream(stream.pipeThrough(new TextDecoderStream()), c);
  progress && progress(1);
  return commit(c, 'Health export');
}

async function findZipEntry(file, re){
  const tailLen = Math.min(file.size, 66000 + 22);
  const tail = new DataView(await file.slice(file.size - tailLen).arrayBuffer());
  let eocd = -1; for (let i = tail.byteLength - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50){ eocd = i; break; }
  if (eocd < 0) throw new Error('That zip file looks damaged');
  let cdCount = tail.getUint16(eocd + 10, true), cdSize = tail.getUint32(eocd + 12, true), cdOff = tail.getUint32(eocd + 16, true);
  if (cdOff === 0xffffffff || cdCount === 0xffff){          // zip64
    const loc = eocd - 20;
    if (loc >= 0 && tail.getUint32(loc, true) === 0x07064b50){
      const z64off = Number(tail.getBigUint64(loc + 8, true));
      const z = new DataView(await file.slice(z64off, z64off + 56).arrayBuffer());
      cdCount = Number(z.getBigUint64(32, true)); cdSize = Number(z.getBigUint64(40, true)); cdOff = Number(z.getBigUint64(48, true));
    }
  }
  const cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer()), dec = new TextDecoder();
  for (let p = 0, i = 0; i < cdCount && p + 46 <= cd.byteLength; i++){
    if (cd.getUint32(p, true) !== 0x02014b50) break;
    const method = cd.getUint16(p + 10, true); let csize = cd.getUint32(p + 20, true), usize = cd.getUint32(p + 24, true);
    const nl = cd.getUint16(p + 28, true), xl = cd.getUint16(p + 30, true), cl = cd.getUint16(p + 32, true); let off = cd.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(cd.buffer, p + 46, nl));
    if (re.test(name)){
      for (let x = p + 46 + nl; x < p + 46 + nl + xl;){              // zip64 extra field
        const id = cd.getUint16(x, true), sz = cd.getUint16(x + 2, true); let q = x + 4;
        if (id === 1){ if (usize === 0xffffffff){ usize = Number(cd.getBigUint64(q, true)); q += 8; } if (csize === 0xffffffff){ csize = Number(cd.getBigUint64(q, true)); q += 8; } if (off === 0xffffffff){ off = Number(cd.getBigUint64(q, true)); } }
        x += 4 + sz;
      }
      const lh = new DataView(await file.slice(off, off + 30).arrayBuffer());
      const dataStart = off + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
      return {name, method, csize, usize, dataStart};
    }
    p += 46 + nl + xl + cl;
  }
  return null;
}

const attr = (s, a) => { const m = s.match(new RegExp('\\s' + a + '="([^"]*)"')); return m ? m[1] : null; };
const ACT = t => String(t || '').replace('HKWorkoutActivityType', '').replace(/([a-z])([A-Z])/g, '$1 $2');
async function parseXmlStream(stream, c){
  const rd = stream.getReader(); let buf = '', wk = null;
  const line = l => {
    const i = l.indexOf('<'); if (i < 0) return;
    const tag = l.slice(i + 1, i + 12);
    if (tag.startsWith('Record ')){
      const t = attr(l, 'type'); if (!t || !typeOf(t)) return;
      c.add(t, attr(l, 'startDate'), attr(l, 'endDate'), attr(l, 'value'), attr(l, 'unit'), attr(l, 'sourceName'));
    } else if (tag.startsWith('Workout ')){
      const s = parseDate(attr(l, 'startDate')), e = parseDate(attr(l, 'endDate'));
      wk = s ? {start: +s, secs: Math.round(((e || s) - s) / 1000), type: ACT(attr(l, 'workoutActivityType')), src: attr(l, 'sourceName') || '',
        kcal: num(attr(l, 'totalEnergyBurned')), dist: num(attr(l, 'totalDistance'))} : null;
      if (wk && attr(l, 'duration')) wk.secs = Math.round(num(attr(l, 'duration')) * (/min/.test(attr(l, 'durationUnit') || 'min') ? 60 : 1));
      if (l.includes('/>') && !l.includes('</Workout')){ c.workout(wk); wk = null; }
    } else if (wk && tag.startsWith('WorkoutStat')){
      const t = attr(l, 'type') || '';
      if (/ActiveEnergy/.test(t)) wk.kcal = num(attr(l, 'sum'));
      if (/HeartRate/.test(t)){ wk.avg = Math.round(num(attr(l, 'average'))); wk.max = Math.round(num(attr(l, 'maximum'))); }
      if (/Distance/.test(t)) wk.dist = num(attr(l, 'sum'));
    } else if (wk && l.includes('</Workout>')){ c.workout(wk); wk = null; }
  };
  for (;;){
    const {done, value} = await rd.read();
    if (value) buf += value;
    let p; while ((p = buf.indexOf('\n')) >= 0){ line(buf.slice(0, p)); buf = buf.slice(p + 1); }
    if (done){ if (buf) line(buf); break; }
  }
}

// ---------- 2) Shortcut text: one sample per line  Type|Start|End|Value|Unit  (tabs or ; also fine) ----------
function importText(text){
  const c = collector(); let rows = 0;
  String(text || '').split(/\r?\n/).forEach(l => {
    const p = l.split(/\s*[|\t;]\s*/); if (p.length < 4) return;
    rows++; c.add(p[0], p[1], p[2], p[3], p[4] || '', p[5] || 'Shortcut');
  });
  if (!rows) throw new Error('Nothing to import. Run the Pulse Sync shortcut first.');
  return commit(c, 'Shortcut');
}

window.PulseHealth = {load, importExport, importText, recovery, baseline, sleepScore, getHrv, getRhr, dayKey, _collector: collector, _commit: commit};
})();
