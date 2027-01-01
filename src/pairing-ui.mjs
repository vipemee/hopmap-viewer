/** The pairing window: sign-in, QR code, comparison of the codes, waiting for the phone. The protocol is in src/pairing.mjs. */
import { dirOf } from './store-loader.mjs';
import * as Pair from './pairing.mjs';
import { escHtml } from './html.mjs';
import { t } from './i18n/index.mjs';
import { isNetworkError } from './api-fetch.mjs';
import { qrMatrix, qrDataUrl } from 'pond-desktop/qr';
import { app } from './state.mjs';
import { $, apiFetch, setStatus, busy } from './page.mjs';
import { assignStyles } from './looks.mjs';
import { updateEmptyState } from './trace-view.mjs';
import { DAV_ROOT, loader, savePairings } from './phone-files.mjs';
import { hideFolders, updateForgetBtn, forgetLogin, doDavConnect, friendlyDavError, signedIn, showFolders } from './account-ui.mjs';
import { hasLivePair, updateDeviceButtons, renderDeviceList, collectSealed } from './phones-ui.mjs';
import { refreshScan } from './refresh.mjs';
import { appMode } from './views.mjs';

/** "Not paired" warning: without pairing, this desktop cannot locate a lost phone. */
export function updatePairHint() {
  const h = $('pairHint');
  if (h) h.hidden = !!app.paired && hasLivePair();
  updateEmptyState();
  updateDeviceButtons();
  renderDeviceList();
  const b = $('pairBtn');
  if (b) b.textContent = t(app.paired && hasLivePair() ? 'pair_button_another' : 'pair_button');
}

async function davDeleteFile(p) {
  const r = await apiFetch('/api/webdav/file?path=' + encodeURIComponent(p), { method: 'DELETE' });
  if (!r.ok && r.status !== 404) throw new Error('DELETE ' + p + ' → HTTP ' + r.status);
}

/* ---------- pairing v2 (HopMap docs/PAIRING-V2.md), centered modal ----------
 * 1/ connect to Murena → 2/ connection check → 3/ QR code (viewer key + secret + expiry; the phone
 * reads it with its own scanner, the server never sees it) → poll HopMap/pairing/<id>.resp.json →
 * 4/ both screens show the same 6-digit code; the phone seals keystore.sealed.viewer only after the
 * user taps "Matches" → the viewer finds it, opens it with P, keeps P in the OS keychain. */

const PAIR_TTL_SEC = 540;            // QR lifetime; the phone refuses more than its max (600 s by default)
const PAIR_POLL_MS = 3000;
const SEAL_WAIT_MS = 10 * 60 * 1000; // after the codes are shown, wait this long for the phone

let pairing = null; // { sess, respPath, phase: 'wait-resp'|'wait-seal', timer, busy, sas, passphrase, tried, sealDeadline }

export function openPairModal() {
  lastFocus = document.activeElement;
  $('pairModal').hidden = false;
  $('pairModalClose').hidden = true;
  $('pairModalCancel').hidden = false;
  setModalBusy(false);
  if (app.davConnected) startPairSession();
  else renderConnectStep();
  focusModal();
}

/** Cancel (in progress) or Close (after success / failure). Cancelling a first pairing also
 *  logs out of Murena and forgets the login, so nothing stays connected for an unpaired desktop. */
async function closePairModal(cancelled) {
  stopPairing();
  window.electronSignIn?.cancel();
  $('pairModal').hidden = true;
  if (lastFocus && lastFocus.focus) lastFocus.focus();
  if (cancelled && !app.paired) {
    // All at once: the window may be opened again before the server answered.
    hideFolders();
    app.davConnected = false;
    app.lastDavCreds = null;
    $('davDisconnectBtn').hidden = true;
    $('davStatus').textContent = t('disconnected');
    updateForgetBtn();
    const told = forgetLogin();
    try { await apiFetch('/api/webdav/logout'); } catch (e) { /* ignore */ }
    if (!(await told)) setStatus(t('signin_left'), 'err');
  }
}

function renderConnectStep(prefill = {}) {
  setModalBusy(false);
  // Desktop: the browser first, a typed app password second. Web version: the app password only.
  const inBrowser = !!window.electronSignIn;
  const typed = `
    <p class="hint">${t(window.electronWebdav ? 'pair_step1_hint_keychain' : 'pair_step1_hint_memory')}</p>
    <input type="text" id="davEmail" placeholder="${escHtml(t('ph_email'))}" autocomplete="username" aria-label="${escHtml(t('ph_email'))}">
    <input type="password" id="davPassword" placeholder="${escHtml(t('ph_password'))}" autocomplete="off" aria-label="${escHtml(t('aria_password'))}">
    <p><button id="pairConnectBtn" class="${inBrowser ? '' : 'primary'}">${escHtml(t(inBrowser ? 'signin_typed_button' : 'pair_connect'))}</button></p>`;
  $('pairModalBody').innerHTML = `
    <p class="pair-step-title">${escHtml(t('pair_step1'))}</p>
    ${inBrowser ? `<p class="hint">${escHtml(t('signin_text'))}</p>
    <p class="center"><button id="signInBtn" class="primary">${escHtml(t('signin_button'))}</button></p>` : typed}
    <span id="pairModalStatus" class="status" role="status"></span>
    ${inBrowser ? `<details id="typedSignIn"><summary class="hint">${escHtml(t('signin_typed'))}</summary>${typed}</details>` : ''}
    <details id="otherServer"><summary class="hint">${escHtml(t('pair_other_server'))}</summary>
      <input type="text" id="davServer" placeholder="https://murena.io" autocomplete="off" aria-label="${escHtml(t('aria_server'))}">
    </details>`;
  $('davEmail').value = prefill.login || '';
  $('davServer').value = prefill.server && prefill.server !== 'https://murena.io' ? prefill.server : '';
  $('otherServer').open = !!$('davServer').value;
  if (inBrowser) $('typedSignIn').open = !!prefill.typed;
  if (prefill.error) $('pairModalStatus').textContent = prefill.error;
  const go = async () => {
    // Read the fields BEFORE renderCheckStep() replaces the modal body.
    const creds = {
      login: $('davEmail').value.trim(),
      password: $('davPassword').value,
      server: $('davServer').value.trim(),
    };
    $('pairConnectBtn').disabled = true;
    renderCheckStep();
    const ok = await doDavConnect(creds);
    if ($('pairModal').hidden) return; // cancelled meanwhile
    if (ok) startPairSession();
    else renderConnectStep({ login: creds.login, server: creds.server, typed: true, error: $('davStatus').textContent });
  };
  $('pairConnectBtn').onclick = go;
  $('davPassword').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  if (inBrowser) $('signInBtn').onclick = () => signInWithBrowser($('davServer').value.trim());
  if (inBrowser && !prefill.typed) $('signInBtn').focus();
  else (prefill.login ? $('davPassword') : $('davEmail')).focus();
}

/** The browser shows Murena's own page; here only the wait is shown, until the user agreed, went back or cancelled. */
let signInSeq = 0;
async function signInWithBrowser(server) {
  const seq = ++signInSeq;
  $('pairModalBody').innerHTML =
    `<p class="pair-step-title">${escHtml(t('pair_step1'))}</p>
     <p><span class="spinner"></span><span class="pair-wait-text" role="status">${escHtml(t('signin_wait'))}</span></p>
     <p class="hint">${escHtml(t('signin_wait_hint'))}</p>
     <p class="center"><button id="signInBack" class="mini">${escHtml(t('signin_back'))}</button></p>`;
  $('signInBack').onclick = () => { signInSeq++; window.electronSignIn.cancel(); renderConnectStep({ server }); };
  $('signInBack').focus();
  const r = await window.electronSignIn.start(server).catch(() => ({ error: 'server' }));
  if (seq !== signInSeq || r.cancelled || $('pairModal').hidden) return; // the user went on otherwise: the main process gives the password back
  if (r.error) {
    const why = { offline: 'signin_err_offline', address: 'signin_err_address', noBrowser: 'signin_err_browser', late: 'signin_err_late', local: 'signin_err_local' }[r.error];
    renderConnectStep({ server, error: r.error === 'account' ? t('connect_failed', { error: friendlyDavError(r.status, r.detail) }) : t(why || 'signin_err_server') });
    return;
  }
  renderCheckStep();
  await signedIn({ server: r.server, login: r.login, browser: true });
  if (!$('pairModal').hidden) startPairSession();
}

/** Disables every modal action button except Cancel while a step is busy. */
function setModalBusy(busy) {
  document.querySelectorAll('#pairModal .modal-actions button').forEach((b) => {
    if (b.id !== 'pairModalCancel') b.disabled = busy;
  });
}

function renderCheckStep() {
  setModalBusy(true);
  $('pairModalBody').innerHTML =
    `<p class="pair-step-title">${escHtml(t('pair_step2'))}</p>
     <p><span class="spinner"></span><span class="pair-wait-text">${escHtml(t('pair_step2_wait'))}</span></p>
     <span id="pairModalStatus" class="status" role="status"></span>`;
}

let pairStartSeq = 0;
async function startPairSession() {
  stopPairing(); // never two sessions / pollers
  const seq = ++pairStartSeq;
  const sess = await Pair.newSession({ ttlSec: PAIR_TTL_SEC });
  if (seq !== pairStartSeq) { Pair.wipeSession(sess); return; } // cancelled or restarted while the key was made
  pairing = { sess, respPath: Pair.responsePath(DAV_ROOT, sess), phase: 'wait-resp', timer: null, busy: false, tried: new Map() };
  renderQrStep(pairing);
  pairing.timer = setInterval(pollPairing, PAIR_POLL_MS);
}

/** Ends the session: stops polling, wipes the secrets, removes the response file if any. */
export function stopPairing() {
  pairStartSeq++; // CR-B11: a session still being created when Cancel is pressed must not start polling
  const pr = pairing;
  if (!pr) return;
  pairing = null;
  clearInterval(pr.timer);
  Pair.wipeSession(pr.sess);
  pr.passphrase = null;
  if (app.davConnected) davDeleteFile(pr.respPath).catch(() => { /* best effort: the phone deletes it too */ });
}

function renderQrStep(pr) {
  setModalBusy(false);
  $('pairModalBody').innerHTML = `
    <p class="pair-step-title">${escHtml(t('pair_step3'))}</p>
    <p class="hint">${t('pair_step3_hint')}</p>
    <div id="pairQr" class="pair-qr" role="img" aria-label="${escHtml(t('pair_qr_aria'))}"></div>
    <p class="hint center" id="pairExpiry"></p>
    <p><span class="spinner"></span><span class="pair-wait-text">${escHtml(t('pair_waiting'))}</span></p>
    <span id="pairModalStatus" class="status" role="status"></span>`;
  const link = pr.sess.qr; // contains a secret: never logged, never sent anywhere
  const border = 2;
  const size = (qrMatrix(link).length + 2 * border) * 4; // 4 pixels per module
  $('pairQr').innerHTML = `<img src="${qrDataUrl(link, { border })}" width="${size}" height="${size}">`;
  updateQrCountdown(pr);
}

function updateQrCountdown(pr) {
  const el = $('pairExpiry');
  if (!el || pr.phase !== 'wait-resp') return;
  const left = Math.max(0, pr.sess.exp - Math.floor(Date.now() / 1000));
  el.textContent = t('pair.countdown', { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` });
}

function renderSasStep(pr) {
  $('pairModalBody').innerHTML = `
    <p class="pair-step-title">${escHtml(t('pair_step4'))}</p>
    <p>${escHtml(t('pair_same_code'))}</p>
    <p class="pair-code" id="pairSas">${escHtml(pr.sas)}</p>
    <p class="hint">${t('pair_sas_hint')}</p>
    <p class="center"><button id="pairSasMismatch" class="mini">${escHtml(t('pair_codes_differ_btn'))}</button></p>
    <p><span class="spinner"></span><span class="pair-wait-text">${escHtml(t('pair_wait_publish'))}</span></p>
    <span id="pairModalStatus" class="status" role="status"></span>`;
  $('pairSasMismatch').onclick = () => renderFailedStep(t('pair_codes_differ'));
}

function renderDoneStep() {
  setModalBusy(false);
  $('pairModalCancel').hidden = true;
  $('pairModalClose').hidden = false;
  $('pairModalClose').disabled = false;
  showFolders();
  const keep = t(window.electronSecret ? 'pair_keep_keychain' : 'pair_keep_memory');
  $('pairModalBody').innerHTML =
    `<p class="pair-step-title">${escHtml(t('pair_done_title'))}</p>
     <p class="pair-wait-text">${escHtml(t('pair_done_text', { keep }))}</p>`;
  $('pairModalClose').focus();
}

function renderFailedStep(msg) {
  stopPairing();
  if (!app.paired) hideFolders();
  setModalBusy(false);
  $('pairModalCancel').hidden = true;
  $('pairModalClose').hidden = false;
  $('pairModalClose').disabled = false;
  $('pairModalBody').innerHTML =
    `<p class="pair-step-title">${escHtml(t('pair_failed_title'))}</p>
     <p class="pair-wait-text">${escHtml(msg)}</p>
     <p><button id="pairRetryBtn">${escHtml(t('pair_retry'))}</button></p>`;
  $('pairRetryBtn').onclick = () => {
    $('pairModalCancel').hidden = false;
    $('pairModalClose').hidden = true;
    if (app.davConnected) startPairSession(); else renderConnectStep(app.lastDavCreds || {});
  };
  $('pairRetryBtn').focus();
}

async function pollPairing() {
  const pr = pairing;
  if (!pr || pr.busy) return;
  pr.busy = true;
  try {
    if (pr.phase === 'wait-resp') await pollResponse(pr);
    else await pollSealed(pr);
  } catch (e) {
    if (pairing === pr) renderFailedStep(e.message);
  } finally {
    pr.busy = false;
  }
}

/** Remembers how far this PC's clock is from the WebDAV server's (Date header, seconds resolution). */
function noteServerClock(pr, r) {
  const t = Date.parse(r.headers.get('X-Dav-Date') || '');
  if (!isNaN(t)) pr.skewMs = Date.now() - t;
}

/** Hint text when this PC's clock differs from the server's by more than a minute, else ''. */
function clockSkewHint(skewMs) {
  if (typeof skewMs !== 'number' || Math.abs(skewMs) < 60000) return '';
  const min = Math.round(Math.abs(skewMs) / 60000);
  return t(skewMs > 0 ? 'pair.err.clockAhead' : 'pair.err.clockBehind', { minutes: min });
}

/** Phase 1: wait for HopMap/pairing/<id>.resp.json until the QR expires. */
async function pollResponse(pr) {
  updateQrCountdown(pr);
  if (Date.now() / 1000 > pr.sess.exp) {
    // One last request: the server's Date header tells whether this PC's clock is the reason.
    try { noteServerClock(pr, await apiFetch('/api/webdav/file?path=' + encodeURIComponent(pr.respPath))); } catch (e) { /* offline: no hint */ }
    const skew = clockSkewHint(pr.skewMs);
    throw new Error((skew ? skew + ' ' : '') + t('pair.err.expired'));
  }
  let r;
  try { r = await apiFetch('/api/webdav/file?path=' + encodeURIComponent(pr.respPath)); } catch (e) { return; }
  noteServerClock(pr, r);
  if (pairing !== pr || !r.ok) return; // 404: not answered yet; 423/502: transient
  const text = await r.text();
  let resp;
  try { resp = JSON.parse(text); } catch (e) { throw new Error(t('pair.err.unreadable')); }
  const opened = await Pair.openResponse(pr.sess, resp); // throws on any mismatch: never retried with another file
  if (pairing !== pr) { opened.p.fill(0); return; }
  opened.p.fill(0);
  Pair.wipeSession(pr.sess); // vk private key and s are no longer needed
  pr.passphrase = opened.passphrase;
  pr.sas = opened.sas;
  pr.phase = 'wait-seal';
  pr.sealDeadline = Date.now() + SEAL_WAIT_MS;
  davDeleteFile(pr.respPath).catch(() => {});
  renderSasStep(pr);
}

/** Phase 2: wait for a keystore.sealed.viewer under HopMap/solo/ that opens with P. Each file
 *  version is tried once, so another device's (or an older) copy costs one failed attempt. */
async function pollSealed(pr) {
  if (Date.now() > pr.sealDeadline) {
    throw new Error(t('pair.err.sealTimeout', { minutes: SEAL_WAIT_MS / 60000 }));
  }
  let tree;
  try {
    const r = await apiFetch('/api/webdav/scan?path=' + encodeURIComponent(DAV_ROOT + '/solo'));
    if (!r.ok) return; // 404: no device folder yet
    tree = (await r.json()).tree;
  } catch (e) { return; }
  for (const f of collectSealed(tree)) {
    if (pairing !== pr) return;
    if (pr.tried.get(f.path) === f.mtime) continue;
    pr.tried.set(f.path, f.mtime);
    const found = { passphrase: pr.passphrase, sealedPath: f.path };
    try {
      await busy.run(t('busy_opening'), () => loader.openSealed(f, found));
    } catch (e) {
      if (isNetworkError(e)) pr.tried.delete(f.path); // network: retry next time
      continue;
    }
    if (pairing !== pr) return;
    await busy.run(t('busy_pairing'), () => completePairing(pr, f, found));
    return;
  }
}

async function completePairing(pr, file, found) {
  app.paired = found;
  const prev = app.pairings.find((x) => dirOf(x.sealedPath) === dirOf(file.path));
  if (prev) app.paired.style = prev.style; // re-pairing a phone keeps its animal
  app.pairings = app.pairings.filter((x) => dirOf(x.sealedPath) !== dirOf(file.path)).concat(app.paired); // and replaces its key
  assignStyles(app.pairings);
  clearInterval(pr.timer);
  pairing = null;
  pr.passphrase = null;
  await savePairings();
  updateForgetBtn();
  app.sealedSets = null;
  app.activeStore = dirOf(file.path);
  if (appMode === 'murena') await refreshScan();
  renderDoneStep();
}

/* ---------- modal keyboard: Esc, focus trap, focus restore ---------- */

let lastFocus = null;

function focusModal() {
  const f = $('pairModal').querySelector('input, button:not([hidden]):not([disabled])');
  if (f) f.focus();
}

function dismissPairModal() {
  if ($('pairModal').hidden) return;
  closePairModal($('pairModalClose').hidden); // Cancel while in progress, Close after
}

document.addEventListener('keydown', (e) => {
  if ($('pairModal').hidden) return;
  if (e.key === 'Escape') { dismissPairModal(); return; }
  if (e.key !== 'Tab') return;
  const items = [...$('pairModal').querySelectorAll('button, input, summary, select')]
    .filter((x) => !x.disabled && x.offsetParent !== null);
  if (!items.length) return;
  const first = items[0], last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});
$('pairModal').addEventListener('click', (e) => { if (e.target === e.currentTarget) dismissPairModal(); });
$('pairBtn').onclick = openPairModal;
$('emptyPairBtn').onclick = openPairModal;
$('emptyImportBtn').onclick = () => $('tabImport').click();
$('pairModalCancel').onclick = () => closePairModal(true);
$('pairModalClose').onclick = () => closePairModal(false);
