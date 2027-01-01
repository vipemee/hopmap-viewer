/**
 * Text into markup. Every value of a trace, an imported file, the server or the user goes through escHtml
 * before it is part of an innerHTML string, a Leaflet popup or a Leaflet tooltip: Leaflet writes a text given
 * to bindTooltip / bindPopup / setContent as HTML (CR-S2).
 */
export function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
