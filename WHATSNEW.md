# HopMap Viewer — What's new

Per-release novelties, by category. Newest first.

## Not released yet

### New features

- The group on the viewer: once the app can send it (not yet; it will be off by default), the last position of each member of the group shown on your phone appears on the map, with the same animal as on the phone, on a white disc with the name below. The popup says how old the position is and what the member's phone reported; a late or unsure position is dimmed, with a "!". A Group section in the right panel lists the members: an eye to hide one, a click to centre the map, and a line when your phone has sent nothing for more than 45 minutes. With two paired phones in the same group, each member is shown once and your phones are not repeated as members. It also works for a phone that shares only its last position. Current positions only: no history, nothing saved on the computer, nothing in the exports

## 0.1.0-beta10 (vs 0.1.0-beta9)

### New features

- Sign in to Murena with your browser: the first step of the pairing opens Murena's own page, you agree there, and the viewer gets an app password of its own. No more app password to make and copy. "Forget saved account" and Disconnect also delete that password on Murena; when Murena cannot be reached, the viewer says so. Typing an app password is still possible, and an account saved by an earlier version keeps working

### Fixes

- When Murena's list of files comes back damaged or cut off, a message says so and everything stays as it was. Before, phones could show as "No longer on the server" until the next refresh; the same when one phone's folder was deleted at the moment of the refresh
- Texts of a trace or of an imported file are always shown as text. Before, a specially made file could put links or fake buttons in the small label of a point on the map (scripts were blocked already)
- Pairing started again right after Cancel could show a QR code although the viewer had just signed out

### Improvements

- A big trace opens without freezing the window: about 25,000 points took 16 seconds, now less than one (measured on a made-up trace). The GeoJSON text is written only when its section is opened
- The program is harder to misuse by other software on the computer: it only starts its own, unchanged files, and no longer obeys the developer switches of Electron. Electron (with its Chromium) is 45.8.3, and each change is now checked against known security problems of Electron
- The viewer reads the new seal of the phone's files (version 2, `docs/SEAL-V2.md`), next to the present one. It opens faster, each file is bound to its name and its phone, and an older copy sent back by the server is refused: the last good content stays on screen and a line says so, also after a restart. A refused "unpaired" file never makes the viewer forget a phone. The phone starts writing version 2 once this viewer has asked it for its position at least once; there is nothing to set. Older viewers cannot read version 2
- A phone set to share only its last position (a coming choice in the app) is shown as such: "This phone shares only its last position.", its position on the map, no history, day summaries or parking, and no error about them. The pairing stays. A trace left on the server from before is shown with its date, never as the current position
- Internal: the source of the page is split into modules of one subject each, and the reading of the phones' files has its own tests
- Internal: the code that the viewer shares with LilyPad Notes Desktop (WebDAV client, window, key storage, pairing, QR code) now comes from one library, pond-desktop. Nothing changes in use: the pairing, the Murena sign-in and the recent imports of an earlier version are kept

## 0.1.0-beta9 (vs 0.1.0-beta8)

### Improvements

- One activity "Vehicle" ("En véhicule") replaces Vehicle, Car and Other vehicle, as on the phone: in the Days list and trip cards, the statistics (their time, distance and trips are added), the calendar, the colours (the former "Other vehicle" turns from grey to orange) and the GPX names. Days recorded before are read the same way; train, bus and tram are unchanged

## 0.1.0-beta8 (vs 0.1.0-beta7)

### Fixes

- The pairing instructions (English and French) pointed to the phone's Settings, where pairing no longer is. They now say: HopMap menu, Associated device, "Pair a desktop app...". The text shown after pairing no longer names a re-seal interval setting that the phone does not have, and the backup import hint names the phone's "Export diagnostic backup" button

### Improvements

- The README now has a short Install section (which file to download, pre-releases, unsigned Windows installer, AppImage), no longer claims a macOS build, and gives the current place of pairing on the phone (menu, Associated device). Future releases with an empty description get a short install note

### New features

- The viewer now speaks French when the computer (desktop app) or the browser (web version) is set to French, and English otherwise. There is no setting. Dates, times and numbers follow the language; exported files (GeoJSON, GPX) are unchanged

## 0.1.0-beta7 (vs 0.1.0-beta6)

### Fixes

- The Phones list now reflects the server (V-I5). Before, it was built from the pairings saved on this computer, so phones whose folder had been deleted on the server still showed as "paired" (each with a remembered name, which looked like several copies of the same phone), and a folder showed "✔ paired" even when it held no viewer copy. Now the list is built from the phone folders that exist: "paired" needs a saved pairing and a readable viewer copy. A folder with no pairing (or no viewer copy) reads "not paired" with a Pair button. A saved pairing whose folder is gone appears once as "No longer on the server" with a Forget button (nothing is forgotten silently). The viewer no longer stays selected on a folder that is gone. New in Advanced: a "Phones" diagnostic with one line per phone (short folder id, state, pairing, copy listed / readable, where the name comes from) that you can copy instead of sending a screenshot

- Hiding a phone no longer leaves "the other" trace on the map (owner report "some mix in traces"). When you picked another phone, the previous phone's line, marker, parking flags and fresh-position marker stayed on the map, still drawn as the "selected" trace, until the new phone's copy had opened (up to 30 s), so the eye of one phone hid the wrong layers. Now the previous phone leaves the selected slot at once and comes back as an ordinary overlay that its own eye hides; the new phone is no longer drawn twice while it opens. The eye of the selected phone also hides or shows its parking flags, its fresh watch position and the replay marker immediately (before: only at the next redraw or after up to 5 s)

- After "Delete all my trace" on the phone the viewer no longer keeps showing the old points (V-I1c). When the phone removes its copy from the server (and a direct check confirms it), the map and the phone's caches are emptied, the pairing is kept, and the status line says "The phone removed its copy of the trace from the server ... nothing is shown"; the trace returns when the phone uploads a new copy. A copy that is only briefly unreachable still leaves the last trace on screen. An empty copy (the newer phones write one) always shows an empty trace. A replaced copy is also no longer mistaken for the cached one when both carry the same time stamp to the second
- A phone is never shown by its folder id any more (V-I1b). When the phone sends no name (phone builds before dev14 write none into the viewer copy or the status; from dev14 the phone sends `deviceName` in the copy, the deltas and the status, and the viewer shows it from the newest file; see `docs/DEVICE-NAME-PROPOSAL.md`), the viewer shows "Phone (id ab12)" instead of the long folder path, in the Phones list, the folder picker, the title and the messages ("... is a phone this desktop is not paired with", "Cannot read the trace of ...")
- New: you can name a phone yourself. A pencil on each phone of the Phones list, and "Rename" next to the folder picker, ask for a name (kept on this computer only, per phone folder, never uploaded); it wins over any name the phone sends; an empty name goes back to the automatic one
- The map no longer jumps when the trace refreshes (V-U4 / U9-5): it is fitted to the trace once, when you open it, change the date range or press fit; a new point or a refresh never refits or recentres it, whether or not you moved the map. The live view still follows the latest position, and the follow button recentres on request
- A phone whose last message was "shutting down" or "battery low" but that kept recording is no longer shown as shut down (CR-X4, branch feat/viewer-cr-x): when the status carries a fix (`lastFixAt`) newer than the start of the last-gasp reason, the viewer treats that message as stale and shows the normal sentence (still / moving / no news since)
- When a phone's copy has no `baseId` while a `viewer-delta/` folder holds delta files, the status line says "N delta file(s) ignored: this copy has no baseId, so it is updated daily only" instead of silently showing an older trace (CR-X1 diagnostic line)
- Security (CR-S1): the local proxy now reaches only the `HopMap/` folder of the Murena account (reads under `HopMap/`; writes only the position request `watch.req` and the deletion of a pairing response), with traversal and encoded paths refused. The web version (`npm start`) no longer writes its access key into the page: it prints a link `http://127.0.0.1:8787/#k=...` to open, so another user of the same computer cannot use your Murena session. The desktop app is unchanged for the user. `test/http.test.js` starts its own servers and runs with the unit tests
- Days and Stats no longer go empty after switching to another phone and back (CR-B1): months still in memory are listed again instead of being skipped until a month file changed on the server
- A Murena answer cut in the middle no longer freezes the viewer (CR-B2): the local server ends such a request with an error at once, and every call of the page to the local server gives up after 60 s. The pairing QR step can now say "expired" and the status box recovers instead of staying stuck
- Unpair and "Delete all my trace" are no longer confused (CR-X1, owner decision 3A, phone contract UPLOAD-LAYOUT 5.1): the viewer forgets a phone only when the phone left an unpair marker (viewer-unpaired.sealed) that opens with this desktop's key; a marker from an earlier pairing is ignored. A missing viewer copy no longer removes the key (it says the copy is missing and keeps the last trace); an empty copy (the phone deleted its trace but stays paired) shows an empty trace. Phones up to 0.1.0-beta36 unpair without a marker: use Advanced > Forget this phone
- Forget this phone and Forget saved account now remove every decrypted piece of that phone from memory (CR-B4): deltas, day summaries, parking and the last status answer, not only the main copy; nothing is reused after a new pairing
- Disconnect and Forget saved account end an open position request before logging out (CR-B5): the phone no longer keeps its frequent updates for up to 10 minutes
- "Show non-GPS / coarse points" now applies to every phone on the map at once, not only the selected one (CR-B7)
- The replay bar no longer stays on screen with a dead Play button after leaving a GeoJSON import (CR-B8)
- The To field of the date range keeps the whole chosen minute: To = 14:30 now includes a point at 14:30:20 (CR-B10)
- Cancel while the pairing QR code is being prepared no longer leaves a hidden poller running behind the closed window (CR-B11)
- Very large traces (above about 100,000 points) no longer break the 1 h / 24 h range buttons and the fresh-position marker, and the 5 s status check no longer re-reads every point time (CR-B13)
- Network trouble is no longer mistaken for a broken file (CR-B6): a failed download (also "Failed to fetch" after the web server restarted) is retried at the next refresh instead of being reported as "the saved key no longer opens this phone's trace" until the file changes; an empty or incomplete copy on the server gets its own message; a damaged delta file is read again when the phone replaces it
- No more duplicate work when opening a big trace (CR-B3): the 30 s refresh no longer starts a second download and key derivation of the same files while the first one is still running (the first open after a new base takes about 30 s)
- One malformed point no longer breaks a whole GeoJSON import (CR-B9): points without two valid coordinates are skipped and the status line says how many
- Long hops no longer vanish when zoomed in on a big trace (CR-B12): a hop that crosses the screen with both ends outside (a train, a long interval) is drawn

### Improvements

- Checked against the phone's own sample (dev15, PHASES.md section 12): the label group, the live last phase, the empty base after Delete all my trace and the month file records are read as written. When the phone's day view merged two trips, a phase's numbers are matched by time overlap and marked "for the whole merged trip"; a damaged record is skipped, never a crash. The viewer counts the points of a phase itself (the phone writes no point_count).

- Internal clean-up after the phases change (V-C10): leftover styles of the old motion check and the old median table are removed and the program is a little smaller.

- Documentation now says the phone supplies phases and activities and the viewer only reads them (V-C9): README, the hint in the left panel, and the developer rules.

- The viewer no longer decides what a stay or a gap is (V-C7). No more "here from .. to .." markers worked out from positions, and no more gaps found by a 10-minute, speed or same-place rule: the line is cut only where the phone flagged a hole (gap_reason), and the hover text gives the phone's reason and movement hint, with no distance or average speed. The GPX export cuts at the same flagged holes. "Find a moment" now says the phone's activity label (walking, running, cycling, in a vehicle, at rest, parked).

- The "median accuracy per motion type" table is gone from the Phases tab (V-C6): it was an analysis the viewer made itself over phases it had built itself. The accuracy of each point is still shown in the point details and in a phase's points table.

- An older trace now says what it lacks (V-C5). When a trace was recorded by a phone version without phases, the Phases tab and the right dock show one line, "This trace has no phases from the app (recorded by an older version)", the colour-by-activity button is hidden, and the point popup has no activity line. The viewer no longer works phases out itself for such a trace, also for imported backups and GeoJSON.

- "Colour hops by motion" became "Colour hops by activity" (V-C4). Each hop takes the colour of the activity the phone recorded for it (walk, run, bike, vehicle, rest, parking); nothing is carried over from the previous point and the old movement word (stopped, walking, vehicle) is no longer used. The button and its legend only appear when the trace has labels from the phone.

- The Phases tab shows the phases the phone supplies, nothing more (V-C3). Each card is a run of points with the same phase id, with the phone's activity, confidence and "refined" mark, the first and last time and the number of points; with day summaries on, the phone's distance and moving time are added. The viewer no longer groups points by motion, inherits a type from the previous point, or computes speeds, distances and medians. Clicking a phase still isolates it on the map.

- The viewer no longer judges the phone's motion labels (V-C2). The "motion check" line in the point popup, the verdict counts in the phase cards, the motion-check column of a phase's point table and the use of the backup's speed thresholds are gone: the viewer shows what the phone says and does not second-guess it.

- Lighter refresh (CR-I1): every 30 s the viewer now lists only the folders it reads (the phone folders, `viewer-delta/` and `days/`) instead of the whole `HopMap/` tree; the phone history `hist/` (up to 30 day folders of 288 files), `pos/` and `pairing/` are shown in the folder tree as "not listed". About 30 fewer requests and several MB less XML per refresh with the phone history layout 2
- The Windows launcher `hopmap-viewer.bat` only starts the desktop app (owner decision C, 2026-12-18): it no longer falls back to the web version on `http://127.0.0.1:8787/`, which cannot connect without the link printed by `npm start` since CR-S1; when the desktop app is missing or does not start it says so. The web version stays for developers (`npm start`, then the printed `#k=` link)

### New features

## 0.1.0-beta6 (works with phone app 0.1.0-beta35)

### Fixes

- The committed `public/bundle.js` is rebuilt from the sources (CI checks it), and the Linux e2e job builds it first. The end-to-end test prints the state of the status popup when it times out
- A phone connected through the Murena workspace is shown by its name, not its folder id (V-I1). The phone picker listed the raw folder path, and a phone not opened yet took the title of the previous one. Now the name comes from the trace envelope, else from the status file, else from the name remembered on this computer for that folder (a phone model, no location data), and the id only when nothing is known

### Improvements

- The status sentence no longer contradicts itself (V-I4; phone contract STATUS-REPORT.md sections 2 and 11): with a phone that sends its last position check (`lastCheckTs`, `lastCheckSrc` gps / coarse / none; the snake_case spelling is read too) the popup says "Here, still since 19:53 (last seen 20:09, last check 20:26, GPS)."; a coarse check says "approximate, not GPS" and is never called GPS. "Last seen" is the last accepted fix of the trace. A phone without these fields says "status sent 20:26" (the time the status was written, no longer called "checked"). The "Here" / "Probably here" rules, the warning badge and the popup-only display are unchanged
- Trips split at long data holes (phone D-SPLIT, 2026-12-15): the Days list, calendar, timeline and statistics already handle the new shape (more and shorter trips, a gap-only trip for the hole that is never drawn); a test covers it, no change of display

### New features

- Trace or live view (V-I2): a pin button on the map switches the selected phone between its whole trace and only its last position (the frog with its accuracy circle, the map stays on it). The choice is remembered for each phone on this computer, and every phone in the Phones list follows its own choice. Backup imports always show the trace
- Parking flags in the trace view (V-I3): besides the latest parking, a flag is drawn for the parking of each earlier day of the shown trace (the phone sends only the time of those, so the flag sits on the trace point of that time). Flags closer than 30 m to each other become one flag with a count, whose popup lists the times ("Parked here 3 times: 08:42, 12:10, 18:05"). The distance is a setting in the right panel (0 = never group). The live view shows only the latest parking
- A point's popup shows where its position came from and the same number as the phone (V-I5; phone contracts PS1 `src` and EX1 `row`): "source: own fresh fix / own continuous GNSS fix / borrowed from another app", and the number is the row the phone stored (the one in the export) when the point carries it, else the rank by time as before. Old data shows no source line and keeps its numbers

## 0.1.0-beta5 (works with phone app 0.1.0-beta34)

### Improvements

- Phone status only on touch (V-ST1, owner decisions 2026-12-14): the permanent status line in the right panel is gone. The sentence now appears only in the popup of the phone's marker on the map, and a small amber "!" badge on the marker (with a text for screen readers and a tooltip, "Warning: ...") shows without touching when the phone reported a problem (no network, no GPS signal, uploads failing, location off, permission missing, recording off, battery saver, last message before silence) or when its status is late. A normal status shows nothing. New wording: "Here, still since 02:10 (checked 09:40, GPS)." while the check is on time (the source, GPS, network or fused, comes from the phone and is left out when unknown), "Probably here, still since 02:10; last check 09:40." when the check is late, "Here, still since 02:10 (night mode, checked 09:40)." at night. The marker is still dimmed when the position is not necessarily current. The "Request position now" button and its lines are unchanged.
- Phone look chosen by its owner (V-U2): the viewer knows the phone's eight looks (frog, toad, tadpole, tree frog, red frog, teal toad, pink tadpole, slate tree frog; shape and colour both differ) and reads the optional `hopmap_style` and `hopmap_joined` of a position. A phone that asks for a look gets it unless a phone that joined earlier already has it; the others keep their own look, or take the first free one. Without these properties nothing changes.

## 0.1.0-beta4 (works with phone app 0.1.0-beta33) (V-MV, works with phone app after MV4)

### Improvements

- No GPS signal (V-MV): when the phone says it only gets coarse positions, the status line reads "No GPS signal since 14:20: the phone only gets coarse positions, so the movement is unknown. Positions are kept when it finds the signal again." in the warning tone, and the position on the map is shown as "not necessarily current". A gap in the trace caused by this says "there was no GPS signal" (trace view and Find a moment). A movement state "unknown" from the phone is shown as no usable position, never as walking, still or moving; unknown values from a newer phone are tolerated.

## 0.1.0-beta3 (works with phone app 0.1.0-beta32)

### Improvements

- Owner decisions of 2026-12-13 (V-OD): the Days tab now opens on the calendar (the list is one click away on the List / Calendar switch). The day timeline no longer draws "Not recorded" rows: a silent period is simply not drawn (the reason is still told in the trace view, in Find a moment and in the status sentence; the data keeps its gap flags, and a day or trip with a gap still says "at least"). The phone's own battery percentage in the "battery low" last message is kept (this viewer is solo and never shows a group member's battery)
- Waiting indicators (V-D7): any action that lasts more than about 0.4 s shows one plain line at the top of the window saying what is happening, with no animation, and removes it when done: "Opening the phone copy... (the first time this can take about 30 seconds)" (with "n of m updates read" when the phone sent several), "Loading the day summaries...", "Building the GPX file...", "Drawing the trace (N points)...", "Reading your workspace...", "Forgetting this phone...", "Reading the file...", and while pairing completes. A quick action never flashes the line. A failure leaves a plain error line in the status box instead. Big traces (5 000 points or more) and big GPX files (20 000 points or more) show their line before the page gets busy
- Find a moment (V-U3): in the right panel, a standard date and time control limited to the displayed period and a Find button. The map goes to the recorded point closest in time (the filtered trace, or the raw one when Raw is on) and opens a popup with its number, date and time, accuracy, what the phone was doing, and how far it is from what you asked ("The closest point is 3 min after what you asked"). If the moment falls in a silence (longer than 10 minutes, or marked by the phone with a reason) it shows both neighbours, says "Nothing was recorded between 08:10 (point 2) and 12:00 (point 3)" with the reason when the phone gave one; inside a still period it says "The phone stayed here from 09:00 to 11:00, so nothing is missing". A moment outside the period is refused with the allowed times, an empty period disables the control. Same words and rules as the phone; daylight saving days are handled (a time that does not exist moves ahead, a repeated time is the first)
- Calendar in the Days tab (V-U1): a List / Calendar switch; the calendar shows a month with one coloured dot per activity per recorded day, in a fixed place per activity (walk, run, bike on the top row, car, public transport, other below) and a size that steps with the time spent (under 15 min, up to 1 h, up to 3 h, more). A hollow ring is a recorded day without a trip; a day without a mark has nothing recorded; days before the first summary or after today are greyed. Each day has a text for screen readers and a tooltip ("Mon 7 Dec: Walk 10 min"), the arrow keys move over the recorded days, a click shows a small day card (distance, time in transit, steps, the activities with their times), a second click (or the button) opens the timeline. Legend under the grid
- The same activity colours as the phone (V-U0, hopmap docs/DAYS.md item 33): six colour-blind-safe families (walk, run, bike, car, public transport, other; Okabe-Ito based) on the Days list (a coloured dot and the name and time of each activity of the day), the timeline rows and trip card, and the Stats bars. A colour is never alone: the activity name is always next to it. The colours are checked in the tests against the viewer's own backgrounds (at least 3:1 contrast) and stay apart for protanopia, deuteranopia and tritanopia
- A trip that the phone shows as several trips of the same activity merged into one (the phone's optional `parts` field) says "3 trips of the same activity shown as one" on its card. The viewer still shows trips exactly as received: it never merges or splits them, and ignores a `parts` value it does not understand

## 0.1.0-beta2 (works with phone app 0.1.0-beta31)

### Improvements

- The status sentence knows the phone's new reason "uploads are failing" (V-F9, branch feat/viewer-upload-failing): "Uploads have been failing since 08:45; positions are kept on the phone and sent when it works again", with a variant when a history file on the server is damaged (the phone repairs it) and one when the server refused the uploads. Warning colour, the shown position is dimmed as "Last known position (not necessarily current)", and it never says "no network". An unknown detail from a newer phone gets the plain sentence; a phone that does not send this reason is unaffected. The viewer never downloads the history folder, so damaged-file leftovers (`hist/<day>.corrupt-*.bin`) and the new per-batch layout (`hist/<day>/<HHMM>-<n>.bin`) change nothing for it

### New features

- Days, Stats and parking (V-D1 to V-D6, branch feat/viewer-days; contract hopmap docs/DAYS.md v1). Two new tabs next to Phases. Days: one row per day, newest first ("Today", "Mon 9 Dec"), with distance, time in transit and steps (never "0 steps"; "at least" on days with a gap; a still day reads "Place 1, all day"); click a day for its timeline (Place 1, Place 2, trips with their activity, muted "Not recorded 11:00-13:00 - location was switched off" rows); click a trip for its card (distance, time, mean speed, then typical / fast / slow speed; whether the activity was guessed or chosen on the phone, read-only) with "Show on map" and "Export GPX"; a stay or gap row shows that period on the map. Stats: Week / Month / All ("Last N days"), time and distance per activity with a plain bar, a click gives trips, mean, typical, fast and slow speed from the merged 1 km/h histograms; never a maximum speed. Parking: a parking sign on the map, popup "Parked at 08:42 - 350 m from the phone position"; nothing when the phone does not send it. The phone sends days and the parking position only when two separate switches are on (both off by default): otherwise both screens say "This phone does not send day summaries". Place names stay on the phone (the viewer shows Place N)
- GPX export (V-D2): a trip, a day, or the shown date range (button in the right panel, works without day summaries): GPX 1.1, one segment per continuous part (a gap starts a new segment), UTC times, track named like "Walk 2026-12-11 08:42". Nothing is sent anywhere

## 0.1.0-beta1 (first tagged release; works with phone app 0.1.0-beta30)

### New features

- A sentence under the position says why it is not updated (V-F9), from the status the phone announces (`status.sealed`, read with a conditional request): "Probably here: still since 02:10. Checked 09:40, next news expected by 10:32" (announced quiet period), "No news since 09:40 (expected every ~30 min). Last known: still at this place since 02:10" or "... Do not assume this is the current position" (the phone missed its promise: it is only known to be silent), and the problems the phone reports itself: location switched off, no location permission, recording off, battery saver, no network, last message with battery low or shutdown (in a warning colour). The three cases are distinct and an overdue or problem phone's marker is dimmed and called "Last known position (not necessarily current)". A phone that sends no status (older version) shows "Last seen 09:00. (This phone does not announce its status.)", never "phone dead", and keeps the old stale-copy warning; with a status the old warning is not repeated. Wording is a proposal (owner decision pending); texts are in `src/i18n/en.mjs` (keys `status_*`, `watch_*`)

- Request position now (V-F7): for a paired phone, the right panel has a button "Request position now". It writes a small sealed file `watch.req` next to the phone's data (HKDF-SHA256 + AES-256-GCM from the pairing key, nothing in clear), asks for 10 minutes of frequent updates, renews it about every 5 minutes while you keep it on, and deletes it when you stop, change phone or close the window. It says "Request sent at 14:03; the phone checks at the latest every 5 min. Asked the phone for frequent updates; the first answer can take a few minutes", then "Answered at 14:06", or "No answer after 10 min" (then it stops asking by itself), "refuses watch requests", "limits how long it can be watched". The fresh position the phone answers with is drawn as its own marker until the trace has something newer. The viewer never writes the request more than once a minute, stops after 30 minutes of one session, and reads the phone's `status.sealed` answer with a conditional request (If-None-Match, a 304 costs a few hundred bytes), every 30 s while a request is open and every minute otherwise. Needs the matching phone build; an older phone simply never answers

### Fixes

- Long stays are one marker, not a pile of pads (V-F5): when consecutive points stay within max(accuracy, 30 m) of each other for at least 20 minutes (and with no hole of more than 3 h; the phone records only every 15 to 30 min while stopped, so a same-place pause in the data does not break a stay), the map draws a single larger marker with "here from 02:10 to 06:40 (4 h 30 min)" on hover; its popup also gives the number of points and their #numbers. The dotted line no longer scribbles inside the stay. Point numbers are unchanged
- A hole in the data between two points at the same place (within max(accuracy, 100 m)) is no longer drawn as a grey gap line unless it lasts more than 12 h; gaps need real displacement (V-F1 relaxed)
- Gaps say how you moved (V-F10): when the phone stored `gap_movement` (vehicle or walking) on the point after a hole, the grey gap line reads "No data for 13 min, vehicle, about 60 km/h average (13.0 km between #811 and #812)", the average speed being computed from distance and time; without the field the plain text stays

- The viewer opens traces from the new phone build, which no longer uploads its raw measurements (V-F8): before, the sealed copy was refused ("Unknown sealed content (no trace)"). The Raw button now says "Raw measurements stay on the phone" and the status line "raw stays on the phone". Old copies with raw still work
- An old viewer copy is no longer reported as a stale phone too early (V-F8): the phone uploads at most once per slot and not at all when nothing is new. The warning appears after 6 h (26 h when the copy is a daily base without deltas), never before 30 minutes, and says the phone "may simply be idle or offline"

- No more straight line through a hole in the data (V-F1): when two consecutive points are more than 10 minutes apart, or the speed between them is implausible (above 55 m/s over more than 200 m), they are not joined by a hop; a grey long-dash line is drawn instead and its hover text says "No data for 20 min (13.2 km between #812 and #813)"
- Points are drawn and numbered in time order, so out-of-order points no longer zigzag (V-F2)
- Points the phone did not measure with GPS (provider network or fused) and coarse points (accuracy above 100 m) are hidden by default (V-F3); the new button "Show non-GPS / coarse points" draws them as grey hollow dashed pads. The "current position" is the latest usable point: a newer but worse fix is never promoted, and its popup says so (F8-4)
- Point numbers (#N) now appear on the map tooltips, in the current-position popup, in the point details and in the status line: 1-based, by time, the same as the phone; they stay those of the whole trace when a date range or the hidden points reduce what is drawn (V-F6)
- CI e2e contrast audit no longer flags invisible (opacity 0) Leaflet tooltips; threshold unchanged for visible text (test only)

### Improvements

- Small updates from the phone (V-F8): the viewer reads the base copy plus the `viewer-delta/<baseId>-<seq>.sealed` files, ignores deltas of another base, merges by point time, downloads each delta once and tolerates missing or late ones. Works the same when the phone setting is off (no deltas) or on. The viewer still does not read `hist/`

- Big traces stay fast (V-F4): above 1,500 points the line is simplified (about 10 m) when zoomed out and shows every point from zoom 16, and only the points of the visible area are drawn (at most 1,500 pads at once). Synthetic 30 days (25,000 points), hidden Electron window: showing the trace took about 1.2 s and 25,000 map elements before, now about 1 ms plus a 70 to 125 ms redraw after each pan or zoom with about 1,500 elements. Benchmark: `scripts/bench-trace.cjs`
- When the phone unpairs this desktop, the viewer now forgets that phone by itself (its key, cached trace and pairing record; other phones are untouched) and shows "This phone unpaired this desktop; its data was removed. Pair again with the link button". Only when the unpair is certain (the sealed file is gone and a direct request answers 404), never on a network error or a transient failure. Advanced > "Forget this phone" still works

- Pairing uses the browser's native X25519 (WebCrypto); the hand-written `src/x25519.mjs` is gone. Same wire format: the RFC 7748 and PAIRING-V2 section 13 vector tests pass unchanged, and the e2e pairing passes
- Phase analysis: the motion-type table adds the median accuracy over all points of each type and the min-max range between its phases
- Linux release: AppImage only (the .deb target is dropped)
- When the pairing QR expires and this PC's clock differs from the server's by a minute or more, the message now says so (the phone refuses a code with a wrong time); the local proxy forwards the WebDAV `Date` header as `X-Dav-Date`
- Marker details show "last seen" and "position measured" (heartbeat last_fix_ts, hopmap dev23+); older phones without the field show last seen only

### New features

- i18n scaffold (message catalogue `src/i18n/en.mjs`, loader, locale negotiation from the browser languages); the UI stays English, no translation shipped yet
- Process aligned with the HopMap app: `WORKPLAN.md`, `WHATSNEW.md`, `checklist.md` (no product change).
