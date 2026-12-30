/* Pulse — Manny's personal health tracker for the Amazfit Helio Strap.
   Reads live heart rate over the standard Bluetooth Heart Rate service (Web Bluetooth: Chrome on Android, desktop Chrome/Edge).
   The strap must have "Heart rate broadcast" turned on in the Zepp app.
   Everything is saved on this phone only (localStorage, keys start with pl_). */
(function(){
'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store = {
  get(k, d){ try{ const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; }catch(e){ return d; } },
  set(k, v){ try{ localStorage.setItem(k, JSON.stringify(v)); }catch(e){} }
};
const toast = m => { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2400); };
const pad = n => String(n).padStart(2, '0');
const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromKey = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (k, n) => { const d = fromKey(k); d.setDate(d.getDate() + n); return dayKey(d); };
const today = () => dayKey(new Date());
const dur = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return h ? `${h}:${pad(m)}:${pad(x)}` : `${m}:${pad(x)}`; };
const mins = s => Math.round(s / 60);
const KJ = 4.184;

const K = {sess: 'pl_sessions', rest: 'pl_rest', me: 'pl_me', dev: 'pl_device', type: 'pl_type', theme: 'pl_theme'};

// ---------------- profile, zones, energy ----------------
const me = () => Object.assign({sex: 'm', age: 25, w: 75, h: 178, max: 0, goal: 150, unit: 'kcal'}, store.get(K.me, {}));
const eUnit = () => me().unit === 'kj' ? 'kJ' : 'kcal';
const eVal = k => Math.round(eUnit() === 'kJ' ? k * KJ : k).toLocaleString('en-AU');
const maxHR = () => me().max || Math.round(208 - 0.7 * me().age);      // Tanaka formula unless set
const ZONES = [
  {n: 'Warm up', lo: .5, col: '#b9683f'},
  {n: 'Fat burn', lo: .6, col: '#e0802f'},
  {n: 'Aerobic', lo: .7, col: '#f5a628'},
  {n: 'Anaerobic', lo: .8, col: '#ffd268'},
  {n: 'Peak', lo: .9, col: '#fff4d6'}
];
function zoneOf(bpm){ const f = bpm / maxHR(); let z = -1; ZONES.forEach((x, i) => { if (f >= x.lo) z = i; }); return z; }
// Keytel et al. 2005: energy from heart rate during exercise, kcal per minute
function kcalPerMin(bpm){
  const p = me();
  const v = p.sex === 'f'
    ? (-20.4022 + 0.4472 * bpm - 0.1263 * p.w + 0.074 * p.age) / KJ
    : (-55.0969 + 0.6309 * bpm + 0.1988 * p.w + 0.2017 * p.age) / KJ;
  return Math.max(0, v);
}
const activeSecs = s => s.zones.slice(1).reduce((a, b) => a + b, 0);    // time at 60%+ of max = active minutes

const TYPES = [['Workout', 'heartbeat'], ['Run', 'run'], ['Walk', 'walk'], ['Gym', 'barbell'], ['Cycle', 'bike'], ['Sport', 'ball'], ['HIIT', 'flame'], ['Yoga', 'yoga']];   // name, icon
const TYPE_ICON = Object.fromEntries(TYPES);

// ---------------- Bluetooth ----------------
const HR_SVC = 'heart_rate', HR_CHR = 'heart_rate_measurement', BAT_SVC = 'battery_service', BAT_CHR = 'battery_level';
const st = {dev: null, chr: null, bpm: 0, last: 0, rr: [], bat: null, live: [], status: 'off', retry: 0, manual: false};
const supported = () => !!(navigator.bluetooth && navigator.bluetooth.requestDevice);

function parseHR(dv){
  const flags = dv.getUint8(0); let i = 1;
  const bpm = flags & 1 ? dv.getUint16(i, true) : dv.getUint8(i); i += flags & 1 ? 2 : 1;
  const contact = (flags & 6) !== 4;                      // contact supported but not detected = off the arm
  if (flags & 8) i += 2;                                  // energy expended field
  const rr = [];
  if (flags & 16) for (; i + 1 < dv.byteLength; i += 2) rr.push(dv.getUint16(i, true) / 1024 * 1000);
  return {bpm, contact, rr};
}

function onHR(ev){
  const m = parseHR(ev.target.value), now = Date.now();
  if (!m.bpm || !m.contact){ st.bpm = 0; draw(); return; }
  st.bpm = m.bpm; st.last = now;
  st.live.push([now, m.bpm]); while (st.live.length && now - st.live[0][0] > 180000) st.live.shift();
  m.rr.forEach(r => st.rr.push([now, r])); while (st.rr.length && now - st.rr[0][0] > 120000) st.rr.shift();
  tickWorkout(now, m.bpm);
  tickRest(m.bpm);
  draw();
}

async function connect(dev){
  st.dev = dev; st.status = 'connecting'; draw();
  dev.removeEventListener('gattserverdisconnected', onDrop);
  dev.addEventListener('gattserverdisconnected', onDrop);
  const srv = await dev.gatt.connect();
  st.chr = await (await srv.getPrimaryService(HR_SVC)).getCharacteristic(HR_CHR);
  st.chr.addEventListener('characteristicvaluechanged', onHR);
  await st.chr.startNotifications();
  st.status = 'on'; st.retry = 0; st.manual = false;
  store.set(K.dev, {id: dev.id, name: dev.name || 'Helio Strap'});
  try{ st.bat = (await (await (await srv.getPrimaryService(BAT_SVC)).getCharacteristic(BAT_CHR)).readValue()).getUint8(0); }catch(e){ st.bat = null; }
  draw();
}

async function pick(){
  if (!supported()){ toast('Bluetooth needs Chrome on Android'); return; }
  try{
    const dev = await navigator.bluetooth.requestDevice({filters: [{services: [HR_SVC]}], optionalServices: [BAT_SVC]});
    await connect(dev);
    toast(`Connected to ${dev.name || 'your strap'}`);
  }catch(e){
    st.status = st.chr ? 'on' : 'off'; draw();
    if (e && e.name === 'NotFoundError') return;           // picker closed
    toast('Couldn\'t connect. Is heart rate broadcast on in Zepp?');
  }
}

// Reconnect a strap picked before, without the picker (where Chrome allows it).
async function autoConnect(){
  if (!supported() || !navigator.bluetooth.getDevices || st.status !== 'off') return;
  const saved = store.get(K.dev, null); if (!saved) return;
  try{
    const dev = (await navigator.bluetooth.getDevices()).find(d => d.id === saved.id); if (!dev) return;
    await connect(dev);
  }catch(e){ st.status = 'off'; draw(); }
}

function onDrop(){
  st.chr = null; st.bpm = 0;
  if (st.manual){ st.status = 'off'; draw(); return; }
  st.status = 'lost'; draw();
  if (st.retry < 6){
    const wait = 1000 * Math.pow(2, st.retry++);
    setTimeout(() => { if (st.dev && st.status === 'lost') connect(st.dev).catch(onDrop); }, wait);
  } else { st.status = 'off'; draw(); toast('Lost your strap. Tap Connect to try again.'); }
}
function disconnect(){
  st.manual = true;
  if (st.dev && st.dev.gatt.connected) st.dev.gatt.disconnect(); else { st.status = 'off'; draw(); }
}

// ---------------- workouts ----------------
let wk = null;              // {start, pausedAt, pausedMs, pts:[[t,bpm]], zones:[s×5], kcal, last, type}
let wakeLock = null;
async function keepAwake(on){
  try{
    if (on && 'wakeLock' in navigator && !wakeLock){ wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
    if (!on && wakeLock){ await wakeLock.release(); wakeLock = null; }
  }catch(e){}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible'){ if (wk) keepAwake(true); if (st.status === 'off') autoConnect(); if (view === 'now') render(); }
});
window.addEventListener('beforeunload', e => { if (wk){ e.preventDefault(); e.returnValue = ''; } });

function startWorkout(){
  if (st.status !== 'on'){ toast('Connect your strap first'); return; }
  wk = {start: Date.now(), pausedAt: 0, pausedMs: 0, pts: [], zones: [0, 0, 0, 0, 0], kcal: 0, last: 0, type: store.get(K.type, 'Workout')};
  keepAwake(true); draw();
}
function tickWorkout(now, bpm){
  if (!wk || wk.pausedAt) return;
  if (wk.last){
    const dt = Math.min(5, (now - wk.last) / 1000);        // ignore long gaps (strap dropped out)
    wk.kcal += kcalPerMin(bpm) * dt / 60;
    const z = zoneOf(bpm); if (z >= 0) wk.zones[z] += dt;
  }
  wk.last = now;
  const lp = wk.pts[wk.pts.length - 1];
  if (!lp || now - lp[0] >= 5000) wk.pts.push([now, bpm]);   // keep one point every 5 s
}
const wkSecs = () => wk ? ((wk.pausedAt || Date.now()) - wk.start - wk.pausedMs) / 1000 : 0;
function pauseWorkout(){
  if (!wk) return;
  if (wk.pausedAt){ wk.pausedMs += Date.now() - wk.pausedAt; wk.pausedAt = 0; wk.last = 0; }
  else wk.pausedAt = Date.now();
  draw();
}
function stopWorkout(){
  if (!wk) return;
  const secs = wkSecs(), bpms = wk.pts.map(p => p[1]);
  keepAwake(false);
  if (secs < 60 || !bpms.length){ wk = null; draw(); toast('Too short to save (under a minute)'); return; }
  const s = {id: 'w' + wk.start, day: dayKey(new Date(wk.start)), start: wk.start, secs: Math.round(secs), type: wk.type,
    avg: Math.round(bpms.reduce((a, b) => a + b, 0) / bpms.length), max: Math.max(...bpms),
    kcal: Math.round(wk.kcal), zones: wk.zones.map(Math.round), pts: wk.pts.map(p => [Math.round((p[0] - wk.start) / 1000), p[1]])};
  const all = sessions(); all.unshift(s); store.set(K.sess, all.slice(0, 500));
  wk = null; render();
  toast(`Saved, ${eVal(s.kcal)} ${eUnit()}`);
  openSession(s.id);
}
const sessions = () => store.get(K.sess, []);

// ---------------- resting heart rate + HRV check ----------------
let rest = null;            // {start, vals:[]}
const REST_S = 60;
function startRest(){
  if (st.status !== 'on'){ toast('Connect your strap first'); return; }
  rest = {start: Date.now(), vals: []}; st.rr = []; draw();
}
function tickRest(bpm){
  if (!rest) return;
  rest.vals.push(bpm);
  if ((Date.now() - rest.start) / 1000 < REST_S) return;
  if (rest.vals.length < 10){ rest = null; toast('Not enough readings. Try again.'); draw(); return; }
  const v = rest.vals.slice(Math.floor(rest.vals.length / 3));       // skip the first third while settling
  const w = Math.min(10, v.length), avgs = [];
  for (let i = 0; i + w <= v.length; i++) avgs.push(v.slice(i, i + w).reduce((a, b) => a + b, 0) / w);
  const r = Math.round(Math.min(...avgs)), hrv = rmssd();
  const m = store.get(K.rest, {}); m[today()] = hrv != null ? {bpm: r, hrv} : {bpm: r}; store.set(K.rest, m);
  rest = null; toast(`Resting heart rate: ${r} bpm${hrv != null ? `, HRV ${hrv} ms` : ''}`); draw();
}
const restOf = k => { const v = store.get(K.rest, {})[k]; return v == null ? null : typeof v === 'number' ? {bpm: v} : v; };

// RMSSD from beat-to-beat intervals (last 2 minutes), a common HRV number
function rmssd(){
  const r = st.rr.map(x => x[1]).filter(v => v > 300 && v < 2000);
  if (r.length < 20) return null;
  let s = 0, n = 0; for (let i = 1; i < r.length; i++){ const d = r[i] - r[i - 1]; if (Math.abs(d) < 250){ s += d * d; n++; } }
  return n ? Math.round(Math.sqrt(s / n)) : null;
}

// ---------------- day & week numbers ----------------
function dayStats(k){
  const ss = sessions().filter(s => s.day === k);
  return {n: ss.length, kcal: ss.reduce((a, s) => a + s.kcal, 0), act: ss.reduce((a, s) => a + activeSecs(s), 0) / 60, secs: ss.reduce((a, s) => a + s.secs, 0)};
}
function weekActive(k){ let t = 0; for (let i = 0; i < 7; i++) t += dayStats(addDays(k, -i)).act; return t; }

// ---------------- icons and small helpers ----------------
// Line icons from Tabler Icons (MIT licence), 24 px grid.
const IC = {
  heartbeat: 'M19.5 13.572l-7.5 7.428l-2.896 -2.868m-6.117 -8.104a5 5 0 0 1 9.013 -3.022a5 5 0 1 1 7.5 6.572M3 13h2l2 3l2 -6l1 3h3',
  barbell: 'M2 12h1M6 8h-2a1 1 0 0 0 -1 1v6a1 1 0 0 0 1 1h2M6 7v10a1 1 0 0 0 1 1h1a1 1 0 0 0 1 -1v-10a1 1 0 0 0 -1 -1h-1a1 1 0 0 0 -1 1M9 12h6M15 7v10a1 1 0 0 0 1 1h1a1 1 0 0 0 1 -1v-10a1 1 0 0 0 -1 -1h-1a1 1 0 0 0 -1 1M18 8h2a1 1 0 0 1 1 1v6a1 1 0 0 1 -1 1h-2M22 12h-1',
  run: 'M11.007 5a2 2 0 1 0 4 0a2 2 0 1 0 -4 0M4 17l5 1l.75 -1.5M15 21v-4l-4 -3l1 -6M7 12v-3l5 -1l3 3l3 1',
  walk: 'M11 5a2 2 0 1 0 4 0a2 2 0 1 0 -4 0M7 21l3 -4M16 21l-2 -4l-3 -3l1 -6M6 12l2 -3l4 -1l3 3l3 1',
  bike: 'M2 18a3 3 0 1 0 6 0a3 3 0 0 0 -6 0M16 18a3 3 0 1 0 6 0a3 3 0 0 0 -6 0M12 19v-4l-3 -3l5 -4l2 3h3M13.007 5a2 2 0 1 0 4 0a2 2 0 1 0 -4 0',
  ball: 'M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0M6 5.3a9 9 0 0 1 0 13.4M18 5.3a9 9 0 0 0 0 13.4',
  flame: 'M12 10.941c2.333 -3.308 .167 -7.823 -1 -8.941c0 3.395 -2.235 5.299 -3.667 6.706c-1.43 1.408 -2.333 3.294 -2.333 5.588c0 3.704 3.134 6.706 7 6.706c3.866 0 7 -3.002 7 -6.706c0 -1.712 -1.232 -4.403 -2.333 -5.588c-2.084 3.353 -3.257 3.353 -4.667 2.235',
  yoga: 'M4 20h4l1.5 -3M17 20l-1 -5h-5l1 -7M4 10l4 -1l4 -1l4 1.5l4 1.5M10.007 5a2 2 0 1 0 4 0a2 2 0 1 0 -4 0',
  swim: 'M14 8a2 2 0 1 0 4 0a2 2 0 1 0 -4 0M6 11l4 -2l3.5 3l-1.5 2M3 16.75a2.4 2.4 0 0 0 1 .25a2.4 2.4 0 0 0 2 -1a2.4 2.4 0 0 1 2 -1a2.4 2.4 0 0 1 2 1a2.4 2.4 0 0 0 2 1a2.4 2.4 0 0 0 2 -1a2.4 2.4 0 0 1 2 -1a2.4 2.4 0 0 1 2 1a2.4 2.4 0 0 0 2 1a2.4 2.4 0 0 0 1 -.25',
  shoe: 'M4 6h5.426a1 1 0 0 1 .863 .496l1.064 1.823a3 3 0 0 0 1.896 1.407l4.677 1.114a4 4 0 0 1 3.074 3.89v2.27a1 1 0 0 1 -1 1h-16a1 1 0 0 1 -1 -1v-10a1 1 0 0 1 1 -1M14 13l1 -2M8 18v-1a4 4 0 0 0 -4 -4h-1M10 12l1.5 -3',
  moon: 'M12 3c.132 0 .263 0 .393 0a7.5 7.5 0 0 0 7.92 12.446a9 9 0 1 1 -8.313 -12.454l0 .008',
  peak: 'M3 12h4l3 8l4 -16l3 8h4',
  clock: 'M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0M12 7v5l3 3',
  open: 'M17 7l-10 10M8 7l9 0l0 9',
  left: 'M15 6l-6 6l6 6', right: 'M9 6l6 6l-6 6'
};
const ic = n => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${IC[n]}"/></svg>`;
const STATUS_TXT = {off: 'Not connected', connecting: 'Connecting…', on: 'Connected', lost: 'Reconnecting…'};
const dateShort = t => new Date(t).toLocaleDateString('en-AU', {weekday: 'short', day: 'numeric', month: 'short'});
const WHITE = '#fff', AMBER = '#f39a1d', LIME = '#dfe96b', CORAL = '#ff7a3d';
const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
const lastDays = n => Array.from({length: n}, (_, i) => addDays(today(), i - n + 1));
const dayName = k => k === today() ? 'Today' : dateShort(fromKey(k));

// Card pieces: title row, big number with its unit and note
const num = (v, u, note) => `<p class="num"><b data-up>${v ?? '--'}</b>${u ? `<span>${u}</span>` : ''}${note || ''}</p>`;
const note = t => `<span class="em">${t}</span>`;
const card = (cls, title, body, right) => `<section class="card ${cls}"><div class="ch"><h2>${title}</h2>${right || ''}</div>${body}</section>`;
const go = (to, label) => `<button class="go" data-go="${to}" aria-label="${label}">${ic('open')}</button>`;
const legend = rows => `<p class="legend">${rows.map(([c, t]) => `<span><i style="background:${c}"></i>${t}</span>`).join('')}</p>`;

// Level gauge: a stack of 21 lines, longest at the score (0–1)
const gauge = (f, col, mini) => `<div class="gauge${mini ? ' mini' : ''}" style="--v:${(Math.max(0, Math.min(1, f)) * 20).toFixed(1)};--g:${col}" aria-hidden="true">${Array.from({length: 21}, (_, i) => `<i style="--i:${i}"></i>`).join('')}</div>`;

// ---------------- charts ----------------
// Every chart shares one frame: a plot, labels under it and a readout for each slot (hover, drag or arrow keys).
// labels: [left %, text, class]. tips: one [when, [value, name], …] per slot, left to right; just [when] if there's no reading.
function chart(name, h, plot, labels, tips, o){
  o = o || {};
  const read = tips.filter(t => t.length > 1), say = read.length <= 14 ? read : read.slice(-7);
  return `<div class="chart ${o.cls || ''}" tabindex="0" role="img" aria-label="${esc(name + '. ' + say.map(t => t[0] + ': ' + t.slice(1).map(r => r.join(' ')).join(', ')).join('. '))}" data-tips="${esc(JSON.stringify(tips))}"${o.pick ? ` data-pick="${o.pick.join()}"` : ''}>
    <div class="plot" style="--h:${h}px">${plot}</div>${labels.length ? `<div class="xl" aria-hidden="true">${labels.map(([x, t, c]) => `<span class="${c || ''}" style="left:${x.toFixed(1)}%">${t}</span>`).join('')}</div>` : ''}</div>`;
}
const slotX = (j, n) => (j + .5) / n * 100;
function dayLabels(ks, tight){
  const n = ks.length, step = n <= 7 ? 1 : Math.ceil(n / 3.6);
  return ks.map((k, j) => (n - 1 - j) % step ? null : [n > 7 && j === n - 1 ? 100 : slotX(j, n),
    fromKey(k).toLocaleDateString('en-AU', n <= 7 ? {weekday: tight ? 'narrow' : 'short'} : {day: 'numeric', month: 'short'}),
    (j === n - 1 ? 'now ' : '') + (n > 7 && j === n - 1 ? 'r' : n > 7 && slotX(j, n) < 6 ? 'l' : '')]).filter(Boolean);
}
// Hatched bars with a coloured cap. rows: one list of [value, colour] per slot
const bars = (rows, mx) => rows.map(r => `<div class="slot">${r.map(([v, c]) => `<i class="hb${v ? '' : ' none'}" style="height:${((v || 0) / mx * 100).toFixed(1)}%;--c:${c}"></i>`).join('')}</div>`).join('');
// Columns of dots, 7 px a dot. cols: [value, colour] per slot
const dots = (cols, mx, rows) => cols.map(([v, c]) => `<div class="slot">${v ? `<i class="dt" style="height:${Math.max(1, Math.round(v / mx * rows)) * 7}px;--c:${c}"></i>` : ''}</div>`).join('');
// Smooth line that never overshoots: it leaves and reaches every reading flat
const curve = p => p.map(([x, y], i) => { if (!i) return `M${x.toFixed(2)} ${y.toFixed(2)}`; const [a, b] = p[i - 1], m = ((a + x) / 2).toFixed(2); return `C${m} ${b.toFixed(2)} ${m} ${y.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)}`; }).join('');
const GRID = [8, 36, 64, 92].map(y => `<path d="M0 ${y}H100" stroke="rgba(255,222,204,.2)" stroke-dasharray="9 7" vector-effect="non-scaling-stroke"/>`).join('');
let gid = 0;
// series: [points in % of the plot, colour]
function lines(series, o){
  o = o || {};
  return `<svg viewBox="0 0 100 100" preserveAspectRatio="none" fill="none" aria-hidden="true">${o.grid === false ? '' : GRID}${o.ref != null ? `<path d="M0 ${o.ref.toFixed(1)}H100" stroke="rgba(255,233,220,.6)" stroke-width="1.5" stroke-dasharray="6 4" vector-effect="non-scaling-stroke"/>` : ''}
    ${series.map(([p, c]) => { if (p.length < 2) return ''; const id = 'fade' + gid++, a = p[0][0], b = p[p.length - 1][0];
      return `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${a}" x2="${b}" y1="0" y2="0"><stop offset="0" stop-color="${c}" stop-opacity=".25"/><stop offset=".16" stop-color="${c}"/></linearGradient></defs>
      <path d="${curve(p)}" stroke="url(#${id})" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`; }).join('')}</svg>`;
}
const scale = (lo, hi) => v => 92 - (v - lo) / (hi - lo || 1) * 84;
const dot = (p, c) => p ? `<i class="pt" style="left:${p[0].toFixed(2)}%;top:${p[1].toFixed(2)}%;--c:${c || WHITE}"></i>` : '';
const comet = p => p.length > 2 ? `<i class="comet" data-p="${p.map(q => q.map(v => v.toFixed(1)).join()).join(' ')}"></i>` : '';
// One line per series over days, nulls skipped. getters: [value of day k, colour, name, format]
function dayLines(name, h, ks, gets, o){
  o = o || {};
  const vals = gets.map(g => ks.map(g[0])), all = vals.flat().filter(v => v != null);
  if (!all.length) return '';
  const pad = (Math.max(...all) - Math.min(...all)) * .1 || 1, y = scale(Math.min(...all) - pad, Math.max(...all) + pad);
  const pts = vals.map(a => a.map((v, j) => v == null ? null : [slotX(j, ks.length), y(v)]).filter(Boolean));
  return chart(name, h, lines(pts.map((p, i) => [p, gets[i][1]]), {ref: o.ref != null ? y(o.ref) : null, grid: o.grid}) + pts.map((p, i) => dot(p[p.length - 1], gets[i][1])).join(''),
    o.labels === false ? [] : dayLabels(ks, o.tight), ks.map((k, j) => [dayName(k)].concat(gets.map((g, i) => vals[i][j] == null ? null : [g[3](vals[i][j]), g[2]]).filter(Boolean))), {cls: o.cls});
}
// Heart rate over a stretch of time: pts [[t, bpm]]
function trace(pts, t0, t1, h, tips){
  pts = pts.filter(q => q[0] >= t0 && q[0] <= t1);   // pauses and dropouts can leave readings outside the span
  if (pts.length < 2) return '';
  const v = pts.map(p => p[1]), y = scale(Math.min(...v) - 4, Math.max(...v) + 4), p = pts.map(q => [(q[0] - t0) / (t1 - t0) * 100, y(q[1])]);
  const body = lines([[p, WHITE]]) + dot(p[p.length - 1], AMBER);
  return tips ? chart('Heart rate', h, body, [[0, '0:00', 'l'], [100, dur(t1 - t0), 'r']], Array.from({length: 40}, (_, j) => { const t = t0 + (j + .5) / 40 * (t1 - t0), q = pts.reduce((a, b) => Math.abs(b[0] - t) < Math.abs(a[0] - t) ? b : a); return [dur(t - t0), [q[1] + ' bpm', '']]; }))
    : `<div class="chart" aria-hidden="true"><div class="plot" style="--h:${h}px">${body}</div></div>`;
}
function zoneBars(z){
  const tot = z.reduce((a, b) => a + b, 0) || 1;
  return `<div class="zb">${ZONES.map((x, i) => `<div><span>${x.n}</span><i><em style="width:${z[i] / tot * 100}%;--c:${x.col}"></em></i><b>${dur(z[i])}</b></div>`).join('')}</div>`;
}

// Readout: a line at the slot nearest the pointer and a small dark label
let tipEls = [];
function clearTip(){ tipEls.forEach(e => e.remove()); tipEls = []; }
function readout(c, j){
  const tips = JSON.parse(c.dataset.tips), plot = c.querySelector('.plot'), t = tips[j];
  clearTip(); if (!t) return; c._j = j;
  const mk = (cls, txt) => { const e = document.createElement(cls === 'b' || cls === 'span' ? cls : 'div'); if (txt != null) e.textContent = txt; else e.className = cls; return e; };
  const x = slotX(j, tips.length), cross = mk('cross'), tip = mk('tip'); tip.setAttribute('role', 'status'); cross.style.left = x + '%';
  (t.length > 1 ? t.slice(1) : [['No reading', '']]).forEach(r => { const row = mk('row'); row.append(mk('b', r[0]), mk('span', r[1] ? ' ' + r[1] : '')); tip.append(row); });
  tip.append(mk('span', t[0])); plot.append(cross, tip); tipEls = [cross, tip];
  const w = plot.clientWidth, tw = tip.offsetWidth; tip.style.left = Math.max(-6, Math.min(w - tw + 6, x / 100 * w - tw / 2)) + 'px';
}
const slotAt = (c, e) => { const r = c.querySelector('.plot').getBoundingClientRect(), n = JSON.parse(c.dataset.tips).length; return Math.max(0, Math.min(n - 1, Math.floor((e.clientX - r.left) / r.width * n))); };
const chartOf = e => e.target.closest ? e.target.closest('.chart[data-tips]') : null;
const pickNight = (c, j) => { const k = c.dataset.pick.split(',')[j]; if (k && k !== sleepDay){ sleepDay = k; renderSleep(); enter($('#v-sleep')); } };
['pointermove', 'pointerdown'].forEach(t => document.addEventListener(t, e => { const c = chartOf(e); if (c) readout(c, slotAt(c, e)); else clearTip(); }));
document.addEventListener('click', e => { const c = chartOf(e); if (c && c.dataset.pick) pickNight(c, slotAt(c, e)); });
document.addEventListener('focusout', e => { const c = chartOf(e); if (c && c.contains(tipEls[0])) clearTip(); });   // not when focus moves to the chart just tapped
document.addEventListener('pointercancel', clearTip);   // the finger turned out to be scrolling
document.addEventListener('keydown', e => {
  const c = chartOf(e); if (!c) return;
  const n = JSON.parse(c.dataset.tips).length, j = c._j == null ? n - 1 : c._j;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight'){ e.preventDefault(); readout(c, c._j == null ? j : Math.max(0, Math.min(n - 1, j + (e.key === 'ArrowLeft' ? -1 : 1)))); }
  else if (e.key === 'Escape') clearTip();
  else if (e.key === 'Enter' && c.dataset.pick) pickNight(c, j);
});

// ---------------- motion ----------------
const calm = matchMedia('(prefers-reduced-motion: reduce)');
// When a screen opens: charts draw in and numbers count up. Never on live redraws.
function enter(el, first){
  if (calm.matches) return;
  el.classList.remove('enter', 'first'); void el.offsetWidth; el.classList.add('enter'); if (first) el.classList.add('first');
  clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('enter', 'first'), 2200);
  el.querySelectorAll('.card').forEach((c, i) => c.style.setProperty('--n', Math.min(i, 9)));
  el.querySelectorAll('[data-up]').forEach(b => {
    const t = b.firstChild, end = t ? t.data : '', v = parseFloat(String(end).replace(/,/g, '')); if (!v) return;
    const dp = (String(end).split('.')[1] || '').length, t0 = performance.now();
    (function step(now){ const p = Math.min(1, Math.max(0, now - t0) / 900), k = 1 - (1 - p) ** 3; if (!b.isConnected) return;
      t.data = p < 1 ? (v * k).toLocaleString('en-AU', {minimumFractionDigits: dp, maximumFractionDigits: dp}) : end; if (p < 1) requestAnimationFrame(step); })(t0);
  });
}

// One light travels the HRV line
function glow(el){
  if (calm.matches) return;
  el.querySelectorAll('.comet').forEach(c => {
    const p = c.dataset.p.split(' ').map(s => s.split(',').map(Number)), fr = [];
    p.slice(1).forEach((b, i) => { const a = p[i], m = (a[0] + b[0]) / 2; for (let s = 0; s < 8; s++){ const t = s / 8, u = 1 - t; fr.push([a[0] * u ** 3 + 3 * m * t * u + b[0] * t ** 3, a[1] + (b[1] - a[1]) * (3 * t * t - 2 * t ** 3)]); } });
    c.animate(fr.map(([x, y], i) => ({transform: `translate(${x.toFixed(2)}%,${y.toFixed(2)}%)`, opacity: Math.min(1, i / 6, (fr.length - 1 - i) / 6)})), {duration: 7000, iterations: Infinity});
  });
}

// ---------------- views ----------------
const H = window.PulseHealth;
let view = 'now', trendDays = 7, sleepDay = null;
let raf = 0, drawnDay = null;
function draw(){ if (raf) return; raf = requestAnimationFrame(() => { raf = 0; strapButton(); if (view === 'now') (drawnDay === today() ? renderLive : renderNow)(); }); }   // live updates only redraw the strap cards
function render(){
  if (view === 'now') renderNow();
  else if (view === 'sleep') renderSleep();
  else if (view === 'workouts') renderWorkouts();
  else if (view === 'trends') renderTrends();
  else renderMe();
}
function show(v, at, first){
  view = v;
  ['now', 'sleep', 'workouts', 'trends', 'me'].forEach(n => $('#v-' + n).classList.toggle('hidden', n !== v));
  document.querySelectorAll('nav button').forEach(b => { b.classList.toggle('on', b.dataset.v === v); if (b.dataset.v === v) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  render(); enter($('#v-' + v), first);
  const t = at && document.getElementById(at); if (t) t.scrollIntoView({block: 'center'}); else window.scrollTo(0, 0);
}
document.querySelectorAll('nav button').forEach(b => b.onclick = () => show(b.dataset.v));
const on = (id, f) => { const b = document.getElementById(id); if (b) b.onclick = f; };
document.addEventListener('click', e => { const b = e.target.closest ? e.target.closest('[data-go]') : null; if (!b) return; const [v, at] = b.dataset.go.split(':'); if (v === 'sleep' && at) sleepDay = at; show(v, v === 'trends' && at ? 'tr-' + at : null); });
on('tHome', () => show('now'));
on('tSync', () => pasteSync());
on('tStrap', () => { if (supported() && st.status === 'off') pick(); else show('now', 'liveHr'); });
function strapButton(){ const b = $('#tStrap'); if (!b) return; b.setAttribute('aria-label', st.status === 'on' ? 'Strap connected: see live heart rate' : supported() ? 'Connect strap' : 'Live heart rate'); b.querySelector('i').classList.toggle('hidden', st.status !== 'on'); }

const fmtMin = m => { m = Math.round(m); return m >= 60 ? `${Math.floor(m / 60)}h ${pad(m % 60)}m` : `${m}m`; };
const bigMin = m => { m = Math.round(m); return (m >= 60 ? `${Math.floor(m / 60)}<small>h</small>` : '') + `${m >= 60 ? pad(m % 60) : m}<small>m</small>`; };
const clock = t => new Date(t).toLocaleTimeString('en-AU', {hour: 'numeric', minute: '2-digit'});
const scoreCol = s => s == null ? 'rgba(255,233,220,.6)' : s >= 80 ? LIME : s >= 60 ? WHITE : s >= 40 ? AMBER : '#ff8a6b';
const recWord = s => s >= 80 ? 'Ready to push' : s >= 60 ? 'Good to train' : s >= 40 ? 'Take it easier' : 'Rest and recover';
const STAGE = {deep: ['Deep', WHITE], core: ['Light', AMBER], rem: ['REM', LIME], awake: ['Awake', '#ff7a59'], asleep: ['Asleep', AMBER], inbed: ['In bed', 'rgba(255,233,220,.4)']};
const ago = t => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
const vs = (v, b, unit, lowGood) => {
  if (v == null || !b) return '';
  const d = v - b.mean, z = d / b.sd, good = lowGood ? z < -.3 : z > .3, bad = lowGood ? z > .5 : z < -.5;
  return `<span class="${good ? 'good' : bad ? 'bad' : 'em'}">${d >= 0 ? '▲' : '▼'} ${Math.abs(Math.round(d))}${unit} vs normal</span>`;
};
const commas = v => Math.round(v).toLocaleString('en-AU');
const r1 = v => Math.round(v * 10) / 10;

// This week against the week before, when both have at least 4 days of data
function weekPill(get){
  const sum = ks => { const v = ks.map(get).filter(x => x != null); return v.length >= 4 ? mean(v) : null; };
  const d = lastDays(14), a = sum(d.slice(0, 7)), b = sum(d.slice(7)); if (!a || b == null) return '';
  const p = Math.round((b / a - 1) * 100); return `<span class="pill">${p >= 0 ? '+' : '−'}${Math.abs(p)}% vs last week</span>`;
}

function syncCard(cls){
  const db = H.load();
  return card(cls || '', 'Apple Health', `<p class="muted sm" style="margin:8px 0 14px">Sleep, HRV, resting heart rate, blood oxygen and more from your Helio Strap, through Zepp and Apple Health.</p>
    <div class="push"><button class="btn primary" id="syncPaste">Paste from Pulse Sync shortcut</button>
    <button class="btn" id="syncHow">${db.last ? 'Import a Health export or set up the shortcut' : 'How to set it up'}</button></div>`, `<span class="muted sm">${db.last ? 'Synced ' + ago(db.last) : 'Not synced yet'}</span>`);
}

// The orange card: your latest workout over the heart rates of the last eight
function lastCard(cls){
  const all = allWorkouts(), w = all[0]; if (!w) return '';
  const hr = all.filter(x => x.avg && x.max).slice(0, 8).reverse(), n = hr.length;
  let ch = '';
  if (n > 2){
    const v = hr.flatMap(x => [x.avg, x.max]), y = scale(Math.min(...v) - 4, Math.max(...v) + 4), P = f => hr.map((x, j) => [slotX(j, n), y(x[f])]), a = P('avg'), m = P('max');
    ch = chart(`Average and max heart rate, last ${n} workouts`, 84, lines([[m, '#ffd27a'], [a, WHITE]], {grid: false}) + dot(m[n - 1], '#ffd27a') + dot(a[n - 1]), [], hr.map(x => [`${esc(x.type)}, ${dateShort(x.start)}`, [x.avg + ' bpm', 'average'], [x.max + ' bpm', 'max']]));
  }
  const stat = (i, l, v) => `<div><span class="sq">${ic(i)}</span><span>${l}<b>${v}</b></span></div>`;
  return `<section class="card last ${cls || ''}"><img src="athlete.webp" alt=""><div class="ch"><h2>Last workout</h2><button class="pill on" data-w="${esc(w.id)}" style="min-height:36px" aria-label="Open ${esc(w.type)}, ${dateShort(w.start)}">${new Date(w.start).toLocaleDateString('en-AU', {weekday: 'short'})} · ${esc(w.type)}</button></div>
    <div class="num">${gauge(w.avg ? w.avg / maxHR() : .5, WHITE, 1)}<b>${dur(w.secs)}</b></div>${ch}
    <div class="trio${ch ? '' : ' push'}">${w.kcal != null ? stat('flame', 'Energy', `${eVal(w.kcal)} ${eUnit()}`) : ''}${w.avg ? stat('heartbeat', 'Average', w.avg + ' bpm') : ''}${w.max ? stat('peak', 'Max', w.max + ' bpm') : ''}</div></section>`;
}
const openWorkout = id => id[0] === 'w' ? openSession(id) : openHealthWorkout(id);
document.addEventListener('click', e => { const b = e.target.closest ? e.target.closest('[data-w]') : null; if (b) openWorkout(b.dataset.w); });

function renderNow(){
  const el = $('#v-now'), k = today(), db = H.load(), rc = H.recovery(k), d = db.days[k] || {}, week = lastDays(7), h = new Date().getHours(), tight = innerWidth < 640;
  const get = (m, f) => x => { const c = db.days[x] && db.days[x][m]; return c ? (f ? f(c) : c.v) ?? null : null; };
  const any = (g, n) => lastDays(n).some(x => g(x) != null);
  const hrv = get('hrv'), rhr = get('rhr'), low = get('hr', c => c.night), hr = get('hr'), steps = get('steps'), kcal = get('kcal'), slept = x => db.nights[x] ? db.nights[x].asleep : null;
  const nk = Object.keys(db.nights).sort().pop(), night = nk && nk >= addDays(k, -2) ? db.nights[nk] : null, tn = db.nights[k];

  const chips = [tn && ['moon', fmtMin(tn.asleep)], d.steps && ['shoe', commas(d.steps.v)], d.kcal && ['flame', `${eVal(d.kcal.v)} ${eUnit()}`]].filter(Boolean);
  const hero = `<header class="hero wide o1"><div class="scene" aria-hidden="true"><img class="runner" src="runner.webp" alt=""></div>
    <h1>${h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'}</h1><p class="muted">${new Date().toLocaleDateString('en-AU', {weekday: 'long', day: 'numeric', month: 'long'})}</p>
    ${chips.length ? `<div class="chips">${chips.map(([i, t]) => `<span class="chip">${ic(i)}${t}</span>`).join('')}</div>` : ''}
    <div class="big">${gauge((rc.score || 0) / 100, scoreCol(rc.score))}<div>
      <div class="v"><span data-up>${rc.score ?? '--'}</span>${rc.score != null ? '<small>%</small>' : ''}</div>
      <p>${rc.score != null ? `<b>${recWord(rc.score)}</b><span class="muted">Recovery today</span>` : `<b>Recovery</b><span class="muted">${db.last ? 'Needs about 4 days of HRV or<br>resting heart rate to learn your normal' : 'Sync Apple Health to see it'}</span>`}</p></div></div>
    ${db.last ? `<div class="hbot"><button class="btn primary" id="heroSync">Paste from Pulse Sync</button><span class="muted sm">Synced ${ago(db.last)}</span></div>` : ''}</header>`;

  // floating bars from the day's lowest to highest heart rate
  const hrs = week.map(x => db.days[x] && db.days[x].hr), top = Math.max(...hrs.map(c => c ? c.max : 0)), bot = Math.min(...hrs.map(c => c ? c.min : 999)), hy = scale(bot, top);
  const range = hrs.map(c => `<div class="slot">${c ? `<i class="rg" style="top:${hy(c.max).toFixed(1)}%;bottom:${(100 - hy(c.min)).toFixed(1)}%"></i>` : ''}</div>`).join('');
  // HRV and sleep on one scale: how far each day sits from your own 30-day normal
  const bs = H.baseline('sleep', k, (q, x) => q.nights[x] ? q.nights[x].asleep : null), off = (v, b) => v == null || !b ? null : Math.max(-2.5, Math.min(2.5, (v - b.mean) / b.sd)), wy = scale(-2.5, 2.5);
  const wp = (g, b) => week.map((x, j) => { const z = off(g(x), b); return z == null ? null : [slotX(j, 7), wy(z)]; }).filter(Boolean), pv = wp(hrv, rc.bh), ps = wp(slept, bs);
  const d28 = lastDays(28), d49 = lastDays(49), top28 = Math.max(1, ...d28.map(x => steps(x) || 0)), top49 = Math.max(1, ...d49.map(x => kcal(x) || 0));
  const spark = (g, name, f) => dayLines(name, 34, lastDays(14), [[g, WHITE, '', f]], {grid: false, labels: false});
  const tile = (n, m, v, u, extra, f) => any(get(m), 14) ? `<section class="card tile"><div class="ch"><h2>${n}</h2>${go('trends:' + m, n + ' trend')}</div>${num(v, u, extra)}${spark(get(m), n + ', last 14 days', f)}</section>` : '';
  const tiles = [
    tile('Blood oxygen', 'spo2', d.spo2 && Math.round(d.spo2.v), '%', d.spo2 && d.spo2.min ? note(`low ${d.spo2.min}%`) : '', v => Math.round(v) + '%'),
    tile('Breathing', 'resp', d.resp && r1(d.resp.v), 'per min', '', v => r1(v) + ' per min'),
    tile('VO₂ max', 'vo2', d.vo2 && r1(d.vo2.v), 'ml/kg/min', '', v => r1(v)),
    tile('Wrist temperature', 'temp', d.temp && r1(d.temp.v), '°C', '', v => r1(v) + ' °C')].join('');

  drawnDay = k;
  el.getAnimations({subtree: true}).forEach(a => a.cancel());   // an endless animation would keep the replaced cards in memory
  el.innerHTML = `<div class="grid">${hero}
  ${db.last ? lastCard('o4') : syncCard('o2')}
  ${any(rhr, 7) || any(low, 7) ? card('half o3', 'Resting heart rate', num(d.rhr && Math.round(d.rhr.v), 'bpm', vs(d.rhr && d.rhr.v, rc.br, '', true))
    + `<div class="push">${dayLines('Resting and sleeping heart rate, last 7 days', 74, week, [[rhr, WHITE, 'resting', v => Math.round(v) + ' bpm'], [low, AMBER, 'asleep', v => Math.round(v) + ' bpm']], {tight})}${legend([[WHITE, 'Resting'], [AMBER, `Asleep${d.hr && d.hr.night ? ' ' + d.hr.night : ''}`]])}</div>`, go('trends:rhr', 'Resting heart rate trend')) : ''}
  ${any(hr, 7) ? card('half o3', 'Heart rate', num(d.hr && Math.round(d.hr.v), 'avg', d.hr ? note(`${d.hr.min} to ${d.hr.max} today`) : '')
    + `<div class="push">${chart('Heart rate range, last 7 days', 74, range, dayLabels(week, tight), week.map((x, j) => hrs[j] ? [dayName(x), [`${hrs[j].min} to ${hrs[j].max}`, 'bpm'], [Math.round(hrs[j].v) + ' bpm', 'average']] : [dayName(x)]))}${legend([[AMBER, 'Highest'], [WHITE, 'Lowest']])}</div>`, go('trends:hr', 'Night heart rate trend')) : ''}
  ${any(kcal, 49) ? card('c4 o5', 'Active energy', num(d.kcal && eVal(d.kcal.v), eUnit(), note('today'))
    + `<div class="push">${chart('Active energy, last 7 weeks', 96, bars(d49.map((x, j) => [[kcal(x), j > 41 ? '#ffd27a' : CORAL]]), top49), dayLabels(d49), d49.map(x => kcal(x) == null ? [dayName(x)] : [dayName(x), [eVal(kcal(x)), eUnit()]]), {cls: 'dense'})}${legend([['#ffd27a', 'Last 7 days'], [CORAL, 'Earlier']])}</div>`, go('trends:kcal', 'Active energy trend')) : ''}
  ${night ? card('tall fill o2', nk === k ? 'Last night' : `Sleep, ${dateShort(night.end)}`, num(night.score.total, '/ 100', note(`${fmtMin(night.asleep)} asleep`))
    + `<div class="push" style="padding-top:8px">${hypnogram(night, 176) || `<p class="muted sm">${clock(night.start)} to ${clock(night.end)}</p>${stageBar(night)}`}${legend((night.score.stages ? ['deep', 'core', 'rem', 'awake'] : ['asleep', 'awake']).map(s => [STAGE[s][1], `${STAGE[s][0]} ${fmtMin(night[s])}`]))}</div>`, go('sleep:' + nk, 'Open sleep')) : ''}
  ${any(steps, 28) ? card('c6 o5', 'Steps', `<div class="ch">${num(d.steps && commas(d.steps.v), '', note('today'))}${weekPill(steps)}</div>`
    + `<div class="push">${chart('Steps, last 4 weeks', 77, dots(d28.map((x, j) => [steps(x), j > 20 ? WHITE : AMBER]), top28, 11), dayLabels(d28), d28.map(x => steps(x) == null ? [dayName(x)] : [dayName(x), [commas(steps(x)), 'steps']]), {cls: 'dots many'})}${legend([[WHITE, 'Last 7 days'], [AMBER, 'Earlier']])}</div>`, go('trends:steps', 'Steps trend')) : ''}
  ${any(hrv, 7) || any(slept, 7) ? card('c6 o3', 'HRV and sleep', num(d.hrv && Math.round(d.hrv.v), 'ms', vs(d.hrv && d.hrv.v, rc.bh, ' ms'))
    + (pv.length < 2 && ps.length < 2 ? '<p class="muted sm">The chart starts once Pulse knows your normal, after about 5 days.</p>' : `<div class="push">${chart('HRV and sleep against your normal, last 7 days', 92, lines([[ps, LIME], [pv, WHITE]], {ref: wy(0)}) + dot(ps[ps.length - 1], LIME) + dot(pv[pv.length - 1]) + comet(pv), dayLabels(week), week.map(x => [dayName(x)].concat(hrv(x) != null ? [[Math.round(hrv(x)) + ' ms', 'HRV']] : [], slept(x) != null ? [[fmtMin(slept(x)), 'asleep']] : [])))}${legend([[WHITE, 'HRV'], [LIME, `Sleep${tn ? ' ' + fmtMin(tn.asleep) : ''}`], ['rgba(255,233,220,.6)', 'Dashed line: your normal']])}</div>`), go('trends:hrv', 'HRV trend')) : ''}
  ${tiles ? `<div class="tiles o5">${tiles}</div>` : ''}
  <div class="grid o6" id="live"></div>
  </div>`;
  renderLive(); glow(el);
  on('syncPaste', pasteSync); on('syncHow', openSyncHelp); on('heroSync', pasteSync);
}

// Strap cards: live heart rate, workout and morning check. Redrawn on every reading, so nothing here animates in.
function renderLive(){
  const el = $('#live'); if (!el) return;
  const z = st.bpm ? zoneOf(st.bpm) : -1, zc = z >= 0 ? ZONES[z].col : 'var(--muted)', now = Date.now();
  const k = today(), ds = dayStats(k), r = restOf(k), hrv = rmssd(), saved = store.get(K.dev, null), type = store.get(K.type, 'Workout'), bt = supported();
  const live = bt ? card('c6', esc(saved ? saved.name : 'Live heart rate'), `<div class="live" style="--zc:${zc}">
      <span class="beat${st.bpm ? ' go1' : ''}" style="animation-duration:${st.bpm ? (60 / st.bpm).toFixed(2) : 1}s">${ic('heartbeat')}</span><span class="v">${st.bpm || '--'}</span><span class="muted">bpm</span></div>
    <p class="zone">${z >= 0 ? `<i style="background:${zc}"></i>${ZONES[z].n}, ${Math.round(st.bpm / maxHR() * 100)}% of max` : st.bpm ? `<span class="muted">Resting, ${Math.round(st.bpm / maxHR() * 100)}% of max</span>` : st.status === 'on' ? '<span class="muted">Waiting for a reading…</span>' : ''}</p>
    ${trace(st.live, now - 180000, now, 64)}
    ${hrv != null ? `<p class="muted" style="margin-top:10px">HRV right now (RMSSD): <b style="color:#fff">${hrv} ms</b></p>` : ''}
    <div class="push" style="padding-top:14px">${st.status === 'on' || st.status === 'lost' ? `<button class="btn" id="hrDisc">Disconnect</button>`
      : `<button class="btn hrbtn" id="hrConn" ${st.status === 'connecting' ? 'disabled' : ''}>Connect strap</button>`}</div>`, `<span class="pill ${st.status}">${STATUS_TXT[st.status]}${st.bat != null && st.status === 'on' ? `, ${st.bat}%` : ''}</span>`)
    : card('c9', 'Live heart rate', `<p class="muted sm" style="margin:8px 0 14px">Safari can't use Bluetooth. For live heart rate, workouts and the morning check, open Pulse in the free <b style="color:#fff">Bluefy</b> browser app. Your Zepp workouts still show up through Apple Health.</p>
      <a class="btn push" href="https://apps.apple.com/app/id1492822055" target="_blank" rel="noopener">Get Bluefy</a>`);
  const tk = wk ? wk.pts.slice(-36).map(p => p[1]) : [], lo = Math.min(...tk), hi = Math.max(...tk);
  const work = bt ? card('c6', 'Workout', wk ? `<div class="strip"><span>${wk.pausedAt ? 'Paused' : z >= 0 ? ZONES[z].n : 'Recording'}</span><span class="ticks" aria-hidden="true">${tk.map(v => `<i style="height:${Math.round(6 + (v - lo) / (hi - lo || 1) * 20)}px"></i>`).join('')}</span><span style="font-variant-numeric:tabular-nums">${dur(wkSecs())}</span><button class="stopbtn" id="wkStop2" aria-label="Finish and save"></button></div>
      <div class="stats"><div><b>${eVal(wk.kcal)}</b><span>${eUnit()}</span></div><div><b>${wk.pts.length ? Math.round(mean(wk.pts.map(p => p[1]))) : '--'}</b><span>Avg bpm</span></div></div>
      ${zoneBars(wk.zones)}
      <div class="btns2 push" style="padding-top:14px"><button class="btn" id="wkPause">${wk.pausedAt ? 'Resume' : 'Pause'}</button><button class="btn primary" id="wkStop">Finish and save</button></div>`
    : `<div class="chips mt" id="wkType">${TYPES.map(([t, i]) => `<button class="chip${type === t ? ' on' : ''}" data-t="${t}" aria-pressed="${type === t}">${ic(i)}${t}</button>`).join('')}</div>
      <div class="push" style="padding-top:14px"><button class="btn primary" id="wkStart" ${st.status === 'on' ? '' : 'disabled'}>Start ${esc(type.toLowerCase())}</button>
      <p class="muted sm" style="margin-top:10px">Keep Pulse open while you train. The screen stays on while it records.</p></div>`, wk ? `<span class="pill ${wk.pausedAt ? 'lost' : 'on'}">${wk.pausedAt ? 'Paused' : 'Recording'}</span>` : '') : '';
  const check = bt ? card('c6', 'Morning check', rest ? `<p style="margin-top:10px">Sit still and breathe normally… <b>${Math.max(0, REST_S - Math.round((now - rest.start) / 1000))} s</b></p><button class="btn mt" id="restX">Cancel</button>`
    : `${r ? `<div class="stats"><div><b>${r.bpm}</b><span>Resting bpm today</span></div>${r.hrv ? `<div><b>${r.hrv}</b><span>HRV, ms</span></div>` : ''}</div>` : '<p class="muted sm" style="margin:8px 0 14px">Measure resting heart rate and HRV live: sit still for one minute, soon after waking.</p>'}
      <button class="btn push" id="restGo" ${st.status === 'on' ? '' : 'disabled'}>${r ? 'Measure again' : 'Start 1-minute check'}</button>`) : '';
  const done = ds.n ? card('', 'Recorded in Pulse today', `<div class="stats" style="margin-bottom:0"><div><b>${ds.n}</b><span>Workout${ds.n === 1 ? '' : 's'}</span></div><div><b>${Math.round(ds.act)}</b><span>Active minutes</span></div><div><b>${eVal(ds.kcal)}</b><span>${eUnit()} burned</span></div></div>`) : '';
  el.innerHTML = live.replace('<section', '<section id="liveHr"') + work + check + (H.load().last ? syncCard(bt ? '' : 'c9') : '') + done;
  on('hrConn', pick); on('hrDisc', disconnect);
  on('wkStart', startWorkout); on('wkPause', pauseWorkout); on('wkStop', stopWorkout); on('wkStop2', stopWorkout);
  on('restGo', startRest); on('restX', () => { rest = null; draw(); });
  on('syncPaste', pasteSync); on('syncHow', openSyncHelp);
  document.querySelectorAll('#wkType .chip').forEach(c => c.onclick = () => { store.set(K.type, c.dataset.t); draw(); });
}

// ---------------- Apple Health import ----------------
async function pasteSync(){
  let text = '';
  try{ text = await navigator.clipboard.readText(); }catch(e){}
  if (!text || text.split('|').length < 4){ openPasteBox(); return; }
  doText(text);
}
function doText(text){
  try{ const r = H.importText(text); toast(`Synced ${r.samples.toLocaleString('en-AU')} readings, ${r.nights} night${r.nights === 1 ? '' : 's'}`); render(); return true; }
  catch(e){ toast(e.message || 'Couldn\'t read that'); return false; }
}
function openPasteBox(){
  sheet(`<h2>Paste your data</h2><p class="muted">Run the <b>Pulse Sync</b> shortcut, then long-press below and tap Paste.</p>
    <textarea class="field" id="pbText" rows="6" style="margin-top:12px;font:13px ui-monospace,monospace" placeholder="Heart Rate Variability|2026-12-10T06:58:00+11:00|…"></textarea>
    <button class="btn primary" id="pbGo" style="margin-top:12px">Import</button><button class="btn" id="pbX">Cancel</button>`, s => {
    s.querySelector('#pbX').onclick = close;
    s.querySelector('#pbGo').onclick = () => { if (doText(s.querySelector('#pbText').value)) close(); };
  });
}
function importFile(f){
  if (!f) return;
  sheet(`<h2>Importing your Health data</h2><p class="muted" id="impMsg">Reading ${esc(f.name)} (${Math.round(f.size / 1048576)} MB)… keep Pulse open.</p>
    <div class="pbar"><i id="impBar" style="width:0%"></i></div>`);
  const bar = $('#impBar'), msg = $('#impMsg');
  let last = 0;
  H.importExport(f, p => { const now = Date.now(); if (now - last > 120 && bar){ last = now; bar.style.width = (p * 100).toFixed(1) + '%'; } })
    .then(r => {
      msg.innerHTML = `Done. <b>${r.samples.toLocaleString('en-AU')}</b> readings over <b>${r.days}</b> days, <b>${r.nights}</b> nights of sleep and <b>${r.workouts}</b> workouts.`;
      bar.style.width = '100%';
      const b = document.createElement('button'); b.className = 'btn primary'; b.style.marginTop = '14px'; b.textContent = 'See today'; b.onclick = () => { close(); show('now'); };
      bar.parentNode.after(b);
    })
    .catch(e => { msg.textContent = (e && e.message) || 'Couldn\'t read that file. Pick export.zip from the Health app.'; });
}
function openSyncHelp(){
  sheet(`<h2>Get your strap's data into Pulse</h2>
    <p class="muted">First, in <b>Zepp</b> › Profile › Apple Health, turn on syncing for everything.</p>
    <h3>Every day: Pulse Sync shortcut</h3>
    <p class="muted">A shortcut copies the last 2 days from Apple Health. Then tap <b>Paste from Pulse Sync shortcut</b> on Today. Set it up once with the guide.</p>
    <a class="btn" href="shortcut.html" style="margin-top:10px;text-align:center;text-decoration:none">Open the shortcut guide</a>
    <h3>All your history: Health export</h3>
    <ol class="how"><li>Open the <b>Health</b> app, tap your picture (top right).</li><li>Tap <b>Export All Health Data</b> › Export, then <b>Save to Files</b>.</li><li>Come back and pick <b>export.zip</b> below. Big files take a minute.</li></ol>
    <button class="btn primary" id="shFile">Choose export.zip</button>
    <input type="file" id="shInput" accept=".zip,.xml,application/zip,text/xml" class="hidden">
    <button class="btn" id="shX">Close</button>`, s => {
    s.querySelector('#shX').onclick = close;
    s.querySelector('#shFile').onclick = () => s.querySelector('#shInput').click();
    s.querySelector('#shInput').onchange = e => importFile(e.target.files[0]);
  });
}

// ---------------- sleep ----------------
function stageBar(n){
  const parts = [['deep', n.deep], ['core', n.core], ['rem', n.rem], ['asleep', n.asleep - n.deep - n.core - n.rem], ['awake', n.awake]].filter(p => p[1] > 0);
  return `<div class="sbar" aria-hidden="true">${parts.map(([s, m]) => `<i style="flex:${m};background:${STAGE[s][1]}"></i>`).join('')}</div>`;
}
const LANE = {awake: 8, rem: 36, core: 64, asleep: 64, deep: 92};
// The night as one line that steps between stages, each stretch in its stage colour
function hypnogram(n, h){
  if (!n.segs || !n.score.stages) return '';
  const L = n.segs.reduce((a, s) => Math.max(a, s[0] + s[1]), 0) || 1, X = m => m / L * 100, f = v => v.toFixed(2);
  const segs = n.segs.filter(s => LANE[s[2]] != null), by = {}; let link = '', px, py;
  segs.forEach(([a, l, s], i) => {
    const w = Math.min(.8, X(l) / 3), x0 = X(a) + w, x1 = X(a + l) - w, y = LANE[s];
    link += i ? `C${f((px + x0) / 2)} ${py} ${f((px + x0) / 2)} ${y} ${f(x0)} ${y}H${f(x1)}` : `M${f(x0)} ${y}H${f(x1)}`; px = x1; py = y;
    by[s] = (by[s] || '') + `M${f(x0)} ${y}H${f(x1)}`;
  });
  const hours = [], edge = innerWidth < 640 ? 27 : 16; for (let i = 1; i < 24; i++){ const t = new Date(n.start); t.setMinutes(0, 0, 0); t.setHours(t.getHours() + i); const x = X((t - n.start) / 60000); if (x > 100 - edge) break; if (x > edge && i % 2 === 0) hours.push([x, t.toLocaleTimeString('en-AU', {hour: 'numeric'})]); }
  const N = 60, tips = Array.from({length: N}, (_, j) => { const m = (j + .5) / N * L, s = n.segs.find(q => m >= q[0] && m < q[0] + q[1]), t = clock(n.start + m * 60000); return s && STAGE[s[2]] ? [t, [STAGE[s[2]][0], '']] : [t]; });
  return chart(`Sleep stages from ${clock(n.start)} to ${clock(n.end)}`, h, `<div class="lanes" aria-hidden="true">${['awake', 'rem', 'core', 'deep'].map(s => `<span style="top:${LANE[s]}%">${STAGE[s][0]}</span>`).join('')}</div>
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" fill="none" aria-hidden="true">${GRID}<path d="${link}" stroke="rgba(255,233,220,.5)" stroke-width="1.3" vector-effect="non-scaling-stroke"/>${Object.entries(by).map(([s, d]) => `<path d="${d}" stroke="${STAGE[s][1]}" stroke-width="4" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`).join('')}</svg>`,
    [[0, clock(n.start), 'l'], ...hours, [100, clock(n.end), 'r']], tips, {cls: 'hyp'});
}
function renderSleep(){
  const el = $('#v-sleep'), db = H.load(), ks = Object.keys(db.nights).sort();
  if (!ks.length){ el.innerHTML = `<div class="grid"><header class="hero low"><div class="scene"></div><h1>Sleep</h1><p class="muted">Your nights show up here once Apple Health is synced.</p></header>${syncCard('c9')}</div>`;
    el.querySelector('#syncPaste').onclick = pasteSync; el.querySelector('#syncHow').onclick = openSyncHelp; return; }   // Today has buttons with the same ids
  if (!sleepDay || !db.nights[sleepDay]) sleepDay = ks[ks.length - 1];
  const i = ks.indexOf(sleepDay), n = db.nights[sleepDay], sc = n.score, d = db.days[sleepDay] || {}, has = sc.stages;
  const pct = m => n.asleep ? Math.round(m / n.asleep * 100) : 0;
  const recent = ks.slice(-14), last7 = ks.slice(-7).map(k => db.nights[k]);
  const mx = Math.max(...recent.map(k => db.nights[k].asleep), 480);
  const debt = last7.reduce((a, x) => a + Math.max(0, 480 - x.asleep), 0);
  const factors = [['Duration', sc.dur], ['Efficiency', Math.max(0, Math.min(100, Math.round((sc.eff - 75) / 20 * 100)))]].concat(has ? [['Deep sleep', sc.deep], ['REM sleep', sc.rem]] : [], [['Restfulness', sc.rest]]);
  const facts = [[bigMin(n.inBed), 'In bed'], [`${sc.eff}<small>%</small>`, 'Efficiency'], [bigMin(n.latency), 'To fall asleep'], [n.wakeups, `Wake-up${n.wakeups === 1 ? '' : 's'}`],
    d.hr && d.hr.night && [`${d.hr.night}<small>bpm</small>`, 'Lowest heart rate'], d.hrv && [`${Math.round(d.hrv.v)}<small>ms</small>`, 'HRV'], d.resp && [`${r1(d.resp.v)}<small>/min</small>`, 'Breathing'],
    d.spo2 && [`${Math.round(d.spo2.v)}<small>%</small>`, 'Blood oxygen'], d.temp && [`${r1(d.temp.v)}<small>°C</small>`, 'Wrist temperature']].filter(Boolean);
  el.innerHTML = `<div class="grid"><header class="hero low c12"><div class="scene"></div>
    <div class="dnav"><button class="sq" id="slPrev" ${i > 0 ? '' : 'disabled'} aria-label="Previous night">${ic('left')}</button><h1>${new Date(n.end).toLocaleDateString('en-AU', {weekday: 'long', day: 'numeric', month: 'short'})}</h1><button class="sq" id="slNext" ${i < ks.length - 1 ? '' : 'disabled'} aria-label="Next night">${ic('right')}</button></div>
    <div class="chips"><span class="chip">${ic('moon')}${fmtMin(n.asleep)} asleep</span><span class="chip">${ic('clock')}${clock(n.start)} to ${clock(n.end)}</span></div>
    <div class="big">${gauge(sc.total / 100, scoreCol(sc.total))}<div><div class="v"><span data-up>${sc.total}</span></div><p class="muted">out of 100, sleep score</p></div></div></header>
  ${card('c6', 'What made the score', `<div class="zb">${factors.map(([l, v]) => `<div><span>${l}</span><i><em style="width:${v}%;--c:${scoreCol(v)}"></em></i><b>${v}</b></div>`).join('')}</div>`)}
  ${card('c12', 'Stages', `${has ? hypnogram(n, 210) : stageBar(n)}
    <div class="stg">${(has ? [['deep', n.deep], ['core', n.core], ['rem', n.rem], ['awake', n.awake]] : [['asleep', n.asleep], ['awake', n.awake]]).map(([s, m]) =>
      `<div style="--c:${STAGE[s][1]}">${STAGE[s][0]}${s === 'awake' ? '' : `, ${pct(m)}%`}<b>${bigMin(m)}</b></div>`).join('')}</div>
    ${has ? `<p class="muted sm" style="margin-top:14px">Typical for adults: deep 13–23%, REM 20–25%.</p>` : ''}`, `<span class="muted sm">${esc(n.src)}</span>`)}
  ${card('c6 fill', `Last ${recent.length} nights`, num(bigMin(mean(recent.map(k => db.nights[k].asleep))), '', note('average')).replace(' data-up', '')
    + `<div class="push">${chart(`Hours asleep, last ${recent.length} nights. Press Enter to open a night`, 110, bars(recent.map(k => [[db.nights[k].asleep, k === sleepDay ? WHITE : AMBER]]), mx),
      recent.map((k, j) => [slotX(j, recent.length), fromKey(k).toLocaleDateString('en-AU', {weekday: 'narrow'}), k === sleepDay ? 'now' : '']), recent.map(k => [dateShort(fromKey(k)), [fmtMin(db.nights[k].asleep), `asleep, score ${db.nights[k].score.total}`]]), {pick: recent})}
    <p class="muted sm" style="margin-top:12px">${debt > 30 ? `Sleep debt this week: <b style="color:#fff">${fmtMin(debt)}</b> under 8 hours a night.` : 'No sleep debt this week. Nice.'}
    ${last7.length > 2 ? ` Bedtime varies by about <b style="color:#fff">${fmtMin(spread(last7.map(x => minOfDay(x.start))))}</b>.` : ''}</p></div>`)}
  ${card('', 'The night in numbers', `<div class="stats" style="margin-bottom:2px">${facts.map(([v, l]) => `<div><b>${v}</b><span>${l}</span></div>`).join('')}</div>`)}</div>`;
  const move = j => { sleepDay = ks[j]; renderSleep(); enter(el); };
  on('slPrev', () => move(i - 1)); on('slNext', () => move(i + 1));
}
const minOfDay = t => { const d = new Date(t); let m = d.getHours() * 60 + d.getMinutes(); if (m < 720) m += 1440; return m; };   // after midnight counts as late
const spread = a => { const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length); };

// ---------------- workouts (Pulse + Apple Health) ----------------
function allWorkouts(){
  const own = sessions().map(s => Object.assign({own: 1}, s));
  const ownStarts = own.map(s => s.start);
  const hw = H.load().workouts.filter(w => !ownStarts.some(t => Math.abs(t - w.start) < 5 * 60000))
    .map(w => ({id: 'h' + w.start, start: w.start, secs: w.secs, type: w.type || 'Workout', kcal: w.kcal ? Math.round(w.kcal) : null, avg: w.avg, max: w.max, src: w.src, dist: w.dist}));
  return own.concat(hw).sort((a, b) => b.start - a.start);
}
const ICON_FOR = t => TYPE_ICON[t] || (/run/i.test(t) ? 'run' : /walk|hik/i.test(t) ? 'walk' : /cycl|bik/i.test(t) ? 'bike' : /swim/i.test(t) ? 'swim' : /strength|weight|gym|training/i.test(t) ? 'barbell' : /yoga|pilates|stretch/i.test(t) ? 'yoga' : /tennis|pickle|padel|badminton|squash|racquet/i.test(t) ? 'ball' : /hiit|interval/i.test(t) ? 'flame' : 'heartbeat');
function renderWorkouts(){
  const el = $('#v-workouts'), ss = allWorkouts(), wa = weekActive(today()), goal = me().goal;
  const groups = {};
  ss.forEach(s => { const k = new Date(s.start).toLocaleDateString('en-AU', {month: 'long', year: 'numeric'}); (groups[k] = groups[k] || []).push(s); });
  el.innerHTML = `<div class="grid"><header class="hero low c12"><div class="scene"></div><h1>Workouts</h1><p class="muted">${ss.length} saved from Pulse and Apple Health</p>
    <div class="big">${gauge(wa / goal, wa >= goal ? LIME : WHITE)}<div><div class="v"><span data-up>${Math.round(wa)}</span><small>min</small></div>
      <p class="muted">of ${goal} active minutes, last 7 days<br>${wa >= goal ? 'Goal reached' : `${Math.round(goal - wa)} min to go, from Pulse workouts`}</p></div></div></header>
  ${lastCard()}
  ${ss.length ? Object.entries(groups).map(([m, list]) => card('c9', m, `<div style="margin-top:6px">${list.map(s => `<button class="wrow" data-w="${esc(s.id)}"><span class="sq">${ic(ICON_FOR(s.type))}</span><div class="ti"><b>${esc(s.type)}</b><span>${dateShort(s.start)}, ${dur(s.secs)}${s.own ? '' : ', ' + esc(s.src || 'Health')}</span></div>
      <div class="r"><b>${s.kcal != null ? `${eVal(s.kcal)} ${eUnit()}` : ''}</b><span>${s.avg ? `avg ${s.avg}${s.max ? ', max ' + s.max : ''}` : s.dist ? `${r1(s.dist)} km` : ''}</span></div></button>`).join('')}</div>`, `<span class="muted sm">${list.length}</span>`)).join('')
    : card('c9', 'No workouts yet', '<p class="muted" style="margin-top:6px">Record one in Pulse, or sync Apple Health to bring in your Zepp workouts.</p>')}</div>`;
}
function openHealthWorkout(id){
  const w = allWorkouts().find(x => x.id === id); if (!w) return;
  sheet(`<h2>${ic(ICON_FOR(w.type))}${esc(w.type)}</h2><p class="muted">${new Date(w.start).toLocaleString('en-AU', {weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit'})}, from ${esc(w.src || 'Apple Health')}</p>
    <div class="stats"><div><b>${dur(w.secs)}</b><span>Time</span></div>${w.kcal != null ? `<div><b>${eVal(w.kcal)}</b><span>${eUnit()}</span></div>` : ''}${w.avg ? `<div><b>${w.avg}</b><span>Avg bpm</span></div>` : ''}${w.max ? `<div><b>${w.max}</b><span>Max bpm</span></div>` : ''}${w.dist ? `<div><b>${Math.round(w.dist * 100) / 100}</b><span>km</span></div>` : ''}</div>
    <button class="btn primary" id="hwOk">Done</button>`, s => { s.querySelector('#hwOk').onclick = close; });
}

// ---------------- trends ----------------
function renderTrends(){
  const el = $('#v-trends'), n = trendDays, t = today(), db = H.load(), ks = lastDays(n), rest = store.get(K.rest, {});
  const g = (m, f) => k => { const c = db.days[k] && db.days[k][m]; return c ? (f ? f(c) : c.v) ?? null : null; };
  const rec = {}; ks.forEach(k => { rec[k] = H.recovery(k).score; });
  const act = {}; ks.forEach(k => { act[k] = dayStats(k).act; });
  const night = k => db.nights[k], vals = get => ks.map(get).filter(v => v != null);
  const head = (get, f, unit, more) => { const v = vals(get); return num(v.length ? f(mean(v)) : '--', unit, note('average' + (more && v.length ? `, ${f(Math.min(...v))} to ${f(Math.max(...v))}` : ''))); };
  const tips = (get, f, name) => ks.map(k => get(k) == null ? [dayName(k)] : [dayName(k), [f(get(k)), name]]);
  // hatched bars while there's room, solid thin ones for 90 days
  const barCard = (id, cls, title, get, col, f, name, top, right) => { const mx = top || Math.max(1, ...vals(get)); return card(cls, title, head(get, f, name)
    + `<div class="push">${chart(`${title}, last ${n} days`, 110, bars(ks.map(k => [[get(k), col(k)]]), mx), dayLabels(ks), tips(get, f, name), {cls: n > 30 ? 'dense' : ''})}</div>`, right).replace('<section', `<section id="tr-${id}"`); };
  const lineCard = (id, title, get, f, unit, hint) => { const v = vals(get); if (!v.length) return '';
    return card('c6', title, head(get, f, unit, 1) + `<div class="push">${v.length > 1 ? dayLines(`${title}, last ${n} days`, 96, ks, [[get, WHITE, unit, f]], {ref: mean(v), grid: false}) : '<p class="muted sm">Not enough data yet.</p>'}${hint ? `<p class="muted sm" style="margin-top:10px">${hint}</p>` : ''}</div>`).replace('<section', `<section id="tr-${id}"`); };
  const zt = [0, 0, 0, 0, 0]; sessions().filter(s => s.day > addDays(t, -n)).forEach(s => s.zones.forEach((v, i) => zt[i] += v));
  const steps = g('steps'), stepTop = Math.max(1, ...vals(steps));
  el.innerHTML = `<div class="grid"><header class="hero low" style="padding-bottom:18px"><div class="scene"></div><h1>Trends</h1><p class="muted" style="margin-bottom:16px">How your body and training are going</p>
    <div class="seg" id="trSeg" style="max-width:420px">${[7, 30, 90].map(x => `<button data-n="${x}" class="${n === x ? 'on' : ''}" aria-pressed="${n === x}">${x} days</button>`).join('')}</div></header>
  ${barCard('rec', 'c9', 'Recovery', k => rec[k], k => scoreCol(rec[k]), v => Math.round(v), '%', 100)}
  ${ks.some(night) ? barCard('sleep', 'c9', 'Sleep', k => night(k) ? night(k).asleep / 60 : null, k => scoreCol(night(k) && night(k).score.total), v => r1(v), 'hours') : ''}
  ${lineCard('hrv', 'HRV', g('hrv'), v => Math.round(v), 'ms', 'Higher than your usual usually means you\'re well recovered.')}
  ${lineCard('rhr', 'Resting heart rate', k => g('rhr')(k) ?? (rest[k] == null ? null : typeof rest[k] === 'number' ? rest[k] : rest[k].bpm), v => Math.round(v), 'bpm')}
  ${lineCard('hr', 'Lowest heart rate at night', g('hr', c => c.night), v => Math.round(v), 'bpm')}
  ${vals(steps).length ? card('c9', 'Steps', head(steps, commas, '') + `<div class="push">${chart(`Steps, last ${n} days`, 105, dots(ks.map(k => [steps(k), k === t ? WHITE : AMBER]), stepTop, 15), dayLabels(ks), tips(steps, commas, 'steps'), {cls: 'dots' + (n > 7 ? ' many' : '')})}</div>`).replace('<section', '<section id="tr-steps"') : ''}
  ${vals(g('kcal')).length ? barCard('kcal', 'c9', 'Active energy', g('kcal'), () => CORAL, v => eVal(v), eUnit()) : ''}
  ${lineCard('spo2', 'Blood oxygen', g('spo2'), v => Math.round(v), '%')}
  ${lineCard('resp', 'Breathing rate', g('resp'), r1, 'per min')}
  ${lineCard('temp', 'Wrist temperature', g('temp'), r1, '°C')}
  ${lineCard('vo2', 'VO₂ max', g('vo2'), r1, 'ml/kg/min')}
  ${barCard('act', 'c6', 'Active minutes', k => act[k], () => AMBER, v => Math.round(v), 'min', 0, `<span class="muted sm">Goal ${me().goal} min a week</span>`)}
  ${zt.some(Boolean) ? card('c6', 'Time in heart rate zones', zoneBars(zt), '<span class="muted sm">Pulse workouts</span>') : ''}</div>`;
  el.querySelectorAll('#trSeg button').forEach(b => b.onclick = () => { trendDays = +b.dataset.n; renderTrends(); enter(el); });
}
function renderMe(){
  const el = $('#v-me'), p = me(), saved = store.get(K.dev, null), th = store.get(K.theme, 'system');
  el.innerHTML = `<div class="grid"><header class="hero low" style="padding-bottom:18px"><div class="scene"></div><h1>Me</h1><p class="muted">Your details make the calories and zones more accurate</p></header>
  <section class="card c9">
    <h2>About you</h2>
    <label class="lbl">Sex</label><div class="seg" id="meSex"><button data-v="m" class="${p.sex === 'm' ? 'on' : ''}">Male</button><button data-v="f" class="${p.sex === 'f' ? 'on' : ''}">Female</button></div>
    <div class="row3"><div><label class="lbl">Age</label><input class="field" id="meAge" inputmode="numeric" value="${p.age}"></div>
      <div><label class="lbl">Weight kg</label><input class="field" id="meW" inputmode="decimal" value="${p.w}"></div>
      <div><label class="lbl">Height cm</label><input class="field" id="meH" inputmode="numeric" value="${p.h}"></div></div>
    <label class="lbl">Max heart rate (bpm)</label><input class="field" id="meMax" inputmode="numeric" value="${p.max || ''}" placeholder="Estimated: ${Math.round(208 - 0.7 * p.age)}">
    <label class="lbl">Weekly active minutes goal</label><input class="field" id="meGoal" inputmode="numeric" value="${p.goal}">
    <button class="btn primary" id="meSave" style="margin-top:14px">Save</button>
  </section>
  <section class="card c9">
    <h2>Display</h2>
    <label class="lbl">Theme</label><div class="seg" id="meTheme">${[['system', 'Auto'], ['light', 'Day'], ['dark', 'Night']].map(([v, n]) => `<button data-v="${v}" class="${th === v ? 'on' : ''}">${n}</button>`).join('')}</div>
    <label class="lbl">Energy</label><div class="seg" id="meUnit"><button data-v="kcal" class="${p.unit !== 'kj' ? 'on' : ''}">kcal</button><button data-v="kj" class="${p.unit === 'kj' ? 'on' : ''}">kJ</button></div>
  </section>
  <section class="card c9">
    <h2>Your strap</h2>
    <p class="muted" style="margin-top:6px">${saved ? `Paired with <b style="color:#fff">${esc(saved.name)}</b>` : 'No strap paired yet.'}</p>
    <details style="margin-top:12px" open><summary>Set up your Helio Strap</summary>
      <ol class="how"><li>In the <b>Zepp</b> app, open your Helio Strap and turn on <b>Heart rate broadcast</b>.</li>
        <li>Open Pulse in <b>Chrome</b> and tap <b>Connect strap</b> on Today. Pick the strap from the list.</li>
        <li>If Chrome asks, allow Bluetooth and Nearby devices.</li>
        <li>Add Pulse to your home screen from Chrome's ⋮ menu so it opens like an app.</li></ol>
      <p class="muted" style="font-size:13.5px">The strap only shares live heart rate with other apps. Sleep, steps and its own recovery scores stay in Zepp.</p></details>
    ${saved ? '<button class="btn" id="meForget" style="margin-top:12px">Forget this strap</button>' : ''}
  </section>
  <section class="card c9">
    <h2>Apple Health</h2>
    <p class="muted" style="margin-top:6px">${H.load().last ? `Last synced ${ago(H.load().last)} (${esc(H.load().lastSrc || '')}). ${Object.keys(H.load().days).length} days and ${Object.keys(H.load().nights).length} nights saved.` : 'Not synced yet.'}</p>
    <button class="btn primary" id="meSync" style="margin-top:12px">Import or set up syncing</button>
  </section>
  <section class="card c9">
    <h2>Your data</h2>
    <p class="muted" style="margin-top:6px">Saved on this phone only. Back it up before you clear Chrome's data or change phones.</p>
    <button class="btn" id="meExport" style="margin-top:12px">Save a backup file</button>
    <button class="btn" id="meImport">Restore from a backup</button>
    <input type="file" id="meFile" accept="application/json,.json" class="hidden">
    <button class="btn del" id="meWipe">Delete all my data</button>
    <p class="muted" style="margin-top:12px;font-size:13px">Heart rate zones use % of max heart rate. Calories use the Keytel heart-rate formula. Estimates, not medical advice.</p>
  </section></div>`;
  const seg = (id, f) => el.querySelectorAll(`#${id} button`).forEach(b => b.onclick = () => { el.querySelectorAll(`#${id} button`).forEach(x => x.classList.toggle('on', x === b)); f(b.dataset.v); });
  let sex = p.sex;
  seg('meSex', v => sex = v);
  seg('meTheme', v => { store.set(K.theme, v); applyTheme(); });
  seg('meUnit', v => { store.set(K.me, Object.assign(me(), {unit: v})); });
  on('meSave', () => {
    const n = id => parseFloat(String($('#' + id).value).replace(',', '.'));
    const age = n('meAge'), w = n('meW'), h = n('meH'), mx = n('meMax'), g = n('meGoal');
    if (!(age >= 10 && age <= 100)) return toast('Enter an age between 10 and 100');
    if (!(w >= 30 && w <= 250)) return toast('Enter a weight in kg');
    if ($('#meMax').value && !(mx >= 120 && mx <= 230)) return toast('Max heart rate should be 120–230');
    store.set(K.me, Object.assign(me(), {sex, age: Math.round(age), w: Math.round(w * 10) / 10, h: h > 0 ? Math.round(h) : me().h,
      max: $('#meMax').value ? Math.round(mx) : 0, goal: g > 0 ? Math.round(g) : 150}));
    toast('Saved'); renderMe();
  });
  on('meForget', () => { disconnect(); localStorage.removeItem(K.dev); st.dev = null; renderMe(); toast('Strap forgotten'); });
  on('meExport', () => {
    const data = {app: 'pulse', v: 1, at: new Date().toISOString(), me: me(), sessions: sessions(), rest: store.get(K.rest, {}), health: H.load()};
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], {type: 'application/json'}));
    a.download = `pulse-backup-${today()}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  on('meImport', () => $('#meFile').click());
  on('meSync', openSyncHelp);
  $('#meFile').onchange = async e => {
    try{
      const d = JSON.parse(await e.target.files[0].text());
      if (d.app !== 'pulse' || !Array.isArray(d.sessions)) throw 0;
      const ids = new Set(sessions().map(s => s.id));
      store.set(K.sess, sessions().concat(d.sessions.filter(s => !ids.has(s.id))).sort((a, b) => b.start - a.start));
      store.set(K.rest, Object.assign({}, d.rest || {}, store.get(K.rest, {})));
      if (d.me) store.set(K.me, Object.assign({}, d.me, me()));
      if (d.health && !H.load().last) localStorage.setItem('pl_health', JSON.stringify(d.health));
      toast('Backup restored'); renderMe();
    }catch(err){ toast('That isn\'t a Pulse backup file'); }
  };
  on('meWipe', () => sheet(`<h2>Delete everything?</h2><p class="muted">All workouts, morning checks and imported Apple Health data on this phone will be deleted. Your details stay.</p>
    <button class="btn delgo mt" id="wpYes">Delete all</button><button class="btn" id="wpNo">Cancel</button>`, s => {
    s.querySelector('#wpNo').onclick = close;
    s.querySelector('#wpYes').onclick = () => { localStorage.removeItem(K.sess); localStorage.removeItem(K.rest); localStorage.removeItem('pl_health'); close(); toast('Deleted'); };
  }));
}

// ---------------- sheets ----------------
function sheet(html, bind){
  const m = $('#modal');
  m.innerHTML = `<div class="sheet">${html}</div>`;
  m.classList.remove('hidden');
  m.onclick = ev => { if (ev.target === m) close(); };
  bind && bind(m.querySelector('.sheet'));
}
function close(){ const m = $('#modal'); m.classList.add('hidden'); m.innerHTML = ''; m.onclick = null; }

function openSession(id){
  const s = sessions().find(x => x.id === id); if (!s) return;
  sheet(`<h2>${ic(ICON_FOR(s.type))}${esc(s.type)}</h2><p class="muted">${new Date(s.start).toLocaleString('en-AU', {weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit'})}</p>
    <div class="stats"><div><b>${dur(s.secs)}</b><span>Time</span></div><div><b>${eVal(s.kcal)}</b><span>${eUnit()}</span></div><div><b>${s.avg}</b><span>Avg bpm</span></div><div><b>${s.max}</b><span>Max bpm</span></div></div>
    ${trace(s.pts, 0, Math.max(s.secs, (s.pts[s.pts.length - 1] || [0])[0]), 96, 1)}
    <p class="muted" style="margin:14px 0 2px">${mins(activeSecs(s))} active minute${mins(activeSecs(s)) == 1 ? '' : 's'}</p>
    ${zoneBars(s.zones)}
    <label class="lbl">Type</label><div class="chips" id="ssType">${TYPES.map(([t, i]) => `<button class="chip${s.type === t ? ' on' : ''}" data-t="${t}" aria-pressed="${s.type === t}">${ic(i)}${t}</button>`).join('')}</div>
    <button class="btn primary" id="ssOk" style="margin-top:16px">Done</button>
    <button class="btn del" id="ssDel">Delete workout</button>`, sh => {
    sh.querySelectorAll('#ssType .chip').forEach(c => c.onclick = () => {
      store.set(K.sess, sessions().map(x => x.id === id ? Object.assign(x, {type: c.dataset.t}) : x)); openSession(id); render(); });
    sh.querySelector('#ssOk').onclick = close;
    sh.querySelector('#ssDel').onclick = () => { store.set(K.sess, sessions().filter(x => x.id !== id)); close(); render(); toast('Workout deleted'); };
  });
}

// ---------------- theme ----------------
function applyTheme(){
  const t = store.get(K.theme, 'system');
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  document.querySelector('meta[name="theme-color"]').content = dark ? '#190502' : '#6b1106';
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
applyTheme();

// 1 s tick so timers move between readings; clear a stale reading after 8 s
setInterval(() => {
  if (view === 'now' && (wk || rest)) draw();
  if (st.status === 'on' && st.bpm && Date.now() - st.last > 8000){ st.bpm = 0; draw(); }
}, 1000);

window.Pulse = {show, _st: st, _parse: parseHR};
// The shortcut ends by opening …/#sync: offer a one-tap import (iPhone only lets a page read the clipboard after a tap).
if (location.hash === '#sync'){ history.replaceState(null, '', location.pathname + location.search);
  setTimeout(() => sheet(`<h2>Import from Pulse Sync</h2><p class="muted">Your shortcut copied the latest Apple Health data.</p>
    <button class="btn primary" id="sgGo" style="margin-top:14px">Import now</button><button class="btn" id="sgX">Not now</button>`, s => {
    s.querySelector('#sgX').onclick = close;
    s.querySelector('#sgGo').onclick = () => { close(); pasteSync(); };
  }), 200); }
strapButton();
show('now', null, true);
autoConnect();
})();
