import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** AES-256-GCM secret box. Stored format: `v1:<base64(iv | tag | ciphertext)>`. */
export class SecretBox {
  private key: Buffer;

  constructor(secret: string) {
    this.key = createHash('sha256').update(secret, 'utf8').digest();
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return 'v1:' + Buffer.concat([iv, tag, ct]).toString('base64');
  }

  decrypt(box: string): string {
    if (!box.startsWith('v1:')) throw new Error('Unknown secret format');
    const raw = Buffer.from(box.slice(3), 'base64');
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const ct = raw.subarray(28);
    const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  }
}

/** Use CONTROLARR_SECRET if set; otherwise create (once) and reuse `<data>/secret.key`. */
export function resolveSecret(dataDir: string, envSecret?: string): { secret: string; generated: boolean } {
  if (envSecret) return { secret: envSecret, generated: false };
  const file = path.join(dataDir, 'secret.key');
  if (fs.existsSync(file)) return { secret: fs.readFileSync(file, 'utf8').trim(), generated: false };
  const secret = randomBytes(32).toString('base64');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, secret + '\n', { mode: 0o600 });
  return { secret, generated: true };
}
