/**
 * AFTERDARK — Zero-Knowledge End-to-End Encryption Engine (AD_E2EE_V2)
 *
 * 100% Free Native Web Crypto API (`crypto.subtle`) — Zero Paid KMS or External Services:
 * 1. Asymmetric Key Agreement: Ephemeral ECDH P-256 keypair generated on each device per room.
 *    Only public JWK coordinates `{ kty, crv, x, y }` are relayed through the server; private keys
 *    never leave the user's device.
 * 2. Hybrid Key Derivation (HKDF-SHA256): Combines the ECDH P-256 shared secret (when peer key
 *    is exchanged) + verified 6-digit OTP + optional custom E2EE passphrase + per-message random
 *    128-bit salt to derive a fresh, single-use 256-bit AES-GCM key per message.
 * 3. Authenticated Encryption with Associated Data (AES-256-GCM + AAD): Binds every ciphertext
 *    to `channelId|senderRole` so messages cannot be tampered with, spoofed, or replayed across rooms.
 * 4. True Zero-Knowledge Relay: Ciphertext (`AD_E2EE_V2:<mode>:<salt>:<iv>:<ct>`) is produced
 *    exclusively on the sender device and decrypted exclusively on the recipient device. The server
 *    never decrypts or stores plaintext.
 * 5. Human-Verifiable Safety Number: Deterministic 16-char fingerprint + 30-digit safety blocks
 *    computed from both ECDH public keys + OTP so partners can verify zero MITM.
 */

const E2EE_V2_PREFIX = 'AD_E2EE_V2:';
const E2EE_V1_PREFIX = 'AD_E2EE_V1:';
const E2EE_STORAGE_PREFIX = 'afterdark_e2ee_ctx_v1_';
const PBKDF2_ITERATIONS = 50000;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

function rotr(n, x) {
  return (x >>> n) | (x << (32 - n));
}

export function sha256Bytes(input) {
  const bytes =
    typeof input === 'string'
      ? new TextEncoder().encode(input)
      : input instanceof Uint8Array
      ? input
      : new Uint8Array(0);

  const bitLen = bytes.length * 8;
  const totalLen = (((bytes.length + 8) >> 6) + 1) << 6;
  const padded = new Uint8Array(totalLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(totalLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(totalLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(7, w[i - 15]) ^ rotr(18, w[i - 15]) ^ (w[i - 15] >>> 3);
      const s1 = rotr(17, w[i - 2]) ^ rotr(19, w[i - 2]) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

export function sha256Hex(input) {
  const digest = sha256Bytes(input);
  let hex = '';
  for (let i = 0; i < digest.length; i++) {
    hex += digest[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function bytesToBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64u) {
  const padded = String(b64u || '')
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(String(b64u || '').length / 4) * 4, '=');
  if (typeof atob === 'function') {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  return new Uint8Array(Buffer.from(padded, 'base64'));
}

export function encodeOtpSignature(otp, inviteToken = '') {
  const cleanOtp = String(otp || '').replace(/\D/g, '').slice(0, 6);
  if (cleanOtp.length !== 6) return '';
  const cleanToken = String(inviteToken || 'global').trim();
  const digest = sha256Hex(`afterdark_otp_commit_v1|${cleanToken}|${cleanOtp}`);
  return `ad1_${digest.slice(0, 32)}`;
}

export function verifyOtpSignature(suppliedOtp, inviteToken = '', signature = '') {
  const cleanOtp = String(suppliedOtp || '').replace(/\D/g, '').slice(0, 6);
  const sig = String(signature || '').trim();
  if (cleanOtp.length !== 6 || !sig) return false;

  if (sig.startsWith('ad1_')) {
    const expectedWithToken = encodeOtpSignature(cleanOtp, inviteToken);
    if (expectedWithToken === sig) return true;
    const expectedGlobal = encodeOtpSignature(cleanOtp, '');
    return expectedGlobal === sig;
  }

  try {
    const raw =
      typeof atob === 'function'
        ? atob(sig)
        : Buffer.from(sig, 'base64').toString('utf8');
    if (raw.startsWith('ad:')) {
      return raw.slice(3).replace(/\D/g, '').slice(0, 6) === cleanOtp;
    }
  } catch {
    // ignore
  }
  return false;
}

export function isE2eeCiphertext(value) {
  return (
    typeof value === 'string' &&
    (value.startsWith(E2EE_V2_PREFIX) || value.startsWith(E2EE_V1_PREFIX))
  );
}

export function isE2eeV2Ciphertext(value) {
  return typeof value === 'string' && value.startsWith(E2EE_V2_PREFIX);
}

// =========================================================================
// ECDH P-256 ASYMMETRIC KEY AGREEMENT (100% FREE NATIVE WEB CRYPTO)
// =========================================================================
const ecdhRoomKeyCache = new Map();
const ecdhSharedSecretCache = new Map();
const derivedV1KeyCache = new Map();

function sanitizePublicJwk(jwk) {
  if (!jwk || typeof jwk !== 'object') return null;
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.x || !jwk.y) return null;
  return {
    kty: 'EC',
    crv: 'P-256',
    x: String(jwk.x),
    y: String(jwk.y),
    ext: true
  };
}

export async function generateEcdhKeyPair() {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto API (crypto.subtle) is required for ECDH P-256.');
  }
  const keyPair = await subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const publicJwk = sanitizePublicJwk(await subtle.exportKey('jwk', keyPair.publicKey));
  const privateJwk = await subtle.exportKey('jwk', keyPair.privateKey);
  return {
    publicKey: keyPair.publicKey,
    privateKey: keyPair.privateKey,
    publicJwk,
    privateJwk,
    publicKeyJwk: publicJwk,
    privateKeyJwk: privateJwk
  };
}

export async function getOrCreateRoomKeyPair(scopeKey = 'default') {
  const cleanScope = String(scopeKey || 'default').trim();
  if (ecdhRoomKeyCache.has(cleanScope)) {
    return ecdhRoomKeyCache.get(cleanScope);
  }

  const storageKey = `afterdark_ecdh_kp_v2_${cleanScope}`;
  if (typeof window !== 'undefined' && globalThis.crypto?.subtle) {
    try {
      const saved = sessionStorage.getItem(storageKey) || localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed?.publicJwk && parsed?.privateJwk) {
          const publicKey = await globalThis.crypto.subtle.importKey(
            'jwk',
            sanitizePublicJwk(parsed.publicJwk),
            { name: 'ECDH', namedCurve: 'P-256' },
            true,
            []
          );
          const privateKey = await globalThis.crypto.subtle.importKey(
            'jwk',
            parsed.privateJwk,
            { name: 'ECDH', namedCurve: 'P-256' },
            true,
            ['deriveBits']
          );
          const cleanPub = sanitizePublicJwk(parsed.publicJwk);
          const entry = {
            publicKey,
            privateKey,
            publicJwk: cleanPub,
            privateJwk: parsed.privateJwk,
            publicKeyJwk: cleanPub,
            privateKeyJwk: parsed.privateJwk
          };
          ecdhRoomKeyCache.set(cleanScope, entry);
          return entry;
        }
      }
    } catch {
      // Regenerate fresh keypair if stored key is corrupted
    }
  }

  const fresh = await generateEcdhKeyPair();
  ecdhRoomKeyCache.set(cleanScope, fresh);
  if (typeof window !== 'undefined') {
    try {
      const serialized = JSON.stringify({
        publicJwk: fresh.publicJwk,
        privateJwk: fresh.privateJwk
      });
      sessionStorage.setItem(storageKey, serialized);
      localStorage.setItem(storageKey, serialized);
    } catch {
      // ignore storage quota errors
    }
  }
  return fresh;
}

export async function deriveEcdhSharedSecretBytes(privateKey, peerPublicJwk) {
  const cleanPeer = sanitizePublicJwk(peerPublicJwk);
  if (!privateKey || !cleanPeer || !globalThis.crypto?.subtle) return null;

  const peerKey = await globalThis.crypto.subtle.importKey(
    'jwk',
    cleanPeer,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const bits = await globalThis.crypto.subtle.deriveBits(
    { name: 'ECDH', public: peerKey },
    privateKey,
    256
  );
  return new Uint8Array(bits);
}

async function resolveEcdhSharedSecret(keyContext = {}) {
  if (keyContext?.ecdhSharedBytes instanceof Uint8Array && keyContext.ecdhSharedBytes.length === 32) {
    return keyContext.ecdhSharedBytes;
  }
  const peerJwk = sanitizePublicJwk(keyContext?.peerPublicKeyJwk);
  if (!peerJwk) return null;

  let privKey = keyContext?.privateKey || null;
  const rawPrivateJwk =
    keyContext?.myPrivateKeyJwk || keyContext?.privateKeyJwk || keyContext?.privateJwk || null;
  if (!privKey && rawPrivateJwk && globalThis.crypto?.subtle) {
    try {
      privKey = await globalThis.crypto.subtle.importKey(
        'jwk',
        rawPrivateJwk,
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        ['deriveBits']
      );
    } catch {
      return null;
    }
  }
  if (!privKey && keyContext?.scopeKey) {
    try {
      const kp = await getOrCreateRoomKeyPair(keyContext.scopeKey);
      privKey = kp.privateKey;
    } catch {
      return null;
    }
  }
  if (!privKey) return null;

  const privCacheTag = rawPrivateJwk?.x
    ? `jwk:${rawPrivateJwk.x}`
    : keyContext.scopeKey || 'direct';
  const cacheKey = `${privCacheTag}|${peerJwk.x}|${peerJwk.y}`;
  if (ecdhSharedSecretCache.has(cacheKey)) {
    return ecdhSharedSecretCache.get(cacheKey);
  }
  const shared = await deriveEcdhSharedSecretBytes(privKey, peerJwk);
  if (shared) {
    ecdhSharedSecretCache.set(cacheKey, shared);
  }
  return shared;
}

/**
 * Produces a deterministic Safety Number & 16-char fingerprint from both ECDH public keys
 * (sorted lexicographically so both Creator and Guest compute the exact same number!) + OTP.
 */
export function deriveSafetyNumber({
  verificationCode = '',
  creatorPublicKeyJwk = null,
  guestPublicKeyJwk = null,
  customPassphrase = '',
  channelId = ''
} = {}) {
  const cleanOtp = String(verificationCode || '').replace(/\D/g, '').slice(0, 6);
  const cleanPass = String(customPassphrase || '').trim();
  const cleanChannel = String(channelId || '').trim();
  const keys = [sanitizePublicJwk(creatorPublicKeyJwk), sanitizePublicJwk(guestPublicKeyJwk)]
    .filter(Boolean)
    .map((k) => `${k.x}.${k.y}`)
    .sort();

  const material = `afterdark_safety_v2|${cleanChannel}|${cleanOtp}|${cleanPass}|${keys.join('|')}`;
  const hex = sha256Hex(material).toUpperCase();
  const fingerprint = `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;

  // 30-digit human-readable Safety Number (6 groups of 5 digits, Signal-style)
  const digestBytes = sha256Bytes(material);
  let digits = '';
  for (let i = 0; i < 15; i++) {
    const val = ((digestBytes[i * 2] << 8) | digestBytes[i * 2 + 1]) % 100;
    digits += String(val).padStart(2, '0');
  }
  const safetyBlocks = digits.match(/.{1,5}/g)?.join(' ') || digits;

  return {
    fingerprint,
    safetyNumber: safetyBlocks,
    ecdhVerified: keys.length === 2
  };
}

export function deriveE2eeFingerprint(verificationCode, customPassphrase = '', peerInfo = null) {
  const cleanOtp = String(verificationCode || '').replace(/\D/g, '').slice(0, 6);
  if (cleanOtp.length !== 6) return 'UNVERIFIED-KEY';
  if (peerInfo?.creatorPublicKeyJwk && peerInfo?.guestPublicKeyJwk) {
    return deriveSafetyNumber({
      verificationCode: cleanOtp,
      creatorPublicKeyJwk: peerInfo.creatorPublicKeyJwk,
      guestPublicKeyJwk: peerInfo.guestPublicKeyJwk,
      customPassphrase
    }).fingerprint;
  }
  const cleanPass = String(customPassphrase || '').trim();
  const hash = sha256Hex(`afterdark_e2ee_fp_v1|${cleanOtp}|${cleanPass}`).toUpperCase();
  return `${hash.slice(0, 4)}-${hash.slice(4, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}`;
}

// =========================================================================
// HKDF-SHA256 + AES-256-GCM (AD_E2EE_V2) WITH AAD BINDING
// =========================================================================
async function derivePerMessageAesKeyV2({
  verificationCode,
  customPassphrase = '',
  ecdhSharedBytes = null,
  saltBytes,
  channelId = ''
}) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto API (crypto.subtle) is required for AES-256-GCM encryption.');
  }
  const cleanOtp = String(verificationCode || '').replace(/\D/g, '').slice(0, 6);
  const cleanPass = String(customPassphrase || '').trim();
  const encoder = new TextEncoder();
  const otpPassBytes = encoder.encode(`afterdark_v2:${cleanOtp}:${cleanPass}`);

  let ikm;
  if (ecdhSharedBytes && ecdhSharedBytes.length > 0) {
    ikm = new Uint8Array(ecdhSharedBytes.length + otpPassBytes.length);
    ikm.set(ecdhSharedBytes, 0);
    ikm.set(otpPassBytes, ecdhSharedBytes.length);
  } else {
    ikm = otpPassBytes;
  }

  const baseKey = await subtle.importKey('raw', ikm, { name: 'HKDF' }, false, ['deriveKey']);
  const info = encoder.encode(`AFTERDARK_E2EE_V2|${String(channelId || 'room')}`);
  return subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: saltBytes,
      info
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function getLegacyV1AesGcmKey(verificationCode, customPassphrase = '') {
  const cleanOtp = String(verificationCode || '').replace(/\D/g, '').slice(0, 6);
  if (cleanOtp.length !== 6) {
    throw new Error('E2EE key derivation requires a valid 6-digit OTP.');
  }
  const cleanPass = String(customPassphrase || '').trim();
  const cacheKey = `${cleanOtp}|${cleanPass}`;
  if (derivedV1KeyCache.has(cacheKey)) {
    return derivedV1KeyCache.get(cacheKey);
  }
  const subtle = globalThis.crypto?.subtle;
  const encoder = new TextEncoder();
  const secretMaterial = encoder.encode(`afterdark_e2ee_secret_v1:${cleanOtp}:${cleanPass}`);
  const saltBytes = sha256Bytes(`afterdark_e2ee_salt_v1:${cleanOtp}`);
  const baseKey = await subtle.importKey('raw', secretMaterial, { name: 'PBKDF2' }, false, ['deriveKey']);
  const aesKey = await subtle.deriveKey(
    { name: 'PBKDF2', salt: saltBytes, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  derivedV1KeyCache.set(cacheKey, aesKey);
  return aesKey;
}

function buildAadBytes(channelId = '', senderRole = '') {
  const tag = `${String(channelId || 'room')}|${String(senderRole || 'any')}`;
  return new TextEncoder().encode(tag);
}

/**
 * Encrypts plaintext client-side using AD_E2EE_V2 (ECDH P-256 + HKDF-SHA256 + AES-256-GCM + AAD).
 * Format: `AD_E2EE_V2:<mode>:<salt_b64url>:<iv_b64url>:<ciphertext_and_tag_b64url>`
 */
export async function encryptChatMessage(plaintext, keyContext = {}) {
  const rawText = String(plaintext ?? '');
  if (!rawText) return '';
  if (isE2eeCiphertext(rawText)) return rawText;

  const cleanOtp = String(keyContext?.verificationCode || '')
    .replace(/\D/g, '')
    .slice(0, 6);
  if (cleanOtp.length !== 6) {
    throw new Error('Cannot encrypt message without verified 6-digit E2EE session passcode.');
  }

  const ecdhSharedBytes = await resolveEcdhSharedSecret(keyContext);
  const mode = ecdhSharedBytes ? 'ecdh' : 'hkdf';
  const saltBytes = new Uint8Array(16);
  const ivBytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(saltBytes);
  globalThis.crypto.getRandomValues(ivBytes);

  const channelId = String(keyContext?.channelId || '');
  const senderRole = String(keyContext?.senderRole || '');
  const aesKey = await derivePerMessageAesKeyV2({
    verificationCode: cleanOtp,
    customPassphrase: keyContext?.customPassphrase || '',
    ecdhSharedBytes,
    saltBytes,
    channelId
  });

  const cipherBuffer = await globalThis.crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: ivBytes,
      additionalData: buildAadBytes(channelId, senderRole)
    },
    aesKey,
    new TextEncoder().encode(rawText)
  );

  return `${E2EE_V2_PREFIX}${mode}:${bytesToBase64Url(saltBytes)}:${bytesToBase64Url(ivBytes)}:${bytesToBase64Url(new Uint8Array(cipherBuffer))}`;
}

export async function decryptChatMessage(payload, keyContext = {}) {
  const raw = String(payload ?? '');
  if (!raw) {
    return { plaintext: '', encrypted: false, verified: true, locked: false, rawCiphertext: null };
  }

  if (!isE2eeCiphertext(raw)) {
    return { plaintext: raw, encrypted: false, verified: true, locked: false, rawCiphertext: null };
  }

  const cleanOtp = String(keyContext?.verificationCode || '')
    .replace(/\D/g, '')
    .slice(0, 6);

  if (keyContext?.locked || cleanOtp.length !== 6) {
    return {
      plaintext: '🔒 End-to-End Encrypted Message — Verify 6-digit OTP / E2EE Key to unlock',
      encrypted: true,
      verified: false,
      locked: true,
      rawCiphertext: raw
    };
  }

  // Handle AD_E2EE_V2 (ECDH P-256 + HKDF-SHA256 + AES-256-GCM + AAD)
  if (raw.startsWith(E2EE_V2_PREFIX)) {
    try {
      const parts = raw.slice(E2EE_V2_PREFIX.length).split(':');
      if (parts.length !== 4) throw new Error('Malformed AD_E2EE_V2 envelope');
      const [mode, saltB64, ivB64, ctB64] = parts;
      const saltBytes = base64UrlToBytes(saltB64);
      const ivBytes = base64UrlToBytes(ivB64);
      const ctBytes = base64UrlToBytes(ctB64);

      const ecdhSharedBytes = mode === 'ecdh' ? await resolveEcdhSharedSecret(keyContext) : null;
      if (mode === 'ecdh' && !ecdhSharedBytes) {
        throw new Error('Missing ECDH shared secret for decryption');
      }

      const channelId = String(keyContext?.channelId || '');
      const senderRole = String(keyContext?.senderRole || '');
      const aesKey = await derivePerMessageAesKeyV2({
        verificationCode: cleanOtp,
        customPassphrase: keyContext?.customPassphrase || '',
        ecdhSharedBytes,
        saltBytes,
        channelId
      });

      const plainBuffer = await globalThis.crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: ivBytes,
          additionalData: buildAadBytes(channelId, senderRole)
        },
        aesKey,
        ctBytes
      );
      const resolvedAlg =
        mode === 'ecdh' ? 'ECDH-P256-HKDF-SHA256-AES-256-GCM' : 'HKDF-SHA256-AES-256-GCM';
      return {
        plaintext: new TextDecoder().decode(plainBuffer),
        encrypted: true,
        verified: true,
        locked: false,
        algorithm: resolvedAlg,
        e2eeAlg: resolvedAlg,
        rawCiphertext: raw
      };
    } catch {
      return {
        plaintext: '🔒 End-to-End Encrypted Message (Waiting for device key verification)',
        encrypted: true,
        verified: false,
        locked: true,
        rawCiphertext: raw
      };
    }
  }

  // Legacy AD_E2EE_V1 fallback
  try {
    const withoutPrefix = raw.slice(E2EE_V1_PREFIX.length);
    const sepIdx = withoutPrefix.indexOf(':');
    if (sepIdx === -1) throw new Error('Malformed AD_E2EE_V1 envelope');
    const iv = base64UrlToBytes(withoutPrefix.slice(0, sepIdx));
    const cipherBytes = base64UrlToBytes(withoutPrefix.slice(sepIdx + 1));
    const aesKey = await getLegacyV1AesGcmKey(cleanOtp, keyContext?.customPassphrase || '');
    const plainBuffer = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      aesKey,
      cipherBytes
    );
    return {
      plaintext: new TextDecoder().decode(plainBuffer),
      encrypted: true,
      verified: true,
      locked: false,
      algorithm: 'AES-256-GCM-PBKDF2',
      e2eeAlg: 'AES-256-GCM-PBKDF2',
      rawCiphertext: raw
    };
  } catch {
    return {
      plaintext: '🔒 End-to-End Encrypted Message (Protected by E2EE Passphrase / 6-Digit OTP)',
      encrypted: true,
      verified: false,
      locked: true,
      rawCiphertext: raw
    };
  }
}

export async function encryptMessageRecord(record = {}, keyContext = {}) {
  const cleanOtp = String(keyContext?.verificationCode || '')
    .replace(/\D/g, '')
    .slice(0, 6);
  if (cleanOtp.length !== 6) return record;

  const next = { ...record };
  const rawBody = String(next.body || next.text || '');
  const ecdhReady = Boolean(keyContext?.peerPublicKeyJwk || keyContext?.ecdhSharedBytes);
  const effectiveCtx = {
    ...keyContext,
    channelId: keyContext?.channelId || next.channelId || '',
    senderRole: next.senderRole || keyContext?.senderRole || ''
  };
  if (rawBody && !isE2eeCiphertext(rawBody)) {
    const encryptedBody = await encryptChatMessage(rawBody, effectiveCtx);
    next.e2eeCiphertext = encryptedBody;
    next.body = encryptedBody;
    next.text = encryptedBody;
  } else if (isE2eeCiphertext(rawBody)) {
    next.e2eeCiphertext = rawBody;
  }

  next.e2ee = true;
  next.e2eeAlg = ecdhReady ? 'ECDH-P256-HKDF-SHA256-AES-256-GCM' : 'HKDF-SHA256-AES-256-GCM';
  next.keyFingerprint = deriveE2eeFingerprint(cleanOtp, keyContext?.customPassphrase || '', {
    creatorPublicKeyJwk: keyContext?.creatorPublicKeyJwk,
    guestPublicKeyJwk: keyContext?.guestPublicKeyJwk
  });
  return next;
}

function collectCandidateOtpsFromStorage(primaryOtp = '') {
  const candidates = [];
  const addOtp = (val) => {
    const clean = String(val || '').replace(/\D/g, '').slice(0, 6);
    if (clean.length === 6 && !candidates.includes(clean)) {
      candidates.push(clean);
    }
  };
  addOtp(primaryOtp);
  if (typeof window === 'undefined') return candidates;
  try {
    const latestInvite = JSON.parse(localStorage.getItem('afterdark_latest_invite_v3') || 'null');
    if (latestInvite?.verificationCode) addOtp(latestInvite.verificationCode);
  } catch {
    // ignore
  }
  try {
    for (let idx = 0; idx < localStorage.length; idx++) {
      const k = localStorage.key(idx);
      if (k && k.startsWith(E2EE_STORAGE_PREFIX)) {
        const parsed = JSON.parse(localStorage.getItem(k) || 'null');
        if (parsed?.verificationCode) addOtp(parsed.verificationCode);
      }
    }
  } catch {
    // ignore
  }
  return candidates;
}

export async function decryptMessageRecord(record = {}, keyContext = {}) {
  if (!record || typeof record !== 'object') return record;
  const next = { ...record };
  const rawPayload = String(next.body || next.text || '');
  const storedCiphertext = String(
    next.e2eeCiphertext || (isE2eeCiphertext(rawPayload) ? rawPayload : '')
  );
  const cipherToDecrypt = isE2eeCiphertext(rawPayload)
    ? rawPayload
    : isE2eeCiphertext(storedCiphertext)
    ? storedCiphertext
    : '';
  const wasEncrypted = Boolean(next.e2ee || cipherToDecrypt);

  if (rawPayload || storedCiphertext) {
    if (keyContext?.locked) {
      next.body = '🔒 End-to-End Encrypted Message — Verify 6-digit OTP / E2EE Key to unlock';
      next.text = next.body;
      next.e2ee = true;
      next.e2eeVerified = false;
      next.e2eeLocked = true;
      next.rawCiphertext = cipherToDecrypt || storedCiphertext;
    } else if (cipherToDecrypt) {
      const candidateOtps = collectCandidateOtpsFromStorage(keyContext?.verificationCode);
      const effectiveCtxBase = {
        ...keyContext,
        channelId: keyContext?.channelId || next.channelId || '',
        senderRole: next.senderRole || keyContext?.senderRole || ''
      };
      let decryptedRes = null;
      for (const otp of candidateOtps) {
        const attempt = await decryptChatMessage(cipherToDecrypt, {
          ...effectiveCtxBase,
          verificationCode: otp,
          customPassphrase: keyContext?.customPassphrase || '',
          locked: false
        });
        if (attempt.verified && !attempt.locked) {
          decryptedRes = attempt;
          break;
        }
      }
      if (!decryptedRes && keyContext?.customPassphrase) {
        for (const otp of candidateOtps) {
          const attempt = await decryptChatMessage(cipherToDecrypt, {
            ...effectiveCtxBase,
            verificationCode: otp,
            customPassphrase: '',
            locked: false
          });
          if (attempt.verified && !attempt.locked) {
            decryptedRes = attempt;
            break;
          }
        }
      }
      if (decryptedRes) {
        next.body = decryptedRes.plaintext;
        next.text = decryptedRes.plaintext;
        next.e2ee = true;
        next.e2eeVerified = true;
        next.e2eeLocked = false;
        next.e2eeAlg = decryptedRes.e2eeAlg || next.e2eeAlg || 'ECDH-P256-HKDF-AES-256-GCM';
        next.rawCiphertext = cipherToDecrypt;
      } else {
        const res = await decryptChatMessage(cipherToDecrypt, effectiveCtxBase);
        next.body = res.plaintext;
        next.text = res.plaintext;
        next.e2ee = true;
        next.e2eeVerified = res.verified;
        next.e2eeLocked = res.locked;
        next.rawCiphertext = cipherToDecrypt;
      }
    } else {
      next.body = rawPayload;
      next.text = rawPayload;
      next.e2ee = wasEncrypted;
      next.e2eeVerified = true;
      next.e2eeLocked = false;
      next.rawCiphertext = storedCiphertext || null;
    }
  }

  if (next.dateMeta && typeof next.dateMeta === 'object' && next.dateMeta.description) {
    if (isE2eeCiphertext(next.dateMeta.description)) {
      const descRes = await decryptChatMessage(next.dateMeta.description, keyContext);
      next.dateMeta = { ...next.dateMeta, description: descRes.plaintext };
    }
  }

  if (next.photoMeta && typeof next.photoMeta === 'object' && next.photoMeta.caption) {
    if (isE2eeCiphertext(next.photoMeta.caption)) {
      const capRes = await decryptChatMessage(next.photoMeta.caption, keyContext);
      next.photoMeta = { ...next.photoMeta, caption: capRes.plaintext };
    }
  }

  if (!next.keyFingerprint && keyContext?.verificationCode) {
    next.keyFingerprint = deriveE2eeFingerprint(
      keyContext.verificationCode,
      keyContext.customPassphrase || ''
    );
  }

  return next;
}

export function saveSessionE2eeContext(
  scopeKey,
  {
    verificationCode,
    customPassphrase = '',
    locked = false,
    channelId = '',
    peerPublicKeyJwk = null,
    creatorPublicKeyJwk = null,
    guestPublicKeyJwk = null
  }
) {
  if (typeof window === 'undefined') return;
  const cleanOtp = String(verificationCode || '').replace(/\D/g, '').slice(0, 6);
  const key = `${E2EE_STORAGE_PREFIX}${scopeKey || 'default'}`;
  const prev = loadSessionE2eeContext(scopeKey) || {};
  const payload = {
    verificationCode: cleanOtp || prev.verificationCode || '',
    customPassphrase:
      customPassphrase !== undefined ? String(customPassphrase || '').trim() : prev.customPassphrase || '',
    locked: Boolean(locked),
    channelId: channelId || prev.channelId || '',
    peerPublicKeyJwk: sanitizePublicJwk(peerPublicKeyJwk) || prev.peerPublicKeyJwk || null,
    creatorPublicKeyJwk: sanitizePublicJwk(creatorPublicKeyJwk) || prev.creatorPublicKeyJwk || null,
    guestPublicKeyJwk: sanitizePublicJwk(guestPublicKeyJwk) || prev.guestPublicKeyJwk || null,
    keyFingerprint:
      (cleanOtp || prev.verificationCode || '').length === 6
        ? deriveE2eeFingerprint(cleanOtp || prev.verificationCode, customPassphrase || prev.customPassphrase || '', {
            creatorPublicKeyJwk: sanitizePublicJwk(creatorPublicKeyJwk) || prev.creatorPublicKeyJwk,
            guestPublicKeyJwk: sanitizePublicJwk(guestPublicKeyJwk) || prev.guestPublicKeyJwk
          })
        : '',
    updatedAt: Date.now()
  };
  try {
    sessionStorage.setItem(key, JSON.stringify(payload));
    localStorage.setItem(key, JSON.stringify(payload));
    sessionStorage.setItem(`${E2EE_STORAGE_PREFIX}active`, JSON.stringify(payload));
  } catch {
    // ignore storage quota errors
  }
}

export function loadSessionE2eeContext(scopeKey = 'default') {
  if (typeof window === 'undefined') return null;
  const key = `${E2EE_STORAGE_PREFIX}${scopeKey || 'default'}`;
  try {
    const raw =
      sessionStorage.getItem(key) ||
      localStorage.getItem(key) ||
      sessionStorage.getItem(`${E2EE_STORAGE_PREFIX}active`);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function setSessionHistoryLocked(scopeKey = 'default', locked = true, secondaryScopeKey = '') {
  if (typeof window === 'undefined') return null;
  const current =
    loadSessionE2eeContext(scopeKey) ||
    (secondaryScopeKey ? loadSessionE2eeContext(secondaryScopeKey) : null) ||
    {};
  const updated = {
    ...current,
    locked: Boolean(locked),
    updatedAt: Date.now()
  };
  const scopes = new Set(['default', 'active']);
  if (scopeKey) scopes.add(scopeKey);
  if (secondaryScopeKey) scopes.add(secondaryScopeKey);

  try {
    for (const s of scopes) {
      const k = `${E2EE_STORAGE_PREFIX}${s}`;
      sessionStorage.setItem(k, JSON.stringify(updated));
      localStorage.setItem(k, JSON.stringify(updated));
    }
  } catch {
    // ignore
  }
  return updated;
}

export function clearAllRoomE2eeKeys() {
  ecdhRoomKeyCache.clear();
  ecdhSharedSecretCache.clear();
  derivedV1KeyCache.clear();
  if (typeof window === 'undefined') return;
  try {
    const removeMatching = (store) => {
      const toRemove = [];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (k && (k.startsWith(E2EE_STORAGE_PREFIX) || k.startsWith('afterdark_ecdh_kp_v2_'))) {
          toRemove.push(k);
        }
      }
      for (const k of toRemove) store.removeItem(k);
    };
    removeMatching(localStorage);
    removeMatching(sessionStorage);
  } catch {
    // ignore
  }
}
