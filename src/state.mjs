/** What several modules of the page read AND change. A variable that only one module changes stays in that module. */
export const app = {
  sealedSets: null, // {filtered, raw} decrypted from keystore.sealed.viewer
  sealedMeta: null, // decrypted envelope (exportedAt, device info for the title)
  /* Paired state: the viewer passphrase P (base64url) received from the phone, and the path of the
   * keystore.sealed.viewer it opens. Desktop: kept in the OS keychain; web version: memory only. */
  paired: null, // { passphrase, sealedPath } | null: the most recently paired phone
  /* One key per phone (several phones can share a Murena account): the pairing of a device folder is
   * found by the folder of its keystore.sealed.viewer. `paired` is the latest one (opens first). */
  pairings: [], // [{ passphrase, sealedPath, style, seen }] (seen: generations of the files opened, src/seal-memory.mjs)
  followPosition: true, // auto-recenter on the latest position (disabled if the user moves the map)
  scanData: null,
  activeStore: null, // folder of the selected device (HopMap/solo/<deviceId>)
  davConnected: false, // WebDAV session active (the ONLY data source — no local mirror)
  lastDavCreds: null, // creds of the current session, memory only (desktop: also OS keychain)
  /* V-I2: view per phone (whole trace, or only the last position), kept on this computer; V-I3 distance too. */
  viewPrefs: { modes: {}, parkingMergeM: 30 },
  stepMarker: null, // map marker of the point selected with ← →
  rawNavPts: [], // final (non-provisional) raw points — what ← → steps through in raw mode
  provGroups: new Map(), // final raw point ts -> [provisional fixes of the same acquisition cycle]
  rawIdxOf: new Map(), // rawPtsArr point -> its index in rawPtsArr (GeoJSON data-ridx)
  mainDrawnStyle: null, // the look the selected phone was last drawn with
  /** Accuracy circle of the point selected by click / ← → (trace mode). */
  selCircle: null,
  phaseLayer: null, // map layer isolating the points of the clicked phase
  activePhase: -1, // index of the isolated phase, -1 = none
  forcePoll: false, // the Refresh button asks for a status read right now
  lastNewsMs: 0, // when the active phone's trace was last uploaded
  currentFrog: null, // marker of the selected phone's current position (dimmed when it is not current)
};
