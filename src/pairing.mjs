/**
 * Desktop ↔ phone pairing, protocol v2, viewer side.
 * Spec: HopMap repo, docs/PAIRING-V2.md (the phone implementation, Pairing.kt, is the contract).
 *
 *   1. The viewer makes an ephemeral X25519 key `vk`, a 128-bit secret `s`, a 16-byte id and an
 *      expiry, and shows them in a QR code. The QR goes to the phone camera only: the WebDAV
 *      server never sees `vk` or `s`.
 *   2. The phone answers with HopMap/pairing/<id>.resp.json = { v: 2, pk, nonce, ct, createdAt },
 *      where ct = AES-256-GCM(K_enc, P, aad = transcript hash) and P is the fresh viewer passphrase.
 *   3. Both screens show the same 6-digit SAS. The phone seals keystore.sealed.viewer with P only
 *      after the user confirmed the codes match.
 *
 * The protocol itself is in the shared library pond-desktop. Here: its errors in the words of the
 * viewer, in its languages. Nothing logs or stores anything: the caller must keep the session in
 * memory only and drop it when pairing ends.
 */
import * as protocol from 'pond-desktop/hopmap-pairing';
import * as curve from 'pond-desktop/x25519';
import { t } from './i18n/index.mjs';

export { newSession, wipeSession, responsePath, transcriptHash, deriveKeys, sasOf, passphraseOf, VIEWER_SEALED_NAME } from 'pond-desktop/hopmap-pairing';
export { x25519Public } from 'pond-desktop/x25519';
export { hex, unhex, b64 } from 'pond-desktop/bytes';

const CODES = ['version', 'malformed', 'mismatch', 'badKey', 'lowOrder'];

/** The same function, whose errors say what the viewer shows. */
const inWords = (fn) => async (...args) => {
  try {
    return await fn(...args);
  } catch (e) {
    throw CODES.includes(e.code) ? new Error(t('pair.err.' + e.code)) : e;
  }
};

/** Shared secret (32 bytes) of two raw keys. A low-order key of the other side is refused. */
export const x25519 = inWords(curve.x25519);

/** Opens the phone's response: { p, sas, passphrase }. After an error the caller never retries with another file. */
export const openResponse = inWords(protocol.openResponse);
