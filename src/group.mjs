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
export const GROUP_LATE_MS = 45 * 60000; // a phone that works sends the group again after about 20 minutes: after this, a line says it is silent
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
  if (x.v !== undefined && !(Number.isFinite(x.v) && x.v <= 1)) return null; // a later version: the age only
  const status = { v: 1 };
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

/** An opened group.sealed as { exportedAt, key, name, self, members }; null when it is not one that this viewer knows. */
export function readGroupFile(env) {
  if (!isObject(env) || env.v !== 1 || env.kind !== 'hopmap-group' || !isObject(env.group) || !isKey(env.group.key)) return null;
  return {
    exportedAt: Number.isFinite(env.exportedAt) ? env.exportedAt : null,
    key: env.group.key,
    name: cleanName(env.group.name),
    self: (Array.isArray(env.group.self) ? env.group.self : []).filter(isKey).slice(0, 2), // the sender, as other phones list it
    members: (Array.isArray(env.members) ? env.members : []).map(readMember).filter(Boolean),
  };
}

/**
 * What to show of the files of all paired phones: one entry per group.
 *  - Who is listed: the members of the file written last, so that someone who stopped sharing does not stay because of an older file;
 *    never a paired phone itself (`self` of its file): it is on the map with its trace.
 *  - Each of them once, with the newest position of all files.
 * @returns [{ key, name, exportedAt, members: [{ id, ...member }] }]; id is unique over all groups
 */
export function mergeGroups(contents) {
  const groups = new Map(); // key -> the files of that group, the last written first
  for (const c of [...contents].sort((a, b) => (b.exportedAt ?? 0) - (a.exportedAt ?? 0))) groups.set(c.key, [...(groups.get(c.key) ?? []), c]);
  const byName = (a, b) => (a.name ?? '\uffff').localeCompare(b.name ?? '\uffff') || (a.key < b.key ? -1 : 1);
  return [...groups].map(([key, files]) => {
    const own = new Set(files.flatMap((c) => c.self));
    const listed = new Set(files[0].members.map((m) => m.key).filter((k) => !own.has(k)));
    const members = [...listed].map((k) => {
      const all = files.flatMap((c) => c.members.filter((m) => m.key === k));
      const newest = all.reduce((a, b) => (b.t > a.t ? b : a));
      return { ...newest, id: key + '-' + k, name: newest.name ?? all.find((m) => m.name)?.name ?? null };
    });
    return { key, name: files.find((c) => c.name)?.name ?? null, exportedAt: files[0].exportedAt, members: members.sort(byName) };
  }).sort(byName);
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
