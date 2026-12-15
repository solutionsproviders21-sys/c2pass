import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type pg from 'pg';
import { Cipher, type Sealed } from './crypto.js';
import { PG } from './tokens.js';

/**
 * Moves everything sealed with a former vault key (VAULT_PREVIOUS_KEYS) to the current one (VAULT_KEY): candidate
 * vaults and administrators' TOTP secrets. Each row is updated only if it did not change meanwhile, so it is safe with
 * several API processes and concurrent edits. Once it reports nothing left, the former key can be removed from .env.
 */
export async function rekeyAll(pool: pg.Pool, cipher: Cipher): Promise<{ vaults: number; totp: number }> {
  let vaults = 0;
  let totp = 0;
  const { rows: v } = await pool.query<{ user_id: string; encrypted_data: string; iv: string; auth_tag: string; kms_key_id: string }>(
    'SELECT user_id, encrypted_data, iv, auth_tag, kms_key_id FROM candidate_vault WHERE kms_key_id <> $1', [cipher.keyId]);
  for (const row of v) {
    const sealed = cipher.rekey({ ciphertext: row.encrypted_data, iv: row.iv, tag: row.auth_tag, keyId: row.kms_key_id }, row.user_id);
    const r = await pool.query(
      `UPDATE candidate_vault SET encrypted_data = $3, iv = $4, auth_tag = $5, kms_key_id = $6 WHERE user_id = $1 AND iv = $2`,
      [row.user_id, row.iv, sealed.ciphertext, sealed.iv, sealed.tag, sealed.keyId],
    );
    vaults += r.rowCount ?? 0;
  }
  const { rows: u } = await pool.query<{ id: string; totp_secret: Sealed }>(
    `SELECT id, totp_secret FROM users WHERE totp_secret IS NOT NULL AND totp_secret->>'keyId' <> $1`, [cipher.keyId]);
  for (const row of u) {
    const sealed = cipher.rekey(row.totp_secret, row.id);
    const r = await pool.query(`UPDATE users SET totp_secret = $3 WHERE id = $1 AND totp_secret->>'iv' = $2`, [row.id, row.totp_secret.iv, JSON.stringify(sealed)]);
    totp += r.rowCount ?? 0;
  }
  return { vaults, totp };
}

@Injectable()
export class KeyRotation implements OnApplicationBootstrap {
  private readonly logger = new Logger('KeyRotation');

  constructor(@Inject(PG) private readonly pool: pg.Pool, @Inject(Cipher) private readonly cipher: Cipher) {}

  onApplicationBootstrap() {
    // In the background: the site is usable meanwhile (former keys still open the rows not yet moved).
    void rekeyAll(this.pool, this.cipher).then(
      (n) => { if (n.vaults || n.totp) this.logger.log(`Re-encrypted with key "${this.cipher.keyId}": ${n.vaults} vault(s), ${n.totp} TOTP secret(s)`); },
      (e) => this.logger.error(`Key rotation stopped: ${e instanceof Error ? e.message : e}`),
    );
  }
}
