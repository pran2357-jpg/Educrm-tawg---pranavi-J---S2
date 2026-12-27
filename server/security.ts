import crypto from 'node:crypto';

const EPHEMERAL_ENC_KEY = crypto.randomBytes(32);
const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32);

function getEncryptionKey(): Buffer {
  const raw = process.env.EDUCRM_ENCRYPTION_KEY?.trim();
  if (raw && /^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  return EPHEMERAL_ENC_KEY;
}

export function getSessionSecret(): Buffer {
  const raw = process.env.EDUCRM_SESSION_SECRET?.trim();
  if (raw && raw.length >= 16) {
    return Buffer.from(raw, 'utf8');
  }
  return EPHEMERAL_SESSION_SECRET;
}

export function getSecretHealthMetadata() {
  const rawEnc = process.env.EDUCRM_ENCRYPTION_KEY?.trim() || '';
  const encConfigured = /^[0-9a-fA-F]{64}$/.test(rawEnc);
  const encPresentButInvalid = rawEnc.length > 0 && !encConfigured;

  const rawSess = process.env.EDUCRM_SESSION_SECRET?.trim() || '';
  const sessConfigured = rawSess.length >= 16;
  const sessPresentButInvalid = rawSess.length > 0 && !sessConfigured;

  return {
    encryption: {
      name: 'EDUCRM_ENCRYPTION_KEY',
      configured: encConfigured,
      invalidFormat: encPresentButInvalid,
      source: encConfigured ? 'Environment Secret (persistent)' : 'Ephemeral In-Memory Fallback',
      algorithm: 'AES-256-GCM',
      protectedFields: ['students.phone_enc', 'students.email_enc'],
      expectedFormat: '64 hexadecimal characters (32 bytes)',
      rotationAdvice: encConfigured
        ? 'Persistent key loaded from runtime secrets. Re-encrypt stored records before rotating to a new key.'
        : 'Using a temporary in-memory key. Set a 64-hex-character secret so encrypted contacts survive restarts.',
    },
    sessionSigning: {
      name: 'EDUCRM_SESSION_SECRET',
      configured: sessConfigured,
      invalidFormat: sessPresentButInvalid,
      source: sessConfigured ? 'Environment Secret (persistent)' : 'Ephemeral In-Memory Fallback',
      algorithm: 'HMAC-SHA256',
      tokenHandling: 'Opaque 32-byte bearer token in client memory; only HMAC hash stored in DB',
      expectedFormat: 'Random string (minimum 16 characters, 32+ recommended)',
      rotationAdvice: sessConfigured
        ? 'Persistent signing secret active. Rotating this secret immediately invalidates all existing sessions.'
        : 'Using a temporary in-memory secret. Active login sessions will reset whenever the server restarts.',
    },
    privacyBoundary: {
      databaseEngine: 'SQLite (node:sqlite)',
      auditLogIntegrity: 'Append-only (BEFORE UPDATE / BEFORE DELETE triggers)',
      externalAiUsedForPii: false,
      aiMode: 'Local deterministic / statistical engines (zero outbound student PII transfer)',
      productionVaults: [
        'Google Cloud Secret Manager',
        'HashiCorp Vault',
        'AWS KMS / Secrets Manager',
        'Azure Key Vault',
        'Encrypted Docker / Kubernetes Secrets',
      ],
    },
    checkedAt: new Date().toISOString(),
  };
}

export function hashPassword(password: string, existingSalt?: string): { hash: string; salt: string } {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash, salt };
}

export function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return crypto.createHmac('sha256', getSessionSecret()).update(token).digest('hex');
}

export function encryptField(plainText: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptField(payload: string): string | null {
  try {
    const parts = payload.split(':');
    if (parts.length !== 3) return null;
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return '••••••';
  const last4 = digits.slice(-4);
  const country = phone.startsWith('+91') ? '+91 ' : '';
  return `${country}••••••${last4}`;
}

export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '•••@•••';
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}••••@${domain}`;
}

function ipToInt(ip: string): number | null {
  const normalized = ip.replace(/^::ffff:/, '').trim();
  if (normalized === '::1' || normalized === 'localhost') return ipToInt('127.0.0.1');
  const parts = normalized.split('.');
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    result = (result << 8) | n;
  }
  return result >>> 0;
}

export function ipMatchesCidr(ip: string, rule: string): boolean {
  const cleanRule = rule.trim();
  const cleanIp = ip.replace(/^::ffff:/, '').trim();
  if (cleanRule === cleanIp) return true;
  if (cleanRule === '127.0.0.1/32' && (cleanIp === '::1' || cleanIp === '127.0.0.1')) return true;
  if (cleanRule.includes('/')) {
    const [base, maskBitsRaw] = cleanRule.split('/');
    const maskBits = Number(maskBitsRaw);
    const ipInt = ipToInt(cleanIp);
    const baseInt = ipToInt(base);
    if (ipInt === null || baseInt === null || !Number.isInteger(maskBits) || maskBits < 0 || maskBits > 32) {
      return false;
    }
    const mask = maskBits === 0 ? 0 : (0xffffffff << (32 - maskBits)) >>> 0;
    return (ipInt & mask) === (baseInt & mask);
  }
  return false;
}

export function isPrivateOrLoopbackIp(ip: string): boolean {
  const clean = ip.replace(/^::ffff:/, '').trim();
  return (
    clean === '::1' ||
    ipMatchesCidr(clean, '127.0.0.0/8') ||
    ipMatchesCidr(clean, '10.0.0.0/8') ||
    ipMatchesCidr(clean, '172.16.0.0/12') ||
    ipMatchesCidr(clean, '192.168.0.0/16')
  );
}

export function makeSafeMfaCode(seedStr: string): string {
  // Deterministic 6-digit TOTP-like code per 10-minute window for offline hackathon MFA verification
  const windowBucket = Math.floor(Date.now() / (10 * 60 * 1000));
  const hmac = crypto.createHmac('sha256', getSessionSecret()).update(`${seedStr}:${windowBucket}`).digest();
  const num = hmac.readUInt32BE(0) % 1000000;
  return String(num).padStart(6, '0');
}

export function verifyRateLimit(
  buckets: Map<string, { count: number; resetAt: number }>,
  key: string,
  limit: number,
  windowMs: number
): boolean {
  const now = Date.now();
  const entry = buckets.get(key);
  if (!entry || entry.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= limit) return false;
  entry.count += 1;
  return true;
}
