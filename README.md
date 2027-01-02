# HopMap Viewer

**Local and open source** desktop viewer for the trace recorded by the **HopMap** Android app
([`vipemee/hopmap`](https://github.com/vipemee/hopmap), formerly FindMe). The phone publishes
its trace, end-to-end encrypted, to the user's own Murena workspace; this viewer reads it over
WebDAV and decrypts it **on your computer only**.

Released as an **Electron desktop app** on this repository's
[Releases](https://github.com/vipemee/hopmap-viewer/releases) page (Windows and Linux),
so no Node.js install is needed on the user's machine. The same UI also runs as a local web page.

## Install

Open the [Releases page](https://github.com/vipemee/hopmap-viewer/releases) and take the newest
version. Versions are currently marked **Pre-release**. Under **Assets**, download one file:

| Your computer | File to download |
|---|---|
| Windows (64-bit, x64) | `HopMap-Viewer-<version>-win-x64.exe` |
| Linux (64-bit, x86_64) | `HopMap-Viewer-<version>-linux-x86_64.AppImage` |

You do not need the other files (`.blockmap`, `.yml`, "Source code"). There is no macOS build.

- **Windows:** run the `.exe`. It is **not code-signed**, so Windows SmartScreen may warn that it
  protected your PC. If you downloaded it from the page above and want to continue, choose
  **More info**, then **Run anyway**.
- **Linux:** make the file executable, then run it:

  ```bash
  chmod +x HopMap-Viewer-*-linux-x86_64.AppImage
  ./HopMap-Viewer-*-linux-x86_64.AppImage
  ```

The viewer does not update itself: to update, download the newer file from the same page.
Then [pair it with your phone](#usage) (you need a Murena account).

- Server: plain Node.js, with one dependency, the shared library [pond-desktop](#shared-library); it listens on `127.0.0.1` only (embedded in-process by the
  Electron shell, on a random free port). It proxies WebDAV calls to your Murena account and
  decrypts nothing. Its local API refuses other hosts and cross-site requests.
- Map: [Leaflet](https://leafletjs.com) + [OpenStreetMap](https://www.openstreetmap.org) tiles.
  The only network traffic is OSM tiles and the WebDAV calls to your own Murena account.
- Decryption: 100% in the window (WebCrypto). No Google services, no analytics, no tracker.
- License: AGPL-3.0-only (see `LICENSE`).
- **No HopMap server**: neither the app nor this viewer talks to a HopMap service. Everything goes
  through *your own* Murena workspace (WebDAV), which only ever stores ciphertext. See
  [`docs/THREAT-MODEL.md`](docs/THREAT-MODEL.md) for who can see what, and
  [`docs/ADR-0001-sealed-copy.md`](docs/ADR-0001-sealed-copy.md) for why the viewer reads a sealed
  copy instead of joining the phone's encrypted group.

## Run: desktop (Electron)

```bash
npm install
npm run electron   # builds the bundle, then opens the desktop window
```

## Run: web version

```bash
npm install
npm run build      # browser bundle (public/bundle.js)
npm start          # prints http://127.0.0.1:8787/#k=<key>   (HOPMAP_PORT=8080 to change the port)
```

The web version is meant for developers (the local Windows launcher only starts the desktop app).
Open the link that `npm start` prints: the part after `#k=` is a random key of this launch, required by the
local API and never written into the page, so another user of the same computer cannot use your Murena session.
A new key is made at every start; the plain `http://127.0.0.1:8787/` opens the page but cannot connect.

The web version keeps everything in memory: reloading the page means pairing again.

## Usage

1. Click **🔗 Pair this desktop with my phone**.
2. Sign in to Murena **with the browser**: your browser opens Murena's own page, and the viewer gets an app password of
   its own, named "HopMap Viewer" in your account's settings. Or type your Murena e-mail and an **app password** that you
   made yourself (Murena → Settings → Security); this is the only way in the web version.
3. A QR code appears. On the phone, open the HopMap menu → **Associated device** → **Pair a desktop app…**
   (in French: **Appareil associé** → **Associer une visionneuse de bureau…**), scan the code with this
   scanner (not the camera app), then confirm with **Pair**. Pairing needs Android 13 or newer.
4. Both screens show the same 6-digit code. If they match, tap **Matches** on the phone.
   The phone then seals its trace for this desktop (`HopMap/solo/<device>/keystore.sealed.viewer`)
   and the viewer opens it.
5. The desktop app keeps the key and the Murena login in the OS keychain (Electron `safeStorage`),
   so the trace opens again at the next launch. **⚙ Advanced → Forget saved account** removes both.

<p>
<img src="docs/screenshots/pairing-1-qr.png" alt="Step 3: scan the QR code with the phone" width="32%">
<img src="docs/screenshots/pairing-2-codes.png" alt="Step 4: compare the 6-digit codes" width="32%">
<img src="docs/screenshots/pairing-3-done.png" alt="Paired" width="32%">
</p>

*The pairing steps: QR code, code comparison, done (demo session; the QR code shown is a throwaway test one).*

The phone re-seals the desktop copy periodically, so the
viewer shows the trace **as of** that time, not live positions.

![First run: the pairing call to action on the map](docs/screenshots/first-run.png)

**Several phones.** Pair each phone the same way (**Pair another phone**). The **Phones** list in the
left panel shows them all, each with its own animal and colour (frog, toad, tadpole, tree frog) on the
map. The eye shows or hides a phone; clicking a phone selects it for details, ← → stepping and phases. **⚙ Advanced → Forget this phone** removes the key of the selected phone only.

![Two phones on the map, each with its own animal](docs/screenshots/two-phones.png)

**The group.** The phone can send the viewer the group shown on its map, when you switch that on in the app (the app does not
offer it yet). Each member then appears on the map at their **last position**, on a white disc with the name below, and in the
**Group** section of the right panel: the eye hides a member until the program is closed, a click centres the map. The popup tells how old
the position is. There is no history of other people, and nothing about them is saved on the computer or put in an export. It does mean
that this computer becomes a **second screen that shows the members' positions**: what they share with you on your phone is then also
visible to whoever uses the viewer with your account. The viewer is not a member of the group: it reads one more file sealed for it by your phone.

**Phases and activities come from the phone.** The app decides what you were doing (walk, run, bike,
vehicle, rest, parking) and where a phase starts and ends; the viewer only reads it (hopmap `docs/PHASES.md`). The
**Phases** tab lists the phases the phone sent, with its activity, confidence and "refined" mark; the distance and
moving time of a phase appear when day summaries are switched on in the app. **Colour hops by activity** uses the phone's
label of each point. A trace recorded by an older phone version has no such labels: it is drawn plainly, with one line
saying so, and the viewer does not work phases out by itself. The viewer also does not judge the phone's labels, decide
what a stay is, or find holes by speed: the line is cut only where the phone flagged a hole.

*Screenshots use made-up demo data. Map © OpenStreetMap contributors.*

**Import backup** (left panel): load a `hopmap-backup-*.json` export from the app (or
`findme-backup-*.json` from the old FindMe app) to analyse its logs and events, or a plaintext
GeoJSON trace. Imports are read locally and never uploaded.

## Pairing (protocol v2)

Specification: `docs/PAIRING-V2.md` in the HopMap repository. In short:

- The QR code carries an ephemeral X25519 key of the viewer, a 128-bit secret and an expiry. It
  goes from your screen to the phone camera, so the Murena server never sees it.
- The phone answers in `HopMap/pairing/<id>.resp.json` with a fresh 32-byte viewer passphrase `P`,
  encrypted with AES-256-GCM under keys derived (HKDF-SHA256) from X25519 + the QR secret, bound to
  the whole exchange.
- Both screens show a short code derived from the same keys; the phone shares nothing until you
  confirm they match. This stops a server, or another phone that scanned your QR, from taking part.
- Implementation: `pond-desktop/hopmap-pairing` (X25519 through native WebCrypto); `src/pairing.mjs` puts its errors in words.

## Sealed trace format (`keystore.sealed.viewer`)

```
"FNDMKEY1" (8 bytes) || salt (16) || iv (12) || ciphertext AES-256-GCM
key   = PBKDF2-HMAC-SHA256(passphrase, salt, 600,000 iterations, 32 bytes)
        passphrase = base64url(P) without padding (43 characters)
plain = JSON { v: 2, kind: "hopmap-trace", exportedAt: "…", filtered: [Feature…], raw: [Feature…] }
```

This is version 1. Version 2 (magic `FNDMKEY2`) uses HKDF, binds the file to its name and phone, and carries a
generation, so that an older copy is refused: see [docs/SEAL-V2.md](docs/SEAL-V2.md). The viewer reads both.

Files written by the old FindMe app (`kind: "findme-trace"`) are still accepted. The Android side is
`mls/SealedKey.kt` and `sync/SoloSync.kt` in the HopMap repository.

## Shared library

[pond-desktop](https://github.com/vipemee/pond-desktop) holds what the desktop programs of the Pond apps share.
The viewer takes from it, at the commit named in `package.json`: the WebDAV client with its path policy, the secure
window, the IPC guard, the single instance, the keychain files, pairing v2 with X25519, the QR code and the
one-at-a-time helpers. npm fetches it by HTTPS (also where `package-lock.json` shows `git+ssh://`); the installers contain it.

Kept in the viewer, because the library does it otherwise: the WebDAV request itself (its errors say why the server
could not be reached), the reading of a folder listing, the sign-in check and the raw `ETag` (all in `server.js`),
and the translated pairing errors.

## Tests

```bash
npm run test:unit   # all unit tests, including the local HTTP API against a fake WebDAV server (starts its own servers); Node >= 20
npm run test:e2e    # the real Electron app against a fake WebDAV server: whole pairing + relaunch, then files saved by an earlier version
```

Supported way to run them: **Node 22.12 or newer** (what CI uses; Electron 45's installer also needs it).
If your system Node is older, run a test with Electron's own Node, which needs no separate install:
`ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron test/pairing-v2.test.mjs`
(Windows: `electron.exe`). CI (`.github/workflows/ci.yml`) builds the bundle and fails if the committed
`public/bundle.js` differs (so every commit that changes `src/` or the public page carries the rebuilt bundle: run `npm run build` before committing), runs `test:unit`, `npm audit --omit=dev`, and `test:e2e` on Windows.

## Release builds

```bash
npm run dist           # installer for the current OS in release/
npm run dist:publish   # same + upload as a draft GitHub Release (needs GH_TOKEN)
```

Assets are named `HopMap-Viewer-<version>-<os>-<arch>.<ext>`. Pushing a tag such as `v0.1.0` runs
`.github/workflows/release.yml`, which builds the Windows installer and a Linux AppImage and attaches
them to a **draft** GitHub Release for review (a draft with an empty description gets a short install
note). CI makes no macOS build. **No auto-update**: the app makes no network call of its
own, so new versions are downloaded by hand from the Releases page.

## Known limitations

- Only the phone's own trace is shown. The `pos/` and `hist/` blobs stay MLS-encrypted
  (the phone's keys never leave it); the viewer reads the copy the phone seals for it.
- After the phone switched from FindMe to HopMap, pair again: the old app's copy was sealed by
  the old app, in the old `FindMe/` folder.
