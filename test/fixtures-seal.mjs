// The phone side of docs/SEAL-V2.md, written from the text with Node's own crypto (not with the viewer's code).
import crypto from 'crypto';

export function sealV2(text, { passphrase, deviceId, name, gen, salt = crypto.randomBytes(16), iv = crypto.randomBytes(12) }) {
  const id = Buffer.from(name + '|' + deviceId, 'utf8');
  const g = Buffer.alloc(8);
  g.writeBigUInt64BE(BigInt(gen));
  const magic = Buffer.from('FNDMKEY2', 'ascii');
  const key = Buffer.from(crypto.hkdfSync('sha256', Buffer.from(passphrase, 'utf8'), salt, Buffer.concat([Buffer.from('HopMap-seal-v2|', 'utf8'), id]), 32));
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.concat([magic, g, id]));
  const ct = Buffer.concat([c.update(Buffer.from(text, 'utf8')), c.final(), c.getAuthTag()]);
  return { key, file: Buffer.concat([magic, g, salt, iv, ct]) };
}

export function sealV1(text, passphrase) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', crypto.pbkdf2Sync(passphrase, salt, 600000, 32, 'sha256'), iv);
  return Buffer.concat([Buffer.from('FNDMKEY1', 'ascii'), salt, iv, c.update(Buffer.from(text, 'utf8')), c.final(), c.getAuthTag()]);
}
