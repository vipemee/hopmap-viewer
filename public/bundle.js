(() => {
  // src/state.mjs
  var app = {
    sealedSets: null,
    // {filtered, raw} decrypted from keystore.sealed.viewer
    sealedMeta: null,
    // decrypted envelope (exportedAt, device info for the title)
    /* Paired state: the viewer passphrase P (base64url) received from the phone, and the path of the
     * keystore.sealed.viewer it opens. Desktop: kept in the OS keychain; web version: memory only. */
    paired: null,
    // { passphrase, sealedPath } | null: the most recently paired phone
    /* One key per phone (several phones can share a Murena account): the pairing of a device folder is
     * found by the folder of its keystore.sealed.viewer. `paired` is the latest one (opens first). */
    pairings: [],
    // [{ passphrase, sealedPath, style, seen }] (seen: generations of the files opened, src/seal-memory.mjs)
    followPosition: true,
    // auto-recenter on the latest position (disabled if the user moves the map)
    scanData: null,
    activeStore: null,
    // folder of the selected device (HopMap/solo/<deviceId>)
    davConnected: false,
    // WebDAV session active (the ONLY data source — no local mirror)
    lastDavCreds: null,
    // creds of the current session, memory only (desktop: also OS keychain)
    /* V-I2: view per phone (whole trace, or only the last position), kept on this computer; V-I3 distance too. */
    viewPrefs: { modes: {}, parkingMergeM: 30 },
    stepMarker: null,
    // map marker of the point selected with ← →
    rawNavPts: [],
    // final (non-provisional) raw points — what ← → steps through in raw mode
    provGroups: /* @__PURE__ */ new Map(),
    // final raw point ts -> [provisional fixes of the same acquisition cycle]
    rawIdxOf: /* @__PURE__ */ new Map(),
    // rawPtsArr point -> its index in rawPtsArr (GeoJSON data-ridx)
    mainDrawnStyle: null,
    // the look the selected phone was last drawn with
    /** Accuracy circle of the point selected by click / ← → (trace mode). */
    selCircle: null,
    phaseLayer: null,
    // map layer isolating the points of the clicked phase
    activePhase: -1,
    // index of the isolated phase, -1 = none
    forcePoll: false,
    // the Refresh button asks for a status read right now
    lastNewsMs: 0,
    // when the active phone's trace was last uploaded
    currentFrog: null
    // marker of the selected phone's current position (dimmed when it is not current)
  };

  // node_modules/pond-desktop/src/once.mjs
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

  // src/i18n/en.mjs
  var en_default = {
    "pair.err.expired": "The QR code expired before the phone answered. On the phone, open the HopMap menu \u2192 Associated device \u2192 \u201CPair a desktop app\u2026\u201D, check that it is signed in to the same Murena account, then try again.",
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
    "mode_train": "Train",
    "mode_bus": "Bus",
    "mode_tram": "Tram",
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
    // PHASES v1: the words for the phone's activity label (walk, run, bike, vehicle, rest, parking); unknown shows no line
    "find_moment_act_walk": "walking",
    "find_moment_act_run": "running",
    "find_moment_act_bike": "cycling",
    "find_moment_act_vehicle": "in a vehicle",
    "find_moment_act_rest": "at rest",
    "find_moment_act_parking": "parked",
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
    "gpx_none_range": "No trace points in the shown range: nothing to export.",
    // Interface text (French version, FR-2)
    "ui_doc_title": "HopMap Viewer \u2014 local trace",
    "ui_brand_sub": "your phone's trace, hop by hop",
    "ui_collapse_panel": "Collapse panel",
    "ui_collapse_left": "Collapse left panel",
    "ui_collapse_right": "Collapse right panel",
    "ui_show_left": "Show left panel",
    "ui_show_right": "Show right panel",
    "ui_tab_live": "\u{1F438} Murena live",
    "ui_tab_import": "\u{1F4E5} Import backup",
    "ui_import_summary": "Import phone backup",
    "ui_import_hint": "Load a <code>hopmap-backup-*.json</code> export from the Android app (Settings \u2192 \u201CExport diagnostic backup (share\u2026)\u201D; <code>findme-backup-*.json</code> from the old FindMe app also works), or a plaintext GeoJSON trace. If it contains a trace, it is displayed on the map (filtered + raw layers, \u2190 \u2192 to step through points). Live refresh from the Murena folder is paused while in this mode.",
    "ui_history_summary": "Recent imports (local paths)",
    "ui_history_hint": "Desktop app: paths of previously imported files, stored locally. Click one to load it again.",
    "ui_loading": "loading\u2026",
    "ui_pair_intro": "Pair once with your phone, then the trace opens by itself. Nothing leaves this computer except map tiles and the calls to your own Murena account.",
    "pair_button": "\u{1F517} Pair this desktop with my phone",
    "pair_button_another": "\u{1F517} Pair another phone",
    "ui_disconnect": "Disconnect",
    "ui_pair_warning": "\u26A0 This desktop is not paired with your phone yet. If you lose your phone, you won\u2019t be able to see where it is from here. Pair it now, while you still have it.",
    "ui_rename_label": "Name of this phone (kept on this computer only):",
    "ui_save": "Save",
    "ui_cancel": "Cancel",
    "ui_rename_hint": "Leave empty to use the name the phone sends.",
    "ui_group": "Group",
    "ui_group_hint": "The last position of each member, as on your phone's map. This computer is one more screen that shows them; it saves none of them.",
    "group_member": "Member",
    "group_member_of": "Member of {group}",
    "group_ago": "position from {ago} ago",
    "group_days_ago": "position from {n} days ago",
    "group_dated": "position dated {at}",
    "group_late": "Your phone has sent nothing about the group since {at}: it may be off or without network. The members may have newer positions.",
    "group_empty": "No other member shares a position now.",
    "group_pick_title": "Centre the map on this member",
    "group_older": "The server returned an older copy of the group: it was refused. What was already on screen stays until the phone sends a new copy.",
    "group_unreadable": "The group sent by your phone cannot be opened. What was already on screen stays until the phone sends a new copy.",
    "ui_phones": "Phones",
    "ui_phones_hint": "The eye shows or hides a phone on the map. Click a phone to select it: its details, \u2190 \u2192 stepping and the phases the phone supplied appear on the right.",
    "ui_folders": "Folders",
    "ui_device": "Device:",
    "ui_rename_btn": "\u270E Rename",
    "ui_rename_selected_title": "Rename the selected phone (kept on this computer only)",
    "ui_autorefresh": "Auto-refresh every 30 s.",
    "ui_refresh": "Refresh",
    "ui_geojson_summary": "GeoJSON (step through the trace with \u2190 \u2192)",
    "ui_advanced": "\u2699 Advanced",
    "ui_forget_phone": "\u{1F5D1} Forget this phone",
    "ui_forget_phone_title": "Remove the key of the selected phone from this computer (other paired phones stay)",
    "ui_forget_account": "\u{1F5D1} Forget saved account",
    "ui_forget_account_title": "Remove the pairing key and the Murena login saved in the OS keychain",
    "ui_phones_diag_hint": "Phones (copy this if something looks wrong):",
    "ui_phones_diag_aria": "Phones diagnostic",
    "ui_compare_phones": "\u2696\uFE0F Compare phones",
    "ui_compare_hint": "Choose the 2 backup JSON files: the reference (dev phone) and the phone to compare.",
    "ui_reference": "Reference:",
    "ui_compared": "Compared:",
    "ui_view_map": "\u{1F5FA} Map",
    "ui_view_analysis": "\u{1F4CB} Backup analysis",
    "ui_view_phases": "\u{1F9ED} Phases",
    "ui_view_days": "\u{1F4C5} Days",
    "ui_view_stats": "\u{1F4CA} Stats",
    "ui_follow_title": "Follow the latest position",
    "ui_live_title": "Show only the last position of this phone (live view); press again for the whole trace",
    "ui_live_aria": "Live view: last position only",
    "ui_fit_title": "Fit the map to the whole trace",
    "ui_zoom_in": "Zoom in",
    "ui_zoom_out": "Zoom out",
    "ui_empty_title": "No trace on the pond yet",
    "ui_empty_text": "Pair this desktop with your phone once, and its trace shows up here, end-to-end encrypted. If you lose your phone, this is how you find it.",
    "ui_empty_pair": "\u{1F517} Pair with my phone",
    "ui_empty_import": "or import a backup file",
    "ui_play_title": "Play / pause",
    "ui_play_aria": "Play or pause the replay",
    "ui_seek_aria": "Replay position",
    "ui_speed_title": "Playback speed",
    "ui_show_reference": "\u{1F441} show reference",
    "ui_show_compared": "\u{1F441} show compared",
    "ui_right_title": "Trace & point",
    "mode_badge_live": "\u{1F438} murena live",
    "ui_watch_button": "\u{1F4CD} Request position now",
    "ui_filtered": "Filtered trace",
    "ui_raw": "Raw",
    "ui_range_aria": "Date range",
    "ui_from": "From",
    "ui_to": "To",
    "ui_range_1h_title": "Last hour of the trace",
    "ui_range_24h_title": "Last 24 hours of the trace",
    "ui_range_all": "All",
    "ui_range_all_title": "Show the whole trace",
    "ui_color_activity": "\u{1F3A8} Colour hops by activity",
    "ui_color_activity_title": "Colour each hop by the activity the phone recorded for it",
    "ui_show_nongps": "Show non-GPS / coarse points",
    "ui_show_nongps_title": "Also draw the points the phone did not measure with GPS (network, fused) and the coarse ones (accuracy above 100 m). Hidden by default; the point numbers do not change.",
    "ui_park_title": "Parking flags of the trace view that are closer than this distance to each other are drawn as one flag; its popup lists the times. 0 = never group.",
    "ui_rejected": "\u26A0 Rejected points",
    "ui_download_geojson": "\u2B07 Download GeoJSON (decrypted, local)",
    "ui_export_gpx_range": "\u2B07 Export GPX (shown range)",
    "ui_export_gpx_range_title": "GPX 1.1 of the points shown on the map (the date range above). A gap starts a new segment. Nothing is sent anywhere.",
    "ui_kbd_hint": "<kbd>\u2190</kbd> <kbd>\u2192</kbd> (map focused) step through the selected trace's points. The rejected toggle is only available in raw mode.",
    "point_none": "No point selected yet \u2014 use \u2190 \u2192 or click a map point.",
    "ui_pair_modal_title": "\u{1F517} Pair this desktop with your phone",
    "ui_modal_cancel": "\u2716 Cancel",
    "ui_close": "Close",
    "not_connected": "(not connected)",
    "err_listing_damaged": "The list of your files on Murena came back damaged or cut off. What was shown before stays; trying again at the next refresh.",
    "err_workspace": "Cannot read your workspace ({error}). Retrying at the next refresh.",
    "tree_unlisted": " (not listed: the viewer does not read it)",
    "tree_show_device": "Click to show this device on the map",
    "tree_sealed_badge": "sealed for this desktop",
    "size_kb": "{n} KB",
    "dev_tag_paired": "  \u2714 paired",
    "dev_tag_not_paired": "  (not paired)",
    "dev_tag_copy_missing": "  (no viewer copy: not paired)",
    "dev_tag_key_stale": "  (key no longer opens the copy)",
    "snapshot_as_of": "trace as of {at}",
    "deltas_ignored": " ({n} delta file(s) ignored: this copy has no baseId, so it is updated daily only)",
    "stale_warning": " \u26A0 last update from the phone {h} h ago (the phone only uploads when it has something new, so it may simply be idle or offline)",
    "not_paired_yet": "This desktop is not paired yet: pair it with your phone (\u{1F517}) to read the trace.",
    "not_paired_phone": "{name} is a phone this desktop is not paired with. Use \u201CPair another phone\u201D (\u{1F517}) to add it.",
    "err_read_trace": "Cannot read the trace of {name}: {error}. Retrying at the next refresh.",
    "err_copy_incomplete": "The copy of {name} on the server is empty or incomplete. Read again when the phone replaces it.",
    "err_key_stale": `The saved key no longer opens this phone's trace (it was probably paired with another desktop). Use Advanced > "Forget this phone", then pair again (\u{1F517}). Not retrying until the file changes.`,
    "older_copy": "The server returned an older copy of this phone's data: it was refused. What was already on screen stays until the phone sends a new copy.",
    "data_mode_minimum": "This phone shares only its last position.",
    "data_mode_minimum_group": "This phone shares only its last position and those of its group.",
    "data_mode_position": "Position of {at}.",
    "data_mode_no_position": "No position received yet.",
    "data_mode_old_trace": "The trace on the map is an older one, up to {at}: it does not show where the phone is now.",
    "data_mode_short": "last position only",
    "data_mode_short_group": "last position and group",
    "trace_status": "Trace {n} pt(s) / {raw} \u2014 {snapshot}",
    "trace_raw_on_phone": "raw stays on the phone",
    "trace_raw_count": "raw {n} pt(s)",
    "animal_frog": "Frog",
    "animal_toad": "Toad",
    "animal_tadpole": "Tadpole",
    "animal_treefrog": "Tree frog",
    "animal_frog_red": "Red frog",
    "animal_toad_teal": "Teal toad",
    "animal_tadpole_pink": "Pink tadpole",
    "animal_treefrog_slate": "Slate tree frog",
    "diag_none": "(no phone folder on the server, no saved pairing)",
    "phone_not_paired": "not paired",
    "phone_copy_missing": "paired before, but the folder holds no viewer copy: not paired",
    "phone_key_stale": "the saved key no longer opens its copy",
    "phone_gone": "No longer on the server",
    "btn_pair_short": "\u{1F517} Pair",
    "btn_pair_short_title": "Pair this desktop with a phone",
    "btn_forget_short": "\u{1F5D1} Forget",
    "btn_forget_short_title": "Remove the saved key of this phone from this computer",
    "rename_title": "Rename this phone (kept on this computer only)",
    "rename_aria": "Rename {name}",
    "rename_placeholder": "e.g. Anna phone",
    "dev_selected": "selected",
    "dev_as_of": "as of {at}",
    "dev_show_title": "Show on the map",
    "dev_hide_title": "Hide on the map",
    "dev_show_aria": "Show {name} on the map",
    "dev_hide_aria": "Hide {name} on the map",
    "dev_pick_title": "Select this phone: details, \u2190 \u2192 stepping, phases",
    "forgot_unpaired": "Removed the saved key of a phone that is no longer paired.",
    "forgot_key": "Key of this phone removed from this computer.",
    "forgot_account": "Saved account forgotten: the pairing key and the Murena login were removed from this computer.",
    "pad_not_gps": " ({provider}, not GPS)",
    "pad_coarse": " (coarse)",
    "popup_accuracy": "accuracy \xB1{m} m",
    "popup_source": "source: {source}",
    "popup_newer": "A newer, less precise fix (#{n}, {at}{acc}) is not shown.",
    "current_position": "Current position",
    "invalid_time": "invalid time",
    "seen_last": "last seen {at}",
    "seen_measured": "position measured {at}",
    "gj_filtered": "// filtered trace \u2014 {n} pt(s)",
    "gj_steps_click": " \u2014 \u2190 \u2192 steps here (click a map point to jump here)",
    "gj_raw": "// raw measurements \u2014 {n} pt(s) (includes rejected points)",
    "gj_steps": " \u2014 \u2190 \u2192 steps here",
    "tip_rejected": " \u2014 REJECTED",
    "tip_provisional": " (+{n} provisional)",
    "kind_raw": "raw",
    "kind_filtered": "filtered",
    "point_status": "Point #{n} ({i}/{total}, {kind}) \u2014 {at}",
    "point_status_acc": ", accuracy \xB1{m} m",
    "point_status_rejected": " \u2014 rejected by the filter",
    "pi_no_props": "(no properties)",
    "pi_source": "source",
    "pi_number": "number",
    "pi_row_phone": "row stored by the phone",
    "pi_row_time": "by time, 1-based",
    "pi_activity": "activity: {label}",
    "pi_prev": "\u2190 prev:",
    "pi_next": "next \u2192:",
    "pi_first": "(first point)",
    "pi_last": "(last point)",
    "pi_single": "single point \u2014 no prev/next",
    "pi_rejected_vs": "\u26A0 rejected vs kept point",
    "pi_distance": " \u2014 distance",
    "pi_rejected_noref": "\u26A0 rejected \u2014 no previous kept point to compare against",
    "pi_prov_one": "{n} provisional fix before this final point:",
    "pi_prov_many": "{n} provisional fixes before this final point:",
    "pi_from_final": " from final",
    "pi_prov_rejected": " \xB7 rejected",
    "pi_head_raw": "Raw point {i}/{n}",
    "pi_head_filtered": "Filtered point {i}/{n}",
    "pi_btn_rejected": "\u26A0 rejected by filter",
    "pi_btn_kept": "\u2714 kept in trace",
    "pi_lat": "latitude",
    "pi_lon": "longitude",
    "raw_on_phone": "Raw measurements stay on the phone: this phone no longer uploads them, so there is nothing to show in the raw view.",
    "raw_only_provisional": "No final raw points available (only provisional fixes) for this trace",
    "raw_none": "No raw points available for this trace",
    "dl_nothing": "Nothing to download \u2014 unlock or import a trace first",
    "dl_done": "Downloaded {name} \u2014 {n} filtered + {m} raw-only point(s), decrypted locally",
    "map_raw_tip": "raw {at}",
    "map_rejected_tip": "rejected {at}",
    "range_info": "{n} of {total} trace point(s) in this range",
    "range_info_empty": ": nothing here, widen the range or press All",
    "imported_points": "{n} point(s) imported from {name}",
    "imported_skipped": " ({n} skipped: not a point with valid coordinates)",
    "err_not_backup": "Backup import failed: not a HopMap (or FindMe) backup (missing app.name/exportedAt)",
    "backup_imported_trace": "Backup imported: {name} \u2014 trace displayed ({filtered} filtered / {raw} raw pts), {events} events",
    "backup_imported_notrace": "Backup imported: {name} ({version}, {events} events) \u2014 no trace in this export",
    "err_backup_json": "Backup import failed: not valid JSON ({error})",
    "err_import_json": "Import failed: not valid JSON ({error})",
    "history_none": "none yet",
    "err_history_read": "Cannot read {path} \u2014 moved or deleted?",
    "badge_import": "\u{1F4E5} import backup",
    "import_mode_status": "Import mode \u2014 load a backup JSON to display it",
    "act_walk": "walk",
    "act_run": "run",
    "act_bike": "bike",
    "act_vehicle": "vehicle",
    "act_rest": "rest",
    "act_parking": "parking",
    "act_unknown": "unknown",
    "phase_distance": "distance {d}",
    "phase_moving": "moving {time}",
    "phase_ends_parking": "ends in a parking",
    "phase_whole_trip": "(for the whole merged trip)",
    "phase_confidence": "confidence {n} %",
    "phase_refined": "refined",
    "phase_user": "set by you",
    "phases_trace_raw": "raw trace (final points, provisional excluded)",
    "phases_trace_filtered": "filtered trace (kept points only)",
    "phases_title": "\u{1F9ED} Phases \u2014 {trace}",
    "phases_no_points": "No points: unlock the sealed trace or import a backup containing a trace.",
    "phases_none_note": "This trace has no phases from the app (recorded by an older version)",
    "phases_pts": "{n} pts",
    "phases_summary": "{points} point(s) \u2192 {phases} phase(s), chronological, as the phone supplies them: a phase is a run of points with the same phase id. The activity, the confidence and the numbers are the phone's; this page measures nothing.",
    "phases_summary_days": " Distance and moving time appear when day summaries are on in the app.",
    "phases_none_in_phase": 'The phone put no point into a phase (all points read as "no phase").',
    "phases_click_title": "Click to isolate this phase on the map",
    "phases_dock_title": "\u{1F9ED} Phases",
    "phases_dock_hint": "(click to isolate on map)",
    "phase_isolated": "Phase #{n} \u2014 only its {count} point(s) shown on the map (click again to restore)",
    "phase_detail_title": "\u{1F9ED} Phase #{n}",
    "phase_reset": "\u21BA Reset \u2014 show all phases",
    "phase_says": "What the phone says",
    "phase_period": "Period",
    "phase_points": "Points",
    "phase_label": "Label",
    "phase_numbers": "Phone numbers",
    "phase_points_of": "Points of this phase ({n})",
    "col_datetime": "datetime",
    "col_accuracy": "accuracy",
    "col_interval": "sampling interval",
    "col_latlon": "lat, lon",
    "an_slow": "Slow fixes (avg {avg}): the map updates late after each refresh.",
    "an_reused": "{pct}% of positions are reused last-known (avg age {age} s): markers can lag behind the real position.",
    "an_low_acc": "Low accuracy (avg \xB1{m} m): wide uncertainty circles, noisy trace.",
    "an_gps_off": "GPS off: network-only fixes \u2192 accuracy of several km at cold start.",
    "an_no_accel": "No accelerometer: movement detection falls back to GPS speed only \u2192 coarser adaptive intervals.",
    "an_offline": "{n} offline cycle(s): positions were queued locally and sent later (possible gaps).",
    "an_daemon": "{n} daemon publish(es): recording worked with the app closed.",
    "an_errors": "{n} error line(s) in the log.",
    "an_recording_off": "Recording was OFF at export time.",
    "an_none": "none",
    "trig_full": "GPS refresh \u2014 full cycle",
    "trig_on_demand": "GPS refresh \u2014 full cycle (on demand)",
    "trig_motion": "GPS refresh \u2014 motion cycle (unless debounced)",
    "trig_label_only": "no GPS \u2014 motion label / interval update only",
    "trig_recording_only": "recording only \u2014 no GPS",
    "trig_info_only": "info only \u2014 no trigger",
    "trig_heartbeat": "no GPS fix \u2014 re-publish of the kept position only",
    "trig_motion_after": "motion cycle ran \u2014 GPS point recorded after the event",
    "trig_debounced_before": "debounced \u2014 a cycle ran {s} s before, no GPS point after",
    "trig_debounced": "no GPS point recorded (debounced or fix failed)",
    "trig_refresh_after": "GPS refresh \u2014 point recorded after the event",
    "trig_refresh_none": "no GPS point recorded after the event",
    "an_pts": "{n} pt(s): ",
    "an_no_trace": "no trace in backup",
    "an_title": "\u{1F4CB} Backup analysis \u2014 {name}",
    "an_device": "Device & app",
    "an_app": "App",
    "an_app_value": "{name} {version} (build {code})",
    "an_exported": "Exported at",
    "an_phone": "Phone",
    "an_performance": "Performance",
    "an_performance_value": "{ram} MB RAM \xB7 {cores} cores \xB7 {sensors} sensors \xB7 accelerometer {accel}",
    "yes": "yes",
    "no_upper": "NO",
    "on": "on",
    "off_upper": "OFF",
    "an_providers": "Location providers",
    "an_providers_value": "GPS {gps} \xB7 network {net}",
    "an_measured": "Measured positions (from the diagnostic log)",
    "an_fresh": "Fresh fixes",
    "an_fresh_value": "{n} \u2014 avg latency {avg} (max {max}), avg accuracy \xB1{acc} m",
    "an_fix_providers": "Fix providers",
    "an_reused_label": "Reused last-known",
    "an_reused_value": "{n} (avg age {age} s, max {max} s)",
    "an_offline_label": "Offline cycles / daemon / errors",
    "an_events": "Events",
    "an_events_title": "Events \u2014 date & type ({n})",
    "col_date": "Date",
    "col_type": "Type",
    "col_triggers": "Triggers",
    "col_detail": "Detail",
    "col_points": "Associated point(s)",
    "an_no_events": 'No events in this backup \u2014 enable the "events" category in the app export.',
    "an_settings": "App settings at export",
    "an_retention": "Retention",
    "an_days": "{n} days",
    "an_intervals": "Refresh intervals",
    "an_intervals_value": "vehicle {v} \xB7 walking {w} \xB7 stopped {s}",
    "an_recording_active": "Recording active",
    "an_means": "\u2192 What this means for HopMap results",
    "an_nothing": "Nothing abnormal detected.",
    "bool_true": "true",
    "bool_false": "false",
    "cmp_title": "\u2696\uFE0F Compare: {ref} (reference) vs {cmp}",
    "cmp_hint": "Cells highlighted in yellow differ between the two phones \u2014 these are the likely causes of different HopMap behavior.",
    "cmp_metric": "Metric",
    "cmp_reference": "Reference ({name})",
    "cmp_compared": "Compared ({name})",
    "cmp_app_version": "App version",
    "cmp_device": "Device",
    "cmp_android": "Android / API",
    "cmp_ram": "RAM (MB)",
    "cmp_cores": "CPU cores",
    "cmp_sensors": "Sensors",
    "cmp_accel": "Accelerometer",
    "cmp_gps": "GPS provider on",
    "cmp_latency": "Avg fix latency",
    "cmp_accuracy": "Avg accuracy (m)",
    "cmp_offline": "Offline cycles",
    "cmp_daemon": "Daemon publishes",
    "cmp_errors": "Log errors",
    "cmp_retention": "Retention (days)",
    "cmp_intervals": "Intervals vehicle/walk/stop",
    "cmp_pick": "Choose the 2 backup JSON files above (reference = dev phone, compared = other phone).",
    "role_reference": "reference",
    "role_compared": "compared",
    "role_badge": "displaying: {role} \u2014 {name}",
    "displaying": "Displaying {role}: {name}",
    "displaying_trace": " (trace {filtered}/{raw} pts)",
    "displaying_no_trace": " (no trace in this export)",
    "connecting": "Connecting\u2026",
    "creds_required": "e-mail and app password required",
    "connected": "Connected \u2714 \u2014 {login}",
    "connect_failed": "Connection failed: {error}",
    "dav_403": "The local viewer refused the request: open the viewer with the link printed by 'npm start' (it holds the key of this launch), or use the desktop app.",
    "dav_401": "Murena refused the e-mail / app password (wrong, or the app password was revoked). Create a new app password in Murena \u2192 Settings \u2192 Security.",
    "dav_502": "Murena could not be reached ({error}). Check your connection and retry.",
    "network_error_word": "network error",
    "disconnected": "Disconnected.",
    "pair_step1": "Step 1 of 4 \u2014 Connect to your Murena account",
    "pair_step1_hint_keychain": "Murena e-mail + <b>app password</b> (Murena \u2192 Settings \u2192 Security). Used only to reach your own workspace over TLS; kept in this computer\u2019s keychain.",
    "pair_step1_hint_memory": "Murena e-mail + <b>app password</b> (Murena \u2192 Settings \u2192 Security). Used only to reach your own workspace over TLS; kept in memory only.",
    "signin_text": "Your browser opens on Murena\u2019s page. HopMap Viewer never sees your password: it gets one of its own, that you can take back in your account\u2019s settings.",
    "signin_button": "Sign in with the browser",
    "signin_wait": "Finish in your browser, then come back here.",
    "signin_wait_hint": "Sign in there if it asks, then grant access to HopMap Viewer.",
    "signin_back": "Back",
    "signin_typed": "Or type an app password",
    "signin_typed_button": "Sign in with this password",
    "signin_err_offline": "Murena could not be reached. Check your connection and try again.",
    "signin_err_address": "This server address cannot be used: it must start with https://.",
    "signin_err_browser": "Your browser could not be opened. You can type an app password instead.",
    "signin_err_late": "Nothing came from the browser within 20 minutes. Try again.",
    "signin_err_local": "The sign-in could not be finished on this computer, so nothing of it was kept. Try again.",
    "signin_err_server": "This server did not answer as expected to a sign-in through the browser. Try again, or type an app password.",
    "signin_refused": "Murena no longer accepts the password of HopMap Viewer (perhaps taken back in your account\u2019s settings). Sign in again.",
    "signin_left": "The server could not be told. You can delete the app password \u201CHopMap Viewer\u201D in Murena \u2192 Settings \u2192 Security.",
    "ph_email": "Murena e-mail",
    "ph_password": "App password",
    "aria_password": "Murena app password",
    "pair_other_server": "Advanced: another Nextcloud server",
    "aria_server": "Server URL",
    "pair_connect": "Connect",
    "pair_step2": "Step 2 of 4 \u2014 Checking the connection\u2026",
    "pair_step2_wait": "Contacting Murena and reading your workspace\u2026",
    "pair_step3": "Step 3 of 4 \u2014 Scan this QR code with your phone",
    "pair_step3_hint": "On your phone: <b>HopMap menu \u2192 Associated device \u2192 \u201CPair a desktop app\u2026\u201D</b>. Use the scanner inside HopMap (not the camera app). The phone must be signed in to the same Murena account.",
    "pair_qr_aria": "Pairing QR code",
    "pair_waiting": "Waiting for your phone\u2026",
    "pair_step4": "Step 4 of 4 \u2014 Compare the codes",
    "pair_same_code": "Check that your phone shows the same code:",
    "pair_sas_hint": "Same code \u2192 tap <b>Matches</b> on the phone.<br>Different code \u2192 tap <b>Doesn\u2019t match</b> on the phone, then <b>Codes differ</b> here: another phone may have scanned your QR code. Nothing is shared until you confirm on the phone.",
    "pair_codes_differ_btn": "\u2716 Codes differ",
    "pair_wait_publish": "Waiting for your phone to publish the trace for this desktop\u2026",
    "pair_codes_differ": "Pairing stopped: the codes did not match. Nothing was shared with this desktop. Start again and make sure your own phone scans the QR code.",
    "pair_done_title": "\u2714 Paired",
    "pair_done_text": "Your phone sealed its trace for this desktop. The phone refreshes this copy regularly. {keep}",
    "pair_keep_keychain": "The key is kept in this computer\u2019s keychain, so the trace opens again after a restart.",
    "pair_keep_memory": "Web version: the key is kept in memory only. Reloading the page means pairing again (the desktop app keeps it in the OS keychain).",
    "pair_failed_title": "\u2716 Pairing failed",
    "pair_retry": "Try again",
    "pair.err.version": "Pairing failed: the phone answered with an unsupported version. Update both apps and try again.",
    "pair.err.malformed": "Pairing failed: malformed answer from the phone. Try again.",
    "pair.err.mismatch": "Pairing failed: the answer does not match this QR code (tampered or from another session). Try again.",
    "pair.err.badKey": "Pairing failed: low-order or invalid public key",
    "pair.err.lowOrder": "Pairing failed: low-order public key",
    "err_seal_incomplete": "The sealed file is empty or incomplete ({n} bytes): the phone may still be uploading it.",
    "err_seal_format": "Unknown sealed file format",
    "err_other_pairing": "This trace was sealed for another pairing. Pair this desktop again: HopMap menu \u2192 Associated device \u2192 \u201CPair a desktop app\u2026\u201D.",
    "err_old_format": "Decrypted, but the content is not a trace (old format). Update the phone app and pair again.",
    "err_unknown_kind": "Unknown sealed content (kind={kind})",
    "err_no_trace": "Unknown sealed content (no trace)",
    "err_timeout": "HTTP request timed out after {s} s (network)",
    "err_network": "network error: {error}",
    "err_interrupted": "{path} \u2192 download interrupted (network)",
    "src_own_fresh": "own fresh fix",
    "src_own_continuous": "own continuous GNSS fix",
    "src_borrowed": "borrowed from another app",
    "src_network": "network",
    "src_fused": "fused",
    "gap_label": "No data{duration}{movement}{why} between #{a} and #{b}",
    "gap_for": " for {time}",
    "gap_move_vehicle": "vehicle",
    "gap_move_walking": "walking",
    "dur_days": "{n} days",
    "under_1_min": "under 1 min",
    "phone_fallback": "Phone (id {id})",
    "phone_fallback_plain": "Phone",
    "namesrc_owner": "owner (set in the viewer)",
    "namesrc_phone": "phone",
    "namesrc_remembered": "remembered",
    "namesrc_none": "none (fallback label)",
    "diag_line": "{id}  state={state}  pairing={pairing}  copy listed={listed}  copy readable={readable}  name from={source}",
    "diag_yes": "yes",
    "diag_no": "no",
    "diag_unknown": "unknown",
    "map_parking_alt": "Parking",
    "stats_period_aria": "Period",
    "days_guess_mark": "?",
    "family_walk": "Walk",
    "family_run": "Run",
    "family_bike": "Bike",
    "family_car": "Vehicle",
    "family_public": "Public transport",
    "family_other": "Other",
    "date_wd_0": "Sun",
    "date_wd_1": "Mon",
    "date_wd_2": "Tue",
    "date_wd_3": "Wed",
    "date_wd_4": "Thu",
    "date_wd_5": "Fri",
    "date_wd_6": "Sat",
    "date_mo_0": "Jan",
    "date_mo_1": "Feb",
    "date_mo_2": "Mar",
    "date_mo_3": "Apr",
    "date_mo_4": "May",
    "date_mo_5": "Jun",
    "date_mo_6": "Jul",
    "date_mo_7": "Aug",
    "date_mo_8": "Sep",
    "date_mo_9": "Oct",
    "date_mo_10": "Nov",
    "date_mo_11": "Dec",
    "date_month_0": "January",
    "date_month_1": "February",
    "date_month_2": "March",
    "date_month_3": "April",
    "date_month_4": "May",
    "date_month_5": "June",
    "date_month_6": "July",
    "date_month_7": "August",
    "date_month_8": "September",
    "date_month_9": "October",
    "date_month_10": "November",
    "date_month_11": "December",
    "dialog_import_title": "Import a HopMap backup or GeoJSON trace",
    "dialog_import_filter": "HopMap backup / GeoJSON",
    "menu_file": "File",
    "menu_quit": "Quit",
    "menu_edit": "Edit",
    "menu_undo": "Undo",
    "menu_redo": "Redo",
    "menu_cut": "Cut",
    "menu_copy": "Copy",
    "menu_paste": "Paste",
    "menu_select_all": "Select All",
    "menu_view": "View",
    "menu_reload": "Reload",
    "menu_force_reload": "Force Reload",
    "menu_devtools": "Toggle Developer Tools",
    "menu_zoom_reset": "Actual Size",
    "menu_zoom_in": "Zoom In",
    "menu_zoom_out": "Zoom Out",
    "menu_fullscreen": "Toggle Full Screen",
    "menu_window": "Window",
    "menu_minimize": "Minimize",
    "menu_close": "Close"
  };

  // src/i18n/fr.mjs
  var fr_default = {
    "pair.err.expired": "Le code QR a expir\xE9 avant que le t\xE9l\xE9phone r\xE9ponde. Sur le t\xE9l\xE9phone, ouvrez le menu de HopMap \u2192 Appareil associ\xE9 \u2192 \xAB Associer une visionneuse de bureau\u2026 \xBB, v\xE9rifiez qu'il est connect\xE9 au m\xEAme compte Murena, puis r\xE9essayez.",
    "pair.err.unreadable": "\xC9chec de l'association : r\xE9ponse du t\xE9l\xE9phone illisible. R\xE9essayez.",
    "pair.err.sealTimeout": "Le t\xE9l\xE9phone n'a pas publi\xE9 la trace pour cet ordinateur au bout de {minutes} minutes. Sur le t\xE9l\xE9phone, touchez \xAB Correspond \xBB quand les deux codes sont identiques, et v\xE9rifiez qu'il est en ligne. Puis r\xE9essayez.",
    "pair.err.clockAhead": "L'horloge de cet ordinateur avance d'environ {minutes} min sur celle du serveur : le t\xE9l\xE9phone refuse un code avec une heure fausse. Corrigez la date et l'heure (activez l'heure automatique) et r\xE9essayez.",
    "unpair.autoForgotten": "Ce t\xE9l\xE9phone a dissoci\xE9 cet ordinateur ; ses donn\xE9es ont \xE9t\xE9 supprim\xE9es. Associez-le de nouveau avec le bouton de liaison (\u{1F517}).",
    "unpair.copyDeleted": "Le t\xE9l\xE9phone a supprim\xE9 sa copie de la trace du serveur (par exemple apr\xE8s \xAB Supprimer toute ma trace \xBB) : rien n'est affich\xE9. L'association est conserv\xE9e ; la trace reviendra quand le t\xE9l\xE9phone enverra une nouvelle copie.",
    "unpair.missingCopy": "La copie de ce t\xE9l\xE9phone destin\xE9e \xE0 la visionneuse est absente du serveur (la cl\xE9 est conserv\xE9e, la derni\xE8re trace reste \xE0 l'\xE9cran). Si vous avez dissoci\xE9 cet ordinateur sur un t\xE9l\xE9phone avec une ancienne application, utilisez Avanc\xE9 > \xAB Oublier ce t\xE9l\xE9phone \xBB ; sinon le t\xE9l\xE9phone enverra une nouvelle copie.",
    "pair.err.clockBehind": "L'horloge de cet ordinateur retarde d'environ {minutes} min sur celle du serveur : le t\xE9l\xE9phone refuse un code avec une heure fausse. Corrigez la date et l'heure (activez l'heure automatique) et r\xE9essayez.",
    "pair.countdown": "Ce code expire dans {time}",
    "watch_sent": "Demande envoy\xE9e \xE0 {at} ; le t\xE9l\xE9phone v\xE9rifie au plus tard toutes les {every}.",
    "watch_answered": "R\xE9ponse re\xE7ue \xE0 {at}.",
    "watch_no_answer": "Aucune r\xE9ponse apr\xE8s {minutes} min. Le t\xE9l\xE9phone est peut-\xEAtre en veille, hors ligne ou utilise une ancienne version.",
    "watch_refused": "Ce t\xE9l\xE9phone refuse les demandes de position (r\xE9glage sur le t\xE9l\xE9phone).",
    "watch_rate_limited": "Le t\xE9l\xE9phone limite la dur\xE9e pendant laquelle il peut \xEAtre suivi ; r\xE9essayez plus tard.",
    "watch_button": "Demander la position maintenant",
    "watch_button_stop": "Arr\xEAter les demandes",
    "watch_button_hint": "Demande au t\xE9l\xE9phone des mises \xE0 jour fr\xE9quentes pendant environ 10 minutes (renouvel\xE9es tant que cette fen\xEAtre reste ouverte). Rien n'est envoy\xE9 en clair ; la premi\xE8re r\xE9ponse peut prendre quelques minutes.",
    "watch_slow": "Des mises \xE0 jour fr\xE9quentes ont \xE9t\xE9 demand\xE9es au t\xE9l\xE9phone ; la premi\xE8re r\xE9ponse peut prendre quelques minutes.",
    "watch_until": "Mises \xE0 jour fr\xE9quentes jusqu'\xE0 {until}.",
    "watch_expired": "La demande est termin\xE9e ; le t\xE9l\xE9phone est revenu \xE0 son rythme habituel.",
    "watch_stopped": "Demande retir\xE9e.",
    "watch_too_soon": "Attendez une minute avant de redemander.",
    "watch_write_failed": "Impossible d'envoyer la demande. V\xE9rifiez la connexion et r\xE9essayez.",
    "watch_fix_title": "Position demand\xE9e au t\xE9l\xE9phone",
    "watch_fix_popup": "\xC0 {at}{acc}.",
    "status_here_still": "Ici, immobile depuis {since} ({detail}).",
    "status_detail_seen": "vu pour la derni\xE8re fois \xE0 {at}",
    "status_detail_check": "v\xE9rifi\xE9 \xE0 {at}",
    "status_detail_check_src": "v\xE9rifi\xE9 \xE0 {at}, {source}",
    "status_src_gps": "GPS",
    "status_src_approx": "approximative, pas GPS",
    "status_detail_sent": "\xE9tat envoy\xE9 \xE0 {at}",
    "status_detail_fix_src": "dernier relev\xE9 {source}",
    "status_probably_still": "Probablement ici, immobile depuis {since} ; derni\xE8re v\xE9rification \xE0 {at}.",
    "status_night_quiet": "Ici, immobile depuis {since} (mode nuit, {detail}).",
    "status_warning": "Attention : {text}",
    "status_moving": "En mouvement, mis \xE0 jour il y a {ago}.",
    "status_overdue": "Aucune nouvelle depuis {at} (attendue toutes les {every}). Dernier \xE9tat connu : {laststate}. Le t\xE9l\xE9phone est peut-\xEAtre dans un tunnel ou sans r\xE9seau. Ne supposez pas qu\u2019il s\u2019agit de la position actuelle.",
    "status_location_off": "La localisation est d\xE9sactiv\xE9e sur ce t\xE9l\xE9phone depuis {since}.",
    "status_permission_missing": "HopMap n'a pas l'autorisation de localisation sur ce t\xE9l\xE9phone depuis {since}.",
    "status_recording_disabled": "L'enregistrement est d\xE9sactiv\xE9 sur ce t\xE9l\xE9phone depuis {since}.",
    "status_battery_saver": "L'\xE9conomiseur de batterie est activ\xE9 depuis {since} : les mises \xE0 jour peuvent \xEAtre en retard.",
    "status_no_gps_fix": "Pas de signal GPS depuis {since} : le t\xE9l\xE9phone n\u2019obtient que des positions approximatives, le d\xE9placement est donc inconnu. Les positions sont de nouveau gard\xE9es quand il retrouve le signal.",
    "status_no_network": "Le t\xE9l\xE9phone n\u2019a plus de r\xE9seau depuis {since} ; les positions sont gard\xE9es sur le t\xE9l\xE9phone et envoy\xE9es \xE0 la reconnexion.",
    "status_upload_failing": "Les envois \xE9chouent depuis {since} ; les positions sont gard\xE9es sur le t\xE9l\xE9phone et envoy\xE9es quand cela refonctionne.",
    "status_upload_failing_corrupt": "Les envois \xE9chouent depuis {since} : un fichier d\u2019historique sur le serveur est endommag\xE9 ; le t\xE9l\xE9phone le r\xE9pare. Les positions sont gard\xE9es sur le t\xE9l\xE9phone.",
    "status_upload_failing_refused": "Les envois \xE9chouent depuis {since} : le serveur les a refus\xE9s. Les positions sont gard\xE9es sur le t\xE9l\xE9phone et envoy\xE9es quand cela refonctionne.",
    "status_last_gasp_battery_low": "Dernier message \xE0 {at} : batterie faible (environ {pct} %). Le t\xE9l\xE9phone s'est peut-\xEAtre \xE9teint.",
    "status_last_gasp_battery_low_nopct": "Dernier message \xE0 {at} : batterie faible. Le t\xE9l\xE9phone s'est peut-\xEAtre \xE9teint.",
    "status_last_gasp_shutdown": "Dernier message \xE0 {at} : le t\xE9l\xE9phone s'\xE9teignait.",
    "status_last_gasp_location_off": "Dernier message \xE0 {at} : la localisation a \xE9t\xE9 d\xE9sactiv\xE9e.",
    "status_last_gasp_permission_revoked": "Dernier message \xE0 {at} : l'autorisation de localisation a \xE9t\xE9 retir\xE9e.",
    "status_unknown_old_phone": "Vu pour la derni\xE8re fois \xE0 {at}. (Ce t\xE9l\xE9phone n\u2019annonce pas son \xE9tat.)",
    "status_state_still": "immobile",
    "status_state_walking": "\xE0 pied",
    "status_state_vehicle": "en v\xE9hicule",
    "status_state_moving": "en mouvement",
    "status_state_unknown": "inconnu",
    "status_state_unknown_now": "Derni\xE8res nouvelles {at}. Le mouvement est inconnu : cette position n'est pas forc\xE9ment actuelle.",
    "status_not_current": "Derni\xE8re position connue (pas forc\xE9ment actuelle)",
    "days_none": "Ce t\xE9l\xE9phone n'envoie pas de r\xE9sum\xE9s des jours",
    "days_none_hint": "Vous pouvez toujours afficher n'importe quelle p\xE9riode sur la carte (p\xE9riode dans le panneau de droite) et l'exporter dans un fichier GPX.",
    "days_no_phone": "S\xE9lectionnez un t\xE9l\xE9phone associ\xE9 (Murena en direct) pour voir ses jours.",
    "days_empty": "Aucun jour pour l'instant. Les jours apparaissent quand le t\xE9l\xE9phone a enregistr\xE9 un trajet.",
    "days_today": "Aujourd'hui",
    "days_yesterday": "Hier",
    "days_at_least_sp": "au moins ",
    "days_at_least_no_trip": "au moins : aucun trajet enregistr\xE9",
    "days_no_trip": "Aucun trajet",
    "days_place_all_day": "{place}, toute la journ\xE9e",
    "days_in_transit": "{dist} - {time} en d\xE9placement",
    "days_steps": "{n} pas",
    "days_place": "Lieu {n}",
    "days_place_unnamed": "Lieu",
    "days_avg": "{v} km/h en moyenne",
    "days_origin_chosen": "Choisi sur le t\xE9l\xE9phone : {chosen}. Le t\xE9l\xE9phone avait devin\xE9 : {guess}.",
    "days_origin_guessed": "Devin\xE9 par le t\xE9l\xE9phone : {guess}. Les corrections se font sur le t\xE9l\xE9phone.",
    "days_gap_day": "Ce jour comporte des interruptions : les totaux sont des minimums (\xAB au moins \xBB).",
    "days_gap_trip": "L'enregistrement comporte une interruption : la distance et la dur\xE9e sont des minimums (\xAB au moins \xBB). L'export est coup\xE9 \xE0 l'interruption.",
    "days_merged": "{n} trajets de la m\xEAme activit\xE9 affich\xE9s en un seul",
    "cal_view_list": "Liste",
    "cal_view_calendar": "Calendrier",
    "cal_prev_month": "Mois pr\xE9c\xE9dent",
    "cal_next_month": "Mois suivant",
    "cal_grid": "Calendrier de {month}, un point par activit\xE9 et par jour",
    "cal_no_trip": "aucun trajet",
    "cal_not_recorded": "rien d'enregistr\xE9",
    "cal_outside": "hors de la p\xE9riode enregistr\xE9e",
    "cal_size_1": "moins de 15 min",
    "cal_size_2": "15 min \xE0 1 h",
    "cal_size_3": "1 \xE0 3 h",
    "cal_size_4": "plus de 3 h",
    "cal_legend_size": "La taille du point indique le temps pass\xE9 :",
    "cal_legend_ring": "Un anneau vide est un jour enregistr\xE9 sans trajet. Un jour sans marque n'a rien d'enregistr\xE9.",
    "cal_open_timeline": "Ouvrir la chronologie",
    "cal_card_hint": "Cliquez de nouveau sur le jour pour ouvrir sa chronologie.",
    "days_day_empty": "Rien d'enregistr\xE9 ce jour-l\xE0.",
    "days_back": "Jours",
    "days_prev": "Jour pr\xE9c\xE9dent",
    "days_next": "Jour suivant",
    "days_show_on_map": "Afficher sur la carte",
    "days_export_gpx": "Exporter en GPX",
    "days_export_range": "Exporter en GPX la p\xE9riode affich\xE9e",
    "mode_walk": "\xC0 pied",
    "mode_run": "Course",
    "mode_bike": "\xC0 v\xE9lo",
    "mode_vehicle": "En v\xE9hicule",
    "mode_train": "En train",
    "mode_bus": "En bus",
    "mode_tram": "En tram",
    "mode_other": "Autre",
    "gap_reason_location_off": "la localisation \xE9tait d\xE9sactiv\xE9e",
    "gap_reason_permission_missing": "l'autorisation de localisation manquait",
    "gap_reason_recording_off": "l'enregistrement \xE9tait d\xE9sactiv\xE9",
    "gap_reason_process_restarted": "l\u2019application a red\xE9marr\xE9",
    "gap_reason_alarm_late": "le t\xE9l\xE9phone \xE9tait en veille",
    "gap_reason_service_overdue": "le t\xE9l\xE9phone \xE9tait en veille",
    "gap_reason_timer_late": "le t\xE9l\xE9phone \xE9tait en veille",
    "gap_reason_no_fix": "aucune position trouv\xE9e",
    "gap_reason_no_gps_fix": "il n'y avait pas de signal GPS",
    "gap_reason_unknown": "raison inconnue",
    "stats_title": "Statistiques",
    "stats_no_phone": "S\xE9lectionnez un t\xE9l\xE9phone associ\xE9 (Murena en direct) pour voir ses statistiques.",
    "stats_empty": "Rien \xE0 afficher pour l'instant.",
    "stats_week": "Semaine",
    "stats_month": "Mois",
    "stats_all": "Tout",
    "stats_last_days": "Les {n} derniers jours",
    "stats_note_gap_one": "{n} jour comportait des interruptions : les totaux sont des minimums (\xAB au moins \xBB).",
    "stats_note_gap_many": "{n} jours comportaient des interruptions : les totaux sont des minimums (\xAB au moins \xBB).",
    "stats_note_guess_one": "{n} trajet est devin\xE9.",
    "stats_note_guess_many": "{n} trajets sont devin\xE9s.",
    "stats_trips": "Trajets : {n}",
    "stats_mean": "Vitesse moyenne {v} km/h",
    "stats_typical": "Habituelle {v} km/h",
    "stats_fast": "Rapide {v} km/h",
    "stats_slow": "Lente {v} km/h",
    "stats_steps_label": "Pas",
    "stats_steps": "{mean} par jour en moyenne - record {best}",
    "parking_popup": "Gar\xE9e \xE0 {at} - \xE0 {dist} de la position du t\xE9l\xE9phone",
    "parking_popup_nodist": "Gar\xE9e \xE0 {at}",
    "parking_group_popup": "Gar\xE9e ici {n} fois : {times}",
    "parking_merge_label": "Grouper les stationnements \xE0 moins de",
    "parking_merge_unit": "m",
    "busy_opening": "Ouverture de la copie du t\xE9l\xE9phone... (la premi\xE8re fois, cela peut prendre environ 30 secondes)",
    "busy_opening_n": "Ouverture de la copie du t\xE9l\xE9phone... {done} mises \xE0 jour lues sur {total}",
    "busy_drawing": "Dessin de la trace ({n} points)...",
    "busy_days": "Chargement des r\xE9sum\xE9s des jours...",
    "busy_days_n": "Chargement des r\xE9sum\xE9s des jours... {done} sur {total}",
    "busy_gpx": "Cr\xE9ation du fichier GPX...",
    "busy_refresh": "Lecture de votre espace de travail...",
    "busy_forget": "Oubli de ce t\xE9l\xE9phone...",
    "busy_import": "Lecture du fichier...",
    "busy_pairing": "Association : enregistrement de la cl\xE9 et ouverture de la copie du t\xE9l\xE9phone...",
    "err_drawing": "Impossible de dessiner la trace : {error}",
    "err_days": "Impossible de charger les r\xE9sum\xE9s des jours ({error}). La trace n'est pas affect\xE9e ; nouvel essai \xE0 la prochaine actualisation.",
    "err_gpx": "Impossible de cr\xE9er le fichier GPX : {error}",
    "err_forget": "Impossible d'oublier compl\xE8tement ce t\xE9l\xE9phone : {error}",
    "err_import": "Impossible de lire le fichier : {error}",
    "find_moment": "Trouver un moment",
    "find_moment_button": "Trouver",
    "find_moment_hint": "Choisissez un jour et une heure dans la p\xE9riode affich\xE9e : la carte va au point enregistr\xE9 le plus proche.",
    "find_moment_empty": "Aucun point enregistr\xE9 sur cette p\xE9riode",
    "find_moment_bad_input": "Saisissez un jour et une heure.",
    "find_moment_outside": "Cette heure est en dehors de la p\xE9riode affich\xE9e. Ce jour-l\xE0, choisissez entre {from} et {to}.",
    "find_moment_outside_period": "Cette heure est en dehors de la p\xE9riode affich\xE9e. Choisissez un moment entre {from} et {to}.",
    "find_moment_exact": "Un point a \xE9t\xE9 enregistr\xE9 exactement \xE0 ce moment.",
    "find_moment_before": "Le point le plus proche est {time} avant le moment demand\xE9.",
    "find_moment_after": "Le point le plus proche est {time} apr\xE8s le moment demand\xE9.",
    "find_moment_gap": "Rien n'a \xE9t\xE9 enregistr\xE9 entre {from} (point {n1}) et {to} (point {n2}).",
    "find_moment_other_side": "De l'autre c\xF4t\xE9 de l'interruption : point {n} \xE0 {time}",
    "find_moment_no_day": "Aucun point n'a \xE9t\xE9 enregistr\xE9 ce jour-l\xE0.",
    "find_moment_still": "Le t\xE9l\xE9phone est rest\xE9 ici de {from} \xE0 {to}, il ne manque donc rien.",
    "find_moment_activity": "Activit\xE9 \xE0 ce moment : {activity}",
    "find_moment_act_walk": "\xE0 pied",
    "find_moment_act_run": "course",
    "find_moment_act_bike": "\xE0 v\xE9lo",
    "find_moment_act_vehicle": "en v\xE9hicule",
    "find_moment_act_rest": "au repos",
    "find_moment_act_parking": "stationnement",
    "find_moment_popup": "Point {n}, {at}",
    "find_moment_accuracy": "pr\xE9cision d'environ {m} m",
    "trace_gap_reason": "Avant ce point : {reason}",
    "trace_gap_reason_process_restarted": "l'application avait \xE9t\xE9 arr\xEAt\xE9e par le syst\xE8me ou par vous, puis red\xE9marr\xE9e",
    "trace_gap_reason_alarm_late": "le syst\xE8me a d\xE9livr\xE9 le r\xE9veil en retard (mode veille, mise en veille de l'application ou optimisation de la batterie)",
    "trace_gap_reason_service_overdue": "le minuteur de l'application ne s'est pas ex\xE9cut\xE9 en veille profonde, le r\xE9veil du syst\xE8me a pris le relais",
    "trace_gap_reason_timer_late": "le t\xE9l\xE9phone \xE9tait en veille profonde et le minuteur de l'application s'est ex\xE9cut\xE9 en retard",
    "trace_gap_reason_location_off": "la localisation \xE9tait d\xE9sactiv\xE9e",
    "trace_gap_reason_permission_missing": "l'autorisation de localisation manquait",
    "trace_gap_reason_recording_off": "l'enregistrement \xE9tait d\xE9sactiv\xE9",
    "trace_gap_reason_no_fix": "aucune position exploitable n'a pu \xEAtre mesur\xE9e",
    "trace_gap_reason_no_gps_fix": "il n'y avait pas de signal GPS",
    "trace_gap_reason_unknown": "raison inconnue",
    "gpx_done": "{name} t\xE9l\xE9charg\xE9 : {tracks} trace(s)",
    "gpx_parts": ", export\xE9 en {parts} parties (l'enregistrement comporte une interruption)",
    "gpx_local": ". Rien n'a \xE9t\xE9 envoy\xE9.",
    "gpx_none_day": "Aucun point de trace pour ce jour sur cet ordinateur : rien \xE0 exporter.",
    "gpx_none_trip": "Aucun point de trace pour ce trajet sur cet ordinateur : rien \xE0 exporter.",
    "gpx_none_range": "Aucun point de trace dans la p\xE9riode affich\xE9e : rien \xE0 exporter.",
    "ui_doc_title": "HopMap Viewer \u2014 trace locale",
    "ui_brand_sub": "la trace de votre t\xE9l\xE9phone, bond apr\xE8s bond",
    "ui_collapse_panel": "Replier le panneau",
    "ui_collapse_left": "Replier le panneau de gauche",
    "ui_collapse_right": "Replier le panneau de droite",
    "ui_show_left": "Afficher le panneau de gauche",
    "ui_show_right": "Afficher le panneau de droite",
    "ui_tab_live": "\u{1F438} Murena en direct",
    "ui_tab_import": "\u{1F4E5} Importer",
    "ui_import_summary": "Importer une sauvegarde du t\xE9l\xE9phone",
    "ui_import_hint": "Chargez un export <code>hopmap-backup-*.json</code> de l'application Android (R\xE9glages \u2192 Exporter une sauvegarde de diagnostic ; un <code>findme-backup-*.json</code> de l'ancienne application FindMe convient aussi), ou une trace GeoJSON en clair. S'il contient une trace, elle est affich\xE9e sur la carte (couches filtr\xE9e et brute, \u2190 \u2192 pour parcourir les points). L'actualisation en direct depuis le dossier Murena est suspendue dans ce mode.",
    "ui_history_summary": "Imports r\xE9cents (chemins locaux)",
    "ui_history_hint": "Visionneuse de bureau : chemins des fichiers d\xE9j\xE0 import\xE9s, enregistr\xE9s sur cet ordinateur. Cliquez sur l'un d'eux pour le recharger.",
    "ui_loading": "chargement\u2026",
    "ui_pair_intro": "Associez votre t\xE9l\xE9phone une fois, puis la trace s'ouvre toute seule. Rien ne quitte cet ordinateur, hormis les tuiles de la carte et les appels \xE0 votre propre compte Murena.",
    "pair_button": "\u{1F517} Associer cet ordinateur \xE0 mon t\xE9l\xE9phone",
    "pair_button_another": "\u{1F517} Associer un autre t\xE9l\xE9phone",
    "ui_disconnect": "Se d\xE9connecter",
    "ui_pair_warning": "\u26A0 Cet ordinateur n'est pas encore associ\xE9 \xE0 votre t\xE9l\xE9phone. Si vous perdez votre t\xE9l\xE9phone, vous ne pourrez pas voir d'ici o\xF9 il se trouve. Associez-le maintenant, tant que vous l'avez.",
    "ui_rename_label": "Nom de ce t\xE9l\xE9phone (conserv\xE9 sur cet ordinateur uniquement) :",
    "ui_save": "Enregistrer",
    "ui_cancel": "Annuler",
    "ui_rename_hint": "Laissez vide pour utiliser le nom envoy\xE9 par le t\xE9l\xE9phone.",
    "ui_group": "Groupe",
    "ui_group_hint": "La derni\xE8re position de chaque membre, comme sur la carte de votre t\xE9l\xE9phone. Cet ordinateur est un \xE9cran de plus qui les montre ; il n'en enregistre aucune.",
    "group_member": "Membre",
    "group_member_of": "Membre de {group}",
    "group_ago": "position d'il y a {ago}",
    "group_days_ago": "position d'il y a {n} jours",
    "group_dated": "position horodat\xE9e {at}",
    "group_late": "Votre t\xE9l\xE9phone n'a rien envoy\xE9 sur le groupe depuis {at} : il est peut-\xEAtre \xE9teint ou sans r\xE9seau. Les membres ont peut-\xEAtre des positions plus r\xE9centes.",
    "group_empty": "Aucun autre membre ne partage sa position en ce moment.",
    "group_pick_title": "Centrer la carte sur ce membre",
    "group_older": "Le serveur a renvoy\xE9 une copie plus ancienne du groupe : elle a \xE9t\xE9 refus\xE9e. Ce qui \xE9tait d\xE9j\xE0 affich\xE9 reste jusqu'\xE0 ce que le t\xE9l\xE9phone envoie une nouvelle copie.",
    "group_unreadable": "Le groupe envoy\xE9 par votre t\xE9l\xE9phone ne s'ouvre pas. Ce qui \xE9tait d\xE9j\xE0 affich\xE9 reste jusqu'\xE0 ce que le t\xE9l\xE9phone envoie une nouvelle copie.",
    "ui_phones": "T\xE9l\xE9phones",
    "ui_phones_hint": "L'\u0153il affiche ou masque un t\xE9l\xE9phone sur la carte. Cliquez sur un t\xE9l\xE9phone pour le s\xE9lectionner : ses d\xE9tails, le parcours \u2190 \u2192 et les phases fournies par le t\xE9l\xE9phone apparaissent \xE0 droite.",
    "ui_folders": "Dossiers",
    "ui_device": "Appareil :",
    "ui_rename_btn": "\u270E Renommer",
    "ui_rename_selected_title": "Renommer le t\xE9l\xE9phone s\xE9lectionn\xE9 (conserv\xE9 sur cet ordinateur uniquement)",
    "ui_autorefresh": "Actualisation automatique toutes les 30 s.",
    "ui_refresh": "Actualiser",
    "ui_geojson_summary": "GeoJSON (parcourir la trace avec \u2190 \u2192)",
    "ui_advanced": "\u2699 Avanc\xE9",
    "ui_forget_phone": "\u{1F5D1} Oublier ce t\xE9l\xE9phone",
    "ui_forget_phone_title": "Supprimer de cet ordinateur la cl\xE9 du t\xE9l\xE9phone s\xE9lectionn\xE9 (les autres t\xE9l\xE9phones associ\xE9s restent)",
    "ui_forget_account": "\u{1F5D1} Oublier le compte enregistr\xE9",
    "ui_forget_account_title": "Supprimer la cl\xE9 d'association et l'identifiant Murena enregistr\xE9s dans le trousseau du syst\xE8me",
    "ui_phones_diag_hint": "T\xE9l\xE9phones (copiez ceci si quelque chose semble anormal) :",
    "ui_phones_diag_aria": "Diagnostic des t\xE9l\xE9phones",
    "ui_compare_phones": "\u2696\uFE0F Comparer des t\xE9l\xE9phones",
    "ui_compare_hint": "Choisissez les 2 fichiers JSON de sauvegarde : la r\xE9f\xE9rence (t\xE9l\xE9phone de d\xE9veloppement) et le t\xE9l\xE9phone \xE0 comparer.",
    "ui_reference": "R\xE9f\xE9rence :",
    "ui_compared": "Compar\xE9 :",
    "ui_view_map": "\u{1F5FA} Carte",
    "ui_view_analysis": "\u{1F4CB} Analyse de la sauvegarde",
    "ui_view_phases": "\u{1F9ED} Phases",
    "ui_view_days": "\u{1F4C5} Jours",
    "ui_view_stats": "\u{1F4CA} Statistiques",
    "ui_follow_title": "Suivre la derni\xE8re position",
    "ui_live_title": "N'afficher que la derni\xE8re position de ce t\xE9l\xE9phone (vue en direct) ; appuyez de nouveau pour toute la trace",
    "ui_live_aria": "Vue en direct : derni\xE8re position uniquement",
    "ui_fit_title": "Cadrer la carte sur toute la trace",
    "ui_zoom_in": "Zoom avant",
    "ui_zoom_out": "Zoom arri\xE8re",
    "ui_empty_title": "Pas encore de trace sur l'\xE9tang",
    "ui_empty_text": "Associez une fois cet ordinateur \xE0 votre t\xE9l\xE9phone : sa trace appara\xEEt ici, chiffr\xE9e de bout en bout. Si vous perdez votre t\xE9l\xE9phone, c'est ainsi que vous le retrouvez.",
    "ui_empty_pair": "\u{1F517} Associer mon t\xE9l\xE9phone",
    "ui_empty_import": "ou importer un fichier de sauvegarde",
    "ui_play_title": "Lecture / pause",
    "ui_play_aria": "Lancer ou mettre en pause la relecture",
    "ui_seek_aria": "Position de la relecture",
    "ui_speed_title": "Vitesse de relecture",
    "ui_show_reference": "\u{1F441} afficher la r\xE9f\xE9rence",
    "ui_show_compared": "\u{1F441} afficher le compar\xE9",
    "ui_right_title": "Trace et point",
    "mode_badge_live": "\u{1F438} murena en direct",
    "ui_watch_button": "\u{1F4CD} Demander la position maintenant",
    "ui_filtered": "Trace filtr\xE9e",
    "ui_raw": "Brute",
    "ui_range_aria": "P\xE9riode",
    "ui_from": "Du",
    "ui_to": "Au",
    "ui_range_1h_title": "Derni\xE8re heure de la trace",
    "ui_range_24h_title": "Derni\xE8res 24 heures de la trace",
    "ui_range_all": "Tout",
    "ui_range_all_title": "Afficher toute la trace",
    "ui_color_activity": "\u{1F3A8} Colorer les bonds par activit\xE9",
    "ui_color_activity_title": "Colorer chaque bond selon l'activit\xE9 enregistr\xE9e par le t\xE9l\xE9phone",
    "ui_show_nongps": "Afficher les points non GPS / impr\xE9cis",
    "ui_show_nongps_title": "Dessiner aussi les points que le t\xE9l\xE9phone n'a pas mesur\xE9s par GPS (r\xE9seau, fusionn\xE9e) et les points impr\xE9cis (pr\xE9cision au-del\xE0 de 100 m). Masqu\xE9s par d\xE9faut ; la num\xE9rotation des points ne change pas.",
    "ui_park_title": "Les rep\xE8res de stationnement de la vue de la trace plus proches les uns des autres que cette distance sont r\xE9unis en un seul ; sa bulle liste les heures. 0 = ne jamais grouper.",
    "ui_rejected": "\u26A0 Points rejet\xE9s",
    "ui_download_geojson": "\u2B07 T\xE9l\xE9charger le GeoJSON (d\xE9chiffr\xE9, local)",
    "ui_export_gpx_range": "\u2B07 Exporter en GPX (p\xE9riode affich\xE9e)",
    "ui_export_gpx_range_title": "GPX 1.1 des points affich\xE9s sur la carte (p\xE9riode ci-dessus). Une interruption commence un nouveau segment. Rien n'est envoy\xE9.",
    "ui_kbd_hint": "<kbd>\u2190</kbd> <kbd>\u2192</kbd> (carte active) parcourent les points de la trace s\xE9lectionn\xE9e. Le bouton des points rejet\xE9s n'est disponible qu'en mode brut.",
    "point_none": "Aucun point s\xE9lectionn\xE9 \u2014 utilisez \u2190 \u2192 ou cliquez sur un point de la carte.",
    "ui_pair_modal_title": "\u{1F517} Associer cet ordinateur \xE0 votre t\xE9l\xE9phone",
    "ui_modal_cancel": "\u2716 Annuler",
    "ui_close": "Fermer",
    "not_connected": "(non connect\xE9)",
    "err_listing_damaged": "La liste de vos fichiers sur Murena est arriv\xE9e ab\xEEm\xE9e ou coup\xE9e. Ce qui \xE9tait affich\xE9 reste ; nouvel essai \xE0 la prochaine actualisation.",
    "err_workspace": "Impossible de lire votre espace de travail ({error}). Nouvel essai \xE0 la prochaine actualisation.",
    "tree_unlisted": " (non list\xE9 : la visionneuse ne le lit pas)",
    "tree_show_device": "Cliquez pour afficher cet appareil sur la carte",
    "tree_sealed_badge": "scell\xE9 pour cet ordinateur",
    "size_kb": "{n} Ko",
    "dev_tag_paired": "  \u2714 associ\xE9",
    "dev_tag_not_paired": "  (non associ\xE9)",
    "dev_tag_copy_missing": "  (pas de copie pour la visionneuse : non associ\xE9)",
    "dev_tag_key_stale": "  (la cl\xE9 n'ouvre plus la copie)",
    "snapshot_as_of": "trace au {at}",
    "deltas_ignored": " ({n} fichier(s) delta ignor\xE9(s) : cette copie n'a pas de baseId, elle n'est donc mise \xE0 jour qu'une fois par jour)",
    "stale_warning": " \u26A0 derni\xE8re mise \xE0 jour du t\xE9l\xE9phone il y a {h} h (le t\xE9l\xE9phone n'envoie que lorsqu'il a du nouveau : il est peut-\xEAtre simplement inactif ou hors ligne)",
    "not_paired_yet": "Cet ordinateur n'est pas encore associ\xE9 : associez-le \xE0 votre t\xE9l\xE9phone (\u{1F517}) pour lire la trace.",
    "not_paired_phone": "{name} est un t\xE9l\xE9phone auquel cet ordinateur n'est pas associ\xE9. Utilisez \xAB Associer un autre t\xE9l\xE9phone \xBB (\u{1F517}) pour l'ajouter.",
    "err_read_trace": "Impossible de lire la trace de {name} : {error}. Nouvel essai \xE0 la prochaine actualisation.",
    "err_copy_incomplete": "La copie de {name} sur le serveur est vide ou incompl\xE8te. Elle sera relue quand le t\xE9l\xE9phone la remplacera.",
    "err_key_stale": "La cl\xE9 enregistr\xE9e n'ouvre plus la trace de ce t\xE9l\xE9phone (il a probablement \xE9t\xE9 associ\xE9 \xE0 un autre ordinateur). Utilisez Avanc\xE9 > \xAB Oublier ce t\xE9l\xE9phone \xBB, puis associez-le de nouveau (\u{1F517}). Pas de nouvel essai tant que le fichier ne change pas.",
    "older_copy": "Le serveur a renvoy\xE9 une copie plus ancienne des donn\xE9es de ce t\xE9l\xE9phone : elle a \xE9t\xE9 refus\xE9e. Ce qui \xE9tait d\xE9j\xE0 affich\xE9 reste \xE0 l'\xE9cran jusqu'\xE0 ce que le t\xE9l\xE9phone envoie une nouvelle copie.",
    "data_mode_minimum": "Ce t\xE9l\xE9phone ne partage que sa derni\xE8re position.",
    "data_mode_minimum_group": "Ce t\xE9l\xE9phone ne partage que sa derni\xE8re position et celles de son groupe.",
    "data_mode_position": "Position du {at}.",
    "data_mode_no_position": "Aucune position re\xE7ue pour l'instant.",
    "data_mode_old_trace": "La trace sur la carte est plus ancienne, jusqu'au {at} : elle ne montre pas o\xF9 est le t\xE9l\xE9phone maintenant.",
    "data_mode_short": "derni\xE8re position seulement",
    "data_mode_short_group": "derni\xE8re position et groupe",
    "trace_status": "Trace {n} pt(s) / {raw} \u2014 {snapshot}",
    "trace_raw_on_phone": "la trace brute reste sur le t\xE9l\xE9phone",
    "trace_raw_count": "brute {n} pt(s)",
    "animal_frog": "Grenouille",
    "animal_toad": "Crapaud",
    "animal_tadpole": "T\xEAtard",
    "animal_treefrog": "Rainette",
    "animal_frog_red": "Grenouille rouge",
    "animal_toad_teal": "Crapaud turquoise",
    "animal_tadpole_pink": "T\xEAtard rose",
    "animal_treefrog_slate": "Rainette ardoise",
    "diag_none": "(aucun dossier de t\xE9l\xE9phone sur le serveur, aucune association enregistr\xE9e)",
    "phone_not_paired": "non associ\xE9",
    "phone_copy_missing": "associ\xE9 auparavant, mais le dossier ne contient aucune copie pour la visionneuse : non associ\xE9",
    "phone_key_stale": "la cl\xE9 enregistr\xE9e n'ouvre plus sa copie",
    "phone_gone": "N'est plus sur le serveur",
    "btn_pair_short": "\u{1F517} Associer",
    "btn_pair_short_title": "Associer cet ordinateur \xE0 un t\xE9l\xE9phone",
    "btn_forget_short": "\u{1F5D1} Oublier",
    "btn_forget_short_title": "Supprimer de cet ordinateur la cl\xE9 enregistr\xE9e de ce t\xE9l\xE9phone",
    "rename_title": "Renommer ce t\xE9l\xE9phone (conserv\xE9 sur cet ordinateur uniquement)",
    "rename_aria": "Renommer {name}",
    "rename_placeholder": "p. ex. T\xE9l\xE9phone d'Anna",
    "dev_selected": "s\xE9lectionn\xE9",
    "dev_as_of": "au {at}",
    "dev_show_title": "Afficher sur la carte",
    "dev_hide_title": "Masquer sur la carte",
    "dev_show_aria": "Afficher {name} sur la carte",
    "dev_hide_aria": "Masquer {name} sur la carte",
    "dev_pick_title": "S\xE9lectionner ce t\xE9l\xE9phone : d\xE9tails, parcours \u2190 \u2192, phases",
    "forgot_unpaired": "Cl\xE9 d'un t\xE9l\xE9phone qui n'est plus associ\xE9 supprim\xE9e.",
    "forgot_key": "Cl\xE9 de ce t\xE9l\xE9phone supprim\xE9e de cet ordinateur.",
    "forgot_account": "Compte enregistr\xE9 oubli\xE9 : la cl\xE9 d'association et l'identifiant Murena ont \xE9t\xE9 supprim\xE9s de cet ordinateur.",
    "pad_not_gps": " ({provider}, pas GPS)",
    "pad_coarse": " (impr\xE9cis)",
    "popup_accuracy": "pr\xE9cision \xB1{m} m",
    "popup_source": "source : {source}",
    "popup_newer": "Un relev\xE9 plus r\xE9cent mais moins pr\xE9cis (#{n}, {at}{acc}) n'est pas affich\xE9.",
    "current_position": "Position actuelle",
    "invalid_time": "heure non valide",
    "seen_last": "vu pour la derni\xE8re fois \xE0 {at}",
    "seen_measured": "position mesur\xE9e \xE0 {at}",
    "gj_filtered": "// trace filtr\xE9e \u2014 {n} pt(s)",
    "gj_steps_click": " \u2014 \u2190 \u2192 parcourt ici (cliquez sur un point de la carte pour y aller)",
    "gj_raw": "// mesures brutes \u2014 {n} pt(s) (points rejet\xE9s compris)",
    "gj_steps": " \u2014 \u2190 \u2192 parcourt ici",
    "tip_rejected": " \u2014 REJET\xC9",
    "tip_provisional": " (+{n} provisoire(s))",
    "kind_raw": "brute",
    "kind_filtered": "filtr\xE9e",
    "point_status": "Point #{n} ({i}/{total}, {kind}) \u2014 {at}",
    "point_status_acc": ", pr\xE9cision \xB1{m} m",
    "point_status_rejected": " \u2014 rejet\xE9 par le filtre",
    "pi_no_props": "(aucune propri\xE9t\xE9)",
    "pi_source": "source",
    "pi_number": "num\xE9ro",
    "pi_row_phone": "ligne enregistr\xE9e par le t\xE9l\xE9phone",
    "pi_row_time": "par heure, \xE0 partir de 1",
    "pi_activity": "activit\xE9 : {label}",
    "pi_prev": "\u2190 pr\xE9c\xE9dent :",
    "pi_next": "suivant \u2192 :",
    "pi_first": "(premier point)",
    "pi_last": "(dernier point)",
    "pi_single": "point unique \u2014 ni pr\xE9c\xE9dent ni suivant",
    "pi_rejected_vs": "\u26A0 rejet\xE9 par rapport au point conserv\xE9",
    "pi_distance": " \u2014 distance",
    "pi_rejected_noref": "\u26A0 rejet\xE9 \u2014 aucun point conserv\xE9 pr\xE9c\xE9dent \xE0 comparer",
    "pi_prov_one": "{n} relev\xE9 provisoire avant ce point final :",
    "pi_prov_many": "{n} relev\xE9s provisoires avant ce point final :",
    "pi_from_final": " du point final",
    "pi_prov_rejected": " \xB7 rejet\xE9",
    "pi_head_raw": "Point brut {i}/{n}",
    "pi_head_filtered": "Point filtr\xE9 {i}/{n}",
    "pi_btn_rejected": "\u26A0 rejet\xE9 par le filtre",
    "pi_btn_kept": "\u2714 conserv\xE9 dans la trace",
    "pi_lat": "latitude",
    "pi_lon": "longitude",
    "raw_on_phone": "Les mesures brutes restent sur le t\xE9l\xE9phone : ce t\xE9l\xE9phone ne les envoie plus, il n'y a donc rien \xE0 afficher dans la vue brute.",
    "raw_only_provisional": "Aucun point brut final pour cette trace (seulement des relev\xE9s provisoires)",
    "raw_none": "Aucun point brut pour cette trace",
    "dl_nothing": "Rien \xE0 t\xE9l\xE9charger \u2014 ouvrez ou importez d'abord une trace",
    "dl_done": "{name} t\xE9l\xE9charg\xE9 \u2014 {n} point(s) filtr\xE9s + {m} uniquement bruts, d\xE9chiffr\xE9s sur cet ordinateur",
    "map_raw_tip": "brut {at}",
    "map_rejected_tip": "rejet\xE9 {at}",
    "range_info": "{n} point(s) de trace sur {total} dans cette p\xE9riode",
    "range_info_empty": ": rien ici, \xE9largissez la p\xE9riode ou appuyez sur Tout",
    "imported_points": "{n} point(s) import\xE9s de {name}",
    "imported_skipped": " ({n} ignor\xE9s : pas un point avec des coordonn\xE9es valides)",
    "err_not_backup": "\xC9chec de l'import : ce n'est pas une sauvegarde HopMap (ou FindMe) (app.name/exportedAt manquant)",
    "backup_imported_trace": "Sauvegarde import\xE9e : {name} \u2014 trace affich\xE9e ({filtered} pts filtr\xE9s / {raw} bruts), {events} \xE9v\xE9nements",
    "backup_imported_notrace": "Sauvegarde import\xE9e : {name} ({version}, {events} \xE9v\xE9nements) \u2014 aucune trace dans cet export",
    "err_backup_json": "\xC9chec de l'import de la sauvegarde : JSON non valide ({error})",
    "err_import_json": "\xC9chec de l'import : JSON non valide ({error})",
    "history_none": "aucun pour l'instant",
    "err_history_read": "Impossible de lire {path} \u2014 d\xE9plac\xE9 ou supprim\xE9 ?",
    "badge_import": "\u{1F4E5} import de sauvegarde",
    "import_mode_status": "Mode import \u2014 chargez une sauvegarde JSON pour l'afficher",
    "act_walk": "\xC0 pied",
    "act_run": "Course",
    "act_bike": "\xC0 v\xE9lo",
    "act_vehicle": "En v\xE9hicule",
    "act_rest": "Repos",
    "act_parking": "Stationnement",
    "act_unknown": "Inconnue",
    "phase_distance": "distance {d}",
    "phase_moving": "en mouvement {time}",
    "phase_ends_parking": "se termine par un stationnement",
    "phase_whole_trip": "(pour tout le trajet regroup\xE9)",
    "phase_confidence": "confiance {n} %",
    "phase_refined": "affin\xE9e",
    "phase_user": "d\xE9finie par vous",
    "phases_trace_raw": "trace brute (points finaux, provisoires exclus)",
    "phases_trace_filtered": "trace filtr\xE9e (points conserv\xE9s uniquement)",
    "phases_title": "\u{1F9ED} Phases \u2014 {trace}",
    "phases_no_points": "Aucun point : ouvrez la trace scell\xE9e ou importez une sauvegarde contenant une trace.",
    "phases_none_note": "Cette trace n'a pas de phases fournies par l'application (enregistr\xE9e par une ancienne version)",
    "phases_pts": "{n} pts",
    "phases_summary": "{points} point(s) \u2192 {phases} phase(s), dans l'ordre chronologique, telles que le t\xE9l\xE9phone les fournit : une phase est une suite de points ayant le m\xEAme identifiant de phase. L'activit\xE9, la confiance et les chiffres viennent du t\xE9l\xE9phone ; cette page ne mesure rien.",
    "phases_summary_days": " La distance et le temps en mouvement apparaissent quand les r\xE9sum\xE9s des jours sont activ\xE9s dans l'application.",
    "phases_none_in_phase": "Le t\xE9l\xE9phone n'a plac\xE9 aucun point dans une phase (tous les points sont \xAB sans phase \xBB).",
    "phases_click_title": "Cliquez pour isoler cette phase sur la carte",
    "phases_dock_title": "\u{1F9ED} Phases",
    "phases_dock_hint": "(cliquez pour isoler sur la carte)",
    "phase_isolated": "Phase #{n} \u2014 seuls ses {count} point(s) sont affich\xE9s sur la carte (cliquez de nouveau pour r\xE9tablir)",
    "phase_detail_title": "\u{1F9ED} Phase #{n}",
    "phase_reset": "\u21BA R\xE9initialiser \u2014 afficher toutes les phases",
    "phase_says": "Ce que dit le t\xE9l\xE9phone",
    "phase_period": "P\xE9riode",
    "phase_points": "Points",
    "phase_label": "Libell\xE9",
    "phase_numbers": "Chiffres du t\xE9l\xE9phone",
    "phase_points_of": "Points de cette phase ({n})",
    "col_datetime": "date et heure",
    "col_accuracy": "pr\xE9cision",
    "col_interval": "intervalle d'\xE9chantillonnage",
    "col_latlon": "lat, lon",
    "an_slow": "Relev\xE9s lents (moyenne {avg}) : la carte se met \xE0 jour avec retard apr\xE8s chaque actualisation.",
    "an_reused": "{pct} % des positions sont une derni\xE8re position connue r\xE9utilis\xE9e (\xE2ge moyen {age} s) : les rep\xE8res peuvent \xEAtre en retard sur la position r\xE9elle.",
    "an_low_acc": "Faible pr\xE9cision (moyenne \xB1{m} m) : grands cercles d'incertitude, trace bruit\xE9e.",
    "an_gps_off": "GPS d\xE9sactiv\xE9 : relev\xE9s par le r\xE9seau seul \u2192 pr\xE9cision de plusieurs km au d\xE9marrage \xE0 froid.",
    "an_no_accel": "Pas d'acc\xE9l\xE9rom\xE8tre : la d\xE9tection de mouvement se limite \xE0 la vitesse GPS \u2192 intervalles adaptatifs plus grossiers.",
    "an_offline": "{n} cycle(s) hors ligne : les positions ont \xE9t\xE9 mises en attente puis envoy\xE9es plus tard (interruptions possibles).",
    "an_daemon": "{n} publication(s) par le service d'arri\xE8re-plan : l'enregistrement a fonctionn\xE9 application ferm\xE9e.",
    "an_errors": "{n} ligne(s) d'erreur dans le journal.",
    "an_recording_off": "L'enregistrement \xE9tait D\xC9SACTIV\xC9 au moment de l'export.",
    "an_none": "aucun",
    "trig_full": "actualisation GPS \u2014 cycle complet",
    "trig_on_demand": "actualisation GPS \u2014 cycle complet (\xE0 la demande)",
    "trig_motion": "actualisation GPS \u2014 cycle de mouvement (sauf anti-rebond)",
    "trig_label_only": "pas de GPS \u2014 mise \xE0 jour du libell\xE9 de mouvement ou de l'intervalle",
    "trig_recording_only": "enregistrement uniquement \u2014 pas de GPS",
    "trig_info_only": "information seule \u2014 aucun d\xE9clenchement",
    "trig_heartbeat": "pas de relev\xE9 GPS \u2014 nouvelle publication de la position conserv\xE9e",
    "trig_motion_after": "cycle de mouvement ex\xE9cut\xE9 \u2014 point GPS enregistr\xE9 apr\xE8s l'\xE9v\xE9nement",
    "trig_debounced_before": "anti-rebond \u2014 un cycle a eu lieu {s} s avant, aucun point GPS apr\xE8s",
    "trig_debounced": "aucun point GPS enregistr\xE9 (anti-rebond ou relev\xE9 \xE9chou\xE9)",
    "trig_refresh_after": "actualisation GPS \u2014 point enregistr\xE9 apr\xE8s l'\xE9v\xE9nement",
    "trig_refresh_none": "aucun point GPS enregistr\xE9 apr\xE8s l'\xE9v\xE9nement",
    "an_pts": "{n} pt(s) : ",
    "an_no_trace": "aucune trace dans la sauvegarde",
    "an_title": "\u{1F4CB} Analyse de la sauvegarde \u2014 {name}",
    "an_device": "Appareil et application",
    "an_app": "Application",
    "an_app_value": "{name} {version} (build {code})",
    "an_exported": "Export\xE9e le",
    "an_phone": "T\xE9l\xE9phone",
    "an_performance": "Performances",
    "an_performance_value": "{ram} Mo de RAM \xB7 {cores} c\u0153urs \xB7 {sensors} capteurs \xB7 acc\xE9l\xE9rom\xE8tre {accel}",
    "yes": "oui",
    "no_upper": "NON",
    "on": "activ\xE9",
    "off_upper": "D\xC9SACTIV\xC9",
    "an_providers": "Sources de localisation",
    "an_providers_value": "GPS {gps} \xB7 r\xE9seau {net}",
    "an_measured": "Positions mesur\xE9es (d'apr\xE8s le journal de diagnostic)",
    "an_fresh": "Relev\xE9s frais",
    "an_fresh_value": "{n} \u2014 latence moyenne {avg} (max {max}), pr\xE9cision moyenne \xB1{acc} m",
    "an_fix_providers": "Sources des relev\xE9s",
    "an_reused_label": "Derni\xE8res positions r\xE9utilis\xE9es",
    "an_reused_value": "{n} (\xE2ge moyen {age} s, max {max} s)",
    "an_offline_label": "Cycles hors ligne / arri\xE8re-plan / erreurs",
    "an_events": "\xC9v\xE9nements",
    "an_events_title": "\xC9v\xE9nements \u2014 date et type ({n})",
    "col_date": "Date",
    "col_type": "Type",
    "col_triggers": "D\xE9clenche",
    "col_detail": "D\xE9tail",
    "col_points": "Point(s) associ\xE9(s)",
    "an_no_events": "Aucun \xE9v\xE9nement dans cette sauvegarde \u2014 activez la cat\xE9gorie \xAB \xE9v\xE9nements \xBB dans l'export de l'application.",
    "an_settings": "R\xE9glages de l'application \xE0 l'export",
    "an_retention": "Conservation",
    "an_days": "{n} jours",
    "an_intervals": "Intervalles d'actualisation",
    "an_intervals_value": "en v\xE9hicule {v} \xB7 \xE0 pied {w} \xB7 \xE0 l'arr\xEAt {s}",
    "an_recording_active": "Enregistrement actif",
    "an_means": "\u2192 Ce que cela implique pour les r\xE9sultats de HopMap",
    "an_nothing": "Rien d'anormal d\xE9tect\xE9.",
    "bool_true": "oui",
    "bool_false": "non",
    "cmp_title": "\u2696\uFE0F Comparaison : {ref} (r\xE9f\xE9rence) et {cmp}",
    "cmp_hint": "Les cases surlign\xE9es en jaune diff\xE8rent entre les deux t\xE9l\xE9phones \u2014 ce sont les causes probables d'un comportement diff\xE9rent de HopMap.",
    "cmp_metric": "Mesure",
    "cmp_reference": "R\xE9f\xE9rence ({name})",
    "cmp_compared": "Compar\xE9 ({name})",
    "cmp_app_version": "Version de l'application",
    "cmp_device": "Appareil",
    "cmp_android": "Android / API",
    "cmp_ram": "RAM (Mo)",
    "cmp_cores": "C\u0153urs du processeur",
    "cmp_sensors": "Capteurs",
    "cmp_accel": "Acc\xE9l\xE9rom\xE8tre",
    "cmp_gps": "Source GPS activ\xE9e",
    "cmp_latency": "Latence moyenne des relev\xE9s",
    "cmp_accuracy": "Pr\xE9cision moyenne (m)",
    "cmp_offline": "Cycles hors ligne",
    "cmp_daemon": "Publications en arri\xE8re-plan",
    "cmp_errors": "Erreurs du journal",
    "cmp_retention": "Conservation (jours)",
    "cmp_intervals": "Intervalles v\xE9hicule/\xE0 pied/arr\xEAt",
    "cmp_pick": "Choisissez ci-dessus les 2 fichiers JSON de sauvegarde (r\xE9f\xE9rence = t\xE9l\xE9phone de d\xE9veloppement, compar\xE9 = autre t\xE9l\xE9phone).",
    "role_reference": "r\xE9f\xE9rence",
    "role_compared": "compar\xE9",
    "role_badge": "affich\xE9 : {role} \u2014 {name}",
    "displaying": "Affichage ({role}) : {name}",
    "displaying_trace": " (trace {filtered}/{raw} pts)",
    "displaying_no_trace": " (aucune trace dans cet export)",
    "connecting": "Connexion\u2026",
    "creds_required": "adresse e-mail et mot de passe d'application requis",
    "connected": "Connect\xE9 \u2714 \u2014 {login}",
    "connect_failed": "\xC9chec de la connexion : {error}",
    "dav_403": "La visionneuse locale a refus\xE9 la requ\xEAte : ouvrez la visionneuse avec le lien affich\xE9 par \xAB npm start \xBB (il contient la cl\xE9 de ce lancement), ou utilisez la visionneuse de bureau.",
    "dav_401": "Murena a refus\xE9 l'adresse e-mail ou le mot de passe d'application (erron\xE9 ou r\xE9voqu\xE9). Cr\xE9ez un nouveau mot de passe d'application dans Murena \u2192 R\xE9glages \u2192 S\xE9curit\xE9.",
    "dav_502": "Impossible de joindre Murena ({error}). V\xE9rifiez votre connexion et r\xE9essayez.",
    "network_error_word": "erreur r\xE9seau",
    "disconnected": "D\xE9connect\xE9.",
    "pair_step1": "\xC9tape 1 sur 4 \u2014 Connectez-vous \xE0 votre compte Murena",
    "pair_step1_hint_keychain": "Adresse e-mail Murena et <b>mot de passe d'application</b> (Murena \u2192 R\xE9glages \u2192 S\xE9curit\xE9). Utilis\xE9s uniquement pour acc\xE9der \xE0 votre propre espace de travail via TLS ; conserv\xE9s dans le trousseau de cet ordinateur.",
    "pair_step1_hint_memory": "Adresse e-mail Murena et <b>mot de passe d'application</b> (Murena \u2192 R\xE9glages \u2192 S\xE9curit\xE9). Utilis\xE9s uniquement pour acc\xE9der \xE0 votre propre espace de travail via TLS ; conserv\xE9s en m\xE9moire seulement.",
    "signin_text": "Votre navigateur ouvre la page de Murena. HopMap Viewer ne voit jamais votre mot de passe : il en re\xE7oit un \xE0 lui, que vous pouvez retirer dans les r\xE9glages de votre compte.",
    "signin_button": "Se connecter avec le navigateur",
    "signin_wait": "Terminez dans votre navigateur, puis revenez ici.",
    "signin_wait_hint": "Connectez-vous si la page le demande, puis autorisez l\u2019acc\xE8s de HopMap Viewer.",
    "signin_back": "Retour",
    "signin_typed": "Ou saisir un mot de passe d\u2019application",
    "signin_typed_button": "Se connecter avec ce mot de passe",
    "signin_err_offline": "Murena est injoignable. V\xE9rifiez votre connexion et r\xE9essayez.",
    "signin_err_address": "Cette adresse de serveur est inutilisable : elle doit commencer par https://.",
    "signin_err_browser": "Votre navigateur n\u2019a pas pu \xEAtre ouvert. Vous pouvez saisir un mot de passe d\u2019application.",
    "signin_err_late": "Rien n\u2019est venu du navigateur en 20 minutes. R\xE9essayez.",
    "signin_err_local": "La connexion n\u2019a pas pu \xEAtre termin\xE9e sur cet ordinateur : rien n\u2019en a \xE9t\xE9 conserv\xE9. R\xE9essayez.",
    "signin_err_server": "Ce serveur n\u2019a pas r\xE9pondu comme pr\xE9vu \xE0 une connexion par le navigateur. R\xE9essayez, ou saisissez un mot de passe d\u2019application.",
    "signin_refused": "Murena n\u2019accepte plus le mot de passe de HopMap Viewer (peut-\xEAtre retir\xE9 dans les r\xE9glages de votre compte). Connectez-vous \xE0 nouveau.",
    "signin_left": "Le serveur n\u2019a pas pu \xEAtre pr\xE9venu. Vous pouvez supprimer le mot de passe d\u2019application \xAB HopMap Viewer \xBB dans Murena \u2192 R\xE9glages \u2192 S\xE9curit\xE9.",
    "ph_email": "Adresse e-mail Murena",
    "ph_password": "Mot de passe d'application",
    "aria_password": "Mot de passe d'application Murena",
    "pair_other_server": "Avanc\xE9 : un autre serveur Nextcloud",
    "aria_server": "URL du serveur",
    "pair_connect": "Se connecter",
    "pair_step2": "\xC9tape 2 sur 4 \u2014 V\xE9rification de la connexion\u2026",
    "pair_step2_wait": "Connexion \xE0 Murena et lecture de votre espace de travail\u2026",
    "pair_step3": "\xC9tape 3 sur 4 \u2014 Scannez ce code QR avec votre t\xE9l\xE9phone",
    "pair_step3_hint": "Sur votre t\xE9l\xE9phone : <b>menu de HopMap \u2192 Appareil associ\xE9 \u2192 \xAB Associer une visionneuse de bureau\u2026 \xBB</b>. Utilisez le scanner int\xE9gr\xE9 \xE0 HopMap (pas l'appareil photo). Le t\xE9l\xE9phone doit \xEAtre connect\xE9 au m\xEAme compte Murena.",
    "pair_qr_aria": "Code QR d'association",
    "pair_waiting": "En attente de votre t\xE9l\xE9phone\u2026",
    "pair_step4": "\xC9tape 4 sur 4 \u2014 Comparez les codes",
    "pair_same_code": "V\xE9rifiez que votre t\xE9l\xE9phone affiche le m\xEAme code :",
    "pair_sas_hint": "M\xEAme code \u2192 touchez <b>Identique</b> sur le t\xE9l\xE9phone.<br>Code diff\xE9rent \u2192 touchez <b>Diff\xE9rent</b> sur le t\xE9l\xE9phone, puis <b>Les codes diff\xE8rent</b> ici : un autre t\xE9l\xE9phone a peut-\xEAtre scann\xE9 votre code QR. Rien n'est partag\xE9 tant que vous n'avez pas confirm\xE9 sur le t\xE9l\xE9phone.",
    "pair_codes_differ_btn": "\u2716 Les codes diff\xE8rent",
    "pair_wait_publish": "En attente de la publication de la trace par votre t\xE9l\xE9phone pour cet ordinateur\u2026",
    "pair_codes_differ": "Association interrompue : les codes ne correspondaient pas. Rien n'a \xE9t\xE9 partag\xE9 avec cet ordinateur. Recommencez et assurez-vous que c'est bien votre t\xE9l\xE9phone qui scanne le code QR.",
    "pair_done_title": "\u2714 Associ\xE9",
    "pair_done_text": "Votre t\xE9l\xE9phone a scell\xE9 sa trace pour cet ordinateur. Il actualise r\xE9guli\xE8rement cette copie. {keep}",
    "pair_keep_keychain": "La cl\xE9 est conserv\xE9e dans le trousseau de cet ordinateur : la trace s'ouvre de nouveau apr\xE8s un red\xE9marrage.",
    "pair_keep_memory": "Version web : la cl\xE9 n'est conserv\xE9e qu'en m\xE9moire. Recharger la page oblige \xE0 refaire l'association (la visionneuse de bureau la conserve dans le trousseau du syst\xE8me).",
    "pair_failed_title": "\u2716 \xC9chec de l'association",
    "pair_retry": "R\xE9essayer",
    "pair.err.version": "\xC9chec de l'association : le t\xE9l\xE9phone a r\xE9pondu avec une version non prise en charge. Mettez \xE0 jour les deux applications et r\xE9essayez.",
    "pair.err.malformed": "\xC9chec de l'association : r\xE9ponse mal form\xE9e du t\xE9l\xE9phone. R\xE9essayez.",
    "pair.err.mismatch": "\xC9chec de l'association : la r\xE9ponse ne correspond pas \xE0 ce code QR (alt\xE9r\xE9e ou issue d'une autre session). R\xE9essayez.",
    "pair.err.badKey": "\xC9chec de l'association : cl\xE9 publique d'ordre faible ou non valide",
    "pair.err.lowOrder": "\xC9chec de l'association : cl\xE9 publique d'ordre faible",
    "err_seal_incomplete": "Le fichier scell\xE9 est vide ou incomplet ({n} octets) : le t\xE9l\xE9phone est peut-\xEAtre encore en train de l'envoyer.",
    "err_seal_format": "Format de fichier scell\xE9 inconnu",
    "err_other_pairing": "Cette trace a \xE9t\xE9 scell\xE9e pour une autre association. Associez de nouveau cet ordinateur : menu de HopMap \u2192 Appareil associ\xE9 \u2192 \xAB Associer une visionneuse de bureau\u2026 \xBB.",
    "err_old_format": "D\xE9chiffr\xE9, mais le contenu n'est pas une trace (ancien format). Mettez \xE0 jour l'application du t\xE9l\xE9phone et refaites l'association.",
    "err_unknown_kind": "Contenu scell\xE9 inconnu (kind={kind})",
    "err_no_trace": "Contenu scell\xE9 inconnu (aucune trace)",
    "err_timeout": "Requ\xEAte HTTP expir\xE9e apr\xE8s {s} s (r\xE9seau)",
    "err_network": "erreur r\xE9seau : {error}",
    "err_interrupted": "{path} \u2192 t\xE9l\xE9chargement interrompu (r\xE9seau)",
    "src_own_fresh": "relev\xE9 frais de l'application",
    "src_own_continuous": "relev\xE9 GNSS continu de l'application",
    "src_borrowed": "emprunt\xE9 \xE0 une autre application",
    "src_network": "r\xE9seau",
    "src_fused": "fusionn\xE9e",
    "gap_label": "Aucune donn\xE9e{duration}{movement}{why} entre #{a} et #{b}",
    "gap_for": " pendant {time}",
    "gap_move_vehicle": "en v\xE9hicule",
    "gap_move_walking": "\xE0 pied",
    "dur_days": "{n} j",
    "under_1_min": "moins de 1 min",
    "phone_fallback": "T\xE9l\xE9phone (id {id})",
    "phone_fallback_plain": "T\xE9l\xE9phone",
    "namesrc_owner": "propri\xE9taire (d\xE9fini dans la visionneuse)",
    "namesrc_phone": "t\xE9l\xE9phone",
    "namesrc_remembered": "m\xE9moris\xE9",
    "namesrc_none": "aucun (libell\xE9 de repli)",
    "diag_line": "{id}  \xE9tat={state}  association={pairing}  copie list\xE9e={listed}  copie lisible={readable}  nom issu de={source}",
    "diag_yes": "oui",
    "diag_no": "non",
    "diag_unknown": "inconnu",
    "map_parking_alt": "Stationnement",
    "stats_period_aria": "P\xE9riode",
    "days_guess_mark": "?",
    "family_walk": "\xC0 pied",
    "family_run": "Course",
    "family_bike": "\xC0 v\xE9lo",
    "family_car": "En v\xE9hicule",
    "family_public": "Transports en commun",
    "family_other": "Autre",
    "date_wd_0": "dim.",
    "date_wd_1": "lun.",
    "date_wd_2": "mar.",
    "date_wd_3": "mer.",
    "date_wd_4": "jeu.",
    "date_wd_5": "ven.",
    "date_wd_6": "sam.",
    "date_mo_0": "janv.",
    "date_mo_1": "f\xE9vr.",
    "date_mo_2": "mars",
    "date_mo_3": "avr.",
    "date_mo_4": "mai",
    "date_mo_5": "juin",
    "date_mo_6": "juil.",
    "date_mo_7": "ao\xFBt",
    "date_mo_8": "sept.",
    "date_mo_9": "oct.",
    "date_mo_10": "nov.",
    "date_mo_11": "d\xE9c.",
    "date_month_0": "Janvier",
    "date_month_1": "F\xE9vrier",
    "date_month_2": "Mars",
    "date_month_3": "Avril",
    "date_month_4": "Mai",
    "date_month_5": "Juin",
    "date_month_6": "Juillet",
    "date_month_7": "Ao\xFBt",
    "date_month_8": "Septembre",
    "date_month_9": "Octobre",
    "date_month_10": "Novembre",
    "date_month_11": "D\xE9cembre",
    "dialog_import_title": "Importer une sauvegarde HopMap ou une trace GeoJSON",
    "dialog_import_filter": "Sauvegarde HopMap / GeoJSON",
    "menu_file": "Fichier",
    "menu_quit": "Quitter",
    "menu_edit": "\xC9dition",
    "menu_undo": "Annuler",
    "menu_redo": "R\xE9tablir",
    "menu_cut": "Couper",
    "menu_copy": "Copier",
    "menu_paste": "Coller",
    "menu_select_all": "Tout s\xE9lectionner",
    "menu_view": "Affichage",
    "menu_reload": "Actualiser",
    "menu_force_reload": "Forcer l'actualisation",
    "menu_devtools": "Outils de d\xE9veloppement",
    "menu_zoom_reset": "Taille r\xE9elle",
    "menu_zoom_in": "Zoom avant",
    "menu_zoom_out": "Zoom arri\xE8re",
    "menu_fullscreen": "Plein \xE9cran",
    "menu_window": "Fen\xEAtre",
    "menu_minimize": "R\xE9duire",
    "menu_close": "Fermer"
  };

  // src/i18n/index.mjs
  var catalogues = { en: en_default, fr: fr_default };
  var current = "en";
  var dateTag;
  var langOf = (tag) => String(tag).toLowerCase().split(/[-_]/)[0];
  function pickLocale(requested) {
    for (const tag of [].concat(requested || [])) {
      const lang = langOf(tag);
      if (catalogues[lang]) return lang;
    }
    return "en";
  }
  function setLocale(lang) {
    current = catalogues[lang] ? lang : "en";
    dateTag = current === "en" ? void 0 : current === "fr" ? "fr-FR" : current;
    return current;
  }
  function useLanguages(requested) {
    const list = [].concat(requested || []);
    setLocale(pickLocale(list));
    if (current !== "en") dateTag = list.find((tag) => langOf(tag) === current) || dateTag;
    return current;
  }
  function getLocale() {
    return current;
  }
  function dateLocale() {
    return dateTag;
  }
  var fill = (msg, params) => String(msg).replace(/\{(\w+)\}/g, (m, name) => params && name in params ? String(params[name]) : m);
  function t(key, params) {
    return fill((catalogues[current] && catalogues[current][key]) ?? en_default[key] ?? key, params);
  }
  function english(key, params) {
    return fill(en_default[key] ?? key, params);
  }
  function num(x, digits) {
    const s = digits === void 0 ? String(x) : Number(x).toFixed(digits);
    return current === "fr" ? s.replace(".", ",") : s;
  }
  function int(n) {
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, current === "fr" ? "\u202F" : ",");
  }
  function applyStatic(root = document) {
    root.querySelectorAll("[data-i18n]").forEach((el) => {
      el.textContent = t(el.dataset.i18n);
    });
    root.querySelectorAll("[data-i18n-html]").forEach((el) => {
      el.innerHTML = t(el.dataset.i18nHtml);
    });
    root.querySelectorAll("[data-i18n-title]").forEach((el) => {
      el.title = t(el.dataset.i18nTitle);
    });
    root.querySelectorAll("[data-i18n-aria]").forEach((el) => {
      el.setAttribute("aria-label", t(el.dataset.i18nAria));
    });
    root.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
      el.placeholder = t(el.dataset.i18nPlaceholder);
    });
  }

  // src/phases.mjs
  var ACTIVITIES = ["walk", "run", "bike", "vehicle", "rest", "parking", "unknown"];
  var NO_PHASES_NOTE = en_default.phases_none_note;
  var LABEL_KEYS = ["activity", "phase_id", "activity_conf", "refined"];
  function normActivity(v) {
    return typeof v === "string" && ACTIVITIES.includes(v) ? v : "unknown";
  }
  function fileInfo(env) {
    const v = env && Number(env.phases_version);
    const int2 = (x) => Number.isFinite(Number(x)) && x !== null && x !== "" ? Number(x) : null;
    return {
      labelled: Number.isFinite(v) && v >= 1,
      version: Number.isFinite(v) ? v : 0,
      refineVersion: int2(env && env.refine_version) ?? 0,
      completeUntilTs: int2(env && env.phases_complete_until_ts),
      tzOffsetMin: int2(env && env.tz_offset_min)
    };
  }
  var rankOf = /* @__PURE__ */ new WeakMap();
  function groupOf(props) {
    const g = {
      activity: normActivity(props.activity),
      phase_id: Number.isInteger(props.phase_id) && props.phase_id > 0 ? props.phase_id : 0,
      refined: props.refined === true
    };
    const c = props.activity_conf;
    if (Number.isInteger(c) && c >= 0 && c <= 100) g.activity_conf = c;
    return g;
  }
  function withGroup(f, g) {
    const props = { ...f.properties || {} };
    delete props.activity_conf;
    Object.assign(props, g);
    return { ...f, properties: props };
  }
  function resolveLabels(features, info) {
    if (!Array.isArray(features)) return features;
    if (!info || !info.labelled) return features;
    let cur = groupOf({});
    return features.map((f) => {
      if (!f || typeof f !== "object" || f.geometry == null) return f;
      const props = f.properties || {};
      if (LABEL_KEYS.some((k) => Object.prototype.hasOwnProperty.call(props, k))) cur = groupOf(props);
      const out = withGroup(f, cur);
      rankOf.set(out, info.refineVersion || 0);
      return out;
    });
  }
  function pickLabels(a, b) {
    const ra = rankOf.get(a), rb = rankOf.get(b);
    if (rb === void 0) return a;
    if (ra !== void 0 && rb < ra) return a;
    const pb = b.properties || {};
    const g = groupOf(pb);
    const pa = a.properties || {};
    const same = LABEL_KEYS.every((k) => k === "activity_conf" ? pa[k] === g[k] : pa[k] === g[k]);
    if (same && ra !== void 0) return a;
    const out = withGroup(a, g);
    rankOf.set(out, rb);
    return out;
  }
  function propsOf(p) {
    return p && p.f && p.f.properties || p && p.properties || {};
  }
  function isLabelled(p) {
    return typeof propsOf(p).activity === "string";
  }
  function hasLabels(points) {
    for (const p of points || []) if (isLabelled(p)) return true;
    return false;
  }
  function activityOf(p) {
    const a = propsOf(p).activity;
    return typeof a === "string" ? normActivity(a) : null;
  }
  function noPhasesNote(points) {
    return points && points.length && !hasLabels(points) ? t("phases_none_note") : "";
  }
  function phaseIdOf(p) {
    const id = propsOf(p).phase_id;
    return Number.isInteger(id) && id > 0 ? id : 0;
  }
  function phaseRuns(pts) {
    const runs = [];
    let cur = null;
    for (const p of pts || []) {
      const id = phaseIdOf(p);
      if (!id) {
        cur = null;
        continue;
      }
      if (cur && cur.phase_id === id) {
        cur.points.push(p);
        cur.t1 = p.t;
        continue;
      }
      const props = propsOf(p);
      cur = {
        phase_id: id,
        activity: normActivity(props.activity),
        activity_conf: Number.isInteger(props.activity_conf) ? props.activity_conf : null,
        refined: props.refined === true,
        t0: p.t,
        t1: p.t,
        points: [p]
      };
      runs.push(cur);
    }
    return runs.map((r) => ({ ...r, count: r.points.length }));
  }
  function recordActivity(rec) {
    if (!rec) return "unknown";
    const u = typeof rec.user_activity === "string" ? normActivity(rec.user_activity) : null;
    return u || normActivity(rec.activity);
  }
  function phaseRecords(daysMap) {
    const out = /* @__PURE__ */ new Map();
    if (!daysMap) return out;
    for (const day of daysMap.values()) {
      for (const r of day && day.phases || []) {
        if (r && Number.isInteger(r.phase_id) && r.phase_id > 0) out.set(r.phase_id, r);
      }
    }
    return out;
  }
  function recordByOverlap(records, t0, t1) {
    let best = null, bestMs = 0;
    for (const r of records.values()) {
      if (!r || typeof r !== "object") continue;
      const a = Number(r.start_ts), b = Number(r.end_ts);
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
      const ms = Math.min(b, t1) - Math.max(a, t0);
      if (ms > bestMs || ms === 0 && !best && a <= t0 && t1 <= b) {
        best = r;
        bestMs = ms;
      }
    }
    return best;
  }
  function phaseCards(pts, records) {
    return phaseRuns(pts).map((r) => {
      let rec = records && records.get(r.phase_id) || null, whole = false;
      if (rec && typeof rec !== "object") rec = null;
      if (!rec && records && records.size) {
        rec = recordByOverlap(records, r.t0, r.t1);
        whole = !!rec;
      }
      const num3 = (v) => Number.isFinite(v) ? v : null;
      return {
        phase_id: r.phase_id,
        activity: rec && !whole ? recordActivity(rec) : rec && typeof rec.user_activity === "string" ? recordActivity(rec) : r.activity,
        activity_conf: r.activity_conf,
        refined: r.refined,
        t0: r.t0,
        t1: r.t1,
        count: r.count,
        points: r.points,
        distance_m: rec ? num3(rec.distance_m) : null,
        moving_ms: rec ? num3(rec.moving_ms) : null,
        parking_ref: rec && typeof rec.parking_ref === "string" ? rec.parking_ref : null,
        user: !!(rec && typeof rec.user_activity === "string"),
        wholeTrip: whole
      };
    });
  }

  // src/decrypt.js
  var MAGIC = "FNDMKEY1";
  var MAGIC_V2 = "FNDMKEY2";
  var HKDF_INFO_V2 = "HopMap-seal-v2|";
  var PBKDF2_ITERATIONS = 6e5;
  var TRACE_KINDS = ["hopmap-trace", "findme-trace"];
  function toU8(x) {
    return x instanceof Uint8Array ? x : new Uint8Array(x);
  }
  var utf8 = (text2) => new TextEncoder().encode(text2);
  function concat(...parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }
  function needLength(buf, min) {
    if (buf.length >= min) return;
    const e = new Error(t("err_seal_incomplete", { n: buf.length }));
    e.name = "TruncatedSealError";
    throw e;
  }
  async function aesKey(passphrase, params) {
    const material = await crypto.subtle.importKey("raw", utf8(passphrase), params.name, false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ hash: "SHA-256", ...params }, material, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  }
  async function openSeal(sealedBytes, passphrase, { name = "", deviceId = "" } = {}) {
    const buf = toU8(sealedBytes);
    needLength(buf, 8 + 16 + 12 + 16);
    const magic = new TextDecoder().decode(buf.slice(0, 8));
    if (magic !== MAGIC && magic !== MAGIC_V2) throw new Error(t("err_seal_format"));
    const version = magic === MAGIC_V2 ? 2 : 1;
    const at = version === 2 ? 16 : 8;
    needLength(buf, at + 16 + 12 + 16);
    const salt = buf.slice(at, at + 16);
    const cipher = { name: "AES-GCM", iv: buf.slice(at + 16, at + 28) };
    let gen = null, key;
    if (version === 2) {
      const id = utf8(name + "|" + deviceId);
      gen = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getBigUint64(8);
      cipher.additionalData = concat(buf.slice(0, 16), id);
      key = await aesKey(passphrase, { name: "HKDF", salt, info: concat(utf8(HKDF_INFO_V2), id) });
    } else {
      key = await aesKey(passphrase, { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS });
    }
    let plain;
    try {
      plain = await crypto.subtle.decrypt(cipher, key, buf.slice(at + 28));
    } catch (e) {
      throw new Error(t("err_other_pairing"));
    }
    try {
      return { env: JSON.parse(new TextDecoder().decode(plain)), version, gen };
    } catch (e) {
      throw new Error(t("err_old_format"));
    }
  }
  function traceSets(envelope) {
    if (!envelope || !TRACE_KINDS.includes(envelope.kind)) {
      throw new Error(t("err_unknown_kind", { kind: String(envelope && envelope.kind) }));
    }
    if (Array.isArray(envelope.filtered)) {
      const hasRaw = Array.isArray(envelope.raw);
      return { filtered: resolveLabels(envelope.filtered, fileInfo(envelope)), raw: hasRaw ? envelope.raw : [], noRaw: !hasRaw };
    }
    if (Array.isArray(envelope.features)) {
      return { filtered: envelope.features, raw: envelope.features, noRaw: false };
    }
    throw new Error(t("err_no_trace"));
  }

  // src/trace-merge.mjs
  var DELTA_DIR = "viewer-delta";
  var DELTA_KIND = "hopmap-trace-delta";
  var NO_RAW_MESSAGE = en_default.raw_on_phone;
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
    return n ? t("deltas_ignored", { n }) : "";
  }
  function deltaFeatures(env, baseId) {
    if (!env || env.kind !== DELTA_KIND || !Array.isArray(env.filtered)) return null;
    if (String(env.baseId) !== String(baseId)) return null;
    return resolveLabels(env.filtered, fileInfo(env));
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
    const seen = /* @__PURE__ */ new Map();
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
        const prev = seen.get(t2);
        if (prev) {
          prev.f = pickLabels(prev.f, f);
          continue;
        }
        const e = { t: t2, f };
        seen.set(t2, e);
        dated.push(e);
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
    return t("stale_warning", { h: h2 });
  }

  // src/clock-text.mjs
  var two = (n) => String(n).padStart(2, "0");
  function fmtClock(ms, nowMs = Date.now()) {
    if (!Number.isFinite(ms)) return "";
    const d = new Date(ms), n = new Date(nowMs);
    const hm = two(d.getHours()) + ":" + two(d.getMinutes());
    const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
    return sameDay ? hm : two(d.getDate()) + (getLocale() === "fr" ? "/" : ".") + two(d.getMonth() + 1) + " " + hm;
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
  var SOURCE_KEY = { gps: "status_src_gps", network: "src_network", fused: "src_fused" };
  var sourceLabel = (src) => typeof src === "string" && Object.hasOwn(SOURCE_KEY, src) ? t(SOURCE_KEY[src]) : null;
  var num2 = (x) => Number.isFinite(x) ? x : null;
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
      if (num2(lastSeenMs)) parts.push(t("status_detail_seen", { at: at(lastSeenMs) }));
      const key = chk.src && CHECK_SRC_KEY[chk.src];
      parts.push(t(key ? "status_detail_check_src" : "status_detail_check", { at: at(chk.ms), source: key ? t(key) : "" }));
    } else {
      parts.push(t("status_detail_sent", { at: at(status.at) }));
      const source = sourceLabel(status.lastFixSrc);
      if (source) parts.push(t("status_detail_fix_src", { source }));
    }
    return parts.join(", ");
  }
  function evaluateStatus(status, { nowMs, lastNewsMs, lastSeenMs } = {}) {
    const news = num2(lastNewsMs) || 0;
    const at = (ms) => fmtClock(ms, nowMs);
    const usable = status && status.v === 1 && num2(status.at) !== null;
    if (!usable) {
      if (!news) return null;
      return { key: "status_unknown_old_phone", params: { at: at(news) }, tone: "info", kind: "old_phone", notCurrent: false, badge: false };
    }
    const statusNewer = status.at >= news;
    const state = typeof status.state === "string" ? status.state : null;
    const staleGasp = status.reason === "last_gasp" && num2(status.lastFixAt) !== null && status.lastFixAt > (num2(status.reasonSince) ?? status.at);
    if (statusNewer && !staleGasp && typeof status.reason === "string" && !CALM.has(status.reason)) {
      const since = at(num2(status.reasonSince) ?? status.at);
      if (status.reason === "last_gasp" && GASPS.has(status.gasp)) {
        const pct = status.battery ? num2(status.battery.pct) : null;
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
    let declared = num2(status.declaredMs);
    let nextBy = num2(status.nextNewsBy);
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
        return { key: "status_probably_still", params: { since: at(num2(status.stillSince) ?? num2(status.reasonSince) ?? status.at), at: at(lastCheckOf(status)?.ms ?? lastNews) }, tone: "overdue", kind: "overdue", notCurrent: true, badge: true };
      }
      const lastState = statusNewer && state !== null ? Object.hasOwn(STATE_KEY, state) ? STATE_KEY[state] : "status_state_unknown" : "status_state_moving";
      return { key: "status_overdue", params: { at: at(lastNews), every, laststate: lastState }, tone: "overdue", kind: "overdue", notCurrent: true, badge: true };
    }
    if (statusNewer && state === "still") {
      const night = status.reason === "night_quiet" || status.mode === "night";
      const since = at(num2(status.stillSince) ?? num2(status.reasonSince) ?? status.at);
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

  // src/group.mjs
  var GROUP_FILE = "group.sealed";
  var GROUP_LATE_MS = 45 * 6e4;
  var DAY_MS = 24 * 36e5;
  var NAME_MAX = 40;
  var STATUS_NUMBERS = ["at", "stillSince", "lastFixAt", "lastCheckTs", "declaredMs", "nextNewsBy", "reasonSince"];
  var STATUS_WORDS = ["state", "lastCheckSrc", "reason", "gasp"];
  var isObject = (x) => !!x && typeof x === "object" && !Array.isArray(x);
  var isKey = (x) => typeof x === "string" && /^[0-9a-f]{16}$/.test(x);
  var within = (x, limit) => Number.isFinite(x) && Math.abs(x) <= limit;
  function cleanName(x) {
    if (typeof x !== "string") return null;
    const s = x.replace(/[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu, " ").replace(/\s+/g, " ").trim();
    return [...s].slice(0, NAME_MAX).join("").trim() || null;
  }
  function readStatus(x) {
    if (!isObject(x) || !Number.isFinite(x.at)) return null;
    if (x.v !== void 0 && !(Number.isFinite(x.v) && x.v <= 1)) return null;
    const status = { v: 1 };
    for (const k of STATUS_NUMBERS) if (Number.isFinite(x[k])) status[k] = x[k];
    for (const k of STATUS_WORDS) if (typeof x[k] === "string") status[k] = x[k];
    return status;
  }
  function readMember(x) {
    if (!isObject(x) || !isKey(x.key) || !Number.isFinite(x.t) || x.t <= 0 || !within(x.lat, 90) || !within(x.lon, 180)) return null;
    return {
      key: x.key,
      name: cleanName(x.name),
      style: Number.isInteger(x.style) && x.style >= 0 && x.style < STYLE_COUNT ? x.style : 0,
      t: x.t,
      lat: x.lat,
      lon: x.lon,
      accM: Number.isFinite(x.accM) && x.accM > 0 ? x.accM : null,
      status: readStatus(x.status)
    };
  }
  function readGroupFile(env) {
    if (!isObject(env) || env.v !== 1 || env.kind !== "hopmap-group" || !isObject(env.group) || !isKey(env.group.key)) return null;
    return {
      exportedAt: Number.isFinite(env.exportedAt) ? env.exportedAt : null,
      key: env.group.key,
      name: cleanName(env.group.name),
      self: (Array.isArray(env.group.self) ? env.group.self : []).filter(isKey).slice(0, 2),
      // the sender, as other phones list it
      members: (Array.isArray(env.members) ? env.members : []).map(readMember).filter(Boolean)
    };
  }
  function mergeGroups(contents) {
    const groups = /* @__PURE__ */ new Map();
    for (const c of [...contents].sort((a, b) => (b.exportedAt ?? 0) - (a.exportedAt ?? 0))) groups.set(c.key, [...groups.get(c.key) ?? [], c]);
    const byName = (a, b) => (a.name ?? "\uFFFF").localeCompare(b.name ?? "\uFFFF") || (a.key < b.key ? -1 : 1);
    return [...groups].map(([key, files]) => {
      const own = new Set(files.flatMap((c) => c.self));
      const listed = new Set(files[0].members.map((m) => m.key).filter((k) => !own.has(k)));
      const members = [...listed].map((k) => {
        const all = files.flatMap((c) => c.members.filter((m) => m.key === k));
        const newest = all.reduce((a, b) => b.t > a.t ? b : a);
        return { ...newest, id: key + "-" + k, name: newest.name ?? all.find((m) => m.name)?.name ?? null };
      });
      return { key, name: files.find((c) => c.name)?.name ?? null, exportedAt: files[0].exportedAt, members: members.sort(byName) };
    }).sort(byName);
  }
  var memberName = (m) => m.name ?? t("group_member");
  function ageText(ms, nowMs) {
    const age = nowMs - ms;
    if (age < -SKEW_MS) return t("group_dated", { at: fmtClock(ms, nowMs) });
    if (age >= 2 * DAY_MS) return t("group_days_ago", { n: Math.floor(age / DAY_MS) });
    return t("group_ago", { ago: fmtSpan(age) });
  }
  function memberStatus(m, nowMs) {
    const ev = m.status && evaluateStatus(m.status, { nowMs, lastNewsMs: m.t, lastSeenMs: m.t });
    return ev && ev.kind !== "old_phone" ? ev : null;
  }
  function groupLateText(g, nowMs) {
    return g.exportedAt !== null && nowMs - g.exportedAt > GROUP_LATE_MS ? t("group_late", { at: fmtClock(g.exportedAt, nowMs) }) : "";
  }

  // src/seal-memory.mjs
  var BASE_NAME = "keystore.sealed.viewer";
  var V2_ONLY = /* @__PURE__ */ new Set([GROUP_FILE]);
  var OlderCopyError = class extends Error {
    constructor() {
      super(t("older_copy"));
      this.name = "OlderCopyError";
    }
  };
  var isOlderCopy = (e) => !!e && e.name === "OlderCopyError";
  var dirOf = (p) => p.slice(0, p.lastIndexOf("/"));
  var stampOf = (file) => file.mtime + "|" + (file.size ?? "");
  function cleanSeen(x) {
    if (!x || typeof x !== "object" || Array.isArray(x)) return void 0;
    const ok = Object.entries(x).filter(([, g]) => typeof g === "string" && /^\d{1,20}$/.test(g));
    return ok.length ? Object.fromEntries(ok) : void 0;
  }
  function admit(pairing2, name, { version, gen, env }) {
    const known = pairing2.seen && Object.hasOwn(pairing2.seen, name) ? BigInt(pairing2.seen[name]) : null;
    if (version < 2) {
      if (known !== null || V2_ONLY.has(name)) throw new OlderCopyError();
      return false;
    }
    if (known !== null && gen < known) throw new OlderCopyError();
    let changed = known === null || gen > known;
    const seen = { ...pairing2.seen, [name]: String(gen) };
    if (name === BASE_NAME) {
      for (const k of Object.keys(seen)) {
        if (!k.startsWith(DELTA_DIR + "/")) continue;
        const id = parseDeltaName(k.slice(DELTA_DIR.length + 1));
        if (!id || env.baseId == null || id.baseId !== String(env.baseId)) {
          delete seen[k];
          changed = true;
        }
      }
    }
    if (changed) pairing2.seen = seen;
    return changed;
  }
  function createSealReader({ onChange = () => {
  } } = {}) {
    const refused = /* @__PURE__ */ new Map();
    return {
      async open(bytes, pairing2, file) {
        const dir = dirOf(pairing2.sealedPath);
        if (!file.path.startsWith(dir + "/")) throw new Error("file of another folder");
        const name = file.path.slice(dir.length + 1);
        const opened = await openSeal(bytes, pairing2.passphrase, { name, deviceId: dir.slice(dir.lastIndexOf("/") + 1) });
        try {
          if (admit(pairing2, name, opened)) onChange(pairing2);
        } catch (e) {
          if (name !== GROUP_FILE) refused.set(file.path, { stamp: stampOf(file), pairing: pairing2 });
          throw e;
        }
        refused.delete(file.path);
        return opened.env;
      },
      /** ' ' + the message when a file now listed in this folder was refused as older, else ''. */
      olderNote(pairing2, node) {
        const hit = (n) => {
          const r = refused.get(n.path);
          return !!r && r.pairing === pairing2 && r.stamp === stampOf(n) || (n.children || []).some(hit);
        };
        return node && hit(node) ? " " + t("older_copy") : "";
      }
    };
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
        if (ctl.signal.aborted) throw new NetworkError(t("err_timeout", { s: Math.round(timeoutMs / 1e3) }));
        throw new NetworkError(t("err_network", { error: e && e.message ? e.message : e }));
      }
    };
  }
  async function fetchBytes(apiFetch2, p) {
    const r = await apiFetch2("/api/webdav/file?path=" + encodeURIComponent(p));
    if (!r.ok) throw new NetworkError(p + " \u2192 HTTP " + r.status, r.status);
    try {
      return new Uint8Array(await r.arrayBuffer());
    } catch (e) {
      throw new NetworkError(t("err_interrupted", { path: p }));
    }
  }

  // src/trace-display.mjs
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
  var SRC_KEYS = { own_fresh: "src_own_fresh", own_continuous: "src_own_continuous", borrowed: "src_borrowed" };
  function pointSourceText(p) {
    const s = p && p.f && p.f.properties && p.f.properties.src;
    if (typeof s !== "string" || !s.trim()) return "";
    return Object.hasOwn(SRC_KEYS, s) ? t(SRC_KEYS[s]) : s.trim().slice(0, 40);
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
  function findGaps(pts) {
    const gaps = [];
    for (let i = 1; i < pts.length; i++) {
      const r = pts[i] && pts[i].f && pts[i].f.properties && pts[i].f.properties.gap_reason;
      if (typeof r === "string" && r !== "") gaps.push({ i, dtMs: pts[i].t - pts[i - 1].t, code: r });
    }
    return gaps;
  }
  function gapMovement(b) {
    const m = b && b.f && b.f.properties && b.f.properties.gap_movement;
    const s = typeof m === "string" ? m.toLowerCase() : "";
    return s === "vehicle" || s === "walking" ? s : "";
  }
  function gapLabel(g, a, b, reasonText) {
    const mv = gapMovement(b);
    const why = reasonText ? reasonText(g.code) : "";
    const dur = g.dtMs > 0 ? t("gap_for", { time: fmtDuration(g.dtMs) }) : "";
    return t("gap_label", { duration: dur, movement: mv ? ", " + t("gap_move_" + mv) : "", why: why ? " (" + why + ")" : "", a: a.num, b: b.num });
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
    return t("dur_days", { n: Math.round(h2 / 24) });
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
    { slot: 0, id: "walk", base: "#009E73", light: "#008662", dark: "#08A177" },
    { slot: 1, id: "run", base: "#D55E00", light: "#833A00", dark: "#DD7C2F" },
    { slot: 2, id: "bike", base: "#0072B2", light: "#004C76", dark: "#7FB8D8" },
    { slot: 3, id: "car", base: "#E69F00", light: "#A97500", dark: "#ECB73F" },
    { slot: 4, id: "public", base: "#CC79A7", light: "#915677", dark: "#CF80AB" },
    { slot: 5, id: "other", base: null, light: "#4E4E4E", dark: "#BFBFBF" }
  ];
  for (const f of FAMILIES) Object.defineProperty(f, "title", { enumerable: true, get: () => t("family_" + f.id) });
  var canonicalMode = (mode) => mode === "car" || mode === "other_vehicle" ? "vehicle" : mode;
  var FAMILY_OF = {
    walk: "walk",
    run: "run",
    bike: "bike",
    vehicle: "car",
    // the family keeps its id (CSS --act-car); its title is "Vehicle"
    train: "public",
    bus: "public",
    tram: "public",
    other: "other",
    unknown: "other"
  };
  var BY_ID = new Map(FAMILIES.map((f) => [f.id, f]));
  var OTHER = BY_ID.get("other");
  function familyOf(word) {
    const mode = canonicalMode(word);
    const id = typeof mode === "string" && Object.prototype.hasOwnProperty.call(FAMILY_OF, mode) ? FAMILY_OF[mode] : "other";
    return BY_ID.get(id) || OTHER;
  }
  var colorOfFamily = (family, theme = "light") => theme === "dark" ? family.dark : family.light;
  var colorOf = (mode, theme = "light") => colorOfFamily(familyOf(mode), theme);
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
        } else if (c && c.read && c.passphrase === passphrase) reads.set(f.path, keepNewer(reads.get(f.path), c.read));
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
  function dayName(date, today) {
    const diff = today ? daysBetween(date, today) : NaN;
    if (diff === 0) return t("days_today");
    if (diff === 1) return t("days_yesterday");
    const m = DAY_RE.exec(date);
    if (!m) return date;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return `${t("date_wd_" + d.getUTCDay())} ${+m[3]} ${t("date_mo_" + (+m[2] - 1))}`;
  }
  function todayIn(nowMs, offMin) {
    return dateTz(nowMs, offMin);
  }
  function fmtDist(m) {
    if (!isNum(m) || m < 0) return "";
    if (m < 1e3) return Math.round(m) + " m";
    return num(m / 1e3 >= 100 ? Math.round(m / 1e3) : Math.round(m / 100) / 10) + " km";
  }
  function fmtSecs(s) {
    if (!isNum(s) || s < 0) return "";
    if (s < 90) return Math.round(s) + " s";
    const m = Math.round(s / 60);
    if (m < 60) return m + " min";
    const h2 = Math.floor(m / 60), r = m % 60;
    return r ? `${h2} h ${r} min` : `${h2} h`;
  }
  var fmtInt = int;
  var MODE_KEYS = ["walk", "run", "bike", "vehicle", "train", "bus", "tram", "other"];
  function modeKey(word) {
    const m = canonicalMode(word);
    return typeof m === "string" && MODE_KEYS.includes(m) ? m : "other";
  }
  function modeLabel(m) {
    return t("mode_" + modeKey(m));
  }
  function effectiveMode(trip) {
    return canonicalMode(trip && typeof trip.mode_user === "string" && trip.mode_user ? trip.mode_user : trip && trip.mode_guess);
  }
  function partsOf(trip) {
    const p = trip && trip.parts;
    return typeof p === "number" && Number.isInteger(p) && p > 1 && p < 1e3 ? p : 1;
  }
  var isGuessed = (trip) => !(trip && typeof trip.mode_user === "string" && trip.mode_user);
  function tripTitle(trip) {
    return modeLabel(effectiveMode(trip)) + (isGuessed(trip) ? t("days_guess_mark") : "");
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
      return isOlderCopy(e) ? "retry" : "leftover";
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

  // src/store-loader.mjs
  var dirOf2 = (p) => p.slice(0, p.lastIndexOf("/"));
  function findNode(node, p) {
    if (node.path === p) return node;
    for (const c of node.children || []) {
      const r = findNode(c, p);
      if (r) return r;
    }
    return null;
  }
  function findFile(node, name) {
    if (node.type === "file" && node.name === name) return node;
    for (const c of node.children || []) {
      const r = findFile(c, name);
      if (r) return r;
    }
    return null;
  }
  async function readListing(apiFetch2, root) {
    const r = await apiFetch2("/api/webdav/scan?path=" + encodeURIComponent(root));
    const body = await r.json().catch(() => ({}));
    if (r.status === 404) return { root, tree: { name: root, path: root, type: "dir", children: [] } };
    if (!r.ok) throw Object.assign(new Error(body.error || "HTTP " + r.status), { code: body.code });
    return body;
  }
  function createStoreLoader({ apiFetch: apiFetch2, reader }) {
    const bases = {};
    const deltas = {};
    const months = {};
    const parkings = {};
    const markers2 = {};
    const groups = {};
    const reading = {};
    const all = [bases, deltas, months, parkings, markers2, groups, reading];
    const opening = /* @__PURE__ */ new Map(), openingDeltas = /* @__PURE__ */ new Map();
    const openFile = async (file, pr) => reader.open(await fetchBytes(apiFetch2, file.path), pr, file);
    const isFinal = (e) => !isNetworkError(e) && !isOlderCopy(e);
    async function readDeltas(files, baseId, pr, onProgress) {
      const todo = files.filter((f) => {
        const c = deltas[f.path];
        return !c || c.bad && c.mtime !== f.mtime;
      });
      for (let i = 0; i < todo.length; i += 4) {
        if (onProgress && todo.length > 1) onProgress(i, todo.length);
        await Promise.all(todo.slice(i, i + 4).map((f) => shareInFlight(openingDeltas, f.path, async () => {
          try {
            const env = await openFile(f, pr);
            const feats = deltaFeatures(env, baseId);
            deltas[f.path] = feats ? { features: feats, exportedAt: env.exportedAt, deviceName: env.deviceName, seq: env.seq } : { bad: true, mtime: f.mtime };
          } catch (e) {
            if (isFinal(e)) deltas[f.path] = { bad: true, mtime: f.mtime };
          }
        })));
      }
      return files.map((f) => deltas[f.path]).filter((d) => d && d.features);
    }
    async function openSealed(file, pr, storeNode, onProgress) {
      const { passphrase } = pr;
      let entry = bases[file.path];
      const stamp = file.mtime + "|" + (file.size ?? "");
      if (entry && entry.mtime === stamp && entry.passphrase === passphrase) {
        if (entry.error) throw entry.error;
      } else {
        try {
          const env = await shareInFlight(opening, file.path + "|" + stamp + "|" + passphrase, () => openFile(file, pr));
          entry = { mtime: stamp, passphrase, env, baseSets: traceSets(env), sets: null, deltaSig: null, deltas: [] };
          entry.sets = entry.baseSets;
          bases[file.path] = entry;
          for (const k of staleDeltaKeys(deltas, dirOf2(file.path), env.baseId, parseDeltaName)) delete deltas[k];
        } catch (e) {
          const last = bases[file.path], good = last && last.passphrase === passphrase ? last.error ? last.good : last : null;
          if (isOlderCopy(e)) {
            if (good) return good;
            throw e;
          }
          if (isFinal(e)) bases[file.path] = { mtime: stamp, passphrase, error: e, good };
          throw e;
        }
      }
      const baseId = entry.env.baseId;
      const files = deltaFilesFor(storeNode, baseId);
      if (files.length || entry.deltaSig) {
        const sig = files.map((f) => f.path + "|" + f.mtime).join(",");
        if (sig !== entry.deltaSig) {
          try {
            const read = await readDeltas(files, baseId, pr, onProgress);
            entry.deltaSig = files.every((f) => deltas[f.path]) ? sig : "retry";
            if (read.length !== entry.deltas.length || read.some((d, i) => d !== entry.deltas[i])) {
              entry.deltas = read;
              entry.sets = combineSets(entry.baseSets, read.map((d) => d.features));
            }
          } catch (e) {
          }
        }
      }
      return entry;
    }
    async function readDays(state, storeNode, pr, onMonth = () => {
    }) {
      const { passphrase } = pr;
      const files = dayFilesFor(storeNode);
      let done = 0;
      await syncMonthReads({
        files,
        reads: state.reads,
        cache: months,
        passphrase,
        isFinal,
        load: async (f) => readMonth(await openFile(f, pr)),
        onLoad: () => onMonth(++done, files.length)
      });
      state.noFiles = files.length === 0;
      state.map = mergeDays([...state.reads.values()]);
      const pf = parkingFileFor(storeNode);
      if (!pf) {
        state.parking = null;
        return;
      }
      const c = parkings[pf.path];
      if (c && c.mtime === pf.mtime && c.passphrase === passphrase) {
        state.parking = c.rec;
        return;
      }
      try {
        state.parking = readParking(await openFile(pf, pr));
        parkings[pf.path] = { mtime: pf.mtime, passphrase, rec: state.parking };
      } catch (e) {
        if (isOlderCopy(e)) state.parking = c && c.passphrase === passphrase ? c.rec : null;
        else if (isFinal(e)) {
          parkings[pf.path] = { mtime: pf.mtime, passphrase, rec: null };
          state.parking = null;
        }
      }
    }
    async function readMarker(marker, pr) {
      const c = markers2[marker.path];
      if (c && c.mtime === marker.mtime && c.passphrase === pr.passphrase) return c.verdict;
      const verdict = await checkUnpairMarker({ fetchBytes: () => fetchBytes(apiFetch2, marker.path), open: (bytes) => reader.open(bytes, pr, marker) });
      if (verdict !== "retry") markers2[marker.path] = { mtime: marker.mtime, passphrase: pr.passphrase, verdict };
      return verdict;
    }
    async function readGroup(storeNode, pr) {
      const { passphrase } = pr, path = dirOf2(pr.sealedPath) + "/" + GROUP_FILE;
      const file = storeNode && (storeNode.children || []).find((c) => c.path === path && c.type === "file");
      if (!file) {
        delete groups[path];
        return null;
      }
      const last = groups[path] && groups[path].passphrase === passphrase ? groups[path] : null;
      const mtime = file.mtime + "|" + (file.size ?? "");
      if (last && last.mtime === mtime) return last;
      const mark = reading[path] = {};
      let entry, keep = true;
      try {
        entry = { mtime, passphrase, group: readGroupFile(await openFile(file, pr)), note: "" };
      } catch (e) {
        keep = isFinal(e);
        entry = isNetworkError(e) ? last : { mtime, passphrase, group: last && last.group, note: isOlderCopy(e) ? "older" : "unreadable" };
      }
      if (reading[path] !== mark) return null;
      delete reading[path];
      if (keep) groups[path] = entry;
      return entry;
    }
    return {
      openSealed,
      readDays,
      readMarker,
      readGroup,
      /** Forgets the groups only: of this phone, or of all. */
      forgetGroups: (dir) => {
        for (const c of [groups, reading]) {
          if (dir) dropDeviceCaches(dir, c);
          else for (const k of Object.keys(c)) delete c[k];
        }
      },
      /** Forgets everything opened of a phone (CR-B4). */
      forget: (dir) => dropDeviceCaches(dir, ...all),
      /** Forgets its trace only. */
      forgetTrace: (dir) => dropDeviceCaches(dir, bases, deltas),
      /** Forgets every phone. */
      forgetAll: () => {
        for (const c of all) for (const k of Object.keys(c)) delete c[k];
      }
    };
  }

  // src/last-fix.mjs
  function lastFixIso(props) {
    const v = props && props.last_fix_ts;
    if (v === void 0 || v === null || v === "") return "";
    const d = new Date(typeof v === "number" ? v : String(v));
    return isNaN(d) ? "" : d.toISOString();
  }

  // src/html.mjs
  function escHtml(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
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
  var BUCKETS = 6;
  function activitiesOf(pts) {
    return pts.map((p) => activityOf(p) || "");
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
    const motions = o.byActivity ? activitiesOf(pts) : null;
    const idxOf = new Map(pts.map((p, i) => [p, i]));
    const gaps = findGaps(pts);
    const cutBefore = new Set(gaps.map((g) => g.i));
    const runs = [];
    {
      let cur = [];
      for (let i = 0; i < n; i++) {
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
      const text2 = gapLabel(g, a, b, o.gapReasonText);
      L2.polyline(ll, { color: "#6b7280", weight: 2, opacity: 0.6, dashArray: "10 8", interactive: false }).addTo(layer);
      L2.polyline(ll, { color: "#6b7280", weight: 14, opacity: 0 }).bindTooltip(escHtml(text2), { sticky: true }).addTo(layer);
    });
    function lineStyle(motion, b) {
      return {
        color: motions && o.activityColors && o.activityColors[motion] || style.arc,
        weight: 3,
        dashArray: "2 7",
        lineCap: "round",
        opacity: 0.3 + 0.7 * (b / (BUCKETS - 1)),
        interactive: false
      };
    }
    function drawLines(runPts, samples) {
      const buckets = /* @__PURE__ */ new Map();
      for (let k = 1; k < runPts.length; k++) {
        const i = idxOf.get(runPts[k]);
        const age = Math.min(BUCKETS - 1, Math.floor((i - 1) / Math.max(1, n - 1) * BUCKETS));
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
      const pad = L2.circleMarker([p.lat, p.lon], odd ? { radius, color: "#6b7280", weight: 1.5, dashArray: "2 2", fillColor: "#ffffff", fillOpacity: 0.15, opacity: 0.8 } : { radius, color: style.stroke, weight: 1, fillColor: style.pad, fillOpacity: 0.35 + 0.65 * fade, opacity: 0.4 + 0.6 * fade }).bindTooltip(escHtml(o.label(p)), { direction: "top", offset: [0, -6] });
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
        pts.forEach((p) => drawPad(p));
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
          if (vis[k]) shown.push(p);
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
    return { gaps, update: render, stats: () => ({ ...stat, n, gaps: gaps.length }) };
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
    const out = { src: [], times: [], until: [], nums: [], activity: [], gapReason: [] };
    (pts || []).forEach((p, i) => {
      if (!p || !Number.isFinite(p.t) || p.t <= 0) return;
      const props = p.f && p.f.properties || {};
      const r = props.replaced_timestamp;
      const ru = typeof r === "number" ? r : Date.parse(r || "");
      out.src.push(i);
      out.times.push(p.t);
      out.until.push(Number.isFinite(ru) ? Math.max(p.t, ru) : p.t);
      out.nums.push(p.num);
      out.activity.push(activityOf(p) || "");
      out.gapReason.push(typeof props.gap_reason === "string" ? props.gap_reason : "");
    });
    return out;
  }
  function findInIndex(idx, requested, gapMs = STAY_MIN_MS) {
    return findMoment(idx.times, requested, gapMs, (i) => idx.gapReason[i] !== "", (i) => idx.until[i]);
  }
  var two3 = (n) => String(n).padStart(2, "0");
  var localOffsetAt = (ms) => -new Date(ms).getTimezoneOffset();
  function toInputValue(ms, offsetAt = localOffsetAt) {
    const d = new Date(ms + offsetAt(ms) * 6e4);
    return d.getUTCFullYear() + "-" + two3(d.getUTCMonth() + 1) + "-" + two3(d.getUTCDate()) + "T" + two3(d.getUTCHours()) + ":" + two3(d.getUTCMinutes());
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
    if (s < 60) return t("under_1_min");
    const min = Math.floor(s / 60);
    if (min < 60) return min + " min";
    const h2 = Math.floor(min / 60), r = min % 60;
    return r === 0 ? h2 + " h" : h2 + " h " + r;
  }
  var REASONS = ["process_restarted", "alarm_late", "service_overdue", "timer_late", "location_off", "permission_missing", "recording_off", "no_fix", "no_gps_fix", "unknown"];
  function gapReasonWords(code) {
    return t("trace_gap_reason_" + (REASONS.includes(code) ? code : "unknown"));
  }
  var ACTIVITY = { walk: "find_moment_act_walk", run: "find_moment_act_run", bike: "find_moment_act_bike", vehicle: "find_moment_act_vehicle", rest: "find_moment_act_rest", parking: "find_moment_act_parking" };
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
    const act = ACTIVITY[idx.activity[r.index]];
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

  // src/page.mjs
  document.documentElement.lang = useLanguages(typeof navigator !== "undefined" ? navigator.languages : []);
  applyStatic();
  var $ = (id) => document.getElementById(id);
  applyPalette(document.documentElement, "light");
  try {
    app.viewPrefs = parsePrefs(localStorage.getItem("hopmap.viewPrefs"));
  } catch (e) {
  }
  function savePrefs() {
    try {
      localStorage.setItem("hopmap.viewPrefs", JSON.stringify(app.viewPrefs));
    } catch (e) {
    }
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
  function setDevTitle(t2) {
    const el = $("devTitle");
    if (!el) return;
    el.textContent = t2 || "";
    el.hidden = !t2;
  }
  var busy = createBusy({
    render: (lines) => {
      const el = $("busyLine");
      if (!el) return;
      el.hidden = !lines.length;
      el.textContent = lines.length ? lines[lines.length - 1] : "";
    },
    onError: (text2) => setStatus(text2, "err")
  });
  var API_TOKEN = window.hopmapApiToken || (/(?:^#|&)k=([0-9a-f]{16,})/.exec(location.hash || "") || [])[1] || "";
  var apiFetch = makeApiFetch({ fetchImpl: (u, o) => fetch(u, o), token: API_TOKEN });
  function fmtTs(ts) {
    const d = new Date(ts);
    if (isNaN(d)) return t("invalid_time");
    const utc2 = d.toISOString().slice(0, 19).replace("T", " ") + " UTC";
    return d.toLocaleString(dateLocale(), { hour12: false }) + "  (" + utc2 + ")";
  }
  var fmtSec = (s) => s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Math.round(s)} s`;
  var fmtMeters = (m) => m >= 1e3 ? num(m / 1e3, 2) + " km" : Math.round(m) + " m";
  var kv = (k, v) => `<div><b>${escHtml(k)}</b></div><div>${escHtml(String(v))}</div>`;
  function setStatus(msg, cls) {
    const s = $("davStatus");
    if (!s) return;
    s.textContent = msg;
    s.className = "status " + (cls || "");
  }

  // src/map.mjs
  var map = L.map("map", { zoomControl: false }).setView([48.8566, 2.3522], 5);
  L.control.zoom({ zoomInTitle: t("ui_zoom_in"), zoomOutTitle: t("ui_zoom_out") }).addTo(map);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
  }).addTo(map);
  map.keyboard.disable();
  map.on("dragstart zoomstart", () => {
    app.followPosition = false;
    updateFollowBtn();
  });
  function updateFollowBtn() {
    const b = $("followBtn");
    if (b) b.classList.toggle("on", app.followPosition);
  }
  var camera = createCameraState();

  // src/replay.mjs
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

  // node_modules/pond-desktop/src/bytes.mjs
  var hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  function b64(b) {
    let s = "";
    for (const x of b) s += String.fromCharCode(x);
    return btoa(s);
  }
  var unb64 = (s) => Uint8Array.from(atob(String(s)), (c) => c.charCodeAt(0));
  var b64u = (b) => b64(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  var unb64u = (s) => unb64(String(s).replace(/-/g, "+").replace(/_/g, "/"));
  function concat2(...parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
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
  function sixDigits(mac) {
    const v = (mac[0] << 24 >>> 0) + (mac[1] << 16) + (mac[2] << 8) + mac[3];
    return String(v % 1e6).padStart(6, "0");
  }
  var spaced = (code) => `${code.slice(0, 3)} ${code.slice(3)}`;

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
  var SEAL_READS = 2;
  var LEASE_MS = 6e5;
  var RENEW_WHEN_LEFT_MS = LEASE_MS / 2;
  var MIN_WRITE_GAP_MS = 6e4;
  var SESSION_MAX_MS = 30 * 6e4;
  var POLL_WATCHING_MS = 3e4;
  var POLL_IDLE_MS = 6e4;
  async function aesKey2(passphrase, kind, deviceId, usage, subtle) {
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
    const fill2 = (PAD_BLOCK - n % PAD_BLOCK) % PAD_BLOCK;
    return JSON.stringify({ ...obj, _pad: " ".repeat(fill2) });
  }
  async function sealWatchFile(kind, obj, passphrase, deviceId, { subtle = globalThis.crypto.subtle, random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)), pad = true } = {}) {
    if (!INFO_PREFIX[kind]) throw new Error("unknown kind");
    const nonce = random(12);
    const key = await aesKey2(passphrase, kind, deviceId, "encrypt", subtle);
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
      const key = await aesKey2(passphrase, kind, deviceId, "decrypt", subtle);
      const pt = await subtle.decrypt({ name: "AES-GCM", iv: b.subarray(5, 17), additionalData: aadOf(kind, deviceId) }, key, b.subarray(17));
      const obj = JSON.parse(dec.decode(pt));
      return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : null;
    } catch (e) {
      return null;
    }
  }
  function buildRequest(nowMs, prevIssuedAt, { random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)), leaseMs = LEASE_MS } = {}) {
    const issuedAt = Math.max(nowMs, (Number.isFinite(prevIssuedAt) ? prevIssuedAt : 0) + 1);
    return { v: 1, kind: "watch", req: hex(random(16)), issuedAt, expiresAt: issuedAt + leaseMs, from: "viewer", seal: SEAL_READS };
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
  function saneFix(status) {
    const f = status && status.fix;
    if (!f || ![f.t, f.lat, f.lon].every(Number.isFinite) || Math.abs(f.lat) > 90 || Math.abs(f.lon) > 180) return null;
    return { t: f.t, lat: f.lat, lon: f.lon, accM: Number.isFinite(f.accM) ? f.accM : null };
  }
  function watchFix(status) {
    const w = status && status.watch;
    return w && w.state === "active" ? saneFix(status) : null;
  }

  // src/data-mode.mjs
  var isMinimum = (status) => !!status && status.dataMode === "minimum";
  var NO_BASE = { env: {}, sets: { filtered: [], raw: [], noRaw: true }, deltas: [] };
  var shownFix = (status) => isMinimum(status) ? saneFix(status) : watchFix(status);
  function isOldTrace(status, lastPointMs2) {
    if (!isMinimum(status) || !(lastPointMs2 > 0)) return false;
    const fix = saneFix(status);
    const last = Math.max(fix ? fix.t : 0, Number.isFinite(status.lastFixAt) ? status.lastFixAt : 0);
    return !(last > 0 && lastPointMs2 >= last);
  }
  var minimumText = (withGroup2) => t(withGroup2 ? "data_mode_minimum_group" : "data_mode_minimum");
  function minimumLine(status, sets, fmt, withGroup2 = false) {
    const last = latestFeatureTime(sets.filtered);
    const parts = [minimumText(withGroup2)];
    const fix = saneFix(status);
    if (fix && fix.t > last) parts.push(t("data_mode_position", { at: fmt(fix.t) }));
    if (isOldTrace(status, last)) parts.push(t("data_mode_old_trace", { at: fmt(last) }));
    if (!fix && !(last > 0)) parts.push(t("data_mode_no_position"));
    return parts.join(" ");
  }
  var oldTraceNote = (at) => ({ key: "data_mode_old_trace", params: { at }, tone: "info", kind: "old_trace", notCurrent: true, badge: false });
  function overlaySets(status, sets, prev) {
    if (!isMinimum(status)) return sets;
    const last = latestFeatureTime(sets.filtered);
    const fix = saneFix(status);
    if (!fix || fix.t <= last) return last > 0 && !isOldTrace(status, last) ? sets : null;
    if (prev && prev.fixAt === fix.t) return prev;
    const point = { type: "Feature", geometry: { type: "Point", coordinates: [fix.lon, fix.lat] }, properties: { timestamp: new Date(fix.t).toISOString(), ...fix.accM !== null && { accuracy_m: fix.accM } } };
    return { filtered: [point], raw: [], noRaw: true, fixAt: fix.t };
  }

  // src/gpx.mjs
  var modeWord = (trip) => english("mode_" + modeKey(effectiveMode(trip)));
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
    return `${modeWord(trip)} ${dateTz(trip.start, offMin)} ${clockTz(trip.start, offMin)}`;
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
    return `hopmap-${modeWord(trip).toLowerCase().replace(/\s+/g, "-")}-${dateTz(trip.start, offMin)}-${clockTz(trip.start, offMin).replace(":", "")}.gpx`;
  }
  var dayFileName = (day) => `hopmap-${day.date}.gpx`;
  function rangeFileName(offMin, t2) {
    return `hopmap-trace-${dateTz(t2, offMin)}-${clockTz(t2, offMin).replace(":", "")}.gpx`;
  }

  // src/calendar.mjs
  var BUCKETS2 = [[15 * 60, 8], [60 * 60, 12], [3 * 3600, 16], [Infinity, 20]];
  var MIN_DOT_S = 60;
  function bucketOf(seconds) {
    if (!(typeof seconds === "number" && Number.isFinite(seconds)) || seconds < MIN_DOT_S) return 0;
    for (let i = 0; i < BUCKETS2.length; i++) if (seconds < BUCKETS2[i][0]) return i + 1;
    return BUCKETS2.length;
  }
  var dotSize = (bucket) => bucket >= 1 && bucket <= BUCKETS2.length ? BUCKETS2[bucket - 1][1] : 0;
  var DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
  var MONTH_RE = /^(\d{4})-(\d{2})$/;
  var two4 = (n) => String(n).padStart(2, "0");
  var ymd = (ms) => {
    const d = new Date(ms);
    return d.getUTCFullYear() + "-" + two4(d.getUTCMonth() + 1) + "-" + two4(d.getUTCDate());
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
    return Math.floor(idx / 12) + "-" + two4(idx % 12 + 1);
  }
  function monthTitle(ym) {
    const m = MONTH_RE.exec(ym);
    return m ? t("date_month_" + (+m[2] - 1)) + " " + m[1] : ym;
  }
  var weekdays = () => [1, 2, 3, 4, 5, 6, 0].map((i) => t("date_wd_" + i));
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
    const num3 = +date.slice(8, 10);
    if (day) {
      const dots = dayActivities(day).map((a) => ({ id: a.id, title: a.title, slot: a.slot, s: a.s, bucket: bucketOf(a.s), size: dotSize(bucketOf(a.s)), label: dotText(a) })).filter((d) => d.bucket > 0);
      const label = name + (name === t("days_today") || name === t("days_yesterday") ? " (" + date + ")" : "") + ": " + (dots.length ? dots.map((d) => d.label).join(", ") : t("cal_no_trip"));
      return { date, num: num3, inMonth, state: dots.length ? "recorded" : "empty", dots, label };
    }
    const outside = !!(first && last) && (date < first || date > last);
    return { date, num: num3, inMonth, state: outside ? "outside" : "none", dots: [], label: name + ": " + t(outside ? "cal_outside" : "cal_not_recorded") };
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
    return { ym, title: monthTitle(ym), weekdays: weekdays(), weeks };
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
      sizes: BUCKETS2.map(([, size], i) => ({ size, text: t("cal_size_" + (i + 1)) }))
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
      if (m.minimum) {
        box.append(plainLine(minimumText(m.group)));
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
        el.append(h("div", { class: "card" }, plainLine(m.minimum ? minimumText(m.group) : noDaysLine())));
        return;
      }
      const sel = h("div", { class: "stats-sel", role: "group", "aria-label": t("stats_period_aria") });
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

  // node_modules/pond-desktop/src/x25519.mjs
  var KeyError = class extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  };
  var PKCS8 = Uint8Array.from([48, 46, 2, 1, 0, 48, 5, 6, 3, 43, 101, 110, 4, 34, 4, 32]);
  function importPrivate(priv, subtle) {
    if (priv?.length !== 32) throw new KeyError("badKey", "X25519: keys must be 32 bytes");
    return subtle.importKey("pkcs8", concat2(PKCS8, priv), { name: "X25519" }, true, ["deriveBits"]);
  }
  async function x25519Public(priv, subtle = globalThis.crypto.subtle) {
    return unb64u((await subtle.exportKey("jwk", await importPrivate(priv, subtle))).x);
  }
  async function x25519(priv, pub, subtle = globalThis.crypto.subtle) {
    if (pub?.length !== 32) throw new KeyError("badKey", "X25519: keys must be 32 bytes");
    const mine = await importPrivate(priv, subtle);
    let bits;
    try {
      const peer = await subtle.importKey("raw", pub, { name: "X25519" }, true, []);
      bits = new Uint8Array(await subtle.deriveBits({ name: "X25519", public: peer }, mine, 256));
    } catch {
      throw new KeyError("badKey", "X25519: bad key");
    }
    if (bits.every((b) => b === 0)) throw new KeyError("lowOrder", "X25519: low-order key");
    return bits;
  }

  // node_modules/pond-desktop/src/hopmap-pairing.mjs
  var enc2 = new TextEncoder();
  var LABEL = enc2.encode("HopMap-pair-v2");
  var LABEL_KEYS2 = enc2.encode("HopMap-pair-v2 keys");
  var LABEL_SAS = enc2.encode("HopMap-pair-v2 sas");
  var QR_PREFIX = "hopmap-pair:v2?";
  var PAIRING_FOLDER = "pairing";
  var VIEWER_SEALED_NAME = "keystore.sealed.viewer";
  var PairingError = class extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  };
  async function newSession({ nowSec, ttlSec = 600, vkPriv, id, s, exp, cryptoImpl = globalThis.crypto } = {}) {
    const random = (n) => cryptoImpl.getRandomValues(new Uint8Array(n));
    const session = {
      vkPriv: vkPriv || random(32),
      id: id || random(16),
      s: s || random(16),
      exp: exp ?? Math.floor(nowSec ?? Date.now() / 1e3) + ttlSec
    };
    session.vk = await x25519Public(session.vkPriv);
    session.idHex = hex(session.id);
    session.qr = `${QR_PREFIX}id=${session.idHex}&vk=${b64u(session.vk)}&s=${b64u(session.s)}&exp=${session.exp}`;
    return session;
  }
  function wipeSession(session) {
    if (!session) return;
    for (const k of ["vkPriv", "s"]) session[k]?.fill(0);
    session.qr = "";
  }
  var responsePath = (root, session) => `${root}/${PAIRING_FOLDER}/${session.idHex}.resp.json`;
  async function transcriptHash(session, pk, subtle = globalThis.crypto.subtle) {
    return new Uint8Array(await subtle.digest("SHA-256", concat2(LABEL, session.id, session.vk, pk, be64(session.exp))));
  }
  async function deriveKeys(shared, s, th, subtle = globalThis.crypto.subtle) {
    const ikm = await subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
    const okm = new Uint8Array(await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: s, info: concat2(LABEL_KEYS2, th) }, ikm, 512));
    return { kEnc: okm.slice(0, 32), kSas: okm.slice(32, 64) };
  }
  async function sasOf(kSas, subtle = globalThis.crypto.subtle) {
    const key = await subtle.importKey("raw", kSas, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return spaced(sixDigits(new Uint8Array(await subtle.sign("HMAC", key, LABEL_SAS))));
  }
  var passphraseOf = (p) => b64u(p);
  async function openResponse(session, resp, subtle = globalThis.crypto.subtle) {
    if (resp?.v !== 2) throw new PairingError("version", "pairing failed: unsupported version");
    const malformed = () => new PairingError("malformed", "pairing failed: malformed answer");
    let pk;
    let nonce;
    let ct;
    try {
      [pk, nonce, ct] = [unb64(resp.pk), unb64(resp.nonce), unb64(resp.ct)];
    } catch {
      throw malformed();
    }
    if (pk.length !== 32 || nonce.length !== 12 || ct.length !== 32 + 16) throw malformed();
    const th = await transcriptHash(session, pk, subtle);
    const { kEnc, kSas } = await deriveKeys(await x25519(session.vkPriv, pk, subtle), session.s, th, subtle);
    const aes = await subtle.importKey("raw", kEnc, "AES-GCM", false, ["decrypt"]);
    let p;
    try {
      p = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: nonce, additionalData: th, tagLength: 128 }, aes, ct));
    } catch {
      throw new PairingError("mismatch", "pairing failed: the answer does not match this session");
    }
    kEnc.fill(0);
    const sas = await sasOf(kSas, subtle);
    kSas.fill(0);
    return { p, sas, passphrase: passphraseOf(p) };
  }

  // src/pairing.mjs
  var CODES = ["version", "malformed", "mismatch", "badKey", "lowOrder"];
  var inWords = (fn) => async (...args) => {
    try {
      return await fn(...args);
    } catch (e) {
      throw CODES.includes(e.code) ? new Error(t("pair.err." + e.code)) : e;
    }
  };
  var x255192 = inWords(x25519);
  var openResponse2 = inWords(openResponse);

  // node_modules/pond-desktop/vendor/qrcode.mjs
  var qrcode = function(typeNumber, errorCorrectionLevel) {
    const PAD0 = 236;
    const PAD1 = 17;
    let _typeNumber = typeNumber;
    const _errorCorrectionLevel = QRErrorCorrectionLevel[errorCorrectionLevel];
    let _modules = null;
    let _moduleCount = 0;
    let _dataCache = null;
    const _dataList = [];
    const _this = {};
    const makeImpl = function(test, maskPattern) {
      _moduleCount = _typeNumber * 4 + 17;
      _modules = (function(moduleCount) {
        const modules = new Array(moduleCount);
        for (let row = 0; row < moduleCount; row += 1) {
          modules[row] = new Array(moduleCount);
          for (let col = 0; col < moduleCount; col += 1) {
            modules[row][col] = null;
          }
        }
        return modules;
      })(_moduleCount);
      setupPositionProbePattern(0, 0);
      setupPositionProbePattern(_moduleCount - 7, 0);
      setupPositionProbePattern(0, _moduleCount - 7);
      setupPositionAdjustPattern();
      setupTimingPattern();
      setupTypeInfo(test, maskPattern);
      if (_typeNumber >= 7) {
        setupTypeNumber(test);
      }
      if (_dataCache == null) {
        _dataCache = createData(_typeNumber, _errorCorrectionLevel, _dataList);
      }
      mapData(_dataCache, maskPattern);
    };
    const setupPositionProbePattern = function(row, col) {
      for (let r = -1; r <= 7; r += 1) {
        if (row + r <= -1 || _moduleCount <= row + r) continue;
        for (let c = -1; c <= 7; c += 1) {
          if (col + c <= -1 || _moduleCount <= col + c) continue;
          if (0 <= r && r <= 6 && (c == 0 || c == 6) || 0 <= c && c <= 6 && (r == 0 || r == 6) || 2 <= r && r <= 4 && 2 <= c && c <= 4) {
            _modules[row + r][col + c] = true;
          } else {
            _modules[row + r][col + c] = false;
          }
        }
      }
    };
    const getBestMaskPattern = function() {
      let minLostPoint = 0;
      let pattern = 0;
      for (let i = 0; i < 8; i += 1) {
        makeImpl(true, i);
        const lostPoint = QRUtil.getLostPoint(_this);
        if (i == 0 || minLostPoint > lostPoint) {
          minLostPoint = lostPoint;
          pattern = i;
        }
      }
      return pattern;
    };
    const setupTimingPattern = function() {
      for (let r = 8; r < _moduleCount - 8; r += 1) {
        if (_modules[r][6] != null) {
          continue;
        }
        _modules[r][6] = r % 2 == 0;
      }
      for (let c = 8; c < _moduleCount - 8; c += 1) {
        if (_modules[6][c] != null) {
          continue;
        }
        _modules[6][c] = c % 2 == 0;
      }
    };
    const setupPositionAdjustPattern = function() {
      const pos = QRUtil.getPatternPosition(_typeNumber);
      for (let i = 0; i < pos.length; i += 1) {
        for (let j = 0; j < pos.length; j += 1) {
          const row = pos[i];
          const col = pos[j];
          if (_modules[row][col] != null) {
            continue;
          }
          for (let r = -2; r <= 2; r += 1) {
            for (let c = -2; c <= 2; c += 1) {
              if (r == -2 || r == 2 || c == -2 || c == 2 || r == 0 && c == 0) {
                _modules[row + r][col + c] = true;
              } else {
                _modules[row + r][col + c] = false;
              }
            }
          }
        }
      }
    };
    const setupTypeNumber = function(test) {
      const bits = QRUtil.getBCHTypeNumber(_typeNumber);
      for (let i = 0; i < 18; i += 1) {
        const mod = !test && (bits >> i & 1) == 1;
        _modules[Math.floor(i / 3)][i % 3 + _moduleCount - 8 - 3] = mod;
      }
      for (let i = 0; i < 18; i += 1) {
        const mod = !test && (bits >> i & 1) == 1;
        _modules[i % 3 + _moduleCount - 8 - 3][Math.floor(i / 3)] = mod;
      }
    };
    const setupTypeInfo = function(test, maskPattern) {
      const data = _errorCorrectionLevel << 3 | maskPattern;
      const bits = QRUtil.getBCHTypeInfo(data);
      for (let i = 0; i < 15; i += 1) {
        const mod = !test && (bits >> i & 1) == 1;
        if (i < 6) {
          _modules[i][8] = mod;
        } else if (i < 8) {
          _modules[i + 1][8] = mod;
        } else {
          _modules[_moduleCount - 15 + i][8] = mod;
        }
      }
      for (let i = 0; i < 15; i += 1) {
        const mod = !test && (bits >> i & 1) == 1;
        if (i < 8) {
          _modules[8][_moduleCount - i - 1] = mod;
        } else if (i < 9) {
          _modules[8][15 - i - 1 + 1] = mod;
        } else {
          _modules[8][15 - i - 1] = mod;
        }
      }
      _modules[_moduleCount - 8][8] = !test;
    };
    const mapData = function(data, maskPattern) {
      let inc = -1;
      let row = _moduleCount - 1;
      let bitIndex = 7;
      let byteIndex = 0;
      const maskFunc = QRUtil.getMaskFunction(maskPattern);
      for (let col = _moduleCount - 1; col > 0; col -= 2) {
        if (col == 6) col -= 1;
        while (true) {
          for (let c = 0; c < 2; c += 1) {
            if (_modules[row][col - c] == null) {
              let dark = false;
              if (byteIndex < data.length) {
                dark = (data[byteIndex] >>> bitIndex & 1) == 1;
              }
              const mask = maskFunc(row, col - c);
              if (mask) {
                dark = !dark;
              }
              _modules[row][col - c] = dark;
              bitIndex -= 1;
              if (bitIndex == -1) {
                byteIndex += 1;
                bitIndex = 7;
              }
            }
          }
          row += inc;
          if (row < 0 || _moduleCount <= row) {
            row -= inc;
            inc = -inc;
            break;
          }
        }
      }
    };
    const createBytes = function(buffer, rsBlocks) {
      let offset = 0;
      let maxDcCount = 0;
      let maxEcCount = 0;
      const dcdata = new Array(rsBlocks.length);
      const ecdata = new Array(rsBlocks.length);
      for (let r = 0; r < rsBlocks.length; r += 1) {
        const dcCount = rsBlocks[r].dataCount;
        const ecCount = rsBlocks[r].totalCount - dcCount;
        maxDcCount = Math.max(maxDcCount, dcCount);
        maxEcCount = Math.max(maxEcCount, ecCount);
        dcdata[r] = new Array(dcCount);
        for (let i = 0; i < dcdata[r].length; i += 1) {
          dcdata[r][i] = 255 & buffer.getBuffer()[i + offset];
        }
        offset += dcCount;
        const rsPoly = QRUtil.getErrorCorrectPolynomial(ecCount);
        const rawPoly = qrPolynomial(dcdata[r], rsPoly.getLength() - 1);
        const modPoly = rawPoly.mod(rsPoly);
        ecdata[r] = new Array(rsPoly.getLength() - 1);
        for (let i = 0; i < ecdata[r].length; i += 1) {
          const modIndex = i + modPoly.getLength() - ecdata[r].length;
          ecdata[r][i] = modIndex >= 0 ? modPoly.getAt(modIndex) : 0;
        }
      }
      let totalCodeCount = 0;
      for (let i = 0; i < rsBlocks.length; i += 1) {
        totalCodeCount += rsBlocks[i].totalCount;
      }
      const data = new Array(totalCodeCount);
      let index = 0;
      for (let i = 0; i < maxDcCount; i += 1) {
        for (let r = 0; r < rsBlocks.length; r += 1) {
          if (i < dcdata[r].length) {
            data[index] = dcdata[r][i];
            index += 1;
          }
        }
      }
      for (let i = 0; i < maxEcCount; i += 1) {
        for (let r = 0; r < rsBlocks.length; r += 1) {
          if (i < ecdata[r].length) {
            data[index] = ecdata[r][i];
            index += 1;
          }
        }
      }
      return data;
    };
    const createData = function(typeNumber2, errorCorrectionLevel2, dataList) {
      const rsBlocks = QRRSBlock.getRSBlocks(typeNumber2, errorCorrectionLevel2);
      const buffer = qrBitBuffer();
      for (let i = 0; i < dataList.length; i += 1) {
        const data = dataList[i];
        buffer.put(data.getMode(), 4);
        buffer.put(data.getLength(), QRUtil.getLengthInBits(data.getMode(), typeNumber2));
        data.write(buffer);
      }
      let totalDataCount = 0;
      for (let i = 0; i < rsBlocks.length; i += 1) {
        totalDataCount += rsBlocks[i].dataCount;
      }
      if (buffer.getLengthInBits() > totalDataCount * 8) {
        throw "code length overflow. (" + buffer.getLengthInBits() + ">" + totalDataCount * 8 + ")";
      }
      if (buffer.getLengthInBits() + 4 <= totalDataCount * 8) {
        buffer.put(0, 4);
      }
      while (buffer.getLengthInBits() % 8 != 0) {
        buffer.putBit(false);
      }
      while (true) {
        if (buffer.getLengthInBits() >= totalDataCount * 8) {
          break;
        }
        buffer.put(PAD0, 8);
        if (buffer.getLengthInBits() >= totalDataCount * 8) {
          break;
        }
        buffer.put(PAD1, 8);
      }
      return createBytes(buffer, rsBlocks);
    };
    _this.addData = function(data, mode) {
      mode = mode || "Byte";
      let newData = null;
      switch (mode) {
        case "Numeric":
          newData = qrNumber(data);
          break;
        case "Alphanumeric":
          newData = qrAlphaNum(data);
          break;
        case "Byte":
          newData = qr8BitByte(data);
          break;
        case "Kanji":
          newData = qrKanji(data);
          break;
        default:
          throw "mode:" + mode;
      }
      _dataList.push(newData);
      _dataCache = null;
    };
    _this.isDark = function(row, col) {
      if (row < 0 || _moduleCount <= row || col < 0 || _moduleCount <= col) {
        throw row + "," + col;
      }
      return _modules[row][col];
    };
    _this.getModuleCount = function() {
      return _moduleCount;
    };
    _this.make = function() {
      if (_typeNumber < 1) {
        let typeNumber2 = 1;
        for (; typeNumber2 < 40; typeNumber2++) {
          const rsBlocks = QRRSBlock.getRSBlocks(typeNumber2, _errorCorrectionLevel);
          const buffer = qrBitBuffer();
          for (let i = 0; i < _dataList.length; i++) {
            const data = _dataList[i];
            buffer.put(data.getMode(), 4);
            buffer.put(data.getLength(), QRUtil.getLengthInBits(data.getMode(), typeNumber2));
            data.write(buffer);
          }
          let totalDataCount = 0;
          for (let i = 0; i < rsBlocks.length; i++) {
            totalDataCount += rsBlocks[i].dataCount;
          }
          if (buffer.getLengthInBits() <= totalDataCount * 8) {
            break;
          }
        }
        _typeNumber = typeNumber2;
      }
      makeImpl(false, getBestMaskPattern());
    };
    _this.createTableTag = function(cellSize, margin) {
      cellSize = cellSize || 2;
      margin = typeof margin == "undefined" ? cellSize * 4 : margin;
      let qrHtml = "";
      qrHtml += '<table style="';
      qrHtml += " border-width: 0px; border-style: none;";
      qrHtml += " border-collapse: collapse;";
      qrHtml += " padding: 0px; margin: " + margin + "px;";
      qrHtml += '">';
      qrHtml += "<tbody>";
      for (let r = 0; r < _this.getModuleCount(); r += 1) {
        qrHtml += "<tr>";
        for (let c = 0; c < _this.getModuleCount(); c += 1) {
          qrHtml += '<td style="';
          qrHtml += " border-width: 0px; border-style: none;";
          qrHtml += " border-collapse: collapse;";
          qrHtml += " padding: 0px; margin: 0px;";
          qrHtml += " width: " + cellSize + "px;";
          qrHtml += " height: " + cellSize + "px;";
          qrHtml += " background-color: ";
          qrHtml += _this.isDark(r, c) ? "#000000" : "#ffffff";
          qrHtml += ";";
          qrHtml += '"/>';
        }
        qrHtml += "</tr>";
      }
      qrHtml += "</tbody>";
      qrHtml += "</table>";
      return qrHtml;
    };
    _this.createSvgTag = function(cellSize, margin, alt, title) {
      let opts = {};
      if (typeof arguments[0] == "object") {
        opts = arguments[0];
        cellSize = opts.cellSize;
        margin = opts.margin;
        alt = opts.alt;
        title = opts.title;
      }
      cellSize = cellSize || 2;
      margin = typeof margin == "undefined" ? cellSize * 4 : margin;
      alt = typeof alt === "string" ? { text: alt } : alt || {};
      alt.text = alt.text || null;
      alt.id = alt.text ? alt.id || "qrcode-description" : null;
      title = typeof title === "string" ? { text: title } : title || {};
      title.text = title.text || null;
      title.id = title.text ? title.id || "qrcode-title" : null;
      const size = _this.getModuleCount() * cellSize + margin * 2;
      let c, mc, r, mr, qrSvg2 = "", rect;
      rect = "l" + cellSize + ",0 0," + cellSize + " -" + cellSize + ",0 0,-" + cellSize + "z ";
      qrSvg2 += '<svg version="1.1" xmlns="http://www.w3.org/2000/svg"';
      qrSvg2 += !opts.scalable ? ' width="' + size + 'px" height="' + size + 'px"' : "";
      qrSvg2 += ' viewBox="0 0 ' + size + " " + size + '" ';
      qrSvg2 += ' preserveAspectRatio="xMinYMin meet"';
      qrSvg2 += title.text || alt.text ? ' role="img" aria-labelledby="' + escapeXml([title.id, alt.id].join(" ").trim()) + '"' : "";
      qrSvg2 += ">";
      qrSvg2 += title.text ? '<title id="' + escapeXml(title.id) + '">' + escapeXml(title.text) + "</title>" : "";
      qrSvg2 += alt.text ? '<description id="' + escapeXml(alt.id) + '">' + escapeXml(alt.text) + "</description>" : "";
      qrSvg2 += '<rect width="100%" height="100%" fill="white" cx="0" cy="0"/>';
      qrSvg2 += '<path d="';
      for (r = 0; r < _this.getModuleCount(); r += 1) {
        mr = r * cellSize + margin;
        for (c = 0; c < _this.getModuleCount(); c += 1) {
          if (_this.isDark(r, c)) {
            mc = c * cellSize + margin;
            qrSvg2 += "M" + mc + "," + mr + rect;
          }
        }
      }
      qrSvg2 += '" stroke="transparent" fill="black"/>';
      qrSvg2 += "</svg>";
      return qrSvg2;
    };
    _this.createDataURL = function(cellSize, margin) {
      cellSize = cellSize || 2;
      margin = typeof margin == "undefined" ? cellSize * 4 : margin;
      const size = _this.getModuleCount() * cellSize + margin * 2;
      const min = margin;
      const max = size - margin;
      return createDataURL(size, size, function(x, y) {
        if (min <= x && x < max && min <= y && y < max) {
          const c = Math.floor((x - min) / cellSize);
          const r = Math.floor((y - min) / cellSize);
          return _this.isDark(r, c) ? 0 : 1;
        } else {
          return 1;
        }
      });
    };
    _this.createImgTag = function(cellSize, margin, alt) {
      cellSize = cellSize || 2;
      margin = typeof margin == "undefined" ? cellSize * 4 : margin;
      const size = _this.getModuleCount() * cellSize + margin * 2;
      let img = "";
      img += "<img";
      img += ' src="';
      img += _this.createDataURL(cellSize, margin);
      img += '"';
      img += ' width="';
      img += size;
      img += '"';
      img += ' height="';
      img += size;
      img += '"';
      if (alt) {
        img += ' alt="';
        img += escapeXml(alt);
        img += '"';
      }
      img += "/>";
      return img;
    };
    const escapeXml = function(s) {
      let escaped = "";
      for (let i = 0; i < s.length; i += 1) {
        const c = s.charAt(i);
        switch (c) {
          case "<":
            escaped += "&lt;";
            break;
          case ">":
            escaped += "&gt;";
            break;
          case "&":
            escaped += "&amp;";
            break;
          case '"':
            escaped += "&quot;";
            break;
          default:
            escaped += c;
            break;
        }
      }
      return escaped;
    };
    const _createHalfASCII = function(margin) {
      const cellSize = 1;
      margin = typeof margin == "undefined" ? cellSize * 2 : margin;
      const size = _this.getModuleCount() * cellSize + margin * 2;
      const min = margin;
      const max = size - margin;
      let y, x, r1, r2, p;
      const blocks = {
        "\u2588\u2588": "\u2588",
        "\u2588 ": "\u2580",
        " \u2588": "\u2584",
        "  ": " "
      };
      const blocksLastLineNoMargin = {
        "\u2588\u2588": "\u2580",
        "\u2588 ": "\u2580",
        " \u2588": " ",
        "  ": " "
      };
      let ascii = "";
      for (y = 0; y < size; y += 2) {
        r1 = Math.floor((y - min) / cellSize);
        r2 = Math.floor((y + 1 - min) / cellSize);
        for (x = 0; x < size; x += 1) {
          p = "\u2588";
          if (min <= x && x < max && min <= y && y < max && _this.isDark(r1, Math.floor((x - min) / cellSize))) {
            p = " ";
          }
          if (min <= x && x < max && min <= y + 1 && y + 1 < max && _this.isDark(r2, Math.floor((x - min) / cellSize))) {
            p += " ";
          } else {
            p += "\u2588";
          }
          ascii += margin < 1 && y + 1 >= max ? blocksLastLineNoMargin[p] : blocks[p];
        }
        ascii += "\n";
      }
      if (size % 2 && margin > 0) {
        return ascii.substring(0, ascii.length - size - 1) + Array(size + 1).join("\u2580");
      }
      return ascii.substring(0, ascii.length - 1);
    };
    _this.createASCII = function(cellSize, margin) {
      cellSize = cellSize || 1;
      if (cellSize < 2) {
        return _createHalfASCII(margin);
      }
      cellSize -= 1;
      margin = typeof margin == "undefined" ? cellSize * 2 : margin;
      const size = _this.getModuleCount() * cellSize + margin * 2;
      const min = margin;
      const max = size - margin;
      let y, x, r, p;
      const white = Array(cellSize + 1).join("\u2588\u2588");
      const black = Array(cellSize + 1).join("  ");
      let ascii = "";
      let line = "";
      for (y = 0; y < size; y += 1) {
        r = Math.floor((y - min) / cellSize);
        line = "";
        for (x = 0; x < size; x += 1) {
          p = 1;
          if (min <= x && x < max && min <= y && y < max && _this.isDark(r, Math.floor((x - min) / cellSize))) {
            p = 0;
          }
          line += p ? white : black;
        }
        for (r = 0; r < cellSize; r += 1) {
          ascii += line + "\n";
        }
      }
      return ascii.substring(0, ascii.length - 1);
    };
    _this.renderTo2dContext = function(context, cellSize) {
      cellSize = cellSize || 2;
      const length = _this.getModuleCount();
      for (let row = 0; row < length; row++) {
        for (let col = 0; col < length; col++) {
          context.fillStyle = _this.isDark(row, col) ? "black" : "white";
          context.fillRect(col * cellSize, row * cellSize, cellSize, cellSize);
        }
      }
    };
    return _this;
  };
  qrcode.stringToBytes = function(s) {
    const bytes = [];
    for (let i = 0; i < s.length; i += 1) {
      const c = s.charCodeAt(i);
      bytes.push(c & 255);
    }
    return bytes;
  };
  qrcode.createStringToBytes = function(unicodeData, numChars) {
    const unicodeMap = (function() {
      const bin = base64DecodeInputStream(unicodeData);
      const read = function() {
        const b = bin.read();
        if (b == -1) throw "eof";
        return b;
      };
      let count = 0;
      const unicodeMap2 = {};
      while (true) {
        const b0 = bin.read();
        if (b0 == -1) break;
        const b1 = read();
        const b2 = read();
        const b3 = read();
        const k = String.fromCharCode(b0 << 8 | b1);
        const v = b2 << 8 | b3;
        unicodeMap2[k] = v;
        count += 1;
      }
      if (count != numChars) {
        throw count + " != " + numChars;
      }
      return unicodeMap2;
    })();
    const unknownChar = "?".charCodeAt(0);
    return function(s) {
      const bytes = [];
      for (let i = 0; i < s.length; i += 1) {
        const c = s.charCodeAt(i);
        if (c < 128) {
          bytes.push(c);
        } else {
          const b = unicodeMap[s.charAt(i)];
          if (typeof b == "number") {
            if ((b & 255) == b) {
              bytes.push(b);
            } else {
              bytes.push(b >>> 8);
              bytes.push(b & 255);
            }
          } else {
            bytes.push(unknownChar);
          }
        }
      }
      return bytes;
    };
  };
  var QRMode = {
    MODE_NUMBER: 1 << 0,
    MODE_ALPHA_NUM: 1 << 1,
    MODE_8BIT_BYTE: 1 << 2,
    MODE_KANJI: 1 << 3
  };
  var QRErrorCorrectionLevel = {
    L: 1,
    M: 0,
    Q: 3,
    H: 2
  };
  var QRMaskPattern = {
    PATTERN000: 0,
    PATTERN001: 1,
    PATTERN010: 2,
    PATTERN011: 3,
    PATTERN100: 4,
    PATTERN101: 5,
    PATTERN110: 6,
    PATTERN111: 7
  };
  var QRUtil = (function() {
    const PATTERN_POSITION_TABLE = [
      [],
      [6, 18],
      [6, 22],
      [6, 26],
      [6, 30],
      [6, 34],
      [6, 22, 38],
      [6, 24, 42],
      [6, 26, 46],
      [6, 28, 50],
      [6, 30, 54],
      [6, 32, 58],
      [6, 34, 62],
      [6, 26, 46, 66],
      [6, 26, 48, 70],
      [6, 26, 50, 74],
      [6, 30, 54, 78],
      [6, 30, 56, 82],
      [6, 30, 58, 86],
      [6, 34, 62, 90],
      [6, 28, 50, 72, 94],
      [6, 26, 50, 74, 98],
      [6, 30, 54, 78, 102],
      [6, 28, 54, 80, 106],
      [6, 32, 58, 84, 110],
      [6, 30, 58, 86, 114],
      [6, 34, 62, 90, 118],
      [6, 26, 50, 74, 98, 122],
      [6, 30, 54, 78, 102, 126],
      [6, 26, 52, 78, 104, 130],
      [6, 30, 56, 82, 108, 134],
      [6, 34, 60, 86, 112, 138],
      [6, 30, 58, 86, 114, 142],
      [6, 34, 62, 90, 118, 146],
      [6, 30, 54, 78, 102, 126, 150],
      [6, 24, 50, 76, 102, 128, 154],
      [6, 28, 54, 80, 106, 132, 158],
      [6, 32, 58, 84, 110, 136, 162],
      [6, 26, 54, 82, 110, 138, 166],
      [6, 30, 58, 86, 114, 142, 170]
    ];
    const G15 = 1 << 10 | 1 << 8 | 1 << 5 | 1 << 4 | 1 << 2 | 1 << 1 | 1 << 0;
    const G18 = 1 << 12 | 1 << 11 | 1 << 10 | 1 << 9 | 1 << 8 | 1 << 5 | 1 << 2 | 1 << 0;
    const G15_MASK = 1 << 14 | 1 << 12 | 1 << 10 | 1 << 4 | 1 << 1;
    const _this = {};
    const getBCHDigit = function(data) {
      let digit = 0;
      while (data != 0) {
        digit += 1;
        data >>>= 1;
      }
      return digit;
    };
    _this.getBCHTypeInfo = function(data) {
      let d = data << 10;
      while (getBCHDigit(d) - getBCHDigit(G15) >= 0) {
        d ^= G15 << getBCHDigit(d) - getBCHDigit(G15);
      }
      return (data << 10 | d) ^ G15_MASK;
    };
    _this.getBCHTypeNumber = function(data) {
      let d = data << 12;
      while (getBCHDigit(d) - getBCHDigit(G18) >= 0) {
        d ^= G18 << getBCHDigit(d) - getBCHDigit(G18);
      }
      return data << 12 | d;
    };
    _this.getPatternPosition = function(typeNumber) {
      return PATTERN_POSITION_TABLE[typeNumber - 1];
    };
    _this.getMaskFunction = function(maskPattern) {
      switch (maskPattern) {
        case QRMaskPattern.PATTERN000:
          return function(i, j) {
            return (i + j) % 2 == 0;
          };
        case QRMaskPattern.PATTERN001:
          return function(i, j) {
            return i % 2 == 0;
          };
        case QRMaskPattern.PATTERN010:
          return function(i, j) {
            return j % 3 == 0;
          };
        case QRMaskPattern.PATTERN011:
          return function(i, j) {
            return (i + j) % 3 == 0;
          };
        case QRMaskPattern.PATTERN100:
          return function(i, j) {
            return (Math.floor(i / 2) + Math.floor(j / 3)) % 2 == 0;
          };
        case QRMaskPattern.PATTERN101:
          return function(i, j) {
            return i * j % 2 + i * j % 3 == 0;
          };
        case QRMaskPattern.PATTERN110:
          return function(i, j) {
            return (i * j % 2 + i * j % 3) % 2 == 0;
          };
        case QRMaskPattern.PATTERN111:
          return function(i, j) {
            return (i * j % 3 + (i + j) % 2) % 2 == 0;
          };
        default:
          throw "bad maskPattern:" + maskPattern;
      }
    };
    _this.getErrorCorrectPolynomial = function(errorCorrectLength) {
      let a = qrPolynomial([1], 0);
      for (let i = 0; i < errorCorrectLength; i += 1) {
        a = a.multiply(qrPolynomial([1, QRMath.gexp(i)], 0));
      }
      return a;
    };
    _this.getLengthInBits = function(mode, type) {
      if (1 <= type && type < 10) {
        switch (mode) {
          case QRMode.MODE_NUMBER:
            return 10;
          case QRMode.MODE_ALPHA_NUM:
            return 9;
          case QRMode.MODE_8BIT_BYTE:
            return 8;
          case QRMode.MODE_KANJI:
            return 8;
          default:
            throw "mode:" + mode;
        }
      } else if (type < 27) {
        switch (mode) {
          case QRMode.MODE_NUMBER:
            return 12;
          case QRMode.MODE_ALPHA_NUM:
            return 11;
          case QRMode.MODE_8BIT_BYTE:
            return 16;
          case QRMode.MODE_KANJI:
            return 10;
          default:
            throw "mode:" + mode;
        }
      } else if (type < 41) {
        switch (mode) {
          case QRMode.MODE_NUMBER:
            return 14;
          case QRMode.MODE_ALPHA_NUM:
            return 13;
          case QRMode.MODE_8BIT_BYTE:
            return 16;
          case QRMode.MODE_KANJI:
            return 12;
          default:
            throw "mode:" + mode;
        }
      } else {
        throw "type:" + type;
      }
    };
    _this.getLostPoint = function(qrcode2) {
      const moduleCount = qrcode2.getModuleCount();
      let lostPoint = 0;
      for (let row = 0; row < moduleCount; row += 1) {
        for (let col = 0; col < moduleCount; col += 1) {
          let sameCount = 0;
          const dark = qrcode2.isDark(row, col);
          for (let r = -1; r <= 1; r += 1) {
            if (row + r < 0 || moduleCount <= row + r) {
              continue;
            }
            for (let c = -1; c <= 1; c += 1) {
              if (col + c < 0 || moduleCount <= col + c) {
                continue;
              }
              if (r == 0 && c == 0) {
                continue;
              }
              if (dark == qrcode2.isDark(row + r, col + c)) {
                sameCount += 1;
              }
            }
          }
          if (sameCount > 5) {
            lostPoint += 3 + sameCount - 5;
          }
        }
      }
      ;
      for (let row = 0; row < moduleCount - 1; row += 1) {
        for (let col = 0; col < moduleCount - 1; col += 1) {
          let count = 0;
          if (qrcode2.isDark(row, col)) count += 1;
          if (qrcode2.isDark(row + 1, col)) count += 1;
          if (qrcode2.isDark(row, col + 1)) count += 1;
          if (qrcode2.isDark(row + 1, col + 1)) count += 1;
          if (count == 0 || count == 4) {
            lostPoint += 3;
          }
        }
      }
      for (let row = 0; row < moduleCount; row += 1) {
        for (let col = 0; col < moduleCount - 6; col += 1) {
          if (qrcode2.isDark(row, col) && !qrcode2.isDark(row, col + 1) && qrcode2.isDark(row, col + 2) && qrcode2.isDark(row, col + 3) && qrcode2.isDark(row, col + 4) && !qrcode2.isDark(row, col + 5) && qrcode2.isDark(row, col + 6)) {
            lostPoint += 40;
          }
        }
      }
      for (let col = 0; col < moduleCount; col += 1) {
        for (let row = 0; row < moduleCount - 6; row += 1) {
          if (qrcode2.isDark(row, col) && !qrcode2.isDark(row + 1, col) && qrcode2.isDark(row + 2, col) && qrcode2.isDark(row + 3, col) && qrcode2.isDark(row + 4, col) && !qrcode2.isDark(row + 5, col) && qrcode2.isDark(row + 6, col)) {
            lostPoint += 40;
          }
        }
      }
      let darkCount = 0;
      for (let col = 0; col < moduleCount; col += 1) {
        for (let row = 0; row < moduleCount; row += 1) {
          if (qrcode2.isDark(row, col)) {
            darkCount += 1;
          }
        }
      }
      const ratio = Math.abs(100 * darkCount / moduleCount / moduleCount - 50) / 5;
      lostPoint += ratio * 10;
      return lostPoint;
    };
    return _this;
  })();
  var QRMath = (function() {
    const EXP_TABLE = new Array(256);
    const LOG_TABLE = new Array(256);
    for (let i = 0; i < 8; i += 1) {
      EXP_TABLE[i] = 1 << i;
    }
    for (let i = 8; i < 256; i += 1) {
      EXP_TABLE[i] = EXP_TABLE[i - 4] ^ EXP_TABLE[i - 5] ^ EXP_TABLE[i - 6] ^ EXP_TABLE[i - 8];
    }
    for (let i = 0; i < 255; i += 1) {
      LOG_TABLE[EXP_TABLE[i]] = i;
    }
    const _this = {};
    _this.glog = function(n) {
      if (n < 1) {
        throw "glog(" + n + ")";
      }
      return LOG_TABLE[n];
    };
    _this.gexp = function(n) {
      while (n < 0) {
        n += 255;
      }
      while (n >= 256) {
        n -= 255;
      }
      return EXP_TABLE[n];
    };
    return _this;
  })();
  var qrPolynomial = function(num3, shift) {
    if (typeof num3.length == "undefined") {
      throw num3.length + "/" + shift;
    }
    const _num = (function() {
      let offset = 0;
      while (offset < num3.length && num3[offset] == 0) {
        offset += 1;
      }
      const _num2 = new Array(num3.length - offset + shift);
      for (let i = 0; i < num3.length - offset; i += 1) {
        _num2[i] = num3[i + offset];
      }
      return _num2;
    })();
    const _this = {};
    _this.getAt = function(index) {
      return _num[index];
    };
    _this.getLength = function() {
      return _num.length;
    };
    _this.multiply = function(e) {
      const num4 = new Array(_this.getLength() + e.getLength() - 1);
      for (let i = 0; i < _this.getLength(); i += 1) {
        for (let j = 0; j < e.getLength(); j += 1) {
          num4[i + j] ^= QRMath.gexp(QRMath.glog(_this.getAt(i)) + QRMath.glog(e.getAt(j)));
        }
      }
      return qrPolynomial(num4, 0);
    };
    _this.mod = function(e) {
      if (_this.getLength() - e.getLength() < 0) {
        return _this;
      }
      const ratio = QRMath.glog(_this.getAt(0)) - QRMath.glog(e.getAt(0));
      const num4 = new Array(_this.getLength());
      for (let i = 0; i < _this.getLength(); i += 1) {
        num4[i] = _this.getAt(i);
      }
      for (let i = 0; i < e.getLength(); i += 1) {
        num4[i] ^= QRMath.gexp(QRMath.glog(e.getAt(i)) + ratio);
      }
      return qrPolynomial(num4, 0).mod(e);
    };
    return _this;
  };
  var QRRSBlock = (function() {
    const RS_BLOCK_TABLE = [
      // L
      // M
      // Q
      // H
      // 1
      [1, 26, 19],
      [1, 26, 16],
      [1, 26, 13],
      [1, 26, 9],
      // 2
      [1, 44, 34],
      [1, 44, 28],
      [1, 44, 22],
      [1, 44, 16],
      // 3
      [1, 70, 55],
      [1, 70, 44],
      [2, 35, 17],
      [2, 35, 13],
      // 4
      [1, 100, 80],
      [2, 50, 32],
      [2, 50, 24],
      [4, 25, 9],
      // 5
      [1, 134, 108],
      [2, 67, 43],
      [2, 33, 15, 2, 34, 16],
      [2, 33, 11, 2, 34, 12],
      // 6
      [2, 86, 68],
      [4, 43, 27],
      [4, 43, 19],
      [4, 43, 15],
      // 7
      [2, 98, 78],
      [4, 49, 31],
      [2, 32, 14, 4, 33, 15],
      [4, 39, 13, 1, 40, 14],
      // 8
      [2, 121, 97],
      [2, 60, 38, 2, 61, 39],
      [4, 40, 18, 2, 41, 19],
      [4, 40, 14, 2, 41, 15],
      // 9
      [2, 146, 116],
      [3, 58, 36, 2, 59, 37],
      [4, 36, 16, 4, 37, 17],
      [4, 36, 12, 4, 37, 13],
      // 10
      [2, 86, 68, 2, 87, 69],
      [4, 69, 43, 1, 70, 44],
      [6, 43, 19, 2, 44, 20],
      [6, 43, 15, 2, 44, 16],
      // 11
      [4, 101, 81],
      [1, 80, 50, 4, 81, 51],
      [4, 50, 22, 4, 51, 23],
      [3, 36, 12, 8, 37, 13],
      // 12
      [2, 116, 92, 2, 117, 93],
      [6, 58, 36, 2, 59, 37],
      [4, 46, 20, 6, 47, 21],
      [7, 42, 14, 4, 43, 15],
      // 13
      [4, 133, 107],
      [8, 59, 37, 1, 60, 38],
      [8, 44, 20, 4, 45, 21],
      [12, 33, 11, 4, 34, 12],
      // 14
      [3, 145, 115, 1, 146, 116],
      [4, 64, 40, 5, 65, 41],
      [11, 36, 16, 5, 37, 17],
      [11, 36, 12, 5, 37, 13],
      // 15
      [5, 109, 87, 1, 110, 88],
      [5, 65, 41, 5, 66, 42],
      [5, 54, 24, 7, 55, 25],
      [11, 36, 12, 7, 37, 13],
      // 16
      [5, 122, 98, 1, 123, 99],
      [7, 73, 45, 3, 74, 46],
      [15, 43, 19, 2, 44, 20],
      [3, 45, 15, 13, 46, 16],
      // 17
      [1, 135, 107, 5, 136, 108],
      [10, 74, 46, 1, 75, 47],
      [1, 50, 22, 15, 51, 23],
      [2, 42, 14, 17, 43, 15],
      // 18
      [5, 150, 120, 1, 151, 121],
      [9, 69, 43, 4, 70, 44],
      [17, 50, 22, 1, 51, 23],
      [2, 42, 14, 19, 43, 15],
      // 19
      [3, 141, 113, 4, 142, 114],
      [3, 70, 44, 11, 71, 45],
      [17, 47, 21, 4, 48, 22],
      [9, 39, 13, 16, 40, 14],
      // 20
      [3, 135, 107, 5, 136, 108],
      [3, 67, 41, 13, 68, 42],
      [15, 54, 24, 5, 55, 25],
      [15, 43, 15, 10, 44, 16],
      // 21
      [4, 144, 116, 4, 145, 117],
      [17, 68, 42],
      [17, 50, 22, 6, 51, 23],
      [19, 46, 16, 6, 47, 17],
      // 22
      [2, 139, 111, 7, 140, 112],
      [17, 74, 46],
      [7, 54, 24, 16, 55, 25],
      [34, 37, 13],
      // 23
      [4, 151, 121, 5, 152, 122],
      [4, 75, 47, 14, 76, 48],
      [11, 54, 24, 14, 55, 25],
      [16, 45, 15, 14, 46, 16],
      // 24
      [6, 147, 117, 4, 148, 118],
      [6, 73, 45, 14, 74, 46],
      [11, 54, 24, 16, 55, 25],
      [30, 46, 16, 2, 47, 17],
      // 25
      [8, 132, 106, 4, 133, 107],
      [8, 75, 47, 13, 76, 48],
      [7, 54, 24, 22, 55, 25],
      [22, 45, 15, 13, 46, 16],
      // 26
      [10, 142, 114, 2, 143, 115],
      [19, 74, 46, 4, 75, 47],
      [28, 50, 22, 6, 51, 23],
      [33, 46, 16, 4, 47, 17],
      // 27
      [8, 152, 122, 4, 153, 123],
      [22, 73, 45, 3, 74, 46],
      [8, 53, 23, 26, 54, 24],
      [12, 45, 15, 28, 46, 16],
      // 28
      [3, 147, 117, 10, 148, 118],
      [3, 73, 45, 23, 74, 46],
      [4, 54, 24, 31, 55, 25],
      [11, 45, 15, 31, 46, 16],
      // 29
      [7, 146, 116, 7, 147, 117],
      [21, 73, 45, 7, 74, 46],
      [1, 53, 23, 37, 54, 24],
      [19, 45, 15, 26, 46, 16],
      // 30
      [5, 145, 115, 10, 146, 116],
      [19, 75, 47, 10, 76, 48],
      [15, 54, 24, 25, 55, 25],
      [23, 45, 15, 25, 46, 16],
      // 31
      [13, 145, 115, 3, 146, 116],
      [2, 74, 46, 29, 75, 47],
      [42, 54, 24, 1, 55, 25],
      [23, 45, 15, 28, 46, 16],
      // 32
      [17, 145, 115],
      [10, 74, 46, 23, 75, 47],
      [10, 54, 24, 35, 55, 25],
      [19, 45, 15, 35, 46, 16],
      // 33
      [17, 145, 115, 1, 146, 116],
      [14, 74, 46, 21, 75, 47],
      [29, 54, 24, 19, 55, 25],
      [11, 45, 15, 46, 46, 16],
      // 34
      [13, 145, 115, 6, 146, 116],
      [14, 74, 46, 23, 75, 47],
      [44, 54, 24, 7, 55, 25],
      [59, 46, 16, 1, 47, 17],
      // 35
      [12, 151, 121, 7, 152, 122],
      [12, 75, 47, 26, 76, 48],
      [39, 54, 24, 14, 55, 25],
      [22, 45, 15, 41, 46, 16],
      // 36
      [6, 151, 121, 14, 152, 122],
      [6, 75, 47, 34, 76, 48],
      [46, 54, 24, 10, 55, 25],
      [2, 45, 15, 64, 46, 16],
      // 37
      [17, 152, 122, 4, 153, 123],
      [29, 74, 46, 14, 75, 47],
      [49, 54, 24, 10, 55, 25],
      [24, 45, 15, 46, 46, 16],
      // 38
      [4, 152, 122, 18, 153, 123],
      [13, 74, 46, 32, 75, 47],
      [48, 54, 24, 14, 55, 25],
      [42, 45, 15, 32, 46, 16],
      // 39
      [20, 147, 117, 4, 148, 118],
      [40, 75, 47, 7, 76, 48],
      [43, 54, 24, 22, 55, 25],
      [10, 45, 15, 67, 46, 16],
      // 40
      [19, 148, 118, 6, 149, 119],
      [18, 75, 47, 31, 76, 48],
      [34, 54, 24, 34, 55, 25],
      [20, 45, 15, 61, 46, 16]
    ];
    const qrRSBlock = function(totalCount, dataCount) {
      const _this2 = {};
      _this2.totalCount = totalCount;
      _this2.dataCount = dataCount;
      return _this2;
    };
    const _this = {};
    const getRsBlockTable = function(typeNumber, errorCorrectionLevel) {
      switch (errorCorrectionLevel) {
        case QRErrorCorrectionLevel.L:
          return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 0];
        case QRErrorCorrectionLevel.M:
          return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 1];
        case QRErrorCorrectionLevel.Q:
          return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 2];
        case QRErrorCorrectionLevel.H:
          return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 3];
        default:
          return void 0;
      }
    };
    _this.getRSBlocks = function(typeNumber, errorCorrectionLevel) {
      const rsBlock = getRsBlockTable(typeNumber, errorCorrectionLevel);
      if (typeof rsBlock == "undefined") {
        throw "bad rs block @ typeNumber:" + typeNumber + "/errorCorrectionLevel:" + errorCorrectionLevel;
      }
      const length = rsBlock.length / 3;
      const list = [];
      for (let i = 0; i < length; i += 1) {
        const count = rsBlock[i * 3 + 0];
        const totalCount = rsBlock[i * 3 + 1];
        const dataCount = rsBlock[i * 3 + 2];
        for (let j = 0; j < count; j += 1) {
          list.push(qrRSBlock(totalCount, dataCount));
        }
      }
      return list;
    };
    return _this;
  })();
  var qrBitBuffer = function() {
    const _buffer = [];
    let _length = 0;
    const _this = {};
    _this.getBuffer = function() {
      return _buffer;
    };
    _this.getAt = function(index) {
      const bufIndex = Math.floor(index / 8);
      return (_buffer[bufIndex] >>> 7 - index % 8 & 1) == 1;
    };
    _this.put = function(num3, length) {
      for (let i = 0; i < length; i += 1) {
        _this.putBit((num3 >>> length - i - 1 & 1) == 1);
      }
    };
    _this.getLengthInBits = function() {
      return _length;
    };
    _this.putBit = function(bit) {
      const bufIndex = Math.floor(_length / 8);
      if (_buffer.length <= bufIndex) {
        _buffer.push(0);
      }
      if (bit) {
        _buffer[bufIndex] |= 128 >>> _length % 8;
      }
      _length += 1;
    };
    return _this;
  };
  var qrNumber = function(data) {
    const _mode = QRMode.MODE_NUMBER;
    const _data = data;
    const _this = {};
    _this.getMode = function() {
      return _mode;
    };
    _this.getLength = function(buffer) {
      return _data.length;
    };
    _this.write = function(buffer) {
      const data2 = _data;
      let i = 0;
      while (i + 2 < data2.length) {
        buffer.put(strToNum(data2.substring(i, i + 3)), 10);
        i += 3;
      }
      if (i < data2.length) {
        if (data2.length - i == 1) {
          buffer.put(strToNum(data2.substring(i, i + 1)), 4);
        } else if (data2.length - i == 2) {
          buffer.put(strToNum(data2.substring(i, i + 2)), 7);
        }
      }
    };
    const strToNum = function(s) {
      let num3 = 0;
      for (let i = 0; i < s.length; i += 1) {
        num3 = num3 * 10 + chatToNum(s.charAt(i));
      }
      return num3;
    };
    const chatToNum = function(c) {
      if ("0" <= c && c <= "9") {
        return c.charCodeAt(0) - "0".charCodeAt(0);
      }
      throw "illegal char :" + c;
    };
    return _this;
  };
  var qrAlphaNum = function(data) {
    const _mode = QRMode.MODE_ALPHA_NUM;
    const _data = data;
    const _this = {};
    _this.getMode = function() {
      return _mode;
    };
    _this.getLength = function(buffer) {
      return _data.length;
    };
    _this.write = function(buffer) {
      const s = _data;
      let i = 0;
      while (i + 1 < s.length) {
        buffer.put(
          getCode(s.charAt(i)) * 45 + getCode(s.charAt(i + 1)),
          11
        );
        i += 2;
      }
      if (i < s.length) {
        buffer.put(getCode(s.charAt(i)), 6);
      }
    };
    const getCode = function(c) {
      if ("0" <= c && c <= "9") {
        return c.charCodeAt(0) - "0".charCodeAt(0);
      } else if ("A" <= c && c <= "Z") {
        return c.charCodeAt(0) - "A".charCodeAt(0) + 10;
      } else {
        switch (c) {
          case " ":
            return 36;
          case "$":
            return 37;
          case "%":
            return 38;
          case "*":
            return 39;
          case "+":
            return 40;
          case "-":
            return 41;
          case ".":
            return 42;
          case "/":
            return 43;
          case ":":
            return 44;
          default:
            throw "illegal char :" + c;
        }
      }
    };
    return _this;
  };
  var qr8BitByte = function(data) {
    const _mode = QRMode.MODE_8BIT_BYTE;
    const _data = data;
    const _bytes = qrcode.stringToBytes(data);
    const _this = {};
    _this.getMode = function() {
      return _mode;
    };
    _this.getLength = function(buffer) {
      return _bytes.length;
    };
    _this.write = function(buffer) {
      for (let i = 0; i < _bytes.length; i += 1) {
        buffer.put(_bytes[i], 8);
      }
    };
    return _this;
  };
  var qrKanji = function(data) {
    const _mode = QRMode.MODE_KANJI;
    const _data = data;
    const stringToBytes2 = qrcode.stringToBytes;
    !(function(c, code) {
      const test = stringToBytes2(c);
      if (test.length != 2 || (test[0] << 8 | test[1]) != code) {
        throw "sjis not supported.";
      }
    })("\u53CB", 38726);
    const _bytes = stringToBytes2(data);
    const _this = {};
    _this.getMode = function() {
      return _mode;
    };
    _this.getLength = function(buffer) {
      return ~~(_bytes.length / 2);
    };
    _this.write = function(buffer) {
      const data2 = _bytes;
      let i = 0;
      while (i + 1 < data2.length) {
        let c = (255 & data2[i]) << 8 | 255 & data2[i + 1];
        if (33088 <= c && c <= 40956) {
          c -= 33088;
        } else if (57408 <= c && c <= 60351) {
          c -= 49472;
        } else {
          throw "illegal char at " + (i + 1) + "/" + c;
        }
        c = (c >>> 8 & 255) * 192 + (c & 255);
        buffer.put(c, 13);
        i += 2;
      }
      if (i < data2.length) {
        throw "illegal char at " + (i + 1);
      }
    };
    return _this;
  };
  var byteArrayOutputStream = function() {
    const _bytes = [];
    const _this = {};
    _this.writeByte = function(b) {
      _bytes.push(b & 255);
    };
    _this.writeShort = function(i) {
      _this.writeByte(i);
      _this.writeByte(i >>> 8);
    };
    _this.writeBytes = function(b, off, len) {
      off = off || 0;
      len = len || b.length;
      for (let i = 0; i < len; i += 1) {
        _this.writeByte(b[i + off]);
      }
    };
    _this.writeString = function(s) {
      for (let i = 0; i < s.length; i += 1) {
        _this.writeByte(s.charCodeAt(i));
      }
    };
    _this.toByteArray = function() {
      return _bytes;
    };
    _this.toString = function() {
      let s = "";
      s += "[";
      for (let i = 0; i < _bytes.length; i += 1) {
        if (i > 0) {
          s += ",";
        }
        s += _bytes[i];
      }
      s += "]";
      return s;
    };
    return _this;
  };
  var base64EncodeOutputStream = function() {
    let _buffer = 0;
    let _buflen = 0;
    let _length = 0;
    let _base64 = "";
    const _this = {};
    const writeEncoded = function(b) {
      _base64 += String.fromCharCode(encode(b & 63));
    };
    const encode = function(n) {
      if (n < 0) {
        throw "n:" + n;
      } else if (n < 26) {
        return 65 + n;
      } else if (n < 52) {
        return 97 + (n - 26);
      } else if (n < 62) {
        return 48 + (n - 52);
      } else if (n == 62) {
        return 43;
      } else if (n == 63) {
        return 47;
      } else {
        throw "n:" + n;
      }
    };
    _this.writeByte = function(n) {
      _buffer = _buffer << 8 | n & 255;
      _buflen += 8;
      _length += 1;
      while (_buflen >= 6) {
        writeEncoded(_buffer >>> _buflen - 6);
        _buflen -= 6;
      }
    };
    _this.flush = function() {
      if (_buflen > 0) {
        writeEncoded(_buffer << 6 - _buflen);
        _buffer = 0;
        _buflen = 0;
      }
      if (_length % 3 != 0) {
        const padlen = 3 - _length % 3;
        for (let i = 0; i < padlen; i += 1) {
          _base64 += "=";
        }
      }
    };
    _this.toString = function() {
      return _base64;
    };
    return _this;
  };
  var base64DecodeInputStream = function(str) {
    const _str = str;
    let _pos = 0;
    let _buffer = 0;
    let _buflen = 0;
    const _this = {};
    _this.read = function() {
      while (_buflen < 8) {
        if (_pos >= _str.length) {
          if (_buflen == 0) {
            return -1;
          }
          throw "unexpected end of file./" + _buflen;
        }
        const c = _str.charAt(_pos);
        _pos += 1;
        if (c == "=") {
          _buflen = 0;
          return -1;
        } else if (c.match(/^\s$/)) {
          continue;
        }
        _buffer = _buffer << 6 | decode(c.charCodeAt(0));
        _buflen += 6;
      }
      const n = _buffer >>> _buflen - 8 & 255;
      _buflen -= 8;
      return n;
    };
    const decode = function(c) {
      if (65 <= c && c <= 90) {
        return c - 65;
      } else if (97 <= c && c <= 122) {
        return c - 97 + 26;
      } else if (48 <= c && c <= 57) {
        return c - 48 + 52;
      } else if (c == 43) {
        return 62;
      } else if (c == 47) {
        return 63;
      } else {
        throw "c:" + c;
      }
    };
    return _this;
  };
  var gifImage = function(width, height) {
    const _width = width;
    const _height = height;
    const _data = new Array(width * height);
    const _this = {};
    _this.setPixel = function(x, y, pixel) {
      _data[y * _width + x] = pixel;
    };
    _this.write = function(out) {
      out.writeString("GIF87a");
      out.writeShort(_width);
      out.writeShort(_height);
      out.writeByte(128);
      out.writeByte(0);
      out.writeByte(0);
      out.writeByte(0);
      out.writeByte(0);
      out.writeByte(0);
      out.writeByte(255);
      out.writeByte(255);
      out.writeByte(255);
      out.writeString(",");
      out.writeShort(0);
      out.writeShort(0);
      out.writeShort(_width);
      out.writeShort(_height);
      out.writeByte(0);
      const lzwMinCodeSize = 2;
      const raster = getLZWRaster(lzwMinCodeSize);
      out.writeByte(lzwMinCodeSize);
      let offset = 0;
      while (raster.length - offset > 255) {
        out.writeByte(255);
        out.writeBytes(raster, offset, 255);
        offset += 255;
      }
      out.writeByte(raster.length - offset);
      out.writeBytes(raster, offset, raster.length - offset);
      out.writeByte(0);
      out.writeString(";");
    };
    const bitOutputStream = function(out) {
      const _out = out;
      let _bitLength = 0;
      let _bitBuffer = 0;
      const _this2 = {};
      _this2.write = function(data, length) {
        if (data >>> length != 0) {
          throw "length over";
        }
        while (_bitLength + length >= 8) {
          _out.writeByte(255 & (data << _bitLength | _bitBuffer));
          length -= 8 - _bitLength;
          data >>>= 8 - _bitLength;
          _bitBuffer = 0;
          _bitLength = 0;
        }
        _bitBuffer = data << _bitLength | _bitBuffer;
        _bitLength = _bitLength + length;
      };
      _this2.flush = function() {
        if (_bitLength > 0) {
          _out.writeByte(_bitBuffer);
        }
      };
      return _this2;
    };
    const getLZWRaster = function(lzwMinCodeSize) {
      const clearCode = 1 << lzwMinCodeSize;
      const endCode = (1 << lzwMinCodeSize) + 1;
      let bitLength = lzwMinCodeSize + 1;
      const table = lzwTable();
      for (let i = 0; i < clearCode; i += 1) {
        table.add(String.fromCharCode(i));
      }
      table.add(String.fromCharCode(clearCode));
      table.add(String.fromCharCode(endCode));
      const byteOut = byteArrayOutputStream();
      const bitOut = bitOutputStream(byteOut);
      bitOut.write(clearCode, bitLength);
      let dataIndex = 0;
      let s = String.fromCharCode(_data[dataIndex]);
      dataIndex += 1;
      while (dataIndex < _data.length) {
        const c = String.fromCharCode(_data[dataIndex]);
        dataIndex += 1;
        if (table.contains(s + c)) {
          s = s + c;
        } else {
          bitOut.write(table.indexOf(s), bitLength);
          if (table.size() < 4095) {
            if (table.size() == 1 << bitLength) {
              bitLength += 1;
            }
            table.add(s + c);
          }
          s = c;
        }
      }
      bitOut.write(table.indexOf(s), bitLength);
      bitOut.write(endCode, bitLength);
      bitOut.flush();
      return byteOut.toByteArray();
    };
    const lzwTable = function() {
      const _map = {};
      let _size = 0;
      const _this2 = {};
      _this2.add = function(key) {
        if (_this2.contains(key)) {
          throw "dup key:" + key;
        }
        _map[key] = _size;
        _size += 1;
      };
      _this2.size = function() {
        return _size;
      };
      _this2.indexOf = function(key) {
        return _map[key];
      };
      _this2.contains = function(key) {
        return typeof _map[key] != "undefined";
      };
      return _this2;
    };
    return _this;
  };
  var createDataURL = function(width, height, getPixel) {
    const gif = gifImage(width, height);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        gif.setPixel(x, y, getPixel(x, y));
      }
    }
    const b = byteArrayOutputStream();
    gif.write(b);
    const base64 = base64EncodeOutputStream();
    const bytes = b.toByteArray();
    for (let i = 0; i < bytes.length; i += 1) {
      base64.writeByte(bytes[i]);
    }
    base64.flush();
    return "data:image/gif;base64," + base64;
  };
  var qrcode_default = qrcode;
  var stringToBytes = qrcode.stringToBytes;

  // node_modules/pond-desktop/src/qr.mjs
  function qrMatrix(text2, level = "M") {
    const qr = qrcode_default(0, level);
    qr.addData(text2);
    qr.make();
    const n = qr.getModuleCount();
    return Array.from({ length: n }, (_, y) => Array.from({ length: n }, (_2, x) => qr.isDark(y, x)));
  }
  function qrSvg(text2, { level = "M", border = 4 } = {}) {
    const rows = qrMatrix(text2, level);
    const size = rows.length + 2 * border;
    const dark = rows.flatMap((row, y) => row.map((on, x) => on ? `M${x + border} ${y + border}h1v1h-1z` : "")).join("");
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${size}v${size}H0z"/><path d="${dark}"/></svg>`;
  }
  var qrDataUrl = (text2, options) => `data:image/svg+xml,${encodeURIComponent(qrSvg(text2, options))}`;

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
  function classifyPhones({ folders = [], pairingDirs = [], copyState: copyState2 = {}, scanOk = true, minimumDirs = [] } = {}) {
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
      if (pairing2) state = !f.hasCopy ? minimumDirs.includes(f.dir) ? STATE.PAIRED : STATE.COPY_MISSING : cs === "bad" ? STATE.KEY_STALE : STATE.PAIRED;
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
    const yn = (v) => t(v === true ? "diag_yes" : v === false ? "diag_no" : "diag_unknown");
    return t("diag_line", { id: shortId(entry.dir), state: entry.state, pairing: yn(entry.pairing), listed: yn(entry.copyListed), readable: yn(entry.copyReadable), source: nameSource2 || "none" });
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
    return id ? t("phone_fallback", { id: id.slice(0, 4) }) : t("phone_fallback_plain");
  }
  function displayName(dir, sources, remembered, custom) {
    return text(custom && custom[dir]) || nameFrom(sources) || text(remembered && remembered[dir]) || fallbackLabel(dir);
  }
  function nameSource(dir, sources, remembered, custom) {
    if (text(custom && custom[dir])) return t("namesrc_owner");
    if (nameFrom(sources)) return t("namesrc_phone");
    if (text(remembered && remembered[dir])) return t("namesrc_remembered");
    return t("namesrc_none");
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

  // src/backup-report.mjs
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
      const type = e.type || e.event || "unknown";
      evByType[type] = (evByType[type] || 0) + 1;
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
    return x >= 1e3 ? num(x / 1e3, 1) + " s" : Math.round(x) + " ms";
  }
  var yesNo = (v) => v === true ? t("bool_true") : v === false ? t("bool_false") : v;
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
    if (avgFix > 5e3) implications.push(t("an_slow", { avg: fmtMs(avgFix) }));
    if (reusePct > 30) implications.push(t("an_reused", { pct: reusePct, age: Math.round(avgReuse) }));
    if (avgAcc > 100) implications.push(t("an_low_acc", { m: Math.round(avgAcc) }));
    if (!a.gpsOn && a.netOn) implications.push(t("an_gps_off"));
    if (!a.hasAccel) implications.push(t("an_no_accel"));
    if (a.offline > 0) implications.push(t("an_offline", { n: a.offline }));
    if (a.daemon > 0) implications.push(t("an_daemon", { n: a.daemon }));
    if (a.errors > 0) implications.push(t("an_errors", { n: a.errors }));
    if (a.settings.recordingActive === false) implications.push(t("an_recording_off"));
    const provStr = Object.entries(a.fix.byProvider).map(([p, c]) => `${p}: ${c}`).join(", ") || t("an_none");
    const EV_ICON = { alarm_wake: "\u23F0", significant_motion: "\u{1F300}", movement_state: "\u{1F501}", recording: "\u23FA", refresh: "\u{1F504}" };
    const EV_TRIGGERS = {
      alarm_wake: t("trig_full"),
      manual_refresh: t("trig_on_demand"),
      significant_motion: t("trig_motion"),
      movement_state: t("trig_label_only"),
      recording_on: t("trig_recording_only"),
      recording_off: t("trig_recording_only"),
      recording_gap: t("trig_info_only"),
      pairing_completed: t("trig_info_only"),
      heartbeat: t("trig_heartbeat")
    };
    const trigFor = (type, et, pts) => {
      if (type === "significant_motion" && et > 0) {
        const after = pts.filter((p) => p.t > et);
        if (after.length) return t("trig_motion_after");
        const before = pts.filter((p) => p.t <= et).pop();
        if (before) return t("trig_debounced_before", { s: Math.round((et - before.t) / 1e3) });
        return t("trig_debounced");
      }
      if ((type === "alarm_wake" || type === "manual_refresh") && et > 0) {
        return t(pts.some((p) => p.t > et) ? "trig_refresh_after" : "trig_refresh_none");
      }
      return EV_TRIGGERS[type] || Object.entries(EV_TRIGGERS).find(([k]) => type.includes(k))?.[1] || "\u2014";
    };
    const rawPts = (j.traceRaw || []).map((f) => ({ t: Date.parse(f.properties?.timestamp || "") || 0, ts: f.properties?.timestamp || "", acc: f.properties?.accuracy_m, mv: f.properties?.movement })).filter((p) => p.t > 0).sort((a2, b) => a2.t - b.t);
    const assocPts = (t2) => rawPts.filter((p) => p.t >= t2 - 6e4 && p.t <= t2 + 3e5);
    const fmtPt = (p) => `${new Date(p.t).toLocaleTimeString(dateLocale(), { hour12: false })}` + (p.acc != null ? ` \xB1${Math.round(p.acc)}m` : "") + (p.mv ? ` ${p.mv}` : "");
    const evRows = (j.events || []).slice().sort((x, y) => String(x.ts || x.timestamp || "").localeCompare(String(y.ts || y.timestamp || ""))).map((e) => {
      const type = e.type || e.event || "unknown";
      const icon = Object.entries(EV_ICON).find(([k]) => type.includes(k))?.[1] || "\u2022";
      const et = Date.parse(e.ts || e.timestamp || "") || 0;
      const pts = et > 0 ? assocPts(et) : [];
      const ptsTxt = pts.length ? t("an_pts", { n: pts.length }) + pts.slice(0, 3).map(fmtPt).join(" \xB7 ") + (pts.length > 3 ? " \u2026" : "") : rawPts.length ? "\u2014" : t("an_no_trace");
      return `<tr><td style="white-space:nowrap">${escHtml(fmtTs(e.ts || e.timestamp || ""))}</td><td>${icon} <b>${escHtml(type)}</b></td><td>${escHtml(trigFor(type, et, pts))}</td><td>${escHtml(e.detail || "")}</td><td>${escHtml(ptsTxt)}</td></tr>`;
    }).join("");
    rv.innerHTML = `
    <h2>${escHtml(t("an_title", { name }))}</h2>
    <div class="card"><h3>${escHtml(t("an_device"))}</h3><div class="kv">
      ${kv(t("an_app"), t("an_app_value", { name: a.app?.name || "HopMap", version: a.app?.version || "?", code: a.app?.versionCode ?? "?" }))}
      ${kv(t("an_exported"), a.exportedAt)}
      ${kv(t("an_phone"), `${a.device.manufacturer || "?"} ${a.device.model || "?"} \u2014 Android ${a.device.android || "?"} (API ${a.device.sdkInt ?? "?"})`)}
      ${kv(t("an_performance"), t("an_performance_value", { ram: a.device.totalRamMb ?? "?", cores: a.device.cores ?? "?", sensors: a.sensorCount, accel: t(a.hasAccel ? "yes" : "no_upper") }))}
      ${kv(t("an_providers"), t("an_providers_value", { gps: t(a.gpsOn ? "on" : "off_upper"), net: t(a.netOn ? "on" : "off_upper") }))}
    </div></div>
    <div class="card"><h3>${escHtml(t("an_measured"))}</h3><div class="kv">
      ${kv(t("an_fresh"), t("an_fresh_value", { n: a.fix.count, avg: fmtMs(avgFix), max: fmtMs(a.fix.maxMs), acc: Math.round(avgAcc) }))}
      ${kv(t("an_fix_providers"), provStr)}
      ${kv(t("an_reused_label"), t("an_reused_value", { n: a.reused.count, age: Math.round(avgReuse), max: a.reused.maxAge }))}
      ${kv(t("an_offline_label"), `${a.offline} / ${a.daemon} / ${a.errors}`)}
      ${kv(t("an_events"), `${a.eventCount} (${Object.entries(a.evByType).map(([type, c]) => `${type}\xD7${c}`).join(", ") || t("an_none")})`)}
    </div></div>
    <div class="card"><h3>${escHtml(t("an_events_title", { n: a.eventCount }))}</h3>
      <div class="ev-scroll"><table class="cmp">
        <tr>${["col_date", "col_type", "col_triggers", "col_detail", "col_points"].map((k) => `<th>${escHtml(t(k))}</th>`).join("")}</tr>
        ${evRows || `<tr><td colspan="5">${escHtml(t("an_no_events"))}</td></tr>`}
      </table></div>
    </div>
    <div class="card"><h3>${escHtml(t("an_settings"))}</h3><div class="kv">
      ${kv(t("an_retention"), t("an_days", { n: a.settings.retentionDays }))}
      ${kv(t("an_intervals"), t("an_intervals_value", { v: a.settings.intervalVehicle, w: a.settings.intervalWalking, s: a.settings.intervalStopped }))}
      ${kv(t("an_recording_active"), yesNo(a.settings.recordingActive))}
    </div></div>
    <div class="card implications"><h3>${escHtml(t("an_means"))}</h3><ul>
      ${implications.length ? implications.map((s) => `<li>${escHtml(s)}</li>`).join("") : `<li>${escHtml(t("an_nothing"))}</li>`}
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
    const roleText = t("role_" + (role || roleOf(name)));
    if (badge) badge.textContent = t("role_badge", { role: roleText, name });
    setStatus(t("displaying", { role: roleText, name }) + (filtered.length || raw.length ? t("displaying_trace", { filtered: filtered.length, raw: raw.length }) : t("displaying_no_trace")), "ok");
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
    <h2>${escHtml(t("cmp_title", { ref: refName, cmp: cmpName }))}</h2>
    <p class="hint">${escHtml(t("cmp_hint"))}</p>
    <table class="cmp">
      <tr><th>${escHtml(t("cmp_metric"))}</th><th>${escHtml(t("cmp_reference", { name: refName }))}</th><th>${escHtml(t("cmp_compared", { name: cmpName }))}</th></tr>
      ${row(t("cmp_app_version"), r.app?.version, c.app?.version)}
      ${row(t("cmp_device"), `${r.device.manufacturer} ${r.device.model}`, `${c.device.manufacturer} ${c.device.model}`)}
      ${row(t("cmp_android"), `${r.device.android}/${r.device.sdkInt}`, `${c.device.android}/${c.device.sdkInt}`)}
      ${row(t("cmp_ram"), r.device.totalRamMb, c.device.totalRamMb)}
      ${row(t("cmp_cores"), r.device.cores, c.device.cores)}
      ${row(t("cmp_sensors"), r.sensorCount, c.sensorCount)}
      ${row(t("cmp_accel"), yesNo(r.hasAccel), yesNo(c.hasAccel))}
      ${row(t("cmp_gps"), yesNo(r.gpsOn), yesNo(c.gpsOn))}
      ${row(t("an_fresh"), r.fix.count, c.fix.count)}
      ${row(t("cmp_latency"), fmtMs(avgFix(r)), fmtMs(avgFix(c)))}
      ${row(t("cmp_accuracy"), avgAcc(r), avgAcc(c))}
      ${row(t("an_reused_label"), r.reused.count, c.reused.count)}
      ${row(t("cmp_offline"), r.offline, c.offline)}
      ${row(t("cmp_daemon"), r.daemon, c.daemon)}
      ${row(t("cmp_errors"), r.errors, c.errors)}
      ${row(t("an_events"), r.eventCount, c.eventCount)}
      ${row(t("cmp_retention"), r.settings.retentionDays, c.settings.retentionDays)}
      ${row(t("cmp_intervals"), `${r.settings.intervalVehicle}/${r.settings.intervalWalking}/${r.settings.intervalStopped}`, `${c.settings.intervalVehicle}/${c.settings.intervalWalking}/${c.settings.intervalStopped}`)}
    </table>`;
  }
  $("advCompareBtn").onclick = () => {
    $("comparePickers").hidden = false;
    showView("compare");
    if (Object.keys(backups).length < 2) {
      const ct = $("compareTable");
      if (ct) ct.innerHTML = `<p class="hint">${escHtml(t("cmp_pick"))}</p>`;
    }
  };
  $("viewRefBtn").onclick = () => displayBackup($("refSelect").value, "reference");
  $("viewCmpBtn").onclick = () => displayBackup($("backupSelect").value, "compared");
  $("backupSelect").onchange = () => {
    renderAnalysis($("backupSelect").value);
    renderCompare();
    renderPhases();
  };
  $("refSelect").onchange = () => renderCompare();

  // src/import-ui.mjs
  async function importGeojsonText(name, j) {
    const all = j && j.type === "FeatureCollection" && Array.isArray(j.features) ? j.features : j && j.type === "Feature" ? [j] : [];
    const features = all.filter(isDrawablePoint);
    const dropped = all.length - features.length;
    camera.request("open");
    drawFeatures(features);
    setStatus(t("imported_points", { n: features.length, name }) + (dropped ? t("imported_skipped", { n: dropped }) : ""), features.length ? "ok" : "err");
  }
  function isAppBackup(j) {
    return !!(j && (j.app?.name === "HopMap" || j.app?.name === "FindMe") && j.exportedAt);
  }
  async function importBackupText(name, j) {
    if (!isAppBackup(j)) {
      setStatus(t("err_not_backup"), "err");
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
      setStatus(t("backup_imported_trace", { name, filtered: filtered.length, raw: raw.length, events: events.length }), "ok");
    } else {
      setStatus(t("backup_imported_notrace", { name, version: j.app.version, events: events.length }), "ok");
    }
  }
  async function importBackup(file) {
    await busy.run(t("busy_import"), async () => {
      const text2 = await file.text();
      let j;
      try {
        j = JSON.parse(text2);
      } catch (e) {
        setStatus(t("err_backup_json", { error: e.message }), "err");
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
    host.innerHTML = h2.length ? h2.map((p) => `<button class="hist-item" data-path="${escHtml(p)}" title="${escHtml(p)}">${escHtml(p)}</button>`).join("") : `<p class="hint">${escHtml(t("history_none"))}</p>`;
    host.querySelectorAll(".hist-item").forEach((b) => {
      b.onclick = async () => {
        const r = await window.electronStore.readImport(b.dataset.path);
        if (!r) {
          setStatus(t("err_history_read", { path: b.dataset.path }), "err");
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
        setStatus(t("err_import_json", { error: e.message }), "err");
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
  var lastImported = null;
  $("backupFile").onchange = (e) => {
    const f = e.target.files[0];
    if (f) importBackup(f);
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

  // src/views.mjs
  var appMode = "murena";
  var liveTimer = null;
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
      renderGroups();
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
          badge.textContent = t("mode_badge_live");
          badge.classList.remove("import");
        } else {
          badge.textContent = lastImported ? `\u{1F4E5} ${lastImported}` : t("badge_import");
          badge.classList.add("import");
        }
      }
      const anaTab = $("viewAnalysis");
      if (anaTab) anaTab.style.display = mode === "murena" ? "none" : "";
      if (mode === "murena") {
        setDevTitle(app.activeStore ? "\u{1F438} " + deviceTitle(app.activeStore) : t("mode_badge_live"));
        startLive();
      } else {
        stopLive();
        if (lastImported && backups[lastImported]) displayBackup(lastImported, roleOf(lastImported));
        else {
          setDevTitle(t("badge_import"));
          const gs = $("geojsonSection");
          if (gs) gs.hidden = true;
          renderPhases();
          setStatus(t("import_mode_status"), "");
        }
      }
    };
    ti.onclick = () => show("import");
    tm.onclick = () => show("murena");
    show("murena");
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
    const phasesOpen = v === "phases" && pv && pv.hidden;
    if (pv) pv.hidden = v !== "phases";
    if (phasesOpen) renderPhasesView();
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
  function toggleDock(cls) {
    document.body.classList.toggle(cls);
    setTimeout(() => map.invalidateSize(), 60);
  }
  $("leftCollapse").onclick = () => toggleDock("left-collapsed");
  $("leftTab").onclick = () => toggleDock("left-collapsed");
  $("rightCollapse").onclick = () => toggleDock("right-collapsed");
  $("rightTab").onclick = () => toggleDock("right-collapsed");

  // src/group-ui.mjs
  var sent = /* @__PURE__ */ new Map();
  var hidden = /* @__PURE__ */ new Set();
  var markers = /* @__PURE__ */ new Map();
  var shownList = "";
  var sendsGroup = (dir) => !!sent.get(dir)?.group;
  async function refreshGroups() {
    if (!app.scanData || !app.davConnected) return;
    for (const pr of [...app.pairings]) {
      const dir = dirOf2(pr.sealedPath);
      const got = await loader.readGroup(findNode(app.scanData.tree, dir), pr);
      if (!app.davConnected || !app.pairings.includes(pr)) continue;
      if (got) sent.set(dir, got);
      else sent.delete(dir);
    }
    renderGroups();
  }
  function forgetGroups(dir = null) {
    loader.forgetGroups(dir);
    if (dir) sent.delete(dir);
    else sent.clear();
    renderGroups();
  }
  function memberIcon(m) {
    const style = DEVICE_STYLES[m.style];
    return L.divIcon({
      className: "frog-icon group-icon",
      html: `<span class="group-disc" style="border-color:${style.stroke}">${frogSvg(style, 27, 24)}</span><span class="group-name">${escHtml(memberName(m))}</span>`,
      iconSize: [38, 38],
      iconAnchor: [19, 19],
      popupAnchor: [0, -18]
    });
  }
  function popupHtml(g, m, ev, now) {
    const acc = m.accM ? `, \xB1${Math.round(m.accM)} m` : "";
    const late = groupLateText(g, now);
    return `<b>${escHtml(memberName(m))}</b><br>${escHtml(g.name ? t("group_member_of", { group: g.name }) : t("group_member"))}<br>${escHtml(ageText(m.t, now) + acc)}` + (ev ? `<p class="popup-status ${escHtml(ev.tone)}">${escHtml(statusSentenceOf(ev))}</p>` : "") + (late ? `<p class="popup-status">${escHtml(late)}</p>` : "");
  }
  function drawMember(g, m, ev, now) {
    const look = m.style + "|" + memberName(m);
    let mk = markers.get(m.id);
    if (!mk) {
      mk = L.marker([m.lat, m.lon], { icon: memberIcon(m), keyboard: false }).bindPopup("").addTo(map);
      markers.set(m.id, mk);
    } else {
      if (!mk.getLatLng().equals([m.lat, m.lon])) mk.setLatLng([m.lat, m.lon]);
      if (mk._look !== look) mk.setIcon(memberIcon(m));
    }
    mk._look = look;
    const html = popupHtml(g, m, ev, now);
    if (mk._html !== html) {
      mk._html = html;
      mk.setPopupContent(html);
    }
    dimMarker(ev, mk);
  }
  function rowHtml(m, ev, now) {
    const off = hidden.has(m.id), name = memberName(m);
    const warning = ev && ev.badge ? t("status_warning", { text: statusSentenceOf(ev) }) : "";
    return `<li class="group-row${off ? " off" : ""}" data-id="${escHtml(m.id)}">
    <button class="group-eye" aria-pressed="${!off}" title="${escHtml(t(off ? "dev_show_title" : "dev_hide_title"))}" aria-label="${escHtml(t(off ? "dev_show_aria" : "dev_hide_aria", { name }))}">${off ? "\u{1F648}" : "\u{1F441}"}</button>
    <button class="group-pick" title="${escHtml(t("group_pick_title"))}">${frogSvg(DEVICE_STYLES[m.style], 30, 27)}<span class="dev-txt"><b>${escHtml(name)}</b><small>${escHtml(ageText(m.t, now))}</small></span>${warning ? `<span class="group-warn" role="img" aria-label="${escHtml(warning)}" title="${escHtml(warning)}">!</span>` : ""}</button>
  </li>`;
  }
  var noteText = { older: () => t("group_older"), unreadable: () => t("group_unreadable") };
  function renderGroups() {
    const now = Date.now();
    const on = appMode === "murena";
    const groups = mergeGroups([...sent.values()].map((s) => s.group).filter(Boolean));
    const notes = [...new Set([...sent.values()].map((s) => s.note).filter(Boolean))];
    const drawn = /* @__PURE__ */ new Set(), known = /* @__PURE__ */ new Set();
    const lists = groups.map((g) => {
      const rows = g.members.map((m) => {
        const ev = memberStatus(m, now);
        known.add(m.id);
        if (on && !hidden.has(m.id)) {
          drawMember(g, m, ev, now);
          drawn.add(m.id);
        }
        return rowHtml(m, ev, now);
      });
      const late = groupLateText(g, now);
      return (g.name ? `<h3>${escHtml(g.name)}</h3>` : "") + (late ? `<p class="hint">${escHtml(late)}</p>` : "") + (rows.length ? `<ul class="dev-list">${rows.join("")}</ul>` : `<p class="hint">${escHtml(t("group_empty"))}</p>`);
    });
    for (const [id, mk] of [...markers]) if (!drawn.has(id)) {
      map.removeLayer(mk);
      markers.delete(id);
    }
    for (const id of [...hidden]) if (!known.has(id)) hidden.delete(id);
    $("groupSection").hidden = !on || !(groups.length || notes.length);
    const html = notes.map((n) => `<p class="group-note">${escHtml(noteText[n]())}</p>`).join("") + lists.join("");
    if (html === shownList) return;
    shownList = html;
    const host = $("groupList"), scroll = host.scrollTop, at = document.activeElement;
    const focused = host.contains(at) && at.closest(".group-row") ? `[data-id="${at.closest(".group-row").dataset.id}"] .${at.classList[0]}` : null;
    host.innerHTML = html;
    host.scrollTop = scroll;
    if (focused) host.querySelector(focused)?.focus({ preventScroll: true });
  }
  function centreOn(id) {
    hidden.delete(id);
    renderGroups();
    const mk = markers.get(id);
    if (!mk) return;
    if ($("mapWrap").hidden) {
      showView("map");
      map.invalidateSize();
    }
    app.followPosition = false;
    updateFollowBtn();
    map.setView(mk.getLatLng(), Math.max(map.getZoom(), 14), { animate: false });
    mk.openPopup();
  }
  $("groupList").onclick = (e) => {
    const li = e.target.closest(".group-row");
    if (!li) return;
    const { id } = li.dataset;
    if (e.target.closest(".group-pick")) centreOn(id);
    else if (e.target.closest(".group-eye")) {
      if (!hidden.delete(id)) hidden.add(id);
      renderGroups();
    }
  };
  setInterval(() => {
    if (sent.size) renderGroups();
  }, 5e3);

  // src/phones-ui.mjs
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
        meta.textContent = t("tree_unlisted");
        label.appendChild(meta);
      }
      if (isStore(node)) {
        label.title = t("tree_show_device");
        label.onclick = () => selectStore(node.path);
        makeActionable(label);
      }
    } else {
      li.className = "file";
      label.textContent = "\u{1F4C4} " + node.name;
      const meta = document.createElement("span");
      meta.className = "meta";
      meta.textContent = ` ${t("size_kb", { n: num(node.size / 1024, 1) })} \xB7 ${fmtTs(node.mtime)}`;
      label.appendChild(meta);
      if (node.name === SEALED_NAME) label.insertAdjacentHTML("beforeend", `<span class="badge sealed">${escHtml(t("tree_sealed_badge"))}</span>`);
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
  var isLive = (dir) => appMode === "murena" && !!dir && modeOf(app.viewPrefs, dir) === VIEW_LIVE;
  function updateLiveBtn() {
    const b = $("liveBtn");
    if (!b) return;
    const on = isLive(app.activeStore);
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
    b.hidden = !(appMode === "murena" && !!app.activeStore);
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
    if (app.scanData) renderDeviceSelect();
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
    const env = dir === app.activeStore && app.sealedMeta ? app.sealedMeta : deviceInfo.get(dir)?.env;
    return { env, deltas: deviceInfo.get(dir)?.deltas, status: statusCache.get(dir)?.status };
  }
  function refreshPhoneNames() {
    if (app.scanData) renderDeviceSelect();
    renderDeviceList();
    if (app.activeStore && appMode === "murena") setDevTitle("\u{1F438} " + deviceTitle(app.activeStore));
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
    if (!sel || !app.scanData) return;
    const stores = collectStores(app.scanData.tree);
    const byDir = new Map(phoneEntries().map((e) => [e.dir, e]));
    const tag = { [STATE.PAIRED]: t("dev_tag_paired"), [STATE.NOT_PAIRED]: t("dev_tag_not_paired"), [STATE.COPY_MISSING]: t("dev_tag_copy_missing"), [STATE.KEY_STALE]: t("dev_tag_key_stale") };
    sel.innerHTML = stores.map((s) => {
      const n = phoneName(s);
      return `<option value="${escHtml(s)}" title="${escHtml(s)}">${escHtml(n)}${escHtml(tag[(byDir.get(s) || {}).state] || "")}</option>`;
    }).join("");
    if (app.activeStore && stores.includes(app.activeStore)) sel.value = app.activeStore;
  }
  function selectStore(p) {
    if (appMode === "murena" && app.activeStore && p !== app.activeStore) {
      clearTrace();
      app.sealedSets = null;
      app.sealedMeta = null;
      app.lastNewsMs = 0;
      clearDays();
      app.activeStore = p;
      refreshOverlays();
    }
    app.activeStore = p;
    updateLiveBtn();
    hiddenDevices.delete(p);
    setDevTitle("\u{1F438} " + deviceTitle(p));
    const sel = $("deviceSelect");
    if (sel && [...sel.options].some((o) => o.value === p)) sel.value = p;
    showStore(p).then(refreshOverlays);
  }
  var hiddenDevices = /* @__PURE__ */ new Set();
  var deviceInfo = /* @__PURE__ */ new Map();
  var overlays = /* @__PURE__ */ new Map();
  function baseLabel(dir) {
    return phoneName(dir);
  }
  function deviceLabel(dir) {
    const b = baseLabel(dir);
    const dup = app.pairings.some((x) => dirOf2(x.sealedPath) !== dir && baseLabel(dirOf2(x.sealedPath)) === b);
    return dup ? b + " \xB7 " + (dir.split("/").pop() || "").slice(0, 4) : b;
  }
  var mainHidden = () => appMode === "murena" && !!app.activeStore && hiddenDevices.has(app.activeStore);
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
    if (appMode !== "murena" || !app.scanData) return;
    const dirs = new Set(app.pairings.map((x) => dirOf2(x.sealedPath)));
    for (const d of [...overlays.keys()]) if (!dirs.has(d) || d === app.activeStore) removeOverlay(d);
    for (const pr of app.pairings) {
      const dir = dirOf2(pr.sealedPath);
      if (dir === app.activeStore) continue;
      const node = findNode(app.scanData.tree, dir);
      const file = node && findFile(node, SEALED_NAME);
      if (Date.now() - ((statusCache.get(dir) || {}).lastPollAt || 0) >= POLL_IDLE_MS) await pollStatus(dir);
      const status = statusOf(dir);
      if (!file && !isMinimum(status)) {
        removeOverlay(dir);
        continue;
      }
      try {
        const entry = file ? await loader.openSealed(file, pr, node) : NO_BASE;
        copyState[dir] = "ok";
        if (appMode !== "murena" || dir === app.activeStore) continue;
        deviceInfo.set(dir, { env: entry.env, deltas: entry.deltas });
        rememberName(dir, { env: entry.env, deltas: entry.deltas });
        const drawn = overlays.get(dir)?.sets, sets = overlaySets(status, entry.sets, drawn);
        if (!sets) removeOverlay(dir);
        else if (drawn !== sets) drawOverlay(dir, sets);
      } catch (e) {
        if (!isNetworkError(e) && !isOlderCopy(e) && e.name !== "TruncatedSealError") copyState[dir] = "bad";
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
    for (const l of [app.stepMarker, app.selCircle, replay && replay.marker]) {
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
    const scanOk = !!(app.davConnected && app.scanData && app.scanData.tree && app.scanData.root !== t("not_connected"));
    const dirsOf = scanOk ? [.../* @__PURE__ */ new Set([...collectStores(app.scanData.tree), ...app.pairings.map((x) => dirOf2(x.sealedPath)).filter((d) => {
      const n = findNode(app.scanData.tree, d);
      return n && n.type === "dir";
    })])] : [];
    const folders = dirsOf.map((dir) => {
      const n = findNode(app.scanData.tree, dir);
      return { dir, hasCopy: !!(n && findFile(n, SEALED_NAME)) };
    });
    return classifyPhones({ folders, pairingDirs: app.pairings.map((x) => dirOf2(x.sealedPath)), copyState, scanOk, minimumDirs: app.pairings.map((x) => dirOf2(x.sealedPath)).filter((d) => isMinimum(statusOf(d))) });
  }
  var hasLivePair = () => phoneEntries().some((e) => e.paired);
  function renderPhonesDiag() {
    const el = $("phonesDiag");
    if (!el) return;
    const lines = phoneEntries().map((e) => diagnosticLine(e, nameSource(e.dir, nameSources(e.dir), deviceNames, customNames)));
    el.textContent = lines.length ? lines.join("\n") : t("diag_none");
  }
  var EXTRA_TEXT = {
    [STATE.NOT_PAIRED]: t("phone_not_paired"),
    [STATE.COPY_MISSING]: t("phone_copy_missing"),
    [STATE.KEY_STALE]: t("phone_key_stale"),
    [STATE.GONE]: t("phone_gone")
  };
  function renderDeviceList() {
    const sec = $("devicesSection"), host = $("deviceList");
    if (!sec || !host) return;
    const entries = phoneEntries();
    sec.hidden = !entries.length;
    renderPhonesDiag();
    const when = (iso) => {
      const d = new Date(iso);
      return isNaN(d) ? "" : d.toLocaleString(dateLocale(), { hour12: false, dateStyle: "short", timeStyle: "short" });
    };
    const extra = entries.filter((e) => !e.paired).map((e) => {
      const label = e.state === STATE.GONE ? phoneName(e.dir) : deviceLabel(e.dir);
      const action = e.state === STATE.NOT_PAIRED ? `<button class="dev-pair mini" title="${escHtml(t("btn_pair_short_title"))}">${escHtml(t("btn_pair_short"))}</button>` : `<button class="dev-forget mini" title="${escHtml(t("btn_forget_short_title"))}">${escHtml(t("btn_forget_short"))}</button>`;
      return `<li class="dev-extra" data-dir="${escHtml(e.dir)}"><span class="dev-txt"><b>${escHtml(label)}</b><small>${escHtml(EXTRA_TEXT[e.state] || "")}</small></span>${action}<button class="dev-rename" title="${escHtml(t("rename_title"))}" aria-label="${escHtml(t("rename_aria", { name: label }))}">\u270E</button></li>`;
    }).join("");
    host.innerHTML = entries.filter((e) => e.paired).map((e) => e.dir).sort().map((dir) => {
      const st = deviceStyle(dir);
      const env = deviceInfo.get(dir)?.env;
      const hidden2 = hiddenDevices.has(dir);
      const main = dir === app.activeStore;
      const label = deviceLabel(dir);
      const sub = [main ? t("dev_selected") : "", st.name, isMinimum(statusOf(dir)) ? t(sendsGroup(dir) ? "data_mode_short_group" : "data_mode_short") : env && env.exportedAt ? t("dev_as_of", { at: when(env.exportedAt) }) : ""].filter(Boolean).join(" \xB7 ");
      return `<li class="dev-row${hidden2 ? " off" : ""}${main ? " main" : ""}" data-dir="${escHtml(dir)}">
      <button class="dev-eye" aria-pressed="${!hidden2}" title="${escHtml(t(hidden2 ? "dev_show_title" : "dev_hide_title"))}" aria-label="${escHtml(t(hidden2 ? "dev_show_aria" : "dev_hide_aria", { name: label }))}">${hidden2 ? "\u{1F648}" : "\u{1F441}"}</button>
      <button class="dev-rename" title="${escHtml(t("rename_title"))}" aria-label="${escHtml(t("rename_aria", { name: label }))}">\u270E</button>
      <button class="dev-pick" title="${escHtml(t("dev_pick_title"))}">${frogSvg(st, 30, 27)}<span class="dev-txt"><b>${escHtml(label)}</b><small>${escHtml(sub)}</small></span></button>
    </li>`;
    }).join("") + extra;
  }
  var renamingDir = null;
  function openRename(dir) {
    renamingDir = dir;
    $("renameInput").value = customNames[dir] || "";
    $("renameInput").placeholder = isUnnamed(dir, nameSources(dir), deviceNames, customNames) ? t("rename_placeholder") : phoneName(dir);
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
    const s = $("deviceSelect").value || app.activeStore;
    if (s) openRename(s);
  };
  $("deviceList").onclick = (e) => {
    const li = e.target.closest(".dev-row, .dev-extra");
    if (!li) return;
    const dir = li.dataset.dir;
    if (e.target.closest(".dev-forget")) forgetPhone(dir, t("forgot_unpaired"));
    else if (e.target.closest(".dev-pair")) openPairModal();
    else if (e.target.closest(".dev-rename")) openRename(dir);
    else if (e.target.closest(".dev-eye")) setDeviceVisible(dir, hiddenDevices.has(dir));
    else if (e.target.closest(".dev-pick")) selectStore(dir);
  };
  $("deviceSelect").onchange = (e) => {
    if (e.target.value) selectStore(e.target.value);
  };
  function updateDeviceButtons() {
    const b = $("forgetDeviceBtn");
    if (b) b.hidden = !(app.activeStore && pairingFor(app.activeStore));
  }
  $("liveBtn").onclick = () => {
    if (!app.activeStore || appMode !== "murena") return;
    app.viewPrefs = withMode(app.viewPrefs, app.activeStore, isLive(app.activeStore) ? VIEW_TRACE : VIEW_LIVE);
    savePrefs();
    updateLiveBtn();
    syncParking();
    if (isLive(app.activeStore) && viewMode !== "filtered") setViewMode("filtered");
    app.followPosition = false;
    camera.request("open");
    if (lastSets) drawTraceSets(lastSets);
    redrawOverlays();
  };

  // src/refresh.mjs
  var scanFailed = "";
  var scanRunner = makeSerialRunner(() => refreshScanNow());
  function refreshScan(opts) {
    return scanRunner(opts);
  }
  async function refreshScanNow() {
    if (!app.davConnected) {
      app.scanData = { root: t("not_connected"), tree: { name: "", path: ".", type: "dir", children: [] } };
      $("rootPath").textContent = app.scanData.root;
      renderTree(app.scanData.tree);
      renderDeviceSelect();
      hideFolders();
      updatePairHint();
      if (!app.paired) setStatus("", "");
      return;
    }
    let j;
    try {
      j = await busy.run(t("busy_refresh"), () => readListing(apiFetch, DAV_ROOT));
    } catch (e) {
      scanFailed = e.code === "badAnswer" ? t("err_listing_damaged") : t("err_workspace", { error: e.message });
      setStatus(scanFailed, "err");
      return;
    }
    if (scanFailed && $("davStatus").textContent === scanFailed) setStatus("", "");
    scanFailed = "";
    app.scanData = j;
    $("rootPath").textContent = app.scanData.root;
    renderTree(app.scanData.tree);
    renderDeviceSelect();
    updatePairHint();
    if (await forgetUnpairedPhones()) {
      renderTree(app.scanData.tree);
      renderDeviceSelect();
      updatePairHint();
      return;
    }
    if (appMode !== "murena" || !app.paired) return;
    const live = phoneEntries().filter((e) => e.paired).map((e) => e.dir);
    const cur = phoneEntries().find((e) => e.dir === app.activeStore);
    if (!app.activeStore || cur && cur.state === STATE.GONE) app.activeStore = live.length ? live[live.length - 1] : app.paired.sealedPath ? dirOf2(app.paired.sealedPath) : null;
    await refreshGroups();
    if (app.activeStore) await showStore(app.activeStore);
    await refreshOverlays();
  }
  async function forgetUnpairedPhones() {
    if (!app.scanData || !app.pairings.length) return false;
    for (const pr of [...app.pairings]) {
      const dir = dirOf2(pr.sealedPath);
      const node = findNode(app.scanData.tree, dir);
      const marker = node && findFile(node, UNPAIR_MARKER);
      if (!marker) continue;
      if (await loader.readMarker(marker, pr) === "unpaired") {
        await forgetPhone(dir, t("unpair.autoForgotten"), { refresh: false });
        return true;
      }
    }
    return false;
  }
  function snapshotText(entry, file, hasStatus = false, storeNode = null) {
    const env = entry.env;
    const at = env && env.exportedAt ? fmtTs(env.exportedAt) : fmtTs(file.mtime);
    const baseT = new Date(env && env.exportedAt ? env.exportedAt : file.mtime).getTime();
    const deltaT = Math.max(-Infinity, ...entry.deltas.map((d) => Date.parse(d.exportedAt || "")).filter(Number.isFinite));
    const fromDelta = Number.isFinite(deltaT) && deltaT > baseT;
    const last = fromDelta ? deltaT : baseT;
    const declared = env && Number.isFinite(env.uploadIntervalMs) ? env.uploadIntervalMs : null;
    return t("snapshot_as_of", { at: fromDelta ? fmtTs(last) : at }) + deltasIgnoredNote(env, storeNode) + (hasStatus ? "" : freshnessWarning({
      lastUpdateMs: last,
      nowMs: Date.now(),
      hasBaseId: env && env.baseId != null,
      fromDelta,
      declaredIntervalMs: declared
    }));
  }
  async function showStore(storePath) {
    if (!app.scanData) return;
    updateLiveBtn();
    const storeNode = findNode(app.scanData.tree, storePath);
    if (!storeNode) return;
    const file = findFile(storeNode, SEALED_NAME);
    if (!app.paired) {
      setStatus(t("not_paired_yet"), "err");
      return;
    }
    const pr = pairingFor(storePath);
    updateDeviceButtons();
    if (!pr) {
      if (app.activeStore === storePath) {
        clearTrace();
        app.sealedSets = null;
        app.sealedMeta = null;
        clearDays();
        setDevTitle("\u{1F438} " + deviceTitle(storePath));
      }
      setStatus(t("not_paired_phone", { name: phoneName(storePath) }), "err");
      return;
    }
    if (!file) await pollStatus(storePath);
    if (!file && !isMinimum(statusOf(storePath))) {
      let gone = false;
      try {
        gone = (await apiFetch("/api/webdav/file?path=" + encodeURIComponent(storePath + "/" + SEALED_NAME))).status === 404;
      } catch (e) {
        gone = false;
      }
      if (gone) {
        forgetFiles(storePath);
        delete copyState[storePath];
        if (app.activeStore === storePath) {
          clearTrace();
          app.sealedSets = null;
          app.sealedMeta = null;
          app.lastNewsMs = 0;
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
      if (!file) loader.forgetTrace(storePath);
      entry = !file ? NO_BASE : await busy.run(t("busy_opening"), (task) => loader.openSealed(file, pr, storeNode, (done, total) => task.progress(t("busy_opening_n", { done, total }))));
      copyState[storePath] = "ok";
    } catch (e) {
      if (!isNetworkError(e) && !isOlderCopy(e) && e.name !== "TruncatedSealError") {
        copyState[storePath] = "bad";
        renderDeviceList();
      }
      setStatus(isOlderCopy(e) ? e.message : isNetworkError(e) ? t("err_read_trace", { name: phoneName(storePath), error: e.message }) : e.name === "TruncatedSealError" ? t("err_copy_incomplete", { name: phoneName(storePath) }) : t("err_key_stale"), "err");
      return;
    }
    if (app.activeStore !== storePath || appMode !== "murena") return;
    const changed = app.sealedSets !== entry.sets;
    app.sealedMeta = entry.env;
    app.sealedSets = entry.sets;
    app.lastNewsMs = newsTimeOf(entry, file || {});
    deviceInfo.set(storePath, { env: entry.env, deltas: entry.deltas });
    rememberName(storePath, { env: entry.env, deltas: entry.deltas });
    if (changed || !traceLayer) await drawTraceSetsBusy(app.sealedSets);
    setDevTitle("\u{1F438} " + deviceTitle(storePath));
    const line = isMinimum(statusOf(storePath)) ? minimumLine(statusOf(storePath), app.sealedSets, fmtTs, sendsGroup(storePath)) : t("trace_status", { n: app.sealedSets.filtered.length, raw: app.sealedSets.noRaw ? t("trace_raw_on_phone") : t("trace_raw_count", { n: app.sealedSets.raw.length }), snapshot: snapshotText(entry, file, !!statusOf(storePath), storeNode) });
    const older = sealReader.olderNote(pr, storeNode);
    setStatus(line + older, older ? "err" : "ok");
    renderStatusBox();
    await loadDays(storePath, storeNode, pr);
    const olderNow = sealReader.olderNote(pr, storeNode);
    if (olderNow !== older && app.activeStore === storePath && appMode === "murena") setStatus(line + olderNow, olderNow ? "err" : "ok");
  }
  $("refreshBtn").onclick = () => {
    app.forcePoll = true;
    refreshScan();
  };
  async function forgetPhone(dir, doneMessage, opts) {
    await busy.run(t("busy_forget"), () => forgetPhoneNow(dir, doneMessage, opts), { errorText: (e) => t("err_forget", { error: e.message }), swallow: true });
  }
  async function forgetPhoneNow(dir, doneMessage, { refresh = true } = {}) {
    camera.reset();
    if (watch.dir === dir && watch.lease.active) await watchStopNow("stopped");
    app.pairings = app.pairings.filter((x) => dirOf2(x.sealedPath) !== dir);
    removeOverlay(dir);
    hiddenDevices.delete(dir);
    deviceInfo.delete(dir);
    if (app.paired && dirOf2(app.paired.sealedPath) === dir) app.paired = app.pairings[app.pairings.length - 1] || null;
    forgetFiles(dir);
    forgetGroups(dir);
    await savePairings();
    clearTrace();
    app.sealedSets = null;
    app.sealedMeta = null;
    clearDays();
    app.activeStore = app.paired ? dirOf2(app.paired.sealedPath) : null;
    updatePairHint();
    updateForgetBtn();
    if (refresh) await refreshScan();
    setStatus(doneMessage, "ok");
  }
  $("forgetDeviceBtn").onclick = () => {
    if (app.activeStore) return forgetPhone(app.activeStore, t("forgot_key"));
  };
  $("forgetSecretBtn").onclick = async () => {
    stopPairing();
    if (watch.lease.active) await watchStopNow("stopped");
    app.paired = null;
    app.pairings = [];
    forgetGroups();
    await savePairings();
    const told = forgetLogin();
    await apiFetch("/api/webdav/logout").catch(() => {
    });
    clearOverlays();
    hiddenDevices.clear();
    deviceInfo.clear();
    app.davConnected = false;
    app.lastDavCreds = null;
    app.sealedSets = null;
    app.sealedMeta = null;
    app.activeStore = null;
    clearDays();
    loader.forgetAll();
    statusCache.clear();
    removeWatchMarker();
    if (appMode === "murena") clearTrace();
    $("davDisconnectBtn").hidden = true;
    updateForgetBtn();
    await refreshScan();
    setStatus(t("forgot_account"), "ok");
    if (!await told) setStatus(t("forgot_account") + " " + t("signin_left"), "err");
  };

  // src/account-ui.mjs
  function sayConnection(msg) {
    for (const id of ["davStatus", "pairModalStatus"]) if ($(id)) $(id).textContent = msg;
  }
  async function signedIn(creds) {
    app.davConnected = true;
    app.lastDavCreds = creds;
    $("davDisconnectBtn").hidden = false;
    sayConnection(t("connected", { login: creds.login }));
    updateForgetBtn();
    await refreshScan();
    if (app.paired) showFolders();
  }
  async function doDavConnect(creds, { persist = true } = {}) {
    sayConnection(t("connecting"));
    try {
      const server = (creds.server || "https://murena.io").trim();
      const login = (creds.login || "").trim();
      const password = creds.password || "";
      if (!login || !password) throw new Error(t("creds_required"));
      const r = await apiFetch("/api/webdav/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ server, login, password })
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(friendlyDavError(r.status, j.error));
      if (persist && window.electronWebdav) await window.electronWebdav.set(JSON.stringify({ server, login, password })).catch(() => {
      });
      await signedIn({ server, login, password });
      return true;
    } catch (e) {
      sayConnection(t("connect_failed", { error: e.message }));
      return false;
    }
  }
  async function reconnectBrowserAccount(kept) {
    sayConnection(t("connecting"));
    const { status, error } = await window.electronSignIn.reconnect();
    if (status === 200) {
      await signedIn(kept);
      return true;
    }
    sayConnection(t("connect_failed", { error: status === 401 ? t("signin_refused") : friendlyDavError(status, error) }));
    return false;
  }
  async function forgetLogin() {
    return !window.electronWebdav || await window.electronWebdav.clear().catch(() => true) !== false;
  }
  function friendlyDavError(status, err) {
    if (status === 403) return t("dav_403");
    if (status === 401) return t("dav_401");
    if (status === 502) return t("dav_502", { error: err || t("network_error_word") });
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
  function updateForgetBtn() {
    const b = $("forgetSecretBtn");
    if (b) b.hidden = !(window.electronSecret && (app.paired || app.lastDavCreds));
  }
  $("davDisconnectBtn").onclick = async () => {
    stopPairing();
    app.davConnected = false;
    forgetGroups();
    if (watch.lease.active) await watchStopNow("stopped");
    await apiFetch("/api/webdav/logout").catch(() => {
    });
    app.lastDavCreds = null;
    const told = forgetLogin();
    $("davDisconnectBtn").hidden = true;
    setDevTitle(t("mode_badge_live"));
    $("davStatus").textContent = t("disconnected");
    updateForgetBtn();
    hideFolders();
    await refreshScan();
    if (!await told) setStatus(t("signin_left"), "err");
  };

  // src/pairing-ui.mjs
  function updatePairHint() {
    const h2 = $("pairHint");
    if (h2) h2.hidden = !!app.paired && hasLivePair();
    updateEmptyState();
    updateDeviceButtons();
    renderDeviceList();
    const b = $("pairBtn");
    if (b) b.textContent = t(app.paired && hasLivePair() ? "pair_button_another" : "pair_button");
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
    if (app.davConnected) startPairSession();
    else renderConnectStep();
    focusModal();
  }
  async function closePairModal(cancelled) {
    stopPairing();
    window.electronSignIn?.cancel();
    $("pairModal").hidden = true;
    if (lastFocus && lastFocus.focus) lastFocus.focus();
    if (cancelled && !app.paired) {
      hideFolders();
      app.davConnected = false;
      app.lastDavCreds = null;
      $("davDisconnectBtn").hidden = true;
      $("davStatus").textContent = t("disconnected");
      updateForgetBtn();
      const told = forgetLogin();
      try {
        await apiFetch("/api/webdav/logout");
      } catch (e) {
      }
      if (!await told) setStatus(t("signin_left"), "err");
    }
  }
  function renderConnectStep(prefill = {}) {
    setModalBusy(false);
    const inBrowser = !!window.electronSignIn;
    const typed = `
    <p class="hint">${t(window.electronWebdav ? "pair_step1_hint_keychain" : "pair_step1_hint_memory")}</p>
    <input type="text" id="davEmail" placeholder="${escHtml(t("ph_email"))}" autocomplete="username" aria-label="${escHtml(t("ph_email"))}">
    <input type="password" id="davPassword" placeholder="${escHtml(t("ph_password"))}" autocomplete="off" aria-label="${escHtml(t("aria_password"))}">
    <p><button id="pairConnectBtn" class="${inBrowser ? "" : "primary"}">${escHtml(t(inBrowser ? "signin_typed_button" : "pair_connect"))}</button></p>`;
    $("pairModalBody").innerHTML = `
    <p class="pair-step-title">${escHtml(t("pair_step1"))}</p>
    ${inBrowser ? `<p class="hint">${escHtml(t("signin_text"))}</p>
    <p class="center"><button id="signInBtn" class="primary">${escHtml(t("signin_button"))}</button></p>` : typed}
    <span id="pairModalStatus" class="status" role="status"></span>
    ${inBrowser ? `<details id="typedSignIn"><summary class="hint">${escHtml(t("signin_typed"))}</summary>${typed}</details>` : ""}
    <details id="otherServer"><summary class="hint">${escHtml(t("pair_other_server"))}</summary>
      <input type="text" id="davServer" placeholder="https://murena.io" autocomplete="off" aria-label="${escHtml(t("aria_server"))}">
    </details>`;
    $("davEmail").value = prefill.login || "";
    $("davServer").value = prefill.server && prefill.server !== "https://murena.io" ? prefill.server : "";
    $("otherServer").open = !!$("davServer").value;
    if (inBrowser) $("typedSignIn").open = !!prefill.typed;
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
      else renderConnectStep({ login: creds.login, server: creds.server, typed: true, error: $("davStatus").textContent });
    };
    $("pairConnectBtn").onclick = go;
    $("davPassword").addEventListener("keydown", (e) => {
      if (e.key === "Enter") go();
    });
    if (inBrowser) $("signInBtn").onclick = () => signInWithBrowser($("davServer").value.trim());
    if (inBrowser && !prefill.typed) $("signInBtn").focus();
    else (prefill.login ? $("davPassword") : $("davEmail")).focus();
  }
  var signInSeq = 0;
  async function signInWithBrowser(server) {
    const seq = ++signInSeq;
    $("pairModalBody").innerHTML = `<p class="pair-step-title">${escHtml(t("pair_step1"))}</p>
     <p><span class="spinner"></span><span class="pair-wait-text" role="status">${escHtml(t("signin_wait"))}</span></p>
     <p class="hint">${escHtml(t("signin_wait_hint"))}</p>
     <p class="center"><button id="signInBack" class="mini">${escHtml(t("signin_back"))}</button></p>`;
    $("signInBack").onclick = () => {
      signInSeq++;
      window.electronSignIn.cancel();
      renderConnectStep({ server });
    };
    $("signInBack").focus();
    const r = await window.electronSignIn.start(server).catch(() => ({ error: "server" }));
    if (seq !== signInSeq || r.cancelled || $("pairModal").hidden) return;
    if (r.error) {
      const why = { offline: "signin_err_offline", address: "signin_err_address", noBrowser: "signin_err_browser", late: "signin_err_late", local: "signin_err_local" }[r.error];
      renderConnectStep({ server, error: r.error === "account" ? t("connect_failed", { error: friendlyDavError(r.status, r.detail) }) : t(why || "signin_err_server") });
      return;
    }
    renderCheckStep();
    await signedIn({ server: r.server, login: r.login, browser: true });
    if (!$("pairModal").hidden) startPairSession();
  }
  function setModalBusy(busy2) {
    document.querySelectorAll("#pairModal .modal-actions button").forEach((b) => {
      if (b.id !== "pairModalCancel") b.disabled = busy2;
    });
  }
  function renderCheckStep() {
    setModalBusy(true);
    $("pairModalBody").innerHTML = `<p class="pair-step-title">${escHtml(t("pair_step2"))}</p>
     <p><span class="spinner"></span><span class="pair-wait-text">${escHtml(t("pair_step2_wait"))}</span></p>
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
    if (app.davConnected) davDeleteFile(pr.respPath).catch(() => {
    });
  }
  function renderQrStep(pr) {
    setModalBusy(false);
    $("pairModalBody").innerHTML = `
    <p class="pair-step-title">${escHtml(t("pair_step3"))}</p>
    <p class="hint">${t("pair_step3_hint")}</p>
    <div id="pairQr" class="pair-qr" role="img" aria-label="${escHtml(t("pair_qr_aria"))}"></div>
    <p class="hint center" id="pairExpiry"></p>
    <p><span class="spinner"></span><span class="pair-wait-text">${escHtml(t("pair_waiting"))}</span></p>
    <span id="pairModalStatus" class="status" role="status"></span>`;
    const link = pr.sess.qr;
    const border = 2;
    const size = (qrMatrix(link).length + 2 * border) * 4;
    $("pairQr").innerHTML = `<img src="${qrDataUrl(link, { border })}" width="${size}" height="${size}">`;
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
    <p class="pair-step-title">${escHtml(t("pair_step4"))}</p>
    <p>${escHtml(t("pair_same_code"))}</p>
    <p class="pair-code" id="pairSas">${escHtml(pr.sas)}</p>
    <p class="hint">${t("pair_sas_hint")}</p>
    <p class="center"><button id="pairSasMismatch" class="mini">${escHtml(t("pair_codes_differ_btn"))}</button></p>
    <p><span class="spinner"></span><span class="pair-wait-text">${escHtml(t("pair_wait_publish"))}</span></p>
    <span id="pairModalStatus" class="status" role="status"></span>`;
    $("pairSasMismatch").onclick = () => renderFailedStep(t("pair_codes_differ"));
  }
  function renderDoneStep() {
    setModalBusy(false);
    $("pairModalCancel").hidden = true;
    $("pairModalClose").hidden = false;
    $("pairModalClose").disabled = false;
    showFolders();
    const keep = t(window.electronSecret ? "pair_keep_keychain" : "pair_keep_memory");
    $("pairModalBody").innerHTML = `<p class="pair-step-title">${escHtml(t("pair_done_title"))}</p>
     <p class="pair-wait-text">${escHtml(t("pair_done_text", { keep }))}</p>`;
    $("pairModalClose").focus();
  }
  function renderFailedStep(msg) {
    stopPairing();
    if (!app.paired) hideFolders();
    setModalBusy(false);
    $("pairModalCancel").hidden = true;
    $("pairModalClose").hidden = false;
    $("pairModalClose").disabled = false;
    $("pairModalBody").innerHTML = `<p class="pair-step-title">${escHtml(t("pair_failed_title"))}</p>
     <p class="pair-wait-text">${escHtml(msg)}</p>
     <p><button id="pairRetryBtn">${escHtml(t("pair_retry"))}</button></p>`;
    $("pairRetryBtn").onclick = () => {
      $("pairModalCancel").hidden = false;
      $("pairModalClose").hidden = true;
      if (app.davConnected) startPairSession();
      else renderConnectStep(app.lastDavCreds || {});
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
    const opened = await openResponse2(pr.sess, resp);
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
      const found = { passphrase: pr.passphrase, sealedPath: f.path };
      try {
        await busy.run(t("busy_opening"), () => loader.openSealed(f, found));
      } catch (e) {
        if (isNetworkError(e)) pr.tried.delete(f.path);
        continue;
      }
      if (pairing !== pr) return;
      await busy.run(t("busy_pairing"), () => completePairing(pr, f, found));
      return;
    }
  }
  async function completePairing(pr, file, found) {
    app.paired = found;
    const prev = app.pairings.find((x) => dirOf2(x.sealedPath) === dirOf2(file.path));
    if (prev) app.paired.style = prev.style;
    app.pairings = app.pairings.filter((x) => dirOf2(x.sealedPath) !== dirOf2(file.path)).concat(app.paired);
    assignStyles(app.pairings);
    clearInterval(pr.timer);
    pairing = null;
    pr.passphrase = null;
    await savePairings();
    updateForgetBtn();
    app.sealedSets = null;
    app.activeStore = dirOf2(file.path);
    if (appMode === "murena") await refreshScan();
    renderDoneStep();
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

  // src/watch-ui.mjs
  var deviceIdOf = (dir) => dir.split("/").pop();
  var watch = { dir: null, lease: newLease(), lastTryAt: 0, notice: "" };
  var statusCache = /* @__PURE__ */ new Map();
  var statusBusy = false;
  var watchMarker = null;
  function statusSentenceOf(ev) {
    if (!ev) return "";
    const params = { ...ev.params };
    if (params.laststate) params.laststate = t(params.laststate);
    return t(ev.key, params);
  }
  function applyCurrentDim(ev, m = app.currentFrog) {
    if (!m) return;
    dimMarker(ev, m);
    const notCurrent = !!(ev && ev.notCurrent);
    const sentence = statusSentenceOf(ev);
    const pop = m.getPopup && m.getPopup();
    if (pop) {
      if (m._origPopup === void 0) m._origPopup = pop.getContent();
      const base = notCurrent && typeof m._origPopup === "string" ? m._origPopup.replace(escHtml(t("current_position")), escHtml(t("status_not_current"))) : m._origPopup;
      pop.setContent(typeof base === "string" && sentence ? `${base}<p class="popup-status ${escHtml(ev.tone)}">${escHtml(sentence)}</p>` : base);
    }
  }
  function dimMarker(ev, m) {
    const el = m.getElement && m.getElement();
    if (!el) return;
    el.classList.toggle("not-current", !!(ev && ev.notCurrent));
    let badge = el.querySelector(".frog-badge");
    if (!ev || !ev.badge) {
      if (badge) badge.remove();
      return;
    }
    const text2 = t("status_warning", { text: statusSentenceOf(ev) });
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "frog-badge";
      badge.setAttribute("role", "img");
      badge.textContent = "!";
      el.appendChild(badge);
    }
    badge.setAttribute("aria-label", text2);
    badge.title = text2;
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
    const wasMinimum = isMinimum(c.status);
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
    } finally {
      if (isMinimum(c.status) !== wasMinimum) {
        renderDeviceSelect();
        updatePairHint();
        refreshScan({ ifIdle: true });
      }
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
  function lastPointMs() {
    if (lastPtMemo.sets !== app.sealedSets) lastPtMemo = { sets: app.sealedSets, t: app.sealedSets && app.sealedSets.filtered.length ? latestFeatureTime(app.sealedSets.filtered) : 0 };
    return lastPtMemo.t;
  }
  var centredOn = null;
  function updateWatchMarker(dir, status) {
    const fix = dir === app.activeStore ? shownFix(status) : null;
    const lastPt = lastPointMs();
    if (centredOn !== dir) centredOn = null;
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
    m.bindPopup(`<b>${escHtml(t(isMinimum(status) ? "current_position" : "watch_fix_title"))}</b><br>${escHtml(t("watch_fix_popup", { at: fmtClock(fix.t), acc }))}`);
    if (fix.accM) L.circle([fix.lat, fix.lon], { radius: fix.accM, color: st.arc, opacity: 0.35, fillOpacity: 0.06 }).addTo(g);
    g.addTo(map);
    g._fixT = fix.t;
    g._pin = m;
    watchMarker = g;
    if (isMinimum(status) && !centredOn) {
      centredOn = dir;
      map.setView([fix.lat, fix.lon], Math.max(map.getZoom(), 14), { animate: false });
    } else if (app.followPosition) map.panTo([fix.lat, fix.lon]);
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
    const dir = app.activeStore;
    const show = appMode === "murena" && app.davConnected && !!dir && !!pairingFor(dir);
    box.hidden = !show;
    if (!show) {
      removeWatchMarker();
      return;
    }
    const status = statusOf(dir);
    const seenP = filteredPtsArr.length ? currentPosition(filteredPtsArr, showAllPts).point : null;
    const minimum = isMinimum(status), oldTrace = isOldTrace(status, lastPointMs());
    const lastSeenMs = Math.max(seenP ? Date.parse(seenP.dts || seenP.ts) || seenP.t || 0 : 0, minimum && shownFix(status)?.t || 0);
    const ev = evaluateStatus(status, { nowMs: Date.now(), lastNewsMs: app.lastNewsMs, lastSeenMs });
    applyCurrentDim(oldTrace ? oldTraceNote(fmtTs(lastPointMs())) : ev);
    const mine = watch.dir === dir;
    const answer = mine ? answerFor(watch.lease, status) : null;
    const view = mine ? leaseView(watch.lease, Date.now(), answer) : { name: "idle" };
    $("watchLine").textContent = watch.notice || watchLineText(view);
    const btn = $("watchBtn");
    const on = mine && watch.lease.active;
    btn.textContent = "\u{1F4CD} " + t(on ? "watch_button_stop" : "watch_button");
    btn.setAttribute("aria-pressed", String(on));
    btn.title = t("watch_button_hint");
    updateWatchMarker(dir, ev && ev.notCurrent && !minimum ? null : status);
    if (minimum && watchMarker) applyCurrentDim(ev, watchMarker._pin);
  }
  async function statusTick() {
    if (statusBusy) return;
    statusBusy = true;
    try {
      const dir = app.activeStore;
      const usable = appMode === "murena" && app.davConnected && !!dir && !!pairingFor(dir);
      if (watch.lease.active && (!usable || watch.dir !== dir)) await watchStopNow("stopped");
      if (usable) {
        const c = statusCache.get(dir) || { lastPollAt: 0 };
        const every = watch.lease.active ? POLL_WATCHING_MS : POLL_IDLE_MS;
        const now = Date.now();
        if (app.forcePoll && now - c.lastPollAt >= 4e3 || now - c.lastPollAt >= every) {
          app.forcePoll = false;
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
    const dir = app.activeStore;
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

  // src/phone-files.mjs
  var DAV_ROOT = "HopMap";
  var SEALED_NAME = VIEWER_SEALED_NAME;
  var sealReader = createSealReader({ onChange: (pr) => {
    if (app.pairings.includes(pr)) savePairings();
  } });
  var copyState = {};
  var pairingFor = (storePath) => app.pairings.find((x) => dirOf2(x.sealedPath) === storePath) || null;
  var savePairings = makeSerialRunner(async () => {
    if (!window.electronSecret) return;
    try {
      if (app.pairings.length) await window.electronSecret.set(JSON.stringify({ v: 3, pairings: app.pairings }));
      else await window.electronSecret.clear();
    } catch (e) {
    }
  });
  var loader = createStoreLoader({ apiFetch, reader: sealReader });
  function forgetFiles(dir) {
    loader.forget(dir);
    dropDeviceCaches(dir, statusCache);
  }
  function parseSavedPairing(value) {
    const ok = (x) => x && typeof x.passphrase === "string" && typeof x.sealedPath === "string";
    try {
      const j = JSON.parse(value);
      if (j && j.v === 3 && Array.isArray(j.pairings)) return j.pairings.filter(ok).map((x) => ({ passphrase: x.passphrase, sealedPath: x.sealedPath, style: Number.isInteger(x.style) ? x.style : void 0, seen: cleanSeen(x.seen) }));
      if (j && j.v === 2 && ok(j)) return [{ passphrase: j.passphrase, sealedPath: j.sealedPath }];
    } catch (e) {
    }
    return [];
  }

  // src/days-ui.mjs
  var daysState = { dir: null, reads: /* @__PURE__ */ new Map(), noFiles: true, map: /* @__PURE__ */ new Map(), parking: null, phonePos: null };
  var parkingMarker = null;
  var daysView = null;
  var statsView = null;
  $("parkMergeM").onchange = () => {
    app.viewPrefs = withParkingMerge(app.viewPrefs, $("parkMergeM").value);
    $("parkMergeM").value = app.viewPrefs.parkingMergeM;
    savePrefs();
    syncParking();
  };
  $("parkMergeM").value = app.viewPrefs.parkingMergeM;
  $("exportGpxRange").onclick = () => exportRange();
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
  async function loadDays(storePath, storeNode, pr) {
    if (daysState.dir !== storePath) {
      daysState.reads.clear();
      daysState.map = /* @__PURE__ */ new Map();
      daysState.parking = null;
      daysState.dir = storePath;
    }
    await shareInFlight(daysInFlight, storePath, () => busy.run(t("busy_days"), (task) => loadDaysFiles(storePath, storeNode, pr, task), { errorText: (e) => t("err_days", { error: e.message }), swallow: true }));
    if (app.activeStore === storePath) {
      syncParking();
      daysView?.render();
      statsView?.render();
    }
  }
  async function loadDaysFiles(storePath, storeNode, pr, task) {
    daysState.phonePos = latestPosition(app.sealedSets && app.sealedSets.filtered);
    await loader.readDays(daysState, storeNode, pr, (done, total) => task.progress(t("busy_days_n", { done, total })));
  }
  function syncParking() {
    if (parkingMarker) {
      map.removeLayer(parkingMarker);
      parkingMarker = null;
    }
    const here = appMode === "murena" && app.activeStore && daysState.dir === app.activeStore;
    const rec = here && !isMinimum(statusOf(app.activeStore)) ? daysState.parking : null;
    if (!here || mainHidden()) return;
    const live = isLive(app.activeStore);
    const flags = parkingFlags({ record: rec, days: live ? [] : daysState.map.values(), pts: live ? [] : filteredPtsArr });
    if (!flags.length) return;
    parkingMarker = L.layerGroup().addTo(map);
    for (const g of groupFlags(flags, app.viewPrefs.parkingMergeM)) {
      const n = g.items.length;
      const icon = L.divIcon({ className: "parking-icon", html: '<span aria-hidden="true">P' + (n > 1 ? "<sup>" + n + "</sup>" : "") + "</span>", iconSize: [26, 26], iconAnchor: [13, 13], popupAnchor: [0, -12] });
      const m = L.marker([g.lat, g.lon], { icon, keyboard: false, alt: t("map_parking_alt") }).addTo(parkingMarker);
      const only = n === 1 && g.items[0].exact ? rec : null;
      m.bindPopup(() => escHtml(only ? parkingPopup(only, daysState.phonePos, (ms) => fmtClock(ms)) : groupPopupText(g, (ms) => fmtClock(ms))));
    }
  }
  function daysModel() {
    const ok = appMode === "murena" && app.activeStore && daysState.dir === app.activeStore;
    let latest = "", off = 0;
    if (ok) {
      for (const [d, v] of daysState.map) if (d > latest) {
        latest = d;
        off = v.tz_offset_min || 0;
      }
    }
    return { days: ok ? daysState.map : null, noFiles: ok && daysState.noFiles, minimum: ok && isMinimum(statusOf(app.activeStore)), group: ok && sendsGroup(app.activeStore), today: todayIn(Date.now(), off), hasTrace: !!(lastSets || filteredPtsArr.length) };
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

  // src/phases-ui.mjs
  var ACT_META = {
    walk: { icon: "\u{1F6B6}", label: t("act_walk") },
    run: { icon: "\u{1F3C3}", label: t("act_run") },
    bike: { icon: "\u{1F6B2}", label: t("act_bike") },
    vehicle: { icon: "\u{1F697}", label: t("act_vehicle") },
    rest: { icon: "\u{1F6D1}", label: t("act_rest") },
    parking: { icon: "\u{1F17F}\uFE0F", label: t("act_parking") },
    unknown: { icon: "\u2753", label: t("act_unknown") }
  };
  var actMeta = (a) => ACT_META[a] || ACT_META.unknown;
  var lastPhases = [];
  var phaseTimeText = (ms) => new Date(ms).toLocaleTimeString(dateLocale(), { hour12: false });
  var phasePeriodText = (c) => `${new Date(c.t0).toLocaleString(dateLocale(), { hour12: false })} \u2192 ${phaseTimeText(c.t1)}`;
  function phaseNumbersText(c) {
    const parts = [];
    if (c.distance_m != null) parts.push(t("phase_distance", { d: fmtMeters(c.distance_m) }));
    if (c.moving_ms != null) parts.push(t("phase_moving", { time: fmtSec(c.moving_ms / 1e3) }));
    if (c.parking_ref) parts.push(t("phase_ends_parking"));
    if (parts.length && c.wholeTrip) parts.push(t("phase_whole_trip"));
    return parts.join(" \xB7 ");
  }
  function phaseQualityText(c) {
    const parts = [];
    if (c.activity_conf != null) parts.push(t("phase_confidence", { n: c.activity_conf }));
    if (c.refined) parts.push(t("phase_refined"));
    if (c.user) parts.push(t("phase_user"));
    return parts.join(" \xB7 ");
  }
  function phasePoints() {
    return viewMode === "raw" ? app.rawNavPts.length ? app.rawNavPts : rawPtsArr : filteredPtsArr;
  }
  function traceHasPhases() {
    return hasLabels(phasePoints());
  }
  function renderPhases() {
    const host = $("phasesView");
    if (!host) return;
    const pts = phasePoints();
    const traceLabel = t(viewMode === "raw" ? "phases_trace_raw" : "phases_trace_filtered");
    const title = escHtml(t("phases_title", { trace: traceLabel }));
    if (!pts || !pts.length) {
      lastPhases = [];
      host.innerHTML = `<h2>${title}</h2><p class="hint">${escHtml(t("phases_no_points"))}</p>`;
      renderPhaseTimeline();
      return;
    }
    if (!hasLabels(pts)) {
      lastPhases = [];
      host.innerHTML = `<h2>${title}</h2><p class="hint" id="noPhasesNote">${escHtml(t("phases_none_note"))}</p>`;
      renderPhaseTimeline();
      return;
    }
    const cards = phaseCards(pts, phaseRecords(daysState.map));
    lastPhases = cards;
    if (host.hidden) {
      host.innerHTML = "";
      renderPhaseTimeline();
      return;
    }
    const steps = cards.map((c, n) => {
      const meta = actMeta(c.activity);
      const q = phaseQualityText(c), nums = phaseNumbersText(c);
      return `<div class="phase-step cat-${escHtml(c.activity)}">
      <div class="phase-head"><span class="phase-icon">${meta.icon}</span>
        <b>#${n + 1} ${escHtml(meta.label)}</b>
        <span class="phase-meta">${escHtml(t("phases_pts", { n: c.count }))} \xB7 ${escHtml(phasePeriodText(c))}</span>
      </div>
      ${q || nums ? `<div class="phase-stats">${q ? `<span>${escHtml(q)}</span>` : ""}${nums ? `<span>${escHtml(nums)}</span>` : ""}</div>` : ""}
    </div>`;
    }).join("");
    host.innerHTML = `
    <h2>${title}</h2>
    <p class="hint">${escHtml(t("phases_summary", { points: pts.length, phases: cards.length }) + (daysState.map.size ? "" : t("phases_summary_days")))}</p>
    <div class="timeline">${steps || `<p class="hint">${escHtml(t("phases_none_in_phase"))}</p>`}</div>`;
    host.querySelectorAll(".phase-step").forEach((el, n) => {
      el.style.cursor = "pointer";
      el.title = t("phases_click_title");
      el.onclick = () => togglePhase(n);
      makeActionable(el);
    });
    renderPhaseTimeline();
  }
  function renderPhaseTimeline() {
    syncActivityToggle();
    const host = $("phaseTimeline");
    if (!host) return;
    if (!lastPhases.length) {
      const note = noPhasesNote(phasePoints());
      host.innerHTML = note ? `<p class="hint" id="noPhasesDock">${escHtml(note)}</p>` : "";
      return;
    }
    host.innerHTML = `<h3>${escHtml(t("phases_dock_title"))} <span class="hint">${escHtml(t("phases_dock_hint"))}</span></h3>` + lastPhases.map((c, n) => {
      const meta = actMeta(c.activity);
      return `<div class="phase-mini cat-${escHtml(c.activity)}${app.activePhase === n ? " active" : ""}" data-phase="${n}"><span class="phase-icon">${meta.icon}</span> <b>#${n + 1} ${escHtml(meta.label)}</b><span class="phase-meta">${escHtml(t("phases_pts", { n: c.count }))} \xB7 ${escHtml(phaseTimeText(c.t0))}\u2192${escHtml(phaseTimeText(c.t1))}</span></div>`;
    }).join("");
    host.querySelectorAll(".phase-mini").forEach((el) => {
      el.onclick = () => togglePhase(+el.dataset.phase);
      makeActionable(el);
    });
    document.querySelectorAll(".phase-step").forEach((el, i) => el.classList.toggle("active", i === app.activePhase));
  }
  function togglePhase(n) {
    if (!map || app.activePhase === n) {
      clearPhase();
      return;
    }
    const ph = lastPhases[n];
    if (!ph) return;
    app.activePhase = n;
    if (app.phaseLayer) {
      map.removeLayer(app.phaseLayer);
      app.phaseLayer = null;
    }
    app.phaseLayer = L.layerGroup();
    const latlngs = ph.points.map((p) => [p.lat, p.lon]);
    L.polyline(latlngs, { color: "#7c3aed", weight: 5, opacity: 0.85 }).addTo(app.phaseLayer);
    ph.points.forEach((p) => {
      L.circleMarker([p.lat, p.lon], { radius: 6, color: "#7c3aed", fillOpacity: 0.9 }).bindTooltip(escHtml(fmtTs(p.dts || p.ts)), { direction: "top" }).addTo(app.phaseLayer);
    });
    if (traceLayer && map.hasLayer(traceLayer)) map.removeLayer(traceLayer);
    if (rawLayerRef && map.hasLayer(rawLayerRef)) map.removeLayer(rawLayerRef);
    if (rejectedLayerRef && map.hasLayer(rejectedLayerRef)) map.removeLayer(rejectedLayerRef);
    app.phaseLayer.addTo(map);
    map.fitBounds(app.phaseLayer.getBounds().pad(0.2));
    renderPhaseTimeline();
    renderPhasesView();
    setStatus(t("phase_isolated", { n: n + 1, count: ph.count }), "ok");
  }
  function clearPhase() {
    app.activePhase = -1;
    if (app.phaseLayer && map) {
      map.removeLayer(app.phaseLayer);
      app.phaseLayer = null;
    }
    syncModeLayers();
    renderPhaseTimeline();
    renderPhasesView();
  }
  function renderPhasesView() {
    if (app.activePhase >= 0 && lastPhases[app.activePhase]) showPhaseDetail(app.activePhase);
    else renderPhases();
  }
  function showPhaseDetail(n) {
    const host = $("phasesView");
    if (!host || host.hidden) return;
    const ph = lastPhases[n];
    if (!ph) {
      renderPhases();
      return;
    }
    const meta = actMeta(ph.activity);
    const q = phaseQualityText(ph), nums = phaseNumbersText(ph);
    const ptRows = ph.points.map((p) => `<tr><td style="white-space:nowrap">${escHtml(fmtTs(p.dts || p.ts))}</td><td>${p.f.properties?.accuracy_m != null ? Math.round(p.f.properties.accuracy_m) + " m" : "\u2014"}</td><td>${p.f.properties?.sampling_interval_ms != null ? num(p.f.properties.sampling_interval_ms / 1e3) + " s" : "\u2014"}</td><td>${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}</td></tr>`).join("");
    host.innerHTML = `
    <h2>${escHtml(t("phase_detail_title", { n: n + 1 }))} \u2014 <span class="cat-${escHtml(ph.activity)}">${meta.icon} ${escHtml(meta.label)}</span></h2>
    <p><button id="phaseResetBtn" class="mini">${escHtml(t("phase_reset"))}</button></p>
    <div class="card"><h3>${escHtml(t("phase_says"))}</h3><div class="kv">
      ${kv(t("phase_period"), phasePeriodText(ph))}
      ${kv(t("phase_points"), String(ph.count))}
      ${q ? kv(t("phase_label"), q) : ""}
      ${nums ? kv(t("phase_numbers"), nums) : ""}
    </div></div>
    <div class="card"><h3>${escHtml(t("phase_points_of", { n: ph.count }))}</h3>
      <div class="ev-scroll"><table class="cmp">
        <tr>${["col_datetime", "col_accuracy", "col_interval", "col_latlon"].map((k) => `<th>${escHtml(t(k))}</th>`).join("")}</tr>${ptRows}
      </table></div>
    </div>`;
    const rb = $("phaseResetBtn");
    if (rb) rb.onclick = () => clearPhase();
  }

  // src/point-ui.mjs
  var stepIdx = -1;
  var rejectedCauseMap = /* @__PURE__ */ new Map();
  function seenHtml(p) {
    return t("seen_last", { at: fmtTs(p.dts || p.ts) }) + (p.fix ? "<br>" + t("seen_measured", { at: fmtTs(p.fix) }) : "");
  }
  function setSelCircle(p) {
    if (app.selCircle) {
      map.removeLayer(app.selCircle);
      app.selCircle = null;
    }
    const acc = p.f.properties?.accuracy_m;
    if (acc && acc > 0) {
      app.selCircle = L.circle([p.lat, p.lon], { radius: acc, color: "#f59e0b", opacity: 0.6, fillOpacity: 0.08 }).addTo(map);
    }
  }
  var gjShown = null;
  function renderGeojsonBrowsable(fPts, rPts) {
    if (!$("geojsonRaw") || !$("geojsonSection")) return;
    $("geojsonSection").hidden = false;
    $("geojsonRaw").textContent = "";
    gjShown = { fPts: fPts || [], rPts: rPts || [], written: false };
    writeGeojson();
  }
  function writeGeojson() {
    if (!gjShown || gjShown.written || !$("geojsonSection").open) return;
    gjShown.written = true;
    const blocks = (pts, cls, attr) => pts.map((p, i) => `<span class="${cls}" ${attr}="${i}">${escHtml(JSON.stringify(p.f, null, 2))}${i < pts.length - 1 ? "," : ""}</span>`).join("");
    $("geojsonRaw").innerHTML = `<span class="gj-label f-label"></span>
{
  "type": "FeatureCollection",
  "features": [
${blocks(gjShown.fPts, "gj-point", "data-idx")}  ]
}

<span class="gj-label r-label"></span>
[
${blocks(gjShown.rPts, "gj-point raw-pt", "data-ridx")}]`;
    updateGjLabels();
  }
  $("geojsonSection")?.addEventListener("toggle", () => {
    writeGeojson();
    markGeojsonPoint();
  });
  function markGeojsonPoint() {
    if (!gjShown?.written || !$("geojsonSection").open) return;
    $("geojsonRaw").querySelector(".gj-point.active")?.classList.remove("active");
    const raw = viewMode === "raw";
    const p = currentStepPts()[stepIdx];
    if (!p) return;
    const el = $("geojsonRaw").querySelector(`.gj-point[${raw ? "data-ridx" : "data-idx"}="${raw ? app.rawIdxOf.get(p) ?? stepIdx : stepIdx}"]`);
    if (!el) return;
    el.classList.add("active");
    el.scrollIntoView({ block: "center" });
  }
  function updateGjLabels() {
    const fl = document.querySelector(".gj-label.f-label");
    const rl = document.querySelector(".gj-label.r-label");
    if (fl) fl.textContent = t("gj_filtered", { n: filteredPtsArr.length }) + (viewMode === "filtered" ? t("gj_steps_click") : "");
    if (rl) rl.textContent = t("gj_raw", { n: rawPtsArr.length }) + (viewMode === "raw" ? t("gj_steps") : "");
  }
  function currentStepPts() {
    return viewMode === "raw" ? app.rawNavPts : filteredPtsArr;
  }
  function isProvisional(p) {
    return !!p.f.properties?.provisional;
  }
  function buildRawNav() {
    app.rawNavPts = [];
    app.provGroups = /* @__PURE__ */ new Map();
    app.rawIdxOf = new Map(rawPtsArr.map((p, i) => [p, i]));
    let pending = [];
    for (const p of rawPtsArr) {
      if (isProvisional(p)) {
        pending.push(p);
        continue;
      }
      app.rawNavPts.push(p);
      if (pending.length) {
        app.provGroups.set(p.ts, pending);
        pending = [];
      }
    }
    if (pending.length && app.rawNavPts.length) {
      const last = app.rawNavPts[app.rawNavPts.length - 1].ts;
      app.provGroups.set(last, (app.provGroups.get(last) || []).concat(pending));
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
      if (target === p && app.rawNavPts.length) target = app.rawNavPts[app.rawNavPts.length - 1];
    }
    const ni = app.rawNavPts.indexOf(target);
    if (ni >= 0) stepTo(ni);
  }
  function userStepTo(i) {
    app.followPosition = false;
    updateFollowBtn();
    stepTo(i);
  }
  function stepTo(i) {
    const pts = currentStepPts();
    if (!pts.length || !map) return;
    stepIdx = Math.max(0, Math.min(pts.length - 1, i));
    const p = pts[stepIdx];
    const rejected = isRejected(p);
    if (app.stepMarker) {
      map.removeLayer(app.stepMarker);
      app.stepMarker = null;
    }
    app.stepMarker = L.circleMarker([p.lat, p.lon], { radius: 9, color: rejected ? "#dc2626" : "#f59e0b", weight: 3, fillColor: rejected ? "#dc2626" : "#f59e0b", fillOpacity: 0.9 }).addTo(map).bindTooltip(escHtml(`#${p.num} \u2014${fmtTs(p.dts || p.ts)}` + (p.f.properties?.accuracy_m ? ` \xB1${Math.round(p.f.properties.accuracy_m)} m` : "") + (rejected ? t("tip_rejected") : "") + (viewMode === "raw" && app.provGroups.get(p.ts)?.length ? t("tip_provisional", { n: app.provGroups.get(p.ts).length }) : "")), { direction: "top" });
    setSelCircle(p);
    markGeojsonPoint();
    renderPointInfo(p, rejected);
    setStatus(t("point_status", { n: p.num, i: stepIdx + 1, total: pts.length, kind: t("kind_" + viewMode), at: fmtTs(p.dts || p.ts) }) + (p.f.properties?.accuracy_m ? t("point_status_acc", { m: Math.round(p.f.properties.accuracy_m) }) : "") + (rejected ? t("point_status_rejected") : ""), rejected ? "err" : "ok");
    if (app.selCircle) map.flyToBounds(app.selCircle.getBounds().pad(0.2), { maxZoom: 18 });
    else map.setView([p.lat, p.lon], Math.max(map.getZoom(), 15));
  }
  function renderPointInfo(p, rejected) {
    const host = $("pointInfo");
    if (!host) return;
    if (!p) {
      host.innerHTML = `<p class="hint">${escHtml(t("point_none"))}</p>`;
      return;
    }
    const f = p.f || {};
    const props = f.properties || {};
    const coords = Array.isArray(f.geometry?.coordinates) ? f.geometry.coordinates : [];
    const isTs = (k, v) => /timestamp|time|date/i.test(k) && typeof v === "string" && !isNaN(Date.parse(v));
    const rows = Object.entries(props).map(([k, v]) => `<tr><td>${escHtml(k)}</td><td>${isTs(k, v) ? escHtml(fmtTs(v)) : escHtml(typeof v === "object" ? JSON.stringify(v) : String(v))}</td></tr>`);
    if (!rows.length) rows.push(`<tr><td colspan="2" class="hint">${escHtml(t("pi_no_props"))}</td></tr>`);
    if (pointSourceText(p)) rows.unshift(`<tr><td>${escHtml(t("pi_source"))}</td><td>${escHtml(pointSourceText(p))}</td></tr>`);
    if (p.num) rows.unshift(`<tr><td>${escHtml(t("pi_number"))}</td><td>#${p.num} (${escHtml(t(props.row === p.num ? "pi_row_phone" : "pi_row_time"))})</td></tr>`);
    const pts = currentStepPts();
    let phaseLine = "";
    const act = activityOf(p);
    if (act) {
      const meta = actMeta(act);
      const extra = [Number.isInteger(props.activity_conf) ? props.activity_conf + " %" : "", props.refined === true ? t("phase_refined") : ""].filter(Boolean).join(", ");
      phaseLine = `<div class="pt-phase cat-${act}">${meta.icon} ${escHtml(t("pi_activity", { label: meta.label }))}${extra ? " (" + escHtml(extra) + ")" : ""}</div>`;
    }
    let deltaLine = "";
    if (pts.length > 1 && p.t) {
      const parts = [];
      if (stepIdx > 0) {
        const prev = pts[stepIdx - 1];
        if (prev.t) parts.push(`${escHtml(t("pi_prev"))} <b>${fmtSec((p.t - prev.t) / 1e3)}</b>`);
      } else {
        parts.push(`${escHtml(t("pi_prev"))} <b>\u2014</b> ${escHtml(t("pi_first"))}`);
      }
      if (stepIdx < pts.length - 1) {
        const next = pts[stepIdx + 1];
        if (next.t) parts.push(`${escHtml(t("pi_next"))} <b>${fmtSec((next.t - p.t) / 1e3)}</b>`);
      } else {
        parts.push(`${escHtml(t("pi_next"))} <b>\u2014</b> ${escHtml(t("pi_last"))}`);
      }
      deltaLine = `<div class="pt-delta">${parts.join(" &nbsp;\xB7&nbsp; ")}</div>`;
    } else if (pts.length === 1) {
      deltaLine = `<div class="pt-delta">${escHtml(t("pi_single"))}</div>`;
    }
    let rejectLine = "";
    if (rejected) {
      const cause = rejectionCause(p);
      if (cause && cause.ref) {
        const r = cause.ref;
        rejectLine = `<div class="pt-reject">${escHtml(t("pi_rejected_vs"))} <b>${escHtml(fmtTs(r.dts || r.ts))}</b>` + (r.f.properties?.accuracy_m ? ` (\xB1${Math.round(r.f.properties.accuracy_m)} m)` : "") + `${escHtml(t("pi_distance"))} <b>${fmtMeters(cause.distM)}</b></div>`;
      } else {
        rejectLine = `<div class="pt-reject">${escHtml(t("pi_rejected_noref"))}</div>`;
      }
    }
    let provLine = "";
    if (viewMode === "raw" && !isProvisional(p)) {
      const provs = app.provGroups.get(p.ts) || [];
      if (provs.length) {
        provLine = `<div class="pt-prov"><b>${escHtml(t(provs.length > 1 ? "pi_prov_many" : "pi_prov_one", { n: provs.length }))}</b>` + provs.map((q) => `<div class="pt-prov-item">\xB7 ${escHtml(fmtTs(q.dts || q.ts))}` + (q.f.properties?.accuracy_m ? ` \xB1${Math.round(q.f.properties.accuracy_m)} m` : "") + ` \u2014 ${fmtMeters(haversineM(q.lat, q.lon, p.lat, p.lon))}${escHtml(t("pi_from_final"))}` + (isRejected(q) ? escHtml(t("pi_prov_rejected")) : "") + `</div>`).join("") + `</div>`;
      }
    }
    host.innerHTML = `<div class="pt-head"><b>${escHtml(t(viewMode === "raw" ? "pi_head_raw" : "pi_head_filtered", { i: stepIdx + 1, n: pts.length }))}</b><button id="ptRejectedBtn" class="mini ${rejected ? "rej" : "ok"}">${escHtml(t(rejected ? "pi_btn_rejected" : "pi_btn_kept"))}</button></div>` + phaseLine + deltaLine + rejectLine + provLine + `<table class="pt"><tr><td>${escHtml(t("pi_lat"))}</td><td>${escHtml(coords[1])}</td></tr><tr><td>${escHtml(t("pi_lon"))}</td><td>${escHtml(coords[0])}</td></tr>${rows.join("")}</table>`;
    const b = $("ptRejectedBtn");
    if (b) b.onclick = () => {
      if (viewMode === "raw") setRejectedVisible(!rejectedOn);
    };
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
  function haversineM(lat1, lon1, lat2, lon2) {
    const R2 = 6371e3, rad2 = Math.PI / 180;
    const dLat = (lat2 - lat1) * rad2, dLon = (lon2 - lon1) * rad2;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad2) * Math.cos(lat2 * rad2) * Math.sin(dLon / 2) ** 2;
    return 2 * R2 * Math.asin(Math.sqrt(a));
  }

  // src/moment-ui.mjs
  var momentIdx = null;
  var momentPoints = [];
  var momentLayer = null;
  function momentPts() {
    return viewMode === "raw" ? app.rawNavPts : drawnPoints(filteredPtsArr, showAllPts);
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
      L.circleMarker([o.lat, o.lon], { radius: 7, color: "#51685a", weight: 3, fillColor: "#ffffff", fillOpacity: 0.9 }).bindTooltip(escHtml(out.otherText), { permanent: true, direction: "top", offset: [0, -8] }).addTo(momentLayer);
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

  // src/trace-view.mjs
  var traceLayer = null;
  $("fitBtn").onclick = () => {
    const b = L.latLngBounds([]);
    const add = (pts) => {
      for (const p of pts) b.extend([p.lat, p.lon]);
    };
    if (!mainHidden()) add(viewMode === "raw" && rawPtsArr.length ? rawPtsArr : filteredPtsArr);
    for (const [dir, o] of overlays) if (!hiddenDevices.has(dir)) add(o.pts);
    if (b.isValid()) map.fitBounds(b.pad(0.2));
  };
  var noRawOnPhone = false;
  var rawLayerRef = null;
  var rejectedLayerRef = null;
  var viewMode = "filtered";
  var rejectedOn = true;
  var filteredPtsArr = [];
  var rawPtsArr = [];
  var filteredTsSet = /* @__PURE__ */ new Set();
  var colorByMotion = false;
  function syncActivityToggle() {
    const has = traceHasPhases();
    const btn = $("motionColorToggle"), lg = $("motionLegend");
    if (btn) btn.hidden = !has;
    if (lg) {
      lg.hidden = !(has && colorByMotion);
      lg.innerHTML = Object.keys(ACTIVITY_COLORS).map((a) => `<span><i style="background:${ACTIVITY_COLORS[a]}"></i>${escHtml(actMeta(a).label)}</span>`).join("");
    }
  }
  var showAllPts = false;
  function padLabel(p) {
    const props = p.f.properties || {};
    const c = pointClass(p);
    return "#" + p.num + (p.ts ? " " + fmtTs(p.dts || p.ts) : "") + (props.accuracy_m ? ` \xB1${Math.round(props.accuracy_m)} m` : "") + (c.nonGps ? t("pad_not_gps", { provider: props.provider }) : "") + (c.coarse ? t("pad_coarse") : "") + (pointSourceText(p) ? " - " + pointSourceText(p) : "");
  }
  function addHopTrace2(layer, pts, onPadClick, style = DEVICE_STYLES[0], byActivity = false) {
    return addHopTrace(L, map, layer, drawnPoints(pts, showAllPts), {
      style,
      byActivity,
      activityColors: ACTIVITY_COLORS,
      onPadClick,
      label: padLabel,
      gapReasonText: gapReasonWords
    });
  }
  function currentMarkerHtml(cur, title) {
    const p = cur.point;
    const acc = p.f.properties?.accuracy_m;
    const ni = cur.newerIgnored;
    const src = pointSourceText(p);
    return `<b>${title}</b> #${p.num}<br>${seenHtml(p)}` + (acc ? "<br>" + escHtml(t("popup_accuracy", { m: Math.round(acc) })) : "") + (src ? "<br>" + escHtml(t("popup_source", { source: src })) : "") + (ni ? `<br><i>${escHtml(t("popup_newer", { n: ni.num, at: fmtTs(ni.dts || ni.ts), acc: ni.f.properties?.accuracy_m ? `, \xB1${Math.round(ni.f.properties.accuracy_m)} m` : "" }))}</i>` : "");
  }
  function updateEmptyState() {
    const el = $("emptyState");
    if (el) el.hidden = !(appMode === "murena" && !traceLayer && !app.paired);
  }
  function clearTrace() {
    lastSets = null;
    momentReset();
    stopReplay();
    rejectedCauseMap.clear();
    app.activePhase = -1;
    if (app.phaseLayer && map) {
      map.removeLayer(app.phaseLayer);
      app.phaseLayer = null;
    }
    if (traceLayer) {
      map.removeLayer(traceLayer);
      traceLayer = null;
    }
    if (rawLayerRef) {
      map.removeLayer(rawLayerRef);
      rawLayerRef = null;
    }
    if (rejectedLayerRef) {
      map.removeLayer(rejectedLayerRef);
      rejectedLayerRef = null;
    }
    removeWatchMarker();
    app.currentFrog = null;
    if (app.stepMarker) {
      map.removeLayer(app.stepMarker);
      app.stepMarker = null;
    }
    if (app.selCircle) {
      map.removeLayer(app.selCircle);
      app.selCircle = null;
    }
    updateEmptyState();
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
  function updateRawButton() {
    const b = $("modeRaw");
    if (!b) return;
    b.title = noRawOnPhone ? t("raw_on_phone") : "";
    b.style.opacity = noRawOnPhone ? "0.6" : "";
  }
  function setViewMode(mode) {
    if (mode === "raw" && !app.rawNavPts.length) {
      setStatus(t(noRawOnPhone ? "raw_on_phone" : rawPtsArr.length ? "raw_only_provisional" : "raw_none"), "err");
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
    const layer = rejectedLayerRef;
    if (!layer || !map) return;
    if (viewMode === "raw" && rejectedOn && !mainHidden()) {
      if (!map.hasLayer(layer)) layer.addTo(map);
    } else if (map.hasLayer(layer)) map.removeLayer(layer);
  }
  function downloadGeojson() {
    if (!filteredPtsArr.length && !rawPtsArr.length) {
      setStatus(t("dl_nothing"), "err");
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
    setStatus(t("dl_done", { name: "hopmap-trace-decrypted.geojson", n: feats.length, m: rawOnly.length }), "ok");
  }
  function drawFeatures(features) {
    clearTrace();
    filteredPtsArr = toPtsLocal(features);
    noRawOnPhone = false;
    updateRawButton();
    rawPtsArr = [];
    filteredTsSet = new Set(filteredPtsArr.map((p) => p.ts));
    app.rawNavPts = [];
    app.provGroups = /* @__PURE__ */ new Map();
    app.rawIdxOf = /* @__PURE__ */ new Map();
    renderGeojsonBrowsable(filteredPtsArr, []);
    if (viewMode !== "filtered") setViewMode("filtered");
    if ($("downloadGeojson")) $("downloadGeojson").disabled = !filteredPtsArr.length;
    renderPhases();
    const pts = filteredPtsArr;
    if (!pts.length) return;
    startReplay(pts);
    traceLayer = L.layerGroup();
    const latlngs = pts.map((p) => [p.lat, p.lon]);
    addHopTrace2(traceLayer, pts, null, DEVICE_STYLES[0], colorByMotion);
    const cur = currentPosition(pts, showAllPts);
    const last = cur.point;
    const acc = last.f.properties?.accuracy_m;
    const marker = L.marker([last.lat, last.lon], { icon: frogIcon(), keyboard: false }).addTo(traceLayer);
    marker.bindPopup(currentMarkerHtml(cur, escHtml(t("current_position"))));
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
      app.followPosition = false;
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
  function layerWhenShown(fill2) {
    const layer = L.layerGroup();
    const onAdd = layer.onAdd;
    layer.onAdd = function(m) {
      layer.onAdd = onAdd;
      fill2(layer);
      return this;
    };
    return layer;
  }
  function drawTraceSets(allSets) {
    const sets = applyRange(allSets);
    const ri = $("rangeInfo");
    if (ri) {
      const active = rangeFrom != null || rangeTo != null;
      ri.hidden = !active;
      if (active) ri.textContent = t("range_info", { n: sets.filtered.length, total: allSets.filtered.length }) + (sets.filtered.length ? "" : t("range_info_empty"));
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
    updateMomentControl();
    renderGeojsonBrowsable(filteredPtsArr, rawPtsArr);
    renderPhases();
    const filteredPts = filteredPtsArr;
    const rawPts = rawPtsArr;
    const filteredTs = filteredTsSet;
    const tip = (key, p) => () => escHtml(t(key, { at: fmtTs(p.ts) }) + (p.f.properties?.accuracy_m ? ` \xB1${Math.round(p.f.properties.accuracy_m)} m` : ""));
    const tipAt = { direction: "top", offset: [0, -6] };
    const rawLayer = layerWhenShown((layer) => rawPts.forEach((p, i) => {
      L.circleMarker([p.lat, p.lon], { radius: 3, color: "#d97706", fillOpacity: 0.7 }).bindTooltip(tip("map_raw_tip", p), tipAt).on("click", () => {
        app.followPosition = false;
        updateFollowBtn();
        selectRaw(i);
      }).addTo(layer);
    }));
    const rejectedLayer = layerWhenShown((layer) => rawPts.forEach((p) => {
      if (!filteredTs.has(p.ts)) {
        L.circleMarker([p.lat, p.lon], { radius: 4, color: "#dc2626", fillOpacity: 0.8 }).bindTooltip(tip("map_rejected_tip", p), tipAt).addTo(layer);
      }
    }));
    const filteredLayer = L.layerGroup();
    if (filteredPts.length) {
      const latlngs = filteredPts.map((p) => [p.lat, p.lon]);
      if (appMode === "murena" && app.activeStore && notePayloadLook(app.activeStore, app.sealedSets ? app.sealedSets.filtered : [])) queueMicrotask(redrawLooks);
      const st = appMode === "murena" && app.activeStore ? deviceStyle(app.activeStore) : DEVICE_STYLES[0];
      app.mainDrawnStyle = st;
      const live = isLive(app.activeStore);
      if (!live) addHopTrace2(filteredLayer, filteredPts, (p) => userStepTo(filteredPtsArr.indexOf(p)), st, colorByMotion);
      const cur = currentPosition(filteredPts, showAllPts);
      const last = cur.point;
      const acc = last.f.properties?.accuracy_m;
      const marker = L.marker([last.lat, last.lon], { icon: frogIcon(st), keyboard: false }).addTo(filteredLayer);
      marker.bindPopup(currentMarkerHtml(cur, escHtml(t("current_position"))));
      app.currentFrog = marker;
      if (acc) L.circle([last.lat, last.lon], { radius: acc, color: st.arc, opacity: 0.35, fillOpacity: 0.06 }).addTo(filteredLayer);
      const camKey = appMode + "|" + (app.activeStore || "");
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
    rejectedLayerRef = rejectedLayer;
    syncModeLayers();
    if ($("downloadGeojson")) $("downloadGeojson").disabled = false;
    updateEmptyState();
    const navPts = currentStepPts();
    if (navPts.length) stepTo(navPts.length - 1);
  }
  $("followBtn").onclick = () => {
    app.followPosition = true;
    updateFollowBtn();
    camera.request("follow");
    if (app.sealedSets && appMode === "murena") drawTraceSets(app.sealedSets);
  };
  $("modeFiltered").onclick = () => setViewMode("filtered");
  $("modeRaw").onclick = () => {
    if (isLive(app.activeStore) && app.rawNavPts.length) {
      app.viewPrefs = withMode(app.viewPrefs, app.activeStore, VIEW_TRACE);
      savePrefs();
      updateLiveBtn();
      app.followPosition = false;
      if (lastSets) drawTraceSets(lastSets);
      redrawOverlays();
    }
    setViewMode("raw");
  };
  $("rejectedToggle").onclick = () => setRejectedVisible(!rejectedOn);
  $("showAllPtsToggle").onclick = () => {
    showAllPts = !showAllPts;
    $("showAllPtsToggle").classList.toggle("on", showAllPts);
    $("showAllPtsToggle").setAttribute("aria-pressed", String(showAllPts));
    redrawInPlace();
  };
  $("motionColorToggle").onclick = () => {
    colorByMotion = !colorByMotion;
    $("motionColorToggle").classList.toggle("on", colorByMotion);
    $("motionColorToggle").setAttribute("aria-pressed", String(colorByMotion));
    syncActivityToggle();
    redrawInPlace();
  };
  function redrawInPlace() {
    const c = map.getCenter(), z = map.getZoom();
    const keepFollow = app.followPosition;
    app.followPosition = false;
    if (lastSets) drawTraceSets(lastSets);
    else if (filteredPtsArr.length && appMode === "import") drawFeatures(filteredPtsArr.map((q) => q.f));
    redrawOverlays();
    app.followPosition = keepFollow;
    map.setView(c, z, { animate: false });
  }
  $("downloadGeojson").onclick = downloadGeojson;

  // src/looks.mjs
  var DEVICE_STYLES = [
    { kind: "frog", name: t("animal_frog"), fill: "#3cb371", stroke: "#1d6b42", arc: "#2e8b57", pad: "#5fae7a" },
    { kind: "toad", name: t("animal_toad"), fill: "#d99a2b", stroke: "#8a5a07", arc: "#b9770e", pad: "#e3b95f" },
    { kind: "tadpole", name: t("animal_tadpole"), fill: "#4a90c2", stroke: "#1f5f8b", arc: "#2b6a96", pad: "#82b6da" },
    { kind: "treefrog", name: t("animal_treefrog"), fill: "#b565d9", stroke: "#6d2f8c", arc: "#8e44ad", pad: "#cb96e2" },
    // V-U2: the phone's eight looks (hopmap docs/STATUS-REPORT.md section 10): the same silhouettes again, each in another colour
    { kind: "frog", name: t("animal_frog_red"), fill: "#e06c5a", stroke: "#9a3426", arc: "#c4533f", pad: "#eba194" },
    { kind: "toad", name: t("animal_toad_teal"), fill: "#2fb5a5", stroke: "#16786d", arc: "#1f9486", pad: "#7fd3c8" },
    { kind: "tadpole", name: t("animal_tadpole_pink"), fill: "#e07aa8", stroke: "#9c3d6c", arc: "#c45a8b", pad: "#eda9c8" },
    { kind: "treefrog", name: t("animal_treefrog_slate"), fill: "#7b8fa3", stroke: "#3f5266", arc: "#5d7288", pad: "#a9b8c6" }
  ];
  var REPLAY_STYLE = { kind: "frog", fill: "#f2b705", stroke: "#a87b00" };
  var payloadLook = /* @__PURE__ */ new Map();
  function deviceStyle(dir) {
    const entries = app.pairings.map((x) => {
      const d = dirOf2(x.sealedPath), p = payloadLook.get(d);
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
  function redrawLooks() {
    redrawOverlays();
    renderDeviceList();
    if (appMode === "murena" && app.activeStore && app.sealedSets && app.mainDrawnStyle && deviceStyle(app.activeStore) !== app.mainDrawnStyle) drawTraceSets(app.sealedSets);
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
  var ACTIVITY_COLORS = {
    walk: colorOf("walk"),
    run: colorOf("run"),
    bike: colorOf("bike"),
    vehicle: colorOf("vehicle"),
    rest: "#7a8794",
    parking: "#6a4c93"
  };

  // src/main.js
  setupTabs();
  setupViewTabs();
  async function boot() {
    if (window.electronStore) renderImportHistory();
    if (window.electronSecret) {
      try {
        const r = await window.electronSecret.get();
        if (r && r.available && r.value) {
          app.pairings = parseSavedPairing(r.value);
          assignStyles(app.pairings);
          app.paired = app.pairings[app.pairings.length - 1] || null;
        }
      } catch (e) {
      }
    }
    let connected = false;
    if (window.electronWebdav) {
      try {
        const r = await window.electronWebdav.get();
        if (r && r.value) {
          const c = JSON.parse(r.value);
          if (c && c.browser) connected = await reconnectBrowserAccount(c);
          else if (c && c.login && c.password) connected = await doDavConnect(c, { persist: false });
        }
      } catch (e) {
      }
    }
    updatePairHint();
    updateForgetBtn();
    if (!connected) await refreshScan();
  }
  boot();
})();
