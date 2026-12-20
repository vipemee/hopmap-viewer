(() => {
  // src/decrypt.js
  var MAGIC = "FNDMKEY1";
  var PBKDF2_ITERATIONS = 6e5;
  var TRACE_KINDS = ["hopmap-trace", "findme-trace"];
  function toU8(x) {
    return x instanceof Uint8Array ? x : new Uint8Array(x);
  }
  async function unsealKeystore(sealedBytes, passphrase) {
    const buf = toU8(sealedBytes);
    if (buf.length < 8 + 16 + 12 + 16) {
      const e = new Error(`The sealed file is empty or incomplete (${buf.length} bytes): the phone may still be uploading it.`);
      e.name = "TruncatedSealError";
      throw e;
    }
    const magic = new TextDecoder().decode(buf.slice(0, 8));
    if (magic !== MAGIC) throw new Error("Unknown sealed file format");
    const salt = buf.slice(8, 24);
    const iv = buf.slice(24, 36);
    const ciphertext = buf.slice(36);
    const keyMaterial = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(passphrase),
      "PBKDF2",
      false,
      ["deriveKey"]
    );
    const key = await crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
      keyMaterial,
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt"]
    );
    let plain;
    try {
      plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
    } catch (e) {
      throw new Error("This trace was sealed for another pairing. Pair this desktop again: HopMap \u2192 Settings \u2192 \u201CPair a desktop app\u2026\u201D.");
    }
    const text2 = new TextDecoder().decode(plain);
    try {
      return JSON.parse(text2);
    } catch (e) {
      throw new Error("Decrypted, but the content is not a trace (old format). Update the phone app and pair again.");
    }
  }
  function traceSets(envelope) {
    if (!envelope || !TRACE_KINDS.includes(envelope.kind)) {
      throw new Error("Unknown sealed content (kind=" + (envelope && envelope.kind) + ")");
    }
    if (Array.isArray(envelope.filtered)) {
      const hasRaw = Array.isArray(envelope.raw);
      return { filtered: envelope.filtered, raw: hasRaw ? envelope.raw : [], noRaw: !hasRaw };
    }
    if (Array.isArray(envelope.features)) {
      return { filtered: envelope.features, raw: envelope.features, noRaw: false };
    }
    throw new Error("Unknown sealed content (no trace)");
  }

  // src/watch-request.mjs
  var enc = new TextEncoder();
  var dec = new TextDecoder();
  var MAGIC2 = "HMW1";
  var KIND_REQUEST = 1;
  var KIND_STATUS = 2;
  var WATCH_FILE = "watch.req";
  var STATUS_FILE = "status.sealed";
  var HKDF_SALT = "HopMap-watch-v1";
  var INFO_PREFIX = { [KIND_REQUEST]: "watch.req|", [KIND_STATUS]: "status.sealed|" };
  var PAD_BLOCK = 256;
  var LEASE_MS = 6e5;
  var RENEW_WHEN_LEFT_MS = LEASE_MS / 2;
  var MIN_WRITE_GAP_MS = 6e4;
  var SESSION_MAX_MS = 30 * 6e4;
  var POLL_WATCHING_MS = 3e4;
  var POLL_IDLE_MS = 6e4;
  var hexOf = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  async function aesKey(passphrase, kind, deviceId, usage, subtle) {
    const base = await subtle.importKey("raw", enc.encode(passphrase), "HKDF", false, ["deriveKey"]);
    return subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: enc.encode(HKDF_SALT), info: enc.encode(INFO_PREFIX[kind] + deviceId) },
      base,
      { name: "AES-GCM", length: 256 },
      false,
      [usage]
    );
  }
  function aadOf(kind, deviceId) {
    const id = enc.encode(deviceId);
    const out = new Uint8Array(MAGIC2.length + 1 + id.length);
    out.set(enc.encode(MAGIC2), 0);
    out[MAGIC2.length] = kind;
    out.set(id, MAGIC2.length + 1);
    return out;
  }
  function padJson(obj) {
    const base = JSON.stringify({ ...obj, _pad: "" });
    const n = enc.encode(base).length;
    const fill = (PAD_BLOCK - n % PAD_BLOCK) % PAD_BLOCK;
    return JSON.stringify({ ...obj, _pad: " ".repeat(fill) });
  }
  async function sealWatchFile(kind, obj, passphrase, deviceId, { subtle = globalThis.crypto.subtle, random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)), pad = true } = {}) {
    if (!INFO_PREFIX[kind]) throw new Error("unknown kind");
    const nonce = random(12);
    const key = await aesKey(passphrase, kind, deviceId, "encrypt", subtle);
    const text2 = pad ? padJson(obj) : JSON.stringify(obj);
    const ct = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: aadOf(kind, deviceId) }, key, enc.encode(text2)));
    const out = new Uint8Array(4 + 1 + 12 + ct.length);
    out.set(enc.encode(MAGIC2), 0);
    out[4] = kind;
    out.set(nonce, 5);
    out.set(ct, 17);
    return out;
  }
  async function openWatchFile(bytes, kind, passphrase, deviceId, { subtle = globalThis.crypto.subtle } = {}) {
    try {
      const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      if (b.length < 17 + 16) return null;
      if (dec.decode(b.subarray(0, 4)) !== MAGIC2 || b[4] !== kind) return null;
      const key = await aesKey(passphrase, kind, deviceId, "decrypt", subtle);
      const pt = await subtle.decrypt({ name: "AES-GCM", iv: b.subarray(5, 17), additionalData: aadOf(kind, deviceId) }, key, b.subarray(17));
      const obj = JSON.parse(dec.decode(pt));
      return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : null;
    } catch (e) {
      return null;
    }
  }
  function buildRequest(nowMs, prevIssuedAt, { random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)), leaseMs = LEASE_MS } = {}) {
    const issuedAt = Math.max(nowMs, (Number.isFinite(prevIssuedAt) ? prevIssuedAt : 0) + 1);
    return { v: 1, kind: "watch", req: hexOf(random(16)), issuedAt, expiresAt: issuedAt + leaseMs, from: "viewer" };
  }
  function newLease() {
    return { active: false, sessionStart: 0, firstSentAt: 0, lastWriteAt: 0, lastIssuedAt: 0, leaseEnd: 0, reqs: [], end: null };
  }
  function leaseStart(st, nowMs) {
    if (st.active) return { st, action: null };
    if (st.lastWriteAt && nowMs - st.lastWriteAt < MIN_WRITE_GAP_MS) return { st: { ...st }, action: null, tooSoon: true };
    return { st: { ...st, active: true, sessionStart: nowMs, firstSentAt: 0, reqs: [], end: null }, action: "write" };
  }
  function leaseWritten(st, nowMs, req) {
    return { ...st, lastWriteAt: nowMs, lastIssuedAt: req.issuedAt, leaseEnd: req.expiresAt, firstSentAt: st.firstSentAt || nowMs, reqs: [...st.reqs, req.req].slice(-50) };
  }
  function leaseStop(st, reason = "stopped") {
    if (!st.active) return { st, action: null };
    return { st: { ...st, active: false, end: reason }, action: "delete" };
  }
  function answerFor(st, status) {
    const w = status && status.watch;
    if (!w || typeof w !== "object" || typeof w.req !== "string" || !st.reqs.includes(w.req)) return null;
    return w;
  }
  function leaseTick(st, nowMs, answer) {
    if (!st.active) return { st, action: null };
    if (answer && answer.state === "refused") return leaseStop(st, "refused");
    if (answer && answer.state === "rate_limited") return leaseStop(st, "rate_limited");
    if (nowMs - st.sessionStart >= SESSION_MAX_MS) return leaseStop(st, "session_cap");
    const answered = !!(answer && (answer.state === "active" || answer.answeredAt));
    if (!answered && st.firstSentAt && nowMs - st.firstSentAt >= LEASE_MS) return leaseStop(st, "no_answer");
    const left = st.leaseEnd - nowMs;
    if (left < RENEW_WHEN_LEFT_MS && nowMs - st.lastWriteAt >= MIN_WRITE_GAP_MS) return { st, action: "write" };
    return { st, action: null };
  }
  function leaseView(st, nowMs, answer) {
    if (st.active) {
      if (answer && (answer.state === "active" || answer.answeredAt)) return { name: "answered", answeredAt: answer.answeredAt || null, sentAt: st.firstSentAt, until: st.leaseEnd };
      return { name: "sent", sentAt: st.firstSentAt, until: st.leaseEnd };
    }
    if (!st.end) return { name: "idle" };
    if (st.end === "refused" || st.end === "rate_limited" || st.end === "no_answer") return { name: st.end, sentAt: st.firstSentAt };
    if (st.end === "session_cap") return { name: "expired", sentAt: st.firstSentAt };
    return { name: nowMs > st.leaseEnd ? "expired" : "stopped", sentAt: st.firstSentAt };
  }
  function pickStatus(current2, incoming) {
    if (!incoming || typeof incoming !== "object" || incoming.v !== 1 || incoming.kind !== "status") return current2 || null;
    if (!Number.isFinite(incoming.seq) || !Number.isFinite(incoming.at)) return current2 || null;
    if (current2 && Number.isFinite(current2.seq) && incoming.seq < current2.seq) return current2;
    return incoming;
  }
  function watchFix(status) {
    const w = status && status.watch, f = status && status.fix;
    if (!w || w.state !== "active" || !f) return null;
    if (![f.t, f.lat, f.lon].every(Number.isFinite) || Math.abs(f.lat) > 90 || Math.abs(f.lon) > 180) return null;
    return { t: f.t, lat: f.lat, lon: f.lon, accM: Number.isFinite(f.accM) ? f.accM : null };
  }

  // src/clock-text.mjs
  var two = (n) => String(n).padStart(2, "0");
  function fmtClock(ms, nowMs = Date.now()) {
    if (!Number.isFinite(ms)) return "";
    const d = new Date(ms), n = new Date(nowMs);
    const hm = two(d.getHours()) + ":" + two(d.getMinutes());
    const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
    return sameDay ? hm : two(d.getDate()) + "." + two(d.getMonth() + 1) + " " + hm;
  }
  function fmtSpan(ms, { approx = false } = {}) {
    const v = Number.isFinite(ms) && ms > 0 ? ms : 0;
    const s = Math.round(v / 1e3);
    let out;
    if (s < 90) out = s + " s";
    else if (v < 90 * 6e4) out = Math.round(v / 6e4) + " min";
    else {
      const m = Math.round(v / 6e4);
      out = Math.floor(m / 60) + " h " + two(m % 60);
    }
    return (approx ? "~" : "") + out;
  }

  // src/i18n/en.mjs
  var en_default = {
    "pair.err.expired": "The QR code expired before the phone answered. On the phone, open HopMap \u2192 Settings \u2192 \u201CPair a desktop app\u2026\u201D, check that it is signed in to the same Murena account, then try again.",
    "pair.err.unreadable": "Pairing failed: unreadable answer from the phone. Try again.",
    "pair.err.sealTimeout": "The phone did not publish the trace for this desktop within {minutes} minutes. On the phone, tap \u201CMatches\u201D when both codes are equal, and check that it is online. Then try again.",
    "pair.err.clockAhead": "This computer's clock is about {minutes} min ahead of the server's: the phone refuses a code with a wrong time. Fix the date and time (enable automatic time) and try again.",
    "unpair.autoForgotten": "This phone unpaired this desktop; its data was removed. Pair again with the link button (\u{1F517}).",
    "unpair.copyDeleted": 'The phone removed its copy of the trace from the server (for example after "Delete all my trace"): nothing is shown. The pairing is kept; the trace comes back when the phone uploads a new copy.',
    "unpair.missingCopy": 'The viewer copy of this phone is missing on the server (the key is kept, the last trace stays on screen). If you unpaired this desktop on a phone with an older app, use Advanced > "Forget this phone"; otherwise the phone will upload a new copy.',
    "pair.err.clockBehind": "This computer's clock is about {minutes} min behind the server's: the phone refuses a code with a wrong time. Fix the date and time (enable automatic time) and try again.",
    "pair.countdown": "This code expires in {time}",
    // V-F7: watch request (hopmap docs/WATCH-REQUEST.md, STATUS-REPORT.md section 5). PROPOSAL wording, owner decision q3 pending.
    "watch_sent": "Request sent at {at}; the phone checks at the latest every {every}.",
    "watch_answered": "Answered at {at}.",
    "watch_no_answer": "No answer after {minutes} min. The phone may be asleep, offline or running an older version.",
    "watch_refused": "This phone refuses watch requests (setting on the phone).",
    "watch_rate_limited": "The phone limits how long it can be watched; try again later.",
    // Viewer-only keys (not in the shared doc)
    "watch_button": "Request position now",
    "watch_button_stop": "Stop requesting",
    "watch_button_hint": "Asks the phone for frequent updates for about 10 minutes (renewed while this window stays open). Nothing is sent in clear; the first answer can take a few minutes.",
    "watch_slow": "Asked the phone for frequent updates; the first answer can take a few minutes.",
    "watch_until": "Frequent updates until {until}.",
    "watch_expired": "The request ended; the phone is back to its normal schedule.",
    "watch_stopped": "Request withdrawn.",
    "watch_too_soon": "Wait a minute before asking again.",
    "watch_write_failed": "Could not send the request. Check the connection and try again.",
    "watch_fix_title": "Position asked from the phone",
    "watch_fix_popup": "At {at}{acc}.",
    // V-F9: status sentences (hopmap docs/STATUS-REPORT.md section 5). PROPOSAL wording, owner decision q3 pending.
    "status_here_still": "Here, still since {since} ({detail}).",
    // V-I4: the parts of {detail}; last seen = last accepted fix, last check = the phone's own last position check
    "status_detail_seen": "last seen {at}",
    "status_detail_check": "last check {at}",
    "status_detail_check_src": "last check {at}, {source}",
    "status_src_gps": "GPS",
    "status_src_approx": "approximate, not GPS",
    "status_detail_sent": "status sent {at}",
    "status_detail_fix_src": "last fix {source}",
    "status_probably_still": "Probably here, still since {since}; last check {at}.",
    "status_night_quiet": "Here, still since {since} (night mode, {detail}).",
    "status_warning": "Warning: {text}",
    "status_moving": "Moving, updated {ago} ago.",
    "status_overdue": "No news since {at} (expected every {every}). Last known: {laststate}. It may be in a tunnel or without network. Do not assume this is the current position.",
    "status_location_off": "Location is switched off on this phone since {since}.",
    "status_permission_missing": "HopMap has no location permission on this phone since {since}.",
    "status_recording_disabled": "Recording is switched off on this phone since {since}.",
    "status_battery_saver": "Battery saver is on since {since}: updates may be late.",
    "status_no_gps_fix": "No GPS signal since {since}: the phone only gets coarse positions, so the movement is unknown. Positions are kept when it finds the signal again.",
    "status_no_network": "The phone had no network from {since}; positions are kept on the phone and sent when it reconnects.",
    "status_upload_failing": "Uploads have been failing since {since}; positions are kept on the phone and sent when it works again.",
    "status_upload_failing_corrupt": "Uploads have been failing since {since}: a history file on the server is damaged; the phone is repairing it. Positions are kept on the phone.",
    "status_upload_failing_refused": "Uploads have been failing since {since}: the server refused them. Positions are kept on the phone and sent when it works again.",
    "status_last_gasp_battery_low": "Last message at {at}: battery low (about {pct} %). The phone may have switched off.",
    "status_last_gasp_battery_low_nopct": "Last message at {at}: battery low. The phone may have switched off.",
    "status_last_gasp_shutdown": "Last message at {at}: the phone was shutting down.",
    "status_last_gasp_location_off": "Last message at {at}: location was switched off.",
    "status_last_gasp_permission_revoked": "Last message at {at}: the location permission was revoked.",
    "status_unknown_old_phone": "Last seen {at}. (This phone does not announce its status.)",
    // Viewer-only keys (not in the shared doc): the "last known" state words and the dimmed marker
    "status_state_still": "still",
    "status_state_walking": "walking",
    "status_state_vehicle": "in a vehicle",
    "status_state_moving": "moving",
    "status_state_unknown": "unknown",
    "status_state_unknown_now": "Last news {at}. The movement is unknown, so this position is not necessarily current.",
    "status_not_current": "Last known position (not necessarily current)",
    // V-D1 to V-D6: days, trips, statistics, parking (hopmap docs/DAYS.md, DAYS-UX.md). PROPOSAL wording, owner decision pending.
    "days_none": "This phone does not send day summaries",
    "days_none_hint": "You can still show any period on the map (the date range in the right panel) and export it as a GPX file.",
    "days_no_phone": "Select a paired phone (Murena live) to see its days.",
    "days_empty": "No days yet. Days appear when the phone has recorded a trip.",
    "days_today": "Today",
    "days_yesterday": "Yesterday",
    "days_at_least_sp": "at least ",
    "days_at_least_no_trip": "at least: no trip recorded",
    "days_no_trip": "No trip",
    "days_place_all_day": "{place}, all day",
    "days_in_transit": "{dist} - {time} in transit",
    "days_steps": "{n} steps",
    "days_place": "Place {n}",
    "days_place_unnamed": "Place",
    "days_avg": "{v} km/h avg",
    "days_origin_chosen": "Chosen on the phone: {chosen}. The phone guessed {guess}.",
    "days_origin_guessed": "Guessed by the phone: {guess}. Corrections are made on the phone.",
    "days_gap_day": 'This day has gaps: totals are "at least".',
    "days_gap_trip": 'There is a gap in the recording: the distance and the time are "at least". The export is cut at the gap.',
    "days_merged": "{n} trips of the same activity shown as one",
    // V-U1: calendar of the Days tab
    "cal_view_list": "List",
    "cal_view_calendar": "Calendar",
    "cal_prev_month": "Previous month",
    "cal_next_month": "Next month",
    "cal_grid": "Calendar of {month}, one dot per activity and day",
    "cal_no_trip": "no trip",
    "cal_not_recorded": "nothing recorded",
    "cal_outside": "outside the recorded period",
    "cal_size_1": "under 15 min",
    "cal_size_2": "15 min to 1 h",
    "cal_size_3": "1 to 3 h",
    "cal_size_4": "over 3 h",
    "cal_legend_size": "Dot size is the time spent:",
    "cal_legend_ring": "A hollow ring is a recorded day without a trip. A day without a mark has nothing recorded.",
    "cal_open_timeline": "Open the timeline",
    "cal_card_hint": "Click the day again to open its timeline.",
    "days_day_empty": "Nothing recorded this day.",
    "days_back": "Days",
    "days_prev": "Previous day",
    "days_next": "Next day",
    "days_show_on_map": "Show on map",
    "days_export_gpx": "Export GPX",
    "days_export_range": "Export GPX of the shown range",
    "mode_walk": "Walk",
    "mode_run": "Run",
    "mode_bike": "Bike",
    "mode_vehicle": "Vehicle",
    "mode_car": "Car",
    "mode_train": "Train",
    "mode_bus": "Bus",
    "mode_tram": "Tram",
    "mode_other_vehicle": "Other vehicle",
    "mode_other": "Other",
    "gap_reason_location_off": "location was switched off",
    "gap_reason_permission_missing": "location permission was missing",
    "gap_reason_recording_off": "recording was off",
    "gap_reason_process_restarted": "the app was restarted",
    "gap_reason_alarm_late": "the phone was asleep",
    "gap_reason_service_overdue": "the phone was asleep",
    "gap_reason_timer_late": "the phone was asleep",
    "gap_reason_no_fix": "no position found",
    "gap_reason_no_gps_fix": "there was no GPS signal",
    "gap_reason_unknown": "reason unknown",
    "stats_title": "Stats",
    "stats_no_phone": "Select a paired phone (Murena live) to see its statistics.",
    "stats_empty": "Nothing to show yet.",
    "stats_week": "Week",
    "stats_month": "Month",
    "stats_all": "All",
    "stats_last_days": "Last {n} days",
    "stats_note_gap_one": '{n} day had gaps, so totals are "at least".',
    "stats_note_gap_many": '{n} days had gaps, so totals are "at least".',
    "stats_note_guess_one": "{n} trip is guessed.",
    "stats_note_guess_many": "{n} trips are guessed.",
    "stats_trips": "Trips {n}",
    "stats_mean": "Mean speed {v} km/h",
    "stats_typical": "Typical {v} km/h",
    "stats_fast": "Fast {v} km/h",
    "stats_slow": "Slow {v} km/h",
    "stats_steps_label": "Steps",
    "stats_steps": "mean {mean} a day - best {best}",
    "parking_popup": "Parked at {at} - {dist} from the phone position",
    "parking_popup_nodist": "Parked at {at}",
    "parking_group_popup": "Parked here {n} times: {times}",
    "parking_merge_label": "Group parking flags closer than",
    "parking_merge_unit": "m",
    // V-D7: waiting lines (plain text, shown only for a task longer than 0.4 s) and error lines
    "busy_opening": "Opening the phone copy... (the first time this can take about 30 seconds)",
    "busy_opening_n": "Opening the phone copy... {done} of {total} updates read",
    "busy_drawing": "Drawing the trace ({n} points)...",
    "busy_days": "Loading the day summaries...",
    "busy_days_n": "Loading the day summaries... {done} of {total}",
    "busy_gpx": "Building the GPX file...",
    "busy_refresh": "Reading your workspace...",
    "busy_forget": "Forgetting this phone...",
    "busy_import": "Reading the file...",
    "busy_pairing": "Pairing: saving the key and opening the phone copy...",
    "err_drawing": "Could not draw the trace: {error}",
    "err_days": "Could not load the day summaries ({error}). The trace is not affected; trying again at the next refresh.",
    "err_gpx": "Could not build the GPX file: {error}",
    "err_forget": "Could not forget this phone completely: {error}",
    "err_import": "Could not read the file: {error}",
    // V-U3: find a moment in the trace panel. Same wording as the phone (hopmap strings.xml find_moment_*, trace_gap_reason*), with {name} placeholders.
    "find_moment": "Find a moment",
    "find_moment_button": "Find",
    "find_moment_hint": "Pick a day and a time inside the period shown: the map goes to the closest recorded point.",
    "find_moment_empty": "No point recorded in this period",
    "find_moment_bad_input": "Enter a day and a time.",
    "find_moment_outside": "That time is outside the period shown. On that day pick between {from} and {to}.",
    "find_moment_outside_period": "That time is outside the period shown. Pick a moment between {from} and {to}.",
    "find_moment_exact": "A point was recorded exactly then.",
    "find_moment_before": "The closest point is {time} before what you asked.",
    "find_moment_after": "The closest point is {time} after what you asked.",
    "find_moment_gap": "Nothing was recorded between {from} (point {n1}) and {to} (point {n2}).",
    "find_moment_other_side": "The other side of the gap: point {n} at {time}",
    "find_moment_no_day": "No point was recorded on that day.",
    "find_moment_still": "The phone stayed here from {from} to {to}, so nothing is missing.",
    "find_moment_activity": "Activity then: {activity}",
    "find_moment_act_walking": "walking",
    "find_moment_act_vehicle": "in a vehicle",
    "find_moment_act_stopped": "still",
    "find_moment_popup": "Point {n}, {at}",
    "find_moment_accuracy": "accuracy about {m} m",
    "trace_gap_reason": "Before this point: {reason}",
    "trace_gap_reason_process_restarted": "the app had been stopped by the system or by you, then restarted",
    "trace_gap_reason_alarm_late": "the system delivered the wake-up late (sleep mode, app standby or battery optimisation)",
    "trace_gap_reason_service_overdue": "the app's own timer did not run in deep sleep, the system wake-up took over",
    "trace_gap_reason_timer_late": "the phone was in deep sleep and the app's timer ran late",
    "trace_gap_reason_location_off": "location was switched off",
    "trace_gap_reason_permission_missing": "the location permission was missing",
    "trace_gap_reason_recording_off": "recording was switched off",
    "trace_gap_reason_no_fix": "no usable position could be measured",
    "trace_gap_reason_no_gps_fix": "there was no GPS signal",
    "trace_gap_reason_unknown": "reason unknown",
    "gpx_done": "Downloaded {name}: {tracks} track(s)",
    "gpx_parts": ", exported in {parts} parts (there is a gap in the recording)",
    "gpx_local": ". Nothing was sent anywhere.",
    "gpx_none_day": "No trace points for this day on this computer: nothing to export.",
    "gpx_none_trip": "No trace points for this trip on this computer: nothing to export.",
    "gpx_none_range": "No trace points in the shown range: nothing to export."
  };

  // src/i18n/index.mjs
  var catalogues = { en: en_default };
  var current = "en";
  function pickLocale(requested) {
    for (const tag of [].concat(requested || [])) {
      const lang = String(tag).toLowerCase().split("-")[0];
      if (catalogues[lang]) return lang;
    }
    return "en";
  }
  function setLocale(lang) {
    current = catalogues[lang] ? lang : "en";
    return current;
  }
  function t(key, params) {
    const msg = (catalogues[current] && catalogues[current][key]) ?? en_default[key] ?? key;
    return String(msg).replace(/\{(\w+)\}/g, (m, name) => params && name in params ? String(params[name]) : m);
  }

  // src/status-report.mjs
  var SKEW_MS = 6e4;
  var DEFAULT_MOVING_DECLARED_MS = 3e5;
  var slackFor = (declaredMs) => Math.max(12e4, 0.75 * declaredMs);
  var CALM = /* @__PURE__ */ new Set(["none", "still", "night_quiet"]);
  var PROBLEM_KEY = {
    location_off: "status_location_off",
    permission_missing: "status_permission_missing",
    recording_disabled: "status_recording_disabled",
    battery_saver: "status_battery_saver",
    no_gps_fix: "status_no_gps_fix",
    no_network: "status_no_network",
    upload_failing: "status_upload_failing"
  };
  var UPLOAD_DETAIL_KEY = { corrupt: "status_upload_failing_corrupt", refused: "status_upload_failing_refused" };
  var NOT_CURRENT_REASONS = /* @__PURE__ */ new Set(["location_off", "permission_missing", "recording_disabled", "last_gasp", "upload_failing", "no_gps_fix"]);
  var GASPS = /* @__PURE__ */ new Set(["battery_low", "shutdown", "location_off", "permission_revoked"]);
  var STATE_KEY = { still: "status_state_still", walking: "status_state_walking", vehicle: "status_state_vehicle" };
  var isUnknownState = (state) => typeof state === "string" && !Object.hasOwn(STATE_KEY, state);
  var SOURCE_LABEL = { gps: "GPS", network: "network", fused: "fused" };
  var sourceLabel = (src) => typeof src === "string" && Object.hasOwn(SOURCE_LABEL, src) ? SOURCE_LABEL[src] : null;
  var num = (x) => Number.isFinite(x) ? x : null;
  var CHECK_SRC_KEY = { gps: "status_src_gps", coarse: "status_src_approx" };
  function lastCheckOf(status) {
    if (!status) return null;
    const raw = status.lastCheckTs ?? status.last_check_ts;
    const ms = typeof raw === "string" ? Date.parse(raw) : raw;
    if (!Number.isFinite(ms)) return null;
    const s = status.lastCheckSrc ?? status.last_check_src;
    const src = typeof s === "string" && ["gps", "coarse", "none"].includes(s.toLowerCase()) ? s.toLowerCase() : null;
    return { ms, src };
  }
  function detailText(status, chk, lastSeenMs, at) {
    const parts = [];
    if (chk) {
      if (num(lastSeenMs)) parts.push(t("status_detail_seen", { at: at(lastSeenMs) }));
      const key = chk.src && CHECK_SRC_KEY[chk.src];
      parts.push(t(key ? "status_detail_check_src" : "status_detail_check", { at: at(chk.ms), source: key ? t(key) : "" }));
    } else {
      parts.push(t("status_detail_sent", { at: at(status.at) }));
      const source = sourceLabel(status.lastFixSrc);
      if (source) parts.push(t("status_detail_fix_src", { source }));
    }
    return parts.join(", ");
  }
  function evaluateStatus(status, { nowMs, lastNewsMs: lastNewsMs2, lastSeenMs } = {}) {
    const news = num(lastNewsMs2) || 0;
    const at = (ms) => fmtClock(ms, nowMs);
    const usable = status && status.v === 1 && num(status.at) !== null;
    if (!usable) {
      if (!news) return null;
      return { key: "status_unknown_old_phone", params: { at: at(news) }, tone: "info", kind: "old_phone", notCurrent: false, badge: false };
    }
    const statusNewer = status.at >= news;
    const state = typeof status.state === "string" ? status.state : null;
    const staleGasp = status.reason === "last_gasp" && num(status.lastFixAt) !== null && status.lastFixAt > (num(status.reasonSince) ?? status.at);
    if (statusNewer && !staleGasp && typeof status.reason === "string" && !CALM.has(status.reason)) {
      const since = at(num(status.reasonSince) ?? status.at);
      if (status.reason === "last_gasp" && GASPS.has(status.gasp)) {
        const pct = status.battery ? num(status.battery.pct) : null;
        const key = status.gasp === "battery_low" ? pct !== null ? "status_last_gasp_battery_low" : "status_last_gasp_battery_low_nopct" : "status_last_gasp_" + status.gasp;
        return { key, params: { at: at(status.at), pct: pct !== null ? Math.round(pct) : "" }, tone: "warn", kind: "reported", notCurrent: true, badge: true };
      }
      if (PROBLEM_KEY[status.reason]) {
        let key = PROBLEM_KEY[status.reason];
        if (status.reason === "upload_failing" && typeof status.detail === "string" && Object.hasOwn(UPLOAD_DETAIL_KEY, status.detail)) key = UPLOAD_DETAIL_KEY[status.detail];
        return { key, params: { since, at: at(status.at) }, tone: "warn", kind: "reported", notCurrent: NOT_CURRENT_REASONS.has(status.reason), badge: true };
      }
    }
    const lastNews = Math.max(news, status.at);
    let declared = num(status.declaredMs);
    let nextBy = num(status.nextNewsBy);
    if (!statusNewer) {
      if (state === "still" || declared === null) declared = DEFAULT_MOVING_DECLARED_MS;
      nextBy = news + declared + slackFor(declared);
    } else if (nextBy === null && declared !== null) {
      nextBy = status.at + declared + slackFor(declared);
    }
    if (nextBy === null) {
      return { key: "status_unknown_old_phone", params: { at: at(lastNews) }, tone: "info", kind: "old_phone", notCurrent: false, badge: false };
    }
    if (nowMs > nextBy + SKEW_MS) {
      const every = fmtSpan(declared ?? DEFAULT_MOVING_DECLARED_MS, { approx: true });
      if (statusNewer && state === "still") {
        return { key: "status_probably_still", params: { since: at(num(status.stillSince) ?? num(status.reasonSince) ?? status.at), at: at(lastCheckOf(status)?.ms ?? lastNews) }, tone: "overdue", kind: "overdue", notCurrent: true, badge: true };
      }
      const lastState = statusNewer && state !== null ? Object.hasOwn(STATE_KEY, state) ? STATE_KEY[state] : "status_state_unknown" : "status_state_moving";
      return { key: "status_overdue", params: { at: at(lastNews), every, laststate: lastState }, tone: "overdue", kind: "overdue", notCurrent: true, badge: true };
    }
    if (statusNewer && state === "still") {
      const night = status.reason === "night_quiet" || status.mode === "night";
      const since = at(num(status.stillSince) ?? num(status.reasonSince) ?? status.at);
      const chk = lastCheckOf(status);
      return {
        key: night ? "status_night_quiet" : "status_here_still",
        params: { since, detail: detailText(status, chk, lastSeenMs, at) },
        tone: "ok",
        kind: "quiet",
        notCurrent: false,
        badge: false,
        check: chk
      };
    }
    if (statusNewer && isUnknownState(state)) {
      return { key: "status_state_unknown_now", params: { at: at(status.at) }, tone: "info", kind: "unknown", notCurrent: true, badge: false };
    }
    return { key: "status_moving", params: { ago: fmtSpan(nowMs - lastNews) }, tone: "ok", kind: "moving", notCurrent: false, badge: false };
  }

  // src/style-assign.mjs
  var STYLE_COUNT = 8;
  function wishOf(props, count = STYLE_COUNT) {
    const v = props && typeof props === "object" ? props.hopmap_style : void 0;
    return typeof v === "number" && Number.isInteger(v) && v >= 0 && v < count ? v : null;
  }
  function joinedOf(props) {
    const v = props && typeof props === "object" ? props.hopmap_joined : void 0;
    return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
  }
  var inRange = (x, count) => Number.isInteger(x) && x >= 0 && x < count ? x : null;
  function resolveStyles(entries, count = STYLE_COUNT) {
    const order = [...entries].sort((a, b) => {
      const ja = a.joined ?? Infinity, jb = b.joined ?? Infinity;
      if (ja !== jb) return ja < jb ? -1 : 1;
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    });
    const result = /* @__PURE__ */ new Map();
    const taken = /* @__PURE__ */ new Set();
    for (const e of order) {
      const w = inRange(e.wish, count);
      if (w !== null && !taken.has(w)) {
        result.set(e.key, w);
        taken.add(w);
      }
    }
    for (const e of order) {
      if (result.has(e.key)) continue;
      const keep = inRange(e.stored, count);
      if (keep !== null && !taken.has(keep)) {
        result.set(e.key, keep);
        taken.add(keep);
      }
    }
    for (const e of order) {
      if (result.has(e.key)) continue;
      let idx = -1;
      for (let i = 0; i < count; i++) if (!taken.has(i)) {
        idx = i;
        break;
      }
      if (idx < 0) idx = result.size % count;
      result.set(e.key, idx);
      taken.add(idx);
    }
    return result;
  }

  // src/pairing.mjs
  var enc2 = new TextEncoder();
  var LABEL = enc2.encode("HopMap-pair-v2");
  var LABEL_KEYS = enc2.encode("HopMap-pair-v2 keys");
  var LABEL_SAS = enc2.encode("HopMap-pair-v2 sas");
  var QR_PREFIX = "hopmap-pair:v2?";
  var PAIRING_FOLDER = "pairing";
  var VIEWER_SEALED_NAME = "keystore.sealed.viewer";
  function hex(b) {
    return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  }
  function b64(b) {
    let s = "";
    for (const x of b) s += String.fromCharCode(x);
    return btoa(s);
  }
  function unb64(s) {
    return Uint8Array.from(atob(String(s)), (c) => c.charCodeAt(0));
  }
  function b64u(b) {
    return b64(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function unb64u(s) {
    return unb64(String(s).replace(/-/g, "+").replace(/_/g, "/"));
  }
  function concat(...parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }
  function be64(v) {
    const out = new Uint8Array(8);
    let x = BigInt(v);
    for (let i = 7; i >= 0; i--) {
      out[i] = Number(x & 255n);
      x >>= 8n;
    }
    return out;
  }
  var PKCS8_X25519 = Uint8Array.from([48, 46, 2, 1, 0, 48, 5, 6, 3, 43, 101, 110, 4, 34, 4, 32]);
  function importPriv(priv, subtle) {
    if (!priv || priv.length !== 32) throw new Error("X25519: keys must be 32 bytes");
    return subtle.importKey("pkcs8", concat(PKCS8_X25519, priv), { name: "X25519" }, true, ["deriveBits"]);
  }
  async function x25519Public(priv, subtle = globalThis.crypto.subtle) {
    const jwk = await subtle.exportKey("jwk", await importPriv(priv, subtle));
    return unb64u(jwk.x);
  }
  async function x25519(priv, pub, subtle = globalThis.crypto.subtle) {
    if (!pub || pub.length !== 32) throw new Error("X25519: keys must be 32 bytes");
    let bits;
    try {
      const peer = await subtle.importKey("raw", pub, { name: "X25519" }, true, []);
      bits = new Uint8Array(await subtle.deriveBits({ name: "X25519", public: peer }, await importPriv(priv, subtle), 256));
    } catch (e) {
      throw new Error("Pairing failed: low-order or invalid public key");
    }
    if (bits.every((b) => b === 0)) throw new Error("Pairing failed: low-order public key");
    return bits;
  }
  async function newSession({ nowSec, ttlSec = 600, vkPriv, id, s, exp, cryptoImpl = globalThis.crypto } = {}) {
    const rnd = (n) => cryptoImpl.getRandomValues(new Uint8Array(n));
    const sess = {
      vkPriv: vkPriv || rnd(32),
      id: id || rnd(16),
      s: s || rnd(16),
      exp: exp != null ? exp : Math.floor(nowSec != null ? nowSec : Date.now() / 1e3) + ttlSec
    };
    sess.vk = await x25519Public(sess.vkPriv);
    sess.idHex = hex(sess.id);
    sess.qr = `${QR_PREFIX}id=${sess.idHex}&vk=${b64u(sess.vk)}&s=${b64u(sess.s)}&exp=${sess.exp}`;
    return sess;
  }
  function wipeSession(sess) {
    if (!sess) return;
    for (const k of ["vkPriv", "s"]) if (sess[k]) sess[k].fill(0);
    sess.qr = "";
  }
  function responsePath(root, sess) {
    return `${root}/${PAIRING_FOLDER}/${sess.idHex}.resp.json`;
  }
  async function transcriptHash(sess, pk, subtle = globalThis.crypto.subtle) {
    return new Uint8Array(await subtle.digest("SHA-256", concat(LABEL, sess.id, sess.vk, pk, be64(sess.exp))));
  }
  async function deriveKeys(shared, s, th, subtle = globalThis.crypto.subtle) {
    const ikm = await subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
    const okm = new Uint8Array(await subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: s, info: concat(LABEL_KEYS, th) },
      ikm,
      512
    ));
    return { kEnc: okm.slice(0, 32), kSas: okm.slice(32, 64) };
  }
  async function sasOf(kSas, subtle = globalThis.crypto.subtle) {
    const key = await subtle.importKey("raw", kSas, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const h2 = new Uint8Array(await subtle.sign("HMAC", key, LABEL_SAS));
    const v = (h2[0] << 24 >>> 0) + (h2[1] << 16) + (h2[2] << 8) + h2[3];
    const n = String(v % 1e6).padStart(6, "0");
    return n.slice(0, 3) + " " + n.slice(3);
  }
  function passphraseOf(p) {
    return b64u(p);
  }
  async function openResponse(sess, resp, subtle = globalThis.crypto.subtle) {
    if (!resp || resp.v !== 2) throw new Error("Pairing failed: the phone answered with an unsupported version. Update both apps and try again.");
    let pk, nonce, ct;
    try {
      pk = unb64(resp.pk);
      nonce = unb64(resp.nonce);
      ct = unb64(resp.ct);
    } catch (e) {
      throw new Error("Pairing failed: malformed answer from the phone. Try again.");
    }
    if (pk.length !== 32 || nonce.length !== 12 || ct.length !== 32 + 16) {
      throw new Error("Pairing failed: malformed answer from the phone. Try again.");
    }
    const th = await transcriptHash(sess, pk, subtle);
    const { kEnc, kSas } = await deriveKeys(await x25519(sess.vkPriv, pk, subtle), sess.s, th, subtle);
    const aes = await subtle.importKey("raw", kEnc, "AES-GCM", false, ["decrypt"]);
    let p;
    try {
      p = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: nonce, additionalData: th, tagLength: 128 }, aes, ct));
    } catch (e) {
      throw new Error("Pairing failed: the answer does not match this QR code (tampered or from another session). Try again.");
    }
    kEnc.fill(0);
    const sas = await sasOf(kSas, subtle);
    kSas.fill(0);
    return { p, sas, passphrase: passphraseOf(p) };
  }

  // src/last-fix.mjs
  function lastFixIso(props) {
    const v = props && props.last_fix_ts;
    if (v === void 0 || v === null || v === "") return "";
    const d = new Date(typeof v === "number" ? v : String(v));
    return isNaN(d) ? "" : d.toISOString();
  }

  // src/trace-display.mjs
  var GAP_MAX_MS = 10 * 60 * 1e3;
  var GAP_SAME_PLACE_MIN_M = 100;
  var GAP_SAME_PLACE_MAX_MS = 12 * 3600 * 1e3;
  var STILL_MAX_HOLE_MS = 3 * 3600 * 1e3;
  var GAP_MAX_SPEED_MPS = 55;
  var GAP_MIN_DIST_M = 200;
  var COARSE_ACCURACY_M = 100;
  var SIMPLIFY_TOLERANCE_M = 10;
  var R = 6371e3;
  var rad = Math.PI / 180;
  function distM(a, b) {
    const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
    const h2 = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h2)));
  }
  function sortByTime(pts) {
    return pts.map((p, i) => [p, i]).sort((x, y) => x[0].t - y[0].t || x[1] - y[1]).map((x) => x[0]);
  }
  function pointRow(p) {
    const r = p && p.f && p.f.properties && p.f.properties.row;
    return Number.isInteger(r) && r > 0 ? r : null;
  }
  function numberPoints(sortedPts) {
    sortedPts.forEach((p, i) => {
      p.num = pointRow(p) ?? i + 1;
    });
    return sortedPts;
  }
  var SRC_WORDS = { own_fresh: "own fresh fix", own_continuous: "own continuous GNSS fix", borrowed: "borrowed from another app" };
  function pointSourceText(p) {
    const s = p && p.f && p.f.properties && p.f.properties.src;
    if (typeof s !== "string" || !s.trim()) return "";
    return Object.hasOwn(SRC_WORDS, s) ? SRC_WORDS[s] : s.trim().slice(0, 40);
  }
  function pointClass(p) {
    const props = p && p.f && p.f.properties || {};
    const acc = props.accuracy_m;
    const prov = typeof props.provider === "string" ? props.provider.toLowerCase() : "";
    return {
      coarse: typeof acc === "number" && acc > COARSE_ACCURACY_M,
      nonGps: prov === "network" || prov === "fused"
    };
  }
  function isDefinitive(p) {
    const c = pointClass(p);
    return !c.coarse && !c.nonGps;
  }
  function drawnPoints(pts, showAll) {
    return showAll ? pts : pts.filter(isDefinitive);
  }
  function findGaps(pts, opts = {}) {
    const maxMs = opts.maxMs ?? GAP_MAX_MS, maxSpeed = opts.maxSpeedMps ?? GAP_MAX_SPEED_MPS, minDist = opts.minDistM ?? GAP_MIN_DIST_M;
    const sp = opts.samePlaceM ?? GAP_SAME_PLACE_MIN_M, longMs = opts.samePlaceMaxMs ?? GAP_SAME_PLACE_MAX_MS;
    const gaps = [];
    for (let i = 1; i < pts.length; i++) {
      const dt = pts[i].t - pts[i - 1].t;
      const d = distM(pts[i - 1], pts[i]);
      if (dt > maxMs) {
        const same = d <= Math.max(accOf(pts[i - 1]), accOf(pts[i]), sp);
        if (!same || dt > longMs) gaps.push({ i, dtMs: dt, distM: d, reason: "time" });
      } else if (d > minDist && d / Math.max(dt, 1e3) * 1e3 > maxSpeed) gaps.push({ i, dtMs: dt, distM: d, reason: "speed" });
    }
    return gaps;
  }
  function gapMovement(b) {
    const m = b && b.f && b.f.properties && b.f.properties.gap_movement;
    const s = typeof m === "string" ? m.toLowerCase() : "";
    return s === "vehicle" || s === "walking" ? s : "";
  }
  function gapLabel(g, a, b) {
    const km = g.distM >= 1e3 ? (g.distM / 1e3).toFixed(1) + " km" : Math.round(g.distM) + " m";
    const mv = gapMovement(b);
    let avg = "";
    if (mv && g.dtMs > 0 && g.distM > 0) {
      const kmh = Math.round(g.distM / g.dtMs * 3600);
      avg = `, about ${kmh} km/h average`;
    }
    return `No data for ${fmtDuration(g.dtMs)}${mv ? ", " + mv : ""}${avg} (${km} between #${a.num} and #${b.num})` + (g.reason === "speed" ? ", implausible speed" : "");
  }
  var STILL_MIN_MS = 20 * 60 * 1e3;
  var STILL_MIN_RADIUS_M = 30;
  var STILL_MAX_RADIUS_M = COARSE_ACCURACY_M;
  function accOf(p) {
    const a = p && p.f && p.f.properties && p.f.properties.accuracy_m;
    return typeof a === "number" && a > 0 ? a : 0;
  }
  function findStillPeriods(pts, opts = {}) {
    const minMs = opts.minMs ?? STILL_MIN_MS, minR = opts.minRadiusM ?? STILL_MIN_RADIUS_M, maxR = opts.maxRadiusM ?? STILL_MAX_RADIUS_M;
    const gapMs = opts.gapMs ?? STILL_MAX_HOLE_MS;
    const n = pts.length, out = [];
    let i = 0;
    while (i < n) {
      const a = pts[i];
      const ka = Math.cos(a.lat * rad) * R * rad, ky = R * rad, accA = accOf(a);
      let j = i;
      while (j + 1 < n) {
        const q = pts[j + 1];
        if (q.t - pts[j].t > gapMs) break;
        const dx = (q.lon - a.lon) * ka, dy = (q.lat - a.lat) * ky;
        const r = Math.min(maxR, Math.max(minR, accA, accOf(q)));
        if (dx * dx + dy * dy > r * r) break;
        j++;
      }
      if (j > i && pts[j].t - a.t >= minMs) {
        let sl = 0, so = 0;
        for (let k = i; k <= j; k++) {
          sl += pts[k].lat;
          so += pts[k].lon;
        }
        const c = j - i + 1;
        let lo = Infinity, hi = -Infinity;
        for (let k = i; k <= j; k++) {
          const v = pts[k].num;
          if (typeof v === "number") {
            if (v < lo) lo = v;
            if (v > hi) hi = v;
          }
        }
        out.push({ from: i, to: j, count: c, t0: a.t, t1: pts[j].t, lat: sl / c, lon: so / c, numFrom: lo === Infinity ? 0 : lo, numTo: hi === -Infinity ? 0 : hi });
        i = j + 1;
      } else i++;
    }
    return out;
  }
  function stillLabel(s, fmt) {
    const f = fmt || ((ms, withDate) => {
      const d = new Date(ms), p2 = (x) => String(x).padStart(2, "0");
      return (withDate ? `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ` : "") + `${p2(d.getHours())}:${p2(d.getMinutes())}`;
    });
    const d0 = new Date(s.t0), d1 = new Date(s.t1);
    const multi = d0.toDateString() !== d1.toDateString();
    return `here from ${f(s.t0, multi)} to ${f(s.t1, multi)} (${fmtDuration(s.t1 - s.t0)})`;
  }
  function splitAtGaps(pts, gaps) {
    const cuts = new Set(gaps.map((g) => g.i));
    const runs = [];
    let cur = [];
    pts.forEach((p, i) => {
      if (cuts.has(i) && cur.length) {
        runs.push(cur);
        cur = [];
      }
      cur.push(p);
    });
    if (cur.length) runs.push(cur);
    return runs;
  }
  function fmtDuration(ms) {
    const s = Math.round(ms / 1e3);
    if (s < 90) return `${s} s`;
    const m = Math.round(s / 60);
    if (m < 60) return `${m} min`;
    const h2 = Math.floor(m / 60), r = m % 60;
    if (h2 < 48) return r ? `${h2} h ${r} min` : `${h2} h`;
    return `${Math.round(h2 / 24)} days`;
  }
  function currentPosition(sortedPts, showAll) {
    for (let i = sortedPts.length - 1; i >= 0; i--) {
      const p = sortedPts[i];
      const c = pointClass(p);
      if (c.coarse) continue;
      if (!showAll && c.nonGps) continue;
      return { point: p, index: i, newerIgnored: i < sortedPts.length - 1 ? sortedPts[sortedPts.length - 1] : null };
    }
    const last = sortedPts[sortedPts.length - 1] || null;
    return { point: last, index: sortedPts.length - 1, newerIgnored: null };
  }
  function simplifyIndices(pts, tolM = SIMPLIFY_TOLERANCE_M) {
    const n = pts.length;
    if (n <= 2) return pts.map((_, i) => i);
    const lat0 = pts[0].lat;
    const kx = Math.cos(lat0 * rad) * R * rad, ky = R * rad;
    const xs = new Float64Array(n), ys = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      xs[i] = pts[i].lon * kx;
      ys[i] = pts[i].lat * ky;
    }
    const keep = new Uint8Array(n);
    keep[0] = keep[n - 1] = 1;
    const stack = [0, n - 1];
    while (stack.length) {
      const b = stack.pop(), a = stack.pop();
      if (b <= a + 1) continue;
      const dx = xs[b] - xs[a], dy = ys[b] - ys[a];
      const len2 = dx * dx + dy * dy;
      let maxD = -1, idx = -1;
      for (let i = a + 1; i < b; i++) {
        let d;
        if (len2 === 0) d = Math.hypot(xs[i] - xs[a], ys[i] - ys[a]);
        else {
          let t2 = ((xs[i] - xs[a]) * dx + (ys[i] - ys[a]) * dy) / len2;
          t2 = t2 < 0 ? 0 : t2 > 1 ? 1 : t2;
          d = Math.hypot(xs[i] - (xs[a] + t2 * dx), ys[i] - (ys[a] + t2 * dy));
        }
        if (d > maxD) {
          maxD = d;
          idx = i;
        }
      }
      if (maxD > tolM) {
        keep[idx] = 1;
        stack.push(a, idx, idx, b);
      }
    }
    const out = [];
    for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
    return out;
  }

  // src/activity-style.mjs
  var FAMILIES = [
    { slot: 0, id: "walk", title: "Walk", base: "#009E73", light: "#008662", dark: "#08A177" },
    { slot: 1, id: "run", title: "Run", base: "#D55E00", light: "#833A00", dark: "#DD7C2F" },
    { slot: 2, id: "bike", title: "Bike", base: "#0072B2", light: "#004C76", dark: "#7FB8D8" },
    { slot: 3, id: "car", title: "Car", base: "#E69F00", light: "#A97500", dark: "#ECB73F" },
    { slot: 4, id: "public", title: "Public transport", base: "#CC79A7", light: "#915677", dark: "#CF80AB" },
    { slot: 5, id: "other", title: "Other", base: null, light: "#4E4E4E", dark: "#BFBFBF" }
  ];
  var FAMILY_OF = {
    walk: "walk",
    run: "run",
    bike: "bike",
    car: "car",
    vehicle: "car",
    // `vehicle` is the app's generic guess
    train: "public",
    bus: "public",
    tram: "public",
    other_vehicle: "other",
    other: "other",
    unknown: "other"
  };
  var BY_ID = new Map(FAMILIES.map((f) => [f.id, f]));
  var OTHER = BY_ID.get("other");
  function familyOf(mode) {
    const id = typeof mode === "string" && Object.prototype.hasOwnProperty.call(FAMILY_OF, mode) ? FAMILY_OF[mode] : "other";
    return BY_ID.get(id) || OTHER;
  }
  var colorOfFamily = (family, theme = "light") => theme === "dark" ? family.dark : family.light;
  function cssVars(theme = "light") {
    return Object.fromEntries(FAMILIES.map((f) => ["--act-" + f.id, colorOfFamily(f, theme)]));
  }
  function applyPalette(el, theme = "light") {
    const root = el || (typeof document !== "undefined" ? document.documentElement : null);
    if (!root) return;
    for (const [k, v] of Object.entries(cssVars(theme))) root.style.setProperty(k, v);
  }

  // src/days.mjs
  var DAYS_DIR = "days";
  var DAYS_KIND = "hopmap-days";
  var PARKING_FILE = "parking.sealed";
  var PARKING_KINDS = ["parking", "hopmap-parking"];
  var noDaysLine = () => t("days_none");
  var HIST_TOP_BIN = 150;
  var isNum = (x) => typeof x === "number" && Number.isFinite(x);
  var two2 = (n) => String(n).padStart(2, "0");
  var DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
  function parseMonthName(name) {
    const m = /^(\d{4}-(?:0[1-9]|1[0-2]))\.sealed$/.exec(String(name || ""));
    return m ? m[1] : null;
  }
  function dayFilesFor(storeNode) {
    if (!storeNode) return [];
    const dir = (storeNode.children || []).find((c) => c.type === "dir" && c.name === DAYS_DIR);
    if (!dir) return [];
    return (dir.children || []).filter((c) => c.type === "file").map((c) => ({ node: c, month: parseMonthName(c.name) })).filter((x) => x.month).sort((a, b) => a.month < b.month ? -1 : a.month > b.month ? 1 : 0).map((x) => x.node);
  }
  function parkingFileFor(storeNode) {
    if (!storeNode) return null;
    return (storeNode.children || []).find((c) => c.type === "file" && c.name === PARKING_FILE) || null;
  }
  function readMonth(env) {
    if (!env || typeof env !== "object" || env.kind !== DAYS_KIND) return null;
    if (env.v !== 1) return null;
    if (!Array.isArray(env.days)) return null;
    return { month: typeof env.month === "string" ? env.month : "", seq: isNum(env.seq) ? env.seq : 0, days: env.days };
  }
  function keepNewer(prev, next) {
    if (!prev) return next;
    if (!next) return prev;
    return next.seq >= prev.seq ? next : prev;
  }
  async function syncMonthReads({ files, reads, cache, passphrase, load, isFinal = () => true, onLoad = () => {
  } }) {
    const live = new Set(files.map((f) => f.path));
    for (const k of [...reads.keys()]) if (!live.has(k)) {
      reads.delete(k);
      delete cache[k];
    }
    for (const f of files) {
      const c = cache[f.path];
      if (c && c.mtime === f.mtime && c.passphrase === passphrase) {
        if (c.read) reads.set(f.path, keepNewer(reads.get(f.path), c.read));
        else reads.delete(f.path);
        continue;
      }
      onLoad(f);
      try {
        const read = await load(f);
        cache[f.path] = { mtime: f.mtime, passphrase, read };
        if (read) reads.set(f.path, keepNewer(reads.get(f.path), read));
        else reads.delete(f.path);
      } catch (e) {
        if (isFinal(e)) {
          cache[f.path] = { mtime: f.mtime, passphrase, read: null };
          reads.delete(f.path);
        }
      }
    }
  }
  function validDay(d) {
    return !!d && typeof d === "object" && d.v === 1 && typeof d.date === "string" && DAY_RE.test(d.date) && d.empty !== true;
  }
  function mergeDays(months) {
    const out = /* @__PURE__ */ new Map();
    for (const m of months || []) {
      if (!m) continue;
      for (const d of m.days || []) {
        if (!validDay(d)) continue;
        const prev = out.get(d.date);
        const better = !prev || (d.rev || 0) > (prev.rev || 0) || (d.rev || 0) === (prev.rev || 0) && (d.builtAt || 0) >= (prev.builtAt || 0);
        if (better) out.set(d.date, d);
      }
    }
    return out;
  }
  function tzOf(day) {
    return day && isNum(day.tz_offset_min) ? day.tz_offset_min : 0;
  }
  function clockTz(ms, offMin) {
    if (!isNum(ms)) return "";
    const d = new Date(ms + (offMin || 0) * 6e4);
    return two2(d.getUTCHours()) + ":" + two2(d.getUTCMinutes());
  }
  function dateTz(ms, offMin) {
    const d = new Date(ms + (offMin || 0) * 6e4);
    return d.getUTCFullYear() + "-" + two2(d.getUTCMonth() + 1) + "-" + two2(d.getUTCDate());
  }
  var dayNum = (date) => {
    const m = DAY_RE.exec(date);
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 864e5 : NaN;
  };
  var daysBetween = (a, b) => dayNum(b) - dayNum(a);
  function dayStartMs(date, offMin) {
    return dayNum(date) * 864e5 - (offMin || 0) * 6e4;
  }
  function dayRange(day, nextOffMin) {
    const s = dayStartMs(day.date, tzOf(day));
    const nextDate = new Date(dayNum(day.date) * 864e5 + 864e5).toISOString().slice(0, 10);
    return { from: s, to: dayStartMs(nextDate, isNum(nextOffMin) ? nextOffMin : tzOf(day)) - 1 };
  }
  var WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function dayName(date, today) {
    const diff = today ? daysBetween(date, today) : NaN;
    if (diff === 0) return t("days_today");
    if (diff === 1) return t("days_yesterday");
    const m = DAY_RE.exec(date);
    if (!m) return date;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return `${WEEKDAYS[d.getUTCDay()]} ${+m[3]} ${MONTHS[+m[2] - 1]}`;
  }
  function todayIn(nowMs, offMin) {
    return dateTz(nowMs, offMin);
  }
  function fmtDist(m) {
    if (!isNum(m) || m < 0) return "";
    if (m < 1e3) return Math.round(m) + " m";
    return (m / 1e3 >= 100 ? Math.round(m / 1e3) : Math.round(m / 100) / 10) + " km";
  }
  function fmtSecs(s) {
    if (!isNum(s) || s < 0) return "";
    if (s < 90) return Math.round(s) + " s";
    const m = Math.round(s / 60);
    if (m < 60) return m + " min";
    const h2 = Math.floor(m / 60), r = m % 60;
    return r ? `${h2} h ${r} min` : `${h2} h`;
  }
  function fmtInt(n) {
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  var MODE_KEYS = ["walk", "run", "bike", "vehicle", "car", "train", "bus", "tram", "other_vehicle", "other"];
  function modeKey(m) {
    return typeof m === "string" && MODE_KEYS.includes(m) ? m : "other";
  }
  function modeLabel(m) {
    return t("mode_" + modeKey(m));
  }
  function effectiveMode(trip) {
    return trip && typeof trip.mode_user === "string" && trip.mode_user ? trip.mode_user : trip && trip.mode_guess;
  }
  function partsOf(trip) {
    const p = trip && trip.parts;
    return typeof p === "number" && Number.isInteger(p) && p > 1 && p < 1e3 ? p : 1;
  }
  var isGuessed = (trip) => !(trip && typeof trip.mode_user === "string" && trip.mode_user);
  function tripTitle(trip) {
    return modeLabel(effectiveMode(trip)) + (isGuessed(trip) ? "?" : "");
  }
  function isGapOnly(trip) {
    return !!trip && !(trip.moving_s > 0) && !(trip.distance_m > 0) && Array.isArray(trip.gaps) && trip.gaps.length >= 1;
  }
  var realTrips = (day) => (Array.isArray(day.trips) ? day.trips : []).filter((t2) => t2 && isNum(t2.start) && isNum(t2.end) && !isGapOnly(t2));
  function stillDayText(day, atLeast) {
    const stays = (Array.isArray(day.stays) ? day.stays : []).filter((x) => x && isNum(x.start) && isNum(x.end));
    if (stays.length === 1 && !atLeast) {
      const x = stays[0];
      if (x.cont === true || x.end - x.start >= 20 * 36e5) return t("days_place_all_day", { place: isNum(x.place) ? t("days_place", { n: x.place }) : t("days_place_unnamed") });
    }
    return t(atLeast ? "days_at_least_no_trip" : "days_no_trip");
  }
  function dayActivities(day) {
    const acc = /* @__PURE__ */ new Map();
    const add = (mode, sec, m, trips) => {
      const f = familyOf(mode);
      const cur = acc.get(f.id) || { id: f.id, title: f.title, slot: f.slot, s: 0, m: 0, trips: 0 };
      cur.s += sec;
      cur.m += m;
      cur.trips += trips;
      acc.set(f.id, cur);
    };
    const bm = day && day.byMode && typeof day.byMode === "object" ? Object.entries(day.byMode) : [];
    if (bm.length) {
      for (const [mode, v] of bm) if (v && typeof v === "object") add(mode, isNum(v.s) ? v.s : 0, isNum(v.m) ? v.m : 0, isNum(v.trips) ? v.trips : 0);
    } else {
      for (const trip of realTrips(day || {})) {
        add(effectiveMode(trip), isNum(trip.moving_s) && trip.moving_s > 0 ? trip.moving_s : (trip.end - trip.start) / 1e3, isNum(trip.distance_m) ? trip.distance_m : 0, 1);
      }
    }
    return FAMILIES.map((f) => acc.get(f.id)).filter((x) => x && (x.s > 0 || x.m > 0));
  }
  function dayRows(daysMap, today) {
    const rows = [];
    for (const [date, day] of daysMap) {
      const t2 = day.totals || {};
      const atLeast = day.atLeast === true;
      const steps = isNum(day.steps) && day.steps > 0 ? day.steps : null;
      const dist = isNum(t2.distance_m) ? t2.distance_m : 0, moving = isNum(t2.moving_s) ? t2.moving_s : 0;
      const parts = [];
      if (dist > 0 || moving > 0) parts.push((atLeast ? t("days_at_least_sp") : "") + t("days_in_transit", { dist: fmtDist(dist), time: fmtSecs(moving) }));
      else parts.push(stillDayText(day, atLeast));
      if (steps != null) parts.push(t("days_steps", { n: fmtInt(steps) }));
      rows.push({ date, name: dayName(date, today), text: parts.join(" - "), atLeast, steps, day });
    }
    rows.sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : 0);
    return rows;
  }
  function dayTimeline(day) {
    const off = tzOf(day);
    const rows = [];
    const span = (a, b) => clockTz(a, off) + " - " + clockTz(b, off);
    for (const s of Array.isArray(day.stays) ? day.stays : []) {
      if (!s || !isNum(s.start) || !isNum(s.end)) continue;
      const label = isNum(s.place) ? t("days_place", { n: s.place }) : t("days_place_unnamed");
      rows.push({ kind: "stay", start: s.start, end: s.end, key: "stay:" + s.start, label, when: span(s.start, s.end), text: `${label}  ${span(s.start, s.end)}` });
    }
    for (const t2 of Array.isArray(day.trips) ? day.trips : []) {
      if (!t2 || !isNum(t2.start) || !isNum(t2.end)) continue;
      if (isGapOnly(t2)) continue;
      const partial = Array.isArray(t2.gaps) && t2.gaps.length > 0;
      const title = tripTitle(t2);
      const nums = (partial ? t("days_at_least_sp") : "") + fmtSecs(isNum(t2.moving_s) && t2.moving_s > 0 ? t2.moving_s : (t2.end - t2.start) / 1e3) + " - " + fmtDist(isNum(t2.distance_m) ? t2.distance_m : 0);
      rows.push({ kind: "trip", start: t2.start, end: t2.end, key: "trip:" + t2.start, label: title, when: span(t2.start, t2.end), detail: nums, partial, trip: t2, text: `${title}  ${nums}` });
    }
    rows.sort((a, b) => a.start - b.start);
    return rows;
  }
  function tripCard(trip, tzMin) {
    const partial = Array.isArray(trip.gaps) && trip.gaps.length > 0;
    const lines = [];
    const bits = [(partial ? t("days_at_least_sp") : "") + fmtDist(trip.distance_m || 0), fmtSecs(trip.moving_s > 0 ? trip.moving_s : (trip.end - trip.start) / 1e3)];
    if (isNum(trip.mean_kmh) && trip.mean_kmh > 0) bits.push(t("days_avg", { v: Math.round(trip.mean_kmh) }));
    lines.push(bits.join(" - "));
    const sp = [];
    if (isNum(trip.p50_kmh)) sp.push(t("stats_typical", { v: Math.round(trip.p50_kmh) }));
    if (isNum(trip.p95_kmh)) sp.push(t("stats_fast", { v: Math.round(trip.p95_kmh) }));
    if (isNum(trip.p5_kmh)) sp.push(t("stats_slow", { v: Math.round(trip.p5_kmh) }));
    const user = typeof trip.mode_user === "string" && trip.mode_user ? trip.mode_user : null;
    return {
      title: `${tripTitle(trip)} ${clockTz(trip.start, tzMin)} - ${clockTz(trip.end, tzMin)}`,
      numbers: lines[0],
      speeds: sp.join(" - "),
      steps: isNum(trip.steps) && trip.steps > 0 ? t("days_steps", { n: fmtInt(trip.steps) }) : "",
      origin: user ? t("days_origin_chosen", { chosen: modeLabel(user), guess: modeLabel(trip.mode_guess) }) : t("days_origin_guessed", { guess: modeLabel(trip.mode_guess) }),
      partial,
      merged: partsOf(trip) > 1 ? t("days_merged", { n: partsOf(trip) }) : ""
    };
  }
  function mergeHists(lists) {
    const acc = /* @__PURE__ */ new Map();
    for (const h2 of lists || []) {
      if (!Array.isArray(h2)) continue;
      for (const e of h2) {
        if (!Array.isArray(e) || !isNum(e[0]) || !isNum(e[1]) || e[1] <= 0) continue;
        const bin = Math.min(HIST_TOP_BIN, Math.max(0, Math.floor(e[0])));
        acc.set(bin, (acc.get(bin) || 0) + e[1]);
      }
    }
    return [...acc.entries()].sort((a, b) => a[0] - b[0]);
  }
  function percentile(hist, p) {
    const h2 = mergeHists([hist]);
    let w = 0;
    for (const e of h2) w += e[1];
    if (!(w > 0)) return null;
    const target = p * w;
    let cum = 0;
    for (const [bin, s] of h2) {
      if (cum + s >= target) return bin + (s > 0 ? (target - cum) / s : 0);
      cum += s;
    }
    return h2[h2.length - 1][0] + 1;
  }
  var PERIODS = { week: 7, month: 30, all: Infinity };
  function statsFor(daysMap, period, today) {
    const length = PERIODS[period] ?? Infinity;
    const all = [...daysMap.values()].filter((d) => !today || daysBetween(d.date, today) >= 0).sort((a, b) => a.date < b.date ? -1 : 1);
    if (!all.length) return null;
    const inPeriod = all.filter((d) => !today || daysBetween(d.date, today) < length);
    if (!inPeriod.length) return null;
    const first = all[0].date;
    const ref = today || all[all.length - 1].date;
    const real = daysBetween(first, ref) + 1;
    const n = Math.max(1, Math.min(length, real));
    const label = n === 1 ? t("days_today") : t("stats_last_days", { n });
    const byKey = /* @__PURE__ */ new Map();
    let gapDays = 0, guessed = 0;
    const stepDays = [];
    for (const d of inPeriod) {
      if (d.atLeast === true) gapDays++;
      if (isNum(d.steps) && d.steps > 0) stepDays.push(d.steps);
      for (const t2 of realTrips(d)) if (isGuessed(t2)) guessed++;
      for (const [mode, v] of Object.entries(d.byMode && typeof d.byMode === "object" ? d.byMode : {})) {
        if (!v || typeof v !== "object") continue;
        const key = modeKey(mode);
        const cur = byKey.get(key) || { key, label: modeLabel(key), s: 0, m: 0, trips: 0, hists: [] };
        cur.s += isNum(v.s) ? v.s : 0;
        cur.m += isNum(v.m) ? v.m : 0;
        cur.trips += isNum(v.trips) ? v.trips : 0;
        cur.hists.push(v.hist);
        byKey.set(key, cur);
      }
    }
    const rows = [...byKey.values()].filter((r) => r.s > 0 || r.m > 0 || r.trips > 0).map((r) => {
      const hist = mergeHists(r.hists);
      return {
        key: r.key,
        label: r.label,
        s: r.s,
        m: r.m,
        trips: r.trips,
        meanKmh: r.s > 0 ? r.m / r.s * 3.6 : null,
        typical: percentile(hist, 0.5),
        fast: percentile(hist, 0.95),
        slow: percentile(hist, 0.05)
      };
    }).sort((a, b) => b.s - a.s);
    const totalS = rows.reduce((x, r) => x + r.s, 0);
    rows.forEach((r) => {
      r.share = totalS > 0 ? r.s / totalS : 0;
    });
    const steps = stepDays.length ? { mean: stepDays.reduce((x, y) => x + y, 0) / stepDays.length, best: Math.max(...stepDays), days: stepDays.length } : null;
    return { label, days: inPeriod.length, atLeast: gapDays > 0, gapDays, guessed, rows, steps };
  }
  function statsNote(st) {
    const out = [];
    if (st.gapDays > 0) out.push(t(st.gapDays === 1 ? "stats_note_gap_one" : "stats_note_gap_many", { n: st.gapDays }));
    if (st.guessed > 0) out.push(t(st.guessed === 1 ? "stats_note_guess_one" : "stats_note_guess_many", { n: st.guessed }));
    return out.join(" ");
  }
  function statsRowText(r, atLeast) {
    return (atLeast ? t("days_at_least_sp") : "") + fmtSecs(r.s) + " - " + fmtDist(r.m);
  }
  function statsDetail(r) {
    const out = [t("stats_trips", { n: fmtInt(r.trips) })];
    if (r.meanKmh != null) out.push(t("stats_mean", { v: Math.round(r.meanKmh) }));
    const sp = [];
    if (r.typical != null) sp.push(t("stats_typical", { v: Math.round(r.typical) }));
    if (r.fast != null) sp.push(t("stats_fast", { v: Math.round(r.fast) }));
    if (r.slow != null) sp.push(t("stats_slow", { v: Math.round(r.slow) }));
    return out.join(" - ") + (sp.length ? "\n" + sp.join(" - ") : "");
  }
  function stepsText(steps) {
    return steps ? t("stats_steps", { mean: fmtInt(steps.mean), best: fmtInt(steps.best) }) : "";
  }
  function readParking(env) {
    if (!env || typeof env !== "object" || !PARKING_KINDS.includes(env.kind) || env.v !== 1) return null;
    if (!isNum(env.at) || !isNum(env.lat) || !isNum(env.lon)) return null;
    if (Math.abs(env.lat) > 90 || Math.abs(env.lon) > 180) return null;
    return { at: env.at, lat: env.lat, lon: env.lon, accM: isNum(env.accM) ? env.accM : 0, manual: env.manual === true };
  }
  function parkingDistanceM(parking, pos) {
    if (!parking || !pos || !isNum(pos.lat) || !isNum(pos.lon)) return null;
    return distM({ lat: parking.lat, lon: parking.lon }, { lat: pos.lat, lon: pos.lon });
  }
  function parkingPopup(parking, pos, clock) {
    const d = parkingDistanceM(parking, pos);
    return d == null ? t("parking_popup_nodist", { at: clock(parking.at) }) : t("parking_popup", { at: clock(parking.at), dist: fmtDist(d) });
  }

  // src/gpx.mjs
  var GPX_CREATOR = "HopMap Viewer";
  var isNum2 = (x) => typeof x === "number" && Number.isFinite(x);
  function xmlEscape(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
  }
  function pointsBetween(pts, from, to) {
    return pts.filter((p) => isNum2(p.t) && p.t > 0 && (from == null || p.t >= from) && (to == null || p.t <= to));
  }
  function crossesFlagged(a, b, flagged) {
    for (const g of flagged) if (a.t <= g.end && b.t >= g.start) return true;
    return false;
  }
  function segmentsOf(pts, flaggedGaps = []) {
    if (!pts.length) return [];
    const cuts = findGaps(pts);
    const have = new Set(cuts.map((g) => g.i));
    if (flaggedGaps.length) {
      for (let i = 1; i < pts.length; i++) if (!have.has(i) && crossesFlagged(pts[i - 1], pts[i], flaggedGaps)) cuts.push({ i });
    }
    return splitAtGaps(pts, cuts).filter((s) => s.length);
  }
  function eleOf(p) {
    const c = p && p.f && p.f.geometry && p.f.geometry.coordinates;
    return Array.isArray(c) && isNum2(c[2]) ? c[2] : null;
  }
  var r6 = (x) => (Math.round(x * 1e6) / 1e6).toFixed(6).replace(/0+$/, "").replace(/\.$/, ".0");
  var utc = (ms) => new Date(ms).toISOString().slice(0, 19) + "Z";
  function buildGpx(tracks) {
    const out = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<gpx version="1.1" creator="${xmlEscape(GPX_CREATOR)}" xmlns="http://www.topografix.com/GPX/1/1">`
    ];
    for (const tr of tracks) {
      const segs = (tr.segments || []).filter((s) => s.length);
      if (!segs.length) continue;
      out.push("  <trk>", `    <name>${xmlEscape(tr.name)}</name>`);
      for (const seg of segs) {
        out.push("    <trkseg>");
        for (const p of seg) {
          const ele = eleOf(p);
          out.push(`      <trkpt lat="${r6(p.lat)}" lon="${r6(p.lon)}">` + (ele != null ? `<ele>${Math.round(ele * 10) / 10}</ele>` : "") + `<time>${utc(p.t)}</time></trkpt>`);
        }
        out.push("    </trkseg>");
      }
      out.push("  </trk>");
    }
    out.push("</gpx>");
    return out.join("\n") + "\n";
  }
  function tripName(trip, offMin) {
    return `${modeLabel(effectiveMode(trip))} ${dateTz(trip.start, offMin)} ${clockTz(trip.start, offMin)}`;
  }
  function tripTrack(trip, pts, offMin) {
    const inside = pointsBetween(pts, trip.start, trip.end);
    const segments = segmentsOf(inside, Array.isArray(trip.gaps) ? trip.gaps.filter((g) => g && isNum2(g.start) && isNum2(g.end)) : []);
    return segments.length ? { name: tripName(trip, offMin), segments } : null;
  }
  function dayTracks(day, pts) {
    const off = tzOf(day);
    return (Array.isArray(day.trips) ? day.trips : []).filter((t2) => t2 && isNum2(t2.start) && isNum2(t2.end) && !isGapOnly(t2)).sort((a, b) => a.start - b.start).map((t2) => tripTrack(t2, pts, off)).filter(Boolean);
  }
  function rangeTrack(pts, from, to, offMin) {
    const inside = pointsBetween(pts, from, to);
    const segments = segmentsOf(inside);
    if (!segments.length) return null;
    const t0 = inside[0].t;
    return { name: `Trace ${dateTz(t0, offMin)} ${clockTz(t0, offMin)}`, segments };
  }
  function tripFileName(trip, offMin) {
    return `hopmap-${modeLabel(effectiveMode(trip)).toLowerCase().replace(/\s+/g, "-")}-${dateTz(trip.start, offMin)}-${clockTz(trip.start, offMin).replace(":", "")}.gpx`;
  }
  var dayFileName = (day) => `hopmap-${day.date}.gpx`;
  function rangeFileName(offMin, t2) {
    return `hopmap-trace-${dateTz(t2, offMin)}-${clockTz(t2, offMin).replace(":", "")}.gpx`;
  }

  // src/calendar.mjs
  var BUCKETS = [[15 * 60, 8], [60 * 60, 12], [3 * 3600, 16], [Infinity, 20]];
  var MIN_DOT_S = 60;
  function bucketOf(seconds) {
    if (!(typeof seconds === "number" && Number.isFinite(seconds)) || seconds < MIN_DOT_S) return 0;
    for (let i = 0; i < BUCKETS.length; i++) if (seconds < BUCKETS[i][0]) return i + 1;
    return BUCKETS.length;
  }
  var dotSize = (bucket) => bucket >= 1 && bucket <= BUCKETS.length ? BUCKETS[bucket - 1][1] : 0;
  var DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
  var MONTH_RE = /^(\d{4})-(\d{2})$/;
  var two3 = (n) => String(n).padStart(2, "0");
  var ymd = (ms) => {
    const d = new Date(ms);
    return d.getUTCFullYear() + "-" + two3(d.getUTCMonth() + 1) + "-" + two3(d.getUTCDate());
  };
  var msOf = (date) => {
    const m = DATE_RE.exec(date);
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : NaN;
  };
  var addDays = (date, n) => ymd(msOf(date) + n * 864e5);
  var monthOfDate = (date) => date.slice(0, 7);
  function addMonths(ym, n) {
    const m = MONTH_RE.exec(ym);
    const idx = +m[1] * 12 + (+m[2] - 1) + n;
    return Math.floor(idx / 12) + "-" + two3(idx % 12 + 1);
  }
  var MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function monthTitle(ym) {
    const m = MONTH_RE.exec(ym);
    return m ? MONTH_NAMES[+m[2] - 1] + " " + m[1] : ym;
  }
  var WEEKDAYS2 = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  function monthRange(daysMap, today) {
    const dates = [...daysMap.keys()].filter((d) => DATE_RE.test(d)).sort();
    if (!dates.length) return null;
    const last = today && DATE_RE.test(today) && today > dates[dates.length - 1] ? today : dates[dates.length - 1];
    return { first: monthOfDate(dates[0]), last: monthOfDate(last) };
  }
  function defaultMonth(daysMap) {
    const dates = [...daysMap.keys()].filter((d) => DATE_RE.test(d)).sort();
    return dates.length ? monthOfDate(dates[dates.length - 1]) : null;
  }
  var dotText = (a) => a.title + " " + fmtSecs(a.s);
  function cellFor(date, inMonth, daysMap, today, bounds) {
    const day = daysMap.get(date);
    const first = bounds ? bounds.first : null;
    const last = bounds ? bounds.last : null;
    const name = dayName(date, today);
    const num2 = +date.slice(8, 10);
    if (day) {
      const dots = dayActivities(day).map((a) => ({ id: a.id, title: a.title, slot: a.slot, s: a.s, bucket: bucketOf(a.s), size: dotSize(bucketOf(a.s)), label: dotText(a) })).filter((d) => d.bucket > 0);
      const label = name + (name === t("days_today") || name === t("days_yesterday") ? " (" + date + ")" : "") + ": " + (dots.length ? dots.map((d) => d.label).join(", ") : t("cal_no_trip"));
      return { date, num: num2, inMonth, state: dots.length ? "recorded" : "empty", dots, label };
    }
    const outside = !!(first && last) && (date < first || date > last);
    return { date, num: num2, inMonth, state: outside ? "outside" : "none", dots: [], label: name + ": " + t(outside ? "cal_outside" : "cal_not_recorded") };
  }
  function monthGrid(ym, daysMap, today) {
    if (!MONTH_RE.test(ym)) return null;
    const firstOfMonth = ym + "-01";
    const dow = (new Date(msOf(firstOfMonth)).getUTCDay() + 6) % 7;
    const dim = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate();
    const dates = [...daysMap.keys()].filter((d2) => DATE_RE.test(d2)).sort();
    const bounds = dates.length ? { first: dates[0], last: today && today > dates[dates.length - 1] ? today : dates[dates.length - 1] } : null;
    const weeks = [];
    let d = addDays(firstOfMonth, -dow);
    const total = Math.ceil((dow + dim) / 7) * 7;
    for (let i = 0; i < total; i += 7) {
      const week = [];
      for (let k = 0; k < 7; k++) {
        week.push(cellFor(d, monthOfDate(d) === ym, daysMap, today, bounds));
        d = addDays(d, 1);
      }
      weeks.push(week);
    }
    return { ym, title: monthTitle(ym), weekdays: WEEKDAYS2, weeks };
  }
  function moveFocus(grid, fromDate, step) {
    const cells = grid.weeks.flat();
    const ok = new Set(cells.filter((c) => c.state === "recorded" || c.state === "empty").map((c) => c.date));
    const all = new Set(cells.map((c) => c.date));
    let d = addDays(fromDate, step);
    while (all.has(d)) {
      if (ok.has(d)) return d;
      d = addDays(d, step);
    }
    return null;
  }
  function entryFocus(grid, selected) {
    const cells = grid.weeks.flat().filter((c) => c.inMonth && (c.state === "recorded" || c.state === "empty"));
    if (selected && cells.some((c) => c.date === selected)) return selected;
    return cells.length ? cells[cells.length - 1].date : null;
  }
  function legend() {
    return {
      families: FAMILIES.map((f) => ({ id: f.id, title: f.title, slot: f.slot })),
      sizes: BUCKETS.map(([, size], i) => ({ size, text: t("cal_size_" + (i + 1)) }))
    };
  }

  // src/days-view.mjs
  function h(tag, props = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k.startsWith("on") && typeof v === "function") e[k] = v;
      else e.setAttribute(k, v === true ? "" : String(v));
    }
    for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
    return e;
  }
  function actChip(mode) {
    return h("i", { class: "act-chip", style: "background:var(--act-" + familyOf(mode).id + ")", "aria-hidden": "true" });
  }
  function activityText(day) {
    const acts = dayActivities(day);
    if (!acts.length) return null;
    return h("span", { class: "day-acts" }, acts.map((a) => h("span", { class: "day-act" }, h("i", { class: "act-chip", style: "background:var(--act-" + a.id + ")", "aria-hidden": "true" }), a.title + (a.s > 0 ? " " + fmtSecs(a.s) : ""))));
  }
  function plainLine(text2) {
    return h("p", { class: "days-plain", role: "status" }, text2);
  }
  function rowButton(cls, kids, onclick, expanded) {
    return h("button", { class: "day-row " + cls, type: "button", onclick, "aria-expanded": expanded == null ? null : String(expanded) }, kids);
  }
  function createDaysView({ el, model, actions }) {
    const state = { screen: "list", date: null, open: null, speeds: false, view: "calendar", month: null, selected: null, refocus: null };
    const nextOffset = (day, daysMap) => {
      const d = new Date(Date.UTC(+day.date.slice(0, 4), +day.date.slice(5, 7) - 1, +day.date.slice(8, 10)) + 864e5).toISOString().slice(0, 10);
      const n = daysMap.get(d);
      return n ? n.tz_offset_min : void 0;
    };
    function noSummaries(m) {
      const box = h("div", { class: "card" });
      if (!m.days) {
        box.append(h("p", {}, t("days_no_phone")));
        return box;
      }
      box.append(plainLine(noDaysLine()));
      box.append(h("p", { class: "hint" }, t("days_none_hint")));
      if (m.hasTrace) box.append(h("button", { class: "toggle", type: "button", onclick: () => actions.exportRange() }, "\u2B07 " + t("days_export_range")));
      return box;
    }
    function renderList(m) {
      const st = statsFor(m.days, "all", m.today);
      const wrap = h("div");
      wrap.append(h("h2", { class: "days-title" }, t("days_back"), st ? h("span", { class: "hint days-period" }, st.label.toLowerCase()) : null));
      const rows = dayRows(m.days, m.today);
      if (!rows.length) {
        wrap.append(h("p", { class: "hint" }, t("days_empty")));
        return wrap;
      }
      const sw = h("div", { class: "stats-sel", role: "group", "aria-label": t("days_back") });
      for (const [k, label] of [["list", t("cal_view_list")], ["calendar", t("cal_view_calendar")]]) {
        sw.append(h("button", { class: "chip" + (state.view === k ? " on" : ""), type: "button", "aria-pressed": String(state.view === k), onclick: () => {
          state.view = k;
          render();
        } }, label));
      }
      wrap.append(sw);
      if (state.view === "calendar") {
        wrap.append(renderCalendar(m));
        return wrap;
      }
      const list = h("div", { class: "day-list" });
      for (const r of rows) {
        list.append(rowButton("", [h("b", {}, r.name), h("span", {}, r.text), activityText(r.day)], () => {
          state.screen = "day";
          state.date = r.date;
          state.open = null;
          state.speeds = false;
          render();
        }));
      }
      wrap.append(list);
      return wrap;
    }
    function openDay(date) {
      state.screen = "day";
      state.date = date;
      state.open = null;
      state.speeds = false;
      render();
    }
    function renderCalendar(m) {
      const range = monthRange(m.days, m.today);
      const box = h("div", { class: "cal" });
      if (!range) return box;
      if (!state.month || state.month < range.first || state.month > range.last) state.month = defaultMonth(m.days) || range.last;
      const grid = monthGrid(state.month, m.days, m.today);
      const shift = (n) => {
        state.month = addMonths(state.month, n);
        state.selected = null;
        render();
      };
      box.append(h(
        "div",
        { class: "days-nav cal-nav" },
        h("button", { class: "mini", type: "button", disabled: state.month <= range.first ? "" : null, "aria-label": t("cal_prev_month"), onclick: () => shift(-1) }, "\u25C0"),
        h("b", { class: "days-date", role: "status", "aria-live": "polite" }, grid.title),
        h("button", { class: "mini", type: "button", disabled: state.month >= range.last ? "" : null, "aria-label": t("cal_next_month"), onclick: () => shift(1) }, "\u25B6")
      ));
      const focusDate = entryFocus(grid, state.selected);
      const table = h("table", { class: "cal-grid", role: "grid", "aria-label": t("cal_grid", { month: grid.title }) });
      table.append(h("thead", {}, h("tr", {}, grid.weekdays.map((w) => h("th", { scope: "col" }, w)))));
      const body = h("tbody");
      for (const week of grid.weeks) {
        const tr = h("tr");
        for (const c of week) {
          const kids = [h("span", { class: "cal-num", "aria-hidden": "true" }, String(c.num))];
          if (c.state === "recorded") {
            for (const d of c.dots) {
              kids.push(h("span", {
                class: "cal-dot",
                "aria-hidden": "true",
                title: d.label,
                style: `grid-column:${d.slot % 3 + 1};grid-row:${Math.floor(d.slot / 3) + 1};width:${d.size}px;height:${d.size}px;background:var(--act-${d.id})`
              }));
            }
          } else if (c.state === "empty") kids.push(h("span", { class: "cal-ring", "aria-hidden": "true", title: t("cal_no_trip") }));
          const cls = "cal-cell " + c.state + (c.inMonth ? "" : " other-month") + (state.selected === c.date ? " selected" : "");
          let cellEl;
          if (c.state === "recorded" || c.state === "empty") {
            cellEl = h("button", {
              class: cls,
              type: "button",
              "data-date": c.date,
              "aria-label": c.label,
              "aria-pressed": String(state.selected === c.date),
              tabindex: c.date === focusDate ? "0" : "-1",
              onclick: () => {
                if (state.selected === c.date) openDay(c.date);
                else {
                  state.selected = c.date;
                  state.refocus = c.date;
                  render();
                }
              },
              onkeydown: (ev) => {
                const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[ev.key];
                if (!step) return;
                ev.preventDefault();
                const to = moveFocus(grid, c.date, step);
                const target = to && table.querySelector('[data-date="' + to + '"]');
                if (target) {
                  table.querySelectorAll('.cal-cell[tabindex="0"]').forEach((x) => x.setAttribute("tabindex", "-1"));
                  target.setAttribute("tabindex", "0");
                  target.focus();
                }
              }
            }, kids);
          } else cellEl = h("div", { class: cls, "aria-label": c.label }, kids);
          tr.append(h("td", { role: "gridcell" }, cellEl));
        }
        body.append(tr);
      }
      table.append(body);
      box.append(table);
      const sel = state.selected && m.days.get(state.selected);
      if (sel) {
        const r = dayRows(/* @__PURE__ */ new Map([[state.selected, sel]]), m.today)[0];
        const card = h("div", { class: "card cal-card", role: "region", "aria-label": r.name });
        card.append(h("h3", {}, r.name + " (" + state.selected + ")"), h("p", {}, r.text));
        const acts = dayActivities(sel);
        if (acts.length) card.append(h("p", { class: "day-acts" }, acts.map((a) => h("span", { class: "day-act" }, h("i", { class: "act-chip", style: "background:var(--act-" + a.id + ")", "aria-hidden": "true" }), a.title + " " + fmtSecs(a.s)))));
        card.append(h("div", { class: "days-actions" }, h("button", { class: "mini", type: "button", onclick: () => openDay(state.selected) }, t("cal_open_timeline"))), h("p", { class: "hint" }, t("cal_card_hint")));
        box.append(card);
      }
      const lg = legend();
      box.append(h(
        "div",
        { class: "cal-legend" },
        h("p", { class: "day-acts" }, lg.families.map((f) => h("span", { class: "day-act" }, h("i", { class: "act-chip", style: "background:var(--act-" + f.id + ")", "aria-hidden": "true" }), f.title))),
        h("p", { class: "day-acts" }, h("span", {}, t("cal_legend_size")), lg.sizes.map((s) => h("span", { class: "day-act" }, h("i", { class: "cal-size", style: `width:${s.size}px;height:${s.size}px`, "aria-hidden": "true" }), s.text))),
        h("p", { class: "hint" }, t("cal_legend_ring"))
      ));
      return box;
    }
    function renderDay(m) {
      const day = m.days.get(state.date);
      if (!day) {
        state.screen = "list";
        return renderList(m);
      }
      const dates = [...m.days.keys()].sort();
      const i = dates.indexOf(state.date);
      const go = (d) => {
        state.date = d;
        state.open = null;
        state.speeds = false;
        render();
      };
      const wrap = h("div");
      const rng = dayRange(day, nextOffset(day, m.days));
      wrap.append(h(
        "div",
        { class: "days-nav" },
        h("button", { class: "mini", type: "button", onclick: () => {
          state.screen = "list";
          render();
        } }, "\u25C0 " + t("days_back")),
        h("button", { class: "mini", type: "button", disabled: i <= 0 ? "" : null, "aria-label": t("days_prev"), onclick: () => go(dates[i - 1]) }, "\u25C0"),
        h("b", { class: "days-date" }, dayRows(/* @__PURE__ */ new Map([[day.date, day]]), m.today)[0].name + (daysBetween(day.date, m.today) > 1 ? "" : " (" + day.date + ")")),
        h("button", { class: "mini", type: "button", disabled: i >= dates.length - 1 ? "" : null, "aria-label": t("days_next"), onclick: () => go(dates[i + 1]) }, "\u25B6")
      ));
      if (day.atLeast === true) wrap.append(h("p", { class: "hint" }, t("days_gap_day")));
      wrap.append(h(
        "div",
        { class: "days-actions" },
        h("button", { class: "mini", type: "button", onclick: () => actions.showRange(rng.from, rng.to) }, t("days_show_on_map")),
        h("button", { class: "mini", type: "button", onclick: () => actions.exportDay(day) }, t("days_export_gpx"))
      ));
      const rows = dayTimeline(day);
      if (!rows.length) wrap.append(h("p", { class: "hint" }, t("days_day_empty")));
      const list = h("div", { class: "day-list" });
      for (const r of rows) {
        if (r.kind === "trip") {
          const open = state.open === r.key;
          list.append(rowButton("trip", [h("b", {}, actChip(effectiveMode(r.trip)), r.label), h("span", {}, r.when + " - " + r.detail)], () => {
            state.open = open ? null : r.key;
            state.speeds = false;
            render();
          }, open));
          if (open) list.append(renderTripCard(day, r.trip));
        } else {
          list.append(rowButton("stay", [h("b", {}, r.label), h("span", {}, r.when)], () => actions.showRange(r.start, r.end)));
        }
      }
      wrap.append(list);
      return wrap;
    }
    function renderTripCard(day, trip) {
      const c = tripCard(trip, day.tz_offset_min || 0);
      const card = h("div", { class: "card trip-card" });
      card.append(h("h3", {}, actChip(effectiveMode(trip)), c.title));
      card.append(h(
        "button",
        { class: "linklike", type: "button", "aria-expanded": String(state.speeds), onclick: () => {
          state.speeds = !state.speeds;
          render();
        } },
        c.numbers + (c.steps ? " - " + c.steps : "")
      ));
      if (state.speeds && c.speeds) card.append(h("p", { class: "hint" }, c.speeds));
      card.append(h("p", { class: "hint" }, c.origin));
      if (c.merged) card.append(h("p", { class: "hint" }, c.merged));
      if (c.partial) card.append(h("p", { class: "hint" }, t("days_gap_trip")));
      card.append(h(
        "div",
        { class: "days-actions" },
        h("button", { class: "mini", type: "button", onclick: () => actions.showRange(trip.start, trip.end) }, t("days_show_on_map")),
        h("button", { class: "mini", type: "button", onclick: () => actions.exportTrip(day, trip) }, t("days_export_gpx"))
      ));
      return card;
    }
    function render() {
      const m = model();
      el.textContent = "";
      if (!m.days || m.noFiles) {
        el.append(h("h2", { class: "days-title" }, t("days_back")), noSummaries(m));
        return;
      }
      if (!m.days.size) {
        el.append(h("h2", { class: "days-title" }, t("days_back")), h("p", { class: "hint" }, t("days_empty")));
        return;
      }
      el.append(state.screen === "day" ? renderDay(m) : renderList(m));
      if (state.refocus) {
        const b = el.querySelector('[data-date="' + state.refocus + '"]');
        state.refocus = null;
        if (b) b.focus();
      }
    }
    return { render };
  }
  function createStatsView({ el, model }) {
    const state = { period: "all", open: null };
    function render() {
      const m = model();
      el.textContent = "";
      el.append(h("h2", { class: "days-title" }, t("stats_title")));
      if (!m.days) {
        el.append(h("p", { class: "hint" }, t("stats_no_phone")));
        return;
      }
      if (m.noFiles) {
        el.append(h("div", { class: "card" }, plainLine(noDaysLine())));
        return;
      }
      const sel = h("div", { class: "stats-sel", role: "group", "aria-label": "Period" });
      for (const [k, label] of [["week", t("stats_week")], ["month", t("stats_month")], ["all", t("stats_all")]]) {
        sel.append(h("button", { class: "chip" + (state.period === k ? " on" : ""), type: "button", "aria-pressed": String(state.period === k), onclick: () => {
          state.period = k;
          state.open = null;
          render();
        } }, label));
      }
      el.append(sel);
      const st = statsFor(m.days, state.period, m.today);
      if (!st || !st.rows.length && !st.steps) {
        el.append(h("p", { class: "hint" }, t("stats_empty")));
        return;
      }
      el.append(h("p", { class: "stats-period" }, st.label));
      const note = statsNote(st);
      if (note) el.append(h("p", { class: "hint" }, note));
      const list = h("div", { class: "day-list" });
      for (const r of st.rows) {
        const open = state.open === r.key;
        const bar = h("i", { class: "stats-bar", style: `width:${Math.max(2, Math.round(r.share * 100))}%;background:var(--act-${familyOf(r.key).id})` });
        list.append(rowButton(
          "stat",
          [h("b", {}, actChip(r.key), r.label), h("span", {}, statsRowText(r, st.atLeast)), h("span", { class: "stats-bar-box", "aria-hidden": "true" }, bar)],
          () => {
            state.open = open ? null : r.key;
            render();
          },
          open
        ));
        if (open) list.append(h("p", { class: "hint stats-detail" }, statsDetail(r)));
      }
      if (st.steps) list.append(h("div", { class: "day-row stat static" }, h("b", {}, t("stats_steps_label")), h("span", {}, stepsText(st.steps))));
      el.append(list);
    }
    return { render };
  }

  // src/trace-merge.mjs
  var DELTA_DIR = "viewer-delta";
  var DELTA_KIND = "hopmap-trace-delta";
  var NO_RAW_MESSAGE = "Raw measurements stay on the phone: this phone no longer uploads them, so there is nothing to show in the raw view.";
  function parseDeltaName(name) {
    const m = /^(\d+)-(\d+)\.sealed$/.exec(String(name || ""));
    return m ? { baseId: m[1], seq: parseInt(m[2], 10) } : null;
  }
  function deltaFilesFor(storeNode, baseId) {
    if (baseId == null || !storeNode) return [];
    const dir = (storeNode.children || []).find((c) => c.type === "dir" && c.name === DELTA_DIR);
    if (!dir) return [];
    return (dir.children || []).filter((c) => c.type === "file").map((c) => ({ node: c, id: parseDeltaName(c.name) })).filter((x) => x.id && x.id.baseId === String(baseId)).sort((a, b) => a.id.seq - b.id.seq).map((x) => x.node);
  }
  function deltasIgnoredNote(env, storeNode) {
    if (!env || env.baseId != null || !storeNode) return "";
    const dir = (storeNode.children || []).find((c) => c.type === "dir" && c.name === DELTA_DIR);
    const n = dir ? (dir.children || []).filter((c) => c.type === "file" && parseDeltaName(c.name)).length : 0;
    return n ? ` (${n} delta file(s) ignored: this copy has no baseId, so it is updated daily only)` : "";
  }
  function deltaFeatures(env, baseId) {
    if (!env || env.kind !== DELTA_KIND || !Array.isArray(env.filtered)) return null;
    if (String(env.baseId) !== String(baseId)) return null;
    return env.filtered;
  }
  function featureTime(f) {
    const raw = f && f.properties && f.properties.timestamp;
    return typeof raw === "number" ? raw : Date.parse(raw || "");
  }
  function isDrawablePoint(f) {
    const c = f && f.geometry && f.geometry.type === "Point" && f.geometry.coordinates;
    if (!Array.isArray(c)) return false;
    const lon = c[0], lat = c[1];
    return typeof lon === "number" && typeof lat === "number" && Number.isFinite(lon) && Number.isFinite(lat) && lon >= -180 && lon <= 180 && lat >= -90 && lat <= 90;
  }
  function latestFeatureTime(features) {
    let m = -Infinity;
    for (const f of features || []) {
      const t2 = featureTime(f);
      if (t2 > m) m = t2;
    }
    return m;
  }
  function mergeFeatures(...lists) {
    const seen = /* @__PURE__ */ new Set();
    const dated = [];
    const undated = [];
    for (const list of lists) {
      for (const f of list || []) {
        if (!f || typeof f !== "object") continue;
        const t2 = featureTime(f);
        if (!Number.isFinite(t2)) {
          undated.push(f);
          continue;
        }
        if (seen.has(t2)) continue;
        seen.add(t2);
        dated.push({ t: t2, f });
      }
    }
    dated.sort((a, b) => a.t - b.t);
    return dated.map((x) => x.f).concat(undated);
  }
  function combineSets(baseSets, deltaLists) {
    return {
      filtered: deltaLists && deltaLists.length ? mergeFeatures(baseSets.filtered, ...deltaLists) : baseSets.filtered,
      raw: baseSets.raw || [],
      noRaw: !!baseSets.noRaw
    };
  }
  var MIN_STALE_MS = 30 * 6e4;
  var OLD_BASE_STALE_MS = 6 * 36e5;
  var NEW_BASE_STALE_MS = 26 * 36e5;
  function staleLimitMs({ hasBaseId = false, fromDelta = false, declaredIntervalMs = null } = {}) {
    const base = hasBaseId && !fromDelta ? NEW_BASE_STALE_MS : OLD_BASE_STALE_MS;
    const declared = Number.isFinite(declaredIntervalMs) && declaredIntervalMs > 0 ? declaredIntervalMs * 3 : 0;
    return Math.max(MIN_STALE_MS, declared, base);
  }
  function freshnessWarning({ lastUpdateMs, nowMs, hasBaseId = false, fromDelta = false, declaredIntervalMs = null }) {
    if (!Number.isFinite(lastUpdateMs)) return "";
    const age = nowMs - lastUpdateMs;
    if (age <= staleLimitMs({ hasBaseId, fromDelta, declaredIntervalMs })) return "";
    const h2 = Math.round(age / 36e5);
    return ` \u26A0 last update from the phone ${h2} h ago (the phone only uploads when it has something new, so it may simply be idle or offline)`;
  }

  // src/trace-render.mjs
  var STATIC_MAX_POINTS = 1500;
  var DETAIL_ZOOM = 16;
  var MAX_PADS_IN_VIEW = 1500;
  function hopArc(a, b, n) {
    const k = Math.cos((a[0] + b[0]) / 2 * Math.PI / 180) || 1;
    const dx = (b[1] - a[1]) * k, dy = b[0] - a[0];
    const len = Math.hypot(dx, dy);
    if (len === 0) return [a, b];
    let px = -dy / len, py = dx / len;
    if (py < 0 || py === 0 && px < 0) {
      px = -px;
      py = -py;
    }
    const h2 = 0.28 * len;
    const c = [(a[0] + b[0]) / 2 + py * h2, (a[1] + b[1]) / 2 + px * h2 / k];
    const out = [];
    for (let i = 0; i <= n; i++) {
      const t2 = i / n, u = 1 - t2;
      out.push([u * u * a[0] + 2 * u * t2 * c[0] + t2 * t2 * b[0], u * u * a[1] + 2 * u * t2 * c[1] + t2 * t2 * b[1]]);
    }
    return out;
  }
  var BUCKETS2 = 6;
  function motionsOf(pts) {
    let prev = "unknown";
    return pts.map((p) => {
      const m = p.f.properties?.movement;
      if (m) prev = m;
      return prev;
    });
  }
  function visibleParts(use, inView, segInView) {
    const vis = use.map(inView);
    const seg = (k) => vis[k] || vis[k + 1] || segInView(use[k], use[k + 1]);
    const parts = [];
    let part = [];
    for (let k = 0; k < use.length; k++) {
      const touches = vis[k] || k > 0 && seg(k - 1) || k < use.length - 1 && seg(k);
      if (touches) part.push(use[k]);
      else if (part.length) {
        parts.push(part);
        part = [];
      }
    }
    if (part.length) parts.push(part);
    return { parts, vis };
  }
  function addHopTrace(L2, map2, layer, pts, o) {
    const n = pts.length;
    const style = o.style;
    const motions = o.byMotion ? motionsOf(pts) : null;
    const idxOf = new Map(pts.map((p, i) => [p, i]));
    const gaps = findGaps(pts);
    const stills = o.still === false ? [] : findStillPeriods(pts);
    const hidePad = /* @__PURE__ */ new Set();
    const cutBefore = new Set(gaps.map((g) => g.i));
    const skipInside = /* @__PURE__ */ new Set();
    stills.forEach((s) => {
      for (let k = s.from; k <= s.to; k++) hidePad.add(pts[k]);
      for (let k = s.from + 1; k < s.to; k++) skipInside.add(pts[k]);
      cutBefore.add(s.to);
    });
    const runs = [];
    {
      let cur = [];
      for (let i = 0; i < n; i++) {
        if (skipInside.has(pts[i])) continue;
        if (cutBefore.has(i) && cur.length) {
          runs.push(cur);
          cur = [];
        }
        cur.push(pts[i]);
      }
      if (cur.length) runs.push(cur);
    }
    const dyn = L2.layerGroup().addTo(layer);
    const stat = { vertices: 0, pads: 0, lines: 0 };
    gaps.forEach((g) => {
      const a = pts[g.i - 1], b = pts[g.i];
      const ll = [[a.lat, a.lon], [b.lat, b.lon]];
      const text2 = gapLabel(g, a, b);
      L2.polyline(ll, { color: "#6b7280", weight: 2, opacity: 0.6, dashArray: "10 8", interactive: false }).addTo(layer);
      L2.polyline(ll, { color: "#6b7280", weight: 14, opacity: 0 }).bindTooltip(text2, { sticky: true }).addTo(layer);
    });
    stills.forEach((s) => {
      const label = stillLabel(s, o.fmtTime);
      const detail = `${s.count} points` + (s.numFrom ? ` (#${s.numFrom} to #${s.numTo})` : "");
      L2.circleMarker([s.lat, s.lon], { radius: 10, color: style.stroke, weight: 3, fillColor: style.pad, fillOpacity: 0.9, opacity: 1 }).bindTooltip(`${label}<br>${detail}`, { direction: "top", offset: [0, -8] }).bindPopup(`<b>${label}</b><br>${detail}`).addTo(layer);
    });
    function lineStyle(motion, b) {
      return {
        color: motions && o.motionColors && o.motionColors[motion] || style.arc,
        weight: 3,
        dashArray: "2 7",
        lineCap: "round",
        opacity: 0.3 + 0.7 * (b / (BUCKETS2 - 1)),
        interactive: false
      };
    }
    function drawLines(runPts, samples) {
      const buckets = /* @__PURE__ */ new Map();
      for (let k = 1; k < runPts.length; k++) {
        const i = idxOf.get(runPts[k]);
        const age = Math.min(BUCKETS2 - 1, Math.floor((i - 1) / Math.max(1, n - 1) * BUCKETS2));
        const key = (motions ? motions[i] : "") + "|" + age;
        if (!buckets.has(key)) buckets.set(key, []);
        const arc = hopArc([runPts[k - 1].lat, runPts[k - 1].lon], [runPts[k].lat, runPts[k].lon], samples);
        stat.vertices += arc.length;
        buckets.get(key).push(arc);
      }
      buckets.forEach((lines, key) => {
        const [motion, ageStr] = key.split("|");
        L2.polyline(lines, lineStyle(motion, +ageStr)).addTo(dyn);
        stat.lines++;
      });
    }
    const radius = n > 5e3 ? 3 : 5;
    function drawPad(p) {
      const i = idxOf.get(p);
      const fade = n > 1 ? i / (n - 1) : 1;
      const c = pointClass(p);
      const odd = c.coarse || c.nonGps;
      const pad = L2.circleMarker([p.lat, p.lon], odd ? { radius, color: "#6b7280", weight: 1.5, dashArray: "2 2", fillColor: "#ffffff", fillOpacity: 0.15, opacity: 0.8 } : { radius, color: style.stroke, weight: 1, fillColor: style.pad, fillOpacity: 0.35 + 0.65 * fade, opacity: 0.4 + 0.6 * fade }).bindTooltip(o.label(p), { direction: "top", offset: [0, -6] });
      if (o.onPadClick) pad.on("click", () => o.onPadClick(p));
      pad.addTo(dyn);
      stat.pads++;
    }
    function render() {
      dyn.clearLayers();
      stat.vertices = 0;
      stat.pads = 0;
      stat.lines = 0;
      if (n <= STATIC_MAX_POINTS) {
        runs.forEach((r) => drawLines(r, 10));
        pts.forEach((p) => {
          if (!hidePad.has(p)) drawPad(p);
        });
        return;
      }
      const detail = map2.getZoom() >= DETAIL_ZOOM;
      const view = map2.getBounds().pad(0.25);
      const inView = (p) => view.contains([p.lat, p.lon]);
      const segInView = (a, b) => view.intersects([[a.lat, a.lon], [b.lat, b.lon]]);
      const shown = [];
      runs.forEach((r) => {
        let use = r;
        if (!detail) use = r._simp || (r._simp = simplifyIndices(r, SIMPLIFY_TOLERANCE_M).map((k) => r[k]));
        const { parts, vis } = visibleParts(use, inView, segInView);
        parts.forEach((part) => drawLines(part, detail ? 6 : 4));
        use.forEach((p, k) => {
          if (vis[k] && !hidePad.has(p)) shown.push(p);
        });
      });
      const step = shown.length > MAX_PADS_IN_VIEW ? shown.length / MAX_PADS_IN_VIEW : 1;
      for (let k = 0; k < shown.length; k += step) drawPad(shown[Math.floor(k)]);
    }
    let timer = null;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(render, 80);
    };
    if (n > STATIC_MAX_POINTS) {
      layer.on("add", () => {
        map2.on("moveend zoomend", schedule);
        schedule();
      });
      layer.on("remove", () => {
        clearTimeout(timer);
        map2.off("moveend zoomend", schedule);
      });
    }
    if (n <= STATIC_MAX_POINTS || map2.hasLayer(layer)) render();
    return { gaps, stills, update: render, stats: () => ({ ...stat, n, gaps: gaps.length, stills: stills.length }) };
  }

  // src/phase-accuracy.mjs
  function median(arr) {
    const a = arr.filter((v) => typeof v === "number" && isFinite(v)).sort((x, y) => x - y);
    if (!a.length) return null;
    return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
  }
  function accuracyByCategory(phases) {
    const out = {};
    const meds = {}, pool = {};
    for (const ph of phases) {
      const m = median(ph.accs);
      if (m === null) continue;
      (meds[ph.cat] = meds[ph.cat] || []).push(m);
      (pool[ph.cat] = pool[ph.cat] || []).push(...ph.accs.filter((v) => typeof v === "number" && isFinite(v)));
    }
    for (const cat of Object.keys(meds)) {
      out[cat] = { phases: meds[cat].length, medianOfMedians: median(meds[cat]), pooled: median(pool[cat]), min: Math.min(...meds[cat]), max: Math.max(...meds[cat]) };
    }
    return out;
  }

  // src/unpair.mjs
  var UNPAIR_MARKER = "viewer-unpaired.sealed";
  var UNPAIR_KIND = "hopmap-viewer-unpaired";
  function isUnpairMarker(env) {
    if (!env || typeof env !== "object" || env.kind !== UNPAIR_KIND) return false;
    return env.v === void 0 || Number.isInteger(env.v) && env.v >= 1;
  }
  async function checkUnpairMarker({ fetchBytes: fetchBytes2, open }) {
    let bytes;
    try {
      bytes = await fetchBytes2();
    } catch (e) {
      return "retry";
    }
    let env;
    try {
      env = await open(bytes);
    } catch (e) {
      return "leftover";
    }
    return isUnpairMarker(env) ? "unpaired" : "leftover";
  }
  function keysUnder(cache, dir) {
    const keys = cache instanceof Map ? [...cache.keys()] : Object.keys(cache);
    const prefix = dir + "/";
    return keys.filter((k) => k === dir || k.startsWith(prefix));
  }
  function dropDeviceCaches(dir, ...caches) {
    for (const c of caches) {
      for (const k of keysUnder(c, dir)) {
        if (c instanceof Map) c.delete(k);
        else delete c[k];
      }
    }
  }
  function staleDeltaKeys(cache, dir, baseId, parseName) {
    const prefix = dir + "/viewer-delta/";
    return Object.keys(cache).filter((k) => {
      if (!k.startsWith(prefix)) return false;
      const id = parseName(k.slice(prefix.length));
      return !id || baseId == null || id.baseId !== String(baseId);
    });
  }

  // src/api-fetch.mjs
  var API_TIMEOUT_MS = 6e4;
  var NetworkError = class extends Error {
    constructor(message, status) {
      super(message);
      this.name = "NetworkError";
      if (status != null) this.status = status;
    }
  };
  function isNetworkError(e) {
    return !!e && (e instanceof NetworkError || e.name === "NetworkError" || e instanceof TypeError && /fetch|network/i.test(e.message));
  }
  function makeApiFetch({ fetchImpl, token, timeoutMs = API_TIMEOUT_MS }) {
    return async function apiFetch2(url, opts = {}) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      const outer = opts.signal;
      if (outer) {
        if (outer.aborted) ctl.abort();
        else outer.addEventListener("abort", () => ctl.abort(), { once: true });
      }
      try {
        return await fetchImpl(url, { ...opts, signal: ctl.signal, headers: { "X-HopMap-Client": "1", "X-HopMap-Token": token, ...opts.headers || {} } });
      } catch (e) {
        clearTimeout(timer);
        if (outer && outer.aborted) throw e;
        if (ctl.signal.aborted) throw new NetworkError(`HTTP request timed out after ${Math.round(timeoutMs / 1e3)} s (network)`);
        throw new NetworkError(`network error: ${e && e.message ? e.message : e}`);
      }
    };
  }
  async function fetchBytes(apiFetch2, p) {
    const r = await apiFetch2("/api/webdav/file?path=" + encodeURIComponent(p));
    if (!r.ok) throw new NetworkError(p + " \u2192 HTTP " + r.status, r.status);
    try {
      return new Uint8Array(await r.arrayBuffer());
    } catch (e) {
      throw new NetworkError(p + " \u2192 download interrupted (network)");
    }
  }

  // src/single-flight.mjs
  function makeSerialRunner(fn) {
    let current2 = null;
    let again = false;
    return function run({ ifIdle = false } = {}) {
      if (current2) {
        if (!ifIdle) again = true;
        return current2;
      }
      current2 = (async () => {
        try {
          do {
            again = false;
            await fn();
          } while (again);
        } finally {
          current2 = null;
        }
      })();
      return current2;
    };
  }
  function shareInFlight(map2, key, fn) {
    const running = map2.get(key);
    if (running) return running;
    const p = Promise.resolve().then(fn).finally(() => {
      if (map2.get(key) === p) map2.delete(key);
    });
    map2.set(key, p);
    return p;
  }

  // src/device-name.mjs
  var text = (x) => typeof x === "string" ? x.trim() : "";
  function modelName(device) {
    if (!device || typeof device !== "object") return "";
    const man = text(device.manufacturer), mod = text(device.model);
    return (man && mod && mod.toLowerCase().startsWith(man.toLowerCase()) ? mod : [man, mod].filter(Boolean).join(" ")).trim();
  }
  function nameFrom({ env, status, deltas } = {}) {
    return text(status && status.deviceName) || newestDeltaName(deltas) || text(env && env.deviceName) || modelName(env && env.device) || modelName(status && status.device) || "";
  }
  function newestDeltaName(deltas) {
    if (!Array.isArray(deltas)) return "";
    const key = (d) => Number.isFinite(d && d.seq) ? d.seq : -1;
    const at = (d) => {
      const t2 = Date.parse(d && d.exportedAt);
      return Number.isFinite(t2) ? t2 : 0;
    };
    const sorted = deltas.filter((d) => d && text(d.deviceName)).sort((a, b) => key(b) - key(a) || at(b) - at(a));
    return sorted.length ? text(sorted[0].deviceName) : "";
  }
  var idOf = (dir) => String(dir || "").split("/").filter(Boolean).pop() || String(dir || "");
  function fallbackLabel(dir) {
    const id = idOf(dir).replace(/[^A-Za-z0-9]/g, "");
    return id ? `Phone (id ${id.slice(0, 4)})` : "Phone";
  }
  function displayName(dir, sources, remembered, custom) {
    return text(custom && custom[dir]) || nameFrom(sources) || text(remembered && remembered[dir]) || fallbackLabel(dir);
  }
  function nameSource(dir, sources, remembered, custom) {
    if (text(custom && custom[dir])) return "owner (set in the viewer)";
    if (nameFrom(sources)) return "phone";
    if (text(remembered && remembered[dir])) return "remembered";
    return "none (fallback label)";
  }
  function isUnnamed(dir, sources, remembered, custom) {
    return !(text(custom && custom[dir]) || nameFrom(sources) || text(remembered && remembered[dir]));
  }
  function setCustomName(custom, dir, name) {
    const n = text(name).replace(/\s+/g, " ").slice(0, 60);
    const next = { ...custom || {} };
    if (n) next[dir] = n;
    else delete next[dir];
    return next;
  }
  function remember(remembered, dir, sources) {
    const n = nameFrom(sources);
    if (!n || remembered && remembered[dir] === n) return remembered || {};
    return { ...remembered || {}, [dir]: n };
  }

  // src/phones.mjs
  var STATE = {
    PAIRED: "paired",
    // pairing + copy listed + key opens it (or not tried yet)
    NOT_PAIRED: "not_paired",
    // a folder, no saved pairing
    COPY_MISSING: "copy_missing",
    // a saved pairing, the folder is there, but it holds no viewer copy
    KEY_STALE: "key_stale",
    // a saved pairing, a copy, but the key no longer opens it
    GONE: "gone"
    // a saved pairing, the folder is not on the server any more
  };
  function classifyPhones({ folders = [], pairingDirs = [], copyState: copyState2 = {}, scanOk = true } = {}) {
    const pairs = new Set(pairingDirs);
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const f of folders) {
      if (!f || seen.has(f.dir)) continue;
      seen.add(f.dir);
      const pairing2 = pairs.has(f.dir);
      const cs = copyState2[f.dir];
      const copyReadable = f.hasCopy ? cs === "ok" ? true : cs === "bad" ? false : null : false;
      let state = STATE.NOT_PAIRED;
      if (pairing2) state = !f.hasCopy ? STATE.COPY_MISSING : cs === "bad" ? STATE.KEY_STALE : STATE.PAIRED;
      out.push({ dir: f.dir, state, pairing: pairing2, copyListed: !!f.hasCopy, copyReadable, paired: state === STATE.PAIRED });
    }
    for (const d of pairingDirs) {
      if (seen.has(d)) continue;
      seen.add(d);
      out.push({ dir: d, state: scanOk ? STATE.GONE : STATE.PAIRED, pairing: true, copyListed: scanOk ? false : null, copyReadable: null, paired: !scanOk });
    }
    return out;
  }
  function shortId(dir) {
    const id = String(dir || "").split("/").filter(Boolean).pop() || "";
    return id.slice(0, 8);
  }
  function diagnosticLine(entry, nameSource2) {
    const yn = (v) => v === true ? "yes" : v === false ? "no" : "unknown";
    return `${shortId(entry.dir)}  state=${entry.state}  pairing=${yn(entry.pairing)}  copy listed=${yn(entry.copyListed)}  copy readable=${yn(entry.copyReadable)}  name from=${nameSource2 || "none"}`;
  }

  // src/parking-flags.mjs
  var SAME_PARKING_MS = 60 * 6e4;
  var MAX_TRACE_GAP_MS = 15 * 6e4;
  var isNum3 = (x) => typeof x === "number" && Number.isFinite(x);
  function nearestIdx(pts, ms) {
    let lo = 0, hi = pts.length - 1;
    if (hi < 0) return -1;
    while (lo < hi) {
      const mid = lo + hi >> 1;
      if (pts[mid].t < ms) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && Math.abs(pts[lo - 1].t - ms) <= Math.abs(pts[lo].t - ms)) lo--;
    return lo;
  }
  function parkingFlags({ record, days, pts, maxGapMs = MAX_TRACE_GAP_MS } = {}) {
    const out = [];
    if (record && isNum3(record.at) && isNum3(record.lat) && isNum3(record.lon)) out.push({ at: record.at, lat: record.lat, lon: record.lon, exact: true, manual: !!record.manual });
    const seen = /* @__PURE__ */ new Set();
    for (const d of days || []) {
      const start = d && d.parking && d.parking.start;
      if (!isNum3(start) || seen.has(start)) continue;
      seen.add(start);
      if (record && isNum3(record.at) && Math.abs(record.at - start) <= SAME_PARKING_MS) continue;
      const i = nearestIdx(pts || [], start);
      if (i < 0 || Math.abs(pts[i].t - start) > maxGapMs) continue;
      out.push({ at: start, lat: pts[i].lat, lon: pts[i].lon, exact: false, manual: false });
    }
    return out.sort((a, b) => a.at - b.at);
  }
  function groupFlags(flags, thresholdM) {
    const groups = [];
    for (const f of [...flags || []].sort((a, b) => a.at - b.at)) {
      const g = thresholdM > 0 ? groups.find((x) => distM(x, f) < thresholdM) : null;
      if (g) {
        g.items.push(f);
        recentre(g);
      } else groups.push({ lat: f.lat, lon: f.lon, items: [f] });
    }
    return groups;
  }
  function recentre(g) {
    const exact = g.items.find((i) => i.exact);
    const src = exact ? [exact] : g.items;
    g.lat = src.reduce((s, i) => s + i.lat, 0) / src.length;
    g.lon = src.reduce((s, i) => s + i.lon, 0) / src.length;
  }
  function groupPopupText(group, clock) {
    const times = group.items.map((i) => clock(i.at));
    return group.items.length === 1 ? t("parking_popup_nodist", { at: times[0] }) : t("parking_group_popup", { n: group.items.length, times: times.join(", ") });
  }

  // src/view-prefs.mjs
  var VIEW_TRACE = "trace";
  var VIEW_LIVE = "live";
  var DEFAULT_PARKING_MERGE_M = 30;
  var PARKING_MERGE_MIN_M = 0;
  var PARKING_MERGE_MAX_M = 1e3;
  function parsePrefs(text2) {
    let o = null;
    try {
      o = JSON.parse(text2 || "null");
    } catch (e) {
      o = null;
    }
    const modes = {};
    if (o && o.modes && typeof o.modes === "object") {
      for (const [dir, m] of Object.entries(o.modes)) if (m === VIEW_LIVE || m === VIEW_TRACE) modes[dir] = m;
    }
    return { modes, parkingMergeM: clampMerge(o && o.parkingMergeM) };
  }
  function clampMerge(x) {
    const n = typeof x === "string" && x.trim() !== "" ? Number(x) : x;
    if (!Number.isFinite(n) || n < PARKING_MERGE_MIN_M) return DEFAULT_PARKING_MERGE_M;
    return Math.min(PARKING_MERGE_MAX_M, Math.round(n));
  }
  var modeOf = (prefs, dir) => prefs && prefs.modes && prefs.modes[dir] === VIEW_LIVE ? VIEW_LIVE : VIEW_TRACE;
  function withMode(prefs, dir, mode) {
    const modes = { ...prefs && prefs.modes };
    if (mode === VIEW_LIVE) modes[dir] = VIEW_LIVE;
    else delete modes[dir];
    return { ...prefs, modes };
  }
  var withParkingMerge = (prefs, m) => ({ ...prefs, parkingMergeM: clampMerge(m) });

  // src/busy.mjs
  function nextFrame(win = typeof window !== "undefined" ? window : null) {
    if (win && typeof win.requestAnimationFrame === "function") {
      return new Promise((res) => win.requestAnimationFrame(() => win.setTimeout(res, 0)));
    }
    return new Promise((res) => setTimeout(res, 0));
  }
  function createBusy({ render, onError, delayMs = 400, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    const tasks = /* @__PURE__ */ new Map();
    let seq = 0;
    const lines = () => [...tasks.values()].filter((x) => x.shown).map((x) => x.label);
    const refresh = () => {
      if (render) render(lines());
    };
    function start(label, delay) {
      const id = ++seq;
      const task = { label, shown: false, timer: null };
      tasks.set(id, task);
      const reveal = () => {
        task.timer = null;
        if (tasks.get(id) === task) {
          task.shown = true;
          refresh();
        }
      };
      if (delay <= 0) reveal();
      else task.timer = setTimer(reveal, delay);
      return {
        progress(text2) {
          if (tasks.get(id) === task && task.label !== text2) {
            task.label = text2;
            if (task.shown) refresh();
          }
        },
        end() {
          if (!tasks.has(id)) return;
          if (task.timer != null) clearTimer(task.timer);
          const was = task.shown;
          tasks.delete(id);
          if (was) refresh();
        }
      };
    }
    async function run(label, fn, opts = {}) {
      const h2 = start(label, opts.delayMs ?? delayMs);
      try {
        return await fn(h2);
      } catch (e) {
        if (opts.errorText && onError) onError(typeof opts.errorText === "function" ? opts.errorText(e) : String(opts.errorText));
        if (opts.swallow) return void 0;
        throw e;
      } finally {
        h2.end();
      }
    }
    return { run, start, active: () => tasks.size, visible: lines };
  }

  // src/camera.mjs
  function cameraAction({ live, reason }) {
    if (live) return "follow";
    if (reason === "follow") return "follow";
    if (reason === "open" || reason === "range" || reason === "fit") return "fit";
    return "none";
  }
  function createCameraState() {
    let pending = null, fittedKey = null;
    return {
      request(reason) {
        pending = reason;
      },
      reset() {
        pending = null;
        fittedKey = null;
      },
      take(key) {
        const reason = pending || (key !== fittedKey ? "open" : "refresh");
        pending = null;
        return reason;
      },
      moved(key) {
        fittedKey = key;
      }
    };
  }

  // src/moment.mjs
  var STAY_MIN_MS = 10 * 60 * 1e3;
  function findMoment(times, requested, gapMs = STAY_MIN_MS, flaggedGapBefore = () => false, stayUntil = (i) => times[i]) {
    const n = times.length;
    if (n === 0) return null;
    let lo = 0, hi = n;
    while (lo < hi) {
      const mid = lo + hi >>> 1;
      if (times[mid] < requested) lo = mid + 1;
      else hi = mid;
    }
    const ge = lo;
    if (ge < n && times[ge] === requested) {
      let last = ge;
      while (last + 1 < n && times[last + 1] === requested) last++;
      return { index: last, before: ge > 0 ? ge - 1 : null, after: last + 1 < n ? last + 1 : null, offsetMs: 0, exact: true, inGap: false, inStay: false };
    }
    const before = ge > 0 ? ge - 1 : null;
    const after = ge < n ? ge : null;
    if (before === null) return { index: after, before: null, after, offsetMs: times[after] - requested, exact: false, inGap: false, inStay: false };
    if (after === null) return { index: before, before, after: null, offsetMs: times[before] - requested, exact: false, inGap: false, inStay: false };
    if (stayUntil(before) >= requested) return { index: before, before, after, offsetMs: times[before] - requested, exact: false, inGap: false, inStay: true };
    const dB = requested - times[before], dA = times[after] - requested;
    const closest = dB <= dA ? before : after;
    const inGap = times[after] - times[before] > gapMs || !!flaggedGapBefore(after);
    return { index: closest, before, after, offsetMs: times[closest] - requested, exact: false, inGap, inStay: false };
  }
  function momentIndex(pts) {
    const out = { src: [], times: [], until: [], nums: [], movement: [], gapReason: [] };
    (pts || []).forEach((p, i) => {
      if (!p || !Number.isFinite(p.t) || p.t <= 0) return;
      const props = p.f && p.f.properties || {};
      const r = props.replaced_timestamp;
      const ru = typeof r === "number" ? r : Date.parse(r || "");
      out.src.push(i);
      out.times.push(p.t);
      out.until.push(Number.isFinite(ru) ? Math.max(p.t, ru) : p.t);
      out.nums.push(p.num);
      out.movement.push(typeof props.movement === "string" ? props.movement : "");
      out.gapReason.push(typeof props.gap_reason === "string" ? props.gap_reason : "");
    });
    return out;
  }
  function findInIndex(idx, requested, gapMs = STAY_MIN_MS) {
    return findMoment(idx.times, requested, gapMs, (i) => idx.gapReason[i] !== "", (i) => idx.until[i]);
  }
  var two4 = (n) => String(n).padStart(2, "0");
  var localOffsetAt = (ms) => -new Date(ms).getTimezoneOffset();
  function toInputValue(ms, offsetAt = localOffsetAt) {
    const d = new Date(ms + offsetAt(ms) * 6e4);
    return d.getUTCFullYear() + "-" + two4(d.getUTCMonth() + 1) + "-" + two4(d.getUTCDate()) + "T" + two4(d.getUTCHours()) + ":" + two4(d.getUTCMinutes());
  }
  var INPUT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;
  function fromInputValue(text2, offsetAt = localOffsetAt) {
    const m = INPUT_RE.exec(String(text2 || ""));
    if (!m) return null;
    const [y, mo, d, h2, mi, s] = [+m[1], +m[2], +m[3], +m[4], +m[5], +(m[6] || 0)];
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h2 > 23 || mi > 59 || s > 59) return null;
    const wall = Date.UTC(y, mo - 1, d, h2, mi, s);
    if (new Date(wall).getUTCMonth() !== mo - 1) return null;
    const before = offsetAt(wall - 864e5), after = offsetAt(wall + 864e5);
    const cands = [.../* @__PURE__ */ new Set([before, after])].map((off) => wall - off * 6e4).filter((ms) => offsetAt(ms) === (wall - ms) / 6e4).sort((a, b) => a - b);
    if (cands.length) return cands[0];
    return wall - before * 6e4;
  }
  function momentBounds(firstMs, lastMs, offsetAt = localOffsetAt) {
    const firstMin = Math.floor(firstMs / 6e4) * 6e4;
    return {
      firstMs,
      lastMs,
      minValue: toInputValue(firstMin, offsetAt),
      maxValue: toInputValue(lastMs, offsetAt),
      containsMinute: (ms) => ms >= firstMin && ms <= lastMs,
      firstDate: toInputValue(firstMs, offsetAt).slice(0, 10),
      lastDate: toInputValue(lastMs, offsetAt).slice(0, 10),
      /** "HH:mm": the earliest time proposed on a date (the first point on the first day, else midnight). */
      earliest: (date) => date === toInputValue(firstMs, offsetAt).slice(0, 10) ? toInputValue(firstMs, offsetAt).slice(11) : "00:00",
      latest: (date) => date === toInputValue(lastMs, offsetAt).slice(0, 10) ? toInputValue(lastMs, offsetAt).slice(11) : "23:59"
    };
  }
  function momentDuration(seconds) {
    const s = Math.floor(seconds);
    if (s < 60) return "under 1 min";
    const min = Math.floor(s / 60);
    if (min < 60) return min + " min";
    const h2 = Math.floor(min / 60), r = min % 60;
    return r === 0 ? h2 + " h" : h2 + " h " + r;
  }
  var REASONS = ["process_restarted", "alarm_late", "service_overdue", "timer_late", "location_off", "permission_missing", "recording_off", "no_fix", "no_gps_fix", "unknown"];
  var ACTIVITY = { walking: "find_moment_act_walking", vehicle: "find_moment_act_vehicle", stopped: "find_moment_act_stopped" };
  function outsideText(requestedMs, bounds, offsetAt = localOffsetAt) {
    if (bounds.containsMinute(requestedMs)) return "";
    const date = toInputValue(requestedMs, offsetAt).slice(0, 10);
    if (date >= bounds.firstDate && date <= bounds.lastDate) return t("find_moment_outside", { from: bounds.earliest(date), to: bounds.latest(date) });
    return t("find_moment_outside_period", { from: bounds.minValue.replace("T", " "), to: bounds.maxValue.replace("T", " ") });
  }
  function momentLines(r, idx, requestedMs, offsetAt = localOffsetAt) {
    const clock = (ms) => toInputValue(ms, offsetAt).slice(11);
    const dayOf = (ms) => toInputValue(ms, offsetAt).slice(0, 10);
    const date = dayOf(requestedMs);
    const lines = [];
    if (!r.inStay) {
      if (r.exact) lines.push(t("find_moment_exact"));
      else if (r.offsetMs < 0) lines.push(t("find_moment_before", { time: momentDuration(-r.offsetMs / 1e3) }));
      else lines.push(t("find_moment_after", { time: momentDuration(r.offsetMs / 1e3) }));
    }
    const act = ACTIVITY[idx.movement[r.index]];
    if (act) lines.push(t("find_moment_activity", { activity: t(act) }));
    if (r.inStay) lines.push(t("find_moment_still", { from: clock(idx.times[r.index]), to: clock(idx.until[r.index]) }));
    let other = null;
    if (r.inGap && r.before !== null && r.after !== null) {
      lines.push(t("find_moment_gap", { from: clock(idx.times[r.before]), n1: idx.nums[r.before], to: clock(idx.times[r.after]), n2: idx.nums[r.after] }));
      const code = idx.gapReason[r.after];
      if (code && REASONS.includes(code)) lines.push(t("trace_gap_reason", { reason: t("trace_gap_reason_" + code) }));
      other = r.index === r.before ? r.after : r.before;
    }
    const onDay = r.before !== null && dayOf(idx.times[r.before]) === date || r.after !== null && dayOf(idx.times[r.after]) === date;
    if (!onDay && !r.inStay) lines.push(t("find_moment_no_day"));
    return { lines, other, otherText: other === null ? "" : t("find_moment_other_side", { n: idx.nums[other], time: clock(idx.times[other]) }) };
  }

  // src/main.js
  setLocale(pickLocale(typeof navigator !== "undefined" ? navigator.languages : []));
  var $ = (id) => document.getElementById(id);
  applyPalette(document.documentElement, "light");
  var map = L.map("map").setView([48.8566, 2.3522], 5);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
  }).addTo(map);
  map.keyboard.disable();
  map.on("dragstart zoomstart", () => {
    followPosition = false;
    updateFollowBtn();
  });
  function updateFollowBtn() {
    const b = $("followBtn");
    if (b) b.classList.toggle("on", followPosition);
  }
  var DAV_ROOT = "HopMap";
  var SEALED_NAME = VIEWER_SEALED_NAME;
  var traceLayer = null;
  var sealedSets = null;
  var sealedMeta = null;
  var daysCache = {};
  var parkingCache = {};
  var daysState = { dir: null, reads: /* @__PURE__ */ new Map(), noFiles: true, map: /* @__PURE__ */ new Map(), parking: null, phonePos: null };
  var parkingMarker = null;
  var daysView = null;
  var statsView = null;
  var sealedCache = {};
  var paired = null;
  var pairings = [];
  var copyState = {};
  var pairingFor = (storePath) => pairings.find((x) => dirOf(x.sealedPath) === storePath) || null;
  async function savePairings() {
    if (!window.electronSecret) return;
    try {
      await window.electronSecret.set(JSON.stringify({ v: 3, pairings }));
    } catch (e) {
    }
  }
  var camera = createCameraState();
  var followPosition = true;
  var scanData = null;
  var activeStore = null;
  var davConnected = false;
  var lastDavCreds = null;
  var dirOf = (p) => p.slice(0, p.lastIndexOf("/"));
  var scanRunner = makeSerialRunner(() => refreshScanNow());
  function refreshScan(opts) {
    return scanRunner(opts);
  }
  async function refreshScanNow() {
    if (!davConnected) {
      scanData = { root: "(not connected)", tree: { name: "", path: ".", type: "dir", children: [] } };
      $("rootPath").textContent = scanData.root;
      renderTree(scanData.tree);
      renderDeviceSelect();
      hideFolders();
      updatePairHint();
      if (!paired) setStatus("", "");
      return;
    }
    let j;
    try {
      j = await busy.run(t("busy_refresh"), async () => {
        const r = await apiFetch("/api/webdav/scan?path=" + encodeURIComponent(DAV_ROOT));
        const body = await r.json().catch(() => ({}));
        if (r.status === 404) return { root: DAV_ROOT, tree: { name: DAV_ROOT, path: DAV_ROOT, type: "dir", children: [] } };
        if (!r.ok) throw new Error(body.error || "HTTP " + r.status);
        return body;
      });
    } catch (e) {
      setStatus(`Cannot read your workspace (${e.message}). Retrying at the next refresh.`, "err");
      return;
    }
    scanData = j;
    $("rootPath").textContent = scanData.root;
    renderTree(scanData.tree);
    renderDeviceSelect();
    updatePairHint();
    if (await forgetUnpairedPhones()) {
      renderTree(scanData.tree);
      renderDeviceSelect();
      updatePairHint();
      return;
    }
    if (appMode !== "murena" || !paired) return;
    const live = phoneEntries().filter((e) => e.paired).map((e) => e.dir);
    const cur = phoneEntries().find((e) => e.dir === activeStore);
    if (!activeStore || cur && cur.state === STATE.GONE) activeStore = live.length ? live[live.length - 1] : paired.sealedPath ? dirOf(paired.sealedPath) : null;
    if (activeStore) await showStore(activeStore);
    await refreshOverlays();
  }
  var markerCache = {};
  async function forgetUnpairedPhones() {
    if (!scanData || !pairings.length) return false;
    for (const pr of [...pairings]) {
      const dir = dirOf(pr.sealedPath);
      const node = findNode(scanData.tree, dir);
      const marker = node && findFile(node, UNPAIR_MARKER);
      if (!marker) continue;
      const c = markerCache[marker.path];
      let verdict = c && c.mtime === marker.mtime && c.passphrase === pr.passphrase ? c.verdict : null;
      if (!verdict) {
        verdict = await checkUnpairMarker({
          fetchBytes: () => fetchFile(marker.path),
          open: (bytes) => unsealKeystore(bytes, pr.passphrase)
        });
        if (verdict !== "retry") markerCache[marker.path] = { mtime: marker.mtime, passphrase: pr.passphrase, verdict };
      }
      if (verdict === "unpaired") {
        await forgetPhone(dir, t("unpair.autoForgotten"), { refresh: false });
        return true;
      }
    }
    return false;
  }
  function makeActionable(el) {
    el.tabIndex = 0;
    el.setAttribute("role", "button");
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        el.click();
      }
    });
  }
  function renderTree(node) {
    const el = $("tree");
    el.innerHTML = "";
    el.appendChild(treeNode(node, 0));
  }
  function isStore(node) {
    return node.type === "dir" && (node.children || []).some((c) => c.name === SEALED_NAME || c.name === "pos.bin" || c.type === "dir" && c.name === "pos");
  }
  function treeNode(node, depth) {
    const ul = document.createElement("ul");
    const li = document.createElement("li");
    const label = document.createElement("span");
    label.className = "label";
    if (node.type === "dir") {
      label.textContent = "\u{1F4C1} " + node.name;
      li.className = "dir";
      if (node.unlisted) {
        const meta = document.createElement("span");
        meta.className = "meta";
        meta.textContent = " (not listed: the viewer does not read it)";
        label.appendChild(meta);
      }
      if (isStore(node)) {
        label.title = "Click to show this device on the map";
        label.onclick = () => selectStore(node.path);
        makeActionable(label);
      }
    } else {
      li.className = "file";
      label.textContent = "\u{1F4C4} " + node.name;
      const meta = document.createElement("span");
      meta.className = "meta";
      meta.textContent = ` ${(node.size / 1024).toFixed(1)} KB \xB7 ${fmtTs(node.mtime)}`;
      label.appendChild(meta);
      if (node.name === SEALED_NAME) label.insertAdjacentHTML("beforeend", '<span class="badge sealed">sealed for this desktop</span>');
      else if (/\.bin$/.test(node.name)) label.insertAdjacentHTML("beforeend", '<span class="badge enc">MLS</span>');
    }
    li.appendChild(label);
    if (node.children && node.children.length) {
      for (const c of node.children) li.appendChild(treeNode(c, depth + 1));
    }
    ul.appendChild(li);
    return ul;
  }
  function deviceTitle(storePath) {
    return phoneName(storePath);
  }
  var viewPrefs = { modes: {}, parkingMergeM: 30 };
  try {
    viewPrefs = parsePrefs(localStorage.getItem("hopmap.viewPrefs"));
  } catch (e) {
  }
  function savePrefs() {
    try {
      localStorage.setItem("hopmap.viewPrefs", JSON.stringify(viewPrefs));
    } catch (e) {
    }
  }
  var isLive = (dir) => appMode === "murena" && !!dir && modeOf(viewPrefs, dir) === VIEW_LIVE;
  function updateLiveBtn() {
    const b = $("liveBtn");
    if (!b) return;
    const on = isLive(activeStore);
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
    b.hidden = !(appMode === "murena" && !!activeStore);
  }
  var deviceNames = {};
  try {
    deviceNames = JSON.parse(localStorage.getItem("hopmap.deviceNames") || "{}") || {};
  } catch (e) {
    deviceNames = {};
  }
  function rememberName(dir, sources) {
    const next = remember(deviceNames, dir, sources);
    if (next === deviceNames) return;
    deviceNames = next;
    try {
      localStorage.setItem("hopmap.deviceNames", JSON.stringify(deviceNames));
    } catch (e) {
    }
    if (scanData) renderDeviceSelect();
  }
  var customNames = {};
  try {
    customNames = JSON.parse(localStorage.getItem("hopmap.deviceCustomNames") || "{}") || {};
  } catch (e) {
    customNames = {};
  }
  function saveCustomName(dir, name) {
    customNames = setCustomName(customNames, dir, name);
    try {
      localStorage.setItem("hopmap.deviceCustomNames", JSON.stringify(customNames));
    } catch (e) {
    }
    refreshPhoneNames();
  }
  function phoneName(dir) {
    return displayName(dir, nameSources(dir), deviceNames, customNames);
  }
  function nameSources(dir) {
    const env = dir === activeStore && sealedMeta ? sealedMeta : deviceInfo.get(dir)?.env;
    return { env, deltas: deviceInfo.get(dir)?.deltas, status: statusCache.get(dir)?.status };
  }
  function refreshPhoneNames() {
    if (scanData) renderDeviceSelect();
    renderDeviceList();
    if (activeStore && appMode === "murena") setDevTitle("\u{1F438} " + deviceTitle(activeStore));
  }
  function setDevTitle(t2) {
    const el = $("devTitle");
    if (!el) return;
    el.textContent = t2 || "";
    el.hidden = !t2;
  }
  function collectStores(node, out = []) {
    if (node.type === "dir") {
      if (isStore(node)) out.push(node.path);
      for (const c of node.children || []) collectStores(c, out);
    }
    return out;
  }
  function collectSealed(node, out = []) {
    if (node.type === "file" && node.name === SEALED_NAME) out.push(node);
    for (const c of node.children || []) collectSealed(c, out);
    return out;
  }
  function renderDeviceSelect() {
    const sel = $("deviceSelect");
    if (!sel || !scanData) return;
    const stores = collectStores(scanData.tree);
    const byDir = new Map(phoneEntries().map((e) => [e.dir, e]));
    const tag = { [STATE.PAIRED]: "  \u2714 paired", [STATE.NOT_PAIRED]: "  (not paired)", [STATE.COPY_MISSING]: "  (no viewer copy: not paired)", [STATE.KEY_STALE]: "  (key no longer opens the copy)" };
    sel.innerHTML = stores.map((s) => {
      const n = phoneName(s);
      return `<option value="${escHtml(s)}" title="${escHtml(s)}">${escHtml(n)}${tag[(byDir.get(s) || {}).state] || ""}</option>`;
    }).join("");
    if (activeStore && stores.includes(activeStore)) sel.value = activeStore;
  }
  function selectStore(p) {
    if (appMode === "murena" && activeStore && p !== activeStore) {
      clearTrace();
      sealedSets = null;
      sealedMeta = null;
      lastNewsMs = 0;
      clearDays();
      activeStore = p;
      refreshOverlays();
    }
    activeStore = p;
    updateLiveBtn();
    hiddenDevices.delete(p);
    setDevTitle("\u{1F438} " + deviceTitle(p));
    const sel = $("deviceSelect");
    if (sel && [...sel.options].some((o) => o.value === p)) sel.value = p;
    showStore(p).then(refreshOverlays);
  }
  var fetchFile = (p) => fetchBytes(apiFetch, p);
  var deltaCache = {};
  async function loadDeltas(files, baseId, passphrase, onProgress) {
    const todo = files.filter((f) => {
      const c = deltaCache[f.path];
      return !c || c.bad && c.mtime !== f.mtime;
    });
    for (let i = 0; i < todo.length; i += 4) {
      if (onProgress && todo.length > 1) onProgress(i, todo.length);
      await Promise.all(todo.slice(i, i + 4).map((f) => shareInFlight(deltaInFlight, f.path, async () => {
        try {
          const env = await unsealKeystore(await fetchFile(f.path), passphrase);
          const feats = deltaFeatures(env, baseId);
          deltaCache[f.path] = feats ? { features: feats, exportedAt: env.exportedAt, deviceName: env.deviceName, seq: env.seq } : { bad: true, mtime: f.mtime };
        } catch (e) {
          if (!isNetworkError(e)) deltaCache[f.path] = { bad: true, mtime: f.mtime };
        }
      })));
    }
    return files.map((f) => deltaCache[f.path]).filter((d) => d && d.features);
  }
  var unsealInFlight = /* @__PURE__ */ new Map();
  var deltaInFlight = /* @__PURE__ */ new Map();
  async function openSealed(file, passphrase, storeNode, onProgress) {
    let entry = sealedCache[file.path];
    const stamp = file.mtime + "|" + (file.size ?? "");
    if (entry && entry.mtime === stamp && entry.passphrase === passphrase) {
      if (entry.error) throw entry.error;
    } else {
      try {
        const env = await shareInFlight(unsealInFlight, file.path + "|" + stamp + "|" + passphrase, async () => unsealKeystore(await fetchFile(file.path), passphrase));
        entry = { mtime: stamp, passphrase, env, baseSets: traceSets(env), sets: null, deltaSig: null, deltas: [] };
        entry.sets = entry.baseSets;
        sealedCache[file.path] = entry;
        for (const k of staleDeltaKeys(deltaCache, dirOf(file.path), env.baseId, parseDeltaName)) delete deltaCache[k];
      } catch (e) {
        if (!isNetworkError(e)) sealedCache[file.path] = { mtime: stamp, passphrase, error: e };
        throw e;
      }
    }
    const baseId = entry.env.baseId;
    const files = deltaFilesFor(storeNode, baseId);
    if (files.length || entry.deltaSig) {
      const sig = files.map((f) => f.path + "|" + f.mtime).join(",");
      if (sig !== entry.deltaSig) {
        try {
          entry.deltas = await loadDeltas(files, baseId, passphrase, onProgress);
          entry.deltaSig = sig;
          entry.sets = combineSets(entry.baseSets, entry.deltas.map((d) => d.features));
        } catch (e) {
        }
      }
    }
    return entry;
  }
  function snapshotText(entry, file, hasStatus = false, storeNode = null) {
    const env = entry.env;
    const at = env && env.exportedAt ? fmtTs(env.exportedAt) : fmtTs(file.mtime);
    const baseT = new Date(env && env.exportedAt ? env.exportedAt : file.mtime).getTime();
    const deltaT = Math.max(-Infinity, ...entry.deltas.map((d) => Date.parse(d.exportedAt || "")).filter(Number.isFinite));
    const fromDelta = Number.isFinite(deltaT) && deltaT > baseT;
    const last = fromDelta ? deltaT : baseT;
    const declared = env && Number.isFinite(env.uploadIntervalMs) ? env.uploadIntervalMs : null;
    return `trace as of ${fromDelta ? fmtTs(last) : at}` + deltasIgnoredNote(env, storeNode) + (hasStatus ? "" : freshnessWarning({
      lastUpdateMs: last,
      nowMs: Date.now(),
      hasBaseId: env && env.baseId != null,
      fromDelta,
      declaredIntervalMs: declared
    }));
  }
  async function showStore(storePath) {
    if (!scanData) return;
    updateLiveBtn();
    const storeNode = findNode(scanData.tree, storePath);
    if (!storeNode) return;
    const file = findFile(storeNode, SEALED_NAME);
    if (!paired) {
      setStatus("This desktop is not paired yet: pair it with your phone (\u{1F517}) to read the trace.", "err");
      return;
    }
    const pr = pairingFor(storePath);
    updateDeviceButtons();
    if (!pr) {
      if (activeStore === storePath) {
        clearTrace();
        sealedSets = null;
        sealedMeta = null;
        clearDays();
        setDevTitle("\u{1F438} " + deviceTitle(storePath));
      }
      setStatus(`${phoneName(storePath)} is a phone this desktop is not paired with. Use \u201CPair another phone\u201D (\u{1F517}) to add it.`, "err");
      return;
    }
    if (!file) {
      let gone = false;
      try {
        gone = (await apiFetch("/api/webdav/file?path=" + encodeURIComponent(storePath + "/" + SEALED_NAME))).status === 404;
      } catch (e) {
        gone = false;
      }
      if (gone) {
        dropDeviceCaches(storePath, sealedCache, deltaCache, daysCache, parkingCache, statusCache, markerCache);
        delete copyState[storePath];
        if (activeStore === storePath) {
          clearTrace();
          sealedSets = null;
          sealedMeta = null;
          lastNewsMs = 0;
          clearDays();
          removeOverlay(storePath);
          renderStatusBox();
        }
        setStatus(t("unpair.copyDeleted"), "err");
        return;
      }
      setStatus(t("unpair.missingCopy"), "err");
      return;
    }
    let entry;
    try {
      if (!statusCache.has(storePath)) await pollStatus(storePath);
      entry = await busy.run(t("busy_opening"), (task) => openSealed(file, pr.passphrase, storeNode, (done, total) => task.progress(t("busy_opening_n", { done, total }))));
      copyState[storePath] = "ok";
    } catch (e) {
      if (!isNetworkError(e) && e.name !== "TruncatedSealError") {
        copyState[storePath] = "bad";
        renderDeviceList();
      }
      setStatus(isNetworkError(e) ? `Cannot read the trace of ${phoneName(storePath)}: ${e.message}. Retrying at the next refresh.` : e.name === "TruncatedSealError" ? `The copy of ${phoneName(storePath)} on the server is empty or incomplete. Read again when the phone replaces it.` : `The saved key no longer opens this phone's trace (it was probably paired with another desktop). Use Advanced > "Forget this phone", then pair again (\u{1F517}). Not retrying until the file changes.`, "err");
      return;
    }
    if (activeStore !== storePath || appMode !== "murena") return;
    const changed = sealedSets !== entry.sets;
    sealedMeta = entry.env;
    sealedSets = entry.sets;
    lastNewsMs = newsTimeOf(entry, file);
    deviceInfo.set(storePath, { env: entry.env, deltas: entry.deltas });
    rememberName(storePath, { env: entry.env, deltas: entry.deltas });
    if (changed || !traceLayer) await drawTraceSetsBusy(sealedSets);
    setDevTitle("\u{1F438} " + deviceTitle(storePath));
    setStatus(`Trace ${sealedSets.filtered.length} pt(s) / ${sealedSets.noRaw ? "raw stays on the phone" : "raw " + sealedSets.raw.length + " pt(s)"} \u2014 ${snapshotText(entry, file, !!statusOf(storePath), storeNode)}`, "ok");
    renderStatusBox();
    await loadDays(storePath, storeNode, pr.passphrase);
  }
  var hiddenDevices = /* @__PURE__ */ new Set();
  var deviceInfo = /* @__PURE__ */ new Map();
  var overlays = /* @__PURE__ */ new Map();
  function baseLabel(dir) {
    return phoneName(dir);
  }
  function deviceLabel(dir) {
    const b = baseLabel(dir);
    const dup = pairings.some((x) => dirOf(x.sealedPath) !== dir && baseLabel(dirOf(x.sealedPath)) === b);
    return dup ? b + " \xB7 " + (dir.split("/").pop() || "").slice(0, 4) : b;
  }
  var mainHidden = () => appMode === "murena" && !!activeStore && hiddenDevices.has(activeStore);
  function removeOverlay(dir) {
    const o = overlays.get(dir);
    if (o && map.hasLayer(o.layer)) map.removeLayer(o.layer);
    overlays.delete(dir);
  }
  function clearOverlays() {
    for (const d of [...overlays.keys()]) removeOverlay(d);
  }
  function drawOverlay(dir, sets) {
    const old = overlays.get(dir);
    if (old && map.hasLayer(old.layer)) map.removeLayer(old.layer);
    const pts = toPtsLocal(applyRange(sets).filtered, rangeNumbers(sets.filtered));
    const layer = L.layerGroup();
    if (notePayloadLook(dir, sets.filtered)) queueMicrotask(redrawLooks);
    if (pts.length) {
      const st = deviceStyle(dir);
      if (!isLive(dir)) addHopTrace2(layer, pts, null, st);
      const cur = currentPosition(pts, showAllPts);
      const last = cur.point;
      L.marker([last.lat, last.lon], { icon: frogIcon(st), keyboard: false }).bindPopup(currentMarkerHtml(cur, escHtml(deviceLabel(dir)))).addTo(layer);
    }
    overlays.set(dir, { layer, sets, pts });
    if (appMode === "murena" && !hiddenDevices.has(dir)) layer.addTo(map);
  }
  function redrawOverlays() {
    for (const [dir, o] of [...overlays]) drawOverlay(dir, o.sets);
  }
  async function refreshOverlays() {
    if (appMode !== "murena" || !scanData) return;
    const dirs = new Set(pairings.map((x) => dirOf(x.sealedPath)));
    for (const d of [...overlays.keys()]) if (!dirs.has(d) || d === activeStore) removeOverlay(d);
    for (const pr of pairings) {
      const dir = dirOf(pr.sealedPath);
      if (dir === activeStore) continue;
      const node = findNode(scanData.tree, dir);
      const file = node && findFile(node, SEALED_NAME);
      if (!file) {
        removeOverlay(dir);
        continue;
      }
      try {
        const entry = await openSealed(file, pr.passphrase, node);
        copyState[dir] = "ok";
        if (appMode !== "murena" || dir === activeStore) continue;
        deviceInfo.set(dir, { env: entry.env, deltas: entry.deltas });
        rememberName(dir, { env: entry.env, deltas: entry.deltas });
        if (!overlays.has(dir) || overlays.get(dir).sets !== entry.sets) drawOverlay(dir, entry.sets);
      } catch (e) {
        if (!isNetworkError(e) && e.name !== "TruncatedSealError") copyState[dir] = "bad";
      }
    }
    applyVisibility();
  }
  function applyVisibility() {
    for (const [dir, o] of overlays) {
      const show = appMode === "murena" && !hiddenDevices.has(dir);
      if (show && !map.hasLayer(o.layer)) o.layer.addTo(map);
      if (!show && map.hasLayer(o.layer)) map.removeLayer(o.layer);
    }
    syncModeLayers();
    for (const l of [stepMarker, selCircle, replay && replay.marker]) {
      if (!l) continue;
      if (mainHidden() && map.hasLayer(l)) map.removeLayer(l);
      else if (!mainHidden() && !map.hasLayer(l)) l.addTo(map);
    }
    syncParking();
    renderStatusBox();
    renderDeviceList();
  }
  function setDeviceVisible(dir, on) {
    if (on) hiddenDevices.delete(dir);
    else hiddenDevices.add(dir);
    applyVisibility();
  }
  function phoneEntries() {
    const scanOk = !!(davConnected && scanData && scanData.tree && scanData.root !== "(not connected)");
    const dirsOf = scanOk ? [.../* @__PURE__ */ new Set([...collectStores(scanData.tree), ...pairings.map((x) => dirOf(x.sealedPath)).filter((d) => {
      const n = findNode(scanData.tree, d);
      return n && n.type === "dir";
    })])] : [];
    const folders = dirsOf.map((dir) => {
      const n = findNode(scanData.tree, dir);
      return { dir, hasCopy: !!(n && findFile(n, SEALED_NAME)) };
    });
    return classifyPhones({ folders, pairingDirs: pairings.map((x) => dirOf(x.sealedPath)), copyState, scanOk });
  }
  var hasLivePair = () => phoneEntries().some((e) => e.paired);
  function renderPhonesDiag() {
    const el = $("phonesDiag");
    if (!el) return;
    const lines = phoneEntries().map((e) => diagnosticLine(e, nameSource(e.dir, nameSources(e.dir), deviceNames, customNames)));
    el.textContent = lines.length ? lines.join("\n") : "(no phone folder on the server, no saved pairing)";
  }
  var EXTRA_TEXT = {
    [STATE.NOT_PAIRED]: "not paired",
    [STATE.COPY_MISSING]: "paired before, but the folder holds no viewer copy: not paired",
    [STATE.KEY_STALE]: "the saved key no longer opens its copy",
    [STATE.GONE]: "No longer on the server"
  };
  function renderDeviceList() {
    const sec = $("devicesSection"), host = $("deviceList");
    if (!sec || !host) return;
    const entries = phoneEntries();
    sec.hidden = !entries.length;
    renderPhonesDiag();
    const when = (iso) => {
      const d = new Date(iso);
      return isNaN(d) ? "" : d.toLocaleString(void 0, { hour12: false, dateStyle: "short", timeStyle: "short" });
    };
    const extra = entries.filter((e) => !e.paired).map((e) => {
      const label = e.state === STATE.GONE ? phoneName(e.dir) : deviceLabel(e.dir);
      const action = e.state === STATE.NOT_PAIRED ? '<button class="dev-pair mini" title="Pair this desktop with a phone">\u{1F517} Pair</button>' : '<button class="dev-forget mini" title="Remove the saved key of this phone from this computer">\u{1F5D1} Forget</button>';
      return `<li class="dev-extra" data-dir="${escHtml(e.dir)}"><span class="dev-txt"><b>${escHtml(label)}</b><small>${escHtml(EXTRA_TEXT[e.state] || "")}</small></span>${action}<button class="dev-rename" title="Rename this phone (kept on this computer only)" aria-label="Rename ${escHtml(label)}">\u270E</button></li>`;
    }).join("");
    host.innerHTML = entries.filter((e) => e.paired).map((e) => e.dir).sort().map((dir) => {
      const st = deviceStyle(dir);
      const env = deviceInfo.get(dir)?.env;
      const hidden = hiddenDevices.has(dir);
      const main = dir === activeStore;
      const label = deviceLabel(dir);
      const sub = [main ? "selected" : "", st.name, env && env.exportedAt ? "as of " + when(env.exportedAt) : ""].filter(Boolean).join(" \xB7 ");
      return `<li class="dev-row${hidden ? " off" : ""}${main ? " main" : ""}" data-dir="${escHtml(dir)}">
      <button class="dev-eye" aria-pressed="${!hidden}" title="${hidden ? "Show" : "Hide"} on the map" aria-label="${hidden ? "Show" : "Hide"} ${escHtml(label)} on the map">${hidden ? "\u{1F648}" : "\u{1F441}"}</button>
      <button class="dev-rename" title="Rename this phone (kept on this computer only)" aria-label="Rename ${escHtml(label)}">\u270E</button>
      <button class="dev-pick" title="Select this phone: details, \u2190 \u2192 stepping, phases">${frogSvg(st, 30, 27)}<span class="dev-txt"><b>${escHtml(label)}</b><small>${escHtml(sub)}</small></span></button>
    </li>`;
    }).join("") + extra;
  }
  var renamingDir = null;
  function openRename(dir) {
    renamingDir = dir;
    $("renameInput").value = customNames[dir] || "";
    $("renameInput").placeholder = isUnnamed(dir, nameSources(dir), deviceNames, customNames) ? "e.g. Anna phone" : phoneName(dir);
    $("renameForm").hidden = false;
    $("renameInput").focus();
  }
  function closeRename() {
    renamingDir = null;
    $("renameForm").hidden = true;
  }
  $("renameForm").onsubmit = (e) => {
    e.preventDefault();
    if (renamingDir) saveCustomName(renamingDir, $("renameInput").value);
    closeRename();
  };
  $("renameCancel").onclick = closeRename;
  $("renameFolderBtn").onclick = () => {
    const s = $("deviceSelect").value || activeStore;
    if (s) openRename(s);
  };
  $("deviceList").onclick = (e) => {
    const li = e.target.closest(".dev-row, .dev-extra");
    if (!li) return;
    const dir = li.dataset.dir;
    if (e.target.closest(".dev-forget")) forgetPhone(dir, "Removed the saved key of a phone that is no longer paired.");
    else if (e.target.closest(".dev-pair")) openPairModal();
    else if (e.target.closest(".dev-rename")) openRename(dir);
    else if (e.target.closest(".dev-eye")) setDeviceVisible(dir, hiddenDevices.has(dir));
    else if (e.target.closest(".dev-pick")) selectStore(dir);
  };
  var busy = createBusy({
    render: (lines) => {
      const el = $("busyLine");
      if (!el) return;
      el.hidden = !lines.length;
      el.textContent = lines.length ? lines[lines.length - 1] : "";
    },
    onError: (text2) => setStatus(text2, "err")
  });
  $("fitBtn").onclick = () => {
    const b = L.latLngBounds([]);
    const add = (pts) => {
      for (const p of pts) b.extend([p.lat, p.lon]);
    };
    if (!mainHidden()) add(viewMode === "raw" && rawPtsArr.length ? rawPtsArr : filteredPtsArr);
    for (const [dir, o] of overlays) if (!hiddenDevices.has(dir)) add(o.pts);
    if (b.isValid()) map.fitBounds(b.pad(0.2));
  };
  function findNode(node, p) {
    if (node.path === p) return node;
    for (const c of node.children || []) {
      const r = findNode(c, p);
      if (r) return r;
    }
    return null;
  }
  var noRawOnPhone = false;
  var rawLayerRef = null;
  var stepPts = [];
  var stepIdx = -1;
  var stepMarker = null;
  var viewMode = "filtered";
  var rejectedOn = true;
  var filteredPtsArr = [];
  var rawPtsArr = [];
  var filteredTsSet = /* @__PURE__ */ new Set();
  var rejectedCauseMap = /* @__PURE__ */ new Map();
  var rawNavPts = [];
  var provGroups = /* @__PURE__ */ new Map();
  var rawIdxOf = /* @__PURE__ */ new Map();
  var DEVICE_STYLES = [
    { kind: "frog", name: "Frog", fill: "#3cb371", stroke: "#1d6b42", arc: "#2e8b57", pad: "#5fae7a" },
    { kind: "toad", name: "Toad", fill: "#d99a2b", stroke: "#8a5a07", arc: "#b9770e", pad: "#e3b95f" },
    { kind: "tadpole", name: "Tadpole", fill: "#4a90c2", stroke: "#1f5f8b", arc: "#2b6a96", pad: "#82b6da" },
    { kind: "treefrog", name: "Tree frog", fill: "#b565d9", stroke: "#6d2f8c", arc: "#8e44ad", pad: "#cb96e2" },
    // V-U2: the phone's eight looks (hopmap docs/STATUS-REPORT.md section 10): the same silhouettes again, each in another colour
    { kind: "frog", name: "Red frog", fill: "#e06c5a", stroke: "#9a3426", arc: "#c4533f", pad: "#eba194" },
    { kind: "toad", name: "Teal toad", fill: "#2fb5a5", stroke: "#16786d", arc: "#1f9486", pad: "#7fd3c8" },
    { kind: "tadpole", name: "Pink tadpole", fill: "#e07aa8", stroke: "#9c3d6c", arc: "#c45a8b", pad: "#eda9c8" },
    { kind: "treefrog", name: "Slate tree frog", fill: "#7b8fa3", stroke: "#3f5266", arc: "#5d7288", pad: "#a9b8c6" }
  ];
  var REPLAY_STYLE = { kind: "frog", fill: "#f2b705", stroke: "#a87b00" };
  var payloadLook = /* @__PURE__ */ new Map();
  function deviceStyle(dir) {
    const entries = pairings.map((x) => {
      const d = dirOf(x.sealedPath), p = payloadLook.get(d);
      return { key: d, wish: p ? p.wish : null, joined: p ? p.joined : null, stored: Number.isInteger(x.style) ? x.style : void 0 };
    });
    const idx = resolveStyles(entries, DEVICE_STYLES.length).get(dir);
    return DEVICE_STYLES[idx === void 0 ? 0 : idx];
  }
  function notePayloadLook(dir, features) {
    let best = null, bestTs = -Infinity;
    for (const f of features || []) {
      const pr = f && f.properties;
      if (!pr || wishOf(pr) === null && joinedOf(pr) === null) continue;
      const ts = Date.parse(pr.timestamp);
      const k = Number.isFinite(ts) ? ts : 0;
      if (k >= bestTs) {
        best = pr;
        bestTs = k;
      }
    }
    const next = best ? { wish: wishOf(best), joined: joinedOf(best) } : null;
    const prev = payloadLook.get(dir) || null;
    if ((prev && prev.wish) === (next && next.wish) && (prev && prev.joined) === (next && next.joined)) return false;
    if (next) payloadLook.set(dir, next);
    else payloadLook.delete(dir);
    return true;
  }
  var mainDrawnStyle = null;
  function redrawLooks() {
    redrawOverlays();
    renderDeviceList();
    if (appMode === "murena" && activeStore && sealedSets && mainDrawnStyle && deviceStyle(activeStore) !== mainDrawnStyle) drawTraceSets(sealedSets);
  }
  function assignStyles(list) {
    const used = new Set(list.filter((x) => Number.isInteger(x.style)).map((x) => x.style % DEVICE_STYLES.length));
    for (const x of list) {
      if (Number.isInteger(x.style)) continue;
      let i = 0;
      while (used.has(i) && used.size < DEVICE_STYLES.length) i++;
      x.style = i % DEVICE_STYLES.length;
      used.add(x.style);
    }
  }
  function frogShapes(kind, f, st) {
    const eye = (x, y, r, pr) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff"/><circle cx="${x}" cy="${y}" r="${pr}" fill="#111"/>`;
    if (kind === "toad") {
      return `<ellipse cx="0" cy="5" rx="16" ry="9" fill="${f}" stroke="${st}" stroke-width="2"/>
      <circle cx="-9" cy="-2" r="4.5" fill="${f}" stroke="${st}" stroke-width="2"/><circle cx="9" cy="-2" r="4.5" fill="${f}" stroke="${st}" stroke-width="2"/>
      ${eye(-9, -3, 2, 1)}${eye(9, -3, 2, 1)}
      <circle cx="-5" cy="6" r="1.8" fill="${st}" opacity=".55"/><circle cx="4" cy="8" r="1.8" fill="${st}" opacity=".55"/><circle cx="-11" cy="9" r="1.5" fill="${st}" opacity=".55"/><circle cx="10" cy="5" r="1.5" fill="${st}" opacity=".55"/>`;
    }
    if (kind === "tadpole") {
      return `<path d="M2 4 Q6 -3 9 4 T 15 4" fill="none" stroke="${st}" stroke-width="4.5" stroke-linecap="round"/>
      <path d="M2 4 Q6 -3 9 4 T 15 4" fill="none" stroke="${f}" stroke-width="2" stroke-linecap="round"/>
      <circle cx="-6" cy="3" r="10" fill="${f}" stroke="${st}" stroke-width="2"/>
      ${eye(-10, -1, 2.8, 1.2)}${eye(-2, -1, 2.8, 1.2)}`;
    }
    if (kind === "treefrog") {
      return `<ellipse cx="0" cy="5" rx="11" ry="8" fill="${f}" stroke="${st}" stroke-width="2"/>
      <circle cx="-6" cy="-5" r="6" fill="${f}" stroke="${st}" stroke-width="2"/><circle cx="6" cy="-5" r="6" fill="${f}" stroke="${st}" stroke-width="2"/>
      ${eye(-6, -5, 3.2, 1.7)}${eye(6, -5, 3.2, 1.7)}
      <circle cx="-13" cy="12" r="2.6" fill="#fff" fill-opacity=".85" stroke="${st}" stroke-width="1.4"/><circle cx="13" cy="12" r="2.6" fill="#fff" fill-opacity=".85" stroke="${st}" stroke-width="1.4"/>
      <circle cx="-7" cy="14.5" r="2.2" fill="#fff" fill-opacity=".85" stroke="${st}" stroke-width="1.4"/><circle cx="7" cy="14.5" r="2.2" fill="#fff" fill-opacity=".85" stroke="${st}" stroke-width="1.4"/>`;
    }
    return `<ellipse cx="0" cy="4" rx="14" ry="9" fill="${f}" stroke="${st}" stroke-width="2"/>
    <circle cx="-7" cy="-6" r="5" fill="${f}" stroke="${st}" stroke-width="2"/><circle cx="7" cy="-6" r="5" fill="${f}" stroke="${st}" stroke-width="2"/>
    ${eye(-7, -7, 2, 1)}${eye(7, -7, 2, 1)}`;
  }
  function frogSvg(style, w = 36, h2 = 32) {
    return `<svg width="${w}" height="${h2}" viewBox="-18 -14 36 32" aria-hidden="true">${frogShapes(style.kind, style.fill, style.stroke)}</svg>`;
  }
  function frogIcon(style = DEVICE_STYLES[0]) {
    return L.divIcon({ className: "frog-icon", html: frogSvg(style), iconSize: [36, 32], iconAnchor: [18, 24], popupAnchor: [0, -22] });
  }
  function setFrogHop(marker, on) {
    const el = marker && marker.getElement && marker.getElement();
    if (el) el.classList.toggle("hop", !!on);
  }
  var MOTION_COLORS = { stopped: "#c98a0b", walking: "#2e8b57", vehicle: "#2b6a96" };
  var colorByMotion = false;
  var showAllPts = false;
  function padLabel(p) {
    const props = p.f.properties || {};
    const c = pointClass(p);
    return "#" + p.num + (p.ts ? " " + fmtTs(p.dts || p.ts) : "") + (props.accuracy_m ? ` \xB1${Math.round(props.accuracy_m)} m` : "") + (c.nonGps ? ` (${props.provider}, not GPS)` : "") + (c.coarse ? " (coarse)" : "") + (pointSourceText(p) ? " - " + pointSourceText(p) : "");
  }
  function addHopTrace2(layer, pts, onPadClick, style = DEVICE_STYLES[0], byMotion = false) {
    return addHopTrace(L, map, layer, drawnPoints(pts, showAllPts), {
      style,
      byMotion,
      motionColors: MOTION_COLORS,
      onPadClick,
      label: padLabel
    });
  }
  function currentMarkerHtml(cur, title) {
    const p = cur.point;
    const acc = p.f.properties?.accuracy_m;
    const ni = cur.newerIgnored;
    const src = pointSourceText(p);
    return `<b>${title}</b> #${p.num}<br>${seenHtml(p)}` + (acc ? `<br>accuracy \xB1${Math.round(acc)} m` : "") + (src ? `<br>source: ${escHtml(src)}` : "") + (ni ? `<br><i>A newer, less precise fix (#${ni.num}, ${fmtTs(ni.dts || ni.ts)}${ni.f.properties?.accuracy_m ? `, \xB1${Math.round(ni.f.properties.accuracy_m)} m` : ""}) is not shown.</i>` : "");
  }
  function updateEmptyState() {
    const el = $("emptyState");
    if (el) el.hidden = !(appMode === "murena" && !traceLayer && !paired);
  }
  function clearTrace() {
    lastSets = null;
    momentReset();
    stopReplay();
    rejectedCauseMap.clear();
    activePhase = -1;
    if (phaseLayer && map) {
      map.removeLayer(phaseLayer);
      phaseLayer = null;
    }
    if (traceLayer) {
      map.removeLayer(traceLayer);
      traceLayer = null;
    }
    if (rawLayerRef) {
      map.removeLayer(rawLayerRef);
      rawLayerRef = null;
    }
    if (window._rejectedLayer) {
      map.removeLayer(window._rejectedLayer);
      window._rejectedLayer = null;
    }
    removeWatchMarker();
    currentFrog = null;
    if (stepMarker) {
      map.removeLayer(stepMarker);
      stepMarker = null;
    }
    if (selCircle) {
      map.removeLayer(selCircle);
      selCircle = null;
    }
    if (window._traceLayerControl) {
      map.removeControl(window._traceLayerControl);
      window._traceLayerControl = null;
    }
    updateEmptyState();
  }
  var momentIdx = null;
  var momentPoints = [];
  var momentLayer = null;
  function momentPts() {
    return viewMode === "raw" ? rawNavPts : drawnPoints(filteredPtsArr, showAllPts);
  }
  function momentClearMarks() {
    if (momentLayer) {
      map.removeLayer(momentLayer);
      momentLayer = null;
    }
  }
  function momentReset() {
    momentIdx = null;
    momentPoints = [];
    momentClearMarks();
    const input = $("momentInput"), btn = $("momentBtn"), info = $("momentInfo");
    if (!input) return;
    input.disabled = true;
    btn.disabled = true;
    input.min = "";
    input.max = "";
    info.textContent = "";
  }
  function updateMomentControl() {
    const input = $("momentInput"), btn = $("momentBtn"), info = $("momentInfo");
    if (!input) return;
    momentPoints = momentPts();
    momentIdx = momentIndex(momentPoints);
    momentClearMarks();
    if (!momentIdx.times.length) {
      input.disabled = true;
      btn.disabled = true;
      input.min = "";
      input.max = "";
      info.textContent = t("find_moment_empty");
      return;
    }
    const b = momentBounds(momentIdx.times[0], momentLastMs());
    input.disabled = false;
    btn.disabled = false;
    input.min = b.minValue;
    input.max = b.maxValue;
    info.textContent = "";
  }
  function momentLastMs() {
    let last = momentIdx.times[momentIdx.times.length - 1];
    for (const u of momentIdx.until) if (u > last) last = u;
    return last;
  }
  function findMomentNow() {
    if (!momentIdx || !momentIdx.times.length) return;
    const info = $("momentInfo");
    const ms = fromInputValue($("momentInput").value);
    if (ms == null) {
      info.textContent = t("find_moment_bad_input");
      return;
    }
    const b = momentBounds(momentIdx.times[0], momentLastMs());
    const refused = outsideText(ms, b);
    if (refused) {
      momentClearMarks();
      info.textContent = refused;
      return;
    }
    const r = findInIndex(momentIdx, ms);
    const p = momentPoints[momentIdx.src[r.index]];
    const si = currentStepPts().indexOf(p);
    momentClearMarks();
    if (si >= 0) userStepTo(si);
    const out = momentLines(r, momentIdx, ms);
    momentLayer = L.layerGroup().addTo(map);
    if (out.other !== null) {
      const o = momentPoints[momentIdx.src[out.other]];
      L.circleMarker([o.lat, o.lon], { radius: 7, color: "#51685a", weight: 3, fillColor: "#ffffff", fillOpacity: 0.9 }).bindTooltip(out.otherText, { permanent: true, direction: "top", offset: [0, -8] }).addTo(momentLayer);
    }
    const acc = p.f.properties?.accuracy_m;
    const head = t("find_moment_popup", { n: "#" + p.num, at: fmtTs(p.dts || p.ts) }) + (acc ? ", " + t("find_moment_accuracy", { m: Math.round(acc) }) : "");
    L.popup({ autoPan: false, closeOnClick: false }).setLatLng([p.lat, p.lon]).setContent("<b>" + escHtml(head) + "</b><br>" + out.lines.map(escHtml).join("<br>")).addTo(momentLayer);
    info.textContent = out.lines.join("\n");
  }
  $("momentBtn").onclick = findMomentNow;
  $("momentInput").onkeydown = (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      findMomentNow();
    }
  };
  var replay = null;
  function stopReplay() {
    if (replay?.raf) cancelAnimationFrame(replay.raf);
    if (replay?.marker) {
      map.removeLayer(replay.marker);
    }
    replay = null;
    const pb = $("playBtn");
    if (pb) pb.textContent = "\u25B6";
    const bar = $("replayBar");
    if (bar) bar.hidden = true;
  }
  function startReplay(pts) {
    stopReplay();
    if (!pts.length) return;
    $("replayBar").hidden = false;
    const seek = $("seek");
    seek.max = String(pts.length - 1);
    seek.value = "0";
    const marker = L.marker([pts[0].lat, pts[0].lon], { icon: frogIcon(REPLAY_STYLE), keyboard: false, zIndexOffset: 500 });
    marker.addTo(map);
    replay = { pts, marker, raf: null, playing: false, pos: 0 };
    updateReplayLabel();
    $("playBtn").onclick = togglePlay;
    seek.oninput = () => {
      if (replay) {
        replay.pos = parseFloat(seek.value);
        updateReplayLabel();
        drawReplayMarker();
      }
    };
    $("speed").onchange = () => {
    };
  }
  function togglePlay() {
    if (!replay) return;
    replay.playing = !replay.playing;
    $("playBtn").textContent = replay.playing ? "\u23F8" : "\u25B6";
    setFrogHop(replay.marker, replay.playing);
    if (replay.playing) {
      if (replay.pos >= replay.pts.length - 1) replay.pos = 0;
      replay.wallStart = performance.now();
      replay.traceStart = replay.pts[Math.floor(replay.pos)].t;
      const step = () => {
        if (!replay || !replay.playing) return;
        const speed = parseFloat($("speed").value);
        const t2 = replay.traceStart + (performance.now() - replay.wallStart) * speed;
        const pts = replay.pts;
        let i = 0;
        while (i < pts.length - 1 && pts[i + 1].t < t2) i++;
        if (i >= pts.length - 1) {
          replay.pos = pts.length - 1;
          replay.playing = false;
          setFrogHop(replay.marker, false);
          $("playBtn").textContent = "\u25B6";
          updateReplayLabel();
          drawReplayMarker();
          return;
        }
        const a = pts[i], b = pts[i + 1];
        const f = b.t > a.t ? Math.min(1, Math.max(0, (t2 - a.t) / (b.t - a.t))) : 0;
        replay.pos = i + f;
        $("seek").value = String(Math.floor(replay.pos));
        updateReplayLabel();
        drawReplayMarker();
        replay.raf = requestAnimationFrame(step);
      };
      replay.raf = requestAnimationFrame(step);
    }
  }
  function drawReplayMarker() {
    if (!replay) return;
    const pts = replay.pts;
    const i = Math.min(pts.length - 1, Math.floor(replay.pos));
    const j = Math.min(pts.length - 1, i + 1);
    const f = replay.pos - i;
    const lat = pts[i].lat + (pts[j].lat - pts[i].lat) * f;
    const lon = pts[i].lon + (pts[j].lon - pts[i].lon) * f;
    replay.marker.setLatLng([lat, lon]);
  }
  function updateReplayLabel() {
    if (!replay) return;
    const pts = replay.pts;
    const i = Math.min(pts.length - 1, Math.floor(replay.pos));
    $("replayTime").textContent = pts[i].ts ? fmtTs(pts[i].dts || pts[i].ts) : "";
  }
  var API_TOKEN = window.hopmapApiToken || (/(?:^#|&)k=([0-9a-f]{16,})/.exec(location.hash || "") || [])[1] || "";
  var apiFetch = makeApiFetch({ fetchImpl: (u, o) => fetch(u, o), token: API_TOKEN });
  function fmtTs(ts) {
    const d = new Date(ts);
    if (isNaN(d)) return "invalid time";
    const utc2 = d.toISOString().slice(0, 19).replace("T", " ") + " UTC";
    return d.toLocaleString(void 0, { hour12: false }) + "  (" + utc2 + ")";
  }
  function seenHtml(p) {
    return "last seen " + fmtTs(p.dts || p.ts) + (p.fix ? "<br>position measured " + fmtTs(p.fix) : "");
  }
  function escHtml(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function toPtsLocal(features, numOf) {
    const pts = sortByTime((features || []).filter(isDrawablePoint).map((f) => {
      const raw = f.properties?.timestamp;
      const t2 = typeof raw === "number" ? raw : Date.parse(raw || "") || 0;
      const ts = typeof raw === "number" ? new Date(raw).toISOString() : String(raw || "");
      const dts = f.properties?.replaced_timestamp || ts;
      return { f, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], ts, dts, t: t2, fix: lastFixIso(f.properties) };
    }));
    numberPoints(pts);
    if (numOf) pts.forEach((p) => {
      if (numOf.has(p.f)) p.num = numOf.get(p.f);
    });
    return pts;
  }
  var selCircle = null;
  function setSelCircle(p) {
    if (selCircle) {
      map.removeLayer(selCircle);
      selCircle = null;
    }
    const acc = p.f.properties?.accuracy_m;
    if (acc && acc > 0) {
      selCircle = L.circle([p.lat, p.lon], { radius: acc, color: "#f59e0b", opacity: 0.6, fillOpacity: 0.08 }).addTo(map);
    }
  }
  function renderGeojsonBrowsable(fPts, rPts) {
    const el = $("geojsonRaw");
    const sec = $("geojsonSection");
    if (!el || !sec) return;
    sec.hidden = false;
    const fBlocks = (fPts || []).map((p, i) => `<span class="gj-point" data-idx="${i}">${escHtml(JSON.stringify(p.f, null, 2))}</span>`);
    const rBlocks = (rPts || []).map((p, i) => `<span class="gj-point raw-pt" data-ridx="${i}">${escHtml(JSON.stringify(p.f, null, 2))}</span>`);
    el.innerHTML = `<span class="gj-label f-label"></span>
{
  "type": "FeatureCollection",
  "features": [
${fBlocks.join(",\n")}
  ]
}

<span class="gj-label r-label"></span>
[
${rBlocks.join(",\n")}
]`;
    updateGjLabels();
  }
  function updateGjLabels() {
    const fl = document.querySelector(".gj-label.f-label");
    const rl = document.querySelector(".gj-label.r-label");
    if (fl) fl.textContent = `// filtered trace \u2014 ${filteredPtsArr.length} pt(s)` + (viewMode === "filtered" ? " \u2014 \u2190 \u2192 steps here (click a map point to jump here)" : "");
    if (rl) rl.textContent = `// raw measurements \u2014 ${rawPtsArr.length} pt(s) (includes rejected points)` + (viewMode === "raw" ? " \u2014 \u2190 \u2192 steps here" : "");
  }
  function currentStepPts() {
    return viewMode === "raw" ? rawNavPts : filteredPtsArr;
  }
  function isProvisional(p) {
    return !!p.f.properties?.provisional;
  }
  function buildRawNav() {
    rawNavPts = [];
    provGroups = /* @__PURE__ */ new Map();
    rawIdxOf = new Map(rawPtsArr.map((p, i) => [p, i]));
    let pending = [];
    for (const p of rawPtsArr) {
      if (isProvisional(p)) {
        pending.push(p);
        continue;
      }
      rawNavPts.push(p);
      if (pending.length) {
        provGroups.set(p.ts, pending);
        pending = [];
      }
    }
    if (pending.length && rawNavPts.length) {
      const last = rawNavPts[rawNavPts.length - 1].ts;
      provGroups.set(last, (provGroups.get(last) || []).concat(pending));
    }
  }
  function isRejected(p) {
    return viewMode === "raw" && !filteredTsSet.has(p.ts);
  }
  function computeRejectedCauses() {
    rejectedCauseMap.clear();
    if (!rawPtsArr.length || !filteredPtsArr.length) return;
    let j = -1;
    for (const rp of rawPtsArr) {
      if (filteredTsSet.has(rp.ts)) continue;
      while (j + 1 < filteredPtsArr.length && filteredPtsArr[j + 1].ts <= rp.ts) j++;
      const ref = j >= 0 ? filteredPtsArr[j] : null;
      rejectedCauseMap.set(rp.ts, { ref, distM: ref ? haversineM(ref.lat, ref.lon, rp.lat, rp.lon) : null });
    }
  }
  function rejectionCause(p) {
    const hit = rejectedCauseMap.get(p.ts);
    if (hit) return hit;
    let ref = null;
    for (let k = filteredPtsArr.length - 1; k >= 0; k--) {
      if (filteredPtsArr[k].ts <= p.ts) {
        ref = filteredPtsArr[k];
        break;
      }
    }
    const cause = { ref, distM: ref ? haversineM(ref.lat, ref.lon, p.lat, p.lon) : null };
    rejectedCauseMap.set(p.ts, cause);
    return cause;
  }
  function selectRaw(i) {
    if (!rawPtsArr.length) return;
    if (viewMode !== "raw") setViewMode("raw");
    const p = rawPtsArr[i];
    let target = p;
    if (isProvisional(p)) {
      for (let k = i + 1; k < rawPtsArr.length; k++) {
        if (!isProvisional(rawPtsArr[k])) {
          target = rawPtsArr[k];
          break;
        }
      }
      if (target === p && rawNavPts.length) target = rawNavPts[rawNavPts.length - 1];
    }
    const ni = rawNavPts.indexOf(target);
    if (ni >= 0) stepTo(ni);
  }
  function userStepTo(i) {
    followPosition = false;
    updateFollowBtn();
    stepTo(i);
  }
  function stepTo(i) {
    const pts = currentStepPts();
    if (!pts.length || !map) return;
    stepIdx = Math.max(0, Math.min(pts.length - 1, i));
    const p = pts[stepIdx];
    const rejected = isRejected(p);
    if (stepMarker) {
      map.removeLayer(stepMarker);
      stepMarker = null;
    }
    stepMarker = L.circleMarker([p.lat, p.lon], { radius: 9, color: rejected ? "#dc2626" : "#f59e0b", weight: 3, fillColor: rejected ? "#dc2626" : "#f59e0b", fillOpacity: 0.9 }).addTo(map).bindTooltip(`#${p.num} \u2014${fmtTs(p.dts || p.ts)}` + (p.f.properties?.accuracy_m ? ` \xB1${Math.round(p.f.properties.accuracy_m)} m` : "") + (rejected ? " \u2014 REJECTED" : "") + (viewMode === "raw" && provGroups.get(p.ts)?.length ? ` (+${provGroups.get(p.ts).length} provisional)` : ""), { direction: "top" });
    setSelCircle(p);
    document.querySelectorAll(".gj-point.active").forEach((e) => e.classList.remove("active"));
    const attr = viewMode === "raw" ? "data-ridx" : "data-idx";
    const ridx = viewMode === "raw" ? rawIdxOf.get(p) ?? stepIdx : stepIdx;
    const el = document.querySelector(`.gj-point[${attr}="${ridx}"]`);
    if (el) {
      el.classList.add("active");
      el.scrollIntoView({ block: "center" });
    }
    renderPointInfo(p, rejected);
    setStatus(`Point #${p.num} (${stepIdx + 1}/${pts.length}, ${viewMode}) \u2014 ${fmtTs(p.dts || p.ts)}` + (p.f.properties?.accuracy_m ? `, accuracy \xB1${Math.round(p.f.properties.accuracy_m)} m` : "") + (rejected ? " \u2014 rejected by the filter" : ""), rejected ? "err" : "ok");
    if (selCircle) map.flyToBounds(selCircle.getBounds().pad(0.2), { maxZoom: 18 });
    else map.setView([p.lat, p.lon], Math.max(map.getZoom(), 15));
  }
  function renderPointInfo(p, rejected) {
    const host = $("pointInfo");
    if (!host) return;
    if (!p) {
      host.innerHTML = '<p class="hint">No point selected yet \u2014 use \u2190 \u2192 or click a map point.</p>';
      return;
    }
    const f = p.f || {};
    const props = f.properties || {};
    const coords = Array.isArray(f.geometry?.coordinates) ? f.geometry.coordinates : [];
    const isTs = (k, v) => /timestamp|time|date/i.test(k) && typeof v === "string" && !isNaN(Date.parse(v));
    const rows = Object.entries(props).map(([k, v]) => `<tr><td>${escHtml(k)}</td><td>${isTs(k, v) ? escHtml(fmtTs(v)) : escHtml(typeof v === "object" ? JSON.stringify(v) : String(v))}</td></tr>`);
    if (!rows.length) rows.push('<tr><td colspan="2" class="hint">(no properties)</td></tr>');
    if (pointSourceText(p)) rows.unshift(`<tr><td>source</td><td>${escHtml(pointSourceText(p))}</td></tr>`);
    if (p.num) rows.unshift(`<tr><td>number</td><td>#${p.num} (${props.row === p.num ? "row stored by the phone" : "by time, 1-based"})</td></tr>`);
    const pts = currentStepPts();
    let phaseLine = "";
    const mv = props.movement;
    if (mv && PHASE_CAT[mv]) {
      const meta = PHASE_CAT[mv];
      phaseLine = `<div class="pt-phase ${meta.cls}">${meta.icon} motion: ${meta.label}</div>`;
    }
    let checkLine = "";
    {
      const th = motionThresholds();
      const vd = motionVerdict(p, stepIdx > 0 ? pts[stepIdx - 1] : null, th);
      if (vd.v !== "unknown") {
        checkLine = `<div class="pt-check ${vd.v}">motion check: <b>${vd.v}</b>${vd.why ? " \u2014 " + escHtml(vd.why) : ""}</div>`;
      }
    }
    let deltaLine = "";
    if (pts.length > 1 && p.t) {
      const parts = [];
      if (stepIdx > 0) {
        const prev = pts[stepIdx - 1];
        if (prev.t) parts.push(`\u2190 prev: <b>${fmtSec((p.t - prev.t) / 1e3)}</b>`);
      } else {
        parts.push("\u2190 prev: <b>\u2014</b> (first point)");
      }
      if (stepIdx < pts.length - 1) {
        const next = pts[stepIdx + 1];
        if (next.t) parts.push(`next \u2192: <b>${fmtSec((next.t - p.t) / 1e3)}</b>`);
      } else {
        parts.push("next \u2192: <b>\u2014</b> (last point)");
      }
      deltaLine = `<div class="pt-delta">${parts.join(" &nbsp;\xB7&nbsp; ")}</div>`;
    } else if (pts.length === 1) {
      deltaLine = '<div class="pt-delta">single point \u2014 no prev/next</div>';
    }
    let rejectLine = "";
    if (rejected) {
      const cause = rejectionCause(p);
      if (cause && cause.ref) {
        const r = cause.ref;
        rejectLine = `<div class="pt-reject">\u26A0 rejected vs kept point <b>${escHtml(fmtTs(r.dts || r.ts))}</b>` + (r.f.properties?.accuracy_m ? ` (\xB1${Math.round(r.f.properties.accuracy_m)} m)` : "") + ` \u2014 distance <b>${cause.distM >= 1e3 ? (cause.distM / 1e3).toFixed(2) + " km" : Math.round(cause.distM) + " m"}</b></div>`;
      } else {
        rejectLine = '<div class="pt-reject">\u26A0 rejected \u2014 no previous kept point to compare against</div>';
      }
    }
    let provLine = "";
    if (viewMode === "raw" && !isProvisional(p)) {
      const provs = provGroups.get(p.ts) || [];
      if (provs.length) {
        provLine = `<div class="pt-prov"><b>${provs.length} provisional fix${provs.length > 1 ? "es" : ""} before this final point:</b>` + provs.map((q) => `<div class="pt-prov-item">\xB7 ${escHtml(fmtTs(q.dts || q.ts))}` + (q.f.properties?.accuracy_m ? ` \xB1${Math.round(q.f.properties.accuracy_m)} m` : "") + ` \u2014 ${haversineM(q.lat, q.lon, p.lat, p.lon) >= 1e3 ? (haversineM(q.lat, q.lon, p.lat, p.lon) / 1e3).toFixed(2) + " km" : Math.round(haversineM(q.lat, q.lon, p.lat, p.lon)) + " m"} from final` + (isRejected(q) ? " \xB7 rejected" : "") + `</div>`).join("") + `</div>`;
      }
    }
    host.innerHTML = `<div class="pt-head"><b>${viewMode === "raw" ? "Raw" : "Filtered"} point ${stepIdx + 1}/${pts.length}</b><button id="ptRejectedBtn" class="mini ${rejected ? "rej" : "ok"}">${rejected ? "\u26A0 rejected by filter" : "\u2714 kept in trace"}</button></div>` + phaseLine + checkLine + deltaLine + rejectLine + provLine + `<table class="pt"><tr><td>latitude</td><td>${coords[1]}</td></tr><tr><td>longitude</td><td>${coords[0]}</td></tr>${rows.join("")}</table>`;
    const b = $("ptRejectedBtn");
    if (b) b.onclick = () => {
      if (viewMode === "raw") setRejectedVisible(!rejectedOn);
    };
  }
  function updateRawButton() {
    const b = $("modeRaw");
    if (!b) return;
    b.title = noRawOnPhone ? NO_RAW_MESSAGE : "";
    b.style.opacity = noRawOnPhone ? "0.6" : "";
  }
  function setViewMode(mode) {
    if (mode === "raw" && !rawNavPts.length) {
      setStatus(noRawOnPhone ? NO_RAW_MESSAGE : rawPtsArr.length ? "No final raw points available (only provisional fixes) for this trace" : "No raw points available for this trace", "err");
      return;
    }
    viewMode = mode;
    $("modeFiltered")?.classList.toggle("on", mode === "filtered");
    $("modeRaw")?.classList.toggle("on", mode === "raw");
    const rt = $("rejectedToggle");
    if (rt) rt.disabled = mode !== "raw";
    if (mode === "filtered") setRejectedVisible(false);
    else {
      setRejectedVisible(rejectedOn);
    }
    clearPhase();
    syncModeLayers();
    updateGjLabels();
    updateMomentControl();
    const pts = currentStepPts();
    if (pts.length) stepTo(pts.length - 1);
  }
  function syncModeLayers() {
    if (!map) return;
    const showFiltered = viewMode === "filtered";
    const shown = !mainHidden();
    if (traceLayer) {
      if (showFiltered && shown && !map.hasLayer(traceLayer)) traceLayer.addTo(map);
      if ((!showFiltered || !shown) && map.hasLayer(traceLayer)) map.removeLayer(traceLayer);
    }
    if (rawLayerRef) {
      if (!showFiltered && shown && !map.hasLayer(rawLayerRef)) rawLayerRef.addTo(map);
      if ((showFiltered || !shown) && map.hasLayer(rawLayerRef)) map.removeLayer(rawLayerRef);
    }
    applyRejectedLayer();
  }
  function setRejectedVisible(v) {
    rejectedOn = v;
    const rt = $("rejectedToggle");
    if (rt) {
      rt.classList.toggle("on", v);
      rt.disabled = viewMode !== "raw";
    }
    applyRejectedLayer();
  }
  function applyRejectedLayer() {
    const layer = window._rejectedLayer;
    if (!layer || !map) return;
    if (viewMode === "raw" && rejectedOn && !mainHidden()) {
      if (!map.hasLayer(layer)) layer.addTo(map);
    } else if (map.hasLayer(layer)) map.removeLayer(layer);
  }
  function downloadGeojson() {
    if (!filteredPtsArr.length && !rawPtsArr.length) {
      setStatus("Nothing to download \u2014 unlock or import a trace first", "err");
      return;
    }
    const feats = filteredPtsArr.map((p) => p.f);
    const rawOnly = rawPtsArr.filter((p) => !filteredTsSet.has(p.ts)).map((p) => ({ ...p.f, properties: { ...p.f.properties || {}, rejected_by_filter: true } }));
    const fc = { type: "FeatureCollection", exportedAt: (/* @__PURE__ */ new Date()).toISOString(), features: [...feats, ...rawOnly] };
    const blob = new Blob([JSON.stringify(fc, null, 2)], { type: "application/geo+json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "hopmap-trace-decrypted.geojson";
    a.click();
    URL.revokeObjectURL(a.href);
    setStatus(`Downloaded hopmap-trace-decrypted.geojson \u2014 ${feats.length} filtered + ${rawOnly.length} raw-only point(s), decrypted locally`, "ok");
  }
  document.addEventListener("keydown", (e) => {
    if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT" || e.target.isContentEditable)) return;
    if (e.key === "ArrowRight") {
      stepTo(stepIdx + 1);
      e.preventDefault();
    } else if (e.key === "ArrowLeft") {
      stepTo(stepIdx - 1);
      e.preventDefault();
    }
  });
  function drawFeatures(features) {
    clearTrace();
    filteredPtsArr = toPtsLocal(features);
    noRawOnPhone = false;
    updateRawButton();
    rawPtsArr = [];
    filteredTsSet = new Set(filteredPtsArr.map((p) => p.ts));
    rawNavPts = [];
    provGroups = /* @__PURE__ */ new Map();
    rawIdxOf = /* @__PURE__ */ new Map();
    stepPts = filteredPtsArr;
    renderGeojsonBrowsable(filteredPtsArr, []);
    if (viewMode !== "filtered") setViewMode("filtered");
    if ($("downloadGeojson")) $("downloadGeojson").disabled = !filteredPtsArr.length;
    analyzePhases();
    const pts = stepPts;
    if (!pts.length) return;
    startReplay(pts);
    traceLayer = L.layerGroup();
    const latlngs = pts.map((p) => [p.lat, p.lon]);
    addHopTrace2(traceLayer, pts, null, DEVICE_STYLES[0], colorByMotion);
    const cur = currentPosition(pts, showAllPts);
    const last = cur.point;
    const acc = last.f.properties?.accuracy_m;
    const marker = L.marker([last.lat, last.lon], { icon: frogIcon(), keyboard: false }).addTo(traceLayer);
    marker.bindPopup(currentMarkerHtml(cur, "Current position"));
    if (acc) L.circle([last.lat, last.lon], { radius: acc, color: "#2e8b57", opacity: 0.35, fillOpacity: 0.06 }).addTo(traceLayer);
    traceLayer.addTo(map);
    updateEmptyState();
    const act = cameraAction({ live: false, reason: camera.take("geojson") });
    if (act === "follow") map.setView([last.lat, last.lon], Math.max(map.getZoom(), 14));
    else if (act === "fit") map.fitBounds(L.polyline(latlngs).getBounds().pad(0.2));
    camera.moved("geojson");
  }
  var rangeFrom = null;
  var rangeTo = null;
  var lastSets = null;
  function ptTime(f) {
    const raw = f.properties?.timestamp;
    return typeof raw === "number" ? raw : Date.parse(raw || "");
  }
  function applyRange(sets) {
    if (rangeFrom == null && rangeTo == null) return sets;
    const keep = (f) => {
      const t2 = ptTime(f);
      return Number.isFinite(t2) && (rangeFrom == null || t2 >= rangeFrom) && (rangeTo == null || t2 <= rangeTo);
    };
    return { filtered: sets.filtered.filter(keep), raw: (sets.raw || []).filter(keep) };
  }
  function rangeNumbers(allFeatures) {
    if (rangeFrom == null && rangeTo == null) return null;
    return new Map(toPtsLocal(allFeatures).map((p) => [p.f, p.num]));
  }
  var toLocalInput = (ms) => {
    const d = new Date(ms - new Date(ms).getTimezoneOffset() * 6e4);
    return d.toISOString().slice(0, 16);
  };
  function lastTraceTime() {
    const f = lastSets && lastSets.filtered;
    const t2 = f && f.length ? latestFeatureTime(f) : NaN;
    return Number.isFinite(t2) ? t2 : null;
  }
  function setRange(from, to) {
    rangeFrom = from;
    rangeTo = to;
    $("rangeFrom").value = from == null ? "" : toLocalInput(from);
    $("rangeTo").value = to == null ? "" : toLocalInput(to);
    const span = from != null && to == null && lastTraceTime() != null ? lastTraceTime() - from : null;
    $("range1h").classList.toggle("on", span === 36e5);
    $("range24h").classList.toggle("on", span === 864e5);
    $("rangeAll").classList.toggle("on", from == null && to == null);
    if (lastSets) {
      followPosition = false;
      updateFollowBtn();
      camera.request("range");
      drawTraceSets(lastSets);
    }
    redrawOverlays();
  }
  $("rangeFrom").onchange = () => {
    const v = $("rangeFrom").value;
    setRange(v ? new Date(v).getTime() : null, rangeTo);
  };
  $("rangeTo").onchange = () => {
    const v = $("rangeTo").value;
    setRange(rangeFrom, v ? new Date(v).getTime() + 59999 : null);
  };
  $("range1h").onclick = () => {
    const t2 = lastTraceTime();
    if (t2 != null) setRange(t2 - 36e5, null);
  };
  $("range24h").onclick = () => {
    const t2 = lastTraceTime();
    if (t2 != null) setRange(t2 - 864e5, null);
  };
  $("rangeAll").onclick = () => setRange(null, null);
  var BIG_TRACE_POINTS = 5e3;
  async function drawTraceSetsBusy(allSets) {
    const n = (allSets.filtered || []).length + (allSets.raw || []).length;
    if (n < BIG_TRACE_POINTS) {
      drawTraceSets(allSets);
      return;
    }
    await busy.run(t("busy_drawing", { n }), async () => {
      await nextFrame();
      drawTraceSets(allSets);
    }, { delayMs: 0, errorText: (e) => t("err_drawing", { error: e.message }), swallow: true });
  }
  function drawTraceSets(allSets) {
    const sets = applyRange(allSets);
    const ri = $("rangeInfo");
    if (ri) {
      const active = rangeFrom != null || rangeTo != null;
      ri.hidden = !active;
      if (active) ri.textContent = `${sets.filtered.length} of ${allSets.filtered.length} trace point(s) in this range` + (sets.filtered.length ? "" : ": nothing here, widen the range or press All");
    }
    clearTrace();
    lastSets = allSets;
    queueMicrotask(syncParking);
    noRawOnPhone = !!allSets.noRaw;
    updateRawButton();
    showFolders();
    filteredPtsArr = toPtsLocal(sets.filtered, rangeNumbers(allSets.filtered));
    rawPtsArr = toPtsLocal(sets.raw || [], rangeNumbers(allSets.raw || []));
    filteredTsSet = new Set(filteredPtsArr.map((p) => p.ts));
    computeRejectedCauses();
    buildRawNav();
    if (noRawOnPhone && viewMode !== "filtered") setViewMode("filtered");
    stepPts = currentStepPts();
    updateMomentControl();
    renderGeojsonBrowsable(filteredPtsArr, rawPtsArr);
    analyzePhases();
    const filteredPts = filteredPtsArr;
    const rawPts = rawPtsArr;
    const filteredTs = filteredTsSet;
    const rawLayer = L.layerGroup();
    rawPts.forEach((p, i) => {
      L.circleMarker([p.lat, p.lon], { radius: 3, color: "#d97706", fillOpacity: 0.7 }).bindTooltip(`raw ${fmtTs(p.ts)}` + (p.f.properties?.accuracy_m ? ` \xB1${Math.round(p.f.properties.accuracy_m)} m` : ""), { direction: "top", offset: [0, -6] }).on("click", () => {
        followPosition = false;
        updateFollowBtn();
        selectRaw(i);
      }).addTo(rawLayer);
    });
    const rejectedLayer = L.layerGroup();
    rawPts.forEach((p) => {
      if (!filteredTs.has(p.ts)) {
        L.circleMarker([p.lat, p.lon], { radius: 4, color: "#dc2626", fillOpacity: 0.8 }).bindTooltip(`rejected ${fmtTs(p.ts)}` + (p.f.properties?.accuracy_m ? ` \xB1${Math.round(p.f.properties.accuracy_m)} m` : ""), { direction: "top", offset: [0, -6] }).addTo(rejectedLayer);
      }
    });
    const filteredLayer = L.layerGroup();
    if (filteredPts.length) {
      const latlngs = filteredPts.map((p) => [p.lat, p.lon]);
      if (appMode === "murena" && activeStore && notePayloadLook(activeStore, sealedSets ? sealedSets.filtered : [])) queueMicrotask(redrawLooks);
      const st = appMode === "murena" && activeStore ? deviceStyle(activeStore) : DEVICE_STYLES[0];
      mainDrawnStyle = st;
      const live = isLive(activeStore);
      if (!live) addHopTrace2(filteredLayer, filteredPts, (p) => userStepTo(filteredPtsArr.indexOf(p)), st, colorByMotion);
      const cur = currentPosition(filteredPts, showAllPts);
      const last = cur.point;
      const acc = last.f.properties?.accuracy_m;
      const marker = L.marker([last.lat, last.lon], { icon: frogIcon(st), keyboard: false }).addTo(filteredLayer);
      marker.bindPopup(currentMarkerHtml(cur, "Current position"));
      currentFrog = marker;
      if (acc) L.circle([last.lat, last.lon], { radius: acc, color: st.arc, opacity: 0.35, fillOpacity: 0.06 }).addTo(filteredLayer);
      const camKey = appMode + "|" + (activeStore || "");
      const act = cameraAction({ live, reason: camera.take(camKey) });
      if (act === "follow") {
        const zoom = Math.max(map.getZoom(), 14);
        map.setView([last.lat, last.lon], zoom);
      } else if (act === "fit") {
        const all = [...latlngs, ...rawPts.map((p) => [p.lat, p.lon])];
        map.fitBounds(L.polyline(all).getBounds().pad(0.2));
      }
      camera.moved(camKey);
    }
    traceLayer = filteredLayer;
    rawLayerRef = rawLayer;
    window._rejectedLayer = rejectedLayer;
    syncModeLayers();
    if ($("downloadGeojson")) $("downloadGeojson").disabled = false;
    updateEmptyState();
    const navPts = currentStepPts();
    if (navPts.length) stepTo(navPts.length - 1);
  }
  function findFile(node, name) {
    if (node.type === "file" && node.name === name) return node;
    for (const c of node.children || []) {
      const r = findFile(c, name);
      if (r) return r;
    }
    return null;
  }
  async function importGeojsonText(name, j) {
    const all = j && j.type === "FeatureCollection" && Array.isArray(j.features) ? j.features : j && j.type === "Feature" ? [j] : [];
    const features = all.filter(isDrawablePoint);
    const dropped = all.length - features.length;
    camera.request("open");
    drawFeatures(features);
    setStatus(`${features.length} point(s) imported from ${name}` + (dropped ? ` (${dropped} skipped: not a point with valid coordinates)` : ""), features.length ? "ok" : "err");
  }
  function isAppBackup(j) {
    return !!(j && (j.app?.name === "HopMap" || j.app?.name === "FindMe") && j.exportedAt);
  }
  async function importBackupText(name, j) {
    if (!isAppBackup(j)) {
      setStatus("Backup import failed: not a HopMap (or FindMe) backup (missing app.name/exportedAt)", "err");
      return;
    }
    const events = j.events || [];
    backups[name] = j;
    const keys = Object.keys(backups);
    if (keys.length > 20) {
      for (const k of keys.slice(0, keys.length - 20)) delete backups[k];
    }
    lastImported = name;
    const badge = $("modeBadge");
    if (badge && appMode === "import") {
      badge.textContent = `\u{1F4E5} ${name}`;
      badge.classList.add("import");
    }
    if (appMode === "import") setDevTitle(backupTitle(name, j));
    refreshBackupSelectors();
    renderAnalysis(name);
    if (Object.keys(backups).length >= 2) renderCompare();
    const filtered = j.traceFiltered || [];
    const raw = j.traceRaw || [];
    if (filtered.length || raw.length) {
      camera.request("open");
      await drawTraceSetsBusy({ filtered, raw });
      setStatus(`Backup imported: ${name} \u2014 trace displayed (${filtered.length} filtered / ${raw.length} raw pts), ${events.length} events`, "ok");
    } else {
      setStatus(`Backup imported: ${name} (${j.app.version}, ${events.length} events) \u2014 no trace in this export`, "ok");
    }
  }
  async function importBackup(file) {
    await busy.run(t("busy_import"), async () => {
      const text2 = await file.text();
      let j;
      try {
        j = JSON.parse(text2);
      } catch (e) {
        setStatus("Backup import failed: not valid JSON (" + e.message + ")", "err");
        return;
      }
      if (isAppBackup(j)) await importBackupText(file.name, j);
      else await importGeojsonText(file.name, j);
    }, { errorText: (e) => t("err_import", { error: e.message }), swallow: true });
  }
  async function renderImportHistory() {
    const host = $("importHistory"), sec = $("historySection");
    if (!host || !sec || !window.electronStore) return;
    const h2 = await window.electronStore.historyList();
    sec.hidden = !h2.length;
    host.innerHTML = h2.length ? h2.map((p) => `<button class="hist-item" data-path="${escHtml(p)}" title="${escHtml(p)}">${escHtml(p)}</button>`).join("") : '<p class="hint">none yet</p>';
    host.querySelectorAll(".hist-item").forEach((b) => {
      b.onclick = async () => {
        const r = await window.electronStore.readImport(b.dataset.path);
        if (!r) {
          setStatus("Cannot read " + b.dataset.path + " \u2014 moved or deleted?", "err");
          return;
        }
        await importElectronFile(r);
      };
    });
  }
  async function importElectronFile(r) {
    await busy.run(t("busy_import"), async () => {
      let j;
      try {
        j = JSON.parse(r.text);
      } catch (e) {
        setStatus("Import failed: not valid JSON (" + e.message + ")", "err");
        return;
      }
      if (isAppBackup(j)) await importBackupText(r.name, j);
      else await importGeojsonText(r.name, j);
      renderImportHistory();
    }, { errorText: (e) => t("err_import", { error: e.message }), swallow: true });
  }
  if (window.electronStore) {
    $("backupFile").addEventListener("click", async (e) => {
      e.preventDefault();
      const r = await window.electronStore.pickImport();
      if (r) await importElectronFile(r);
    });
  }
  var appMode = "murena";
  var liveTimer = null;
  var lastImported = null;
  function startLive() {
    if (liveTimer) return;
    refreshScan();
    liveTimer = setInterval(() => refreshScan({ ifIdle: true }), 3e4);
  }
  function stopLive() {
    if (liveTimer) {
      clearInterval(liveTimer);
      liveTimer = null;
    }
  }
  function setupTabs() {
    const ti = $("tabImport");
    const tm = $("tabMurena");
    const vi = $("viewImport");
    const vm = $("viewMurena");
    if (!ti || !tm || !vi || !vm) return;
    const show = (mode) => {
      clearTrace();
      clearOverlays();
      appMode = mode;
      updateLiveBtn();
      syncParking();
      daysView?.render();
      statsView?.render();
      ti.classList.toggle("on", mode === "import");
      tm.classList.toggle("on", mode === "murena");
      vi.hidden = mode !== "import";
      vm.hidden = mode !== "murena";
      const badge = $("modeBadge");
      if (badge) {
        if (mode === "murena") {
          badge.textContent = "\u{1F438} murena live";
          badge.classList.remove("import");
        } else {
          badge.textContent = lastImported ? `\u{1F4E5} ${lastImported}` : "\u{1F4E5} import backup";
          badge.classList.add("import");
        }
      }
      const anaTab = $("viewAnalysis");
      if (anaTab) anaTab.style.display = mode === "murena" ? "none" : "";
      if (mode === "murena") {
        setDevTitle(activeStore ? "\u{1F438} " + deviceTitle(activeStore) : "\u{1F438} murena live");
        startLive();
      } else {
        stopLive();
        if (lastImported && backups[lastImported]) displayBackup(lastImported, roleOf(lastImported));
        else {
          setDevTitle("\u{1F4E5} import backup");
          const gs = $("geojsonSection");
          if (gs) gs.hidden = true;
          analyzePhases();
          setStatus("Import mode \u2014 load a backup JSON to display it", "");
        }
      }
    };
    ti.onclick = () => show("import");
    tm.onclick = () => show("murena");
    show("murena");
  }
  function haversineM(lat1, lon1, lat2, lon2) {
    const R2 = 6371e3, rad2 = Math.PI / 180;
    const dLat = (lat2 - lat1) * rad2, dLon = (lon2 - lon1) * rad2;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad2) * Math.cos(lat2 * rad2) * Math.sin(dLon / 2) ** 2;
    return 2 * R2 * Math.asin(Math.sqrt(a));
  }
  function statsOf(arr) {
    const a = arr.filter((v) => typeof v === "number" && isFinite(v));
    if (!a.length) return null;
    const mean = a.reduce((s2, v) => s2 + v, 0) / a.length;
    const s = [...a].sort((x, y) => x - y);
    const median2 = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
    const sd = Math.sqrt(a.reduce((s2, v) => s2 + (v - mean) ** 2, 0) / a.length);
    return { mean, median: median2, sd };
  }
  var fmtSec = (s) => s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Math.round(s)} s`;
  var fmtStat = (st, unit) => st ? `${st.mean.toFixed(1)} / ${st.median.toFixed(1)} / ${st.sd.toFixed(1)} ${unit}` : "\u2014";
  var PHASE_CAT = {
    vehicle: { icon: "\u{1F697}", label: "vehicle", cls: "cat-vehicle" },
    walking: { icon: "\u{1F6B6}", label: "walking", cls: "cat-walking" },
    stopped: { icon: "\u{1F6D1}", label: "stopped", cls: "cat-stopped" },
    unknown: { icon: "\u2753", label: "unknown (no movement property, or no usable GPS position)", cls: "" }
  };
  var lastPhases = [];
  var phaseLayer = null;
  var activePhase = -1;
  function motionThresholds() {
    const st = backups[$("backupSelect")?.value]?.settings || {};
    return {
      vehicle: Number(st.vehicleSpeedMps) || 3,
      walking: Number(st.walkingSpeedMps) || 0.5
    };
  }
  function motionVerdict(p, prev, th) {
    const mv = p.f.properties?.movement;
    if (!mv) return { v: "unknown", why: "no movement property" };
    if (!["stopped", "walking", "vehicle"].includes(mv)) return { v: "unknown", why: "movement unknown (no usable position)" };
    const acc = p.f.properties?.accuracy_m ?? null;
    const prevAcc = prev ? prev.f.properties?.accuracy_m ?? null : null;
    const s = typeof p.f.properties?.steps === "number" ? p.f.properties.steps : null;
    if (mv === "stopped" && s != null && s > 0) return { v: "contradicted", why: `stopped but ${s} step(s) recorded` };
    let v = null;
    if (prev && prev.t && p.t > prev.t) v = haversineM(prev.lat, prev.lon, p.lat, p.lon) / ((p.t - prev.t) / 1e3);
    if (v == null && p.f.properties?.speed_mps != null) v = p.f.properties.speed_mps;
    if (v == null) return { v: "unreliable", why: "no speed available" };
    if (mv === "walking" && s != null && s > 0 && v < th.vehicle) return { v: "confirmed", why: `${s} step(s) corroborate walking` };
    if (prev && acc != null && prevAcc != null) {
      const d = haversineM(prev.lat, prev.lon, p.lat, p.lon);
      if (d < acc + prevAcc) return { v: "unreliable", why: `accuracy circles overlap (\xB1${Math.round(acc)}+${Math.round(prevAcc)} m > ${Math.round(d)} m)` };
    }
    const kmh = (v * 3.6).toFixed(1);
    switch (mv) {
      case "stopped":
        return v < th.walking ? { v: "confirmed" } : { v: "suspect", why: `stopped but moving at ${kmh} km/h` };
      case "walking":
        if (v >= th.vehicle) return { v: "contradicted", why: `walking but ${kmh} km/h \u2265 vehicle threshold` };
        return v >= th.walking ? { v: "confirmed" } : { v: "suspect", why: `low speed ${kmh} km/h, no steps` };
      case "vehicle":
        if (v >= th.vehicle) return { v: "confirmed" };
        return { v: "suspect", why: `vehicle but only ${kmh} km/h` };
      default:
        return { v: "unknown", why: "unknown label " + mv };
    }
  }
  function analyzePhases() {
    const host = $("phasesView");
    if (!host) return;
    const pts = viewMode === "raw" ? rawNavPts.length ? rawNavPts : rawPtsArr : filteredPtsArr;
    const traceLabel = viewMode === "raw" ? "raw trace (final points, provisional excluded)" : "filtered trace (kept points only)";
    if (!pts || pts.length < 3) {
      host.innerHTML = `<h2>\u{1F9ED} Phase analysis \u2014 ${traceLabel}</h2><p class="hint">Needs at least 3 points in the ${viewMode} trace \u2014 unlock the sealed trace or import a backup containing a trace.</p>`;
      return;
    }
    let prevCat = null;
    const th = motionThresholds();
    const rows = pts.map((p, i) => {
      let dt = 0, speed = 0;
      if (i > 0) {
        const q = pts[i - 1];
        dt = (p.t - q.t) / 1e3;
        speed = dt > 0 ? haversineM(q.lat, q.lon, p.lat, p.lon) / dt : 0;
      }
      const mv = p.f.properties?.movement;
      const cat = PHASE_CAT[mv] ? mv : prevCat || "unknown";
      prevCat = cat;
      const verdict = motionVerdict(p, i > 0 ? pts[i - 1] : null, th);
      return { p, i, dt, speed, acc: p.f.properties?.accuracy_m ?? null, cat, verdict };
    });
    const phases = [];
    for (const r of rows) {
      const last = phases[phases.length - 1];
      if (last && last.cat === r.cat) last.rows.push(r);
      else phases.push({ cat: r.cat, rows: [r] });
    }
    for (const ph of phases) {
      ph.t0 = ph.rows[0].p.t;
      ph.t1 = ph.rows[ph.rows.length - 1].p.t;
    }
    lastPhases = phases;
    const evBackup = backups[$("backupSelect")?.value];
    const evTimes = (evBackup?.events || []).map((e) => Date.parse(e.t || e.timestamp || e.time || e.date || "") || 0).filter((t2) => t2 > 0);
    const catStats = {};
    const catPush = (cat, stA, stS, stI) => {
      const c = catStats[cat] = catStats[cat] || { acc: [], speed: [], si: [] };
      if (stA) c.acc.push(stA.median);
      if (stS) c.speed.push(stS.median);
      if (stI) c.si.push(stI.median);
    };
    const steps = phases.map((ph, n) => {
      const dts = ph.rows.slice(1).map((r) => r.dt);
      const accs = ph.rows.map((r) => r.acc);
      const speeds = ph.rows.slice(1).map((r) => r.speed);
      const sis = ph.rows.map((r) => r.p.f.properties?.sampling_interval_ms).filter((v) => typeof v === "number" && v > 0).map((v) => v / 1e3);
      const dur = ph.rows.length > 1 ? (ph.rows[ph.rows.length - 1].p.t - ph.rows[0].p.t) / 1e3 : 0;
      const stD = statsOf(dts), stA = statsOf(accs), stS = statsOf(speeds), stI = statsOf(sis);
      catPush(ph.cat, stA, stS, stI);
      const t0 = ph.rows[0].p.t, t1 = ph.rows[ph.rows.length - 1].p.t;
      const ev = evTimes.filter((t2) => t2 >= t0 && t2 <= t1).length;
      const meta = PHASE_CAT[ph.cat] || { icon: "\u2753", label: escHtml(ph.cat), cls: "" };
      const period = `${new Date(t0).toLocaleString(void 0, { hour12: false })} \u2192 ${new Date(t1).toLocaleTimeString(void 0, { hour12: false })}`;
      let distTxt = "";
      if (ph.cat === "vehicle" || ph.cat === "walking") {
        let dist = 0;
        for (let k = 1; k < ph.rows.length; k++) {
          const a = ph.rows[k - 1].p, b = ph.rows[k].p;
          dist += haversineM(a.lat, a.lon, b.lat, b.lon);
        }
        const meanSpeed = dur > 0 ? dist / dur : 0;
        distTxt = `<span>distance: <b>${dist >= 1e3 ? (dist / 1e3).toFixed(2) + " km" : Math.round(dist) + " m"}</b> \xB7 mean speed: <b>${(meanSpeed * 3.6).toFixed(1)} km/h</b> (${meanSpeed.toFixed(1)} m/s)</span>`;
      }
      return `<div class="phase-step ${meta.cls}">
      <div class="phase-head"><span class="phase-icon">${meta.icon}</span>
        <b>#${n + 1} ${meta.label}</b>
        <span class="phase-meta">${ph.rows.length} pts \xB7 ${fmtSec(dur)} \xB7 ${period}${ev ? ` \xB7 \u26A1${ev} event(s)` : ""}</span>
      </div>
      <div class="phase-stats">
        <span>\u0394t mean/med/sd: <b>${fmtStat(stD, "s")}</b></span>
        <span>accuracy mean/med/sd: <b>${fmtStat(stA, "m")}</b></span>
        ${(() => {
        const vs = ph.rows.map((r) => r.verdict.v);
        const c = vs.filter((x2) => x2 === "confirmed").length, s = vs.filter((x2) => x2 === "suspect").length, x = vs.filter((x2) => x2 === "contradicted").length;
        return `<span>motion check: <b>${c}/${ph.rows.length} confirmed</b>${s ? `, ${s} suspect` : ""}${x ? `, ${x} contradicted` : ""}</span>`;
      })()}
        ${distTxt}
      </div>
    </div>`;
    }).join("");
    const accByCat = accuracyByCategory(phases.map((ph) => ({ cat: ph.cat, accs: ph.rows.map((r) => r.acc) })));
    const catRows = ["vehicle", "walking", "stopped", "unknown"].filter((cat) => phases.some((ph) => ph.cat === cat)).map((cat) => {
      const s = catStats[cat] || { acc: [], speed: [], si: [] };
      const mA = statsOf(s.acc), mS = statsOf(s.speed), mI = statsOf(s.si);
      const meta = PHASE_CAT[cat];
      return `<tr class="${meta.cls}"><td>${meta.icon} ${meta.label}</td><td>${s.acc.length}</td><td>${mA ? mA.median.toFixed(1) + " m" : "\u2014"}</td><td>${accByCat[cat] ? accByCat[cat].pooled.toFixed(1) + " m (phases " + accByCat[cat].min.toFixed(1) + "\u2013" + accByCat[cat].max.toFixed(1) + " m)" : "\u2014"}</td><td>${mS ? (mS.median * 3.6).toFixed(1) + " km/h" : "\u2014"}</td><td>${mI ? mI.median.toFixed(0) + " s" : "\u2014"}</td></tr>`;
    }).join("");
    const withAcc = Object.entries(catStats).filter(([, v]) => v.acc.length);
    const corr = withAcc.length >= 2 ? (() => {
      const s = withAcc.map(([c, v]) => [PHASE_CAT[c].label, statsOf(v.acc).median]).sort((a, b) => a[1] - b[1]);
      return `Best median accuracy: <b>${s[0][0]}</b> (${s[0][1].toFixed(1)} m) \u2014 worst: <b>${s[s.length - 1][0]}</b> (${s[s.length - 1][1].toFixed(1)} m).`;
    })() : "Not enough phases to correlate motion type and accuracy.";
    host.innerHTML = `
    <h2>\u{1F9ED} Phase analysis \u2014 ${traceLabel}</h2>
    <p class="hint">${pts.length} point(s) of the ${viewMode} trace \u2192 ${phases.length} phase(s), chronological. Motion type read from each point's <code>movement</code> property published by the app (stopped / walking / vehicle, decided on the phone with hysteresis); points without it inherit the previous phase's motion; consecutive points with the same motion type form a phase.</p>
    <div class="card"><h3>Medians per motion type (median of phase medians)</h3>
      <table class="cmp"><tr><th>Motion type</th><th>Phases</th><th>median accuracy (of phases)</th><th>median accuracy (all points; phase range)</th><th>median speed</th><th>median sampling interval (s)</th></tr>${catRows}</table>
      <p>${corr}</p>
    </div>
    <div class="timeline">${steps}</div>`;
    host.querySelectorAll(".phase-step").forEach((el, n) => {
      el.style.cursor = "pointer";
      el.title = "Click to isolate this phase on the map";
      el.onclick = () => togglePhase(n);
      makeActionable(el);
    });
    renderPhaseTimeline();
  }
  function renderPhaseTimeline() {
    const host = $("phaseTimeline");
    if (!host) return;
    if (!lastPhases.length) {
      host.innerHTML = "";
      return;
    }
    host.innerHTML = '<h3>\u{1F9ED} Phases <span class="hint">(click to isolate on map)</span></h3>' + lastPhases.map((ph, n) => {
      const meta = PHASE_CAT[ph.cat] || { icon: "\u2753", label: escHtml(ph.cat), cls: "" };
      const t0 = new Date(ph.t0).toLocaleTimeString(void 0, { hour12: false });
      const t1 = new Date(ph.t1).toLocaleTimeString(void 0, { hour12: false });
      return `<div class="phase-mini ${meta.cls}${activePhase === n ? " active" : ""}" data-phase="${n}"><span class="phase-icon">${meta.icon}</span> <b>#${n + 1} ${meta.label}</b><span class="phase-meta">${ph.rows.length} pts \xB7 ${t0}\u2192${t1}</span></div>`;
    }).join("");
    host.querySelectorAll(".phase-mini").forEach((el) => {
      el.onclick = () => togglePhase(+el.dataset.phase);
      makeActionable(el);
    });
    document.querySelectorAll(".phase-step").forEach((el, i) => el.classList.toggle("active", i === activePhase));
  }
  function togglePhase(n) {
    if (!map || activePhase === n) {
      clearPhase();
      return;
    }
    const ph = lastPhases[n];
    if (!ph) return;
    activePhase = n;
    if (phaseLayer) {
      map.removeLayer(phaseLayer);
      phaseLayer = null;
    }
    phaseLayer = L.layerGroup();
    const latlngs = ph.rows.map((r) => [r.p.lat, r.p.lon]);
    L.polyline(latlngs, { color: "#7c3aed", weight: 5, opacity: 0.85 }).addTo(phaseLayer);
    ph.rows.forEach((r) => {
      L.circleMarker([r.p.lat, r.p.lon], { radius: 6, color: "#7c3aed", fillOpacity: 0.9 }).bindTooltip(fmtTs(r.p.dts || r.p.ts), { direction: "top" }).addTo(phaseLayer);
    });
    if (traceLayer && map.hasLayer(traceLayer)) map.removeLayer(traceLayer);
    if (rawLayerRef && map.hasLayer(rawLayerRef)) map.removeLayer(rawLayerRef);
    if (window._rejectedLayer && map.hasLayer(window._rejectedLayer)) map.removeLayer(window._rejectedLayer);
    phaseLayer.addTo(map);
    map.fitBounds(phaseLayer.getBounds().pad(0.2));
    renderPhaseTimeline();
    renderPhasesView();
    setStatus(`Phase #${n + 1} \u2014 only its ${ph.rows.length} point(s) shown on the map (click again to restore)`, "ok");
  }
  function clearPhase() {
    activePhase = -1;
    if (phaseLayer && map) {
      map.removeLayer(phaseLayer);
      phaseLayer = null;
    }
    syncModeLayers();
    renderPhaseTimeline();
    renderPhasesView();
  }
  function renderPhasesView() {
    if (activePhase >= 0 && lastPhases[activePhase]) showPhaseDetail(activePhase);
    else analyzePhases();
  }
  function showPhaseDetail(n) {
    const host = $("phasesView");
    if (!host) return;
    const ph = lastPhases[n];
    if (!ph) {
      analyzePhases();
      return;
    }
    const meta = PHASE_CAT[ph.cat] || { icon: "\u2753", label: escHtml(ph.cat), cls: "" };
    const dts = ph.rows.slice(1).map((r) => r.dt);
    const accs = ph.rows.map((r) => r.acc);
    const speeds = ph.rows.slice(1).map((r) => r.speed);
    const sis = ph.rows.map((r) => r.p.f.properties?.sampling_interval_ms).filter((v) => typeof v === "number" && v > 0).map((v) => v / 1e3);
    const dur = ph.rows.length > 1 ? (ph.rows[ph.rows.length - 1].p.t - ph.rows[0].p.t) / 1e3 : 0;
    let dist = 0;
    for (let k = 1; k < ph.rows.length; k++) dist += haversineM(ph.rows[k - 1].p.lat, ph.rows[k - 1].p.lon, ph.rows[k].p.lat, ph.rows[k].p.lon);
    const stD = statsOf(dts), stA = statsOf(accs), stS = statsOf(speeds), stI = statsOf(sis);
    const period = `${new Date(ph.t0).toLocaleString(void 0, { hour12: false })} \u2192 ${new Date(ph.t1).toLocaleTimeString(void 0, { hour12: false })}`;
    const ptRows = ph.rows.map((r) => `<tr><td style="white-space:nowrap">${escHtml(fmtTs(r.p.dts || r.p.ts))}</td><td>${r.acc != null ? Math.round(r.acc) + " m" : "\u2014"}</td><td>${r.i > 0 ? (r.speed * 3.6).toFixed(1) + " km/h" : "\u2014"}</td><td>${r.i > 0 ? r.dt.toFixed(0) + " s" : "\u2014"}</td><td>${r.p.f.properties?.sampling_interval_ms != null ? r.p.f.properties.sampling_interval_ms / 1e3 + " s" : "\u2014"}</td><td class="pt-check ${r.verdict.v}">${r.verdict.v}${r.verdict.why ? " (" + escHtml(r.verdict.why) + ")" : ""}</td><td>${r.p.lat.toFixed(5)}, ${r.p.lon.toFixed(5)}</td></tr>`).join("");
    host.innerHTML = `
    <h2>\u{1F9ED} Phase #${n + 1} \u2014 <span class="${meta.cls}">${meta.icon} ${meta.label}</span></h2>
    <p><button id="phaseResetBtn" class="mini">\u21BA Reset \u2014 show all phases</button></p>
    <div class="card"><h3>Phase stats</h3><div class="kv">
      ${kv("Period", period)}
      ${kv("Points", String(ph.rows.length))}
      ${kv("Duration", fmtSec(dur))}
      ${kv("Distance", dist >= 1e3 ? (dist / 1e3).toFixed(2) + " km" : Math.round(dist) + " m")}
      ${kv("\u0394t mean/med/sd", fmtStat(stD, "s"))}
      ${kv("accuracy mean/med/sd", fmtStat(stA, "m"))}
      ${kv("speed median", stS ? (stS.median * 3.6).toFixed(1) + " km/h" : "\u2014")}
      ${kv("sampling interval median", stI ? stI.median.toFixed(0) + " s" : "\u2014")}
      ${(() => {
      const vs = ph.rows.map((r) => r.verdict);
      const c = vs.filter((v) => v.v === "confirmed").length, s = vs.filter((v) => v.v === "suspect").length, x = vs.filter((v) => v.v === "contradicted").length, u = vs.filter((v) => v.v === "unreliable").length;
      const bad = vs.filter((v) => v.v === "contradicted" || v.v === "suspect").map((v) => v.why).filter(Boolean);
      return kv("motion check", `${c}/${ph.rows.length} confirmed${s ? `, ${s} suspect` : ""}${x ? `, ${x} contradicted` : ""}${u ? `, ${u} unreliable` : ""}` + (bad.length ? " \u2014 " + bad.slice(0, 3).join("; ") : ""));
    })()}
    </div></div>
    <div class="card"><h3>Points of this phase (${ph.rows.length})</h3>
      <div class="ev-scroll"><table class="cmp">
        <tr><th>datetime</th><th>accuracy</th><th>speed</th><th>\u0394t</th><th>sampling interval</th><th>motion check</th><th>lat, lon</th></tr>${ptRows}
      </table></div>
    </div>`;
    const rb = $("phaseResetBtn");
    if (rb) rb.onclick = () => clearPhase();
  }
  var backups = {};
  function analyzeBackup(j) {
    const log = j.diagnosticLog || "";
    const lines = log.split("\n");
    const fix = { count: 0, sumMs: 0, maxMs: 0, sumAcc: 0, accCount: 0, byProvider: {} };
    const reused = { count: 0, sumAge: 0, maxAge: 0 };
    let offline = 0, daemon = 0, errors = 0;
    for (const ln of lines) {
      let m = ln.match(/fresh (?:fused )?fix in (\d+) ms, provider=(\w+), accuracy=(-?[\d.]+) m/);
      if (m) {
        const ms = +m[1], prov = m[2], acc = +m[3];
        fix.count++;
        fix.sumMs += ms;
        fix.maxMs = Math.max(fix.maxMs, ms);
        if (acc >= 0) {
          fix.sumAcc += acc;
          fix.accCount++;
        }
        fix.byProvider[prov] = (fix.byProvider[prov] || 0) + 1;
        continue;
      }
      m = ln.match(/reused (?:fused )?last known \(age (\d+) s\)|fallback to last known \(age (\d+) s\)/);
      if (m) {
        const age = +(m[1] || m[2]);
        reused.count++;
        reused.sumAge += age;
        reused.maxAge = Math.max(reused.maxAge, age);
        continue;
      }
      if (/cycle error \(position queued\)/.test(ln)) offline++;
      if (/daemon: position published/.test(ln)) daemon++;
      if (/error|erreur/i.test(ln)) errors++;
    }
    const events = j.events || [];
    const evByType = {};
    for (const e of events) {
      const t2 = e.type || e.event || "unknown";
      evByType[t2] = (evByType[t2] || 0) + 1;
    }
    const sensorNames = (j.sensors?.names || []).map((s) => String(s).toLowerCase());
    const hasAccel = sensorNames.some((s) => s.includes("accelerometer") || s.includes("acceleration"));
    const providers = j.locationProviders || [];
    const gpsOn = providers.some((p) => /gps/.test(p.name) && p.enabled);
    const netOn = providers.some((p) => /network/.test(p.name) && p.enabled);
    return {
      app: j.app,
      exportedAt: j.exportedAt,
      device: j.device || {},
      settings: j.settings || {},
      fix,
      reused,
      offline,
      daemon,
      errors,
      evByType,
      eventCount: events.length,
      sensorCount: j.sensors?.count ?? 0,
      hasAccel,
      gpsOn,
      netOn
    };
  }
  function fmtMs(x) {
    return x >= 1e3 ? (x / 1e3).toFixed(1) + " s" : Math.round(x) + " ms";
  }
  function showView(v) {
    const mapWrap = $("mapWrap"), rv = $("reportView"), pv = $("phasesView"), cv = $("compareView");
    const bMap = $("viewMap"), bAna = $("viewAnalysis"), bPh = $("viewPhases");
    const dv = $("daysView"), sv = $("statsView");
    if (dv) dv.hidden = v !== "days";
    if (sv) sv.hidden = v !== "stats";
    $("viewDays") && $("viewDays").classList.toggle("on", v === "days");
    $("viewStats") && $("viewStats").classList.toggle("on", v === "stats");
    if (v === "days") daysView?.render();
    if (v === "stats") statsView?.render();
    if (!mapWrap || !rv || !cv) return;
    mapWrap.hidden = v !== "map";
    rv.hidden = v !== "analysis";
    if (pv) pv.hidden = v !== "phases";
    cv.hidden = v !== "compare";
    bMap && bMap.classList.toggle("on", v === "map");
    bAna && bAna.classList.toggle("on", v === "analysis");
    bPh && bPh.classList.toggle("on", v === "phases");
    if (v === "map" && map) setTimeout(() => map.invalidateSize(), 50);
  }
  function setupViewTabs() {
    $("viewMap") && ($("viewMap").onclick = () => showView("map"));
    $("viewAnalysis") && ($("viewAnalysis").onclick = () => showView("analysis"));
    $("viewPhases") && ($("viewPhases").onclick = () => showView("phases"));
    $("viewDays") && ($("viewDays").onclick = () => showView("days"));
    $("viewStats") && ($("viewStats").onclick = () => showView("stats"));
  }
  var kv = (k, v) => `<div><b>${escHtml(k)}</b></div><div>${escHtml(String(v))}</div>`;
  function renderAnalysis(name) {
    const j = backups[name];
    const rv = $("reportView");
    if (!j || !rv) return;
    const a = analyzeBackup(j);
    const avgFix = a.fix.count ? a.fix.sumMs / a.fix.count : 0;
    const avgAcc = a.fix.accCount ? a.fix.sumAcc / a.fix.accCount : 0;
    const avgReuse = a.reused.count ? a.reused.sumAge / a.reused.count : 0;
    const reusePct = a.fix.count + a.reused.count ? Math.round(100 * a.reused.count / (a.fix.count + a.reused.count)) : 0;
    const implications = [];
    if (avgFix > 5e3) implications.push(`Slow fixes (avg ${fmtMs(avgFix)}): the map updates late after each refresh.`);
    if (reusePct > 30) implications.push(`${reusePct}% of positions are reused last-known (avg age ${Math.round(avgReuse)} s): markers can lag behind the real position.`);
    if (avgAcc > 100) implications.push(`Low accuracy (avg \xB1${Math.round(avgAcc)} m): wide uncertainty circles, noisy trace.`);
    if (!a.gpsOn && a.netOn) implications.push("GPS off: network-only fixes \u2192 accuracy of several km at cold start.");
    if (!a.hasAccel) implications.push("No accelerometer: movement detection falls back to GPS speed only \u2192 coarser adaptive intervals.");
    if (a.offline > 0) implications.push(`${a.offline} offline cycle(s): positions were queued locally and sent later (possible gaps).`);
    if (a.daemon > 0) implications.push(`${a.daemon} daemon publish(es): recording worked with the app closed.`);
    if (a.errors > 0) implications.push(`${a.errors} error line(s) in the log.`);
    if (a.settings.recordingActive === false) implications.push("Recording was OFF at export time.");
    const provStr = Object.entries(a.fix.byProvider).map(([p, c]) => `${p}: ${c}`).join(", ") || "none";
    const EV_ICON = { alarm_wake: "\u23F0", significant_motion: "\u{1F300}", movement_state: "\u{1F501}", recording: "\u23FA", refresh: "\u{1F504}" };
    const EV_TRIGGERS = {
      alarm_wake: "GPS refresh \u2014 full cycle",
      manual_refresh: "GPS refresh \u2014 full cycle (on demand)",
      significant_motion: "GPS refresh \u2014 motion cycle (unless debounced)",
      movement_state: "no GPS \u2014 motion label / interval update only",
      recording_on: "recording only \u2014 no GPS",
      recording_off: "recording only \u2014 no GPS",
      recording_gap: "info only \u2014 no trigger",
      pairing_completed: "info only \u2014 no trigger",
      heartbeat: "no GPS fix \u2014 re-publish of the kept position only"
    };
    const trigFor = (t2, et, pts) => {
      if (t2 === "significant_motion" && et > 0) {
        const after = pts.filter((p) => p.t > et);
        if (after.length) return "motion cycle ran \u2014 GPS point recorded after the event";
        const before = pts.filter((p) => p.t <= et).pop();
        if (before) return `debounced \u2014 a cycle ran ${Math.round((et - before.t) / 1e3)} s before, no GPS point after`;
        return "no GPS point recorded (debounced or fix failed)";
      }
      if ((t2 === "alarm_wake" || t2 === "manual_refresh") && et > 0) {
        return pts.some((p) => p.t > et) ? "GPS refresh \u2014 point recorded after the event" : "no GPS point recorded after the event";
      }
      return EV_TRIGGERS[t2] || Object.entries(EV_TRIGGERS).find(([k]) => t2.includes(k))?.[1] || "\u2014";
    };
    const rawPts = (j.traceRaw || []).map((f) => ({ t: Date.parse(f.properties?.timestamp || "") || 0, ts: f.properties?.timestamp || "", acc: f.properties?.accuracy_m, mv: f.properties?.movement })).filter((p) => p.t > 0).sort((a2, b) => a2.t - b.t);
    const assocPts = (t2) => rawPts.filter((p) => p.t >= t2 - 6e4 && p.t <= t2 + 3e5);
    const fmtPt = (p) => `${new Date(p.t).toLocaleTimeString(void 0, { hour12: false })}` + (p.acc != null ? ` \xB1${Math.round(p.acc)}m` : "") + (p.mv ? ` ${PHASE_CAT[p.mv]?.icon || ""}` : "");
    const evRows = (j.events || []).slice().sort((x, y) => String(x.ts || x.timestamp || "").localeCompare(String(y.ts || y.timestamp || ""))).map((e) => {
      const t2 = e.type || e.event || "unknown";
      const icon = Object.entries(EV_ICON).find(([k]) => t2.includes(k))?.[1] || "\u2022";
      const et = Date.parse(e.ts || e.timestamp || "") || 0;
      const pts = et > 0 ? assocPts(et) : [];
      const ptsTxt = pts.length ? `${pts.length} pt(s): ` + pts.slice(0, 3).map(fmtPt).join(" \xB7 ") + (pts.length > 3 ? " \u2026" : "") : rawPts.length ? "\u2014" : "no trace in backup";
      return `<tr><td style="white-space:nowrap">${escHtml(fmtTs(e.ts || e.timestamp || ""))}</td><td>${icon} <b>${escHtml(t2)}</b></td><td>${escHtml(trigFor(t2, et, pts))}</td><td>${escHtml(e.detail || "")}</td><td>${escHtml(ptsTxt)}</td></tr>`;
    }).join("");
    rv.innerHTML = `
    <h2>\u{1F4CB} Backup analysis \u2014 ${escHtml(name)}</h2>
    <div class="card"><h3>Device &amp; app</h3><div class="kv">
      ${kv("App", `${a.app?.name || "HopMap"} ${a.app?.version || "?"} (build ${a.app?.versionCode ?? "?"})`)}
      ${kv("Exported at", a.exportedAt)}
      ${kv("Phone", `${a.device.manufacturer || "?"} ${a.device.model || "?"} \u2014 Android ${a.device.android || "?"} (API ${a.device.sdkInt ?? "?"})`)}
      ${kv("Performance", `${a.device.totalRamMb ?? "?"} MB RAM \xB7 ${a.device.cores ?? "?"} cores \xB7 ${a.sensorCount} sensors \xB7 accelerometer ${a.hasAccel ? "yes" : "NO"}`)}
      ${kv("Location providers", `GPS ${a.gpsOn ? "on" : "OFF"} \xB7 network ${a.netOn ? "on" : "OFF"}`)}
    </div></div>
    <div class="card"><h3>Measured positions (from the diagnostic log)</h3><div class="kv">
      ${kv("Fresh fixes", `${a.fix.count} \u2014 avg latency ${fmtMs(avgFix)} (max ${fmtMs(a.fix.maxMs)}), avg accuracy \xB1${Math.round(avgAcc)} m`)}
      ${kv("Fix providers", provStr)}
      ${kv("Reused last-known", `${a.reused.count} (avg age ${Math.round(avgReuse)} s, max ${a.reused.maxAge} s)`)}
      ${kv("Offline cycles / daemon / errors", `${a.offline} / ${a.daemon} / ${a.errors}`)}
      ${kv("Events", `${a.eventCount} (${Object.entries(a.evByType).map(([t2, c]) => `${t2}\xD7${c}`).join(", ") || "none"})`)}
    </div></div>
    <div class="card"><h3>Events \u2014 date &amp; type (${a.eventCount})</h3>
      <div class="ev-scroll"><table class="cmp">
        <tr><th>Date</th><th>Type</th><th>Triggers</th><th>Detail</th><th>Associated point(s)</th></tr>
        ${evRows || '<tr><td colspan="5">No events in this backup \u2014 enable the "events" category in the app export.</td></tr>'}
      </table></div>
    </div>
    <div class="card"><h3>App settings at export</h3><div class="kv">
      ${kv("Retention", `${a.settings.retentionDays} days`)}
      ${kv("Refresh intervals", `vehicle ${a.settings.intervalVehicle} \xB7 walking ${a.settings.intervalWalking} \xB7 stopped ${a.settings.intervalStopped}`)}
      ${kv("Recording active", a.settings.recordingActive)}
    </div></div>
    <div class="card implications"><h3>\u2192 What this means for HopMap results</h3><ul>
      ${implications.length ? implications.map((s) => `<li>${escHtml(s)}</li>`).join("") : "<li>Nothing abnormal detected.</li>"}
    </ul></div>`;
    showView("analysis");
  }
  function refreshBackupSelectors() {
    const names = Object.keys(backups);
    for (const id of ["backupSelect", "refSelect"]) {
      const sel = $(id);
      if (!sel) continue;
      sel.innerHTML = names.map((n) => `<option>${escHtml(n)}</option>`).join("");
    }
    if (names.length >= 2 && $("refSelect")) $("refSelect").value = names[0];
    if (names.length && $("backupSelect")) $("backupSelect").value = names[names.length - 1];
  }
  function roleOf(name) {
    return name && $("refSelect") && name === $("refSelect").value ? "reference" : "compared";
  }
  function backupTitle(name, j) {
    const d = j?.device || {};
    const dev = [d.manufacturer, d.model].filter(Boolean).join(" ") || (d.model || "");
    return `\u{1F4E5} ${name}` + (dev ? ` \u2014 ${dev}` : "");
  }
  function displayBackup(name, role) {
    if (!backups[name]) return;
    if (appMode === "import") setDevTitle(backupTitle(name, backups[name]));
    if ($("backupSelect")) $("backupSelect").value = name;
    renderAnalysis(name);
    const j = backups[name];
    const filtered = j.traceFiltered || [], raw = j.traceRaw || [];
    if (filtered.length || raw.length) camera.request("open"), drawTraceSets({ filtered, raw });
    else clearTrace();
    const badge = $("roleBadge");
    if (badge) badge.textContent = `displaying: ${role || roleOf(name)} \u2014 ${name}`;
    setStatus(`Displaying ${role || roleOf(name)}: ${name}${filtered.length || raw.length ? ` (trace ${filtered.length}/${raw.length} pts)` : " (no trace in this export)"}`, "ok");
  }
  function renderCompare() {
    const refName = $("refSelect")?.value;
    const cmpName = $("backupSelect")?.value;
    const host = $("compareTable");
    if (!host || !refName || !cmpName || !backups[refName] || !backups[cmpName]) return;
    const r = analyzeBackup(backups[refName]);
    const c = analyzeBackup(backups[cmpName]);
    const avgFix = (a) => a.fix.count ? a.fix.sumMs / a.fix.count : 0;
    const avgAcc = (a) => a.fix.accCount ? Math.round(a.fix.sumAcc / a.fix.accCount) : 0;
    const row = (label, rv, cv) => {
      const diff = String(rv) !== String(cv);
      return `<tr><td>${escHtml(label)}</td><td class="${diff ? "diff" : ""}">${escHtml(String(rv))}</td><td class="${diff ? "diff" : ""}">${escHtml(String(cv))}</td></tr>`;
    };
    host.innerHTML = `
    <h2>\u2696\uFE0F Compare: ${escHtml(refName)} (reference) vs ${escHtml(cmpName)}</h2>
    <p class="hint">Cells highlighted in yellow differ between the two phones \u2014 these are the likely causes of different HopMap behavior.</p>
    <table class="cmp">
      <tr><th>Metric</th><th>Reference (${escHtml(refName)})</th><th>Compared (${escHtml(cmpName)})</th></tr>
      ${row("App version", r.app?.version, c.app?.version)}
      ${row("Device", `${r.device.manufacturer} ${r.device.model}`, `${c.device.manufacturer} ${c.device.model}`)}
      ${row("Android / API", `${r.device.android}/${r.device.sdkInt}`, `${c.device.android}/${c.device.sdkInt}`)}
      ${row("RAM (MB)", r.device.totalRamMb, c.device.totalRamMb)}
      ${row("CPU cores", r.device.cores, c.device.cores)}
      ${row("Sensors", r.sensorCount, c.sensorCount)}
      ${row("Accelerometer", r.hasAccel, c.hasAccel)}
      ${row("GPS provider on", r.gpsOn, c.gpsOn)}
      ${row("Fresh fixes", r.fix.count, c.fix.count)}
      ${row("Avg fix latency", fmtMs(avgFix(r)), fmtMs(avgFix(c)))}
      ${row("Avg accuracy (m)", avgAcc(r), avgAcc(c))}
      ${row("Reused last-known", r.reused.count, c.reused.count)}
      ${row("Offline cycles", r.offline, c.offline)}
      ${row("Daemon publishes", r.daemon, c.daemon)}
      ${row("Log errors", r.errors, c.errors)}
      ${row("Events", r.eventCount, c.eventCount)}
      ${row("Retention (days)", r.settings.retentionDays, c.settings.retentionDays)}
      ${row("Intervals vehicle/walk/stop", `${r.settings.intervalVehicle}/${r.settings.intervalWalking}/${r.settings.intervalStopped}`, `${c.settings.intervalVehicle}/${c.settings.intervalWalking}/${c.settings.intervalStopped}`)}
    </table>`;
  }
  function setStatus(msg, cls) {
    const s = $("davStatus");
    if (!s) return;
    s.textContent = msg;
    s.className = "status " + (cls || "");
  }
  $("refreshBtn").onclick = () => {
    forcePoll = true;
    refreshScan();
  };
  $("backupFile").onchange = (e) => {
    const f = e.target.files[0];
    if (f) importBackup(f);
  };
  $("advCompareBtn").onclick = () => {
    $("comparePickers").hidden = false;
    showView("compare");
    if (Object.keys(backups).length < 2) {
      const ct = $("compareTable");
      if (ct) ct.innerHTML = '<p class="hint">Choose the 2 backup JSON files above (reference = dev phone, compared = other phone).</p>';
    }
  };
  async function loadCompareFile(input) {
    const f = input.files && input.files[0];
    if (!f) return;
    await importBackup(f);
    if (Object.keys(backups).length >= 2) {
      refreshBackupSelectors();
      renderCompare();
    }
  }
  $("refFile").onchange = (e) => loadCompareFile(e.target);
  $("cmpFile").onchange = (e) => loadCompareFile(e.target);
  $("viewRefBtn").onclick = () => displayBackup($("refSelect").value, "reference");
  $("viewCmpBtn").onclick = () => displayBackup($("backupSelect").value, "compared");
  setupTabs();
  setupViewTabs();
  $("backupSelect").onchange = () => {
    renderAnalysis($("backupSelect").value);
    renderCompare();
    analyzePhases();
  };
  $("refSelect").onchange = () => renderCompare();
  $("followBtn").onclick = () => {
    followPosition = true;
    updateFollowBtn();
    camera.request("follow");
    if (sealedSets && appMode === "murena") drawTraceSets(sealedSets);
  };
  $("modeFiltered").onclick = () => setViewMode("filtered");
  $("modeRaw").onclick = () => {
    if (isLive(activeStore) && rawNavPts.length) {
      viewPrefs = withMode(viewPrefs, activeStore, VIEW_TRACE);
      savePrefs();
      updateLiveBtn();
      followPosition = false;
      if (lastSets) drawTraceSets(lastSets);
      redrawOverlays();
    }
    setViewMode("raw");
  };
  $("deviceSelect").onchange = (e) => {
    if (e.target.value) selectStore(e.target.value);
  };
  async function doDavConnect(creds, { persist = true } = {}) {
    const st = $("davStatus");
    const say = (msg) => {
      if (st) st.textContent = msg;
      const modalSt = $("pairModalStatus");
      if (modalSt) modalSt.textContent = msg;
    };
    say("Connecting\u2026");
    try {
      const server = (creds.server || "https://murena.io").trim();
      const login = (creds.login || "").trim();
      const password = creds.password || "";
      if (!login || !password) throw new Error("e-mail and app password required");
      const r = await apiFetch("/api/webdav/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ server, login, password })
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(friendlyDavError(r.status, j.error));
      davConnected = true;
      lastDavCreds = { server, login, password };
      $("davDisconnectBtn").hidden = false;
      say("Connected \u2714 \u2014 " + login);
      if (persist && window.electronWebdav) await window.electronWebdav.set(JSON.stringify(lastDavCreds)).catch(() => {
      });
      updateForgetBtn();
      await refreshScan();
      if (paired) showFolders();
      return true;
    } catch (e) {
      say("Connection failed: " + e.message);
      return false;
    }
  }
  function friendlyDavError(status, err) {
    if (status === 403) return "The local viewer refused the request: open the viewer with the link printed by 'npm start' (it holds the key of this launch), or use the desktop app.";
    if (status === 401) return "Murena refused the e-mail / app password (wrong, or the app password was revoked). Create a new app password in Murena \u2192 Settings \u2192 Security.";
    if (status === 502) return "Murena could not be reached (" + (err || "network error") + "). Check your connection and retry.";
    return err || "HTTP " + status;
  }
  function showFolders() {
    const f = $("foldersSection");
    if (f) f.hidden = false;
  }
  function hideFolders() {
    const f = $("foldersSection");
    if (f) f.hidden = true;
  }
  function updateDeviceButtons() {
    const b = $("forgetDeviceBtn");
    if (b) b.hidden = !(activeStore && pairingFor(activeStore));
  }
  function updatePairHint() {
    const h2 = $("pairHint");
    if (h2) h2.hidden = !!paired && hasLivePair();
    updateEmptyState();
    updateDeviceButtons();
    renderDeviceList();
    const b = $("pairBtn");
    if (b) b.textContent = paired && hasLivePair() ? "\u{1F517} Pair another phone" : "\u{1F517} Pair this desktop with my phone";
  }
  function updateForgetBtn() {
    const b = $("forgetSecretBtn");
    if (b) b.hidden = !(window.electronSecret && (paired || lastDavCreds));
  }
  async function davDeleteFile(p) {
    const r = await apiFetch("/api/webdav/file?path=" + encodeURIComponent(p), { method: "DELETE" });
    if (!r.ok && r.status !== 404) throw new Error("DELETE " + p + " \u2192 HTTP " + r.status);
  }
  var PAIR_TTL_SEC = 540;
  var PAIR_POLL_MS = 3e3;
  var SEAL_WAIT_MS = 10 * 60 * 1e3;
  var pairing = null;
  function openPairModal() {
    lastFocus = document.activeElement;
    $("pairModal").hidden = false;
    $("pairModalClose").hidden = true;
    $("pairModalCancel").hidden = false;
    setModalBusy(false);
    if (davConnected) startPairSession();
    else renderConnectStep();
    focusModal();
  }
  async function closePairModal(cancelled) {
    stopPairing();
    $("pairModal").hidden = true;
    if (lastFocus && lastFocus.focus) lastFocus.focus();
    if (cancelled && !paired) {
      hideFolders();
      try {
        await apiFetch("/api/webdav/logout");
      } catch (e) {
      }
      davConnected = false;
      lastDavCreds = null;
      if (window.electronWebdav) window.electronWebdav.clear().catch(() => {
      });
      $("davDisconnectBtn").hidden = true;
      $("davStatus").textContent = "Disconnected.";
      updateForgetBtn();
    }
  }
  function renderConnectStep(prefill = {}) {
    $("pairModalBody").innerHTML = `
    <p class="pair-step-title">Step 1 of 4 \u2014 Connect to your Murena account</p>
    <p class="hint">Murena e-mail + <b>app password</b> (Murena \u2192 Settings \u2192 Security). Used only to
    reach your own workspace over TLS${window.electronWebdav ? "; kept in this computer\u2019s keychain" : "; kept in memory only"}.</p>
    <input type="text" id="davEmail" placeholder="Murena e-mail" autocomplete="username" aria-label="Murena e-mail">
    <input type="password" id="davPassword" placeholder="App password" autocomplete="off" aria-label="Murena app password">
    <details><summary class="hint">Advanced: another Nextcloud server</summary>
      <input type="text" id="davServer" placeholder="https://murena.io" autocomplete="off" aria-label="Server URL">
    </details>
    <p><button id="pairConnectBtn" class="primary">Connect</button></p>
    <span id="pairModalStatus" class="status" role="status"></span>`;
    $("davEmail").value = prefill.login || "";
    $("davServer").value = prefill.server && prefill.server !== "https://murena.io" ? prefill.server : "";
    if (prefill.error) $("pairModalStatus").textContent = prefill.error;
    const go = async () => {
      const creds = {
        login: $("davEmail").value.trim(),
        password: $("davPassword").value,
        server: $("davServer").value.trim()
      };
      $("pairConnectBtn").disabled = true;
      renderCheckStep();
      const ok = await doDavConnect(creds);
      if ($("pairModal").hidden) return;
      if (ok) startPairSession();
      else renderConnectStep({ login: creds.login, server: creds.server, error: $("davStatus").textContent });
    };
    $("pairConnectBtn").onclick = go;
    $("davPassword").addEventListener("keydown", (e) => {
      if (e.key === "Enter") go();
    });
    (prefill.login ? $("davPassword") : $("davEmail")).focus();
  }
  function setModalBusy(busy2) {
    document.querySelectorAll("#pairModal .modal-actions button").forEach((b) => {
      if (b.id !== "pairModalCancel") b.disabled = busy2;
    });
  }
  function renderCheckStep() {
    setModalBusy(true);
    $("pairModalBody").innerHTML = `<p class="pair-step-title">Step 2 of 4 \u2014 Checking the connection\u2026</p>
     <p><span class="spinner"></span><span class="pair-wait-text">Contacting Murena and reading your workspace\u2026</span></p>
     <span id="pairModalStatus" class="status" role="status"></span>`;
  }
  var pairStartSeq = 0;
  async function startPairSession() {
    stopPairing();
    const seq = ++pairStartSeq;
    const sess = await newSession({ ttlSec: PAIR_TTL_SEC });
    if (seq !== pairStartSeq) {
      wipeSession(sess);
      return;
    }
    pairing = { sess, respPath: responsePath(DAV_ROOT, sess), phase: "wait-resp", timer: null, busy: false, tried: /* @__PURE__ */ new Map() };
    renderQrStep(pairing);
    pairing.timer = setInterval(pollPairing, PAIR_POLL_MS);
  }
  function stopPairing() {
    pairStartSeq++;
    const pr = pairing;
    if (!pr) return;
    pairing = null;
    clearInterval(pr.timer);
    wipeSession(pr.sess);
    pr.passphrase = null;
    if (davConnected) davDeleteFile(pr.respPath).catch(() => {
    });
  }
  function renderQrStep(pr) {
    setModalBusy(false);
    $("pairModalBody").innerHTML = `
    <p class="pair-step-title">Step 3 of 4 \u2014 Scan this QR code with your phone</p>
    <p class="hint">On your phone: <b>HopMap \u2192 Settings \u2192 \u201CPair a desktop app\u2026\u201D \u2192 Scan</b>.
    Use the scanner inside HopMap (not the camera app). The phone must be signed in to the same
    Murena account.</p>
    <div id="pairQr" class="pair-qr" role="img" aria-label="Pairing QR code"></div>
    <p class="hint center" id="pairExpiry"></p>
    <p><span class="spinner"></span><span class="pair-wait-text">Waiting for your phone\u2026</span></p>
    <span id="pairModalStatus" class="status" role="status"></span>`;
    if (typeof qrcode === "function") {
      const qr = qrcode(0, "M");
      qr.addData(pr.sess.qr);
      qr.make();
      $("pairQr").innerHTML = qr.createImgTag(4, 8);
    }
    updateQrCountdown(pr);
  }
  function updateQrCountdown(pr) {
    const el = $("pairExpiry");
    if (!el || pr.phase !== "wait-resp") return;
    const left = Math.max(0, pr.sess.exp - Math.floor(Date.now() / 1e3));
    el.textContent = t("pair.countdown", { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` });
  }
  function renderSasStep(pr) {
    $("pairModalBody").innerHTML = `
    <p class="pair-step-title">Step 4 of 4 \u2014 Compare the codes</p>
    <p>Check that your phone shows the same code:</p>
    <p class="pair-code" id="pairSas">${escHtml(pr.sas)}</p>
    <p class="hint">Same code \u2192 tap <b>Matches</b> on the phone.<br>
    Different code \u2192 tap <b>Doesn\u2019t match</b> on the phone, then <b>Codes differ</b> here: another
    phone may have scanned your QR code. Nothing is shared until you confirm on the phone.</p>
    <p class="center"><button id="pairSasMismatch" class="mini">\u2716 Codes differ</button></p>
    <p><span class="spinner"></span><span class="pair-wait-text">Waiting for your phone to publish the trace for this desktop\u2026</span></p>
    <span id="pairModalStatus" class="status" role="status"></span>`;
    $("pairSasMismatch").onclick = () => renderFailedStep(
      "Pairing stopped: the codes did not match. Nothing was shared with this desktop. Start again and make sure your own phone scans the QR code."
    );
  }
  function renderDoneStep() {
    setModalBusy(false);
    $("pairModalCancel").hidden = true;
    $("pairModalClose").hidden = false;
    $("pairModalClose").disabled = false;
    showFolders();
    const keep = window.electronSecret ? "The key is kept in this computer\u2019s keychain, so the trace opens again after a restart." : "Web version: the key is kept in memory only. Reloading the page means pairing again (the desktop app keeps it in the OS keychain).";
    $("pairModalBody").innerHTML = `<p class="pair-step-title">\u2714 Paired</p>
     <p class="pair-wait-text">Your phone sealed its trace for this desktop. The phone refreshes this copy
     regularly (HopMap \u2192 Settings \u2192 viewer re-seal interval). ${keep}</p>`;
    $("pairModalClose").focus();
  }
  function renderFailedStep(msg) {
    stopPairing();
    if (!paired) hideFolders();
    setModalBusy(false);
    $("pairModalCancel").hidden = true;
    $("pairModalClose").hidden = false;
    $("pairModalClose").disabled = false;
    $("pairModalBody").innerHTML = `<p class="pair-step-title">\u2716 Pairing failed</p>
     <p class="pair-wait-text">${escHtml(msg)}</p>
     <p><button id="pairRetryBtn">Try again</button></p>`;
    $("pairRetryBtn").onclick = () => {
      $("pairModalCancel").hidden = false;
      $("pairModalClose").hidden = true;
      if (davConnected) startPairSession();
      else renderConnectStep(lastDavCreds || {});
    };
    $("pairRetryBtn").focus();
  }
  async function pollPairing() {
    const pr = pairing;
    if (!pr || pr.busy) return;
    pr.busy = true;
    try {
      if (pr.phase === "wait-resp") await pollResponse(pr);
      else await pollSealed(pr);
    } catch (e) {
      if (pairing === pr) renderFailedStep(e.message);
    } finally {
      pr.busy = false;
    }
  }
  function noteServerClock(pr, r) {
    const t2 = Date.parse(r.headers.get("X-Dav-Date") || "");
    if (!isNaN(t2)) pr.skewMs = Date.now() - t2;
  }
  function clockSkewHint(skewMs) {
    if (typeof skewMs !== "number" || Math.abs(skewMs) < 6e4) return "";
    const min = Math.round(Math.abs(skewMs) / 6e4);
    return t(skewMs > 0 ? "pair.err.clockAhead" : "pair.err.clockBehind", { minutes: min });
  }
  async function pollResponse(pr) {
    updateQrCountdown(pr);
    if (Date.now() / 1e3 > pr.sess.exp) {
      try {
        noteServerClock(pr, await apiFetch("/api/webdav/file?path=" + encodeURIComponent(pr.respPath)));
      } catch (e) {
      }
      const skew = clockSkewHint(pr.skewMs);
      throw new Error((skew ? skew + " " : "") + t("pair.err.expired"));
    }
    let r;
    try {
      r = await apiFetch("/api/webdav/file?path=" + encodeURIComponent(pr.respPath));
    } catch (e) {
      return;
    }
    noteServerClock(pr, r);
    if (pairing !== pr || !r.ok) return;
    const text2 = await r.text();
    let resp;
    try {
      resp = JSON.parse(text2);
    } catch (e) {
      throw new Error(t("pair.err.unreadable"));
    }
    const opened = await openResponse(pr.sess, resp);
    if (pairing !== pr) {
      opened.p.fill(0);
      return;
    }
    opened.p.fill(0);
    wipeSession(pr.sess);
    pr.passphrase = opened.passphrase;
    pr.sas = opened.sas;
    pr.phase = "wait-seal";
    pr.sealDeadline = Date.now() + SEAL_WAIT_MS;
    davDeleteFile(pr.respPath).catch(() => {
    });
    renderSasStep(pr);
  }
  async function pollSealed(pr) {
    if (Date.now() > pr.sealDeadline) {
      throw new Error(t("pair.err.sealTimeout", { minutes: SEAL_WAIT_MS / 6e4 }));
    }
    let tree;
    try {
      const r = await apiFetch("/api/webdav/scan?path=" + encodeURIComponent(DAV_ROOT + "/solo"));
      if (!r.ok) return;
      tree = (await r.json()).tree;
    } catch (e) {
      return;
    }
    for (const f of collectSealed(tree)) {
      if (pairing !== pr) return;
      if (pr.tried.get(f.path) === f.mtime) continue;
      pr.tried.set(f.path, f.mtime);
      try {
        await busy.run(t("busy_opening"), () => openSealed(f, pr.passphrase));
      } catch (e) {
        if (isNetworkError(e)) pr.tried.delete(f.path);
        continue;
      }
      if (pairing !== pr) return;
      await busy.run(t("busy_pairing"), () => completePairing(pr, f));
      return;
    }
  }
  async function completePairing(pr, file) {
    paired = { passphrase: pr.passphrase, sealedPath: file.path };
    const prev = pairings.find((x) => dirOf(x.sealedPath) === dirOf(file.path));
    if (prev) paired.style = prev.style;
    pairings = pairings.filter((x) => dirOf(x.sealedPath) !== dirOf(file.path)).concat(paired);
    assignStyles(pairings);
    clearInterval(pr.timer);
    pairing = null;
    pr.passphrase = null;
    await savePairings();
    updateForgetBtn();
    sealedSets = null;
    activeStore = dirOf(file.path);
    if (appMode === "murena") await refreshScan();
    renderDoneStep();
  }
  function parseSavedPairing(value) {
    const ok = (x) => x && typeof x.passphrase === "string" && typeof x.sealedPath === "string";
    try {
      const j = JSON.parse(value);
      if (j && j.v === 3 && Array.isArray(j.pairings)) return j.pairings.filter(ok).map((x) => ({ passphrase: x.passphrase, sealedPath: x.sealedPath, style: Number.isInteger(x.style) ? x.style : void 0 }));
      if (j && j.v === 2 && ok(j)) return [{ passphrase: j.passphrase, sealedPath: j.sealedPath }];
    } catch (e) {
    }
    return [];
  }
  var lastFocus = null;
  function focusModal() {
    const f = $("pairModal").querySelector("input, button:not([hidden]):not([disabled])");
    if (f) f.focus();
  }
  function dismissPairModal() {
    if ($("pairModal").hidden) return;
    closePairModal($("pairModalClose").hidden);
  }
  document.addEventListener("keydown", (e) => {
    if ($("pairModal").hidden) return;
    if (e.key === "Escape") {
      dismissPairModal();
      return;
    }
    if (e.key !== "Tab") return;
    const items = [...$("pairModal").querySelectorAll("button, input, summary, select")].filter((x) => !x.disabled && x.offsetParent !== null);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });
  $("pairModal").addEventListener("click", (e) => {
    if (e.target === e.currentTarget) dismissPairModal();
  });
  $("pairBtn").onclick = openPairModal;
  $("emptyPairBtn").onclick = openPairModal;
  $("emptyImportBtn").onclick = () => $("tabImport").click();
  $("pairModalCancel").onclick = () => closePairModal(true);
  $("pairModalClose").onclick = () => closePairModal(false);
  $("davDisconnectBtn").onclick = async () => {
    stopPairing();
    if (watch.lease.active) await watchStopNow("stopped");
    await apiFetch("/api/webdav/logout").catch(() => {
    });
    davConnected = false;
    lastDavCreds = null;
    if (window.electronWebdav) await window.electronWebdav.clear().catch(() => {
    });
    $("davDisconnectBtn").hidden = true;
    setDevTitle("\u{1F438} murena live");
    $("davStatus").textContent = "Disconnected.";
    updateForgetBtn();
    hideFolders();
    await refreshScan();
  };
  $("rejectedToggle").onclick = () => setRejectedVisible(!rejectedOn);
  $("showAllPtsToggle").onclick = () => {
    showAllPts = !showAllPts;
    $("showAllPtsToggle").classList.toggle("on", showAllPts);
    $("showAllPtsToggle").setAttribute("aria-pressed", String(showAllPts));
    redrawInPlace();
  };
  $("liveBtn").onclick = () => {
    if (!activeStore || appMode !== "murena") return;
    viewPrefs = withMode(viewPrefs, activeStore, isLive(activeStore) ? VIEW_TRACE : VIEW_LIVE);
    savePrefs();
    updateLiveBtn();
    syncParking();
    if (isLive(activeStore) && viewMode !== "filtered") setViewMode("filtered");
    followPosition = false;
    camera.request("open");
    if (lastSets) drawTraceSets(lastSets);
    redrawOverlays();
  };
  $("parkMergeM").onchange = () => {
    viewPrefs = withParkingMerge(viewPrefs, $("parkMergeM").value);
    $("parkMergeM").value = viewPrefs.parkingMergeM;
    savePrefs();
    syncParking();
  };
  $("parkMergeM").value = viewPrefs.parkingMergeM;
  $("motionColorToggle").onclick = () => {
    colorByMotion = !colorByMotion;
    $("motionColorToggle").classList.toggle("on", colorByMotion);
    $("motionColorToggle").setAttribute("aria-pressed", String(colorByMotion));
    $("motionLegend").hidden = !colorByMotion;
    redrawInPlace();
  };
  function redrawInPlace() {
    const c = map.getCenter(), z = map.getZoom();
    const keepFollow = followPosition;
    followPosition = false;
    if (lastSets) drawTraceSets(lastSets);
    else if (filteredPtsArr.length && appMode === "import") drawFeatures(filteredPtsArr.map((q) => q.f));
    redrawOverlays();
    followPosition = keepFollow;
    map.setView(c, z, { animate: false });
  }
  $("downloadGeojson").onclick = downloadGeojson;
  $("exportGpxRange").onclick = () => exportRange();
  function toggleDock(cls) {
    document.body.classList.toggle(cls);
    setTimeout(() => map.invalidateSize(), 60);
  }
  $("leftCollapse").onclick = () => toggleDock("left-collapsed");
  $("leftTab").onclick = () => toggleDock("left-collapsed");
  $("rightCollapse").onclick = () => toggleDock("right-collapsed");
  $("rightTab").onclick = () => toggleDock("right-collapsed");
  async function boot() {
    if (window.electronStore) renderImportHistory();
    if (window.electronSecret) {
      try {
        const r = await window.electronSecret.get();
        if (r && r.available && r.value) {
          pairings = parseSavedPairing(r.value);
          assignStyles(pairings);
          paired = pairings[pairings.length - 1] || null;
        }
      } catch (e) {
      }
    }
    let connected = false;
    if (window.electronWebdav) {
      try {
        const r = await window.electronWebdav.get();
        if (r && r.available && r.value) {
          const c = JSON.parse(r.value);
          if (c && c.login && c.password) connected = await doDavConnect(c, { persist: false });
        }
      } catch (e) {
      }
    }
    updatePairHint();
    updateForgetBtn();
    if (!connected) await refreshScan();
  }
  async function forgetPhone(dir, doneMessage, opts) {
    await busy.run(t("busy_forget"), () => forgetPhoneNow(dir, doneMessage, opts), { errorText: (e) => t("err_forget", { error: e.message }), swallow: true });
  }
  async function forgetPhoneNow(dir, doneMessage, { refresh = true } = {}) {
    camera.reset();
    if (watch.dir === dir && watch.lease.active) await watchStopNow("stopped");
    pairings = pairings.filter((x) => dirOf(x.sealedPath) !== dir);
    removeOverlay(dir);
    hiddenDevices.delete(dir);
    deviceInfo.delete(dir);
    if (paired && dirOf(paired.sealedPath) === dir) paired = pairings[pairings.length - 1] || null;
    dropDeviceCaches(dir, sealedCache, deltaCache, daysCache, parkingCache, statusCache, markerCache);
    if (window.electronSecret) {
      if (pairings.length) await savePairings();
      else await window.electronSecret.clear().catch(() => {
      });
    }
    clearTrace();
    sealedSets = null;
    sealedMeta = null;
    clearDays();
    activeStore = paired ? dirOf(paired.sealedPath) : null;
    updatePairHint();
    updateForgetBtn();
    if (refresh) await refreshScan();
    setStatus(doneMessage, "ok");
  }
  $("forgetDeviceBtn").onclick = () => {
    if (activeStore) return forgetPhone(activeStore, "Key of this phone removed from this computer.");
  };
  $("forgetSecretBtn").onclick = async () => {
    stopPairing();
    if (watch.lease.active) await watchStopNow("stopped");
    if (window.electronSecret) await window.electronSecret.clear().catch(() => {
    });
    if (window.electronWebdav) await window.electronWebdav.clear().catch(() => {
    });
    await apiFetch("/api/webdav/logout").catch(() => {
    });
    paired = null;
    pairings = [];
    clearOverlays();
    hiddenDevices.clear();
    deviceInfo.clear();
    davConnected = false;
    lastDavCreds = null;
    sealedSets = null;
    sealedMeta = null;
    activeStore = null;
    clearDays();
    for (const c of [sealedCache, deltaCache, daysCache, parkingCache, markerCache]) for (const k of Object.keys(c)) delete c[k];
    statusCache.clear();
    removeWatchMarker();
    if (appMode === "murena") clearTrace();
    $("davDisconnectBtn").hidden = true;
    updateForgetBtn();
    await refreshScan();
    setStatus("Saved account forgotten: the pairing key and the Murena login were removed from this computer.", "ok");
  };
  var deviceIdOf = (dir) => dir.split("/").pop();
  var watch = { dir: null, lease: newLease(), lastTryAt: 0, notice: "" };
  var statusCache = /* @__PURE__ */ new Map();
  var forcePoll = false;
  var statusBusy = false;
  var watchMarker = null;
  var lastNewsMs = 0;
  var currentFrog = null;
  function statusSentenceOf(ev) {
    if (!ev) return "";
    const params = { ...ev.params };
    if (params.laststate) params.laststate = t(params.laststate);
    return t(ev.key, params);
  }
  function applyCurrentDim(ev) {
    const m = currentFrog;
    if (!m) return;
    const notCurrent = !!(ev && ev.notCurrent);
    const sentence = statusSentenceOf(ev);
    const el = m.getElement && m.getElement();
    if (el) {
      el.classList.toggle("not-current", notCurrent);
      let badge = el.querySelector(".frog-badge");
      if (ev && ev.badge) {
        const text2 = t("status_warning", { text: sentence });
        if (!badge) {
          badge = document.createElement("span");
          badge.className = "frog-badge";
          badge.setAttribute("role", "img");
          badge.textContent = "!";
          el.appendChild(badge);
        }
        badge.setAttribute("aria-label", text2);
        badge.title = text2;
      } else if (badge) badge.remove();
    }
    const pop = m.getPopup && m.getPopup();
    if (pop) {
      if (m._origPopup === void 0) m._origPopup = pop.getContent();
      const base = notCurrent && typeof m._origPopup === "string" ? m._origPopup.replace("Current position", escHtml(t("status_not_current"))) : m._origPopup;
      pop.setContent(typeof base === "string" && sentence ? `${base}<p class="popup-status ${escHtml(ev.tone)}">${escHtml(sentence)}</p>` : base);
    }
  }
  function newsTimeOf(entry, file) {
    const env = entry.env;
    const base = Date.parse(env && env.exportedAt) || Date.parse(file.mtime) || 0;
    const deltas = entry.deltas.map((d) => Date.parse(d.exportedAt || "")).filter(Number.isFinite);
    return Math.max(base, ...deltas);
  }
  var watchPath = (dir) => dir + "/" + WATCH_FILE;
  async function watchWrite() {
    const dir = watch.dir, pr = pairingFor(dir);
    if (!pr) throw new Error("not paired");
    watch.lastTryAt = Date.now();
    const req = buildRequest(Date.now(), watch.lease.lastIssuedAt);
    const bytes = await sealWatchFile(KIND_REQUEST, req, pr.passphrase, deviceIdOf(dir));
    const r = await apiFetch("/api/webdav/file?path=" + encodeURIComponent(watchPath(dir)), { method: "PUT", body: bytes });
    if (!r.ok) throw new Error("HTTP " + r.status);
    watch.lease = leaseWritten(watch.lease, Date.now(), req);
  }
  async function watchDelete(dir, keepalive = false) {
    try {
      await apiFetch("/api/webdav/file?path=" + encodeURIComponent(watchPath(dir)), { method: "DELETE", keepalive });
    } catch (e) {
    }
  }
  async function watchStopNow(reason) {
    const r = leaseStop(watch.lease, reason);
    watch.lease = r.st;
    if (r.action === "delete") await watchDelete(watch.dir);
  }
  async function pollStatus(dir) {
    const pr = pairingFor(dir);
    const c = statusCache.get(dir) || { etag: null, status: null, lastPollAt: 0 };
    c.lastPollAt = Date.now();
    statusCache.set(dir, c);
    if (!pr) return;
    try {
      const r = await apiFetch("/api/webdav/file?path=" + encodeURIComponent(dir + "/" + STATUS_FILE), { cache: "no-store", headers: c.etag ? { "If-None-Match": c.etag } : {} });
      if (r.status === 304) return;
      if (r.status === 404) {
        c.status = null;
        c.etag = null;
        return;
      }
      if (!r.ok) return;
      const obj = await openWatchFile(new Uint8Array(await r.arrayBuffer()), KIND_STATUS, pr.passphrase, deviceIdOf(dir));
      c.etag = r.headers.get("ETag") || null;
      if (obj) {
        c.status = pickStatus(c.status, obj);
        rememberName(dir, { status: c.status });
      }
    } catch (e) {
    }
  }
  var statusOf = (dir) => (statusCache.get(dir) || {}).status || null;
  function removeWatchMarker() {
    if (watchMarker) {
      map.removeLayer(watchMarker);
      watchMarker = null;
    }
  }
  var lastPtMemo = { sets: null, t: 0 };
  function updateWatchMarker(dir, status) {
    const fix = dir === activeStore ? watchFix(status) : null;
    if (lastPtMemo.sets !== sealedSets) lastPtMemo = { sets: sealedSets, t: sealedSets && sealedSets.filtered.length ? latestFeatureTime(sealedSets.filtered) : 0 };
    const lastPt = lastPtMemo.t;
    if (!fix || fix.t <= lastPt || appMode !== "murena" || mainHidden()) {
      removeWatchMarker();
      return;
    }
    if (watchMarker && watchMarker._fixT === fix.t) return;
    removeWatchMarker();
    const st = deviceStyle(dir);
    const acc = fix.accM ? `, \xB1${Math.round(fix.accM)} m` : "";
    const g = L.layerGroup();
    const m = L.marker([fix.lat, fix.lon], { icon: frogIcon(st), keyboard: false }).addTo(g);
    m.bindPopup(`<b>${escHtml(t("watch_fix_title"))}</b><br>${escHtml(t("watch_fix_popup", { at: fmtClock(fix.t), acc }))}`);
    if (fix.accM) L.circle([fix.lat, fix.lon], { radius: fix.accM, color: st.arc, opacity: 0.35, fillOpacity: 0.06 }).addTo(g);
    g.addTo(map);
    g._fixT = fix.t;
    watchMarker = g;
    if (followPosition) map.panTo([fix.lat, fix.lon]);
  }
  function watchLineText(view) {
    const now = Date.now();
    switch (view.name) {
      case "sent":
        return t("watch_sent", { at: fmtClock(view.sentAt, now), every: fmtSpan(5 * 6e4) }) + " " + t("watch_slow");
      case "answered":
        return t("watch_answered", { at: fmtClock(view.answeredAt || view.sentAt, now) }) + " " + t("watch_until", { until: fmtClock(view.until, now) });
      case "no_answer":
        return t("watch_no_answer", { minutes: Math.round(LEASE_MS / 6e4) });
      case "refused":
        return t("watch_refused");
      case "rate_limited":
        return t("watch_rate_limited");
      case "expired":
        return t("watch_expired");
      case "stopped":
        return t("watch_stopped");
      default:
        return "";
    }
  }
  function renderStatusBox() {
    const box = $("phoneStatus");
    const dir = activeStore;
    const show = appMode === "murena" && davConnected && !!dir && !!pairingFor(dir);
    box.hidden = !show;
    if (!show) {
      removeWatchMarker();
      return;
    }
    const status = statusOf(dir);
    const seenP = filteredPtsArr.length ? currentPosition(filteredPtsArr, showAllPts).point : null;
    const lastSeenMs = seenP ? Date.parse(seenP.dts || seenP.ts) || seenP.t || 0 : 0;
    const ev = evaluateStatus(status, { nowMs: Date.now(), lastNewsMs, lastSeenMs });
    applyCurrentDim(ev);
    const mine = watch.dir === dir;
    const answer = mine ? answerFor(watch.lease, status) : null;
    const view = mine ? leaseView(watch.lease, Date.now(), answer) : { name: "idle" };
    $("watchLine").textContent = watch.notice || watchLineText(view);
    const btn = $("watchBtn");
    const on = mine && watch.lease.active;
    btn.textContent = "\u{1F4CD} " + t(on ? "watch_button_stop" : "watch_button");
    btn.setAttribute("aria-pressed", String(on));
    btn.title = t("watch_button_hint");
    updateWatchMarker(dir, ev && ev.notCurrent ? null : status);
  }
  async function statusTick() {
    if (statusBusy) return;
    statusBusy = true;
    try {
      const dir = activeStore;
      const usable = appMode === "murena" && davConnected && !!dir && !!pairingFor(dir);
      if (watch.lease.active && (!usable || watch.dir !== dir)) await watchStopNow("stopped");
      if (usable) {
        const c = statusCache.get(dir) || { lastPollAt: 0 };
        const every = watch.lease.active ? POLL_WATCHING_MS : POLL_IDLE_MS;
        const now = Date.now();
        if (forcePoll && now - c.lastPollAt >= 4e3 || now - c.lastPollAt >= every) {
          forcePoll = false;
          await pollStatus(dir);
        }
        if (watch.lease.active) {
          const r = leaseTick(watch.lease, Date.now(), answerFor(watch.lease, statusOf(dir)));
          watch.lease = r.st;
          if (r.action === "delete") await watchDelete(watch.dir);
          else if (r.action === "write" && Date.now() - watch.lastTryAt >= MIN_WRITE_GAP_MS) {
            try {
              await watchWrite();
              watch.notice = "";
            } catch (e) {
              watch.notice = t("watch_write_failed");
            }
          }
        }
      }
      renderStatusBox();
    } finally {
      statusBusy = false;
    }
  }
  $("watchBtn").onclick = async () => {
    const dir = activeStore;
    if (watch.lease.active && watch.dir === dir) {
      watch.notice = "";
      await watchStopNow("stopped");
      renderStatusBox();
      return;
    }
    if (!dir || !pairingFor(dir)) return;
    const r = leaseStart(watch.lease, Date.now());
    if (r.tooSoon) {
      watch.notice = t("watch_too_soon");
      renderStatusBox();
      return;
    }
    watch.notice = "";
    watch.dir = dir;
    watch.lease = r.st;
    try {
      await watchWrite();
    } catch (e) {
      watch.lease = { ...newLease(), lastIssuedAt: watch.lease.lastIssuedAt, lastWriteAt: watch.lease.lastWriteAt };
      watch.notice = t("watch_write_failed");
    }
    const c = statusCache.get(dir);
    if (c) c.lastPollAt = Date.now();
    renderStatusBox();
  };
  setInterval(statusTick, 5e3);
  window.addEventListener("pagehide", () => {
    if (watch.lease.active && watch.dir) {
      watchDelete(watch.dir, true);
    }
  });
  function clearDays() {
    daysState.dir = null;
    daysState.reads.clear();
    daysState.map = /* @__PURE__ */ new Map();
    daysState.noFiles = true;
    daysState.parking = null;
    daysState.phonePos = null;
    syncParking();
    daysView?.render();
    statsView?.render();
  }
  function latestPosition(features) {
    let best = null, bestT = -Infinity, any = null, anyT = -Infinity;
    for (const f of features || []) {
      const c = f && f.geometry && f.geometry.coordinates;
      if (!c || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) continue;
      const raw = f.properties && f.properties.timestamp;
      const tt = typeof raw === "number" ? raw : Date.parse(raw || "");
      if (!Number.isFinite(tt)) continue;
      const p = { lat: c[1], lon: c[0], f };
      if (tt > anyT) {
        anyT = tt;
        any = p;
      }
      if (isDefinitive(p) && tt > bestT) {
        bestT = tt;
        best = p;
      }
    }
    const r = best || any;
    return r ? { lat: r.lat, lon: r.lon } : null;
  }
  var daysInFlight = /* @__PURE__ */ new Map();
  async function loadDays(storePath, storeNode, passphrase) {
    if (daysState.dir !== storePath) {
      daysState.reads.clear();
      daysState.map = /* @__PURE__ */ new Map();
      daysState.parking = null;
      daysState.dir = storePath;
    }
    await shareInFlight(daysInFlight, storePath, () => busy.run(t("busy_days"), (task) => loadDaysFiles(storePath, storeNode, passphrase, task), { errorText: (e) => t("err_days", { error: e.message }), swallow: true }));
    if (activeStore === storePath) {
      syncParking();
      daysView?.render();
      statsView?.render();
    }
  }
  async function loadDaysFiles(storePath, storeNode, passphrase, task) {
    {
      daysState.phonePos = latestPosition(sealedSets && sealedSets.filtered);
      const files = dayFilesFor(storeNode);
      let fileNo = 0;
      await syncMonthReads({
        files,
        reads: daysState.reads,
        cache: daysCache,
        passphrase,
        load: async (f) => readMonth(await unsealKeystore(await fetchFile(f.path), passphrase)),
        isFinal: (e) => !isNetworkError(e),
        onLoad: () => task.progress(t("busy_days_n", { done: ++fileNo, total: files.length }))
      });
      daysState.noFiles = files.length === 0;
      daysState.map = mergeDays([...daysState.reads.values()]);
      const pf = parkingFileFor(storeNode);
      if (!pf) daysState.parking = null;
      else {
        const c = parkingCache[pf.path];
        if (c && c.mtime === pf.mtime && c.passphrase === passphrase) daysState.parking = c.rec;
        else {
          try {
            const rec = readParking(await unsealKeystore(await fetchFile(pf.path), passphrase));
            parkingCache[pf.path] = { mtime: pf.mtime, passphrase, rec };
            daysState.parking = rec;
          } catch (e) {
            if (!isNetworkError(e)) {
              parkingCache[pf.path] = { mtime: pf.mtime, passphrase, rec: null };
              daysState.parking = null;
            }
          }
        }
      }
    }
  }
  function syncParking() {
    if (parkingMarker) {
      map.removeLayer(parkingMarker);
      parkingMarker = null;
    }
    const here = appMode === "murena" && activeStore && daysState.dir === activeStore;
    const rec = here ? daysState.parking : null;
    if (!here || mainHidden()) return;
    const live = isLive(activeStore);
    const flags = parkingFlags({ record: rec, days: live ? [] : daysState.map.values(), pts: live ? [] : filteredPtsArr });
    if (!flags.length) return;
    parkingMarker = L.layerGroup().addTo(map);
    for (const g of groupFlags(flags, viewPrefs.parkingMergeM)) {
      const n = g.items.length;
      const icon = L.divIcon({ className: "parking-icon", html: '<span aria-hidden="true">P' + (n > 1 ? "<sup>" + n + "</sup>" : "") + "</span>", iconSize: [26, 26], iconAnchor: [13, 13], popupAnchor: [0, -12] });
      const m = L.marker([g.lat, g.lon], { icon, keyboard: false, alt: "Parking" }).addTo(parkingMarker);
      const only = n === 1 && g.items[0].exact ? rec : null;
      m.bindPopup(() => escHtml(only ? parkingPopup(only, daysState.phonePos, (ms) => fmtClock(ms)) : groupPopupText(g, (ms) => fmtClock(ms))));
    }
  }
  function daysModel() {
    const ok = appMode === "murena" && activeStore && daysState.dir === activeStore;
    let latest = "", off = 0;
    if (ok) {
      for (const [d, v] of daysState.map) if (d > latest) {
        latest = d;
        off = v.tz_offset_min || 0;
      }
    }
    return { days: ok ? daysState.map : null, noFiles: ok && daysState.noFiles, today: todayIn(Date.now(), off), hasTrace: !!(lastSets || filteredPtsArr.length) };
  }
  function exportPoints() {
    const feats = lastSets ? lastSets.filtered : filteredPtsArr.map((p) => p.f);
    return drawnPoints(toPtsLocal(feats), showAllPts);
  }
  function downloadText(name, text2) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text2], { type: "application/gpx+xml" }));
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  }
  var localOffsetMin = (ms) => -new Date(ms).getTimezoneOffset();
  function exportDone(name, tracks, nothing) {
    if (!tracks.length) {
      setStatus(nothing, "err");
      return;
    }
    downloadText(name, buildGpx(tracks));
    const parts = tracks.reduce((n, t2) => n + t2.segments.length, 0);
    setStatus(t("gpx_done", { name, tracks: tracks.length }) + (parts > tracks.length ? t("gpx_parts", { parts }) : "") + t("gpx_local"), "ok");
  }
  var BIG_GPX_POINTS = 2e4;
  function exportBusy(fn) {
    const n = lastSets ? lastSets.filtered.length : filteredPtsArr.length;
    return busy.run(
      t("busy_gpx"),
      async () => {
        if (n >= BIG_GPX_POINTS) await nextFrame();
        fn();
      },
      { delayMs: n >= BIG_GPX_POINTS ? 0 : 400, errorText: (e) => t("err_gpx", { error: e.message }), swallow: true }
    );
  }
  function exportDay(day) {
    return exportBusy(() => exportDone(dayFileName(day), dayTracks(day, exportPoints()), t("gpx_none_day")));
  }
  function exportTrip(day, trip) {
    return exportBusy(() => {
      const tr = tripTrack(trip, exportPoints(), day.tz_offset_min || 0);
      exportDone(tripFileName(trip, day.tz_offset_min || 0), tr ? [tr] : [], t("gpx_none_trip"));
    });
  }
  function exportRange() {
    return exportBusy(() => {
      const pts = exportPoints();
      const inside = pointsBetween(pts, rangeFrom, rangeTo);
      const off = inside.length ? localOffsetMin(inside[0].t) : 0;
      const tr = rangeTrack(pts, rangeFrom, rangeTo, off);
      exportDone(tr ? rangeFileName(off, inside[0].t) : "hopmap-trace.gpx", tr ? [tr] : [], t("gpx_none_range"));
    });
  }
  function showRangeOnMap(from, to) {
    showView("map");
    setRange(from, to);
  }
  daysView = createDaysView({ el: $("daysView"), model: daysModel, actions: { showRange: showRangeOnMap, exportDay, exportTrip, exportRange } });
  statsView = createStatsView({ el: $("statsView"), model: daysModel });
  boot();
})();
