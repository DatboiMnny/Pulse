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
let view = 'now', trendDays = 7;
let raf = 0;
function draw(){ if (raf || view !== 'now') return; raf = requestAnimationFrame(() => { raf = 0; if (view === 'now') renderNow(); }); }   // live updates only redraw Now
function render(){
  if (view === 'now') renderNow();
  else if (view === 'workouts') renderWorkouts();
  else if (view === 'trends') renderTrends();
  else renderMe();
}
function show(v){
  view = v;
  ['now', 'workouts', 'trends', 'me'].forEach(n => $('#v-' + n).classList.toggle('hidden', n !== v));
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  render(); window.scrollTo(0, 0);
}
document.querySelectorAll('nav button').forEach(b => b.onclick = () => show(b.dataset.v));
const on = (id, f) => { const b = document.getElementById(id); if (b) b.onclick = f; };

function renderNow(){
  const el = $('#v-now');
  // While a workout or the resting check runs, keep inputs stable: only the numbers change.
  const z = st.bpm ? zoneOf(st.bpm) : -1, zc = z >= 0 ? ZONES[z].col : 'var(--muted)', now = Date.now();
  const ds = dayStats(today()), r = restOf(today()), hrv = rmssd(), saved = store.get(K.dev, null), type = store.get(K.type, 'Workout');
  const h = new Date().getHours();
  el.innerHTML = `
  <h1>${h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'}</h1>
  <p class="sub">${new Date().toLocaleDateString('en-AU', {weekday: 'long', day: 'numeric', month: 'long'})}</p>

  ${!supported() ? `<div class="card"><p><b>Bluetooth isn't available in this browser.</b> Open Pulse in <b>Chrome</b> on your phone. Samsung Internet and iPhone browsers can't connect to the strap.</p></div>` : ''}

  <div class="tiles">
    <div class="tile"><span>Active</span><b>${Math.round(ds.act)}<small> min</small></b></div>
    <div class="tile"><span>Burned</span><b>${eVal(ds.kcal)}<small> ${eUnit()}</small></b></div>
    <div class="tile"><span>Resting</span><b>${r ? r.bpm : '--'}<small> bpm</small></b></div>
  </div>

  <div class="card" style="--zc:${zc}">
    <div class="ch"><h2>${esc(saved ? saved.name : 'Your Helio Strap')}</h2>
      <span class="pill ${st.status}">${STATUS_TXT[st.status]}${st.bat != null && st.status === 'on' ? ` · ${st.bat}%` : ''}</span></div>
    <div class="big">
      <span class="hrico${st.bpm ? ' beat' : ''}" style="animation-duration:${st.bpm ? (60 / st.bpm).toFixed(2) : 1}s">${HEART}</span>
      <b>${st.bpm || '--'}</b><span>bpm</span>
    </div>
    <p class="zone">${z >= 0 ? `<i style="background:${zc}"></i>${ZONES[z].n} · ${Math.round(st.bpm / maxHR() * 100)}% of max` : st.status === 'on' ? '<span class="muted">Waiting for a reading…</span>' : ''}</p>
    ${st.live.length > 1 ? spark(st.live, 300, 64, now - 180000, now) : ''}
    ${hrv != null ? `<p class="muted">HRV right now (RMSSD): <b style="color:var(--ink)">${hrv} ms</b></p>` : ''}
    <div style="margin-top:12px">${st.status === 'on' || st.status === 'lost' ? `<button class="btn" id="hrDisc">Disconnect</button>`
      : `<button class="btn primary hrbtn" id="hrConn" ${st.status === 'connecting' || !supported() ? 'disabled' : ''}>Connect strap</button>`}</div>
  </div>

  <div class="card">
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
      : `<p class="muted">${r ? `Today: <b style="color:var(--ink)">${r.bpm} bpm</b>${r.hrv ? ` · HRV <b style="color:var(--ink)">${r.hrv} ms</b>` : ''}` : 'Measure resting heart rate and HRV: sit still for one minute, ideally soon after waking.'}</p>
        <button class="btn" id="restGo" style="margin-top:10px" ${st.status === 'on' ? '' : 'disabled'}>${r ? 'Measure again' : 'Start 1-minute check'}</button>`}
  </div>`;
  on('hrConn', pick); on('hrDisc', disconnect);
  on('wkStart', startWorkout); on('wkPause', pauseWorkout); on('wkStop', stopWorkout);
  on('restGo', startRest); on('restX', () => { rest = null; draw(); });
  document.querySelectorAll('#wkType .chip').forEach(c => c.onclick = () => { store.set(K.type, c.dataset.t); draw(); });
}

function renderWorkouts(){
  const el = $('#v-workouts'), ss = sessions(), wa = weekActive(today()), goal = me().goal;
  const groups = {};
  ss.forEach(s => { const k = fromKey(s.day).toLocaleDateString('en-AU', {month: 'long', year: 'numeric'}); (groups[k] = groups[k] || []).push(s); });
  el.innerHTML = `<h1>Workouts</h1><p class="sub">${ss.length} saved</p>
  <div class="card ring">${ring(wa / goal, 'var(--hr)')}<div class="t"><b>${Math.round(wa)} / ${goal} min</b><span>Active minutes, last 7 days. ${wa >= goal ? 'Goal reached 🎉' : `${Math.round(goal - wa)} min to go`}</span></div></div>
  ${ss.length ? Object.entries(groups).map(([m, list]) => `<div class="card"><div class="ch"><h2>${m}</h2><span class="muted">${list.length}</span></div>
    ${list.map(s => `<button class="wrow" data-id="${esc(s.id)}"><span class="wico">${TYPE_ICON[s.type] || '💪'}</span><div class="ti"><b>${esc(s.type)}</b><span>${dateShort(s.start)} · ${dur(s.secs)}</span></div>
      <div class="r"><b>${eVal(s.kcal)} ${eUnit()}</b><span>avg ${s.avg} · max ${s.max}</span></div></button>`).join('')}</div>`).join('')
    : `<div class="card empty"><p>No workouts yet.</p><p style="margin-top:6px">Connect your strap on <b>Now</b> and tap Start.</p></div>`}`;
  el.querySelectorAll('.wrow').forEach(b => b.onclick = () => openSession(b.dataset.id));
}

function renderTrends(){
  const el = $('#v-trends'), n = trendDays, t = today();
  const days = []; for (let i = n - 1; i >= 0; i--){ const k = addDays(t, -i); days.push({k, ...dayStats(k), r: restOf(k)}); }
  const lbl = k => n === 7 ? fromKey(k).toLocaleDateString('en-AU', {weekday: 'narrow'}) : (fromKey(k).getDate() % 5 === 0 || k === t ? fromKey(k).getDate() : '');
  const bars = (key, col, fmt) => { const mx = Math.max(1, ...days.map(d => d[key]));
    return `<div class="bars">${days.map(d => `<div class="${d.k === t ? 'today' : ''}" title="${d.k}: ${fmt(d[key])}"><em style="height:${d[key] / mx * 100}%;--c:${col}"></em><span>${lbl(d.k)}</span></div>`).join('')}</div>`; };
  const tot = days.reduce((a, d) => ({act: a.act + d.act, kcal: a.kcal + d.kcal, n: a.n + d.n}), {act: 0, kcal: 0, n: 0});
  const rs = days.filter(d => d.r), hv = rs.filter(d => d.r.hrv);
  const zt = [0, 0, 0, 0, 0]; sessions().filter(s => s.day > addDays(t, -n)).forEach(s => s.zones.forEach((v, i) => zt[i] += v));
  const line = (key, unit) => { const pts = rs.filter(d => d.r[key] != null).map(d => [fromKey(d.k).getTime(), d.r[key]]);
    if (pts.length < 2) return `<p class="muted" style="margin-top:8px">Do the morning check on a few days to see a trend.</p>`;
    const vs = pts.map(p => p[1]);
    return spark(pts, 300, 70, fromKey(days[0].k).getTime(), fromKey(t).getTime()) + `<p class="muted">Average ${Math.round(vs.reduce((a, b) => a + b, 0) / vs.length)} ${unit} · lowest ${Math.min(...vs)} · highest ${Math.max(...vs)}</p>`; };
  el.innerHTML = `<h1>Trends</h1><p class="sub">How your heart and training are going</p>
  <div class="seg" id="trSeg" style="margin-bottom:14px"><button data-n="7" class="${n === 7 ? 'on' : ''}">7 days</button><button data-n="30" class="${n === 30 ? 'on' : ''}">30 days</button></div>
  <div class="tiles"><div class="tile"><span>Workouts</span><b>${tot.n}</b></div><div class="tile"><span>Active</span><b>${Math.round(tot.act)}<small> min</small></b></div><div class="tile"><span>Burned</span><b>${eVal(tot.kcal)}<small> ${eUnit()}</small></b></div></div>
  <div class="card"><div class="ch"><h2>Active minutes</h2><span class="muted">goal ${me().goal}/week</span></div>${bars('act', 'var(--hr)', v => Math.round(v) + ' min')}</div>
  <div class="card"><div class="ch"><h2>Energy burned</h2><span class="muted">${eUnit()}</span></div>${bars('kcal', '#ffae1f', v => eVal(v) + ' ' + eUnit())}</div>
  <div class="card"><div class="ch"><h2>Resting heart rate</h2><span class="muted">bpm</span></div>${line('bpm', 'bpm')}</div>
  <div class="card"><div class="ch"><h2>HRV</h2><span class="muted">RMSSD, ms</span></div>${hv.length ? line('hrv', 'ms') + '<p class="muted" style="font-size:13px;margin-top:6px">Higher than your usual usually means you\'re well recovered.</p>' : '<p class="muted" style="margin-top:8px">HRV comes from the morning check, if your strap sends beat-to-beat data.</p>'}</div>
  <div class="card"><div class="ch"><h2>Time in heart rate zones</h2></div>${zt.some(Boolean) ? zoneBars(zt) : '<p class="muted">No workouts in this period.</p>'}</div>`;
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
    <h2>Your data</h2>
    <p class="muted" style="margin-top:6px">Saved on this phone only. Back it up before you clear Chrome's data or change phones.</p>
    <button class="btn" id="meExport" style="margin-top:12px">Save a backup file</button>
    <button class="btn" id="meImport">Restore from a backup</button>
    <input type="file" id="meFile" accept="application/json,.json" class="hidden">
    <button class="btn" id="meWipe" style="color:#e5484d">Delete all workouts and checks</button>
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
    const data = {app: 'pulse', v: 1, at: new Date().toISOString(), me: me(), sessions: sessions(), rest: store.get(K.rest, {})};
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], {type: 'application/json'}));
    a.download = `pulse-backup-${today()}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  on('meImport', () => $('#meFile').click());
  $('#meFile').onchange = async e => {
    try{
      const d = JSON.parse(await e.target.files[0].text());
      if (d.app !== 'pulse' || !Array.isArray(d.sessions)) throw 0;
      const ids = new Set(sessions().map(s => s.id));
      store.set(K.sess, sessions().concat(d.sessions.filter(s => !ids.has(s.id))).sort((a, b) => b.start - a.start));
      store.set(K.rest, Object.assign({}, d.rest || {}, store.get(K.rest, {})));
      if (d.me) store.set(K.me, Object.assign({}, d.me, me()));
      toast('Backup restored'); renderMe();
    }catch(err){ toast('That isn\'t a Pulse backup file'); }
  };
  on('meWipe', () => sheet(`<h2>Delete everything?</h2><p class="muted">All workouts and morning checks on this phone will be deleted. Your details stay.</p>
    <button class="btn primary" id="wpYes" style="margin-top:14px;background:#e5484d">Delete all</button><button class="btn" id="wpNo">Cancel</button>`, s => {
    s.querySelector('#wpNo').onclick = close;
    s.querySelector('#wpYes').onclick = () => { localStorage.removeItem(K.sess); localStorage.removeItem(K.rest); close(); toast('Deleted'); };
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
render();
autoConnect();
})();
