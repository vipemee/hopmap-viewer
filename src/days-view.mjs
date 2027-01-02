/**
 * V-D1, V-D4, V-D6: the Days and Stats pages (DOM only; every decision comes from src/days.mjs).
 * Same spirit as the phone (hopmap docs/DAYS-UX.md): one level per page, detail on click, plain words.
 * Wording is a PROPOSAL.
 *
 * createDaysView({ el, model(), actions }) -> { render() }
 *   model() -> { days: Map|null (null = no phone selected), noFiles: bool, minimum: bool (V-M1), today, hasTrace }
 *   actions: { showRange(from, to), exportDay(day), exportTrip(day, trip), exportRange(), say(text) }
 */
import {
  dayRows, dayActivities, dayTimeline, tripCard, effectiveMode, fmtSecs, dayRange, daysBetween, statsFor, statsNote, statsRowText, statsDetail, stepsText, noDaysLine,
} from './days.mjs';
import { minimumText } from './data-mode.mjs';
import { t } from './i18n/index.mjs';
import { familyOf } from './activity-style.mjs';
import { monthGrid, monthRange, defaultMonth, addMonths, moveFocus, entryFocus, legend } from './calendar.mjs';

function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on') && typeof v === 'function') e[k] = v;
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
}

/** A small colour square of the activity family (V-U0). Decoration only: the text label is always next to it. */
export function actChip(mode) {
  return h('i', { class: 'act-chip', style: 'background:var(--act-' + familyOf(mode).id + ')', 'aria-hidden': 'true' });
}

/** Family names and times of a day, each with its colour and its text: "Walk 1 h 20 min". */
function activityText(day) {
  const acts = dayActivities(day);
  if (!acts.length) return null;
  return h('span', { class: 'day-acts' }, acts.map((a) => h('span', { class: 'day-act' }, h('i', { class: 'act-chip', style: 'background:var(--act-' + a.id + ')', 'aria-hidden': 'true' }), a.title + (a.s > 0 ? ' ' + fmtSecs(a.s) : ''))));
}

function plainLine(text) { return h('p', { class: 'days-plain', role: 'status' }, text); }

/** Rows that are buttons: reachable by keyboard, one line each. */
function rowButton(cls, kids, onclick, expanded) {
  return h('button', { class: 'day-row ' + cls, type: 'button', onclick, 'aria-expanded': expanded == null ? null : String(expanded) }, kids);
}

export function createDaysView({ el, model, actions }) {
  const state = { screen: 'list', date: null, open: null, speeds: false, view: 'calendar', month: null, selected: null, refocus: null };

  const nextOffset = (day, daysMap) => {
    const d = new Date(Date.UTC(+day.date.slice(0, 4), +day.date.slice(5, 7) - 1, +day.date.slice(8, 10)) + 86400000).toISOString().slice(0, 10);
    const n = daysMap.get(d);
    return n ? n.tz_offset_min : undefined;
  };

  function noSummaries(m) {
    const box = h('div', { class: 'card' });
    if (!m.days) { box.append(h('p', {}, t('days_no_phone'))); return box; }
    if (m.minimum) { box.append(plainLine(minimumText(m.group))); return box; }
    box.append(plainLine(noDaysLine()));
    box.append(h('p', { class: 'hint' }, t('days_none_hint')));
    if (m.hasTrace) box.append(h('button', { class: 'toggle', type: 'button', onclick: () => actions.exportRange() }, '⬇ ' + t('days_export_range')));
    return box;
  }

  function renderList(m) {
    const st = statsFor(m.days, 'all', m.today);
    const wrap = h('div');
    wrap.append(h('h2', { class: 'days-title' }, t('days_back'), st ? h('span', { class: 'hint days-period' }, st.label.toLowerCase()) : null));
    const rows = dayRows(m.days, m.today);
    if (!rows.length) {
      wrap.append(h('p', { class: 'hint' }, t('days_empty')));
      return wrap;
    }
    const sw = h('div', { class: 'stats-sel', role: 'group', 'aria-label': t('days_back') });
    for (const [k, label] of [['list', t('cal_view_list')], ['calendar', t('cal_view_calendar')]]) {
      sw.append(h('button', { class: 'chip' + (state.view === k ? ' on' : ''), type: 'button', 'aria-pressed': String(state.view === k), onclick: () => { state.view = k; render(); } }, label));
    }
    wrap.append(sw);
    if (state.view === 'calendar') { wrap.append(renderCalendar(m)); return wrap; }
    const list = h('div', { class: 'day-list' });
    for (const r of rows) {
      list.append(rowButton('', [h('b', {}, r.name), h('span', {}, r.text), activityText(r.day)], () => { state.screen = 'day'; state.date = r.date; state.open = null; state.speeds = false; render(); }));
    }
    wrap.append(list);
    return wrap;
  }

  /** Opens the timeline of a day (the second click on a selected day, or its button). */
  function openDay(date) { state.screen = 'day'; state.date = date; state.open = null; state.speeds = false; render(); }

  /** V-U1: month grid, one dot per activity family per recorded day (decisions in src/calendar.mjs). */
  function renderCalendar(m) {
    const range = monthRange(m.days, m.today);
    const box = h('div', { class: 'cal' });
    if (!range) return box;
    if (!state.month || state.month < range.first || state.month > range.last) state.month = defaultMonth(m.days) || range.last;
    const grid = monthGrid(state.month, m.days, m.today);
    const shift = (n) => { state.month = addMonths(state.month, n); state.selected = null; render(); };
    box.append(h('div', { class: 'days-nav cal-nav' },
      h('button', { class: 'mini', type: 'button', disabled: state.month <= range.first ? '' : null, 'aria-label': t('cal_prev_month'), onclick: () => shift(-1) }, '\u25C0'),
      h('b', { class: 'days-date', role: 'status', 'aria-live': 'polite' }, grid.title),
      h('button', { class: 'mini', type: 'button', disabled: state.month >= range.last ? '' : null, 'aria-label': t('cal_next_month'), onclick: () => shift(1) }, '\u25B6')));
    const focusDate = entryFocus(grid, state.selected);
    const table = h('table', { class: 'cal-grid', role: 'grid', 'aria-label': t('cal_grid', { month: grid.title }) });
    table.append(h('thead', {}, h('tr', {}, grid.weekdays.map((w) => h('th', { scope: 'col' }, w)))));
    const body = h('tbody');
    for (const week of grid.weeks) {
      const tr = h('tr');
      for (const c of week) {
        const kids = [h('span', { class: 'cal-num', 'aria-hidden': 'true' }, String(c.num))];
        if (c.state === 'recorded') {
          for (const d of c.dots) {
            kids.push(h('span', { class: 'cal-dot', 'aria-hidden': 'true', title: d.label,
              style: `grid-column:${(d.slot % 3) + 1};grid-row:${Math.floor(d.slot / 3) + 1};width:${d.size}px;height:${d.size}px;background:var(--act-${d.id})` }));
          }
        } else if (c.state === 'empty') kids.push(h('span', { class: 'cal-ring', 'aria-hidden': 'true', title: t('cal_no_trip') }));
        const cls = 'cal-cell ' + c.state + (c.inMonth ? '' : ' other-month') + (state.selected === c.date ? ' selected' : '');
        let cellEl;
        if (c.state === 'recorded' || c.state === 'empty') {
          cellEl = h('button', { class: cls, type: 'button', 'data-date': c.date, 'aria-label': c.label, 'aria-pressed': String(state.selected === c.date),
            tabindex: c.date === focusDate ? '0' : '-1',
            onclick: () => { if (state.selected === c.date) openDay(c.date); else { state.selected = c.date; state.refocus = c.date; render(); } },
            onkeydown: (ev) => {
              const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[ev.key];
              if (!step) return;
              ev.preventDefault();
              const to = moveFocus(grid, c.date, step);
              const target = to && table.querySelector('[data-date="' + to + '"]');
              if (target) { table.querySelectorAll('.cal-cell[tabindex="0"]').forEach((x) => x.setAttribute('tabindex', '-1')); target.setAttribute('tabindex', '0'); target.focus(); }
            } }, kids);
        } else cellEl = h('div', { class: cls, 'aria-label': c.label }, kids);
        tr.append(h('td', { role: 'gridcell' }, cellEl));
      }
      body.append(tr);
    }
    table.append(body);
    box.append(table);
    const sel = state.selected && m.days.get(state.selected);
    if (sel) {
      const r = dayRows(new Map([[state.selected, sel]]), m.today)[0];
      const card = h('div', { class: 'card cal-card', role: 'region', 'aria-label': r.name });
      card.append(h('h3', {}, r.name + ' (' + state.selected + ')'), h('p', {}, r.text));
      const acts = dayActivities(sel);
      if (acts.length) card.append(h('p', { class: 'day-acts' }, acts.map((a) => h('span', { class: 'day-act' }, h('i', { class: 'act-chip', style: 'background:var(--act-' + a.id + ')', 'aria-hidden': 'true' }), a.title + ' ' + fmtSecs(a.s)))));
      card.append(h('div', { class: 'days-actions' }, h('button', { class: 'mini', type: 'button', onclick: () => openDay(state.selected) }, t('cal_open_timeline'))), h('p', { class: 'hint' }, t('cal_card_hint')));
      box.append(card);
    }
    const lg = legend();
    box.append(h('div', { class: 'cal-legend' },
      h('p', { class: 'day-acts' }, lg.families.map((f) => h('span', { class: 'day-act' }, h('i', { class: 'act-chip', style: 'background:var(--act-' + f.id + ')', 'aria-hidden': 'true' }), f.title))),
      h('p', { class: 'day-acts' }, h('span', {}, t('cal_legend_size')), lg.sizes.map((s) => h('span', { class: 'day-act' }, h('i', { class: 'cal-size', style: `width:${s.size}px;height:${s.size}px`, 'aria-hidden': 'true' }), s.text))),
      h('p', { class: 'hint' }, t('cal_legend_ring'))));
    return box;
  }

  function renderDay(m) {
    const day = m.days.get(state.date);
    if (!day) { state.screen = 'list'; return renderList(m); }
    const dates = [...m.days.keys()].sort();
    const i = dates.indexOf(state.date);
    const go = (d) => { state.date = d; state.open = null; state.speeds = false; render(); };
    const wrap = h('div');
    const rng = dayRange(day, nextOffset(day, m.days));
    wrap.append(h('div', { class: 'days-nav' },
      h('button', { class: 'mini', type: 'button', onclick: () => { state.screen = 'list'; render(); } }, '◀ ' + t('days_back')),
      h('button', { class: 'mini', type: 'button', disabled: i <= 0 ? '' : null, 'aria-label': t('days_prev'), onclick: () => go(dates[i - 1]) }, '◀'),
      h('b', { class: 'days-date' }, dayRows(new Map([[day.date, day]]), m.today)[0].name + (daysBetween(day.date, m.today) > 1 ? '' : ' (' + day.date + ')')),
      h('button', { class: 'mini', type: 'button', disabled: i >= dates.length - 1 ? '' : null, 'aria-label': t('days_next'), onclick: () => go(dates[i + 1]) }, '▶')));
    if (day.atLeast === true) wrap.append(h('p', { class: 'hint' }, t('days_gap_day')));
    wrap.append(h('div', { class: 'days-actions' },
      h('button', { class: 'mini', type: 'button', onclick: () => actions.showRange(rng.from, rng.to) }, t('days_show_on_map')),
      h('button', { class: 'mini', type: 'button', onclick: () => actions.exportDay(day) }, t('days_export_gpx'))));
    const rows = dayTimeline(day);
    if (!rows.length) wrap.append(h('p', { class: 'hint' }, t('days_day_empty')));
    const list = h('div', { class: 'day-list' });
    for (const r of rows) {
      if (r.kind === 'trip') {
        const open = state.open === r.key;
        list.append(rowButton('trip', [h('b', {}, actChip(effectiveMode(r.trip)), r.label), h('span', {}, r.when + ' - ' + r.detail)], () => { state.open = open ? null : r.key; state.speeds = false; render(); }, open));
        if (open) list.append(renderTripCard(day, r.trip));
      } else {
        list.append(rowButton('stay', [h('b', {}, r.label), h('span', {}, r.when)], () => actions.showRange(r.start, r.end)));
      }
    }
    wrap.append(list);
    return wrap;
  }

  function renderTripCard(day, trip) {
    const c = tripCard(trip, day.tz_offset_min || 0);
    const card = h('div', { class: 'card trip-card' });
    card.append(h('h3', {}, actChip(effectiveMode(trip)), c.title));
    card.append(h('button', { class: 'linklike', type: 'button', 'aria-expanded': String(state.speeds), onclick: () => { state.speeds = !state.speeds; render(); } },
      c.numbers + (c.steps ? ' - ' + c.steps : '')));
    if (state.speeds && c.speeds) card.append(h('p', { class: 'hint' }, c.speeds));
    card.append(h('p', { class: 'hint' }, c.origin));
    if (c.merged) card.append(h('p', { class: 'hint' }, c.merged));
    if (c.partial) card.append(h('p', { class: 'hint' }, t('days_gap_trip')));
    card.append(h('div', { class: 'days-actions' },
      h('button', { class: 'mini', type: 'button', onclick: () => actions.showRange(trip.start, trip.end) }, t('days_show_on_map')),
      h('button', { class: 'mini', type: 'button', onclick: () => actions.exportTrip(day, trip) }, t('days_export_gpx'))));
    return card;
  }

  function render() {
    const m = model();
    el.textContent = '';
    if (!m.days || m.noFiles) { el.append(h('h2', { class: 'days-title' }, t('days_back')), noSummaries(m)); return; }
    if (!m.days.size) { el.append(h('h2', { class: 'days-title' }, t('days_back')), h('p', { class: 'hint' }, t('days_empty'))); return; }
    el.append(state.screen === 'day' ? renderDay(m) : renderList(m));
    if (state.refocus) { const b = el.querySelector('[data-date="' + state.refocus + '"]'); state.refocus = null; if (b) b.focus(); }
  }
  return { render };
}

export function createStatsView({ el, model }) {
  const state = { period: 'all', open: null };

  function render() {
    const m = model();
    el.textContent = '';
    el.append(h('h2', { class: 'days-title' }, t('stats_title')));
    if (!m.days) { el.append(h('p', { class: 'hint' }, t('stats_no_phone'))); return; }
    if (m.noFiles) { el.append(h('div', { class: 'card' }, plainLine(m.minimum ? minimumText(m.group) : noDaysLine()))); return; }
    const sel = h('div', { class: 'stats-sel', role: 'group', 'aria-label': t('stats_period_aria') });
    for (const [k, label] of [['week', t('stats_week')], ['month', t('stats_month')], ['all', t('stats_all')]]) {
      sel.append(h('button', { class: 'chip' + (state.period === k ? ' on' : ''), type: 'button', 'aria-pressed': String(state.period === k), onclick: () => { state.period = k; state.open = null; render(); } }, label));
    }
    el.append(sel);
    const st = statsFor(m.days, state.period, m.today);
    if (!st || (!st.rows.length && !st.steps)) { el.append(h('p', { class: 'hint' }, t('stats_empty'))); return; }
    el.append(h('p', { class: 'stats-period' }, st.label));
    const note = statsNote(st);
    if (note) el.append(h('p', { class: 'hint' }, note));
    const list = h('div', { class: 'day-list' });
    for (const r of st.rows) {
      const open = state.open === r.key;
      const bar = h('i', { class: 'stats-bar', style: `width:${Math.max(2, Math.round(r.share * 100))}%;background:var(--act-${familyOf(r.key).id})` });
      list.append(rowButton('stat', [h('b', {}, actChip(r.key), r.label), h('span', {}, statsRowText(r, st.atLeast)), h('span', { class: 'stats-bar-box', 'aria-hidden': 'true' }, bar)],
        () => { state.open = open ? null : r.key; render(); }, open));
      if (open) list.append(h('p', { class: 'hint stats-detail' }, statsDetail(r)));
    }
    if (st.steps) list.append(h('div', { class: 'day-row stat static' }, h('b', {}, t('stats_steps_label')), h('span', {}, stepsText(st.steps))));
    el.append(list);
  }
  return { render };
}
