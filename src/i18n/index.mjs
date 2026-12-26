/**
 * Tiny i18n loader. English is the reference and the fallback; French (src/i18n/fr.mjs) is selected when
 * the computer / browser language is French. No setting. Used by the renderer and by the Electron main
 * process (dialog, menu). Nothing here touches the wire format, files or the pairing contract: it only picks UI text.
 */
import en from './en.mjs';
import fr from './fr.mjs';

const catalogues = { en, fr };
let current = 'en';
let dateTag; // BCP-47 tag used for dates and times; undefined = the system default (as before, in English)

/** Adds (or replaces) a catalogue, e.g. registerLocale('de', de). */
export function registerLocale(lang, messages) {
  catalogues[lang] = messages;
}

export function availableLocales() {
  return Object.keys(catalogues);
}

const langOf = (tag) => String(tag).toLowerCase().split(/[-_]/)[0];

/** Best supported locale for a BCP-47 list such as navigator.languages; 'en' when none matches. */
export function pickLocale(requested) {
  for (const tag of [].concat(requested || [])) {
    const lang = langOf(tag);
    if (catalogues[lang]) return lang;
  }
  return 'en';
}

export function setLocale(lang) {
  current = catalogues[lang] ? lang : 'en';
  dateTag = current === 'en' ? undefined : current === 'fr' ? 'fr-FR' : current;
  return current;
}

/** setLocale from a language list, keeping the region of the chosen language for dates (fr-CH, fr-CA...). */
export function useLanguages(requested) {
  const list = [].concat(requested || []);
  setLocale(pickLocale(list));
  if (current !== 'en') dateTag = list.find((tag) => langOf(tag) === current) || dateTag;
  return current;
}

export function getLocale() {
  return current;
}

/** Locale argument for toLocaleString / toLocaleTimeString. */
export function dateLocale() {
  return dateTag;
}

const fill = (msg, params) => String(msg).replace(/\{(\w+)\}/g, (m, name) => (params && name in params ? String(params[name]) : m));

/** Message for `key` with {name} placeholders filled; falls back to English, then to the key. */
export function t(key, params) {
  return fill((catalogues[current] && catalogues[current][key]) ?? en[key] ?? key, params);
}

/** The English text whatever the locale: for what is written into exported files and their names. */
export function english(key, params) {
  return fill(en[key] ?? key, params);
}

/** A number (or an already formatted number text) with the decimal mark of the language ("1.2" / "1,2"). */
export function num(x, digits) {
  const s = digits === undefined ? String(x) : Number(x).toFixed(digits);
  return current === 'fr' ? s.replace('.', ',') : s;
}

/** A whole number with thousands separators: "8,412" / "8 412" (narrow no-break space). */
export function int(n) {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, current === 'fr' ? '\u202f' : ',');
}

/**
 * Fills the static HTML: data-i18n="key" = textContent, data-i18n-html = markup (catalogue text only, never
 * data), data-i18n-title / -aria / -placeholder = that attribute.
 */
export function applyStatic(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  root.querySelectorAll('[data-i18n-html]').forEach((el) => { el.innerHTML = t(el.dataset.i18nHtml); });
  root.querySelectorAll('[data-i18n-title]').forEach((el) => { el.title = t(el.dataset.i18nTitle); });
  root.querySelectorAll('[data-i18n-aria]').forEach((el) => { el.setAttribute('aria-label', t(el.dataset.i18nAria)); });
  root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => { el.placeholder = t(el.dataset.i18nPlaceholder); });
}
