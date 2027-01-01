/** The Leaflet map and what moves it: following the latest position, or the user. */
import { t } from './i18n/index.mjs';
import { createCameraState } from './camera.mjs';
import { app } from './state.mjs';
import { $ } from './page.mjs';

export const map = L.map('map', { zoomControl: false }).setView([48.8566, 2.3522], 5);
L.control.zoom({ zoomInTitle: t('ui_zoom_in'), zoomOutTitle: t('ui_zoom_out') }).addTo(map);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
}).addTo(map);

// ← → step through the trace points (the keydown handler of point-ui.mjs), so Leaflet's
// own keyboard panning must not fight it: it would animate the map away from the point.
map.keyboard.disable();

// When the user pans/zooms the map they take over: no more auto-recentering.
map.on('dragstart zoomstart', () => { app.followPosition = false; updateFollowBtn(); });
export function updateFollowBtn() {
  const b = $('followBtn');
  if (b) b.classList.toggle('on', app.followPosition);
}
export const camera = createCameraState(); // U9-5: fit the map once, never on a refresh
