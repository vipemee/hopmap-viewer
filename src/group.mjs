/**
 * The group as the paired phone sends it: the last position of each member (hopmap docs/VIEWER-GROUP.md, SPEC v1).
 * Pure: reads the opened file, merges what several phones sent, says how old a position is. No DOM (test/group.test.mjs).
 *
 * These are positions of other people: they live in memory only, never in a file, a saved setting, an export or a log.
 */
import { evaluateStatus, SKEW_MS } from './status-report.mjs';
import { STYLE_COUNT } from './style-assign.mjs';
import { fmtClock, fmtSpan } from './clock-text.mjs';
import { t } from './i18n/index.mjs';

export const GROUP_FILE = 'group.sealed';
export const GROUP_LATE_MS = 30 * 60000; // after that, a line says when the phone last sent the group
const DAY_MS = 24 * 3600000;
const NAME_MAX = 40;

const STATUS_NUMBERS = ['at', 'stillSince', 'lastFixAt', 'lastCheckTs', 'declaredMs', 'nextNewsBy', 'reasonSince'];
const STATUS_WORDS = ['state', 'lastCheckSrc', 'reason', 'gasp'];

const isObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const isKey = (x) => typeof x === 'string' && /^[0-9a-f]{16}$/.test(x);
const within = (x, limit) => Number.isFinite(x) && Math.abs(x) <= limit;

/** A name to show, or null. Control characters and those that turn the direction of the text around are left out. */
function cleanName(x) {
  if (typeof x !== 'string') return null;
  const s = x.replace(/[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu, ' ').replace(/\s+/g, ' ').trim();
  return [...s].slice(0, NAME_MAX).join('').trim() || null;
}

/** The fields of the contract and nothing else: a battery level that should not be there is not read. */
function readStatus(x) {
  if (!isObject(x) || !Number.isFinite(x.at)) return null;
  const status = { v: 1 }; // the file has the fields of hopmap_status without its version
  for (const k of STATUS_NUMBERS) if (Number.isFinite(x[k])) status[k] = x[k];
  for (const k of STATUS_WORDS) if (typeof x[k] === 'string') status[k] = x[k];
  return status;
}

function readMember(x) {
  if (!isObject(x) || !isKey(x.key) || !Number.isFinite(x.t) || x.t <= 0 || !within(x.lat, 90) || !within(x.lon, 180)) return null;
  return {
    key: x.key,
    name: cleanName(x.name),
    style: Number.isInteger(x.style) && x.style >= 0 && x.style < STYLE_COUNT ? x.style : 0,
    t: x.t, lat: x.lat, lon: x.lon,
    accM: Number.isFinite(x.accM) && x.accM > 0 ? x.accM : null,
    status: readStatus(x.status),
  };
}

/** An opened group.sealed as { exportedAt, key, name, members }; null when it is not one that this viewer knows. */
export function readGroupFile(env) {
  if (!isObject(env) || env.v !== 1 || env.kind !== 'hopmap-group' || !isObject(env.group) || !isKey(env.group.key)) return null;
  return {
    exportedAt: Number.isFinite(env.exportedAt) ? env.exportedAt : null,
    key: env.group.key,
    name: cleanName(env.group.name),
    members: (Array.isArray(env.members) ? env.members : []).map(readMember).filter(Boolean),
  };
}

/**
 * What to show of the files of all paired phones: one entry per group, each member once with the newest position.
 * @returns [{ key, name, exportedAt, members: [{ id, ...member }] }]; id is unique over all groups
 */
export function mergeGroups(contents) {
  const groups = new Map();
  // The last phone that wrote comes first: its name of the group is the one shown, and it wins between equal positions.
  for (const c of [...contents].sort((a, b) => (b.exportedAt ?? 0) - (a.exportedAt ?? 0))) {
    let g = groups.get(c.key);
    if (!g) groups.set(c.key, g = { key: c.key, name: null, exportedAt: c.exportedAt, members: new Map() });
    g.name ??= c.name;
    for (const m of c.members) {
      const had = g.members.get(m.key);
      if (!had || m.t > had.t) g.members.set(m.key, { ...m, id: c.key + '-' + m.key, name: m.name ?? had?.name ?? null });
    }
  }
  const byName = (a, b) => (a.name ?? '\uffff').localeCompare(b.name ?? '\uffff') || (a.key < b.key ? -1 : 1);
  return [...groups.values()].map((g) => ({ ...g, members: [...g.members.values()].sort(byName) })).sort(byName);
}

export const memberName = (m) => m.name ?? t('group_member');

/** How old the position is, always from its own time. A time ahead of this computer's clock is given as it is. */
export function ageText(ms, nowMs) {
  const age = nowMs - ms;
  if (age < -SKEW_MS) return t('group_dated', { at: fmtClock(ms, nowMs) });
  if (age >= 2 * DAY_MS) return t('group_days_ago', { n: Math.floor(age / DAY_MS) });
  return t('group_ago', { ago: fmtSpan(age) });
}

/** The status of a member by the same rules as a phone of the owner; null when there is nothing to say but the age. */
export function memberStatus(m, nowMs) {
  const ev = m.status && evaluateStatus(m.status, { nowMs, lastNewsMs: m.t, lastSeenMs: m.t });
  return ev && ev.kind !== 'old_phone' ? ev : null;
}

/** When the phone last sent the group, once that is long ago; '' before. */
export function groupLateText(g, nowMs) {
  return g.exportedAt !== null && nowMs - g.exportedAt > GROUP_LATE_MS ? t('group_late', { at: fmtClock(g.exportedAt, nowMs) }) : '';
}
