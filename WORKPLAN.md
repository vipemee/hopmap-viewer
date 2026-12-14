# WORKPLAN: HopMap Viewer, residual actions

Status at 2026-12-08, after commits `12d289d` and `47aa047` (pairing v2, HopMap rename, W0-W3).
Sources: `FINDME_WORKPLAN.md` part B (HopMap repo), `docs/PAIRING-V2.md`, `docs/RENAME-HANDOFF.md`,
and the shared TODO file (`C:\share-murena\Notes\perso\informatique\FindMe TODO.md`, section
"# Electron WebApp"). Tick items here AND in the shared TODO when done.

Legend: `[ ]` open · `[~]` partly done · `[x]` done · **(user)** needs the owner, not the agent.

## Priority 0 — Field feedback, viewer side (2026-12-11)

Mirror of the HopMap app plan, section "PRIORITY 0 — Field feedback" (items F1 to F6, see hopmap/WORKPLAN.md). **These come BEFORE everything below.** The phone side fixes the data; the viewer must show the rest honestly.
Plan (branch feat/viewer-p0-display, 2026-12-11, viewer agent): new pure module `src/trace-display.mjs` (ordering, numbering, gap detection, point classes, current position, Douglas-Peucker) with `test/trace-display.test.mjs`; drawing code moves to `src/trace-render.mjs` (shared by the app and the benchmark `scripts/bench-trace.cjs`). Gap rule: more than 10 min between two points, or implied speed above 55 m/s over more than 200 m. Coarse = accuracy above 100 m; non-GPS = provider network or fused. Both hidden by default, option "Show non-GPS / coarse points". Numbers stay those of the full time-sorted trace, whatever is hidden or out of the date range.
- [x] V-F1 (branch feat/viewer-p0-display, unit-tested; owner test in checklist.md). Draw a gap, not a line: when two consecutive points are more than about 10 minutes apart, or the implied speed between them is implausible, do not join them with a solid line (use a dashed line or no line, and show the gap duration on hover). Today a 13 km straight line was drawn through a train ride with no data.
- [x] V-F2 (sorted by time, stable, unit-tested). Order by timestamp: sort points by time before drawing and numbering, so out-of-order points (53 in the owner's 3-day trace) do not zigzag.
- [x] V-F3 (non-GPS and coarse hidden by default + toggle; current position never a newer coarse fix) (also F8 of the app plan). Never draw a coarse circle as the current position while a more recent but worse fix exists; keep the last definitive position. Show accuracy: draw a non-GPS point (provider network or fused) visibly different from a GPS point, or hide it by default, with an option to show it (the phone will stop displaying such points, see F2, but older traces still contain them).
- [x] V-F4 (synthetic 30 days, 25,000 points: add to map 969-1231 ms before, about 1 ms + debounced 70-125 ms render after; scripts/bench-trace.cjs). Handle big traces: with 30 days of data (about 27,000 points) the viewer must stay fast: simplify the line (about 10 m tolerance) when zoomed out and load details on zoom. Measure first with synthetic data (F4).
- [x] V-F5 DONE (branch feat/viewer-still-gaps, 2026-12-11, unit-tested + benchmark; owner test in checklist.md). Plan: pure `findStillPeriods` in src/trace-display.mjs over the displayed points (hidden non-GPS/coarse points are ignored): a still period = consecutive points all within max(accuracy, 30 m) (capped at 100 m) of the first one, lasting at least 20 min, a same-place hole of up to 3 h does not break it (manager decision 2026-12-11: the phone records every 15 to 30 min while stopped); drawn as ONE marker (hover/popup: time range, duration, point count, #numbers) instead of a pile of pads, the line is cut at the period (no scribble inside). Numbers stay those of V-F6. Unit tests + benchmark re-run. Original text: "Still here" periods: when the phone adds a marker for a long stay (F5-2), show "stayed here from 22:30 to 05:49" instead of a hole. Wait for the phone-side format (shared contract: mirror in both workplans).
- [x] V-F6 (#N in tooltips, current-position popup, point details; numbers of the whole trace even with a date range). Number the points in the popup consistently with the phone (1-based, by time), so the owner can name a point to the agents.

- [x] V-F7 DONE (branch feat/viewer-watch-status, unit + e2e tested; owner test in checklist.md). Watch request (app plan F6): when the owner opens a phone's position in the viewer, write the encrypted, expiring "watch request" file defined in the shared contract (F6-1), renew it while the view stays open and let it expire when closed. Show "asked the phone for frequent updates; the first answer can take a few minutes" instead of a blank wait. Wait for the contract (F6-1) before coding.
  Plan (branch feat/viewer-watch-status, 2026-12-12, viewer agent; contracts hopmap/docs/WATCH-REQUEST.md and STATUS-REPORT.md v1, now written): new module `src/watch-status.mjs` (sealing HKDF-SHA256 + AES-256-GCM "HMW1", request builder, lease timing, status parsing, sentence choice) with `test/watch-status.test.mjs` (round trip against an independent node:crypto implementation of the documented format, wrong deviceId, tamper, increasing issuedAt, lease renewal, sentences per case, old phone). server.js: conditional GET (If-None-Match forwarded, ETag and 304 returned). UI: status box in the right dock (sentence, warning colour for reported reasons, button "Request position now"), fresh watch position marker. Rules decided: lease 10 min, renewal when less than half is left (5 min), never two writes less than 60 s apart, stop on user click / phone change / 30 min session cap / no answer after 10 min / refused / rate limited, DELETE watch.req on stop (best effort); status polled every 30 s while watching, 60 s otherwise. Solo only (group mode is phone-side: the viewer is not an MLS member).

- [x] V-F8 DONE (branch feat/viewer-no-raw, 2026-12-11, unit + e2e tested; owner test in checklist.md; contract: hopmap/docs/UPLOAD-LAYOUT.md). Sub-items, all ticked: (1) BLOCKING accept an envelope without `raw` (raw = [], old envelopes still fine), raw view says "raw measurements stay on the phone"; (2) base `baseId` + `viewer-delta/<baseId>-<seq>.sealed`, ignore other baseId, merge by properties.timestamp, cache by file name, tolerate gaps/late deltas, works with no deltas; (3) hist/ layouts: confirm the viewer never downloads hist/ (it only lists it in the folder tree) and keep it that way; (4) tolerant freshness wording (no "phone dead" from an old pos.bin / old base; declared interval if present, else at least 30 min). New pure module `src/trace-merge.mjs` + `test/trace-merge.test.mjs`. NOT part of it: V-F5, V-F7, V-F9, V-F10.
  Result: (3) confirmed, the viewer never downloads hist/ (server.js only lists it in the folder tree, both layouts show up as names); (4) base alone with `baseId` is warned only after 26 h, a delta as last news after 6 h, old layout 6 h, never before 30 min; an optional `uploadIntervalMs` in the envelope (not in the contract yet) would be used (3 x). The full explanation of why a phone is quiet stays V-F9.
- [x] (original text) New upload layout (app plan F9): the phone will stop rewriting one big history file per day and will write small per-batch files, and the viewer copy will no longer contain the raw trace and will be updated by small deltas instead of a full hourly re-seal. The viewer must read both the old and the new layouts, merge the batches in time order, and never expect a `raw` key. Wait for the file layout (F9-2, F9-4) in the shared contract before coding.

- [x] V-F9 DONE (same branch, unit + e2e tested; owner test in checklist.md). Explain why a position is not updated (app plan F10): show the sentences computed from the phone's published status and the age of the last news: "Probably here: still since 22:30, next news expected by 05:42", "Moving, updated 20 s ago", "No news since 14:02 (expected every 5 min), last known moving at 40 km/h: do not assume this is the current position", "Location is switched off on this phone". Show the state of a watch request (sent, waiting, answered, no answer). Old phones without status fall back to "last seen". Wait for the status fields in the shared contract (F10-1).
  Plan: same branch and module as V-F7 (one commit each). Sentence chosen by the contract rules (reported reason newer than the last news, then overdue, then still / night, then moving); an overdue or reported-problem phone is flagged "not a current position" and its marker is dimmed; no status or an unreadable one = "Last seen" (never "phone dead"); the V-F8 freshness warning is dropped when a valid status speaks. i18n keys status_* / watch_* in src/i18n/en.mjs (English only: no French catalogue exists yet). Wording is a PROPOSAL (owner decision q3).
  Addendum V-F9b (branch feat/viewer-upload-failing, 2026-12-12; phone contract hopmap docs/STATUS-REPORT.md, new reason `upload_failing` right after `no_network`, optional `detail` corrupt | refused): in `src/status-report.mjs` the reason is a reported problem (warning tone) with the sentence `status_upload_failing`, `_corrupt` or `_refused` by `detail`; an unknown or absent detail gives the plain sentence, never "no network"; the last position is NOT current (uploads fail, so the trace is old). English keys in `src/i18n/en.mjs`, unit tests, e2e fake phone step. hist/: the viewer never downloads hist/ (only lists names in the folder tree), so `hist/<day>.corrupt-*.bin` is ignored and layout 2 (`hist/<day>/<HHMM>-<n>.bin`) is the normal case with no viewer change. NOT in scope: the phone's optional `days` handling. DONE (unit + e2e tested; owner test in checklist.md).

- [x] V-F10 DONE (same branch, unit-tested; owner test in checklist.md). Plan: optional `gap_movement` (vehicle or walking) on the point AFTER the gap, shown in the gap label with the average speed computed from distance and time ("No data for 13 min, vehicle, about 60 km/h average"); plain text when absent. Gap rule relaxed (same decision): a time hole over 10 min is a gap only with displacement (distance above max(accuracies, 100 m)) or when longer than 12 h; implausible speed as before (constants in trace-display.mjs). Pure `gapLabel` in trace-display.mjs, unit-tested. Original text: Label gaps by movement (app plan F11): when the phone stores an optional `gap_movement` (for example vehicle) on the point after a gap, show it on the grey gap line ("No data for 13 min, vehicle, about 60 km/h average") and keep showing a plain gap when the field is absent. Wait for the field in the shared contract (F11-3).

## Priority 1 - Days, activities, parking, statistics (agreed with the owner 2026-12-12; phone first, the viewer shows the same data; plan in hopmap/WORKPLAN.md "PRIORITY 1")

Same UX rule as the phone: simple and clear, one level of information per screen, detail on click, no icon clutter. All items wait for the shared contract hopmap/docs/DAYS.md (task D0-1 of the app plan) and for the owner's decision q7 (do daily summaries go to the viewer copy). Do not start before the contract exists.
Plan (branch feat/viewer-days, 2026-12-12, viewer agent; contract hopmap/docs/DAYS.md v1 incl. section 12 items 1-24; owner decision: day summaries and the parking position are two SEPARATE phone switches, both OFF by default; owner UX answers: places are "Place N" (names never leave the phone), trip card actions "Show on map" and "Export GPX" only, Stats Week / Month / All with "All" = "Last N days", never a maximum speed, steps on the day row, parking = icon only with popup "Parked at HH:MM - N m from the phone position"). New pure modules: src/days.mjs (envelope check, month merge by highest seq, day list, timeline rows, wording, Stats merge and percentiles per DAYS.md 6, parking parse and distance), src/gpx.mjs (GPX 1.1 from the trace the viewer holds), tests test/days.test.mjs, test/gpx.test.mjs. Files days/<yyyy-mm>.sealed and parking.sealed use the same seal as viewer-delta files (FNDMKEY1, same passphrase, unsealKeystore). UI: main-area pages Days and Stats next to Phases, a parking icon on the map. The viewer never derives stays or trips itself and never recomputes a guess; without day summaries it says one plain line and offers the range export from the map (V-D2). Order: commit 1 = V-D1 + V-D6 (+ shared loading), commit 2 = V-D2, commit 3 = V-D3, commit 4 = V-D4, then tests/e2e/bench/docs.
- [x] V-D1 DONE (branch feat/viewer-days, 2026-12-12, unit + e2e tested; owner test in checklist.md).  (contract: hopmap/docs/DAYS.md, file days/<yyyy-mm>.sealed, needs the owner answer q7; until then show one line "this phone does not send day summaries") Days screen: list of days with the one-line summary, a day timeline (stays and trips, flagged gaps with the reason), click on a row shows it on the map.
- [x] V-D2 DONE (branch feat/viewer-days, 2026-12-12, unit + e2e tested; owner test in checklist.md).  GPX export of a trip, a range or a day from the filtered trace the viewer already has (works even without day summaries): GPX 1.1, one segment per continuous part, a gap starts a new segment.
- [x] V-D3 DONE (branch feat/viewer-days, 2026-12-12, unit + e2e tested; owner test in checklist.md).  (file parking.sealed, own phone switch parking_upload_enabled, default off) Parking marker on the map from the phone's parking record, with distance to the current position; hidden when absent.
- [x] V-D4 DONE (branch feat/viewer-days, 2026-12-12, unit + e2e tested; owner test in checklist.md).  (days/<yyyy-mm>.sealed, merge the 1 km/h histograms, needs q7) Stats screen from the daily summaries (week, month, whole recording period only, nothing older is kept by the phone; per activity time, distance, mean, median and 95th-percentile speed; steps), never the single maximum speed.
- [x] V-D5 (nothing to build: the viewer shows mode_user and mode_guess read-only, the contract defines no write path). Activity correction in the viewer is read-only unless the contract defines a write path (decide in D0-1; the phone owns mode_user).
- [x] V-D6 DONE (branch feat/viewer-days, 2026-12-12, unit + e2e tested; owner test in checklist.md).  Tolerate old phones without day summaries (the Days and Stats screens say so in one line).
- [x] V-D7 DONE (branch feat/viewer-batch-c, 2026-12-12, unit tests test/busy.test.mjs + days.test.mjs, verified in the running Electron app by the e2e: slow download shows the plain line, failed download leaves an error line; owner test in checklist.md). Measured: GPX build 1 s per 200 000 points, so the line shows first above 20 000 points; drawing a trace of 5 000 points or more shows the line first. Waiting indicators on long tasks (owner request 2026-12-12; app plan D9): any action over about 0.4 s shows a simple spinner or line saying what is happening and disappears when done, with a plain error line on failure: opening a sealed copy (the first unseal after a new base can take about 30 s because of the key derivation: show "Opening the phone copy...", and progress per delta if many), pairing, loading a big trace, loading days and parking files, GPX export, refresh, request position (already has lease text), forget phone. No decorative animation. Inventory by measuring, then one shared helper and strings in the i18n catalog.
  Plan (branch feat/viewer-batch-c, 2026-12-12): (1) shared helper `src/busy.mjs` (pure: `withBusy(label, fn, {show, hide, error, delayMs})`, shows the line only after 0.4 s, always hides, an error line on failure, unit-tested with fake timers) used by: opening the phone copy (first unseal, text "Opening the phone copy...", and "n of m" per delta), days and parking loading, GPX export (big traces), forget phone, refresh, pairing completion; request position keeps its lease text. Inventory by measuring in the e2e run. The main-thread-heavy parts are the PBKDF2 unseal (already WebCrypto, async, off the UI thread) and GPX building and the days merge (yield with `await` between chunks). Text in the i18n catalog, no decorative animation (the existing small spinner is a plain progress mark and stops under prefers-reduced-motion). (2) Trips are displayed exactly as received: `parts` above 1 only adds the hint "N trips of the same activity shown as one" (phone wording, DAYS.md item 32), any other `parts` (absent, 1, not an integer, below 1) is ignored; the viewer never merges and never splits.

- [x] V-U1 DONE (branch feat/viewer-batch-c, 2026-12-12, test/calendar.test.mjs for buckets, grouping, slot order, month layout, keyboard; calendar, keyboard, day card, second click and the contrast audit driven in the running Electron app by the e2e, with a screenshot looked at; owner test in checklist.md). Choices: the Days tab has a List / Calendar switch (default List, the owner may prefer Calendar); size by four duration buckets (under 15 min 8 px, to 1 h 12 px, to 3 h 16 px, over 3 h 20 px; under a minute no dot); fixed slots 3 x 2 (walk, run, bike / car, public, other); roving tab stop with arrow keys over recorded days. Calendar view in the Days tab (owner request 2026-12-12; app plan Priority 1b, U2, U3, U5): a month grid with one dot per activity family per day, AREA proportional to the duration, each activity in a fixed slot of the cell, colours from the shared palette table that the phone agent writes in hopmap/docs/DAYS.md (U3-3, Okabe-Ito based, light and dark variants, 6 families); a small day card under the grid (distance, time in transit, steps, the dots with names and durations), a second click opens the timeline; a faint hollow ring for a day with data and no trip; days outside the recorded period greyed; legend; the same colours in Stats bars, timeline rows and trip cards; accessibility (aria-label per cell, keyboard); tests for sizing, grouping, slot order, month layout and the CVD distinguishability of the palette. Wait for the palette table in DAYS.md.
  Plan (same branch): first V-U0 below (palette module), then the calendar: pure `src/calendar.mjs` (month grid Monday first, grouping per day by activity FAMILY, sizes by duration bucket instead of a continuous area: under 15 min, 15 to 60 min, 1 to 3 h, over 3 h = four steps, slot order fixed, only recorded days get dots, a day outside the recorded period or not recorded has NO marker and is greyed, "not recorded" is never drawn as data), DOM in days-view.mjs; one dot per family per day with `title` and `aria-label` text ("Walk 1 h 20 min"), the cell is a button (keyboard), a click shows the small day card, a second click the timeline; legend in slot order. Owner decision of this batch: size by duration BUCKET (supersedes "area proportional" above).

- [x] V-U0 DONE (branch feat/viewer-batch-c, 2026-12-12, test/activity-style.test.mjs + days.test.mjs, colours verified in the running Electron app by the e2e; owner test in checklist.md). Contrast worst case 3.11:1 against the viewer backgrounds (light pages: --bg, --surface, --surface-2, --g-100, --g-200, white; dark sidebar: --g-900, --g-950, --g-800); closest pair under protanopia, deuteranopia and tritanopia dE 13.4 or more. The viewer has NO dark mode today: the dark variants are in the module and tested against the dark sidebar surfaces, but unused until a dark mode exists. Shared activity palette (hopmap docs/DAYS.md section 12 item 33): `src/activity-style.mjs` (six families walk, run, bike, car, public, other with light and dark hex; the nine activities, `vehicle` is car, unknown is other), CSS custom properties generated from it, used by the Days list, timeline, trip card, Stats bars and the calendar; the text label always stays next to a colour. The viewer has only a light theme today: the light variant is used on the light pages, the dark variant on the dark sidebar surfaces and for a future dark mode; both are checked against the viewer own backgrounds read from public/style.css (contrast >= 3:1) and the six stay apart under Machado protanopia, deuteranopia, tritanopia (CIE76 >= 10, like the phone test).

- [x] V-ST1 DONE (branch feat/viewer-st1, 2026-12-14, unit + e2e tested; owner test in checklist.md). Status text only on touch, warning badge, "Here / Probably here" (owner decisions 2026-12-14; contract hopmap docs/STATUS-REPORT.md sections 2, 5, 7 and app plan ST1). Plan (branch feat/viewer-st1, from local main, 2026-12-14): no permanent status line any more (the sentence box leaves the sidebar, the request-position line and button stay as they are); the sentence appears ONLY in the popup of the touched marker of the phone; a small amber "!" badge on the marker (with `aria-label` and `title` "Warning: <sentence>") for the problem reasons (no_network, no_gps_fix, upload_failing, location_off, permission_missing, recording_disabled, battery_saver, last_gasp) or when the status is late (now past nextNewsBy); nothing for a normal status. Wording: `status_here_still` "Here, still since {since} (checked {at}, {source})." and `status_here_still_nosrc` (source from the optional `lastFixSrc` gps / network / fused, absent or unknown = no source), late `status_probably_still` "Probably here, still since {since}; last check {at}." (replaces `status_overdue_still`), `status_night_quiet` "Here, still since {since} (night mode, checked {at}).", `status_overdue` unchanged for a state that is not still. The dimmed marker for not-current positions stays. Pure part in src/status-report.mjs (`badge` flag, source), unit tests in test/status-report.test.mjs, e2e updated (the sentence is read from the opened popup). Commit 1.
- [x] V-U2 DONE (branch feat/viewer-st1, 2026-12-14, unit tested in test/style-assign.test.mjs; no e2e: needs a fixture phone sending the property; owner test in checklist.md). Phone icon chosen by its owner (app plan U7; contract STATUS-REPORT.md section 10, now written): read the optional `hopmap_style` (integer 0..7, anything else = no wish) and `hopmap_joined` (epoch ms) from the position properties and apply the clash rule exactly as written: order by `hopmap_joined` ascending (absent = last), ties by key; grant each wish when free; the others keep their stored/automatic style when free, else the first free one (all eight used: a style is reused). The look table grows to the phone's eight (frog, toad, tadpole, tree frog, red frog, teal toad, pink tadpole, slate tree frog; silhouette AND colour differ). Pure module src/style-assign.mjs + test/style-assign.test.mjs. Solo: the viewer sends nothing; a paired phone whose position payload carries `hopmap_style` is drawn with it, else its stored/automatic style as today. Commit 2. Owner test in checklist.md (needs a phone sending the property).

- [x] V-U3 DONE (branch feat/viewer-batch-c, 2026-12-12, test/moment.test.mjs: the phone MomentFinderTest cases, DST in Europe/Paris from Intl, ties, empty trace, wording; control, popup, point panel, refusal and the empty period driven in the running Electron app by the e2e; gap and still-period answers are unit-tested only, the e2e trace has no gap; owner test in checklist.md). Choices: the stay minimum is the viewer constant 10 min (the phone default, the viewer has no such setting); a point with `gap_reason` is a flagged gap; `replaced_timestamp` makes a still period; point numbers in the gap line are the numbers of the whole trace (V-F6), the phone prints positions in its displayed array (the same without a date range). Find a moment (app plan U8): an action in the trace panel with a standard date-time input (the browser datetime-local control, min and max set to the displayed period, no custom widget); centres the map on the point closest in time (filtered, or raw when the raw view is on) and shows its popup with number, date and time, accuracy, activity if known, and the time difference to the requested moment; if the moment falls in a gap or a still period it shows both neighbours and says nothing was recorded in between (with the reason when the phone gave it); DST days, empty trace, ties; binary search on the sorted trace; unit tests. Same wording as the phone.
  Plan (same branch): pure `src/moment.mjs` (port of the phone MomentFinder: binary search, last of equal times, earlier on equal distance, both neighbours when the silence exceeds the stay minimum (viewer constant GAP_MAX_MS = 10 min, the phone default) or the next point carries `gap_reason`, a still period (`replaced_timestamp` later than the point) answers the moment; bounds, DST rule: a time that does not exist moves ahead, a time that exists twice is the first; datetime-local value parsing), wording copied from the phone strings.xml find_moment_*, unit tests; UI = a datetime-local input with min and max = the displayed period and a Find button in the trace panel.

- [x] V-OD DONE (branch feat/viewer-od, 2026-12-13; test/days.test.mjs, status-report.test.mjs, i18n.test.mjs, calendar.test.mjs and the e2e: calendar first with the Calendar chip on, no gap row in the timeline, last-gasp sentence keeps the own phone level (14 %), see the correction below; owner tests in checklist.md). Owner decisions 2026-12-13: (a) the Days tab opens on the CALENDAR by default (list one click away); (b) no "Not recorded" rows anywhere in the Days timeline (a silent period is simply not drawn; the gap reason stays in the trace view, in find a moment and in the status sentence; the data keeps its gap flags); (c) the viewer never shows a battery level of a group member (the phone no longer sends it, app plan OD-2: ignore the field if an old phone still sends it); (d) dot size stays four steps, gap wording stays the phone's.
  Plan (branch feat/viewer-od): (a) `state.view` starts at 'calendar' in src/days-view.mjs (List / Calendar chips keep their order and focus order; back from a day returns to the view in use); e2e starts on the calendar. (b) `dayTimeline` (src/days.mjs) no longer builds gap rows (inside a stay, inside a trip, gap-only trips): a silent period is not drawn; `isGapOnly` still keeps gap-only trips out of the trips; keys `days_not_recorded*` and the gap row style removed; `days_gap_day`, `days_gap_trip` ("at least" notes), gap reasons for trace view and find a moment and the status sentence stay; data keeps its gap flags. (c) CORRECTED by the owner (solo viewer): the own paired phone battery level in the last-gasp sentence (`status.battery.pct`) is KEPT, "battery low (about 14 %)"; the viewer has no group view, so nothing else is dropped.

- [x] V-MV DONE (unit + e2e tested; owner test in checklist.md) (branch feat/viewer-mv, 2026-12-14; phone contract hopmap commit c503ef8, docs/STATUS-REPORT.md, DAYS.md, MOVEMENT-0c.md, MV4). Plan: (1) status reason `no_gps_fix` in src/status-report.mjs: reported problem, warning tone, sentence key `status_no_gps_fix` (phone wording, {since} = reasonSince, else the status time), position NOT current; the phone alone applies the priority (last_gasp, permission_missing, location_off, recording_disabled, battery_saver, no_gps_fix, no_network, upload_failing, night_quiet, still, none), so the viewer shows the one reason it receives. (2) gap reason `no_gps_fix` ('there was no GPS signal') in the trace view and find a moment (trace_gap_reason_no_gps_fix) and in gapReasonText; not in Days rows (they no longer exist). (3) movement state `unknown` (status `state` and point `movement`): 'no usable position', never drawn as walking, still or moving; any unknown state string is tolerated the same way. Unit tests + e2e fake phone step; WHATSNEW Unreleased; owner test in checklist.md.

## 1. Finish the rename and the hand-over (blocking for daily use)

- [x] **(user)** Rename the local folder `findme-viewer` → `hopmap-viewer`
  - [x] close `HopMap Viewer.exe` and the test server on :8787 first
  - [x] restart Claude Code from the new folder
  - [x] copy the agent memory (stored under the old path name) to the new project key
  - [x] fix the two desktop shortcuts (`FindMe Viewer.exe.lnk` already points to a missing exe)
- [x] **(user)** Rename the GitHub repo `vipemee/findme-viewer` → `vipemee/hopmap-viewer`
  (`package.json` `publish.repo` already says `hopmap-viewer`; GitHub redirects the old URL)
- [x] Rename `findme-viewer.bat` → `hopmap-viewer.bat` (gitignored) and update AGENTS.md
- [x] **(user)** Pair once with the new HopMap phone app (the old `FindMe/` copy and the old
  saved key are not readable; userData moved to the "HopMap Viewer" folder)
- [x] **(user)** Uninstall the old `org.findme.app` after exporting a backup (App section)

## 2. Pairing v2: edge cases not covered yet

- [x] **Auto-forget when the phone unpaired** (owner feedback, branch `feat/auto-forget-unpaired`): when the sealed keystore is gone for certain (folder listed, file not listed, direct GET answers exactly 404; never on network error / 5xx / transient 404), the viewer forgets that phone by itself through the same code path as Advanced > "Forget this phone" (key, keychain pairing, cached keystore and trace; other phones untouched), shows a neutral notice and offers pairing. `src/unpair.mjs`, `test/unpair.test.mjs`, e2e updated
- [x] Phone **unpairs** (deletes `keystore.sealed.viewer`): detect it on refresh, say
  "this phone unpaired this desktop", offer to forget the saved key (today: generic "no trace sealed")
- [x] Key no longer opens the file (phone re-paired with another desktop): same message, clear
  the saved pairing instead of retrying every 30 s
- [x] **Several phones** on one account: one key per phone (keychain format `{v:3, pairings:[…]}`, the old
  single `{v:2}` is still read), device picker shows "✔ paired / (not paired)", "Pair another phone",
  "Forget this phone" (Advanced), an unpaired phone no longer leaves the previous trace on screen. e2e covers it.
- [x] Linux `safeStorage`: when the backend is `basic_text` (no keyring) the key would be stored
  weakly; check `getSelectedStorageBackend()` and fall back to memory-only with a visible warning
- [x] Clock skew: the phone tolerates `pairing_clock_skew_ms`; show a hint if the QR is refused
  because the PC clock is off (2026-12-09: the proxy forwards the WebDAV `Date` header as `X-Dav-Date`; on QR expiry the viewer says the PC clock is N min ahead/behind when it differs by >= 1 min; e2e covers it, `0265711`)
- [x] e2e tests for the unhappy paths: key no longer opens, viewer copy deleted, tampered response,
  "Codes differ", Cancel then re-open, wrong app password (clear message, no QR), expired QR (page clock
  jumped 11 min). "Phone on another account" is not testable viewer-side: the response never appears, which
  looks like an expiry, and the expiry text already says to check the account.
- [x] `safeStorage` moved to the async API (sync one is deprecated in Electron 45; old files stay readable)
- [x] Re-check against the phone's real build (2026-12-08: first real pairing with the HopMap app OK, checked by the user) (all tests so far use the §13 vectors and a simulated
  phone): first real pairing = acceptance test, record the result here

## 3. Security hardening

- [x] Per-launch random API token (2026-12-08): `X-HopMap-Token` checked in constant time; Electron delivers it over IPC
  (never in the HTML), the web version injects it in the page. Tested: `test/http.test.js`, e2e.
- [x] PBKDF2 Web Worker: closed, NOT needed as described: WebCrypto deriveKey already runs off the main thread in Chromium. If a freeze remains it is JSON.parse + drawTraceSets: profile that instead (W1)
- [x] Wipe `paired.passphrase` string handling: JS strings can't be zeroed, keep the lifetime short
  (document the limit in a threat-model note)
- [x] Threat-model note in `docs/THREAT-MODEL.md` (what the server, another local user, a malicious page can see)
- [~] `npm audit`: runtime deps have 0 advisories (checked in CI); 12 remain in electron-builder build-time transitive deps (glob, tar, minimatch). Review: after the dependency upgrades below

## 4. Dependencies and build

- [x] Upgrade **Electron 33** to 45.6.1 (2026-12-08; unit + e2e pass; its installer needs Node >= 22.12, so the zip was downloaded by hand and its sha256 checked)
  - [x] Native WebCrypto X25519 and delete `src/x25519.mjs` (owner decision 2026-12-09, branch `feat/native-x25519`). Plan: private keys stay raw 32 random bytes from getRandomValues (so the e2e RNG pinning is unchanged), imported as pkcs8 (RFC 8410 prefix) for deriveBits; the public key is read back through a JWK export; `newSession` becomes async; an all-zero shared secret (OperationError) still maps to "low-order". Wire format is unchanged (standard X25519 on raw 32-byte keys); the RFC 7748 and §13 vector tests are the proof. No Android-side change.
    (keep the §13 test: it validates either implementation)
  - [x] re-run `npm run test:e2e` (it depends on `safeStorage` and the IPC guard)
- [x] Bump `esbuild` (0.28.2) and `electron-builder` (26.18.0)
- [~] Full `npm run dist` fails here (winCodeSign needs symlink privilege): enable Windows
  developer mode or build in CI; until then the manual `release/win-unpacked` refresh in AGENTS.md
- [~] Linux targets (AppImage only: .deb dropped by owner decision 2026-12-09): app code reviewed for Windows-only assumptions (none found: `path`, `app.getPath`,
  `safeStorage`); AppImage build is in the release workflow and an experimental `e2e-linux` CI job (xvfb +
  gnome-keyring, `continue-on-error`) will give the first Linux smoke test: NEITHER HAS RUN YET. Still needs a human
  on a real desktop: `Esc`/focus behaviour, keyring prompt
- [x] CI (.github/workflows/ci.yml, not yet run on GitHub): build the bundle, run `test:unit`, `test:e2e`, and fail if `public/bundle.js` differs
  from the source (or stop committing it) (W2)
- [~] Release assets: names `HopMap-Viewer-${version}-${os}-${arch}.${ext}`, tag-triggered draft-release workflow
  (`.github/workflows/release.yml`, NOT yet run), no auto-update by design (privacy: no network call of its own).
  Open: macOS dmg is not built (nobody to test),
  code signing: DEFERRED by owner decision 2026-12-09 (Windows SmartScreen will warn on an unsigned installer)
- [x] `.gitattributes` (`* text=auto eol=lf`) to stop the LF/CRLF warnings on every commit
- [x] Node: system Node is v15; document one supported way to run tests (currently Electron's Node via
  `ELECTRON_RUN_AS_NODE=1`)

## 5. Features and UX

- [x] Map loading indicator (tiles + decryption) (W3)
- [x] Timeline controls: fit-to-trace button + date-range filter (From/To, 1 h, 24 h, All) (W3)
- [x] Per-motion-mode segment colours: opt-in "Colour hops by motion" toggle + legend (walking / vehicle / stopped, from the points' `movement` stamp, same inheritance rule as the phase analysis); off by default so a phone stays one colour. Applies to the selected phone and imports; other phones keep their colour. e2e covers it.
- [x] Show how stale the copy is more visibly (e.g. orange badge when `exportedAt` is older than
  2× the phone's re-seal interval)
- [x] Phase analysis: phase-to-phase median accuracy vs category correlation (2026-12-09: the motion-type table gains "median accuracy (all points; phase range)"; `src/phase-accuracy.mjs`, `test/phase-accuracy.test.mjs`)
- [ ] Profile the freeze on open (JSON.parse + drawTraceSets), separate from PBKDF2; no work planned
- [ ] Groups: today only the paired phone's own trace is shown; viewer support for
  `HopMap/<groupId>/` (members, colours, icons) depends on the app's A4-1 and A0-5
- [~] Accessibility pass: done: button fills under white text darkened to 5.3:1 (`--btn`), store folders and
  phase rows reachable by keyboard (Tab/Enter/Space, `role=button`); automated WCAG AA contrast audit
  (`test/contrast-audit.cjs`, run in the e2e at the QR step and in the two-phone view; also run by hand on
  the empty, import and Phases views): it found and fixed hint text on white, the Follow button, muted text,
  code chips, walking/stopped colours, tree metadata. Open: screen-reader test of the pairing modal and of the
  map points (needs a human with a screen reader; Leaflet markers are not keyboard-reachable, ← → stepping
  covers the trace)
- [~] Message language: UI is English only. i18n scaffold done on branch `feat/i18n-scaffold` (owner decision 2026-12-09): `src/i18n/` (en catalogue, `t()`, `registerLocale`, `pickLocale`, `applyStatic` for `data-i18n`), the pairing messages migrated as a first batch, `test/i18n.test.mjs`. No wire/contract change. Open: migrate the remaining strings of `src/main.js` and `public/index.html` progressively; write `fr.mjs` when the app ships `values-fr` (A4-9)

## 6. Cross-repo dependencies (owned by the Android app agent)

- [ ] A0-9 `hist/` format change (per-hour batches): needs a viewer reader if the viewer ever reads
  `hist/` itself (it does not today, it uses the sealed copy)
- [x] A1-11 Nextcloud versions/trash keep old copies of `keystore.sealed.viewer`: the viewer
  doc should say so (an old copy stays decryptable with its old key): already in `docs/THREAT-MODEL.md` "Old copies"
- [ ] App-side motion validation (`MovementStateMachine`), counterpart of the viewer's
  `motionVerdict()`
- [ ] Ticking the A1-1 line in the App section: the viewer side is done (this repo, `47aa047`)

## 7. Documentation

- [x] README screenshots: first run, two phones, and the pairing steps (`E2E_SHOT_DIR=<folder> npm run test:e2e` regenerates the modal ones)
- [x] `docs/ADR-0001-sealed-copy.md`, ADR: why the viewer receives a sealed copy instead of joining the MLS group
- [x] Explain in the README that the app is server-free and relies on the user's Murena
  workspace (open "later" item shared with the app)
- [ ] Keep AGENTS.md in sync after each item above (it is gitignored: it is local guidance only)

## Done (reference)

- [x] Several phones on the map at once (2026-12-08): a "Phones" list (sidebar) with an eye to show/hide each phone
  and click-to-select; the selected phone keeps the full detail (← → stepping, raw/filtered, phases), the others
  are extra layers (filtered trace, honouring the date range). Each phone has its own animal AND colour
  (frog green, toad amber, tadpole blue, tree frog purple; `DEVICE_STYLES` in `src/main.js`), assigned by the
  phone's rank among the paired folders. "Fit" covers every visible phone. e2e covers it
  (`E2E_SHOT=<png> npm run test:e2e` also saves a screenshot of the two-phone view).
  Open: overlays show only the filtered trace (no raw/phases for non-selected phones); the look follows the
  sorted order, so pairing a new phone can change an existing phone's animal (persist the choice if it matters).

- [x] "Pond" redesign after `hopmap/HOPMAP-ICON-CONCEPT.html` (2026-12-08): design tokens in `public/style.css`
  (frog green / lily-pad / water blue), new icon (`electron/icon.svg` → `icon.png`, `icon.ico`, `public/icon.*`,
  stamped on the exe with rcedit by `scripts/refresh-win-unpacked.sh`), dashed hop arcs + fading lily pads +
  frog marker on the latest point, hopping frog in the replay, empty-state card with a "Pair" call to action,
  top bar (tabs + device title) that no longer overlaps, floating map controls, calmer status pill.
  Open: group-member frog colours (`frogIcon(fill, stroke)` is ready), arcs computed in a worker (fine up to
  ~5000 points), dark map style, French UI.

- [x] Pairing v2 viewer side, §13 vectors, RFC 7748, e2e in Electron (`47aa047`)
- [x] HopMap rename in code, docs, app id, product name, launcher target (`47aa047`)
- [x] W0-1 Close button, W0-2 spinner forever, W0-3 relaunch, W0-4 security (`12d289d`, `47aa047`)
- [x] W1 robustness (proxy 404 pass-through, path encoding, parallel PROPFIND), W2 cleanup, W3 UX
- [x] Stale `release/win-unpacked/resources/app.asar` removed (it shadowed every refresh since Dec 6)
- [x] FindMe `docs/` checklists ticked (uncommitted in that repo)


## Imported from the personal TODO file (2026-12-09)

Source: `FindMe TODO.md` (imported items were removed from it; backup in `C:\data\vincent\github\FindMe-TODO.backup-2026-12-09.md`). Items marked `[~]` carry their progress notes; some overlap items of the sections above (same A*/W* ids): merge when working on them.

- [x] Analyse the phase to phase median accuracy to see if there is a correlation between category or phase and accuracy (see section 5)
- [x] W1 PBKDF2 (600k) in a Web Worker: closed as not needed (owner decision 2026-12-09: WebCrypto deriveKey already runs off the main thread; see section 3). Original note: still on the UI thread (~1 s freeze per open; opens are now cached by mtime)
- [x] W1 upgrade Electron 33 (EOL) to a supported major (done: 45.6.1, esbuild and electron-builder bumped; see section 4). Native X25519 stays deferred
- [x] W2 public/bundle.js is committed build output: CI check exists (`git diff --exit-code -- public/bundle.js` in .github/workflows/ci.yml, job `unit`)
- [x] W3: map loading indicator, fit-to-trace, date-range filter and per-mode segment colours all done (section 5)
- [~] viewer open (see WORKPLAN.md in the repo): Linux build/smoke test, native X25519 (branch feat/native-x25519), raw/phases for non-selected phones, group traces (needs A4-1 / A0-5)
- [x] show `last_fix_ts` ("position measured <time>") in the viewer, like the phone map does (`e776c42`)

## CI fixes (2026-12-09)

- [x] e2e "contrast (two phones view)" failed in CI: the audit flagged a Leaflet tooltip at computed opacity 0.00 (invisible, ratio 1.00). Audit now skips fully transparent (effective opacity < 0.01) elements; 4.5 threshold unchanged for visible ones (`test/contrast-audit.cjs`)

## 6. Shared contract: last_fix_ts ("position measured"), hopmap checklist r3

- [x] Parse properties.last_fix_ts (hopmap PositionPolicy.PROP_LAST_FIX_TS, dev23). Contract check: the phone writes an ISO-8601 UTC string (displayTimestamp(p), same format as replaced_timestamp), NOT epoch ms; viewer accepts ISO text and epoch ms, tolerates absence (older phones).
- [x] Marker popups show last seen AND position measured (when present)
- [x] Unit test test/last-fix.test.mjs (in npm test / test:unit)
