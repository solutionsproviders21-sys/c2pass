import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export function sha256(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

export function randomToken(bytes = 32) {
  return randomBytes(bytes).toString('base64url');
}

export interface Sealed {
  ciphertext: string;
  iv: string;
  tag: string;
  keyId: string;
}

/**
 * AES-256-GCM envelope used for the candidate vault and TOTP secrets. Every sealed value records the id of its key
 * (`kms_key_id`, cahier des charges §5.1), so the key can be rotated: the new key seals, the previous ones still open
 * what they sealed until `rekey` has moved it to the new key.
 */
export class Cipher {
  private readonly key: Buffer;
  private readonly previous = new Map<string, Buffer>();

  constructor(base64Key: string, readonly keyId: string, previousKeys: Record<string, string> = {}) {
    this.key = toKey(base64Key);
    for (const [id, k] of Object.entries(previousKeys)) if (id !== keyId) this.previous.set(id, toKey(k));
  }

  seal(plaintext: string, aad = ''): Sealed {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(aad));
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return { ciphertext: ciphertext.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), keyId: this.keyId };
  }

  /** Values sealed before key ids were recorded (no keyId) belong to the current key. */
  open(sealed: Omit<Sealed, 'keyId'> & { keyId?: string | null }, aad = ''): string {
    const key = !sealed.keyId || sealed.keyId === this.keyId ? this.key : this.previous.get(sealed.keyId);
    if (!key) throw new Error(`Unknown vault key "${sealed.keyId}": add it to VAULT_PREVIOUS_KEYS`);
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'));
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, 'base64')), decipher.final()]).toString('utf8');
  }

  /** Sealed with an older key: to be re-sealed with the current one. */
  isStale(keyId: string | null | undefined) {
    return !!keyId && keyId !== this.keyId;
  }

  /** Re-seals a value under the current key. */
  rekey(sealed: Sealed, aad = ''): Sealed {
    return this.seal(this.open(sealed, aad), aad);
  }
}

function toKey(base64Key: string) {
  const key = Buffer.from(base64Key, 'base64');
  if (key.length !== 32) throw new Error('Cipher key must be 32 bytes');
  return key;
}

/** VAULT_PREVIOUS_KEYS: "id:base64key,id2:base64key". */
export function parseKeyList(value: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of (value ?? '').split(',').map((v) => v.trim()).filter(Boolean)) {
    const i = item.indexOf(':');
    if (i <= 0) throw new Error('VAULT_PREVIOUS_KEYS: expected "id:base64key" items separated by commas');
    out[item.slice(0, i)] = item.slice(i + 1);
  }
  return out;
}

// ---- TOTP (RFC 6238, SHA-1, 6 digits, 30 s) — compatible with Google Authenticator, Authy, 1Password ----

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.replace(/=+$/, '').toUpperCase().replace(/\s/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error('Invalid base32');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function newTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function totpCode(secret: string, time = Date.now(), step = 30): string {
  const counter = Math.floor(time / 1000 / step);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const bin = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(bin % 1_000_000).padStart(6, '0');
}

/** Accepts the current code and one step of clock drift either way. */
export function verifyTotp(secret: string, code: string, time = Date.now()): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  return [-1, 0, 1].some((d) => {
    const expected = Buffer.from(totpCode(secret, time + d * 30_000));
    return timingSafeEqual(expected, Buffer.from(code));
  });
}

export function otpauthUrl(secret: string, account: string, issuer = 'C2Pass') {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}
