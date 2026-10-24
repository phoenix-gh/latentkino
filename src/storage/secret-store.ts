import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { StudioDb } from './database';
import type { SecretStore } from '../features/settings/service';
export class EncryptedSecretStore implements SecretStore {
  constructor(
    private db: StudioDb,
    private key: Buffer,
  ) {}
  set(id: string, value: string) {
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', this.key, iv),
      data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    this.db.put('secret', id, {
      iv: iv.toString('hex'),
      tag: cipher.getAuthTag().toString('hex'),
      data: data.toString('hex'),
    });
  }
  get(id: string) {
    const row = this.db.get<{ iv: string; tag: string; data: string }>('secret', id);
    if (!row) return '';
    const v = row.data,
      cipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(v.iv, 'hex'));
    cipher.setAuthTag(Buffer.from(v.tag, 'hex'));
    return Buffer.concat([cipher.update(Buffer.from(v.data, 'hex')), cipher.final()]).toString(
      'utf8',
    );
  }
}
