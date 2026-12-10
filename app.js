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
const toast = m => { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2000); };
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
  {n: 'Warm up', lo: .5, col: '#9aa3b2'},
  {n: 'Fat burn', lo: .6, col: '#2f9bff'},
  {n: 'Aerobic', lo: .7, col: '#22b87a'},
  {n: 'Anaerobic', lo: .8, col: '#ffae1f'},
  {n: 'Peak', lo: .9, col: '#ff4f5b'}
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

const TYPES = [['Workout', '💪'], ['Run', '🏃'], ['Walk', '🚶'], ['Gym', '🏋️'], ['Cycle', '🚴'], ['Sport', '🏓'], ['HIIT', '🔥'], ['Yoga', '🧘']];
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
  if (document.visibilityState === 'visible'){ if (wk) keepAwake(true); if (st.status === 'off') autoConnect(); }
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
  wk = null; draw();
  toast(`Saved · ${eVal(s.kcal)} ${eUnit()}`);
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
  rest = null; toast(`Resting heart rate: ${r} bpm${hrv != null ? ` · HRV ${hrv} ms` : ''}`); draw();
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

// ---------------- drawing helpers ----------------
function spark(pts, w, h, t0, t1){
  if (pts.length < 2) return '';
  const vs = pts.map(p => p[1]), lo = Math.min(...vs) - 5, hi = Math.max(...vs) + 5;
  const x = t => (t - t0) / (t1 - t0) * w, y = v => h - (v - lo) / (hi - lo) * h;
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`).join('');
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="sg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--hr)" stop-opacity=".28"/><stop offset="1" stop-color="var(--hr)" stop-opacity="0"/></linearGradient></defs>
    <path d="${d}L${x(pts[pts.length - 1][0]).toFixed(1)} ${h}L${x(pts[0][0]).toFixed(1)} ${h}Z" fill="url(#sg)"/>
    <path d="${d}" fill="none" stroke="var(--hr)" stroke-width="2.2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`;
}
function zoneBars(z){
  const tot = z.reduce((a, b) => a + b, 0) || 1;
  return `<div class="zb">${ZONES.map((x, i) => `<div><span>${x.n}</span><i><em style="width:${z[i] / tot * 100}%;background:${x.col}"></em></i><b>${dur(z[i])}</b></div>`).join('')}</div>`;
}
function ring(frac, col){
  const r = 38, c = 2 * Math.PI * r, f = Math.max(0, Math.min(1, frac));
  return `<svg viewBox="0 0 92 92" aria-hidden="true"><circle cx="46" cy="46" r="${r}" fill="none" stroke="var(--soft)" stroke-width="10"/>
    <circle cx="46" cy="46" r="${r}" fill="none" stroke="${col}" stroke-width="10" stroke-linecap="round" stroke-dasharray="${(c * f).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 46 46)"/></svg>`;
}
const HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>';
const STATUS_TXT = {off: 'Not connected', connecting: 'Connecting…', on: 'Connected', lost: 'Reconnecting…'};
const dateShort = t => new Date(t).toLocaleDateString('en-AU', {weekday: 'short', day: 'numeric', month: 'short'});

// ---------------- views ----------------
const H = window.PulseHealth;
let view = 'now', trendDays = 7, sleepDay = null;
let raf = 0;
function draw(){ if (raf || view !== 'now') return; raf = requestAnimationFrame(() => { raf = 0; if (view === 'now') renderNow(); }); }   // live updates only redraw Today
function render(){
  if (view === 'now') renderNow();
  else if (view === 'sleep') renderSleep();
  else if (view === 'workouts') renderWorkouts();
  else if (view === 'trends') renderTrends();
  else renderMe();
}
function show(v){
  view = v;
  ['now', 'sleep', 'workouts', 'trends', 'me'].forEach(n => $('#v-' + n).classList.toggle('hidden', n !== v));
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  render(); window.scrollTo(0, 0);
}
document.querySelectorAll('nav button').forEach(b => b.onclick = () => show(b.dataset.v));
const on = (id, f) => { const b = document.getElementById(id); if (b) b.onclick = f; };

const fmtMin = m => { m = Math.round(m); return m >= 60 ? `${Math.floor(m / 60)}h ${pad(m % 60)}m` : `${m}m`; };
const clock = t => new Date(t).toLocaleTimeString('en-AU', {hour: 'numeric', minute: '2-digit'});
const scoreCol = s => s == null ? 'var(--muted)' : s >= 80 ? '#22b87a' : s >= 60 ? '#2f9bff' : s >= 40 ? '#ffae1f' : '#ff4f5b';
const recWord = s => s >= 80 ? 'Ready to push' : s >= 60 ? 'Good to train' : s >= 40 ? 'Take it easier' : 'Rest and recover';
const STAGE = {deep: ['Deep', '#3b4fd8'], core: ['Light', '#2f9bff'], rem: ['REM', '#a46bff'], awake: ['Awake', '#ff8a4c'], asleep: ['Asleep', '#5aa9ff'], inbed: ['In bed', '#c9d3e3']};
const ago = t => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
const vs = (v, b, unit, lowGood) => {
  if (v == null || !b) return '';
  const d = v - b.mean, z = d / b.sd, good = lowGood ? z < -.3 : z > .3, bad = lowGood ? z > .5 : z < -.5;
  return `<span style="color:${good ? 'var(--ok)' : bad ? '#e5484d' : 'var(--muted)'}">${d >= 0 ? '▲' : '▼'} ${Math.abs(Math.round(d))}${unit} vs normal</span>`;
};

function vitalTiles(k){
  const db = H.load(), d = db.days[k] || {}, rc = H.recovery(k);
  const t = [
    ['HRV', d.hrv && Math.round(d.hrv.v), 'ms', vs(d.hrv && d.hrv.v, rc.bh, ' ms')],
    ['Resting HR', d.rhr && Math.round(d.rhr.v), 'bpm', vs(d.rhr && d.rhr.v, rc.br, '', true)],
    ['Sleeping HR', d.hr && d.hr.night, 'bpm', ''],
    ['Blood oxygen', d.spo2 && Math.round(d.spo2.v), '%', d.spo2 && d.spo2.min ? `<span class="muted">low ${d.spo2.min}%</span>` : ''],
    ['Breathing', d.resp && Math.round(d.resp.v * 10) / 10, '/min', ''],
    ['Steps', d.steps && Math.round(d.steps.v).toLocaleString('en-AU'), '', ''],
    ['Active energy', d.kcal && eVal(d.kcal.v), eUnit(), ''],
    ['VO₂ max', d.vo2 && Math.round(d.vo2.v * 10) / 10, '', ''],
    ['Wrist temp', d.temp && (Math.round(d.temp.v * 10) / 10), '°C', ''],
    ['Heart rate', d.hr && Math.round(d.hr.v), 'avg', d.hr ? `<span class="muted">${d.hr.min}–${d.hr.max}</span>` : '']
  ].filter(x => x[1] != null && x[1] !== '');
  return t.length ? `<div class="vt">${t.map(([n, v, u, s]) => `<div class="tile"><span>${n}</span><b>${v}<small> ${u}</small></b>${s ? `<em>${s}</em>` : ''}</div>`).join('')}</div>` : '';
}

function syncCard(){
  const db = H.load();
  return `<div class="card sync"><div class="ch"><h2>Apple Health</h2><span class="muted" style="font-size:13px">${db.last ? 'Synced ' + ago(db.last) : 'Not synced yet'}</span></div>
    <p class="muted" style="font-size:14px">Sleep, HRV, resting heart rate, blood oxygen and more from your Helio Strap, via Zepp → Apple Health.</p>
    <button class="btn primary" id="syncPaste" style="margin-top:12px">Paste from Pulse Sync shortcut</button>
    <button class="btn" id="syncHow">${db.last ? 'Import a Health export · Shortcut setup' : 'How to set it up'}</button></div>`;
}

function renderNow(){
  const el = $('#v-now');
  const z = st.bpm ? zoneOf(st.bpm) : -1, zc = z >= 0 ? ZONES[z].col : 'var(--muted)', now = Date.now();
  const k = today(), ds = dayStats(k), r = restOf(k), hrv = rmssd(), saved = store.get(K.dev, null), type = store.get(K.type, 'Workout');
  const rc = H.recovery(k), hdb = H.load(), night = hdb.nights[k];
  const h = new Date().getHours(), bt = supported();
  el.innerHTML = `
  <h1>${h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'}</h1>
  <p class="sub">${new Date().toLocaleDateString('en-AU', {weekday: 'long', day: 'numeric', month: 'long'})}</p>

  <div class="card ring rec">${ring((rc.score || 0) / 100, scoreCol(rc.score))}<div class="t">
    <span class="muted" style="font-size:13px;font-weight:650">RECOVERY</span>
    ${rc.score != null ? `<b style="color:${scoreCol(rc.score)}">${rc.score}</b><span>${recWord(rc.score)}</span>`
      : `<b>--</b><span>${hdb.last ? 'Building your baseline: needs about 4 days of HRV or resting heart rate.' : 'Sync Apple Health to see your recovery.'}</span>`}
  </div></div>

  ${night ? `<button class="card nightbtn" id="goSleep"><div class="ch"><h2>Last night</h2><b style="color:${scoreCol(night.score.total)}">${night.score.total}</b></div>
    <div class="nrow"><span><b>${fmtMin(night.asleep)}</b> asleep</span><span>${clock(night.start)} – ${clock(night.end)}</span></div>
    ${stageBar(night)}</button>` : ''}

  ${vitalTiles(k)}

  ${syncCard()}

  <div class="card" style="--zc:${zc}">
    <div class="ch"><h2>${esc(saved ? saved.name : 'Live heart rate')}</h2>
      ${bt ? `<span class="pill ${st.status}">${STATUS_TXT[st.status]}${st.bat != null && st.status === 'on' ? ` · ${st.bat}%` : ''}</span>` : ''}</div>
    ${bt ? `<div class="big">
      <span class="hrico${st.bpm ? ' beat' : ''}" style="animation-duration:${st.bpm ? (60 / st.bpm).toFixed(2) : 1}s">${HEART}</span>
      <b>${st.bpm || '--'}</b><span>bpm</span>
    </div>
    <p class="zone">${z >= 0 ? `<i style="background:${zc}"></i>${ZONES[z].n} · ${Math.round(st.bpm / maxHR() * 100)}% of max` : st.status === 'on' ? '<span class="muted">Waiting for a reading…</span>' : ''}</p>
    ${st.live.length > 1 ? spark(st.live, 300, 64, now - 180000, now) : ''}
    ${hrv != null ? `<p class="muted">HRV right now (RMSSD): <b style="color:var(--ink)">${hrv} ms</b></p>` : ''}
    <div style="margin-top:12px">${st.status === 'on' || st.status === 'lost' ? `<button class="btn" id="hrDisc">Disconnect</button>`
      : `<button class="btn primary hrbtn" id="hrConn" ${st.status === 'connecting' ? 'disabled' : ''}>Connect strap</button>`}</div>`
    : `<p class="muted" style="margin-top:4px">Safari can't use Bluetooth. For live heart rate, workouts and the morning check, open Pulse in the free <b style="color:var(--ink)">Bluefy</b> browser app. Your Zepp workouts still show up through Apple Health.</p>
       <a class="btn" style="margin-top:12px;text-align:center;text-decoration:none" href="https://apps.apple.com/app/id1492822055" target="_blank" rel="noopener">Get Bluefy</a>`}
  </div>

  ${bt ? `<div class="card">
    <div class="ch"><h2>Workout</h2>${wk ? `<span class="pill ${wk.pausedAt ? 'lost' : 'on'}">${wk.pausedAt ? 'Paused' : '● Recording'}</span>` : ''}</div>
    ${wk ? `
      <div class="stats"><div><b>${dur(wkSecs())}</b><span>Time</span></div><div><b>${eVal(wk.kcal)}</b><span>${eUnit()}</span></div>
        <div><b>${wk.pts.length ? Math.round(wk.pts.reduce((a, p) => a + p[1], 0) / wk.pts.length) : '--'}</b><span>Avg bpm</span></div></div>
      ${zoneBars(wk.zones)}
      <div class="btns2"><button class="btn" id="wkPause">${wk.pausedAt ? 'Resume' : 'Pause'}</button><button class="btn primary" id="wkStop">Finish & save</button></div>`
    : `<div class="chips" id="wkType">${TYPES.map(([t, i]) => `<button class="chip${type === t ? ' on' : ''}" data-t="${t}">${i} ${t}</button>`).join('')}</div>
      <button class="btn primary" id="wkStart" style="margin-top:12px" ${st.status === 'on' ? '' : 'disabled'}>Start ${esc(type.toLowerCase())}</button>
      <p class="muted" style="margin-top:8px;font-size:13.5px">Keep Pulse open while you train. The screen stays on while it records.</p>`}
  </div>

  <div class="card">
    <div class="ch"><h2>Morning check</h2></div>
    ${rest ? `<p>Sit still and breathe normally… <b>${Math.max(0, REST_S - Math.round((now - rest.start) / 1000))} s</b></p><button class="btn" id="restX" style="margin-top:10px">Cancel</button>`
      : `<p class="muted">${r ? `Today: <b style="color:var(--ink)">${r.bpm} bpm</b>${r.hrv ? ` · HRV <b style="color:var(--ink)">${r.hrv} ms</b>` : ''}` : 'Measure resting heart rate and HRV live: sit still for one minute, soon after waking.'}</p>
        <button class="btn" id="restGo" style="margin-top:10px" ${st.status === 'on' ? '' : 'disabled'}>${r ? 'Measure again' : 'Start 1-minute check'}</button>`}
  </div>` : ''}

  ${ds.n ? `<div class="tiles"><div class="tile"><span>Pulse workouts</span><b>${ds.n}</b></div><div class="tile"><span>Active</span><b>${Math.round(ds.act)}<small> min</small></b></div><div class="tile"><span>Burned</span><b>${eVal(ds.kcal)}<small> ${eUnit()}</small></b></div></div>` : ''}`;
  on('hrConn', pick); on('hrDisc', disconnect);
  on('wkStart', startWorkout); on('wkPause', pauseWorkout); on('wkStop', stopWorkout);
  on('restGo', startRest); on('restX', () => { rest = null; draw(); });
  on('goSleep', () => { sleepDay = k; show('sleep'); });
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
  try{ const r = H.importText(text); toast(`Synced ${r.samples.toLocaleString('en-AU')} readings · ${r.nights} night${r.nights === 1 ? '' : 's'}`); render(); return true; }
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
  const tot = n.deep + n.core + n.rem + n.awake + (n.asleep - n.deep - n.core - n.rem) || 1;
  const parts = [['deep', n.deep], ['core', n.core], ['rem', n.rem], ['asleep', n.asleep - n.deep - n.core - n.rem], ['awake', n.awake]].filter(p => p[1] > 0);
  return `<div class="sbar">${parts.map(([s, m]) => `<i style="width:${m / tot * 100}%;background:${STAGE[s][1]}"></i>`).join('')}</div>`;
}
function hypnogram(n){
  if (!n.segs) return '';
  const L = n.segs.reduce((a, s) => Math.max(a, s[0] + s[1]), 0) || 1, W = 320, Hh = 120;
  const lane = {awake: 0, rem: 1, core: 2, asleep: 2, deep: 3, inbed: -1, gap: -1};
  const rects = n.segs.filter(s => lane[s[2]] >= 0).map(s => `<rect x="${(s[0] / L * W).toFixed(1)}" y="${lane[s[2]] * 30 + 4}" width="${Math.max(.8, s[1] / L * W).toFixed(1)}" height="22" rx="3" fill="${STAGE[s[2]][1]}"/>`).join('');
  const hours = []; const s0 = new Date(n.start); for (let h = 1; h < 24; h++){ const t = new Date(s0); t.setMinutes(0, 0, 0); t.setHours(s0.getHours() + h); const off = (t - n.start) / 60000; if (off >= L * .82) break; if (off > L * .18 && h % 2 === 0) hours.push([off / L * W, t.toLocaleTimeString('en-AU', {hour: 'numeric'})]); }
  return `<div class="hyp"><div class="lanes"><span>Awake</span><span>REM</span><span>Light</span><span>Deep</span></div>
    <svg viewBox="0 0 ${W} ${Hh}" preserveAspectRatio="none" aria-label="Sleep stages through the night">${[0, 1, 2, 3].map(i => `<rect x="0" y="${i * 30 + 4}" width="${W}" height="22" rx="4" fill="var(--soft)"/>`).join('')}${rects}</svg></div>
    <div class="hx"><span>${clock(n.start)}</span>${hours.map(([x, l]) => `<span style="left:calc(52px + (100% - 52px) * ${(x / W).toFixed(3)})">${l}</span>`).join('')}<span>${clock(n.end)}</span></div>`;
}
function renderSleep(){
  const el = $('#v-sleep'), db = H.load(), ks = Object.keys(db.nights).sort();
  if (!ks.length){ el.innerHTML = `<h1>Sleep</h1><p class="sub">From your Helio Strap, through Apple Health</p>${syncCard()}`; on('syncPaste', pasteSync); on('syncHow', openSyncHelp); return; }
  if (!sleepDay || !db.nights[sleepDay]) sleepDay = ks[ks.length - 1];
  const i = ks.indexOf(sleepDay), n = db.nights[sleepDay], sc = n.score, d = db.days[sleepDay] || {}, has = sc.stages;
  const pct = m => n.asleep ? Math.round(m / n.asleep * 100) : 0;
  const recent = ks.slice(-14), avg = arr => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
  const last7 = ks.slice(-7).map(k => db.nights[k]);
  const mx = Math.max(600, ...recent.map(k => db.nights[k].asleep));
  const debt = last7.reduce((a, x) => a + Math.max(0, 480 - x.asleep), 0);
  el.innerHTML = `<h1>Sleep</h1>
  <div class="dnav"><button id="slPrev" ${i > 0 ? '' : 'disabled'} aria-label="Previous night">‹</button><b>${new Date(n.end).toLocaleDateString('en-AU', {weekday: 'long', day: 'numeric', month: 'short'})}</b><button id="slNext" ${i < ks.length - 1 ? '' : 'disabled'} aria-label="Next night">›</button></div>
  <div class="card ring">${ring(sc.total / 100, scoreCol(sc.total))}<div class="t"><span class="muted" style="font-size:13px;font-weight:650">SLEEP SCORE</span><b style="color:${scoreCol(sc.total)}">${sc.total}</b>
    <span>${fmtMin(n.asleep)} asleep · ${clock(n.start)} – ${clock(n.end)}</span></div></div>
  <div class="card"><div class="ch"><h2>Stages</h2><span class="muted" style="font-size:13px">${esc(n.src)}</span></div>
    ${has ? hypnogram(n) : stageBar(n)}
    <div class="stg">${(has ? [['deep', n.deep], ['core', n.core], ['rem', n.rem], ['awake', n.awake]] : [['asleep', n.asleep], ['awake', n.awake]]).map(([s, m]) =>
      `<div><i style="background:${STAGE[s][1]}"></i><span>${STAGE[s][0]}</span><b>${fmtMin(m)}</b><em>${s === 'awake' ? '' : pct(m) + '%'}</em></div>`).join('')}</div>
    ${has ? `<p class="muted" style="font-size:13px;margin-top:8px">Typical for adults: deep 13–23%, REM 20–25%.</p>` : ''}</div>
  <div class="vt">
    <div class="tile"><span>Time in bed</span><b>${fmtMin(n.inBed)}</b></div>
    <div class="tile"><span>Efficiency</span><b>${sc.eff}<small>%</small></b></div>
    <div class="tile"><span>Fell asleep in</span><b>${fmtMin(n.latency)}</b></div>
    <div class="tile"><span>Woke up</span><b>${n.wakeups}<small> times</small></b></div>
    ${d.hr && d.hr.night ? `<div class="tile"><span>Lowest HR</span><b>${d.hr.night}<small> bpm</small></b></div>` : ''}
    ${d.hrv ? `<div class="tile"><span>HRV</span><b>${Math.round(d.hrv.v)}<small> ms</small></b></div>` : ''}
    ${d.resp ? `<div class="tile"><span>Breathing</span><b>${Math.round(d.resp.v * 10) / 10}<small> /min</small></b></div>` : ''}
    ${d.spo2 ? `<div class="tile"><span>Blood oxygen</span><b>${Math.round(d.spo2.v)}<small>%</small></b></div>` : ''}
    ${d.temp ? `<div class="tile"><span>Wrist temp</span><b>${Math.round(d.temp.v * 10) / 10}<small>°C</small></b></div>` : ''}
  </div>
  <div class="card"><h2>What made the score</h2><div class="zb" style="margin-top:10px">
    ${[['Duration', sc.dur, 40], ['Efficiency', Math.max(0, Math.min(100, Math.round((sc.eff - 75) / 20 * 100))), 20]].concat(has ? [['Deep sleep', sc.deep, 15], ['REM sleep', sc.rem, 15]] : []).concat([['Restfulness', sc.rest, 10]])
      .map(([l, v]) => `<div><span>${l}</span><i><em style="width:${v}%;background:${scoreCol(v)}"></em></i><b>${v}</b></div>`).join('')}</div></div>
  <div class="card"><div class="ch"><h2>Last ${recent.length} nights</h2><span class="muted" style="font-size:13px">avg ${fmtMin(avg(recent.map(k => db.nights[k].asleep)))}</span></div>
    <div class="bars sl">${recent.map(k => { const x = db.nights[k]; return `<div class="${k === sleepDay ? 'today' : ''}" data-k="${k}"><em style="height:${x.asleep / mx * 100}%;--c:${scoreCol(x.score.total)}"></em><span>${fromKey(k).toLocaleDateString('en-AU', {weekday: 'narrow'})}</span></div>`; }).join('')}</div>
    <p class="muted" style="margin-top:10px;font-size:14px">${debt > 30 ? `Sleep debt this week: <b style="color:var(--ink)">${fmtMin(debt)}</b> under 8 hours a night.` : 'No sleep debt this week. Nice.'}
    ${last7.length > 2 ? ` Bedtime varies by about <b style="color:var(--ink)">${fmtMin(spread(last7.map(x => minOfDay(x.start))))}</b>.` : ''}</p></div>`;
  on('slPrev', () => { sleepDay = ks[i - 1]; renderSleep(); });
  on('slNext', () => { sleepDay = ks[i + 1]; renderSleep(); });
  el.querySelectorAll('.bars.sl div').forEach(b => b.onclick = () => { sleepDay = b.dataset.k; renderSleep(); });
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
const ICON_FOR = t => TYPE_ICON[t] || (/run/i.test(t) ? '🏃' : /walk|hik/i.test(t) ? '🚶' : /cycl|bik/i.test(t) ? '🚴' : /swim/i.test(t) ? '🏊' : /strength|weight|gym|training/i.test(t) ? '🏋️' : /yoga|pilates|stretch/i.test(t) ? '🧘' : /tennis|pickle|padel|badminton|squash|racquet/i.test(t) ? '🏓' : /hiit|interval/i.test(t) ? '🔥' : '💪');
function renderWorkouts(){
  const el = $('#v-workouts'), ss = allWorkouts(), wa = weekActive(today()), goal = me().goal;
  const groups = {};
  ss.forEach(s => { const k = new Date(s.start).toLocaleDateString('en-AU', {month: 'long', year: 'numeric'}); (groups[k] = groups[k] || []).push(s); });
  el.innerHTML = `<h1>Workouts</h1><p class="sub">${ss.length} saved · Pulse and Apple Health</p>
  <div class="card ring">${ring(wa / goal, 'var(--hr)')}<div class="t"><b>${Math.round(wa)} / ${goal} min</b><span>Active minutes from Pulse workouts, last 7 days. ${wa >= goal ? 'Goal reached 🎉' : `${Math.round(goal - wa)} min to go`}</span></div></div>
  ${ss.length ? Object.entries(groups).map(([m, list]) => `<div class="card"><div class="ch"><h2>${m}</h2><span class="muted">${list.length}</span></div>
    ${list.map(s => `<button class="wrow" data-id="${esc(s.id)}"><span class="wico">${ICON_FOR(s.type)}</span><div class="ti"><b>${esc(s.type)}</b><span>${dateShort(s.start)} · ${dur(s.secs)}${s.own ? '' : ' · ' + esc(s.src || 'Health')}</span></div>
      <div class="r"><b>${s.kcal != null ? `${eVal(s.kcal)} ${eUnit()}` : ''}</b><span>${s.avg ? `avg ${s.avg}${s.max ? ' · max ' + s.max : ''}` : s.dist ? `${Math.round(s.dist * 10) / 10} km` : ''}</span></div></button>`).join('')}</div>`).join('')
    : `<div class="card empty"><p>No workouts yet.</p><p style="margin-top:6px">Record one in Pulse, or sync Apple Health to bring in your Zepp workouts.</p></div>`}`;
  el.querySelectorAll('.wrow').forEach(b => b.onclick = () => b.dataset.id[0] === 'w' ? openSession(b.dataset.id) : openHealthWorkout(b.dataset.id));
}
function openHealthWorkout(id){
  const w = allWorkouts().find(x => x.id === id); if (!w) return;
  sheet(`<h2>${ICON_FOR(w.type)} ${esc(w.type)}</h2><p class="muted">${new Date(w.start).toLocaleString('en-AU', {weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit'})} · from ${esc(w.src || 'Apple Health')}</p>
    <div class="stats"><div><b>${dur(w.secs)}</b><span>Time</span></div>${w.kcal != null ? `<div><b>${eVal(w.kcal)}</b><span>${eUnit()}</span></div>` : ''}${w.avg ? `<div><b>${w.avg}</b><span>Avg bpm</span></div>` : ''}${w.max ? `<div><b>${w.max}</b><span>Max bpm</span></div>` : ''}${w.dist ? `<div><b>${Math.round(w.dist * 100) / 100}</b><span>km</span></div>` : ''}</div>
    <button class="btn primary" id="hwOk">Done</button>`, s => { s.querySelector('#hwOk').onclick = close; });
}

// ---------------- trends ----------------
function renderTrends(){
  const el = $('#v-trends'), n = trendDays, t = today(), db = H.load();
  const days = []; for (let i = n - 1; i >= 0; i--){ const k = addDays(t, -i); days.push({k, ...dayStats(k), r: restOf(k), d: db.days[k] || {}, night: db.nights[k]}); }
  const step = n === 7 ? 1 : n === 30 ? 5 : 15;
  const lbl = (k, j) => n === 7 ? fromKey(k).toLocaleDateString('en-AU', {weekday: 'narrow'}) : ((n - 1 - j) % step === 0 ? fromKey(k).getDate() : '');
  const bars = (get, col, fmt) => { const vals = days.map(get), mx = Math.max(1, ...vals.map(v => v || 0));
    return `<div class="bars${n > 30 ? ' thin' : ''}">${days.map((d, j) => `<div class="${d.k === t ? 'today' : ''}" title="${d.k}: ${vals[j] ? fmt(vals[j]) : '–'}"><em style="height:${(vals[j] || 0) / mx * 100}%;--c:${typeof col === 'function' ? col(vals[j], d) : col}"></em><span>${lbl(d.k, j)}</span></div>`).join('')}</div>`; };
  const line = (get, unit, dec) => { const pts = days.map(d => [fromKey(d.k).getTime(), get(d)]).filter(p => p[1] != null);
    if (pts.length < 2) return `<p class="muted" style="margin-top:8px">Not enough data yet.</p>`;
    const v = pts.map(p => p[1]), r = x => dec ? Math.round(x * 10) / 10 : Math.round(x);
    return spark(pts, 300, 70, fromKey(days[0].k).getTime(), fromKey(t).getTime()) + `<p class="muted">Average ${r(v.reduce((a, b) => a + b, 0) / v.length)} ${unit} · low ${r(Math.min(...v))} · high ${r(Math.max(...v))}</p>`; };
  const g = (m, f) => d => d.d[m] ? (f ? f(d.d[m]) : d.d[m].v) : null;
  const card = (title, unit, body) => `<div class="card"><div class="ch"><h2>${title}</h2><span class="muted">${unit}</span></div>${body}</div>`;
  const zt = [0, 0, 0, 0, 0]; sessions().filter(s => s.day > addDays(t, -n)).forEach(s => s.zones.forEach((v, i) => zt[i] += v));
  const any = m => days.some(d => d.d[m]);
  el.innerHTML = `<h1>Trends</h1><p class="sub">How your body and training are going</p>
  <div class="seg" id="trSeg" style="margin-bottom:14px">${[7, 30, 90].map(x => `<button data-n="${x}" class="${n === x ? 'on' : ''}">${x} days</button>`).join('')}</div>
  ${card('Recovery', 'score', bars(d => H.recovery(d.k).score, v => scoreCol(v), v => v))}
  ${days.some(d => d.night) ? card('Sleep', 'hours', bars(d => d.night ? d.night.asleep / 60 : null, (v, d) => scoreCol(d.night && d.night.score.total), v => Math.round(v * 10) / 10 + ' h')) : ''}
  ${any('hrv') ? card('HRV', 'ms (SDNN)', line(g('hrv'), 'ms') + '<p class="muted" style="font-size:13px;margin-top:6px">Higher than your usual usually means you\'re well recovered.</p>') : ''}
  ${any('rhr') || days.some(d => d.r) ? card('Resting heart rate', 'bpm', line(d => d.d.rhr ? d.d.rhr.v : d.r ? d.r.bpm : null, 'bpm')) : ''}
  ${any('hr') ? card('Lowest heart rate at night', 'bpm', line(g('hr', x => x.night ?? null), 'bpm')) : ''}
  ${any('spo2') ? card('Blood oxygen', '%', line(g('spo2'), '%')) : ''}
  ${any('resp') ? card('Breathing rate', 'per min', line(g('resp'), '/min', 1)) : ''}
  ${any('temp') ? card('Wrist temperature', '°C', line(g('temp'), '°C', 1)) : ''}
  ${any('steps') ? card('Steps', 'per day', bars(g('steps'), '#22b87a', v => Math.round(v).toLocaleString('en-AU'))) : ''}
  ${any('kcal') ? card('Active energy', eUnit(), bars(g('kcal'), '#ffae1f', v => eVal(v))) : ''}
  ${any('vo2') ? card('VO₂ max', 'ml/kg/min', line(g('vo2'), '', 1)) : ''}
  ${card('Active minutes', `Pulse workouts · goal ${me().goal}/week`, bars(d => d.act, 'var(--hr)', v => Math.round(v) + ' min'))}
  ${zt.some(Boolean) ? card('Time in heart rate zones', 'Pulse workouts', zoneBars(zt)) : ''}`;
  el.querySelectorAll('#trSeg button').forEach(b => b.onclick = () => { trendDays = +b.dataset.n; renderTrends(); });
}
function renderMe(){
  const el = $('#v-me'), p = me(), saved = store.get(K.dev, null), th = store.get(K.theme, 'system');
  el.innerHTML = `<h1>Me</h1><p class="sub">Your details make the calories and zones more accurate</p>
  <div class="card">
    <h2>About you</h2>
    <label class="lbl">Sex</label><div class="seg" id="meSex"><button data-v="m" class="${p.sex === 'm' ? 'on' : ''}">Male</button><button data-v="f" class="${p.sex === 'f' ? 'on' : ''}">Female</button></div>
    <div class="row3"><div><label class="lbl">Age</label><input class="field" id="meAge" inputmode="numeric" value="${p.age}"></div>
      <div><label class="lbl">Weight kg</label><input class="field" id="meW" inputmode="decimal" value="${p.w}"></div>
      <div><label class="lbl">Height cm</label><input class="field" id="meH" inputmode="numeric" value="${p.h}"></div></div>
    <label class="lbl">Max heart rate (bpm)</label><input class="field" id="meMax" inputmode="numeric" value="${p.max || ''}" placeholder="Estimated: ${Math.round(208 - 0.7 * p.age)}">
    <label class="lbl">Weekly active minutes goal</label><input class="field" id="meGoal" inputmode="numeric" value="${p.goal}">
    <button class="btn primary" id="meSave" style="margin-top:14px">Save</button>
  </div>
  <div class="card">
    <h2>Display</h2>
    <label class="lbl">Theme</label><div class="seg" id="meTheme">${[['system', 'Auto'], ['light', 'Light'], ['dark', 'Dark']].map(([v, n]) => `<button data-v="${v}" class="${th === v ? 'on' : ''}">${n}</button>`).join('')}</div>
    <label class="lbl">Energy</label><div class="seg" id="meUnit"><button data-v="kcal" class="${p.unit !== 'kj' ? 'on' : ''}">kcal</button><button data-v="kj" class="${p.unit === 'kj' ? 'on' : ''}">kJ</button></div>
  </div>
  <div class="card">
    <h2>Your strap</h2>
    <p class="muted" style="margin-top:6px">${saved ? `Paired with <b style="color:var(--ink)">${esc(saved.name)}</b>` : 'No strap paired yet.'}</p>
    <details style="margin-top:12px" open><summary>Set up your Helio Strap</summary>
      <ol class="how"><li>In the <b>Zepp</b> app, open your Helio Strap and turn on <b>Heart rate broadcast</b>.</li>
        <li>Open Pulse in <b>Chrome</b> and tap <b>Connect strap</b> on Now. Pick the strap from the list.</li>
        <li>If Chrome asks, allow Bluetooth and Nearby devices.</li>
        <li>Add Pulse to your home screen from Chrome's ⋮ menu so it opens like an app.</li></ol>
      <p class="muted" style="font-size:13.5px">The strap only shares live heart rate with other apps. Sleep, steps and its own recovery scores stay in Zepp.</p></details>
    ${saved ? '<button class="btn" id="meForget" style="margin-top:12px">Forget this strap</button>' : ''}
  </div>
  <div class="card">
    <h2>Apple Health</h2>
    <p class="muted" style="margin-top:6px">${H.load().last ? `Last synced ${ago(H.load().last)} (${esc(H.load().lastSrc || '')}). ${Object.keys(H.load().days).length} days and ${Object.keys(H.load().nights).length} nights saved.` : 'Not synced yet.'}</p>
    <button class="btn primary" id="meSync" style="margin-top:12px">Import or set up syncing</button>
  </div>
  <div class="card">
    <h2>Your data</h2>
    <p class="muted" style="margin-top:6px">Saved on this phone only. Back it up before you clear Chrome's data or change phones.</p>
    <button class="btn" id="meExport" style="margin-top:12px">Save a backup file</button>
    <button class="btn" id="meImport">Restore from a backup</button>
    <input type="file" id="meFile" accept="application/json,.json" class="hidden">
    <button class="btn" id="meWipe" style="color:#e5484d">Delete all my data</button>
    <p class="muted" style="margin-top:12px;font-size:13px">Heart rate zones use % of max heart rate. Calories use the Keytel heart-rate formula. Estimates, not medical advice.</p>
  </div>`;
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
    <button class="btn primary" id="wpYes" style="margin-top:14px;background:#e5484d">Delete all</button><button class="btn" id="wpNo">Cancel</button>`, s => {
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
  sheet(`<h2>${TYPE_ICON[s.type] || '💪'} ${esc(s.type)}</h2><p class="muted">${new Date(s.start).toLocaleString('en-AU', {weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit'})}</p>
    <div class="stats"><div><b>${dur(s.secs)}</b><span>Time</span></div><div><b>${eVal(s.kcal)}</b><span>${eUnit()}</span></div><div><b>${s.avg}</b><span>Avg bpm</span></div><div><b>${s.max}</b><span>Max bpm</span></div></div>
    ${spark(s.pts, 300, 90, 0, s.secs)}
    <p class="muted" style="margin:10px 0 2px">${mins(activeSecs(s))} active minutes</p>
    ${zoneBars(s.zones)}
    <label class="lbl">Type</label><div class="chips" id="ssType">${TYPES.map(([t, i]) => `<button class="chip${s.type === t ? ' on' : ''}" data-t="${t}">${i} ${t}</button>`).join('')}</div>
    <button class="btn primary" id="ssOk" style="margin-top:16px">Done</button>
    <button class="btn" id="ssDel" style="color:#e5484d">Delete workout</button>`, sh => {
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
  document.querySelector('meta[name="theme-color"]').content = dark ? '#0b0f17' : '#f2f5f9';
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
render();
autoConnect();
})();
