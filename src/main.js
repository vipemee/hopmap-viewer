/**
 * HopMap Viewer: the page. Reads the user's HopMap/ folder on their Murena workspace (WebDAV, through the local proxy in
 * server.js), opens keystore.sealed.viewer with the key received at pairing and shows the trace on an OSM map. Backups
 * exported by the app can also be imported and analysed locally.
 *
 * This file only starts it. Each part of the window has its module:
 *   page, state        what all parts use
 *   refresh            the refresh, forgetting a phone or the account
 *   phone-files        keys and files of the phones          account-ui, pairing-ui   sign-in and pairing window
 *   phones-ui          list of the phones, their traces      watch-ui, days-ui        status and request, Days and Stats
 *   group-ui           the members of the group
 *   map, looks         the map, the animals                  trace-view, point-ui, moment-ui, replay, phases-ui   the trace
 *   import-ui, backup-report   imported files                views                    pages and panels
 * The modules without "-ui" that these use (store-loader, trace-display, days, phases, ...) have no DOM and unit tests.
 */
import { app } from './state.mjs';
import { assignStyles } from './looks.mjs';
import { renderImportHistory } from './import-ui.mjs';
import { parseSavedPairing } from './phone-files.mjs';
import { reconnectBrowserAccount, doDavConnect, updateForgetBtn } from './account-ui.mjs';
import { updatePairHint } from './pairing-ui.mjs';
import { refreshScan } from './refresh.mjs';
import { setupTabs, setupViewTabs } from './views.mjs';

setupTabs();
setupViewTabs();

/** Boot (W0-3): reconnect to Murena FIRST, then open keystore.sealed.viewer with the saved key.
 *  Desktop only: the web version keeps nothing between reloads. */
async function boot() {
  if (window.electronStore) renderImportHistory();
  if (window.electronSecret) {
    try {
      const r = await window.electronSecret.get();
      if (r && r.available && r.value) { app.pairings = parseSavedPairing(r.value); assignStyles(app.pairings); app.paired = app.pairings[app.pairings.length - 1] || null; }
    } catch (e) { /* keychain unavailable */ }
  }
  let connected = false;
  if (window.electronWebdav) {
    try {
      const r = await window.electronWebdav.get();
      if (r && r.value) {
        const c = JSON.parse(r.value);
        if (c && c.browser) connected = await reconnectBrowserAccount(c);
        else if (c && c.login && c.password) connected = await doDavConnect(c, { persist: false }); // refreshes too
      }
    } catch (e) { /* manual connect */ }
  }
  updatePairHint();
  updateForgetBtn();
  if (!connected) await refreshScan();
}

boot();
