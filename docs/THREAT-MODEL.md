# Threat model: HopMap Viewer

What the viewer protects, against whom, and where the limits are.

## Assets

- The phone's location trace (plaintext only inside the viewer's renderer, in memory).
- The last position, name and status of each member of the phone's group, when the phone sends them (`group.sealed`): other
  people's data, in the renderer's memory only.
- The pairing key `P` (32 random bytes, base64url) that opens `keystore.sealed.viewer`.
- The Murena WebDAV login (e-mail + app password).

## Who sees what

| Party | Sees | Does not see |
|---|---|---|
| Murena / Nextcloud server | Ciphertext (`pos/`, `hist/`, `keystore.sealed.viewer`, `group.sealed`), file names, sizes, mtimes, your IP | Any position, `P` |
| Network observer | TLS to Murena; tile requests to `tile.openstreetmap.org` (tile coordinates, so roughly the area you look at) | Trace content |
| OpenStreetMap | Which map tiles you load | Your trace points |
| Local viewer server (`server.js`, 127.0.0.1) | WebDAV login (memory only) and ciphertext it proxies | `P`, plaintext: decryption happens in the renderer |
| Another local process (same OS account) | Can read the process memory, the browser history (web version link) and use the keychain as the user (not defended). Cannot call the desktop app's local API without the IPC-delivered token | |
| Another local user (other OS account) | That a viewer listens on a loopback port. Without the per-launch token every `/api/*` call is refused (403), in the desktop app and in the web version (the token is never in the served page) | The token, the WebDAV login, any file of the account |
| A web page in the user's browser | Only what the loopback API accepts (see below) | |

## Controls

- **Loopback only**: the server binds to 127.0.0.1.
- **API guard**: every `/api/*` call needs the `X-HopMap-Client` header, a loopback `Host`/`Origin` and the
  per-launch random `X-HopMap-Token`. The first two stop DNS rebinding and cross-site requests. The token
  stops other local users and processes that merely connect to the port: it is never in the served HTML.
  In the desktop app it reaches the window over IPC (preload). In the web version (`npm start`) the server
  prints a link `http://127.0.0.1:<port>/#k=<token>`: the fragment is never sent over HTTP, and only the
  user who started the server sees the terminal and the browser that opens it. (Until 2026-12-18 the web
  version wrote the token into the page, so another OS user could read it from the port: CR-S1.)
- **Path confinement**: whatever the page asks, the proxy reads only under `HopMap/` of the account and
  writes only `HopMap/solo/<device>/watch.req` (PUT, DELETE) and `HopMap/pairing/<id>.resp.json` (DELETE).
  Paths are checked segment by segment: no `.` / `..`, empty segment, backslash, `%` (double encoding) or
  control character (`davPath` in `server.js`), and the WebDAV client asks the same rules again before each
  request (`davPolicy`; it may also make the missing folders of `watch.req`). Even with the token, the local API cannot reach the rest
  of the Murena account.
- **CSP**: scripts from this origin only; images from this origin, `data:` and `tile.openstreetmap.org`;
  `connect-src 'self'`; no framing, no forms.
- **Electron**: sandboxed renderer, `will-navigate` and `window.open` go to the system browser,
  IPC handlers check the sender, permissions denied (`pond-desktop/shell`), imports only through the native picker or the
  recorded history. A page that anything else would open gets no permission, no window and no way out of the app either.
- **Built program**: its Electron fuses are set (`electronFuses` in package.json, checked by `npm run test:built`): it does not run as Node
  (`ELECTRON_RUN_AS_NODE`), ignores `NODE_OPTIONS` and `--inspect`, loads `app.asar` only, and on Windows refuses to start when that file
  was changed. This stops the easy ways to use the signed-in program for something else; it is no defence against malware that runs as the user.
- **Storage**: `P` and the WebDAV login live in the OS keychain on the desktop app (`safeStorage`).
  On Linux without a keyring (`basic_text` backend) they are kept in memory only. The web version
  never persists them.
- **Older or swapped copies** (seal version 2, `docs/SEAL-V2.md`): a file opens only under its own name and in the folder
  of its phone. The viewer remembers the highest generation it opened for each file and refuses an older one, and
  version 1 after version 2: the last good content stays, with a message. A refused unpair marker never forgets a phone.
  This memory is a part of the saved pairing: same encrypted file as `P`, removed with it (by hand or when the phone
  unpairs). The web version keeps it for the session only.
- **The group** (hopmap `docs/VIEWER-GROUP.md`): the viewer is not a member of the group, holds no group key and never asks for
  anything in the group's folder. The paired phone writes the current positions that its own map shows into `group.sealed`, sealed
  for this viewer. Only seal version 2 is accepted for this name, so an older copy is refused from the second file on. Nothing about
  members is written to disk (no cache, no name, not even which eye is closed; only the generation number of the file is kept with `P`)
  or exported. Forget this phone, an unpair marker, Forget saved account and Disconnect drop it from memory at once. Names are shown as text.
- **No telemetry**: nothing is sent anywhere on its own; no Google services.

## Known limits

- **`P` in memory**: JavaScript strings cannot be zeroed. `P` lives in the renderer for the whole
  session (it is needed to re-open the sealed copy when the phone re-seals). Malware running as the
  same OS user can read process memory or use the keychain as the user; the viewer does not defend
  against that.
- **Trace in memory and DOM**: decrypted points are held in the renderer and shown in the page.
  "Download GeoJSON" writes plaintext to disk on purpose.
- **Metadata**: the server learns when the phone re-seals and how large the trace is (the generation in version 2 is
  readable: it is about the time of the upload, which the server knows).
- **What the generations do not show**: a server that serves nothing new, or hides files; the age on screen is the only
  sign. A version 1 file (written before the phone knew that this viewer reads version 2) carries neither its name nor a
  generation. After "Forget", or in a new session of the web version, the first copy opened is trusted.
- **Old copies**: Nextcloud versions/trash may keep earlier `keystore.sealed.viewer` files; an old copy
  stays decryptable with the key it was sealed for. Unpairing on the phone does not erase them.
- **A second screen for the members' positions**: with the group switched on in the phone, this computer shows where the members
  were last, to anyone who can use the viewer with the owner's session. They are not asked: they already share with this person. The
  member who stops sharing disappears when the phone has written its next file; until then the last position stays, with its age (with two paired phones in the group, the file written last decides). A
  server that hides the new file, or a phone that is off, delays this.
- **Older versions of the group file**: Nextcloud may keep earlier versions of `group.sealed`. Someone who has both the server and the
  passphrase `P` could read past positions of the members from them, although the viewer itself shows no history. Unpairing changes `P`
  for the future; it does not erase these versions, and they stay readable with the old `P`.
- **Stale copy**: the viewer shows the phone's last sealed snapshot, not a live feed; the status line
  warns when it is more than 6 hours old.
- **Sign-in through the browser** (desktop app, Nextcloud Login Flow v2, `electron/sign-in.cjs`): the user signs in on the server's own
  page in the system's browser; HTTPS only. The app password that comes back stays in the main process and the keychain, never in the page,
  and is written to no log. It is taken back on the server when the user cancels, disconnects, forgets the account or signs in otherwise. Without
  a network it cannot be: the account is forgotten here and the user is told to delete the password in the account's settings. After a cancel, a
  late answer is waited for 5 minutes; if the program is closed before, a password agreed to later is unused but stays on the account.
  A password typed by hand is the user's own: never revoked by the viewer.
- **WebDAV password**: an app password gives full access to the Murena account's files. The viewer's proxy only
  uses it for `HopMap/` (see Path confinement), but the password itself is not scoped: use a dedicated one.
