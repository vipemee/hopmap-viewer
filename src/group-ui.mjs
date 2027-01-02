/** The members of the phone's group: their markers on the map and the "Group" section of the right panel (src/group.mjs). */
import { dirOf, findNode } from './store-loader.mjs';
import { mergeGroups, memberName, memberStatus, ageText, groupLateText } from './group.mjs';
import { escHtml } from './html.mjs';
import { t } from './i18n/index.mjs';
import { app } from './state.mjs';
import { $ } from './page.mjs';
import { map, updateFollowBtn } from './map.mjs';
import { DEVICE_STYLES, frogSvg } from './looks.mjs';
import { loader } from './phone-files.mjs';
import { dimMarker, statusSentenceOf } from './watch-ui.mjs';
import { appMode, showView } from './views.mjs';

/* In memory only, the hidden members too: nothing about other people is saved, not even which eye is closed. */
const sent = new Map();    // phone folder -> what its last good file says: { group: content or null, note }
const hidden = new Set();  // ids of the members whose eye is closed
const markers = new Map(); // id -> Leaflet marker
let shownList = '';

/** Does this phone send its group (data-mode.mjs: what a phone in "minimum" shares)? */
export const sendsGroup = (dir) => !!sent.get(dir)?.group;

/** Reads the group of every paired phone: part of each refresh, before the traces, whose texts depend on it. */
export async function refreshGroups() {
  if (!app.scanData || !app.davConnected) return;
  for (const pr of [...app.pairings]) {
    const dir = dirOf(pr.sealedPath);
    const got = await loader.readGroup(findNode(app.scanData.tree, dir), pr);
    if (!app.davConnected || !app.pairings.includes(pr)) continue; // forgotten or signed out meanwhile
    if (got) sent.set(dir, got); else sent.delete(dir);
  }
  renderGroups();
}

/** Forgets the group of one phone, or of all of them, here and in the loader. */
export function forgetGroups(dir = null) {
  loader.forgetGroups(dir);
  if (dir) sent.delete(dir); else sent.clear();
  renderGroups();
}

/** A member is drawn on a white disc with the name below; the owner's own phones have neither. */
function memberIcon(m) {
  const style = DEVICE_STYLES[m.style];
  return L.divIcon({
    className: 'frog-icon group-icon',
    html: `<span class="group-disc" style="border-color:${style.stroke}">${frogSvg(style, 27, 24)}</span><span class="group-name">${escHtml(memberName(m))}</span>`,
    iconSize: [38, 38], iconAnchor: [19, 19], popupAnchor: [0, -18],
  });
}

function popupHtml(g, m, ev, now) {
  const acc = m.accM ? `, ±${Math.round(m.accM)} m` : '';
  const late = groupLateText(g, now);
  return `<b>${escHtml(memberName(m))}</b><br>${escHtml(g.name ? t('group_member_of', { group: g.name }) : t('group_member'))}<br>${escHtml(ageText(m.t, now) + acc)}`
    + (ev ? `<p class="popup-status ${escHtml(ev.tone)}">${escHtml(statusSentenceOf(ev))}</p>` : '')
    + (late ? `<p class="popup-status">${escHtml(late)}</p>` : '');
}

function drawMember(g, m, ev, now) {
  const look = m.style + '|' + memberName(m);
  let mk = markers.get(m.id);
  if (!mk) {
    mk = L.marker([m.lat, m.lon], { icon: memberIcon(m), keyboard: false }).bindPopup('').addTo(map);
    markers.set(m.id, mk);
  } else {
    if (!mk.getLatLng().equals([m.lat, m.lon])) mk.setLatLng([m.lat, m.lon]);
    if (mk._look !== look) mk.setIcon(memberIcon(m));
  }
  mk._look = look;
  const html = popupHtml(g, m, ev, now);
  if (mk._html !== html) { mk._html = html; mk.setPopupContent(html); }
  dimMarker(ev, mk);
}

function rowHtml(m, ev, now) {
  const off = hidden.has(m.id), name = memberName(m);
  const warning = ev && ev.badge ? t('status_warning', { text: statusSentenceOf(ev) }) : '';
  return `<li class="group-row${off ? ' off' : ''}" data-id="${escHtml(m.id)}">
    <button class="group-eye" aria-pressed="${!off}" title="${escHtml(t(off ? 'dev_show_title' : 'dev_hide_title'))}" aria-label="${escHtml(t(off ? 'dev_show_aria' : 'dev_hide_aria', { name }))}">${off ? '🙈' : '👁'}</button>
    <button class="group-pick" title="${escHtml(t('group_pick_title'))}">${frogSvg(DEVICE_STYLES[m.style], 30, 27)}<span class="dev-txt"><b>${escHtml(name)}</b><small>${escHtml(ageText(m.t, now))}</small></span>${warning ? `<span class="group-warn" role="img" aria-label="${escHtml(warning)}" title="${escHtml(warning)}">!</span>` : ''}</button>
  </li>`;
}

const noteText = { older: () => t('group_older'), unreadable: () => t('group_unreadable') };

/** Draws the members and the list again from what is in memory: after a refresh, and every 5 s for the ages. */
export function renderGroups() {
  const now = Date.now();
  const on = appMode === 'murena';
  const groups = mergeGroups([...sent.values()].map((s) => s.group).filter(Boolean));
  const notes = [...new Set([...sent.values()].map((s) => s.note).filter(Boolean))];

  const drawn = new Set(), known = new Set();
  const lists = groups.map((g) => {
    const rows = g.members.map((m) => {
      const ev = memberStatus(m, now);
      known.add(m.id);
      if (on && !hidden.has(m.id)) { drawMember(g, m, ev, now); drawn.add(m.id); }
      return rowHtml(m, ev, now);
    });
    const late = groupLateText(g, now);
    return (g.name ? `<h3>${escHtml(g.name)}</h3>` : '') + (late ? `<p class="hint">${escHtml(late)}</p>` : '')
      + (rows.length ? `<ul class="dev-list">${rows.join('')}</ul>` : `<p class="hint">${escHtml(t('group_empty'))}</p>`);
  });
  for (const [id, mk] of [...markers]) if (!drawn.has(id)) { map.removeLayer(mk); markers.delete(id); }
  for (const id of [...hidden]) if (!known.has(id)) hidden.delete(id);

  $('groupSection').hidden = !on || !(groups.length || notes.length);
  const html = notes.map((n) => `<p class="group-note">${escHtml(noteText[n]())}</p>`).join('') + lists.join('');
  if (html === shownList) return;
  shownList = html;
  const host = $('groupList'), scroll = host.scrollTop, at = document.activeElement;
  const focused = host.contains(at) && at.closest('.group-row') ? `[data-id="${at.closest('.group-row').dataset.id}"] .${at.classList[0]}` : null;
  host.innerHTML = html;
  host.scrollTop = scroll;
  if (focused) host.querySelector(focused)?.focus({ preventScroll: true });
}

/** The map goes to this member and stays there, instead of following the owner's phone. */
function centreOn(id) {
  hidden.delete(id);
  renderGroups();
  const mk = markers.get(id);
  if (!mk) return;
  if ($('mapWrap').hidden) { showView('map'); map.invalidateSize(); }
  app.followPosition = false;
  updateFollowBtn();
  map.setView(mk.getLatLng(), Math.max(map.getZoom(), 14), { animate: false });
  mk.openPopup();
}

$('groupList').onclick = (e) => {
  const li = e.target.closest('.group-row');
  if (!li) return;
  const { id } = li.dataset;
  if (e.target.closest('.group-pick')) centreOn(id);
  else if (e.target.closest('.group-eye')) { if (!hidden.delete(id)) hidden.add(id); renderGroups(); }
};

setInterval(() => { if (sent.size) renderGroups(); }, 5000);
