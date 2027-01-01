/** The report of an imported backup and the comparison of two. */
import { escHtml } from './html.mjs';
import { num, t, dateLocale } from './i18n/index.mjs';
import { $, fmtTs, kv, setDevTitle, setStatus } from './page.mjs';
import { camera } from './map.mjs';
import { drawTraceSets, clearTrace } from './trace-view.mjs';
import { renderPhases } from './phases-ui.mjs';
import { showView, appMode } from './views.mjs';

/* ---------- backup analysis & comparison ---------- */

export const backups = {}; // file name -> parsed backup JSON

/** Derives metrics from a backup that explain the app's observed behavior. */
function analyzeBackup(j) {
  const log = j.diagnosticLog || '';
  const lines = log.split('\n');
  const fix = { count: 0, sumMs: 0, maxMs: 0, sumAcc: 0, accCount: 0, byProvider: {} };
  const reused = { count: 0, sumAge: 0, maxAge: 0 };
  let offline = 0, daemon = 0, errors = 0;
  for (const ln of lines) {
    let m = ln.match(/fresh (?:fused )?fix in (\d+) ms, provider=(\w+), accuracy=(-?[\d.]+) m/);
    if (m) {
      const ms = +m[1], prov = m[2], acc = +m[3];
      fix.count++; fix.sumMs += ms; fix.maxMs = Math.max(fix.maxMs, ms);
      if (acc >= 0) { fix.sumAcc += acc; fix.accCount++; }
      fix.byProvider[prov] = (fix.byProvider[prov] || 0) + 1;
      continue;
    }
    m = ln.match(/reused (?:fused )?last known \(age (\d+) s\)|fallback to last known \(age (\d+) s\)/);
    if (m) {
      const age = +(m[1] || m[2]);
      reused.count++; reused.sumAge += age; reused.maxAge = Math.max(reused.maxAge, age);
      continue;
    }
    if (/cycle error \(position queued\)/.test(ln)) offline++;
    if (/daemon: position published/.test(ln)) daemon++;
    if (/error|erreur/i.test(ln)) errors++;
  }
  const events = j.events || [];
  const evByType = {};
  for (const e of events) {
    const type = e.type || e.event || 'unknown';
    evByType[type] = (evByType[type] || 0) + 1;
  }
  const sensorNames = (j.sensors?.names || []).map(s => String(s).toLowerCase());
  const hasAccel = sensorNames.some(s => s.includes('accelerometer') || s.includes('acceleration'));
  const providers = (j.locationProviders || []);
  const gpsOn = providers.some(p => /gps/.test(p.name) && p.enabled);
  const netOn = providers.some(p => /network/.test(p.name) && p.enabled);
  return {
    app: j.app, exportedAt: j.exportedAt, device: j.device || {}, settings: j.settings || {},
    fix, reused, offline, daemon, errors, evByType, eventCount: events.length,
    sensorCount: j.sensors?.count ?? 0, hasAccel, gpsOn, netOn,
  };
}

function fmtMs(x) { return x >= 1000 ? num(x / 1000, 1) + ' s' : Math.round(x) + ' ms'; }

/** A true / false value of a backup in words; anything else is shown as it is. */
const yesNo = (v) => (v === true ? t('bool_true') : v === false ? t('bool_false') : v);

/** Human-readable analysis: what the backup implies for the app's results. */
export function renderAnalysis(name) {
  const j = backups[name];
  const rv = $('reportView');
  if (!j || !rv) return;
  const a = analyzeBackup(j);
  const avgFix = a.fix.count ? a.fix.sumMs / a.fix.count : 0;
  const avgAcc = a.fix.accCount ? a.fix.sumAcc / a.fix.accCount : 0;
  const avgReuse = a.reused.count ? a.reused.sumAge / a.reused.count : 0;
  const reusePct = (a.fix.count + a.reused.count) ? Math.round(100 * a.reused.count / (a.fix.count + a.reused.count)) : 0;
  const implications = [];
  if (avgFix > 5000) implications.push(t('an_slow', { avg: fmtMs(avgFix) }));
  if (reusePct > 30) implications.push(t('an_reused', { pct: reusePct, age: Math.round(avgReuse) }));
  if (avgAcc > 100) implications.push(t('an_low_acc', { m: Math.round(avgAcc) }));
  if (!a.gpsOn && a.netOn) implications.push(t('an_gps_off'));
  if (!a.hasAccel) implications.push(t('an_no_accel'));
  if (a.offline > 0) implications.push(t('an_offline', { n: a.offline }));
  if (a.daemon > 0) implications.push(t('an_daemon', { n: a.daemon }));
  if (a.errors > 0) implications.push(t('an_errors', { n: a.errors }));
  if (a.settings.recordingActive === false) implications.push(t('an_recording_off'));
  const provStr = Object.entries(a.fix.byProvider).map(([p, c]) => `${p}: ${c}`).join(', ') || t('an_none');
  // Chronological event log (date + type + detail) — lets you check that wake-ups and
  // the adaptive motion rate were applied as expected.
  const EV_ICON = { alarm_wake: '⏰', significant_motion: '🌀', movement_state: '🔁', recording: '⏺', refresh: '🔄' };
  // What each event type triggers on the phone (see app: SyncScheduler / receivers).
  // For GPS-triggering events, precision comes from the associated raw points:
  // a point right AFTER the event = the cycle ran; a point just BEFORE and none after
  // = debounced (app logs "significant_motion debounced" when < motion_cycle_min_interval_ms).
  const EV_TRIGGERS = {
    alarm_wake: t('trig_full'),
    manual_refresh: t('trig_on_demand'),
    significant_motion: t('trig_motion'),
    movement_state: t('trig_label_only'),
    recording_on: t('trig_recording_only'),
    recording_off: t('trig_recording_only'),
    recording_gap: t('trig_info_only'),
    pairing_completed: t('trig_info_only'),
    heartbeat: t('trig_heartbeat'),
  };
  const trigFor = (type, et, pts) => {
    if (type === 'significant_motion' && et > 0) {
      const after = pts.filter((p) => p.t > et);
      if (after.length) return t('trig_motion_after');
      const before = pts.filter((p) => p.t <= et).pop();
      if (before) return t('trig_debounced_before', { s: Math.round((et - before.t) / 1000) });
      return t('trig_debounced');
    }
    if ((type === 'alarm_wake' || type === 'manual_refresh') && et > 0) {
      return t(pts.some((p) => p.t > et) ? 'trig_refresh_after' : 'trig_refresh_none');
    }
    return EV_TRIGGERS[type] || Object.entries(EV_TRIGGERS).find(([k]) => type.includes(k))?.[1] || '—';
  };
  // Raw trace points of the backup, to associate events with the points they relate to
  const rawPts = (j.traceRaw || [])
    .map((f) => ({ t: Date.parse(f.properties?.timestamp || '') || 0, ts: f.properties?.timestamp || '', acc: f.properties?.accuracy_m, mv: f.properties?.movement }))
    .filter((p) => p.t > 0)
    .sort((a, b) => a.t - b.t);
  const assocPts = (t) => rawPts.filter((p) => p.t >= t - 60000 && p.t <= t + 300000); // -1 min … +5 min
  const fmtPt = (p) => `${new Date(p.t).toLocaleTimeString(dateLocale(), { hour12: false })}` +
    (p.acc != null ? ` ±${Math.round(p.acc)}m` : '') + (p.mv ? ` ${p.mv}` : '');
  const evRows = (j.events || [])
    .slice()
    .sort((x, y) => String(x.ts || x.timestamp || '').localeCompare(String(y.ts || y.timestamp || '')))
    .map((e) => {
      const type = e.type || e.event || 'unknown';
      const icon = Object.entries(EV_ICON).find(([k]) => type.includes(k))?.[1] || '•';
      const et = Date.parse(e.ts || e.timestamp || '') || 0;
      const pts = et > 0 ? assocPts(et) : [];
      const ptsTxt = pts.length
        ? t('an_pts', { n: pts.length }) + pts.slice(0, 3).map(fmtPt).join(' · ') + (pts.length > 3 ? ' …' : '')
        : (rawPts.length ? '—' : t('an_no_trace'));
      return `<tr><td style="white-space:nowrap">${escHtml(fmtTs(e.ts || e.timestamp || ''))}</td>` +
        `<td>${icon} <b>${escHtml(type)}</b></td><td>${escHtml(trigFor(type, et, pts))}</td><td>${escHtml(e.detail || '')}</td>` +
        `<td>${escHtml(ptsTxt)}</td></tr>`;
    })
    .join('');
  rv.innerHTML = `
    <h2>${escHtml(t('an_title', { name }))}</h2>
    <div class="card"><h3>${escHtml(t('an_device'))}</h3><div class="kv">
      ${kv(t('an_app'), t('an_app_value', { name: a.app?.name || 'HopMap', version: a.app?.version || '?', code: a.app?.versionCode ?? '?' }))}
      ${kv(t('an_exported'), a.exportedAt)}
      ${kv(t('an_phone'), `${a.device.manufacturer || '?'} ${a.device.model || '?'} — Android ${a.device.android || '?'} (API ${a.device.sdkInt ?? '?'})`)}
      ${kv(t('an_performance'), t('an_performance_value', { ram: a.device.totalRamMb ?? '?', cores: a.device.cores ?? '?', sensors: a.sensorCount, accel: t(a.hasAccel ? 'yes' : 'no_upper') }))}
      ${kv(t('an_providers'), t('an_providers_value', { gps: t(a.gpsOn ? 'on' : 'off_upper'), net: t(a.netOn ? 'on' : 'off_upper') }))}
    </div></div>
    <div class="card"><h3>${escHtml(t('an_measured'))}</h3><div class="kv">
      ${kv(t('an_fresh'), t('an_fresh_value', { n: a.fix.count, avg: fmtMs(avgFix), max: fmtMs(a.fix.maxMs), acc: Math.round(avgAcc) }))}
      ${kv(t('an_fix_providers'), provStr)}
      ${kv(t('an_reused_label'), t('an_reused_value', { n: a.reused.count, age: Math.round(avgReuse), max: a.reused.maxAge }))}
      ${kv(t('an_offline_label'), `${a.offline} / ${a.daemon} / ${a.errors}`)}
      ${kv(t('an_events'), `${a.eventCount} (${Object.entries(a.evByType).map(([type, c]) => `${type}×${c}`).join(', ') || t('an_none')})`)}
    </div></div>
    <div class="card"><h3>${escHtml(t('an_events_title', { n: a.eventCount }))}</h3>
      <div class="ev-scroll"><table class="cmp">
        <tr>${['col_date', 'col_type', 'col_triggers', 'col_detail', 'col_points'].map((k) => `<th>${escHtml(t(k))}</th>`).join('')}</tr>
        ${evRows || `<tr><td colspan="5">${escHtml(t('an_no_events'))}</td></tr>`}
      </table></div>
    </div>
    <div class="card"><h3>${escHtml(t('an_settings'))}</h3><div class="kv">
      ${kv(t('an_retention'), t('an_days', { n: a.settings.retentionDays }))}
      ${kv(t('an_intervals'), t('an_intervals_value', { v: a.settings.intervalVehicle, w: a.settings.intervalWalking, s: a.settings.intervalStopped }))}
      ${kv(t('an_recording_active'), yesNo(a.settings.recordingActive))}
    </div></div>
    <div class="card implications"><h3>${escHtml(t('an_means'))}</h3><ul>
      ${implications.length ? implications.map(s => `<li>${escHtml(s)}</li>`).join('') : `<li>${escHtml(t('an_nothing'))}</li>`}
    </ul></div>`;
  showView('analysis');
}

export function refreshBackupSelectors() {
  const names = Object.keys(backups);
  for (const id of ['backupSelect', 'refSelect']) {
    const sel = $(id);
    if (!sel) continue;
    sel.innerHTML = names.map(n => `<option>${escHtml(n)}</option>`).join('');
  }
  if (names.length >= 2 && $('refSelect')) $('refSelect').value = names[0]; // first import = reference (dev phone)
  if (names.length && $('backupSelect')) $('backupSelect').value = names[names.length - 1];
}

/** Role of an imported backup in the compare setup: 'reference' or 'compared'. */
export function roleOf(name) {
  return name && $('refSelect') && name === $('refSelect').value ? 'reference' : 'compared';
}

/** Centered top title for an imported backup: json file name + device name. */
export function backupTitle(name, j) {
  const d = j?.device || {};
  const dev = [d.manufacturer, d.model].filter(Boolean).join(' ') || (d.model || '');
  return `📥 ${name}` + (dev ? ` — ${dev}` : '');
}

/** Displays one imported backup: analysis page + its trace on the map (if any). */
export function displayBackup(name, role) {
  if (!backups[name]) return;
  if (appMode === 'import') setDevTitle(backupTitle(name, backups[name]));
  if ($('backupSelect')) $('backupSelect').value = name;
  renderAnalysis(name); // switches to the analysis page
  const j = backups[name];
  const filtered = j.traceFiltered || [], raw = j.traceRaw || [];
  if (filtered.length || raw.length) camera.request("open"), drawTraceSets({ filtered, raw });
  else clearTrace(); // no trace in this export: map simply stays empty, no crash
  const badge = $('roleBadge');
  const roleText = t('role_' + (role || roleOf(name)));
  if (badge) badge.textContent = t('role_badge', { role: roleText, name });
  setStatus(t('displaying', { role: roleText, name }) + (filtered.length || raw.length ? t('displaying_trace', { filtered: filtered.length, raw: raw.length }) : t('displaying_no_trace')), 'ok');
}

/** Side-by-side HTML comparison of a backup vs the reference phone (dev phone). */
export function renderCompare() {
  const refName = $('refSelect')?.value;
  const cmpName = $('backupSelect')?.value;
  const host = $('compareTable');
  if (!host || !refName || !cmpName || !backups[refName] || !backups[cmpName]) return;
  const r = analyzeBackup(backups[refName]);
  const c = analyzeBackup(backups[cmpName]);
  const avgFix = a => a.fix.count ? a.fix.sumMs / a.fix.count : 0;
  const avgAcc = a => a.fix.accCount ? Math.round(a.fix.sumAcc / a.fix.accCount) : 0;
  const row = (label, rv, cv) => {
    const diff = String(rv) !== String(cv);
    return `<tr><td>${escHtml(label)}</td><td class="${diff ? 'diff' : ''}">${escHtml(String(rv))}</td><td class="${diff ? 'diff' : ''}">${escHtml(String(cv))}</td></tr>`;
  };
  host.innerHTML = `
    <h2>${escHtml(t('cmp_title', { ref: refName, cmp: cmpName }))}</h2>
    <p class="hint">${escHtml(t('cmp_hint'))}</p>
    <table class="cmp">
      <tr><th>${escHtml(t('cmp_metric'))}</th><th>${escHtml(t('cmp_reference', { name: refName }))}</th><th>${escHtml(t('cmp_compared', { name: cmpName }))}</th></tr>
      ${row(t('cmp_app_version'), r.app?.version, c.app?.version)}
      ${row(t('cmp_device'), `${r.device.manufacturer} ${r.device.model}`, `${c.device.manufacturer} ${c.device.model}`)}
      ${row(t('cmp_android'), `${r.device.android}/${r.device.sdkInt}`, `${c.device.android}/${c.device.sdkInt}`)}
      ${row(t('cmp_ram'), r.device.totalRamMb, c.device.totalRamMb)}
      ${row(t('cmp_cores'), r.device.cores, c.device.cores)}
      ${row(t('cmp_sensors'), r.sensorCount, c.sensorCount)}
      ${row(t('cmp_accel'), yesNo(r.hasAccel), yesNo(c.hasAccel))}
      ${row(t('cmp_gps'), yesNo(r.gpsOn), yesNo(c.gpsOn))}
      ${row(t('an_fresh'), r.fix.count, c.fix.count)}
      ${row(t('cmp_latency'), fmtMs(avgFix(r)), fmtMs(avgFix(c)))}
      ${row(t('cmp_accuracy'), avgAcc(r), avgAcc(c))}
      ${row(t('an_reused_label'), r.reused.count, c.reused.count)}
      ${row(t('cmp_offline'), r.offline, c.offline)}
      ${row(t('cmp_daemon'), r.daemon, c.daemon)}
      ${row(t('cmp_errors'), r.errors, c.errors)}
      ${row(t('an_events'), r.eventCount, c.eventCount)}
      ${row(t('cmp_retention'), r.settings.retentionDays, c.settings.retentionDays)}
      ${row(t('cmp_intervals'), `${r.settings.intervalVehicle}/${r.settings.intervalWalking}/${r.settings.intervalStopped}`, `${c.settings.intervalVehicle}/${c.settings.intervalWalking}/${c.settings.intervalStopped}`)}
    </table>`;
}

/* ---------- advanced menu: compare phones ---------- */

$('advCompareBtn').onclick = () => {
  $('comparePickers').hidden = false;
  showView('compare');
  if (Object.keys(backups).length < 2) {
    const ct = $('compareTable');
    if (ct) ct.innerHTML = `<p class="hint">${escHtml(t('cmp_pick'))}</p>`;
  }
};
$('viewRefBtn').onclick = () => displayBackup($('refSelect').value, 'reference');
$('viewCmpBtn').onclick = () => displayBackup($('backupSelect').value, 'compared');
$('backupSelect').onchange = () => { renderAnalysis($('backupSelect').value); renderCompare(); renderPhases(); };
$('refSelect').onchange = () => renderCompare();
