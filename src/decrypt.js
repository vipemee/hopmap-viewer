/**
 * Decryption in the browser (no data ever leaves the page).
 *
 * keystore.sealed.viewer = "FNDMKEY1" || salt(16) || iv(12) || AES-256-GCM(envelope JSON)
 *   key = PBKDF2-HMAC-SHA256(passphrase, salt, 600,000 iterations, 32 bytes) — WebCrypto.
 *   (Same format as the app's SealedKey; the magic kept its historical value after the rename.)
 * Version 2 (docs/SEAL-V2.md) = "FNDMKEY2" || gen(8) || salt(16) || iv(12) || AES-256-GCM(envelope JSON, aad)
 *   key = HKDF-SHA256(passphrase, salt, "HopMap-seal-v2|" + id), aad = "FNDMKEY2" || gen || id, id = name + "|" + deviceId
 *   Which generation is acceptable is decided in src/seal-memory.mjs.
 * The passphrase is the one the phone handed over at pairing (base64url of 32 random bytes).
 * The decrypted envelope is the plaintext trace exported by the Android app:
 *   { v, kind: "hopmap-trace", exportedAt: "…", baseId?: "…", filtered: [...], raw?: [...] }
 *   (raw is absent since the phone build with F9-3: raw measurements stay on the phone)
 *   (older files: kind "findme-trace", and v1 with a single "features" list).
 */

import { resolveLabels, fileInfo } from './phases.mjs';
import { t } from './i18n/index.mjs';

const MAGIC = 'FNDMKEY1';
const MAGIC_V2 = 'FNDMKEY2';
const HKDF_INFO_V2 = 'HopMap-seal-v2|';
const PBKDF2_ITERATIONS = 600000;
const TRACE_KINDS = ['hopmap-trace', 'findme-trace']; // findme-trace: written by the app before its rename

function toU8(x) {
  return x instanceof Uint8Array ? x : new Uint8Array(x);
}

const utf8 = (text) => new TextEncoder().encode(text);

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

// CR-B6: an empty or truncated file is not "sealed for another pairing": say what it is.
function needLength(buf, min) {
  if (buf.length >= min) return;
  const e = new Error(t('err_seal_incomplete', { n: buf.length }));
  e.name = 'TruncatedSealError';
  throw e;
}

async function aesKey(passphrase, params) {
  const material = await crypto.subtle.importKey('raw', utf8(passphrase), params.name, false, ['deriveKey']);
  return crypto.subtle.deriveKey({ hash: 'SHA-256', ...params }, material, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
}

/**
 * Opens a sealed file of either version, chosen by the magic.
 * `where` = { name, deviceId }: the path of the file relative to the device folder, and the name of that folder (a
 * version 2 file opens only there). Returns { env, version, gen }: the parsed JSON, 1 or 2, and the generation (BigInt;
 * null in version 1).
 */
export async function openSeal(sealedBytes, passphrase, { name = '', deviceId = '' } = {}) {
  const buf = toU8(sealedBytes);
  needLength(buf, 8 + 16 + 12 + 16); // magic, salt, iv, AES-GCM tag
  const magic = new TextDecoder().decode(buf.slice(0, 8));
  if (magic !== MAGIC && magic !== MAGIC_V2) throw new Error(t('err_seal_format'));
  const version = magic === MAGIC_V2 ? 2 : 1;
  const at = version === 2 ? 16 : 8; // the salt: version 2 has the generation before it
  needLength(buf, at + 16 + 12 + 16);
  const salt = buf.slice(at, at + 16);
  const cipher = { name: 'AES-GCM', iv: buf.slice(at + 16, at + 28) };
  let gen = null, key;
  if (version === 2) {
    const id = utf8(name + '|' + deviceId);
    gen = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getBigUint64(8);
    cipher.additionalData = concat(buf.slice(0, 16), id);
    key = await aesKey(passphrase, { name: 'HKDF', salt, info: concat(utf8(HKDF_INFO_V2), id) });
  } else {
    key = await aesKey(passphrase, { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS });
  }
  let plain;
  try {
    plain = await crypto.subtle.decrypt(cipher, key, buf.slice(at + 28));
  } catch (e) {
    // AES-GCM tag mismatch: this file was sealed for another pairing (another desktop, an
    // older pairing, or the phone unpaired this desktop); in version 2 also for another file name or phone.
    throw new Error(t('err_other_pairing'));
  }
  try {
    return { env: JSON.parse(new TextDecoder().decode(plain)), version, gen };
  } catch (e) {
    throw new Error(t('err_old_format'));
  }
}

/** Decrypts a sealed file with the passphrase → parsed JSON envelope, whatever its generation. The app itself reads the
 *  files of a phone through src/seal-memory.mjs. */
export async function unsealKeystore(sealedBytes, passphrase, where) {
  return (await openSeal(sealedBytes, passphrase, where)).env;
}

/**
 * Returns BOTH histories from the decrypted envelope:
 *  - filtered: the displayed trace (PositionPolicy applied on the app side)
 *  - raw: every measured point, unfiltered (investigation)
 * v1 envelopes (single "features") are returned as both filtered and raw.
 */
export function traceSets(envelope) {
  if (!envelope || !TRACE_KINDS.includes(envelope.kind)) {
    throw new Error(t('err_unknown_kind', { kind: String(envelope && envelope.kind) }));
  }
  if (Array.isArray(envelope.filtered)) {
    // New phones (hopmap F9-3) no longer upload raw: raw = [] and noRaw tells the UI why it is empty.
    const hasRaw = Array.isArray(envelope.raw);
    // PHASES v1: the label group is carried forward inside this file now, before any merge (a file without phases_version stays as it is)
    return { filtered: resolveLabels(envelope.filtered, fileInfo(envelope)), raw: hasRaw ? envelope.raw : [], noRaw: !hasRaw };
  }
  if (Array.isArray(envelope.features)) {
    return { filtered: envelope.features, raw: envelope.features, noRaw: false };
  }
  throw new Error(t('err_no_trace'));
}
