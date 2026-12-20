# Device name: what the viewer reads (V-I1b, DN3)

Status: the hopmap agent answered this proposal with a contract (branch `device-name` in hopmap, phone build dev14, not merged when this was written; the authoritative text is hopmap `docs/UPLOAD-LAYOUT.md` section 5 "DEVICE NAME" and `docs/STATUS-REPORT.md` section 2). This file only records what the viewer does with it.

Why it was needed: before dev14 the phone wrote NO name into the viewer copy or the status (manufacturer and model were only in the diagnostic backup export), so the viewer had nothing to show but the folder id.

Field `deviceName`: optional string, at most 40 characters, omitted when empty; default "Maker Model" from `Build`, or the owner's name from the phone's Settings. Written in the base envelope of `keystore.sealed.viewer` (also the EMPTY base after "Delete all my trace"), in every `viewer-delta` file, and in `status.sealed`.

Viewer rule (`src/device-name.mjs`): the name of a phone is, in this order:
1. the name the owner gave in the viewer (stored locally per folder; an explicit choice always wins);
2. `deviceName` of the newest file read: the status (highest `seq`), else the newest delta (by `seq`, else `exportedAt`), else the base;
3. the older `device {manufacturer, model}` blocks (never written by a phone, kept for tolerance);
4. the name remembered from an earlier session;
5. "Phone (id ab12)", never the folder path. Old files without the field keep being read.
