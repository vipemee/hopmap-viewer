import assert from 'assert';
import fs from 'fs';
import en from '../src/i18n/en.mjs';
import fr from '../src/i18n/fr.mjs';
import { t, setLocale, getLocale, registerLocale, pickLocale, availableLocales, useLanguages, dateLocale, english, num, int } from '../src/i18n/index.mjs';

// Placeholders and fallback
assert.strictEqual(t('pair.countdown', { time: '9:59' }), 'This code expires in 9:59');
assert.match(t('pair.err.sealTimeout', { minutes: 10 }), /within 10 minutes/);
assert.strictEqual(t('no.such.key'), 'no.such.key');
assert.strictEqual(t('pair.countdown'), 'This code expires in {time}'); // missing param left visible

assert.match(t('pair.err.clockAhead', { minutes: 11 }), /about 11 min ahead/);
assert.match(t('pair.err.clockBehind', { minutes: 3 }), /about 3 min behind/);

// A locale registers itself; missing keys fall back to English; unknown locales fall back to en
registerLocale('xx', { 'pair.countdown': 'XX {time}' });
assert.deepStrictEqual(availableLocales().sort(), ['en', 'fr', 'xx']);
assert.strictEqual(setLocale('xx'), 'xx');
assert.strictEqual(t('pair.countdown', { time: '1:00' }), 'XX 1:00');
assert.match(t('pair.err.unreadable'), /^Pairing failed/);
assert.strictEqual(setLocale('zz'), 'en');
assert.strictEqual(getLocale(), 'en');

// Locale negotiation
assert.strictEqual(pickLocale(['xx-YY', 'en-US']), 'xx');
assert.strictEqual(pickLocale(['de-DE']), 'en');
assert.strictEqual(pickLocale(undefined), 'en');

// French: chosen from the language list, with the region kept for dates.
assert.strictEqual(useLanguages(['fr-CH', 'en-US']), 'fr');
assert.strictEqual(dateLocale(), 'fr-CH');
assert.strictEqual(t('ui_cancel'), fr.ui_cancel);
assert.strictEqual(english('ui_cancel'), en.ui_cancel);
assert.strictEqual(num(1.25, 1), '1,3');
assert.strictEqual(int(8412), '8\u202f412');
assert.strictEqual(useLanguages(['en-GB', 'fr-FR']), 'en');
assert.strictEqual(dateLocale(), undefined);
assert.strictEqual(num(1.5), '1.5');
assert.strictEqual(int(8412), '8,412');

// The French catalogue has every key of the English one, no other, with the same placeholders.
const ph = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join();
for (const [k, v] of Object.entries(en)) assert.ok(typeof v === 'string' && v, 'empty message ' + k);
assert.deepStrictEqual(Object.keys(en).filter((k) => !(k in fr)), [], 'keys missing in French');
assert.deepStrictEqual(Object.keys(fr).filter((k) => !(k in en)), [], 'French keys unknown in English');
for (const [k, v] of Object.entries(fr)) {
  assert.ok(typeof v === 'string' && v, 'empty French message ' + k);
  assert.strictEqual(ph(v), ph(en[k]), 'placeholders of ' + k);
  assert.strictEqual(/^\s*/.exec(v)[0] + '|' + /\s*$/.exec(v)[0], /^\s*/.exec(en[k])[0] + '|' + /\s*$/.exec(en[k])[0], 'leading / trailing space of ' + k);
}

// Every key the sources name literally exists.
const root = new URL('../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8');
const sources = ['electron/main.cjs', ...fs.readdirSync(new URL('src/', root)).filter((f) => /\.(m?js)$/.test(f)).map((f) => 'src/' + f)];
for (const f of sources) {
  for (const m of read(f).matchAll(/(?<![\w.])(?:t|tx|english)\('([\w.]+)'(?=[,)])/g)) assert.ok(m[1] in en, f + ': unknown key ' + m[1]);
}
for (const m of read('public/index.html').matchAll(/data-i18n(?:-html|-title|-aria|-placeholder)?="([^"]*)"/g)) assert.ok(m[1] in en, 'index.html: unknown key ' + m[1]);
console.log('i18n test OK');
