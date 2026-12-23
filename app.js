// FlottaMaster Pro – app logic
// Sections: CONFIG · TEXT HELPERS · GENERAL HELPERS · NAVIGATION · KM WIDGET + PHOTOS · DRIVER WIZARD
//           · MANAGER ACCOUNT (login, sign-up, passwords) · MANAGER DASHBOARD · START

(() => {
  // ================= CONFIG =================
  // Project URL and publishable key (safe to be public). NEVER put the secret key here.
  const SUPABASE_URL = 'https://kanfizmtokmkejjejpsq.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_QdxHpi8K_LHcWWop7w6EBA_nN8CQwUU';
  // Where email links (confirm / reset password) send the user back to: this same page
  const SITE_URL = window.location.origin + window.location.pathname;
  // Private storage bucket for odometer photos (created by sql/06_photos.sql)
  const PHOTO_BUCKET = 'odometer-photos';

  // Read the address-bar hash BEFORE Supabase processes and clears it (email links put info there)
  const initialHash = window.location.hash || '';

  const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { flowType: 'implicit', detectSessionInUrl: true, persistSession: true }
  });

  // ================= TEXT HELPERS =================
  const T = window.FM_T;
  let lang = localStorage.getItem('fm_lang') || 'hu';
  const t = (k, vars = {}) => {
    let s = (T[lang] && T[lang][k]) ?? T.hu[k] ?? k;
    for (const [a, b] of Object.entries(vars)) s = s.split('{' + a + '}').join(b);
    return s;
  };

  // ================= GENERAL HELPERS =================
  const $ = id => document.getElementById(id);
  const show = (el, on = true) => (typeof el === 'string' ? $(el) : el).classList.toggle('hidden', !on);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtKm = v => (v === null || v === undefined || v === '') ? '–' : Number(v).toLocaleString(lang === 'hu' ? 'hu-HU' : 'en-GB');
  const fmtDT = v => v ? new Date(v).toLocaleString(lang === 'hu' ? 'hu-HU' : 'en-GB', { timeZone: 'Europe/Budapest' }) : '–';
  const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Budapest' });
  const addDays = (d, n) => { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
  const yn = b => b ? '✔' : '✘';

  function applyLang() {
    document.documentElement.lang = lang;
    document.querySelectorAll('[data-t]').forEach(el => { el.textContent = t(el.dataset.t); });
    $('btn-lang').textContent = lang === 'hu' ? 'EN' : 'HU';
    $('es-status').options[0].textContent = t('open'); $('es-status').options[1].textContent = t('closed');
  }

  // Turns any error (database code, Supabase Auth message, network) into a translated sentence
  function errText(err) {
    if (!err) return '';
    const m = String(err.message || err).trim();
    const code = err.code || '';
    if (T.hu['E_' + m]) return t('E_' + m);
    if (code === '23505') return t('E_DUPLICATE');
    if (code === 'email_not_confirmed' || /Email not confirmed/i.test(m)) return t('E_EMAIL_NOT_CONFIRMED');
    if (code === 'over_email_send_rate_limit' || /rate limit/i.test(m)) return t('E_RATE_LIMIT');
    if (code === 'user_already_exists' || /already registered/i.test(m)) return t('E_USER_EXISTS');
    if (code === 'weak_password' || /Password should be/i.test(m)) return t('E_PASSWORD_TOO_SHORT');
    if (/row-level security|new row violates/i.test(m)) return t('E_INVALID_PHOTO');
    if (/not authorized/i.test(m)) return t('E_EMAIL_NOT_AUTHORIZED');
    if (/Invalid login credentials/i.test(m)) return t('E_INVALID_LOGIN');
    if (/Failed to fetch|NetworkError/i.test(m)) return t('E_NETWORK');
    return t('E_GENERIC', { m: esc(m) });
  }
  function setErr(id, msg) { const el = $(id); el.textContent = msg || ''; show(el, !!msg); }
  let toastTimer;
  function toast(msg, ok = true) {
    const el = $('toast'); el.textContent = msg;
    el.className = 'fixed bottom-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-lg text-white text-sm shadow-lg no-print ' + (ok ? 'bg-emerald-600' : 'bg-red-600');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => show(el, false), 4000);
  }
  let modalYes = null;
  function modal(title, html, onYes, yesOnly = false) {
    $('modal-title').textContent = title; $('modal-body').innerHTML = html; modalYes = onYes;
    show('modal-no', !yesOnly); show('modal', true);
  }
  $('modal-no').addEventListener('click', () => show('modal', false));
  $('modal-yes').addEventListener('click', async () => {
    const f = modalYes; $('modal-yes').disabled = true;
    try { if (f) { const keep = await f(); if (keep === false) return; } modalYes = null; show('modal', false); }
    finally { $('modal-yes').disabled = false; }
  });
  async function busy(btn, fn) { btn.disabled = true; try { await fn(); } finally { btn.disabled = false; } }
  function expiryState(d) {
    if (!d) return null; const days = Math.round((new Date(d) - new Date(today())) / 86400000);
    if (days < 0) return 'expired'; if (days <= 30) return 'soon'; return null;
  }
  function expiryCell(d) {
    const s = expiryState(d); if (!d) return '–';
    if (s === 'expired') return `<span class="text-red-600 font-bold">${esc(d)} (${t('expired')})</span>`;
    if (s === 'soon') return `<span class="text-amber-600 font-semibold">${esc(d)} (${t('expires_soon')})</span>`;
    return esc(d);
  }
  const clearAddressHash = () => { if (window.location.hash) history.replaceState(null, '', window.location.pathname + window.location.search); };

  // ================= NAVIGATION =================
  function goto(view) { ['v-role', 'v-driver', 'v-admin'].forEach(v => show(v, v === view)); show('btn-home', view !== 'v-role'); }
  $('btn-home').addEventListener('click', () => { stopCams(); goto('v-role'); });
  $('btn-lang').addEventListener('click', () => {
    lang = lang === 'hu' ? 'en' : 'hu'; localStorage.setItem('fm_lang', lang); applyLang();
    if (!$('v-driver').classList.contains('hidden') && !$('d-wiz').classList.contains('hidden')) renderWizard();
    if (dState) renderDriverHistory();
    if (!$('v-admin').classList.contains('hidden') && company) renderAdmin();
  });
  $('go-driver').addEventListener('click', () => { goto('v-driver'); initDriver(); });
  $('go-admin').addEventListener('click', () => { goto('v-admin'); initAdmin(); });

  // ================= KM WIDGET (camera + photo + OCR) =================
  const kmWidgets = {};
  let streams = [];
  function stopCams() { streams.forEach(s => s.getTracks().forEach(tr => tr.stop())); streams = []; document.querySelectorAll('.km-live').forEach(e => show(e, false)); }
  document.querySelectorAll('[data-km]').forEach(host => {
    host.appendChild($('km-tpl').content.cloneNode(true));
    const w = { input: host.querySelector('.km-val'), status: host.querySelector('.km-status'), live: host.querySelector('.km-live'),
      video: host.querySelector('.km-video'), img: host.querySelector('.km-img'), label: host.querySelector('.km-label'), hint: host.querySelector('.km-hint') };
    kmWidgets[host.dataset.km] = w;
    host.querySelector('.km-cam').addEventListener('click', async () => {
      try {
        stopCams();
        const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        streams.push(s); w.video.srcObject = s; show(w.live, true);
      } catch (e) { w.status.textContent = t('camera_error'); }
    });
    host.querySelector('.km-stop').addEventListener('click', stopCams);
    host.querySelector('.km-shot').addEventListener('click', () => {
      const c = document.createElement('canvas'); c.width = w.video.videoWidth; c.height = w.video.videoHeight;
      if (!c.width) return; c.getContext('2d').drawImage(w.video, 0, 0); stopCams(); runOcr(c.toDataURL('image/jpeg', .9), w);
    });
    host.querySelector('.km-file').addEventListener('change', e => {
      const f = e.target.files && e.target.files[0]; if (!f) return;
      const r = new FileReader(); r.onload = ev => runOcr(ev.target.result, w); r.readAsDataURL(f); e.target.value = '';
    });
    w.input.addEventListener('input', updateCalc);
  });

  // Shrinks a photo to max 1280 px and JPEG quality 0.7 (about 100–300 KB) before upload
  function compressImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const s = Math.min(1, 1280 / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        c.toBlob(b => b ? resolve(b) : reject(new Error('INVALID_PHOTO')), 'image/jpeg', 0.7);
      };
      img.onerror = () => reject(new Error('INVALID_PHOTO'));
      img.src = src;
    });
  }

  // Shows the photo, keeps it for upload (evidence) and tries to read the km number from it
  async function runOcr(src, w) {
    w.img.src = src; show(w.img, true);
    wiz.photoSrc = src; wiz.photoBlob = null;
    compressImage(src).then(b => { if (wiz.photoSrc === src) wiz.photoBlob = b; }).catch(() => {});
    setErr('err-4', '');
    w.status.textContent = t('ocr_running');
    if (!window.Tesseract) { w.status.textContent = t('ocr_none'); return; }
    try {
      const r = await Tesseract.recognize(src, 'eng');
      const nums = ((r.data && r.data.text) || '').match(/[0-9][0-9\s.,]{2,8}[0-9]/g) || [];
      const c = nums.map(m => Number(m.replace(/[^0-9]/g, ''))).filter(n => n >= 100 && n <= 9999999).sort((a, b) => b - a);
      if (c.length) { w.input.value = c[0]; w.status.textContent = t('ocr_found', { v: fmtKm(c[0]) }); updateCalc(); }
      else w.status.textContent = t('ocr_none');
    } catch (e) { w.status.textContent = t('ocr_none'); }
  }

  // ================= DRIVER WIZARD =================
  let driverCode = localStorage.getItem('fm_code') || '';
  let driverToken = localStorage.getItem('fm_token') || '';
  let driverList = [];
  let dState = null;
  const wiz = { step: 1, mode: 'start', driverId: '', vehicleId: '', km: null, photoSrc: null, photoBlob: null };
  const km = () => kmWidgets.main;
  const resetPhoto = () => { wiz.photoSrc = null; wiz.photoBlob = null; };

  function initDriver() {
    if (driverToken) { show('d-code', false); show('d-wiz', true); loadDriverState(3); return; }
    show('d-hist', false); dState = null;
    if (driverCode) { $('in-code').value = driverCode; loadDriverList(); }
    else { show('d-code', true); show('d-wiz', false); }
  }
  async function loadDriverList() {
    const { data, error } = await sb.rpc('driver_list', { p_join_code: driverCode });
    if (error) { setErr('err-code', errText(error)); show('d-code', true); show('d-wiz', false); return; }
    if (!data || !data.length) { setErr('err-code', t('E_UNKNOWN_CODE')); show('d-code', true); show('d-wiz', false); return; }
    driverList = data; setErr('err-code', '');
    show('d-code', false); show('d-wiz', true);
    Object.assign(wiz, { mode: 'start', driverId: '', vehicleId: '', km: null }); resetPhoto();
    goStep(1);
  }
  $('btn-code').addEventListener('click', e => busy(e.target, async () => {
    driverCode = $('in-code').value.trim().toUpperCase(); if (!driverCode) return;
    localStorage.setItem('fm_code', driverCode); await loadDriverList();
  }));
  $('in-code').addEventListener('keydown', e => { if (e.key === 'Enter') $('btn-code').click(); });
  $('btn-change-code').addEventListener('click', () => { localStorage.removeItem('fm_code'); driverCode = ''; $('in-code').value = ''; show('d-wiz', false); show('d-code', true); });

  function goStep(n) {
    wiz.step = n;
    ['1', '2', '3', '4', '5'].forEach(i => setErr('err-' + i, ''));
    if (n === 1) {
      $('in-driver').innerHTML = `<option value="">${t('choose')}</option>` + driverList.map(d => `<option value="${d.id}">${esc(d.name)}${d.has_open_shift ? ' •' : ''}</option>`).join('');
      $('in-driver').value = wiz.driverId || '';
    }
    if (n === 2) { $('in-pin').value = ''; setTimeout(() => $('in-pin').focus(), 50); }
    if (n === 4) prepStep4();
    if (n === 5) prepStep5();
    renderWizard();
  }
  function renderWizard() {
    const close = wiz.mode === 'close';
    const badge = $('wiz-badge');
    badge.textContent = t(close ? 'badge_close' : 'badge_start');
    badge.className = 'text-xs font-extrabold uppercase tracking-wider px-2.5 py-1 rounded-full border ' + (close ? 'bg-amber-50 text-amber-800 border-amber-200' : 'bg-blue-50 text-blue-700 border-blue-200');
    $('wiz-counter').textContent = t('step_counter', { n: wiz.step });
    document.querySelectorAll('#wiz-pills .pill').forEach(p => {
      const i = Number(p.dataset.step);
      p.textContent = (i === 5 && close) ? t('p5_close') : t('p' + i);
      p.className = 'pill ' + (i === wiz.step ? 'pill-active' : i < wiz.step ? 'pill-done' : 'pill-pending');
    });
    document.querySelectorAll('[data-panel]').forEach(p => show(p, Number(p.dataset.panel) === wiz.step));
    show('wiz-driverbar', !!dState);
    if (dState) $('d-name').textContent = dState.driver.name;
    const drv = driverList.find(d => d.id === wiz.driverId);
    $('s2-title').textContent = t('s2_title', { name: drv ? drv.name : '' });
    if (wiz.step === 3) renderStep3();
    if (wiz.step === 4) renderStep4Text();
    if (wiz.step === 5) renderStep5Text();
  }
  $('wiz-pills').addEventListener('click', e => {
    const p = e.target.closest('.pill'); if (!p) return;
    const n = Number(p.dataset.step);
    if (n >= wiz.step) return;                 // only go back to completed steps
    if (dState && n < 3) return;               // already logged in: name/PIN are done
    goStep(n);
  });
  document.querySelectorAll('[data-back]').forEach(b => b.addEventListener('click', () => { stopCams(); goStep(Number(b.dataset.back)); }));

  // step 1
  $('btn-s1').addEventListener('click', () => {
    const id = $('in-driver').value; if (!id) return setErr('err-1', t('err_choose_name'));
    wiz.driverId = id; goStep(2);
  });
  // step 2
  $('btn-s2').addEventListener('click', e => busy(e.target, async () => {
    const pin = $('in-pin').value.trim();
    if (!/^\d{4}$/.test(pin)) return setErr('err-2', t('err_pin_format'));
    const { data, error } = await sb.rpc('driver_login', { p_join_code: driverCode, p_driver_id: wiz.driverId, p_pin: pin });
    if (error) return setErr('err-2', errText(error));
    if (!data.ok) return setErr('err-2', errText({ message: data.error }));
    driverToken = data.token; localStorage.setItem('fm_token', driverToken);
    await loadDriverState(3);
  }));
  $('in-pin').addEventListener('keydown', e => { if (e.key === 'Enter') $('btn-s2').click(); });

  $('btn-logout').addEventListener('click', async () => {
    stopCams(); const tok = driverToken; driverToken = ''; localStorage.removeItem('fm_token'); dState = null; resetPhoto();
    if (tok) await sb.rpc('driver_logout', { p_token: tok });
    initDriver();
  });

  async function loadDriverState(gotoStep) {
    const { data, error } = await sb.rpc('driver_state', { p_token: driverToken });
    if (error) {
      if (/SESSION_EXPIRED/.test(error.message)) { driverToken = ''; localStorage.removeItem('fm_token'); dState = null; toast(errText(error), false); initDriver(); return; }
      toast(errText(error), false); return;
    }
    dState = data;
    wiz.driverId = data.driver.id;
    wiz.mode = data.open_shift ? 'close' : 'start';
    wiz.vehicleId = data.open_shift ? data.open_shift.vehicle_id : '';
    wiz.km = null; resetPhoto();
    show('d-code', false); show('d-wiz', true); show('d-hist', true);
    renderDriverHistory();
    if (gotoStep) goStep(gotoStep);
  }
  function renderDriverHistory() {
    const h = (dState && dState.history) || [];
    $('d-history').innerHTML = h.length ? h.map(r => `<tr><td>${esc(r.date)}</td><td>${esc(r.plate || '–')}</td><td class="mono">${fmtKm(r.start_km)}</td><td class="mono">${fmtKm(r.end_km)}</td><td class="mono">${r.status === 'closed' ? fmtKm(r.distance) : '–'}</td><td>${t(r.status)}</td></tr>`).join('')
      : `<tr><td colspan="6" class="text-slate-500">${t('no_entries')}</td></tr>`;
  }

  // step 3
  function renderStep3() {
    const close = wiz.mode === 'close';
    $('s3-title').textContent = t(close ? 's3_title_close' : 's3_title_start');
    show('s3-start', !close); show('s3-close', close);
    if (close) {
      const os = dState.open_shift;
      $('s3-close-plate').textContent = os.plate || '–';
      $('s3-close-details').textContent = t('s3_close_details', { model: os.model || '', km: fmtKm(os.start_km), date: os.date });
    } else {
      const vs = dState.available_vehicles || [];
      const cur = wiz.vehicleId;
      $('in-vehicle').innerHTML = vs.length
        ? `<option value="">${t('choose')}</option>` + vs.map(v => `<option value="${v.id}">${esc(v.plate)} – ${esc(v.model)}</option>`).join('')
        : `<option value="">${t('no_free_vehicle')}</option>`;
      $('in-vehicle').value = vs.some(v => v.id === cur) ? cur : '';
      renderVehInfo();
    }
  }
  function curVehicle() { return (dState.available_vehicles || []).find(x => x.id === wiz.vehicleId); }
  function renderVehInfo() {
    const v = (dState.available_vehicles || []).find(x => x.id === $('in-vehicle').value);
    if (!v) { show('veh-info', false); return; }
    $('veh-info').innerHTML = `${t('fuel_card')}: <b>${esc(v.fuel_card || '–')}</b> · ${t('permits')}: <b>${esc(v.permits || '–')}</b><br>${t('suggested_km', { v: fmtKm(v.suggested_km) })}`;
    show('veh-info', true);
  }
  $('in-vehicle').addEventListener('change', () => { if ($('in-vehicle').value !== wiz.vehicleId) { wiz.km = null; resetPhoto(); } renderVehInfo(); });
  $('btn-s3').addEventListener('click', () => {
    if (wiz.mode === 'start') {
      const id = $('in-vehicle').value; if (!id) return setErr('err-3', t('err_choose_vehicle'));
      if (id !== wiz.vehicleId) { wiz.km = null; resetPhoto(); }
      wiz.vehicleId = id;
    }
    goStep(4);
  });

  // step 4 (photo required)
  function prepStep4() {
    const w = km(); w.status.textContent = '';
    if (wiz.photoSrc) { w.img.src = wiz.photoSrc; show(w.img, true); }
    else { show(w.img, false); w.img.removeAttribute('src'); }
    if (wiz.mode === 'close') {
      w.input.min = dState.open_shift.start_km;
      w.input.value = wiz.km !== null ? wiz.km : '';
    } else {
      const v = curVehicle(); w.input.min = 0;
      w.input.value = wiz.km !== null ? wiz.km : (v ? v.suggested_km : '');
    }
  }
  function renderStep4Text() {
    const close = wiz.mode === 'close', w = km();
    const plate = close ? dState.open_shift.plate : (curVehicle() || {}).plate;
    $('s4-plate').textContent = plate || '–';
    $('s4-title').textContent = t(close ? 's4_title_close' : 's4_title_start');
    w.label.textContent = t(close ? 'km_label_close' : 'km_label_start');
    w.hint.textContent = close ? t('km_hint_close', { km: fmtKm(dState.open_shift.start_km) }) : t('km_hint_start');
    $('calc-label').textContent = t(close ? 'calc_close' : 'calc_start');
    $('calc-sub').textContent = close ? t('calc_close_sub', { km: fmtKm(dState.open_shift.start_km) }) : t('calc_start_sub');
    updateCalc();
  }
  function updateCalc() {
    if (!dState || wiz.step !== 4) return;
    const raw = km().input.value, n = Number(raw);
    if (wiz.mode === 'close') {
      const s = dState.open_shift.start_km;
      $('calc-val').textContent = (raw !== '' && n >= s) ? '+' + fmtKm(n - s) + ' km' : '0 km';
    } else {
      const v = curVehicle(); $('calc-val').textContent = v ? fmtKm(v.suggested_km) : '–';
    }
  }
  $('btn-s4').addEventListener('click', () => {
    if (!wiz.photoSrc) return setErr('err-4', t('photo_required'));
    const raw = km().input.value, n = Number(raw);
    if (raw === '' || !Number.isInteger(n) || n < 0) return setErr('err-4', t('err_km'));
    if (wiz.mode === 'close' && n < dState.open_shift.start_km) return setErr('err-4', t('E_END_KM_LOWER_THAN_START'));
    stopCams(); wiz.km = n; goStep(5);
  });

  // step 5
  function prepStep5() { $('chk-card').checked = false; $('chk-permits').checked = false; $('in-note').value = wiz.mode === 'close' ? (dState.open_shift.note || '') : ''; }
  function renderStep5Text() {
    const close = wiz.mode === 'close';
    const os = dState.open_shift, v = curVehicle();
    const cardTxt = close ? os.fuel_card : (v && v.fuel_card), permTxt = close ? os.permits : (v && v.permits);
    $('s5-title').textContent = t(close ? 's5_title_close' : 's5_title_start');
    $('chk-card-label').textContent = t(close ? 'card_returned' : 'card_taken');
    $('chk-permits-label').textContent = t(close ? 'permits_returned' : 'permits_taken');
    $('chk-card-desc').textContent = cardTxt || '–';
    $('chk-permits-desc').textContent = permTxt || '–';
    $('btn-s5').textContent = t(close ? 'close_shift' : 'start_shift');
    const cell = (l, val, cls = '') => `<div><span class="text-slate-500 block">${l}</span><strong class="${cls}">${val}</strong></div>`;
    $('s5-summary').innerHTML = close
      ? cell(t('sum_driver'), esc(dState.driver.name)) + cell(t('sum_end_km'), `${esc(os.plate || '–')} • ${fmtKm(wiz.km)}`, 'mono') + cell(t('sum_dist'), '+' + fmtKm(wiz.km - os.start_km) + ' km', 'mono text-emerald-700')
      : cell(t('sum_driver'), esc(dState.driver.name)) + cell(t('sum_vehicle'), v ? `${esc(v.plate)} (${esc(v.model)})` : '–', 'mono') + cell(t('sum_start_km'), fmtKm(wiz.km), 'mono text-blue-700');
  }

  // Uploads the odometer photo with a one-time ticket; returns the file path or throws
  async function uploadPhoto() {
    if (!wiz.photoSrc) throw new Error('PHOTO_REQUIRED');
    const blob = wiz.photoBlob || await compressImage(wiz.photoSrc);
    const tk = await sb.rpc('driver_photo_ticket', { p_token: driverToken });
    if (tk.error) throw tk.error;
    const up = await sb.storage.from(PHOTO_BUCKET).upload(tk.data, blob, { contentType: 'image/jpeg', upsert: false });
    if (up.error) throw up.error;
    return tk.data;
  }

  $('btn-s5').addEventListener('click', e => busy(e.target, async () => {
    if (!$('chk-card').checked || !$('chk-permits').checked) return setErr('err-5', t('err_checks'));
    setErr('err-5', ''); toast(t('photo_uploading'));
    let path;
    try { path = await uploadPhoto(); } catch (err) { return setErr('err-5', errText(err)); }
    if (wiz.mode === 'start') {
      const { error } = await sb.rpc('driver_start_shift_v2', { p_token: driverToken, p_vehicle_id: wiz.vehicleId, p_start_km: wiz.km, p_photo_path: path, p_note: $('in-note').value });
      if (error) return setErr('err-5', errText(error));
      toast(t('shift_started'));
    } else {
      const { data, error } = await sb.rpc('driver_close_shift_v2', { p_token: driverToken, p_end_km: wiz.km, p_photo_path: path, p_note: $('in-note').value });
      if (error) return setErr('err-5', errText(error));
      toast(t('shift_closed', { v: fmtKm(data.distance) }));
    }
    await loadDriverState(3);
  }));

  // ================= MANAGER ACCOUNT (login, sign-up, passwords) =================
  let company = null, drivers = [], vehicles = [], shifts = [], changes = [], tab = 'log';
  let recoveryMode = false;   // true after opening a "reset password" email link

  // Shows exactly one of the manager panels: login, signup, forgot, reset, newco, main
  function showAdminPanel(name) {
    document.querySelectorAll('[data-apanel]').forEach(p => show(p, p.dataset.apanel === name));
    ['err-admin', 'err-signup', 'err-forgot', 'err-reset', 'err-newco'].forEach(id => setErr(id, ''));
    if (name === 'reset') { $('rp-pass').value = ''; $('rp-pass2').value = ''; }
  }
  document.querySelectorAll('[data-goto-panel]').forEach(b => b.addEventListener('click', () => {
    show('msg-signup', false); show('msg-forgot', false);
    if (b.dataset.gotoPanel === 'forgot' && $('in-email').value) $('fp-email').value = $('in-email').value;
    showAdminPanel(b.dataset.gotoPanel);
  }));

  async function initAdmin() {
    if (recoveryMode) { showAdminPanel('reset'); return; }
    const { data } = await sb.auth.getSession();
    if (!data.session) { showAdminPanel('login'); return; }
    const { data: cos, error } = await sb.from('companies').select('*').order('created_at').limit(1);
    if (error) { toast(errText(error), false); return; }
    if (!cos.length) {
      const meta = data.session.user.user_metadata || {};
      if (!$('in-coname').value && meta.company_name) $('in-coname').value = meta.company_name;
      showAdminPanel('newco'); return;
    }
    company = cos[0]; showAdminPanel('main');
    if (!$('f-from').value) { $('f-from').value = addDays(today(), -30); $('f-to').value = today(); }
    await loadAdminData();
  }

  // log in
  $('btn-admin-login').addEventListener('click', e => busy(e.target, async () => {
    const { error } = await sb.auth.signInWithPassword({ email: $('in-email').value.trim(), password: $('in-pass').value });
    if (error) return setErr('err-admin', errText(error));
    $('in-pass').value = ''; await initAdmin();
  }));
  $('in-pass').addEventListener('keydown', e => { if (e.key === 'Enter') $('btn-admin-login').click(); });
  document.querySelectorAll('[data-action="admin-logout"]').forEach(b => b.addEventListener('click', async () => {
    await sb.auth.signOut(); company = null; recoveryMode = false; $('in-coname').value = ''; initAdmin();
  }));

  function checkNewPassword(p1, p2) {
    if (p1.length < 8) return t('E_PASSWORD_TOO_SHORT');
    if (p1 !== p2) return t('E_PASSWORDS_DONT_MATCH');
    return '';
  }

  // sign up (new company owner)
  $('btn-signup').addEventListener('click', e => busy(e.target, async () => {
    show('msg-signup', false);
    const coName = $('su-company').value.trim(), email = $('su-email').value.trim();
    if (!coName || !email) return setErr('err-signup', t('required'));
    const pwErr = checkNewPassword($('su-pass').value, $('su-pass2').value);
    if (pwErr) return setErr('err-signup', pwErr);
    const { data, error } = await sb.auth.signUp({
      email, password: $('su-pass').value,
      options: { emailRedirectTo: SITE_URL, data: { company_name: coName } }
    });
    if (error) return setErr('err-signup', errText(error));
    setErr('err-signup', ''); $('su-pass').value = ''; $('su-pass2').value = '';
    if (data.session) {
      // Email confirmation is switched off: the user is logged in immediately → create the company now
      const r = await sb.rpc('create_company', { p_name: coName });
      if (r.error) { toast(errText(r.error), false); await initAdmin(); return; }
      await initAdmin();
      if (company) toast(t('company_created', { code: company.join_code }));
    } else {
      // Email confirmation is on: the user must click the link in the email first
      $('msg-signup').textContent = t('signup_check_email', { email });
      show('msg-signup', true);
    }
  }));

  // forgot password → send email with reset link
  $('btn-forgot').addEventListener('click', e => busy(e.target, async () => {
    show('msg-forgot', false);
    const email = $('fp-email').value.trim();
    if (!email) return setErr('err-forgot', t('required'));
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: SITE_URL });
    if (error) return setErr('err-forgot', errText(error));
    setErr('err-forgot', ''); $('msg-forgot').textContent = t('forgot_sent'); show('msg-forgot', true);
  }));

  // set a new password (from the reset link, or "Change password" in the dashboard)
  $('btn-reset').addEventListener('click', e => busy(e.target, async () => {
    const pwErr = checkNewPassword($('rp-pass').value, $('rp-pass2').value);
    if (pwErr) return setErr('err-reset', pwErr);
    const { error } = await sb.auth.updateUser({ password: $('rp-pass').value });
    if (error) return setErr('err-reset', errText(error));
    recoveryMode = false; clearAddressHash();
    toast(t('password_changed')); await initAdmin();
  }));
  $('btn-reset-cancel').addEventListener('click', () => { recoveryMode = false; clearAddressHash(); initAdmin(); });

  // create company (first login after sign-up)
  $('btn-create-co').addEventListener('click', e => busy(e.target, async () => {
    const { error } = await sb.rpc('create_company', { p_name: $('in-coname').value });
    if (error) return setErr('err-newco', errText(error));
    await initAdmin();
    if (company) toast(t('company_created', { code: company.join_code }));
  }));

  // Supabase tells us when a "reset password" link was opened
  sb.auth.onAuthStateChange(event => {
    if (event === 'PASSWORD_RECOVERY') { recoveryMode = true; goto('v-admin'); showAdminPanel('reset'); }
  });

  // ================= MANAGER DASHBOARD =================
  async function loadAdminData() {
    const [d, v] = await Promise.all([
      sb.from('drivers').select('id,name,phone,license,gki_expiry,active').eq('company_id', company.id).order('name'),
      sb.from('vehicles').select('*').eq('company_id', company.id).order('plate')
    ]);
    if (d.error || v.error) { toast(errText(d.error || v.error), false); return; }
    drivers = d.data; vehicles = v.data;
    await Promise.all([loadShifts(false), loadChanges(false)]);
    renderAdmin();
  }
  async function loadShifts(render = true) {
    let q = sb.from('shifts').select('*, drivers(name), vehicles(plate)').eq('company_id', company.id)
      .order('date', { ascending: false }).order('created_at', { ascending: false });
    if ($('f-from').value) q = q.gte('date', $('f-from').value);
    if ($('f-to').value) q = q.lte('date', $('f-to').value);
    if ($('f-driver').value) q = q.eq('driver_id', $('f-driver').value);
    if ($('f-vehicle').value) q = q.eq('vehicle_id', $('f-vehicle').value);
    const { data, error } = await q;
    if (error) { toast(errText(error), false); return; }
    shifts = data; if (render) renderAdmin();
  }
  async function loadChanges(render = true) {
    const { data, error } = await sb.from('shift_changes').select('*').eq('company_id', company.id).order('changed_at', { ascending: false }).limit(200);
    if (error) { changes = []; console.warn('shift_changes:', error.message); return; }
    changes = data; if (render) renderAdmin();
  }
  function fillSelect(sel, list, labelFn, firstLabel) {
    const cur = sel.value;
    sel.innerHTML = (firstLabel !== null ? `<option value="">${firstLabel}</option>` : '') + list.map(x => `<option value="${x.id}">${esc(labelFn(x))}</option>`).join('');
    sel.value = cur;
  }
  ['f-from', 'f-to', 'f-driver', 'f-vehicle'].forEach(id => $(id).addEventListener('change', () => loadShifts()));
  document.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => { tab = b.dataset.tab; renderAdmin(); }));

  const driverName = id => { const d = drivers.find(x => x.id === id); return d ? d.name : '–'; };
  const vehiclePlate = id => { const v = vehicles.find(x => x.id === id); return v ? v.plate : '–'; };

  function renderAdmin() {
    if (!company) return;
    fillSelect($('f-driver'), drivers, d => d.name, t('all'));
    fillSelect($('f-vehicle'), vehicles, v => v.plate, t('all'));
    $('a-coname').textContent = company.name; $('a-cocode').textContent = company.join_code;
    document.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('tab-on', b.dataset.tab === tab));
    show('t-log', tab === 'log'); show('t-drivers', tab === 'drivers'); show('t-vehicles', tab === 'vehicles'); show('t-changes', tab === 'changes');

    // expiry warnings
    const al = [];
    drivers.filter(d => d.active).forEach(d => { if (expiryState(d.gki_expiry)) al.push(`${esc(d.name)} – ${t('gki_expiry')}: ${expiryCell(d.gki_expiry)}`); });
    vehicles.filter(v => v.active).forEach(v => {
      [['mot_expiry', v.mot_expiry], ['permit_expiry', v.permit_expiry]].forEach(([k, d]) => { if (expiryState(d)) al.push(`${esc(v.plate)} – ${t(k)}: ${expiryCell(d)}`); });
    });
    $('a-alerts').innerHTML = al.length ? `<div class="card border-amber-300 bg-amber-50"><b>${t('alert_title')}</b><ul class="list-disc ml-5 text-sm mt-1">${al.map(a => `<li>${a}</li>`).join('')}</ul></div>` : '';

    // logbook
    const total = shifts.filter(s => s.status === 'closed').reduce((a, s) => a + (s.distance || 0), 0);
    $('log-sum').textContent = t('log_sum', { n: shifts.length, km: fmtKm(total) });
    $('log-body').innerHTML = shifts.length ? shifts.map(s => `<tr>
      <td class="whitespace-nowrap">${esc(s.date)}</td><td>${esc(s.drivers ? s.drivers.name : '–')}</td><td class="mono">${esc(s.vehicles ? s.vehicles.plate : '–')}</td>
      <td class="mono">${fmtKm(s.start_km)}</td><td class="mono">${fmtKm(s.end_km)}</td><td class="mono">${s.status === 'closed' ? fmtKm(s.distance) : '–'}</td>
      <td>${yn(s.card_taken)}/${yn(s.card_returned)}</td><td>${yn(s.permits_taken)}/${yn(s.permits_returned)}</td>
      <td>${s.status === 'open' ? `<span class="text-amber-600 font-semibold">${t('open')}</span>` : t('closed')}${s.edited_at ? ` <span class="text-xs text-purple-700">✎ ${t('edited')}</span>` : ''}</td>
      <td>${esc(s.note || '')}</td>
      <td class="whitespace-nowrap no-print">
        ${(s.start_photo || s.end_photo) ? `<button type="button" class="text-emerald-700 underline mr-2" data-photos="${s.id}">📷 ${t('photos')}</button>` : ''}
        <button type="button" class="text-blue-600 underline mr-2" data-edit-shift="${s.id}">${t('edit')}</button>
        ${s.edited_at ? `<button type="button" class="text-purple-700 underline mr-2" data-hist-shift="${s.id}">${t('history')}</button>` : ''}
        <button type="button" class="text-red-600 underline" data-del-shift="${s.id}">${t('delete')}</button></td></tr>`).join('')
      : `<tr><td colspan="11" class="text-slate-500">${t('no_entries')}</td></tr>`;

    // print header
    $('pr-co').textContent = company.name;
    $('pr-meta').textContent = t('print_meta', {
      from: $('f-from').value || '…', to: $('f-to').value || '…',
      driver: $('f-driver').value ? driverName($('f-driver').value) : t('all'),
      vehicle: $('f-vehicle').value ? vehiclePlate($('f-vehicle').value) : t('all')
    }) + ' • ' + $('log-sum').textContent;
    $('pr-date').textContent = t('printed_at', { d: fmtDT(new Date()) });

    // drivers
    $('drv-body').innerHTML = drivers.map(d => `<tr class="${d.active ? '' : 'text-slate-400'}">
      <td>${esc(d.name)}</td><td>${esc(d.phone || '–')}</td><td>${esc(d.license || '–')}</td><td>${expiryCell(d.gki_expiry)}</td>
      <td>${d.active ? t('active') : t('inactive')}</td>
      <td class="whitespace-nowrap"><button type="button" class="text-blue-600 underline mr-2" data-new-pin="${d.id}">${t('new_pin')}</button>
        <button type="button" class="underline" data-toggle-driver="${d.id}">${d.active ? t('deactivate') : t('activate')}</button></td></tr>`).join('');

    // vehicles
    $('veh-body').innerHTML = vehicles.map(v => `<tr class="${v.active ? '' : 'text-slate-400'}">
      <td class="font-semibold">${esc(v.plate)}</td><td>${esc(v.type)} – ${esc(v.model)}</td><td class="mono">${fmtKm(v.odometer)}</td><td>${esc(v.fuel_card || '–')}</td>
      <td>${expiryCell(v.mot_expiry)}</td><td>${expiryCell(v.permit_expiry)}</td><td>${v.active ? t('active') : t('inactive')}</td>
      <td class="whitespace-nowrap"><button type="button" class="text-blue-600 underline mr-2" data-edit-vehicle="${v.id}">${t('edit')}</button>
        <button type="button" class="underline" data-toggle-vehicle="${v.id}">${v.active ? t('deactivate') : t('activate')}</button></td></tr>`).join('');

    // change log
    $('chg-body').innerHTML = changes.length ? changes.map(changeRow).join('') : `<tr><td colspan="6" class="text-slate-500">${t('no_changes')}</td></tr>`;
  }

  // describe what changed between old and new
  const DIFF_FIELDS = [['date', 'date'], ['driver_id', 'driver'], ['vehicle_id', 'vehicle'], ['start_km', 'start_km'], ['end_km', 'end_km'], ['status', 'status'],
    ['card_taken', 'card_taken_short'], ['permits_taken', 'permits_taken_short'], ['card_returned', 'card_returned_short'], ['permits_returned', 'permits_returned_short'], ['note', 'note']];
  function fmtVal(k, v) {
    if (v === null || v === undefined || v === '') return '–';
    if (k === 'driver_id') return driverName(v);
    if (k === 'vehicle_id') return vehiclePlate(v);
    if (k === 'start_km' || k === 'end_km') return fmtKm(v);
    if (k === 'status') return t(v);
    if (typeof v === 'boolean') return t(v ? 'yes' : 'no');
    return String(v);
  }
  function diffList(c) {
    if (c.action === 'delete' || !c.new_data) return '';
    return DIFF_FIELDS.filter(([k]) => JSON.stringify(c.old_data[k]) !== JSON.stringify(c.new_data[k]))
      .map(([k, l]) => `<div><b>${esc(t(l))}:</b> ${esc(fmtVal(k, c.old_data[k]))} → ${esc(fmtVal(k, c.new_data[k]))}</div>`).join('');
  }
  function changeRow(c) {
    const o = c.old_data || {};
    const entry = `${esc(o.date || '')} • ${esc(fmtVal('driver_id', o.driver_id))} • ${esc(fmtVal('vehicle_id', o.vehicle_id))} • ${fmtKm(o.start_km)}–${fmtKm(o.end_km)}`;
    return `<tr><td class="whitespace-nowrap">${fmtDT(c.changed_at)}</td><td>${esc(c.changed_by_email || '–')}</td>
      <td>${c.action === 'delete' ? `<span class="text-red-600 font-semibold">${t('act_delete')}</span>` : t('act_update')}</td>
      <td class="text-xs">${entry}</td><td class="text-xs">${diffList(c)}</td><td>${esc(c.reason || '–')}</td></tr>`;
  }

  // Shows the start and end odometer photos of a shift (temporary private links, valid 1 hour)
  async function showShiftPhotos(s) {
    const items = [['start_photo', s.start_photo, s.start_km], ['end_photo', s.end_photo, s.end_km]];
    const parts = await Promise.all(items.map(async ([label, path, kmVal]) => {
      const head = `<b>${t(label)}</b> – ${fmtKm(kmVal)} km`;
      if (!path) return `<div>${head}: ${t('no_photo')}</div>`;
      const { data, error } = await sb.storage.from(PHOTO_BUCKET).createSignedUrl(path, 3600);
      if (error) return `<div>${head}: ${esc(errText(error))}</div>`;
      return `<div>${head}<br><a href="${data.signedUrl}" target="_blank" rel="noopener"><img src="${data.signedUrl}" class="max-h-72 rounded-lg border mt-1" alt=""></a></div>`;
    }));
    modal(`${t('photos')} – ${esc(s.vehicles ? s.vehicles.plate : '')} • ${esc(s.date)}`, `<div class="space-y-4">${parts.join('')}</div>`, null, true);
  }

  // ---- edit shift ----
  function openEditShift(s) {
    $('es-id').value = s.id; $('es-date').value = s.date;
    fillSelect($('es-driver'), drivers, d => d.name + (d.active ? '' : ` (${t('inactive')})`), null);
    fillSelect($('es-vehicle'), vehicles, v => v.plate + (v.active ? '' : ` (${t('inactive')})`), null);
    $('es-driver').value = s.driver_id || ''; $('es-vehicle').value = s.vehicle_id || '';
    $('es-start').value = s.start_km; $('es-end').value = s.end_km ?? ''; $('es-status').value = s.status;
    $('es-ct').checked = s.card_taken; $('es-pt').checked = s.permits_taken; $('es-cr').checked = s.card_returned; $('es-pr').checked = s.permits_returned;
    $('es-note').value = s.note || ''; $('es-reason').value = ''; setErr('es-err', '');
    show('edit-modal', true);
  }
  $('es-status').addEventListener('change', () => { if ($('es-status').value === 'open') $('es-end').value = ''; });
  $('es-end').addEventListener('input', () => { $('es-status').value = $('es-end').value === '' ? 'open' : 'closed'; });
  $('es-cancel').addEventListener('click', () => show('edit-modal', false));
  $('es-save').addEventListener('click', e => busy(e.target, async () => {
    const start = parseInt($('es-start').value, 10);
    const endRaw = $('es-end').value; const end = endRaw === '' ? null : parseInt(endRaw, 10);
    if (!$('es-date').value || isNaN(start) || start < 0) return setErr('es-err', t('required'));
    if ($('es-status').value === 'closed' && end === null) return setErr('es-err', t('closed_needs_end'));
    if (end !== null && end < start) return setErr('es-err', t('E_END_KM_LOWER_THAN_START'));
    if (!$('es-reason').value.trim()) return setErr('es-err', t('E_REASON_REQUIRED'));
    const { error } = await sb.rpc('admin_update_shift', {
      p_shift_id: $('es-id').value, p_date: $('es-date').value, p_driver_id: $('es-driver').value || null, p_vehicle_id: $('es-vehicle').value || null,
      p_start_km: start, p_end_km: end, p_card_taken: $('es-ct').checked, p_permits_taken: $('es-pt').checked,
      p_card_returned: $('es-cr').checked, p_permits_returned: $('es-pr').checked, p_note: $('es-note').value, p_reason: $('es-reason').value
    });
    if (error) return setErr('es-err', errText(error));
    show('edit-modal', false); toast(t('saved')); await loadAdminData();
  }));

  // ---- table actions ----
  $('a-main').addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.photos) {
      await showShiftPhotos(shifts.find(x => x.id === b.dataset.photos));
    } else if (b.dataset.editShift) {
      openEditShift(shifts.find(x => x.id === b.dataset.editShift));
    } else if (b.dataset.histShift) {
      const list = changes.filter(c => c.shift_id === b.dataset.histShift);
      modal(t('shift_history_title'), list.length ? list.map(c => `<div class="border-b py-2"><div class="text-slate-500">${fmtDT(c.changed_at)} • ${esc(c.changed_by_email || '')}</div>${diffList(c)}<div><b>${t('reason')}:</b> ${esc(c.reason || '–')}</div></div>`).join('') : t('no_changes'), null, true);
    } else if (b.dataset.delShift) {
      const id = b.dataset.delShift;
      modal(t('delete_shift_title'), `<p class="mb-2">${esc(t('delete_shift_body'))}</p><input id="m-reason" class="inp"><p id="m-err" class="text-sm text-red-600 mt-2"></p>`, async () => {
        const reason = $('m-reason').value.trim();
        if (!reason) { $('m-err').textContent = t('E_REASON_REQUIRED'); return false; }
        const { error } = await sb.rpc('admin_delete_shift', { p_shift_id: id, p_reason: reason });
        if (error) { $('m-err').textContent = errText(error); return false; }
        toast(t('deleted')); await loadAdminData();
      });
    } else if (b.dataset.newPin) {
      const d = drivers.find(x => x.id === b.dataset.newPin);
      modal(t('new_pin'), esc(t('confirm_new_pin', { name: d.name })), async () => {
        const pin = String(Math.floor(1000 + Math.random() * 9000));
        const { error } = await sb.rpc('admin_set_driver_pin', { p_driver_id: d.id, p_pin: pin });
        if (error) { toast(errText(error), false); return; }
        setTimeout(() => modal(t('pin_created_title'), t('pin_created_body', { name: esc(d.name), pin: `<b class="mono text-2xl">${pin}</b>` }), null, true), 50);
      });
    } else if (b.dataset.toggleDriver) {
      const d = drivers.find(x => x.id === b.dataset.toggleDriver);
      const { error } = await sb.from('drivers').update({ active: !d.active }).eq('id', d.id);
      if (error) return toast(errText(error), false); await loadAdminData();
    } else if (b.dataset.toggleVehicle) {
      const v = vehicles.find(x => x.id === b.dataset.toggleVehicle);
      const { error } = await sb.from('vehicles').update({ active: !v.active }).eq('id', v.id);
      if (error) return toast(errText(error), false); await loadAdminData();
    } else if (b.dataset.editVehicle) {
      const v = vehicles.find(x => x.id === b.dataset.editVehicle);
      $('nv-id').value = v.id; $('nv-plate').value = v.plate; $('nv-type').value = v.type; $('nv-model').value = v.model;
      $('nv-odo').value = v.odometer; $('nv-card').value = v.fuel_card || ''; $('nv-permits').value = v.permits || '';
      $('nv-mot').value = v.mot_expiry || ''; $('nv-pexp').value = v.permit_expiry || '';
      $('veh-form-title').dataset.t = 'edit_vehicle'; $('veh-form-title').textContent = t('edit_vehicle');
      $('nv-plate').scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  });

  $('btn-add-driver').addEventListener('click', e => busy(e.target, async () => {
    const name = $('nd-name').value.trim(); if (!name) return toast(t('required'), false);
    const pin = String(Math.floor(1000 + Math.random() * 9000));
    const { error } = await sb.rpc('admin_add_driver', { p_company_id: company.id, p_name: name, p_phone: $('nd-phone').value.trim() || null, p_pin: pin, p_license: $('nd-license').value.trim() || null, p_gki_expiry: $('nd-gki').value || null });
    if (error) return toast(errText(error), false);
    ['nd-name', 'nd-phone', 'nd-license', 'nd-gki'].forEach(id => $(id).value = '');
    await loadAdminData();
    modal(t('pin_created_title'), t('pin_created_body', { name: esc(name), pin: `<b class="mono text-2xl">${pin}</b>` }), null, true);
  }));

  function resetVehicleForm() {
    ['nv-id', 'nv-plate', 'nv-type', 'nv-model', 'nv-odo', 'nv-card', 'nv-permits', 'nv-mot', 'nv-pexp'].forEach(id => $(id).value = '');
    $('veh-form-title').dataset.t = 'add_vehicle'; $('veh-form-title').textContent = t('add_vehicle');
  }
  $('btn-reset-vehicle').addEventListener('click', resetVehicleForm);
  $('btn-save-vehicle').addEventListener('click', e => busy(e.target, async () => {
    const row = {
      plate: $('nv-plate').value.trim().toUpperCase(), type: $('nv-type').value.trim(), model: $('nv-model').value.trim(),
      odometer: parseInt($('nv-odo').value || '0', 10), fuel_card: $('nv-card').value.trim() || null, permits: $('nv-permits').value.trim() || null,
      mot_expiry: $('nv-mot').value || null, permit_expiry: $('nv-pexp').value || null
    };
    if (!row.plate || !row.type || !row.model || isNaN(row.odometer) || row.odometer < 0) return toast(t('required'), false);
    const id = $('nv-id').value;
    const { error } = id ? await sb.from('vehicles').update(row).eq('id', id) : await sb.from('vehicles').insert({ ...row, company_id: company.id });
    if (error) return toast(errText(error), false);
    resetVehicleForm(); toast(t('saved')); await loadAdminData();
  }));

  $('btn-csv').addEventListener('click', () => {
    const head = [t('date'), t('driver'), t('plate'), t('start_km'), t('end_km'), t('distance'), t('card_taken_short'), t('card_returned_short'), t('permits_taken_short'), t('permits_returned_short'), t('status'), t('note'), t('edited'), t('photo_col')];
    const rows = shifts.map(s => [s.date, s.drivers ? s.drivers.name : '', s.vehicles ? s.vehicles.plate : '', s.start_km, s.end_km ?? '', s.status === 'closed' ? s.distance : '',
      t(s.card_taken ? 'yes' : 'no'), t(s.card_returned ? 'yes' : 'no'), t(s.permits_taken ? 'yes' : 'no'), t(s.permits_returned ? 'yes' : 'no'), t(s.status), s.note || '', s.edited_at ? t('yes') : '',
      (s.start_photo || s.end_photo) ? t('yes') : t('no')]);
    const csv = [head, ...rows].map(r => r.map(c => '"' + String(c).replace(/"/g, '""') + '"').join(';')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `flottamaster_${$('f-from').value || 'all'}_${$('f-to').value || ''}.csv`; a.click();
  });
  $('btn-print').addEventListener('click', () => { tab = 'log'; renderAdmin(); setTimeout(() => window.print(), 50); });

  // ================= START =================
  applyLang();

  // Handle the page being opened from an email link (confirm sign-up / reset password)
  (async () => {
    if (/error_code=otp_expired|error=access_denied/.test(initialHash)) {
      clearAddressHash(); goto('v-admin'); await initAdmin(); toast(t('E_LINK_EXPIRED'), false); return;
    }
    if (/type=recovery/.test(initialHash)) {
      recoveryMode = true; goto('v-admin'); await sb.auth.getSession(); showAdminPanel('reset'); return;
    }
    if (/access_token=/.test(initialHash)) {
      goto('v-admin'); await sb.auth.getSession(); clearAddressHash(); await initAdmin();
      if (/type=signup/.test(initialHash)) toast(t('email_confirmed'));
    }
  })();
})();
