/** What several modules of the page read AND change. A variable that only one module changes stays in that module. */
export const app = {
  followPosition: true, // auto-recenter on the latest position (disabled if the user moves the map)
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
  currentFrog: null, // marker of the selected phone's current position (dimmed when it is not current)
};
