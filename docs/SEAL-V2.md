# Seal version 2 for the files shared with the paired desktop viewer (shared contract)

Status: SPEC v1, 2026-12-31 (CR-X3, CR-I2, CR-S3). The same text is in both repositories: change both or none.
Applies to the files of `HopMap/solo/<deviceId>/` sealed with the viewer passphrase: `keystore.sealed.viewer`,
`viewer-delta/*.sealed`, `days/*.sealed`, `parking.sealed`, `viewer-unpaired.sealed`.
Not concerned: `watch.req` and `status.sealed` (own seal, `WATCH-REQUEST.md`), `pos.bin` and `hist/` (MLS).
The JSON inside the files does not change.

## 1. Why
- Version 1 derives its key with 600,000 PBKDF2 iterations. The passphrase is already 256 random bits, so this only costs time and battery.
- Version 1 does not say which file it is. The server could serve a file under another name, or an older copy, unnoticed.

## 2. Format
```
name = path relative to the device folder, "/" separators   (keystore.sealed.viewer, days/2026-12.sealed)
id   = UTF-8(name + "|" + deviceId)                          (deviceId = folder name, 32 hex characters)
gen  = generation, unsigned 64-bit big-endian (section 3)
key  = HKDF-SHA256(ikm = UTF-8(passphrase), salt = salt, info = UTF-8("HopMap-seal-v2|") || id, 32 bytes)
aad  = "FNDMKEY2" || gen || id
file = "FNDMKEY2" (8) || gen (8) || salt (16) || iv (12) || AES-256-GCM(key, iv, plaintext, aad) (ciphertext || tag 16)
```
`salt` and `iv` are random for every file written. `gen` is readable by the server, which already knows the upload time.
The phone MUST use version 2 only with the 43-character random passphrase of pairing v2, never with a typed one.

## 3. Generation (an older copy is refused)
Binding the name is not enough: an old base has the same name as the new one.
- Phone: one counter per pairing, `gen = max(last gen + 1, now in ms)`, stored BEFORE the upload. A failed upload leaves a gap: harmless.
- Viewer: for each (pairing, name) it remembers the highest `gen` of a file that OPENED. A file that opens with a lower
  `gen` is refused: the last good content stays on screen, with a plain message that the server returned an older copy.
  An equal `gen` is the same file. Never store a `gen` from a file that did not open.
- The memory lives as long as the stored passphrase (same store, removed by "Forget"). Without stored passphrase (web version) it lasts for the session.
- Once a name was opened in version 2, version 1 is refused for that name and pairing.
- Not detected: a server that serves nothing new, or hides deltas. The age shown on screen remains the sign of that.

## 4. Rollout: the viewer first, without a setting to find
1. The viewer reads both versions, chosen by the magic.
2. The viewer declares it: field `"seal": 2` (integer, highest version it reads) in the plaintext of `watch.req`, which only the holder of the passphrase can write.
3. The phone writes version 1 until a valid request of the CURRENT pairing declares `seal >= 2`. It then remembers "version 2" for
   this pairing and never goes back; a new pairing starts again at version 1. A declaration counts even if the watch itself is refused by the hourly budget.
4. At the switch the phone writes a new base (new `baseId`) and writes `days/` and `parking.sealed` again if they are uploaded.
A viewer older than this document says "unknown format" on version 2 files: update the viewer. Both sides show no error for a file of a mixed period.

## 5. Test vectors
passphrase `4OHi4-Tl5ufo6err7O3u7_Dx8vP09fb3-Pn6-_z9_v8`, deviceId `00112233445566778899aabbccddeeff`,
salt `000102030405060708090a0b0c0d0e0f`, iv `a0a1a2a3a4a5a6a7a8a9aaab`.

- name `keystore.sealed.viewer`, gen 1798700000000, plaintext `{"v":2,"kind":"hopmap-trace","filtered":[]}`
  - key `16fb3e159493fcb72a9aed5e6e2f86a5230b945872c335396525363ec83c3c11`
  - file `464e444d4b455932000001a2cadfe300000102030405060708090a0b0c0d0e0fa0a1a2a3a4a5a6a7a8a9aaabef36cb54ae12fa2f1d3313f35ecf3662234ef2d9a912165fd5f25530972f4f6305c40ab2ed7fc488b15381efbcd3a8ef80f449f532c4ba6f4f5d4d`
- name `days/2026-12.sealed`, gen 1798700000001, plaintext `{"v":1}`
  - key `fd2f3bfbcf956c9a4c629c05d65595e3d15299618124ff2249f29c85698aa321`
  - file `464e444d4b455932000001a2cadfe301000102030405060708090a0b0c0d0e0fa0a1a2a3a4a5a6a7a8a9aaab225804619af8f55fe4f9554692e7c8abc0e938556b8a6a`
