import {
  createHash,
  createHmac,
  createVerify,
  randomBytes,
  randomInt,
  scrypt as scryptCb,
  timingSafeEqual
} from 'node:crypto';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { getLocalDatabase, getActiveStorageMode, ObjectId } from './local-db.js';
import { brandCatalog, CITY_PROFILES, analyzeChatContextLocally } from '../src/commerce-data.js';
import {
  APP_VERSION,
  APP_VERSION_TAG,
  APP_VERSION_CODENAME
} from '../src/version-manifest.js';
import {
  verifyOtpSignature,
  deriveE2eeFingerprint,
  isE2eeCiphertext,
  encryptChatMessage,
  decryptChatMessage
} from '../src/e2ee-crypto.js';
import {
  maskEmailAddress,
  normalizeGoogleGroupEmail,
  derivePrivateGroupHandle,
  isAllowedByGoogleGroupPolicy
} from '../src/auth-privacy.js';

const scrypt = promisify(scryptCb);

// =========================================================================
// FIREBASE PUBLIC CONFIG + CRYPTOGRAPHIC RS256 ID TOKEN VERIFIER
// =========================================================================
let cachedFirebaseAppletConfig = null;
function loadFirebaseAppletConfig() {
  if (cachedFirebaseAppletConfig !== null) return cachedFirebaseAppletConfig;
  try {
    const raw = readFileSync(new URL('../firebase-applet-config.json', import.meta.url), 'utf8');
    cachedFirebaseAppletConfig = JSON.parse(raw);
  } catch {
    cachedFirebaseAppletConfig = {};
  }
  return cachedFirebaseAppletConfig;
}

const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
let googleCertsCache = { certs: null, expiresAt: 0 };

async function getGoogleSecureTokenCerts() {
  const now = Date.now();
  if (googleCertsCache.certs && now < googleCertsCache.expiresAt) {
    return googleCertsCache.certs;
  }
  const resp = await fetch(GOOGLE_CERTS_URL, { method: 'GET' });
  if (!resp.ok) {
    throw new Error('Unable to fetch Firebase public verification certificates.');
  }
  const cacheControl = String(resp.headers.get('cache-control') || '');
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeMs = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) * 1000 : 3600 * 1000;
  const certs = await resp.json();
  googleCertsCache = { certs, expiresAt: now + maxAgeMs };
  return certs;
}

function getExpectedFirebaseProjectId() {
  const cfg = loadFirebaseAppletConfig();
  return String(
    process.env.FIREBASE_PROJECT_ID ||
      process.env.VITE_FIREBASE_PROJECT_ID ||
      cfg.projectId ||
      ''
  ).trim();
}

export async function verifyFirebaseIdToken(idToken, { fetchCertsFn = getGoogleSecureTokenCerts } = {}) {
  const token = String(idToken || '').trim();
  const segments = token.split('.');
  if (segments.length !== 3) {
    throw new Error('Invalid Firebase ID token format.');
  }
  const [headerB64, payloadB64, sigB64] = segments;
  let header;
  let payload;
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    throw new Error('Malformed Firebase ID token payload.');
  }

  if (header?.alg !== 'RS256' || !header?.kid) {
    throw new Error('Unsupported Firebase ID token signature algorithm.');
  }

  const expectedProjectId = getExpectedFirebaseProjectId();
  if (!expectedProjectId) {
    throw new Error('Firebase project ID is not configured on server.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload?.aud !== expectedProjectId) {
    throw new Error('Firebase ID token audience mismatch.');
  }
  if (payload?.iss !== `https://securetoken.google.com/${expectedProjectId}`) {
    throw new Error('Firebase ID token issuer mismatch.');
  }
  if (!payload?.sub || typeof payload.sub !== 'string' || payload.sub.length > 128) {
    throw new Error('Firebase ID token missing valid subject UID.');
  }
  if (!payload?.exp || Number(payload.exp) <= nowSec) {
    throw new Error('Firebase ID token has expired. Please sign in again.');
  }
  if (!payload?.iat || Number(payload.iat) > nowSec + 300) {
    throw new Error('Firebase ID token issued-at timestamp is invalid.');
  }
  if (!payload?.email || payload?.email_verified !== true) {
    throw new Error('Firebase account must have a verified email address.');
  }

  const certs = await fetchCertsFn();
  const pemCert = certs?.[header.kid];
  if (!pemCert) {
    throw new Error('Firebase ID token signing key not recognized.');
  }

  const verifier = createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const sigBytes = Buffer.from(sigB64, 'base64url');
  const isValid = verifier.verify(pemCert, sigBytes);
  if (!isValid) {
    throw new Error('Firebase ID token cryptographic signature verification failed.');
  }

  return {
    uid: String(payload.sub),
    email: String(payload.email).trim().toLowerCase(),
    emailVerified: true,
    displayName: String(payload.name || payload.email.split('@')[0] || 'Creator').trim().slice(0, 40),
    photoURL: String(payload.picture || '').trim().slice(0, 512)
  };
}

// =========================================================================
// REAL-TIME SSE HUB FOR INSTANT E2EE MESSAGE DELIVERY & INSTANT REVOCATION
// =========================================================================
const channelSseClients = new Map();

function subscribeChannelSse(channelId, res) {
  if (!channelId) return () => {};
  let set = channelSseClients.get(channelId);
  if (!set) {
    set = new Set();
    channelSseClients.set(channelId, set);
  }
  set.add(res);
  return () => {
    set.delete(res);
    if (set.size === 0) channelSseClients.delete(channelId);
  };
}

function publishChannelEvent(channelId, eventPayload) {
  if (!channelId) return;
  const set = channelSseClients.get(channelId);
  if (!set || set.size === 0) return;
  const frame = `data: ${JSON.stringify(eventPayload)}\n\n`;
  for (const clientRes of [...set]) {
    try {
      clientRes.write(frame);
    } catch {
      set.delete(clientRes);
    }
  }
}

function sanitizePublicJwk(jwk) {
  if (!jwk || typeof jwk !== 'object') return null;
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.x !== 'string' || typeof jwk.y !== 'string') {
    return null;
  }
  return { kty: 'EC', crv: 'P-256', x: jwk.x.slice(0, 128), y: jwk.y.slice(0, 128), ext: true };
}

async function isRoomRevoked(
  db,
  { inviteToken = '', tokenHash = '', connectionId = '', channelId = '' } = {}
) {
  const cleanToken = String(inviteToken || '').trim();
  const resolvedTokenHash = String(tokenHash || (cleanToken ? hashValue(cleanToken) : '')).trim();
  const cleanConnId = String(connectionId || '').trim();
  const cleanChannel = String(
    channelId || (cleanToken ? buildChannelId(cleanToken, cleanConnId) : '')
  ).trim();

  const clauses = [];
  if (cleanToken) clauses.push({ inviteToken: cleanToken });
  if (resolvedTokenHash) clauses.push({ tokenHash: resolvedTokenHash });
  if (cleanConnId) clauses.push({ connectionId: cleanConnId });
  if (cleanChannel) clauses.push({ channelId: cleanChannel });
  if (clauses.length === 0) return false;

  const tombstone = await db.collection('revoked_rooms').findOne({ $or: clauses });
  if (tombstone) return true;

  if (cleanToken || resolvedTokenHash) {
    const invClauses = [];
    if (cleanToken) invClauses.push({ inviteToken: cleanToken });
    if (resolvedTokenHash) invClauses.push({ tokenHash: resolvedTokenHash });
    const revInvite = await db.collection('invites').findOne({
      $or: invClauses,
      status: 'revoked'
    });
    if (revInvite) return true;
  }
  return false;
}

async function purgeAndRevokeRooms(db, { creatorId = null, inviteToken = '', connectionId = '', channelId = '' } = {}) {
  const nowIso = new Date().toISOString();
  const connOr = [];
  if (creatorId) connOr.push({ creatorId });
  if (inviteToken) connOr.push({ inviteToken: String(inviteToken) });
  if (channelId) connOr.push({ channelId: String(channelId) });
  if (connectionId) {
    const cidStr = String(connectionId);
    connOr.push({ _id: /^[a-fA-F0-9]{24}$/.test(cidStr) ? new ObjectId(cidStr) : cidStr });
  }

  const matchedConns = connOr.length
    ? await db.collection('connections').find({ $or: connOr }).toArray()
    : [];

  const invOr = [];
  if (creatorId) invOr.push({ creatorId });
  if (inviteToken) {
    invOr.push({ inviteToken: String(inviteToken) });
    invOr.push({ tokenHash: hashValue(String(inviteToken)) });
  }
  if (channelId) invOr.push({ channelId: String(channelId) });
  for (const c of matchedConns) {
    if (c.inviteToken) {
      invOr.push({ inviteToken: c.inviteToken });
      invOr.push({ tokenHash: hashValue(c.inviteToken) });
    }
  }

  const matchedInvites = invOr.length
    ? await db.collection('invites').find({ $or: invOr }).toArray()
    : [];

  const revokedTokens = new Set();
  const revokedConnIds = new Set();
  const revokedChannels = new Set();

  if (inviteToken) revokedTokens.add(String(inviteToken));
  if (connectionId) revokedConnIds.add(String(connectionId));
  if (channelId) revokedChannels.add(String(channelId));

  for (const inv of matchedInvites) {
    if (inv.inviteToken) {
      revokedTokens.add(String(inv.inviteToken));
      revokedChannels.add(inv.channelId || buildChannelId(inv.inviteToken, inv._id?.toString()));
    }
    if (inv.connectionId) revokedConnIds.add(String(inv.connectionId));
  }
  for (const c of matchedConns) {
    revokedConnIds.add(c._id.toString());
    if (c.inviteToken) revokedTokens.add(String(c.inviteToken));
    const ch = c.channelId || buildChannelId(c.inviteToken, c._id.toString());
    if (ch) revokedChannels.add(ch);
  }

  if (invOr.length) {
    await db.collection('invites').updateMany(
      { $or: invOr },
      { $set: { status: 'revoked', revokedAt: nowIso } }
    );
  }
  if (connOr.length) {
    await db.collection('connections').updateMany(
      { $or: connOr },
      { $set: { status: 'closed', closedAt: nowIso } }
    );
  }

  // Record idempotent tombstones (including tokenHash) so revoked rooms can NEVER be resurrected
  for (const tok of revokedTokens) {
    const tHash = hashValue(tok);
    await db.collection('revoked_rooms').updateOne(
      { inviteToken: tok },
      { $setOnInsert: { inviteToken: tok, tokenHash: tHash, revokedAt: nowIso } },
      { upsert: true }
    );
  }
  for (const cid of revokedConnIds) {
    await db.collection('revoked_rooms').updateOne(
      { connectionId: cid },
      { $setOnInsert: { connectionId: cid, revokedAt: nowIso } },
      { upsert: true }
    );
  }
  for (const ch of revokedChannels) {
    await db.collection('revoked_rooms').updateOne(
      { channelId: ch },
      { $setOnInsert: { channelId: ch, revokedAt: nowIso } },
      { upsert: true }
    );
  }

  // Permanently wipe guest sessions, messages, photos, and dates for revoked rooms
  for (const c of matchedConns) {
    await db.collection('guest_sessions').deleteMany({ connectionId: c._id });
    await db.collection('messages').deleteMany({ connectionId: c._id });
    await db.collection('photos').deleteMany({ connectionId: c._id });
    await db.collection('dates').deleteMany({ connectionId: c._id });
  }
  for (const tok of revokedTokens) {
    await db.collection('guest_sessions').deleteMany({ inviteToken: tok });
    await db.collection('messages').deleteMany({ inviteToken: tok });
  }
  for (const ch of revokedChannels) {
    await db.collection('guest_sessions').deleteMany({ channelId: ch });
    await db.collection('messages').deleteMany({ channelId: ch });
    publishChannelEvent(ch, { type: 'revoked', channelId: ch, revokedAt: nowIso });
  }

  return {
    revokedTokens: [...revokedTokens],
    revokedConnIds: [...revokedConnIds],
    revokedChannels: [...revokedChannels]
  };
}

// =========================================================================
// CRYPTOGRAPHIC SESSION SIGNING & BRUTE-FORCE INTRUSION SHIELD
// =========================================================================
// Ephemeral process-local key used ONLY in non-production local dev/test when
// AFTERDARK_SESSION_SECRET is unset (never a hardcoded literal!).
const EPHEMERAL_DEV_SIGNING_KEY = randomBytes(32);

function isProductionRuntime() {
  return (
    process.env.VERCEL === '1' ||
    process.env.VERCEL === 'true' ||
    process.env.NODE_ENV === 'production'
  );
}

export function getSessionSigningKey() {
  const configuredSecret = String(process.env.AFTERDARK_SESSION_SECRET || '').trim();
  if (configuredSecret) {
    if (isProductionRuntime() && configuredSecret.length < 32) {
      const err = new Error(
        'Server misconfiguration: AFTERDARK_SESSION_SECRET must be at least 32 characters in production.'
      );
      err.statusCode = 503;
      err.code = 'WEAK_SESSION_SECRET';
      throw err;
    }
    return createHash('sha256').update(configuredSecret).digest();
  }

  if (isProductionRuntime()) {
    const err = new Error(
      'Server misconfiguration: AFTERDARK_SESSION_SECRET environment variable is required in production.'
    );
    err.statusCode = 503;
    err.code = 'MISSING_SESSION_SECRET';
    throw err;
  }

  return EPHEMERAL_DEV_SIGNING_KEY;
}

const securityFailures = new Map();

function checkSecurityLockout(scopeKey, maxAttempts = 5, windowMs = 15 * 60 * 1000) {
  const now = Date.now();
  const entry = securityFailures.get(scopeKey);
  if (!entry) return { locked: false, remainingAttempts: maxAttempts };
  if (now - entry.firstAttemptAt > windowMs) {
    securityFailures.delete(scopeKey);
    return { locked: false, remainingAttempts: maxAttempts };
  }
  if (entry.count >= maxAttempts) {
    const retryAfterSec = Math.max(1, Math.ceil((entry.firstAttemptAt + windowMs - now) / 1000));
    return { locked: true, remainingAttempts: 0, retryAfterSec };
  }
  return { locked: false, remainingAttempts: Math.max(0, maxAttempts - entry.count) };
}

function recordSecurityFailure(scopeKey, windowMs = 15 * 60 * 1000) {
  const now = Date.now();
  const existing = securityFailures.get(scopeKey);
  if (!existing || now - existing.firstAttemptAt > windowMs) {
    securityFailures.set(scopeKey, { count: 1, firstAttemptAt: now });
  } else {
    existing.count += 1;
  }
}

function clearSecurityFailures(scopeKey) {
  securityFailures.delete(scopeKey);
}

function sanitizeInputValue(val) {
  if (Array.isArray(val)) return val.map(sanitizeInputValue);
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      // Strip MongoDB/NoSQL operator keys ($ne, $gt, $where, __proto__, etc.)
      if (k.startsWith('$') || k === '__proto__' || k === 'constructor' || k === 'prototype') {
        continue;
      }
      out[k] = sanitizeInputValue(v);
    }
    return out;
  }
  return val;
}

function signTokenPayload(prefix, payloadObj) {
  const signingKey = getSessionSigningKey();
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const dataToSign = `${prefix}.${payloadB64}`;
  const sigB64 = createHmac('sha256', signingKey).update(dataToSign).digest('base64url');
  return `${dataToSign}.${sigB64}`;
}

function verifyTokenPayload(rawToken, expectedPrefix) {
  if (!rawToken || typeof rawToken !== 'string') return null;
  const parts = rawToken.split('.');
  if (parts.length !== 3 || parts[0] !== expectedPrefix) return null;
  const [prefix, payloadB64, sigB64] = parts;
  const signingKey = getSessionSigningKey();
  const expectedSigB64 = createHmac('sha256', signingKey)
    .update(`${prefix}.${payloadB64}`)
    .digest('base64url');
  if (sigB64.length !== expectedSigB64.length) return null;
  try {
    if (!timingSafeEqual(Buffer.from(sigB64), Buffer.from(expectedSigB64))) {
      return null;
    }
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

function issueSignedCreatorToken(user) {
  const rawEmail = String(user.email || '').trim().toLowerCase();
  const emailHash = user.emailHash || (rawEmail ? hashValue(rawEmail) : '');
  const privacyShield = user.privacyShield !== false;
  return signTokenPayload('ad_s2', {
    uid: String(user._id),
    email: privacyShield ? '' : rawEmail,
    emailHash,
    maskedEmail: user.maskedEmail || (rawEmail ? maskEmailAddress(rawEmail) : ''),
    groupAlias: user.groupAlias || '',
    privacyShield,
    name: String(user.displayName || user.handle || 'Creator').slice(0, 40),
    jti: randomBytes(18).toString('base64url'),
    iat: Date.now()
  });
}

function issueSignedGuestToken({
  connectionId,
  inviteToken,
  channelId = '',
  creatorId = '',
  verificationCode,
  guestDeviceId,
  guestDisplayName,
  creatorDisplayName = 'Your Partner'
}) {
  return signTokenPayload('ad_g2', {
    cid: String(connectionId),
    inv: String(inviteToken || ''),
    ch: String(channelId || buildChannelId(inviteToken, String(connectionId || ''))),
    uid: creatorId ? String(creatorId) : '',
    otp: String(verificationCode || '').slice(0, 6),
    otpHash: hashValue(String(verificationCode || '')),
    dev: String(guestDeviceId || ''),
    name: String(guestDisplayName || 'Meri Jaan').slice(0, 40),
    creator: String(creatorDisplayName || 'Your Partner').slice(0, 40),
    jti: randomBytes(18).toString('base64url'),
    iat: Date.now()
  });
}

function issueSignedHumanPassToken({ deviceId = '', clientIp = '' } = {}) {
  return signTokenPayload('ad_hp2', {
    dev: String(deviceId || '').slice(0, 64),
    ipHash: hashValue(String(clientIp || '')).slice(0, 16),
    verified: true,
    iat: Date.now(),
    exp: Date.now() + 2 * 60 * 60 * 1000
  });
}

function verifyHumanPassToken(req) {
  const rawPass = String(req?.headers?.['x-afterdark-human-pass'] || '').trim();
  if (!rawPass) return false;
  const parsed = verifyTokenPayload(rawPass, 'ad_hp2');
  if (!parsed || !parsed.verified) return false;
  if (parsed.exp && Number(parsed.exp) < Date.now()) return false;
  return true;
}

// =========================================================================
// ADAPTIVE TRAFFIC CONTROL & BOT DETECTION ENGINE (SERVER-SIDE v2.0.2.6)
// =========================================================================
const trafficTimestamps = [];
const clientTokenBuckets = new Map();
let peakRequestsPerMinute = 14;
let totalRequestsServed = 0;

const AUTOMATED_BOT_UA_REGEX =
  /\b(curl|wget|python-requests|scrapy|httpclient|go-http-client|libwww-perl|sqlmap|nikto|masscan|zgrab|phantomjs|slurp)\b/i;

function evaluateServerTraffic(req, action = '') {
  const now = Date.now();
  totalRequestsServed += 1;
  trafficTimestamps.push(now);
  while (trafficTimestamps.length > 0 && now - trafficTimestamps[0] > 60000) {
    trafficTimestamps.shift();
  }
  const rpm = trafficTimestamps.length;
  if (rpm > peakRequestsPerMinute) peakRequestsPerMinute = rpm;

  const mode =
    rpm > 360 ? 'SURGE_SHIELD_ACTIVE' : rpm > 160 ? 'ELEVATED' : 'NORMAL';
  const recommendedPollMs =
    mode === 'SURGE_SHIELD_ACTIVE' ? 4600 : mode === 'ELEVATED' ? 3400 : 2500;

  // Token-bucket per client IP/device with Priority Couple-Chat lane exemption
  const clientKey =
    String(req?.headers?.['x-device-id'] || req?.headers?.['x-forwarded-for'] || 'anon').slice(
      0,
      64
    );
  const priorityHeader = String(req?.headers?.['x-afterdark-priority'] || '');
  const isPriorityLane =
    priorityHeader === 'CRITICAL_CHAT' ||
    priorityHeader === 'AUTH_SESSION' ||
    action.includes('messages') ||
    action.includes('auth/') ||
    action.includes('invites') ||
    action.includes('approve') ||
    action.includes('security/verify-human');

  let bucket = clientTokenBuckets.get(clientKey);
  if (!bucket || now - bucket.lastRefill > 10000) {
    bucket = { tokens: 120, mutationCount: 0, lastRefill: now };
    clientTokenBuckets.set(clientKey, bucket);
  }
  if (!isPriorityLane) {
    bucket.tokens = Math.max(0, bucket.tokens - 1);
  }
  if (req?.method && req.method !== 'GET' && req.method !== 'OPTIONS') {
    bucket.mutationCount = (bucket.mutationCount || 0) + 1;
  }

  const ua = String(req?.headers?.['user-agent'] || '');
  const hasVerifiedPass = verifyHumanPassToken(req);
  const humanScoreHeader = req?.headers?.['x-afterdark-human-score'];
  const parsedHumanScore =
    humanScoreHeader !== undefined && humanScoreHeader !== ''
      ? Number(humanScoreHeader)
      : 80;

  const isAutomatedScraperUa = Boolean(ua && AUTOMATED_BOT_UA_REGEX.test(ua));
  const isMutationFlood = (bucket.mutationCount || 0) > 28;
  const isSurgeLowHumanScore = mode === 'SURGE_SHIELD_ACTIVE' && parsedHumanScore < 20;

  const botChallengeRequired =
    !hasVerifiedPass &&
    action !== 'security/verify-human' &&
    (isAutomatedScraperUa || isMutationFlood || isSurgeLowHumanScore);

  return {
    rpm,
    peakRpm: peakRequestsPerMinute,
    totalRequestsServed,
    mode,
    recommendedPollMs,
    isPriorityLane,
    hasVerifiedPass,
    botChallengeRequired,
    throttled: !isPriorityLane && bucket.tokens <= 0
  };
}

function parseAllowedCorsOriginsEnv() {
  return String(process.env.ALLOWED_CORS_ORIGINS || '')
    .split(',')
    .map((item) => item.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

export function resolveAllowedCorsOrigin(req) {
  const rawOrigin = String(req?.headers?.origin || '').trim();
  if (!rawOrigin) {
    return { originProvided: false, originAllowed: true, allowedOrigin: '' };
  }

  let parsedOrigin = null;
  try {
    parsedOrigin = new URL(rawOrigin);
  } catch {
    return { originProvided: true, originAllowed: false, allowedOrigin: '' };
  }

  const isNativeScheme = parsedOrigin.protocol === 'capacitor:' || parsedOrigin.protocol === 'ionic:';
  const normalizedOrigin = isNativeScheme
    ? `${parsedOrigin.protocol}//${parsedOrigin.host.toLowerCase()}`
    : parsedOrigin.origin;
  if (!normalizedOrigin || normalizedOrigin === 'null') {
    return { originProvided: true, originAllowed: false, allowedOrigin: '' };
  }
  const reqHostHeader = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();

  // 1. Exact same-origin match against incoming Host / X-Forwarded-Host
  if (reqHostHeader && parsedOrigin.host.toLowerCase() === reqHostHeader) {
    return { originProvided: true, originAllowed: true, allowedOrigin: normalizedOrigin };
  }

  // 2. Canonical AFTERDARK web, legacy guest portal, and Capacitor native origins
  const staticAllowedOrigins = new Set([
    'https://afterdark-social-universe.vercel.app',
    'https://afterdark-guest-connector.onrender.com',
    'capacitor://localhost',
    'ionic://localhost',
    'https://localhost',
    'http://localhost',
    ...parseAllowedCorsOriginsEnv()
  ]);
  if (staticAllowedOrigins.has(normalizedOrigin)) {
    return { originProvided: true, originAllowed: true, allowedOrigin: normalizedOrigin };
  }

  // 3. Project-scoped Vercel preview deployments only (never wildcard *.vercel.app)
  if (/^https:\/\/afterdark-social-universe(?:-[a-z0-9-]+)?\.vercel\.app$/i.test(normalizedOrigin)) {
    return { originProvided: true, originAllowed: true, allowedOrigin: normalizedOrigin };
  }

  // 4. Local development loopback origins
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d{2,5})?$/i.test(normalizedOrigin)) {
    return { originProvided: true, originAllowed: true, allowedOrigin: normalizedOrigin };
  }

  return { originProvided: true, originAllowed: false, allowedOrigin: '' };
}

function setCorsHeaders(req, res, trafficInfo = null) {
  const corsDecision = resolveAllowedCorsOrigin(req);
  res.setHeader('Vary', 'Origin');
  if (corsDecision.originProvided && corsDecision.originAllowed && corsDecision.allowedOrigin) {
    res.setHeader('Access-Control-Allow-Origin', corsDecision.allowedOrigin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Requested-With, Accept, X-Device-Id, X-Client-Ip, X-User-Email, X-User-Hash, X-User-Name, X-Auth-Bridge, X-Bridge-Secret, X-AfterDark-Version, X-AfterDark-Priority, X-AfterDark-Human-Pass, X-AfterDark-Human-Score, CF-Turnstile-Response'
  );
  res.setHeader(
    'Access-Control-Expose-Headers',
    'X-AfterDark-Version, X-AfterDark-Traffic-Mode, X-AfterDark-Poll-Ms, X-AfterDark-Rpm, X-AfterDark-Bot-Challenge'
  );
  // Anti-Sniffing, Anti-Clickjacking & Zero Referrer Leakage for Private Invite Tokens
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(self), microphone=(self)');
  res.setHeader('X-AfterDark-Version', APP_VERSION);
  if (trafficInfo) {
    res.setHeader('X-AfterDark-Traffic-Mode', trafficInfo.mode);
    res.setHeader('X-AfterDark-Poll-Ms', String(trafficInfo.recommendedPollMs));
    res.setHeader('X-AfterDark-Rpm', String(trafficInfo.rpm));
    if (trafficInfo.botChallengeRequired) {
      res.setHeader('X-AfterDark-Bot-Challenge', 'required');
    }
  }
  return corsDecision;
}

function getClientIp(req, body = {}) {
  if (body?.clientIp) return String(body.clientIp).trim();
  const headerIp =
    req?.headers?.['x-client-ip'] ||
    req?.headers?.['cf-connecting-ip'] ||
    req?.headers?.['x-real-ip'] ||
    req?.headers?.['x-forwarded-for'];
  if (headerIp) {
    return String(headerIp).split(',')[0].trim();
  }
  return String(req?.socket?.remoteAddress || '').trim();
}

function getRequestDeviceId(req, body = {}) {
  return String(req?.headers?.['x-device-id'] || body?.deviceId || '').trim();
}

function json(res, status, payload, req = null) {
  setCorsHeaders(req, res);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function hashValue(value) {
  return createHash('sha256').update(String(value || '')).digest('hex');
}

function randomToken(bytes = 24) {
  return randomBytes(bytes).toString('base64url');
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') {
    return sanitizeInputValue(req.body);
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  if (!chunks.length) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return sanitizeInputValue(parsed);
  } catch {
    return {};
  }
}

function extractBearerToken(req) {
  const header = String(req.headers?.authorization || '');
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (match) return match[1].trim();
  const guestHeader = String(req.headers?.['x-guest-session'] || '').trim();
  return guestHeader;
}

async function getCreatorFromRequest(req, db) {
  const rawToken = extractBearerToken(req);
  if (!rawToken) return null;
  const tokenHash = hashValue(rawToken);

  // Check if token was explicitly revoked on logout
  const revoked = await db.collection('revoked_sessions').findOne({ tokenHash });
  if (revoked) return null;

  let session = await db.collection('sessions').findOne({
    tokenHash
  });
  let user = null;
  if (session) {
    const userId =
      session.userId instanceof ObjectId
        ? session.userId
        : /^[a-fA-F0-9]{24}$/.test(String(session.userId))
        ? new ObjectId(String(session.userId))
        : session.userId;
    user = await db.collection('users').findOne({ _id: userId });
  }

  // Stateless serverless container rehydration ONLY via cryptographically signed HMAC token (never via spoofable headers!)
  if (!user) {
    const verifiedPayload = verifyTokenPayload(rawToken, 'ad_s2');
    if (verifiedPayload && verifiedPayload.uid && (verifiedPayload.email || verifiedPayload.emailHash)) {
      const targetId = /^[a-fA-F0-9]{24}$/.test(String(verifiedPayload.uid))
        ? new ObjectId(String(verifiedPayload.uid))
        : verifiedPayload.uid;
      user =
        (await db.collection('users').findOne({ _id: targetId })) ||
        (verifiedPayload.email
          ? await db.collection('users').findOne({ email: verifiedPayload.email })
          : null) ||
        (verifiedPayload.emailHash
          ? await db.collection('users').findOne({ emailHash: verifiedPayload.emailHash })
          : null);

      if (!user) {
        const nowIso = new Date().toISOString();
        const fallbackEmail =
          verifiedPayload.email ||
          verifiedPayload.maskedEmail ||
          `shield_${String(verifiedPayload.uid).slice(0, 8)}@afterdark.group`;
        await db.collection('users').insertOne({
          _id: targetId,
          email: fallbackEmail,
          emailHash: verifiedPayload.emailHash || (verifiedPayload.email ? hashValue(verifiedPayload.email) : ''),
          maskedEmail: verifiedPayload.maskedEmail || maskEmailAddress(fallbackEmail),
          groupAlias: verifiedPayload.groupAlias || '',
          privacyShield: verifiedPayload.privacyShield !== false,
          displayName: verifiedPayload.name || 'Creator',
          handle: verifiedPayload.name || 'Creator',
          createdAt: nowIso
        });
        user = await db.collection('users').findOne({ _id: targetId });
      }
      if (user) {
        await db.collection('sessions').insertOne({
          userId: user._id,
          tokenHash,
          createdAt: new Date().toISOString()
        });
      }
    }
  }

  if (!user) return null;

  // Anti-Contamination Check: If client sent an X-User-Email or X-User-Hash header, it MUST match the authenticated session's owner!
  const headerEmail = String(req.headers?.['x-user-email'] || '').trim().toLowerCase();
  const userMasked = user.maskedEmail || (user.email ? maskEmailAddress(user.email) : '');
  if (
    headerEmail &&
    user.email &&
    headerEmail !== String(user.email).toLowerCase() &&
    headerEmail !== userMasked.toLowerCase()
  ) {
    return null;
  }
  const headerHash = String(req.headers?.['x-user-hash'] || '').trim().toLowerCase();
  const actualHash = user.emailHash || (user.email ? hashValue(user.email) : '');
  if (headerHash && actualHash && headerHash !== actualHash) {
    return null;
  }

  return {
    id: user._id.toString(),
    _id: user._id,
    email: user.email,
    maskedEmail: userMasked,
    emailHash: actualHash,
    groupAlias: user.groupAlias || '',
    privacyShield: Boolean(user.privacyShield),
    displayName: user.displayName || user.handle || 'Jaan'
  };
}

async function getGuestFromRequest(req, db) {
  const rawToken = extractBearerToken(req);
  if (!rawToken) return null;
  const tokenHash = hashValue(rawToken);
  const verifiedGuest = verifyTokenPayload(rawToken, 'ad_g2');

  // Check revocation tombstones FIRST so a revoked room can NEVER be resurrected or accessed!
  if (verifiedGuest) {
    const tokenChannel =
      verifiedGuest.ch ||
      buildChannelId(verifiedGuest.inv || verifiedGuest.otp, String(verifiedGuest.cid || ''));
    const revoked = await isRoomRevoked(db, {
      inviteToken: verifiedGuest.inv || '',
      tokenHash: verifiedGuest.inv ? hashValue(verifiedGuest.inv) : '',
      connectionId: verifiedGuest.cid ? String(verifiedGuest.cid) : '',
      channelId: tokenChannel
    });
    if (revoked) {
      return {
        revoked: true,
        error: 'This private room has been revoked and permanently closed by your partner.'
      };
    }
  }

  let guestSession = await db.collection('guest_sessions').findOne({ tokenHash });
  let connection = null;

  if (guestSession) {
    const connectionId =
      guestSession.connectionId instanceof ObjectId
        ? guestSession.connectionId
        : /^[a-fA-F0-9]{24}$/.test(String(guestSession.connectionId))
        ? new ObjectId(String(guestSession.connectionId))
        : guestSession.connectionId;
    connection = await db.collection('connections').findOne({ _id: connectionId });
  }

  // Cold-start rehydration: if guest_sessions or connections doc is missing on a cold instance,
  // verify against persistent invites & revoked_rooms and rehydrate preserving creatorId & channelId.
  if (!connection && verifiedGuest && verifiedGuest.cid) {
    let existingInvite = null;
    if (verifiedGuest.inv) {
      existingInvite = await db.collection('invites').findOne({
        $or: [{ inviteToken: verifiedGuest.inv }, { tokenHash: hashValue(verifiedGuest.inv) }]
      });
      if (existingInvite && existingInvite.status === 'revoked') {
        return {
          revoked: true,
          error: 'This private room has been revoked and permanently closed by your partner.'
        };
      }
      if (
        existingInvite &&
        existingInvite.status === 'pending' &&
        existingInvite.expiresAt &&
        new Date(existingInvite.expiresAt).getTime() < Date.now()
      ) {
        return {
          expired: true,
          error: 'This invitation has expired. Please ask your partner for a fresh link.'
        };
      }
    }

    const cid = /^[a-fA-F0-9]{24}$/.test(String(verifiedGuest.cid))
      ? new ObjectId(String(verifiedGuest.cid))
      : verifiedGuest.cid;
    connection = await db.collection('connections').findOne({ _id: cid });
    if (!connection && verifiedGuest.inv) {
      connection = await db.collection('connections').findOne({
        inviteToken: verifiedGuest.inv
      });
    }

    if (!connection) {
      const nowIso = new Date().toISOString();
      const channelId =
        existingInvite?.channelId ||
        verifiedGuest.ch ||
        buildChannelId(verifiedGuest.inv || verifiedGuest.otp, String(cid));
      const resolvedCreatorId =
        existingInvite?.creatorId ||
        (verifiedGuest.uid && /^[a-fA-F0-9]{24}$/.test(String(verifiedGuest.uid))
          ? new ObjectId(String(verifiedGuest.uid))
          : verifiedGuest.uid || null);
      const rehydratedDoc = {
        _id: cid,
        creatorId: resolvedCreatorId,
        creatorDisplayName:
          existingInvite?.creatorDisplayName || verifiedGuest.creator || 'Your Partner',
        guestDisplayName: verifiedGuest.name || existingInvite?.guestDisplayName || 'Meri Jaan',
        guestDeviceId: verifiedGuest.dev || existingInvite?.guestDeviceId || '',
        recipientHint: existingInvite?.recipientHint || verifiedGuest.name || 'Meri Jaan',
        inviteId: existingInvite?._id || null,
        inviteToken: existingInvite?.inviteToken || verifiedGuest.inv || '',
        tokenHash:
          existingInvite?.tokenHash || (verifiedGuest.inv ? hashValue(verifiedGuest.inv) : ''),
        verificationCode: existingInvite?.verificationCode || verifiedGuest.otp || '',
        codeHash:
          existingInvite?.codeHash || (verifiedGuest.otp ? hashValue(verifiedGuest.otp) : ''),
        channelId,
        creatorPublicKeyJwk: existingInvite?.creatorPublicKeyJwk || null,
        status: 'active',
        createdAt: existingInvite?.approvedAt || nowIso,
        approvedAt: existingInvite?.approvedAt || nowIso
      };
      await db.collection('connections').updateOne(
        { _id: cid },
        { $setOnInsert: rehydratedDoc },
        { upsert: true }
      );
      connection = await db.collection('connections').findOne({ _id: cid });
      if (existingInvite && !existingInvite.connectionId && connection) {
        await db.collection('invites').updateOne(
          { _id: existingInvite._id },
          { $set: { connectionId: connection._id, channelId, status: 'active' } }
        );
      }
    }

    if (connection && connection.status === 'active') {
      guestSession = {
        tokenHash,
        connectionId: connection._id,
        inviteToken: verifiedGuest.inv || connection.inviteToken || '',
        guestDeviceId: verifiedGuest.dev || connection.guestDeviceId || '',
        guestDisplayName: verifiedGuest.name || connection.guestDisplayName || 'Meri Jaan'
      };
      await db.collection('guest_sessions').updateOne(
        { tokenHash },
        {
          $setOnInsert: {
            ...guestSession,
            verificationCode: verifiedGuest.otp || connection.verificationCode || '',
            channelId: connection.channelId || '',
            createdAt: new Date().toISOString()
          }
        },
        { upsert: true }
      );
    }
  }

  if (!connection) {
    // Unsigned or unknown token — return null (401) rather than falsely claiming the room was revoked
    return null;
  }

  if (connection.status !== 'active') {
    return {
      revoked: true,
      error: 'This private room has been revoked and permanently closed by your partner.'
    };
  }

  const connRevoked = await isRoomRevoked(db, {
    inviteToken: connection.inviteToken || '',
    tokenHash: connection.tokenHash || (connection.inviteToken ? hashValue(connection.inviteToken) : ''),
    connectionId: connection._id.toString(),
    channelId: connection.channelId || ''
  });
  if (connRevoked) {
    return {
      revoked: true,
      error: 'This private room has been revoked and permanently closed by your partner.'
    };
  }

  // Enforce 1-on-1 Device Lock: A 3rd device cannot use or hijack an active guest session!
  const reqDeviceId = getRequestDeviceId(req);
  const boundDeviceId = connection.guestDeviceId || guestSession?.guestDeviceId || '';
  if (boundDeviceId && reqDeviceId && boundDeviceId !== reqDeviceId) {
    return {
      intrusionBlocked: true,
      error:
        '🛡️ Security Shield: This 1-on-1 room is locked to the paired partner device. No third device can enter in between!'
    };
  }

  return {
    guestSession,
    connection,
    guestDisplayName: guestSession?.guestDisplayName || connection.guestDisplayName || 'Meri Jaan'
  };
}

function buildChannelId(inviteToken, fallbackId = '') {
  const seed = String(inviteToken || fallbackId || 'couple').replace(/[^a-zA-Z0-9]/g, '');
  return `chan_${seed.slice(0, 14) || 'private'}`;
}

function verifyOtpMatchesInvite(invite, suppliedOtp) {
  if (!invite || !suppliedOtp || suppliedOtp.length !== 6) return false;
  const suppliedHash = hashValue(suppliedOtp);
  if (invite.codeHash && typeof invite.codeHash === 'string' && invite.codeHash.length === suppliedHash.length) {
    try {
      return timingSafeEqual(Buffer.from(invite.codeHash), Buffer.from(suppliedHash));
    } catch {
      // fall through to direct comparison
    }
  }
  if (invite.verificationCode) {
    return String(invite.verificationCode).trim() === suppliedOtp;
  }
  return false;
}

function formatConnectionForCreator(conn) {
  const peer = conn.guestDisplayName || conn.recipientHint || 'Meri Jaan';
  const idStr = conn._id.toString();
  return {
    id: idStr,
    creatorId: conn.creatorId ? conn.creatorId.toString() : '',
    channelId: conn.channelId || buildChannelId(conn.inviteToken, idStr),
    paired: (conn.status || 'active') === 'active',
    status: conn.status || 'active',
    creatorDisplayName: conn.creatorDisplayName || 'Creator',
    peerDisplayName: peer,
    guestDisplayName: peer,
    handle: peer,
    role: 'creator',
    inviteToken: conn.inviteToken || '',
    verificationCode: conn.verificationCode || '',
    creatorPublicKeyJwk: conn.creatorPublicKeyJwk || null,
    guestPublicKeyJwk: conn.guestPublicKeyJwk || null,
    createdAt: conn.createdAt,
    approvedAt: conn.approvedAt || conn.createdAt
  };
}

function formatConnectionForGuest(conn) {
  const creator = conn.creatorDisplayName || 'Tumhari Jaan';
  const guest = conn.guestDisplayName || conn.recipientHint || 'Meri Jaan';
  const idStr = conn._id.toString();
  return {
    id: idStr,
    creatorId: conn.creatorId ? conn.creatorId.toString() : '',
    channelId: conn.channelId || buildChannelId(conn.inviteToken, idStr),
    paired: (conn.status || 'active') === 'active',
    status: conn.status || 'active',
    creatorDisplayName: creator,
    guestDisplayName: guest,
    peerDisplayName: creator,
    handle: creator,
    role: 'invitee',
    inviteToken: conn.inviteToken || '',
    verificationCode: conn.verificationCode || '',
    creatorPublicKeyJwk: conn.creatorPublicKeyJwk || null,
    guestPublicKeyJwk: conn.guestPublicKeyJwk || null,
    createdAt: conn.createdAt,
    approvedAt: conn.approvedAt || conn.createdAt
  };
}

// TRUE ZERO-KNOWLEDGE MESSAGE FORMATTER: Never decrypts client E2EE ciphertext on the server!
async function formatMessageDocAsync(m, defaultRole = 'creator', verificationCode = '') {
  const rawBody = m.body || m.text || '';
  const e2eeCiphertext = m.e2eeCiphertext || (isE2eeCiphertext(rawBody) ? rawBody : '');
  let displayBody = rawBody;

  // Only decrypt if the server itself encrypted a legacy non-E2EE plaintext API request at rest.
  // Client-side zero-knowledge ciphertexts (`!m.serverEncryptedAtRest`) are ALWAYS relayed verbatim!
  if (m.serverEncryptedAtRest === true && isE2eeCiphertext(rawBody) && verificationCode) {
    try {
      const dec = await decryptChatMessage(rawBody, {
        verificationCode,
        channelId: m.channelId || '',
        senderRole: m.senderRole || defaultRole
      });
      if (dec.verified && !dec.locked && dec.plaintext) {
        displayBody = dec.plaintext;
      }
    } catch {
      // keep rawBody
    }
  }

  return {
    id: m._id.toString(),
    channelId: m.channelId || '',
    senderRole: m.senderRole || defaultRole,
    senderName: m.senderName || '',
    body: displayBody,
    text: displayBody,
    e2eeCiphertext,
    e2ee: Boolean(m.e2ee || isE2eeCiphertext(e2eeCiphertext) || isE2eeCiphertext(rawBody)),
    e2eeAlg: m.e2eeAlg || 'ECDH-P256-HKDF-SHA256-AES-256-GCM',
    keyFingerprint:
      m.keyFingerprint || (verificationCode ? deriveE2eeFingerprint(verificationCode) : ''),
    orderMeta: m.orderMeta || null,
    photoMeta: m.photoMeta || null,
    voiceMeta: m.voiceMeta || null,
    dateMeta: m.dateMeta || null,
    memeMeta: m.memeMeta || null,
    reactions: m.reactions && typeof m.reactions === 'object' ? m.reactions : {},
    seenAt: m.seenAt || null,
    createdAt: m.createdAt
  };
}

export default async function handler(req, res) {
  const corsDecision = setCorsHeaders(req, res);
  if (req.method === 'OPTIONS') {
    if (corsDecision.originProvided && !corsDecision.originAllowed) {
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.end(JSON.stringify({ error: 'Origin not allowed.' }));
    }
    res.statusCode = 204;
    return res.end();
  }

  try {
    // Fail securely in production if mandatory session signing secret or persistent MongoDB is missing
    getSessionSigningKey();
    const db = await getLocalDatabase();
    const url = new URL(req.url || '/api', 'http://localhost:3000');
    const parts = url.pathname
      .replace(/^\/api\/?/, '')
      .split('/')
      .filter(Boolean)
      .map((part) => decodeURIComponent(part));
    const action = parts.join('/');

    const trafficInfo = evaluateServerTraffic(req, action);
    setCorsHeaders(req, res, trafficInfo);

    if (trafficInfo.throttled) {
      return json(
        res,
        429,
        {
          error: 'Traffic Surge Shield Active: Coalescing background requests. Priority Couple Chat remains 100% open.',
          traffic: trafficInfo
        },
        req
      );
    }

    if (action === 'health' && req.method === 'GET') {
      return json(
        res,
        200,
        {
          ok: true,
          version: APP_VERSION,
          versionTag: APP_VERSION_TAG,
          codename: APP_VERSION_CODENAME,
          service: 'afterdark-hyderabad-couples',
          storage: getActiveStorageMode(),
          e2ee: 'ECDH-P256-HKDF-AES-256-GCM',
          indianBrandsCount: brandCatalog.length,
          traffic: trafficInfo
        },
        req
      );
    }

    // Real-time Server-Sent Events stream for instant E2EE message & revocation push
    if (action === 'stream' && req.method === 'GET') {
      const targetChannelId = String(url.searchParams.get('channelId') || '').trim();
      const queryToken = String(url.searchParams.get('token') || '').trim();
      const role = String(url.searchParams.get('role') || 'creator').trim();
      if (!targetChannelId || !queryToken) {
        return json(res, 401, { error: 'Channel ID and session token are required for live stream.' }, req);
      }

      const authReq = {
        headers: {
          ...req.headers,
          authorization: `Bearer ${queryToken}`
        }
      };

      let authorized = false;
      if (role === 'guest') {
        const gCtx = await getGuestFromRequest(authReq, db);
        if (gCtx && !gCtx.revoked && !gCtx.intrusionBlocked && gCtx.connection) {
          const connCh = gCtx.connection.channelId || buildChannelId(gCtx.connection.inviteToken, gCtx.connection._id.toString());
          authorized = connCh === targetChannelId || gCtx.connection._id.toString() === targetChannelId;
        }
      } else {
        const cCtx = await getCreatorFromRequest(authReq, db);
        if (cCtx) {
          const ownConn = await db.collection('connections').findOne({
            creatorId: cCtx._id,
            status: 'active',
            $or: [{ channelId: targetChannelId }]
          });
          authorized = Boolean(ownConn);
        }
      }

      if (!authorized) {
        return json(res, 403, { error: 'Unauthorized live stream subscription.' }, req);
      }

      setCorsHeaders(req, res, trafficInfo);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.write(`data: ${JSON.stringify({ type: 'connected', channelId: targetChannelId })}\n\n`);

      const unsub = subscribeChannelSse(targetChannelId, res);
      const keepAlive = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          clearInterval(keepAlive);
          unsub();
        }
      }, 20000);

      req.on('close', () => {
        clearInterval(keepAlive);
        unsub();
      });
      return;
    }

    if ((action === 'version' || action === 'traffic/status') && req.method === 'GET') {
      return json(
        res,
        200,
        {
          ok: true,
          version: APP_VERSION,
          versionTag: APP_VERSION_TAG,
          codename: APP_VERSION_CODENAME,
          indianBrandsCount: brandCatalog.length,
          traffic: trafficInfo
        },
        req
      );
    }

    if (action === 'guest-repo/manifest' && req.method === 'GET') {
      return json(
        res,
        200,
        {
          canonicalGuestUrl: 'https://afterdark-social-universe.vercel.app/guest',
          deploymentMode: 'single-vercel-origin',
          features: [
            'Private 1-on-1 encrypted chat with 6-digit OTP & optional passphrase lock',
            'Instant custom QR code and shareable guest invite link',
            'Contextual Indian brand discovery and direct partner links',
            'Peer-to-peer partner UPI gifting via user-entered recipient UPI ID'
          ]
        },
        req
      );
    }

    const body = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)
      ? await readBody(req)
      : {};

    // -------------------------------------------------------------------------
    // 0A. FLIRTY HUMAN VERIFICATION & CLOUDFLARE TURNSTILE BOT SHIELD
    // -------------------------------------------------------------------------
    if (action === 'security/verify-human' && req.method === 'POST') {
      const selectedOptionId = String(body.selectedOptionId || '').trim();
      const holdDurationMs = Number(body.holdDurationMs || 0);
      const cfTurnstileToken = String(
        body.cfTurnstileToken || req?.headers?.['cf-turnstile-response'] || ''
      ).trim();

      let turnstileVerified = false;
      if (cfTurnstileToken && process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY) {
        try {
          const cfRes = await fetch(
            'https://challenges.cloudflare.com/turnstile/v0/siteverify',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                secret: process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY,
                response: cfTurnstileToken
              })
            }
          );
          const cfJson = await cfRes.json();
          turnstileVerified = Boolean(cfJson?.success);
        } catch {
          turnstileVerified = false;
        }
      }

      const flirtyVibePassed =
        selectedOptionId === 'human_1' && holdDurationMs >= 800;

      if (!flirtyVibePassed && !turnstileVerified) {
        return json(
          res,
          403,
          {
            ok: false,
            requiresFlirtyChallenge: true,
            error:
              'Arre! Woh robotic option tha 😂 Asli romantic human option choose karke ♥ hold karo!'
          },
          req
        );
      }

      const deviceId = getRequestDeviceId(req, body);
      const clientIp = getClientIp(req, body);
      const humanPassToken = issueSignedHumanPassToken({ deviceId, clientIp });

      // Reset client mutation bucket upon passing human verification
      const clientKey = String(
        req?.headers?.['x-device-id'] || req?.headers?.['x-forwarded-for'] || 'anon'
      ).slice(0, 64);
      clientTokenBuckets.set(clientKey, {
        tokens: 120,
        mutationCount: 0,
        lastRefill: Date.now()
      });

      return json(
        res,
        200,
        {
          ok: true,
          verified: true,
          humanPassToken,
          message: 'Romantic Human Vibe Verified ♥ Welcome back to the private lounge!'
        },
        req
      );
    }

    if (trafficInfo.botChallengeRequired) {
      res.setHeader('X-AfterDark-Bot-Challenge', 'required');
      return json(
        res,
        429,
        {
          requiresFlirtyChallenge: true,
          error:
            'Hold up, Handsome / Gorgeous! 😘 Sudden traffic rush or bot pattern detected — complete the 1-second Romantic Vibe Check to continue ♥'
        },
        req
      );
    }

    // -------------------------------------------------------------------------
    // 0. PRIVATE LOCAL IN-CHAT BRAND & FLIRT LINE ANALYZER (Zero External AI API)
    // -------------------------------------------------------------------------
    if (action === 'ai/analyze-chat' && req.method === 'POST') {
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const draftText = String(body.draftText || '');
      const viewerRole = body.viewerRole === 'guest' ? 'guest' : 'creator';
      const localInsight = analyzeChatContextLocally(messages, draftText, viewerRole);
      return json(res, 200, { insight: localInsight, source: 'contextual-engine' }, req);
    }

    if (action === 'ai/discover-date-spots' && req.method === 'POST') {
      const requestedCity = String(body.city || 'Hyderabad').trim();
      const cityKey =
        Object.keys(CITY_PROFILES).find(
          (k) => k.toLowerCase() === requestedCity.toLowerCase()
        ) ||
        (requestedCity.toLowerCase().includes('bihar') || requestedCity.toLowerCase().includes('patna')
          ? 'Patna'
          : 'Hyderabad');
      const profile = CITY_PROFILES[cityKey] || CITY_PROFILES.Hyderabad;

      const fallbackSpots = (profile.cafesAndSpots || []).map((spot) => ({
        name: spot.name,
        vibe: `${spot.tier} · ${spot.area}`,
        highlight: `${spot.cuisine} (${spot.avgForTwo} · ${spot.rating})`,
        mapsUrl: spot.mapsUrl,
        bookingUrl: spot.bookingUrl
      }));

      return json(res, 200, { spots: fallbackSpots, city: cityKey, source: 'curated-city' }, req);
    }

    // -------------------------------------------------------------------------
    // 1. CREATOR AUTH: /api/auth/signup, /api/auth/login, /api/auth/logout
    // -------------------------------------------------------------------------
    if ((action === 'auth/signup' || action === 'register') && req.method === 'POST') {
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const clientIp = getClientIp(req, body);
      const lockoutKey = `auth:${email}:${clientIp}`;
      const lockStatus = checkSecurityLockout(lockoutKey, 6);
      if (lockStatus.locked) {
        return json(
          res,
          429,
          {
            error: `🔒 Security Shield: Too many failed attempts. Please wait ${Math.ceil(
              lockStatus.retryAfterSec / 60
            )} minutes before trying again.`
          },
          req
        );
      }

      const displayName =
        String(body.displayName || body.handle || '')
          .trim()
          .slice(0, 40) ||
        email.split('@')[0] ||
        'Hyderabadi Jaan';

      if (!email || !email.includes('@')) {
        return json(res, 400, { error: 'Please enter a valid email address.' }, req);
      }
      if (password.length < 8) {
        return json(res, 400, { error: 'Password must be at least 8 characters.' }, req);
      }

      const existing = await db.collection('users').findOne({ email });
      if (existing) {
        // NEVER allow passwordless login into an existing account via signup!
        if (!existing.passwordHash) {
          recordSecurityFailure(lockoutKey);
          return json(
            res,
            409,
            {
              error:
                'An account with this email already exists. Please sign in with your linked account or password.'
            },
            req
          );
        }
        const [salt, storedHash] = String(existing.passwordHash).split(':');
        const derived = (await scrypt(password, salt, 64)).toString('hex');
        if (
          !storedHash ||
          storedHash.length !== derived.length ||
          !timingSafeEqual(Buffer.from(storedHash), Buffer.from(derived))
        ) {
          recordSecurityFailure(lockoutKey);
          return json(
            res,
            409,
            {
              error:
                'An account with this email already exists. Switch to "Sign In" and enter your correct password.'
            },
            req
          );
        }
        clearSecurityFailures(lockoutKey);
        const name = existing.displayName || displayName;
        const sessionToken = issueSignedCreatorToken({
          _id: existing._id,
          email: existing.email,
          displayName: name
        });
        await db.collection('sessions').insertOne({
          tokenHash: hashValue(sessionToken),
          userId: existing._id,
          createdAt: new Date().toISOString()
        });
        return json(
          res,
          200,
          {
            sessionToken,
            user: {
              id: existing._id.toString(),
              email: existing.email,
              displayName: name,
              handle: name
            }
          },
          req
        );
      }

      const salt = randomBytes(16).toString('hex');
      const derived = (await scrypt(password, salt, 64)).toString('hex');
      const created = await db.collection('users').insertOne({
        email,
        displayName,
        handle: displayName,
        passwordHash: `${salt}:${derived}`,
        createdAt: new Date().toISOString()
      });

      const sessionToken = issueSignedCreatorToken({
        _id: created.insertedId,
        email,
        displayName
      });
      await db.collection('sessions').insertOne({
        tokenHash: hashValue(sessionToken),
        userId: created.insertedId,
        createdAt: new Date().toISOString()
      });

      return json(
        res,
        201,
        {
          sessionToken,
          user: {
            id: created.insertedId.toString(),
            email,
            displayName,
            handle: displayName
          }
        },
        req
      );
    }

    if ((action === 'auth/login' || action === 'login') && req.method === 'POST') {
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const clientIp = getClientIp(req, body);
      const lockoutKey = `auth:${email}:${clientIp}`;
      const lockStatus = checkSecurityLockout(lockoutKey, 6);
      if (lockStatus.locked) {
        return json(
          res,
          429,
          {
            error: `🔒 Security Shield: Too many failed sign-in attempts. Please wait ${Math.ceil(
              lockStatus.retryAfterSec / 60
            )} minutes before trying again.`
          },
          req
        );
      }

      let user = await db.collection('users').findOne({ email });

      // Optional store-review account provisioning. Credentials must be configured
      // as server-side environment variables; never hardcode reviewer passwords.
      const reviewerEmail = String(process.env.AFTERDARK_REVIEWER_EMAIL || '').trim().toLowerCase();
      const reviewerPassword = String(process.env.AFTERDARK_REVIEWER_PASSWORD || '');
      if (!user && reviewerEmail && reviewerPassword && email === reviewerEmail && password === reviewerPassword) {
        const salt = randomBytes(16).toString('hex');
        const derived = (await scrypt(password, salt, 64)).toString('hex');
        const created = await db.collection('users').insertOne({
          email,
          displayName: 'Store Reviewer',
          handle: 'Store Reviewer',
          passwordHash: `${salt}:${derived}`,
          createdAt: new Date().toISOString()
        });
        user = await db.collection('users').findOne({ _id: created.insertedId });
      }

      if (!user || !user.passwordHash) {
        recordSecurityFailure(lockoutKey);
        return json(
          res,
          401,
          { error: 'Account not found. Switch to "Create Account" to join!' },
          req
        );
      }

      const [salt, storedHash] = String(user.passwordHash).split(':');
      const derived = (await scrypt(password, salt, 64)).toString('hex');
      if (
        !storedHash ||
        storedHash.length !== derived.length ||
        !timingSafeEqual(Buffer.from(storedHash), Buffer.from(derived))
      ) {
        recordSecurityFailure(lockoutKey);
        return json(res, 401, { error: 'Incorrect password. Please try again.' }, req);
      }

      clearSecurityFailures(lockoutKey);
      const name = user.displayName || user.handle || 'Jaan';
      const sessionToken = issueSignedCreatorToken({
        _id: user._id,
        email: user.email,
        displayName: name
      });
      await db.collection('sessions').insertOne({
        tokenHash: hashValue(sessionToken),
        userId: user._id,
        createdAt: new Date().toISOString()
      });

      return json(
        res,
        200,
        {
          sessionToken,
          user: {
            id: user._id.toString(),
            email: user.email,
            displayName: name,
            handle: name,
            photoURL: user.photoURL || '',
            authProvider: user.authProvider || 'password'
          }
        },
        req
      );
    }

    // Public Firebase Client Config Discovery (reads VITE_FIREBASE_* or provisioned firebase-applet-config.json; never exposes server secrets)
    if (action === 'auth/firebase-config' && req.method === 'GET') {
      const cfg = loadFirebaseAppletConfig();
      const apiKey = String(process.env.VITE_FIREBASE_API_KEY || cfg.apiKey || '').trim();
      const projectId = String(
        process.env.VITE_FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID || cfg.projectId || ''
      ).trim();
      const authDomain = String(
        process.env.VITE_FIREBASE_AUTH_DOMAIN ||
          cfg.authDomain ||
          (projectId ? `${projectId}.firebaseapp.com` : '')
      ).trim();
      const appId = String(process.env.VITE_FIREBASE_APP_ID || cfg.appId || '').trim();
      const forwardedHost = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').trim();
      const forwardedProto = String(req?.headers?.['x-forwarded-proto'] || 'https').split(',')[0].trim();
      const requestOrigin =
        forwardedHost && !/^localhost(:\d+)?$/i.test(forwardedHost)
          ? `${forwardedProto}://${forwardedHost}`.replace('://ais-dev-', '://ais-pre-')
          : '';
      const authBridgeOrigin = String(
        process.env.AUTH_BRIDGE_ORIGIN || requestOrigin || ''
      ).trim();
      return json(
        res,
        200,
        {
          configured: Boolean(apiKey && projectId),
          config: {
            apiKey,
            authDomain,
            projectId,
            appId
          },
          authBridgeOrigin,
          googleGroupShield: {
            enabled: true,
            privacyMaskDefault: true,
            policyActive: Boolean(
              process.env.ALLOWED_GOOGLE_GROUP_EMAILS || process.env.ALLOWED_EMAIL_DOMAINS
            )
          }
        },
        req
      );
    }

    // Shared helper logic for Privacy-Masked Google Authentication (used by /auth/google and /auth/bridge/complete)
    async function authenticateVerifiedGoogleClaims(verifiedClaims, { hideEmail = true, groupAlias = '' } = {}) {
      const email = verifiedClaims.email;
      const googleUid = verifiedClaims.uid;
      const photoURL = verifiedClaims.photoURL;
      const displayName = verifiedClaims.displayName;

      const allowed = isAllowedByGoogleGroupPolicy(email, {
        allowedGroupEmails: process.env.ALLOWED_GOOGLE_GROUP_EMAILS || '',
        allowedDomains: process.env.ALLOWED_EMAIL_DOMAINS || ''
      });
      if (!allowed) {
        const policyErr = new Error(
          'Access restricted: your Google account is not in the configured Google Group or domain allowlist.'
        );
        policyErr.statusCode = 403;
        throw policyErr;
      }

      const emailHash = hashValue(email);
      const maskedEmail = maskEmailAddress(email);
      const cleanGroupAlias = normalizeGoogleGroupEmail(groupAlias);
      const privacyShield = hideEmail !== false;

      let user =
        (await db.collection('users').findOne({ googleUid })) ||
        (await db.collection('users').findOne({ emailHash })) ||
        (await db.collection('users').findOne({ email }));
      const nowIso = new Date().toISOString();
      const resolvedGroupAlias =
        cleanGroupAlias || user?.groupAlias || derivePrivateGroupHandle(googleUid || emailHash);

      if (!user) {
        const created = await db.collection('users').insertOne({
          email,
          emailHash,
          maskedEmail,
          groupAlias: resolvedGroupAlias,
          privacyShield,
          displayName,
          handle: displayName,
          googleUid,
          photoURL,
          authProvider: 'google',
          emailVerified: true,
          createdAt: nowIso
        });
        user = {
          _id: created.insertedId,
          email,
          emailHash,
          maskedEmail,
          groupAlias: resolvedGroupAlias,
          privacyShield,
          displayName,
          handle: displayName,
          googleUid,
          photoURL,
          authProvider: 'google'
        };
      } else {
        await db.collection('users').updateOne(
          { _id: user._id },
          {
            $set: {
              displayName: user.displayName || displayName,
              googleUid,
              emailHash,
              maskedEmail,
              groupAlias: resolvedGroupAlias,
              privacyShield,
              photoURL: photoURL || user.photoURL || '',
              authProvider: 'google',
              emailVerified: true,
              updatedAt: nowIso
            }
          }
        );
        user = {
          ...user,
          emailHash,
          maskedEmail,
          groupAlias: resolvedGroupAlias,
          privacyShield
        };
      }

      const resolvedName = user.displayName || displayName;
      const sessionToken = issueSignedCreatorToken({
        _id: user._id,
        email: user.email,
        emailHash,
        maskedEmail,
        groupAlias: resolvedGroupAlias,
        privacyShield,
        displayName: resolvedName
      });
      await db.collection('sessions').insertOne({
        tokenHash: hashValue(sessionToken),
        userId: user._id,
        createdAt: nowIso
      });

      return {
        sessionToken,
        user: {
          id: user._id.toString(),
          email: privacyShield ? maskedEmail : user.email,
          maskedEmail,
          groupAlias: resolvedGroupAlias,
          emailHash,
          privacyShield,
          displayName: resolvedName,
          handle: resolvedName,
          photoURL: photoURL || user.photoURL || '',
          authProvider: 'google'
        }
      };
    }

    // HARDENED Google Account Authentication (Cryptographic Firebase RS256 ID Token Verification + Privacy Masking!)
    // SECURITY: NEVER trusts body.email or body.uid — extracts identity exclusively from verified JWT!
    if (action === 'auth/google' && req.method === 'POST') {
      const rawIdToken = String(body.idToken || '').trim();
      if (!rawIdToken) {
        return json(
          res,
          401,
          {
            error:
              '🔒 Security Shield: Verified Firebase ID token is required for Google Sign-In. Unverified email login is blocked.'
          },
          req
        );
      }

      let verifiedClaims;
      try {
        verifiedClaims = await verifyFirebaseIdToken(rawIdToken);
      } catch (verifyErr) {
        return json(
          res,
          401,
          {
            error: `🔒 Security Shield: ${verifyErr?.message || 'Invalid or forged Firebase ID token.'}`
          },
          req
        );
      }

      try {
        const authResult = await authenticateVerifiedGoogleClaims(verifiedClaims, {
          hideEmail: body.hideEmail !== false,
          groupAlias: String(body.groupAlias || '')
        });
        return json(res, 200, authResult, req);
      } catch (authErr) {
        return json(
          res,
          authErr?.statusCode || 403,
          { error: authErr?.message || 'Google Sign-In blocked by policy.' },
          req
        );
      }
    }

    // UNIVERSAL CROSS-SITE & ANDROID APK AUTH BRIDGE
    // Lets any Android APK WebView or any externally published site complete real Firebase Google Auth
    // on an authorized origin via a one-time cryptographic bridge handoff.
    if (action === 'auth/bridge/init' && req.method === 'POST') {
      const bridgeId = `brg_${randomToken(18)}`;
      const bridgeSecret = randomToken(24);
      const pairingCode = randomBytes(4).toString('hex').slice(0, 6).toUpperCase();
      const nowMs = Date.now();
      const expiresAt = new Date(nowMs + 10 * 60 * 1000).toISOString();
      const groupAlias = normalizeGoogleGroupEmail(String(body.groupAlias || ''));
      const hideEmail = body.hideEmail !== false;
      const clientOrigin = String(body.origin || '').trim().slice(0, 200);
      const platform = String(body.platform || 'web').trim().slice(0, 40);

      await db.collection('auth_bridges').insertOne({
        bridgeId,
        secretHash: hashValue(bridgeSecret),
        pairingCode,
        groupAlias,
        hideEmail,
        clientOrigin,
        platform,
        status: 'pending',
        createdAt: new Date(nowMs).toISOString(),
        expiresAt
      });

      return json(
        res,
        201,
        {
          ok: true,
          bridgeId,
          bridgeSecret,
          pairingCode,
          expiresAt
        },
        req
      );
    }

    if (action === 'auth/bridge/status' && req.method === 'GET') {
      const bridgeId = String(url.searchParams.get('bridgeId') || '').trim();
      if (!bridgeId) {
        return json(res, 400, { error: 'Bridge ID is required.' }, req);
      }
      const bridge = await db.collection('auth_bridges').findOne({ bridgeId });
      if (!bridge) {
        return json(res, 404, { error: 'Auth bridge session not found or expired.' }, req);
      }
      if (bridge.expiresAt && Date.parse(bridge.expiresAt) < Date.now()) {
        return json(res, 410, { error: 'Auth bridge session expired. Please request a new sign-in link.' }, req);
      }
      return json(
        res,
        200,
        {
          ok: true,
          bridgeId: bridge.bridgeId,
          status: bridge.status,
          pairingCode: bridge.pairingCode,
          groupAlias: bridge.groupAlias || '',
          hideEmail: bridge.hideEmail !== false,
          expiresAt: bridge.expiresAt
        },
        req
      );
    }

    if (action === 'auth/bridge/complete' && req.method === 'POST') {
      const bridgeId = String(body.bridgeId || '').trim();
      const rawIdToken = String(body.idToken || '').trim();
      if (!bridgeId || !rawIdToken) {
        return json(res, 400, { error: 'Bridge ID and verified Firebase ID token are required.' }, req);
      }

      const bridge = await db.collection('auth_bridges').findOne({ bridgeId });
      if (!bridge) {
        return json(res, 404, { error: 'Auth bridge session not found.' }, req);
      }
      if (bridge.expiresAt && Date.parse(bridge.expiresAt) < Date.now()) {
        return json(res, 410, { error: 'Auth bridge session expired. Please restart sign-in from your app.' }, req);
      }
      if (bridge.status === 'consumed') {
        return json(res, 409, { error: 'This auth bridge session was already used.' }, req);
      }

      let verifiedClaims;
      try {
        verifiedClaims = await verifyFirebaseIdToken(rawIdToken);
      } catch (verifyErr) {
        return json(
          res,
          401,
          { error: `🔒 Security Shield: ${verifyErr?.message || 'Invalid Firebase ID token.'}` },
          req
        );
      }

      try {
        const authResult = await authenticateVerifiedGoogleClaims(verifiedClaims, {
          hideEmail: body.hideEmail !== undefined ? body.hideEmail !== false : bridge.hideEmail !== false,
          groupAlias: String(body.groupAlias || bridge.groupAlias || '')
        });

        await db.collection('auth_bridges').updateOne(
          { bridgeId },
          {
            $set: {
              status: 'completed',
              sessionToken: authResult.sessionToken,
              user: authResult.user,
              completedAt: new Date().toISOString()
            }
          }
        );

        return json(
          res,
          200,
          {
            ok: true,
            completed: true,
            pairingCode: bridge.pairingCode,
            user: authResult.user
          },
          req
        );
      } catch (authErr) {
        return json(
          res,
          authErr?.statusCode || 403,
          { error: authErr?.message || 'Google Sign-In blocked by policy.' },
          req
        );
      }
    }

    if (action === 'auth/bridge/poll' && req.method === 'GET') {
      const bridgeId = String(url.searchParams.get('bridgeId') || '').trim();
      const bridgeSecret = String(
        req?.headers?.['x-bridge-secret'] || url.searchParams.get('bridgeSecret') || ''
      ).trim();

      if (!bridgeId || !bridgeSecret) {
        return json(res, 401, { error: 'Bridge ID and secret are required.' }, req);
      }

      const bridge = await db.collection('auth_bridges').findOne({ bridgeId });
      if (!bridge) {
        return json(res, 404, { error: 'Auth bridge session not found.' }, req);
      }

      const suppliedHash = hashValue(bridgeSecret);
      if (
        !bridge.secretHash ||
        suppliedHash.length !== bridge.secretHash.length ||
        !timingSafeEqual(Buffer.from(suppliedHash), Buffer.from(bridge.secretHash))
      ) {
        return json(res, 403, { error: 'Invalid auth bridge secret.' }, req);
      }

      if (bridge.expiresAt && Date.parse(bridge.expiresAt) < Date.now()) {
        return json(res, 410, { error: 'Auth bridge session expired.' }, req);
      }

      if (bridge.status === 'pending') {
        return json(res, 200, { ok: true, status: 'pending', pairingCode: bridge.pairingCode }, req);
      }

      if (bridge.status === 'completed' && bridge.sessionToken && bridge.user) {
        const sessionToken = bridge.sessionToken;
        const safeUser = bridge.user;
        await db.collection('auth_bridges').updateOne(
          { bridgeId },
          {
            $set: { status: 'consumed', consumedAt: new Date().toISOString() },
            $unset: { sessionToken: '', user: '' }
          }
        );
        return json(
          res,
          200,
          {
            ok: true,
            status: 'completed',
            sessionToken,
            user: safeUser
          },
          req
        );
      }

      return json(res, 410, { error: 'Auth bridge session has already been consumed.' }, req);
    }

    if ((action === 'auth/logout' || action === 'logout') && req.method === 'POST') {
      const rawToken = extractBearerToken(req);
      if (rawToken) {
        const tokenHash = hashValue(rawToken);
        await db.collection('sessions').deleteMany({ tokenHash });
        await db.collection('revoked_sessions').insertOne({
          tokenHash,
          revokedAt: new Date().toISOString()
        });
      }
      return json(res, 200, { ok: true }, req);
    }

    if (action === 'me' && req.method === 'GET') {
      const creator = await getCreatorFromRequest(req, db);
      if (!creator) {
        return json(res, 401, { error: 'Unauthorized session. Please sign in.' }, req);
      }
      return json(
        res,
        200,
        {
          user: {
            id: creator.id,
            email: creator.privacyShield ? creator.maskedEmail : creator.email,
            maskedEmail: creator.maskedEmail,
            groupAlias: creator.groupAlias || '',
            emailHash: creator.emailHash || '',
            privacyShield: Boolean(creator.privacyShield),
            displayName: creator.displayName,
            handle: creator.displayName
          }
        },
        req
      );
    }

    // -------------------------------------------------------------------------
    // 2. STRICT SINGLE-ACTIVE INVITE & QR MANAGEMENT (NO DOUBLE DATING)
    // -------------------------------------------------------------------------
    if (action === 'invites/current' && req.method === 'GET') {
      const creator = await getCreatorFromRequest(req, db);
      if (!creator) return json(res, 401, { error: 'Please sign in first.' }, req);

      const tokenHint = String(url.searchParams.get('inviteToken') || '').trim();
      let existing = await db.collection('invites').findOne(
        {
          creatorId: creator._id,
          status: { $in: ['pending', 'active'] }
        },
        { sort: { createdAt: -1 } }
      );

      // Automatically transition expired pending invites so they never appear active
      if (
        existing &&
        existing.status === 'pending' &&
        existing.expiresAt &&
        new Date(existing.expiresAt).getTime() < Date.now()
      ) {
        await db.collection('invites').updateOne(
          { _id: existing._id },
          { $set: { status: 'expired', expiredAt: new Date().toISOString() } }
        );
        existing = null;
      }

      if (existing) {
        const revoked = await isRoomRevoked(db, {
          inviteToken: existing.inviteToken,
          tokenHash: existing.tokenHash || hashValue(existing.inviteToken),
          connectionId: existing.connectionId ? String(existing.connectionId) : '',
          channelId: existing.channelId || buildChannelId(existing.inviteToken, existing._id?.toString())
        });
        if (revoked) {
          existing = null;
        }
      }

      const hintRevoked =
        !existing && tokenHint
          ? await isRoomRevoked(db, {
              inviteToken: tokenHint,
              tokenHash: hashValue(tokenHint),
              channelId: buildChannelId(tokenHint)
            })
          : false;

      return json(
        res,
        200,
        {
          revoked: hintRevoked,
          invite: existing
            ? {
                inviteToken: existing.inviteToken,
                channelId: existing.channelId || buildChannelId(existing.inviteToken, existing._id?.toString()),
                connectionId: existing.connectionId ? String(existing.connectionId) : null,
                verificationCode: existing.verificationCode,
                creatorId: creator.id,
                creatorDisplayName: existing.creatorDisplayName || creator.displayName,
                recipientHint: existing.recipientHint || 'Meri Jaan',
                creatorCustomName: existing.creatorCustomName || creator.displayName,
                partnerCustomName: existing.partnerCustomName || existing.recipientHint || 'Meri Jaan',
                themeId: existing.themeId || 'charminar',
                emblemStyle: existing.emblemStyle || 'dil',
                status: existing.status,
                createdAt: existing.createdAt,
                expiresAt: existing.expiresAt
              }
            : null
        },
        req
      );
    }

    if (action === 'invites/revoke' && req.method === 'POST') {
      const creator = await getCreatorFromRequest(req, db);
      if (!creator) return json(res, 401, { error: 'Please sign in first.' }, req);

      const result = await purgeAndRevokeRooms(db, {
        creatorId: creator._id,
        inviteToken: String(body.inviteToken || '').trim(),
        connectionId: String(body.connectionId || '').trim(),
        channelId: String(body.channelId || '').trim()
      });

      return json(
        res,
        200,
        {
          ok: true,
          revoked: true,
          ...result,
          message: 'Room permanently revoked, messages wiped, and partner disconnected.'
        },
        req
      );
    }

    if (action === 'invites/sync' && req.method === 'POST') {
      const creator = await getCreatorFromRequest(req, db);
      if (!creator) return json(res, 401, { error: 'Unauthorized. Please sign in.' }, req);

      const inviteToken = String(body.inviteToken || body.invite || '').trim();
      const verificationCode = String(body.verificationCode || body.inviteCode || '')
        .replace(/\D/g, '')
        .slice(0, 6);
      if (!inviteToken || verificationCode.length !== 6) {
        return json(res, 400, { error: 'Valid inviteToken and 6-digit verificationCode are required.' }, req);
      }

      const tokenHash = hashValue(inviteToken);
      const channelId = buildChannelId(inviteToken);
      // NEVER let stale client localStorage resurrect a revoked room!
      const wasRevoked = await isRoomRevoked(db, {
        inviteToken,
        tokenHash,
        channelId
      });
      if (wasRevoked) {
        return json(
          res,
          410,
          { revoked: true, error: 'This invitation was revoked and cannot be restored.' },
          req
        );
      }

      const existing = await db.collection('invites').findOne({
        $or: [{ inviteToken }, { tokenHash }]
      });
      if (existing) {
        if (existing.status === 'revoked') {
          return json(
            res,
            410,
            { revoked: true, error: 'This invitation was revoked and cannot be restored.' },
            req
          );
        }
        if (existing.creatorId && String(existing.creatorId) !== String(creator._id)) {
          return json(res, 403, { error: 'Access denied to another creator’s invitation.' }, req);
        }
        return json(res, 200, { ok: true, status: existing.status }, req);
      }

      // Only allow syncing if the invitation has not already expired and creator has no other active invite
      if (body.expiresAt && new Date(body.expiresAt).getTime() < Date.now()) {
        return json(res, 410, { expired: true, error: 'This invitation has expired.' }, req);
      }

      const otherActive = await db.collection('invites').findOne({
        creatorId: creator._id,
        status: { $in: ['pending', 'active'] }
      });
      if (otherActive) {
        return json(res, 200, { ok: true, existingInviteToken: otherActive.inviteToken }, req);
      }

      const recipientHint = String(body.recipientHint || 'Meri Jaan').trim();
      const creatorDisplayName =
        creator.displayName || String(body.creatorDisplayName || 'Tumhari Jaan').trim();
      const creatorIp = getClientIp(req, body);
      const creatorDeviceId = getRequestDeviceId(req, body);
      await db.collection('invites').insertOne({
        inviteToken,
        tokenHash,
        verificationCode,
        codeHash: hashValue(verificationCode),
        channelId,
        connectionId: null,
        creatorId: creator._id,
        creatorIp,
        creatorDeviceId,
        creatorDisplayName,
        recipientHint,
        creatorCustomName: body.creatorCustomName || creatorDisplayName,
        partnerCustomName: body.partnerCustomName || recipientHint,
        themeId: body.themeId || 'charminar',
        emblemStyle: body.emblemStyle || 'dil',
        status: 'pending',
        createdAt: new Date().toISOString(),
        expiresAt: body.expiresAt || new Date(Date.now() + 7 * 86400000).toISOString()
      });
      return json(res, 200, { ok: true }, req);
    }

    if (action === 'invites' && req.method === 'POST') {
      const creator = await getCreatorFromRequest(req, db);
      if (!creator) return json(res, 401, { error: 'Please sign in first.' }, req);

      // Clean up any expired pending invite for this creator before checking single-active rule
      const existingPending = await db.collection('invites').findOne({
        creatorId: creator._id,
        status: 'pending'
      });
      if (
        existingPending &&
        existingPending.expiresAt &&
        new Date(existingPending.expiresAt).getTime() < Date.now()
      ) {
        await db.collection('invites').updateOne(
          { _id: existingPending._id },
          { $set: { status: 'expired', expiredAt: new Date().toISOString() } }
        );
      }

      // STRICT NO-DOUBLE-DATING CHECK: Only 1 active/pending Invite + QR allowed at a time!
      const existingInvite = await db.collection('invites').findOne({
        creatorId: creator._id,
        status: { $in: ['pending', 'active'] }
      });
      const existingConn = await db.collection('connections').findOne({
        creatorId: creator._id,
        status: 'active'
      });

      if (existingInvite || existingConn) {
        return json(
          res,
          409,
          {
            error:
              'You already have an active Couple Link & QR Code! To prevent double-dating, please click "Revoke Access & Remove QR Code" first before generating a new one.',
            invite: existingInvite
              ? {
                  inviteToken: existingInvite.inviteToken,
                  channelId:
                    existingInvite.channelId ||
                    buildChannelId(existingInvite.inviteToken, existingInvite._id?.toString()),
                  verificationCode: existingInvite.verificationCode,
                  creatorId: creator.id,
                  creatorDisplayName: existingInvite.creatorDisplayName,
                  recipientHint: existingInvite.recipientHint,
                  status: existingInvite.status
                }
              : null
          },
          req
        );
      }

      const recipientHint =
        String(body.recipientHint || body.partnerCustomName || 'Meri Jaan')
          .trim()
          .slice(0, 40) || 'Meri Jaan';
      const creatorCustomName =
        String(body.creatorCustomName || creator.displayName).trim().slice(0, 40) ||
        creator.displayName;
      const partnerCustomName =
        String(body.partnerCustomName || recipientHint).trim().slice(0, 40) || recipientHint;
      const themeId = String(body.themeId || 'charminar');
      const emblemStyle = String(body.emblemStyle || 'dil');

      const inviteToken = randomToken(24);
      const tokenHash = hashValue(inviteToken);
      const verificationCode = String(randomInt(100000, 999999));
      const codeHash = hashValue(verificationCode);
      const channelId = buildChannelId(inviteToken);
      const nowIso = new Date().toISOString();
      const expiresAt = new Date(Date.now() + 7 * 86400000).toISOString();
      const creatorIp = getClientIp(req, body);
      const creatorDeviceId = getRequestDeviceId(req, body);

      const creatorPublicKeyJwk = sanitizePublicJwk(body.creatorPublicKeyJwk);

      await db.collection('invites').insertOne({
        inviteToken,
        tokenHash,
        verificationCode,
        codeHash,
        channelId,
        connectionId: null,
        creatorId: creator._id,
        creatorIp,
        creatorDeviceId,
        creatorDisplayName: creatorCustomName,
        recipientHint,
        creatorCustomName,
        partnerCustomName,
        creatorPublicKeyJwk,
        themeId,
        emblemStyle,
        status: 'pending',
        createdAt: nowIso,
        expiresAt
      });

      return json(
        res,
        201,
        {
          inviteToken,
          channelId,
          verificationCode,
          invite: inviteToken,
          inviteCode: verificationCode,
          creatorId: creator.id,
          creatorIp,
          creatorDeviceId,
          creatorDisplayName: creatorCustomName,
          recipientHint,
          creatorCustomName,
          partnerCustomName,
          creatorPublicKeyJwk,
          themeId,
          emblemStyle,
          status: 'pending',
          createdAt: nowIso,
          expiresAt
        },
        req
      );
    }

    // Public Invite Preview for Guest Site: GET /api/invites/:token or GET /api/guest/invites/:token
    // Strictly checks revoked_rooms tombstones, expiration, and exact inviteToken / tokenHash.
    const isGetInvitePreview =
      req.method === 'GET' &&
      ((parts[0] === 'invites' && parts[1] && parts.length === 2 && parts[1] !== 'current') ||
        (parts[0] === 'guest' && parts[1] === 'invites' && parts[2] && parts.length === 3));
    if (isGetInvitePreview) {
      const rawToken = (parts[0] === 'guest' ? parts[2] : parts[1]).trim();
      const rawTokenHash = hashValue(rawToken);
      const rawChannelId = buildChannelId(rawToken);

      // 1. Check authoritative revocation tombstones FIRST
      const tombstoneRevoked = await isRoomRevoked(db, {
        inviteToken: rawToken,
        tokenHash: rawTokenHash,
        channelId: rawChannelId
      });
      if (tombstoneRevoked) {
        return json(
          res,
          410,
          {
            revoked: true,
            error: 'This Couple QR Code & Invite Link has been revoked by the creator.',
            invite: { status: 'revoked' }
          },
          req
        );
      }

      const invite = await db.collection('invites').findOne({
        $or: [{ inviteToken: rawToken }, { tokenHash: rawTokenHash }]
      });

      if (!invite) {
        return json(
          res,
          404,
          {
            revoked: false,
            error: 'Invitation not found or no longer active. Please ask your partner for a fresh link.',
            invite: null
          },
          req
        );
      }

      if (invite.status === 'revoked') {
        return json(
          res,
          410,
          {
            revoked: true,
            error: 'This Couple QR Code & Invite Link has been revoked by the creator.',
            invite: { status: 'revoked' }
          },
          req
        );
      }

      if (
        invite.status === 'expired' ||
        (invite.expiresAt && new Date(invite.expiresAt).getTime() < Date.now())
      ) {
        if (invite.status !== 'expired') {
          await db.collection('invites').updateOne(
            { _id: invite._id },
            { $set: { status: 'expired', expiredAt: new Date().toISOString() } }
          );
        }
        return json(
          res,
          410,
          {
            revoked: false,
            expired: true,
            error: 'This invitation and 6-digit OTP have expired. Ask your partner to generate a fresh QR & OTP.',
            invite: { status: 'expired', expiresAt: invite.expiresAt }
          },
          req
        );
      }

      const guestDeviceId = getRequestDeviceId(req);
      const urlCreatorDev = String(url.searchParams.get('cdev') || '').trim();
      const effectiveCreatorDev = invite.creatorDeviceId || urlCreatorDev;
      const isSameDevice = Boolean(
        guestDeviceId && effectiveCreatorDev && guestDeviceId === effectiveCreatorDev
      );
      const isThirdPartyIntrusion = Boolean(
        invite.status === 'active' &&
          invite.guestDeviceId &&
          guestDeviceId &&
          invite.guestDeviceId !== guestDeviceId
      );
      const blocked = isSameDevice || isThirdPartyIntrusion;

      return json(
        res,
        200,
        {
          invite: {
            inviteToken: invite.inviteToken,
            channelId: invite.channelId || buildChannelId(invite.inviteToken, invite._id?.toString()),
            status: invite.status === 'active' ? 'active' : 'pending',
            actualStatus: invite.status,
            ownInvite: isSameDevice,
            sameDeviceOrIpBlocked: blocked,
            blockReason: isSameDevice
              ? '🚫 Same-Device Blocked: One device cannot chat with itself! You generated this Couple Link on this device. Send the QR code or link to your partner’s separate device.'
              : isThirdPartyIntrusion
              ? '🛡️ Security Shield: This 1-on-1 room is already locked between the two paired devices. No third person can enter in between!'
              : '',
            handle: invite.creatorDisplayName || 'Your Partner',
            creatorDisplayName: invite.creatorDisplayName || 'Your Partner',
            recipientHint: invite.recipientHint || 'Meri Jaan',
            expiresAt: invite.expiresAt
          }
        },
        req
      );
    }

    // -------------------------------------------------------------------------
    // 3. GUEST OTP APPROVAL (STRICTLY ISOLATED PER UNIQUE INVITE TOKEN + OTP)
    // -------------------------------------------------------------------------
    const isGuestApproveRoute =
      action === 'guest/verify-otp' ||
      (parts[0] === 'guest' &&
        parts[1] === 'invites' &&
        parts[2] &&
        parts[3] === 'approve') ||
      (parts[0] === 'invites' && parts[1] && parts[2] === 'approve');

    if (isGuestApproveRoute && req.method === 'POST') {
      const rawToken =
        action === 'guest/verify-otp'
          ? String(body.inviteToken || body.token || 'otp-direct').trim()
          : (parts[0] === 'guest' ? parts[2] : parts[1]).trim();
      const suppliedOtp = String(
        body.verificationCode || body.otpCode || body.code || body.otp || ''
      )
        .replace(/\D/g, '')
        .slice(0, 6);
      const guestDisplayName =
        String(body.guestDisplayName || body.handle || '')
          .trim()
          .slice(0, 40) || 'Meri Jaan';
      const hintCreatorName =
        String(body.creatorDisplayName || '').trim().slice(0, 40) || 'Your Partner';
      const clientIp = getClientIp(req, body);
      const guestDeviceId = getRequestDeviceId(req, body);

      // Brute-force OTP lockout shield (max 5 failed attempts per 15 minutes)
      const otpLockoutKey = `otp:${clientIp}:${guestDeviceId || 'anon'}:${rawToken}`;
      const otpLockStatus = checkSecurityLockout(otpLockoutKey, 5);
      if (otpLockStatus.locked) {
        return json(
          res,
          429,
          {
            error:
              '🔒 Security Shield: Too many incorrect 6-digit OTP attempts! Access is temporarily locked for 15 minutes to prevent unauthorized entry.'
          },
          req
        );
      }

      if (suppliedOtp.length !== 6) {
        return json(
          res,
          400,
          { error: 'Please enter the 6-digit OTP shared by your partner.' },
          req
        );
      }

      // Step 1: Resolve authoritative invite from persistent DB.
      // If a specific inviteToken was supplied and exists (or has a revocation tombstone),
      // bind strictly to that token — never fall through to another room on wrong OTP or revocation!
      let invite = null;
      const isDirectOtpEntry = !rawToken || rawToken === 'otp-direct';
      if (!isDirectOtpEntry) {
        const rawTokenHash = hashValue(rawToken);
        const tokenWasRevoked = await isRoomRevoked(db, {
          inviteToken: rawToken,
          tokenHash: rawTokenHash,
          channelId: buildChannelId(rawToken)
        });
        if (tokenWasRevoked) {
          return json(
            res,
            410,
            {
              revoked: true,
              error: 'This QR code / invite link was revoked by your partner and is no longer active.'
            },
            req
          );
        }
        invite = await db.collection('invites').findOne({
          $or: [{ inviteToken: rawToken }, { tokenHash: rawTokenHash }]
        });
      }

      // Step 2: Only if direct OTP entry OR the URL token was not found in DB (and not revoked),
      // look up an authoritative invite in DB matching the exact 6-digit codeHash / verificationCode.
      if (!invite) {
        const suppliedCodeHash = hashValue(suppliedOtp);
        const otpMatches = await db
          .collection('invites')
          .find({
            $or: [{ codeHash: suppliedCodeHash }, { verificationCode: suppliedOtp }]
          })
          .sort({ createdAt: -1 })
          .toArray();
        const activeOtpMatch = otpMatches.find(
          (i) => i.status === 'pending' || i.status === 'active'
        );
        invite = activeOtpMatch || otpMatches[0] || null;
      }

      // Never fabricate an invite when none exists in authoritative storage!
      if (!invite) {
        recordSecurityFailure(otpLockoutKey);
        return json(
          res,
          401,
          {
            error:
              'Invalid invite link or 6-digit OTP! Please enter the exact 6-digit code shown on your partner’s screen.'
          },
          req
        );
      }

      // Check authoritative revocation status & tombstones
      const resolvedChannelId =
        invite.channelId || buildChannelId(invite.inviteToken, invite._id?.toString());
      const inviteIsRevoked =
        invite.status === 'revoked' ||
        (await isRoomRevoked(db, {
          inviteToken: invite.inviteToken,
          tokenHash: invite.tokenHash || hashValue(invite.inviteToken),
          connectionId: invite.connectionId ? String(invite.connectionId) : '',
          channelId: resolvedChannelId
        }));
      if (inviteIsRevoked) {
        return json(
          res,
          410,
          {
            revoked: true,
            error: 'This QR code / invite link was revoked by your partner and is no longer active.'
          },
          req
        );
      }

      // Check expiration (distinct from revocation!)
      if (
        invite.status === 'expired' ||
        (invite.expiresAt && new Date(invite.expiresAt).getTime() < Date.now())
      ) {
        if (invite.status !== 'expired') {
          await db.collection('invites').updateOne(
            { _id: invite._id },
            { $set: { status: 'expired', expiredAt: new Date().toISOString() } }
          );
        }
        return json(
          res,
          410,
          {
            revoked: false,
            expired: true,
            error: 'This Couple OTP has expired. Ask your partner to generate a fresh QR & OTP.'
          },
          req
        );
      }

      // Step 3: Enforce Same-Device Security Block (unless Reviewer / Partner Test Mode is explicitly enabled)
      const allowSameDeviceTest = Boolean(body.allowSameDeviceTest);
      const effectiveCreatorDev = invite.creatorDeviceId || String(body.creatorDeviceId || '').trim();
      if (
        !allowSameDeviceTest &&
        guestDeviceId &&
        effectiveCreatorDev &&
        guestDeviceId === effectiveCreatorDev
      ) {
        return json(
          res,
          403,
          {
            error:
              '🚫 Security Block: One device cannot chat with itself! You generated this Couple Link on this device. Send the QR code or link to your partner’s separate phone/device, or tap "Test as Partner on This Device" to preview.'
          },
          req
        );
      }

      // Step 4: Validate the Guest's 6-digit OTP against the authoritative invite codeHash (constant-time)
      if (!verifyOtpMatchesInvite(invite, suppliedOtp)) {
        recordSecurityFailure(otpLockoutKey);
        return json(
          res,
          401,
          {
            error:
              'Invalid 6-digit OTP! Please enter the exact 6-digit code shown on your partner’s screen.'
          },
          req
        );
      }

      // Step 5: Anti-Intrusion / No 3rd-Person Entry Check!
      // Once a Guest device has paired with this invite, NO third device can enter in between!
      if (
        invite.status === 'active' &&
        invite.guestDeviceId &&
        guestDeviceId &&
        invite.guestDeviceId !== guestDeviceId
      ) {
        return json(
          res,
          403,
          {
            error:
              '🛡️ Security Shield: This 1-on-1 room is already locked between the two paired devices. No third person can enter in between!'
          },
          req
        );
      }

      clearSecurityFailures(otpLockoutKey);

      // Step 6: Pair Guest & Host into the shared Secure Chat Channel with 100% consistent identifiers
      const effectiveInviteToken = invite.inviteToken;
      const effectiveTokenHash = invite.tokenHash || hashValue(effectiveInviteToken);
      const effectiveCodeHash = invite.codeHash || hashValue(suppliedOtp);
      const channelId = resolvedChannelId;
      let connection = null;

      if (invite.connectionId) {
        const connId =
          invite.connectionId instanceof ObjectId
            ? invite.connectionId
            : /^[a-fA-F0-9]{24}$/.test(String(invite.connectionId))
            ? new ObjectId(String(invite.connectionId))
            : invite.connectionId;
        connection = await db.collection('connections').findOne({ _id: connId });
      }

      if (!connection && effectiveInviteToken) {
        connection = await db.collection('connections').findOne({
          inviteToken: effectiveInviteToken,
          status: 'active'
        });
      }

      const guestPublicKeyJwk = sanitizePublicJwk(body.guestPublicKeyJwk);

      if (connection && connection.status === 'active') {
        if (
          connection.guestDeviceId &&
          guestDeviceId &&
          connection.guestDeviceId !== guestDeviceId
        ) {
          return json(
            res,
            403,
            {
              error:
                '🛡️ Security Shield: This 1-on-1 room is already locked between the two paired devices. No third person can enter in between!'
            },
            req
          );
        }

        await db.collection('connections').updateOne(
          { _id: connection._id },
          {
            $set: {
              guestDisplayName: guestDisplayName || connection.guestDisplayName,
              guestDeviceId: connection.guestDeviceId || guestDeviceId || '',
              inviteId: connection.inviteId || invite._id,
              inviteToken: effectiveInviteToken,
              tokenHash: effectiveTokenHash,
              verificationCode: suppliedOtp,
              codeHash: effectiveCodeHash,
              channelId,
              creatorId: connection.creatorId || invite.creatorId || null,
              ...(guestPublicKeyJwk ? { guestPublicKeyJwk } : {}),
              ...(!connection.creatorPublicKeyJwk && invite.creatorPublicKeyJwk
                ? { creatorPublicKeyJwk: invite.creatorPublicKeyJwk }
                : {})
            }
          }
        );
        if (!invite.connectionId || invite.status !== 'active') {
          await db.collection('invites').updateOne(
            { _id: invite._id },
            {
              $set: {
                status: 'active',
                connectionId: connection._id,
                channelId,
                guestDeviceId: connection.guestDeviceId || guestDeviceId || ''
              }
            }
          );
        }
        connection = await db.collection('connections').findOne({ _id: connection._id });
      } else {
        const creatorId =
          invite.creatorId instanceof ObjectId
            ? invite.creatorId
            : invite.creatorId && /^[a-fA-F0-9]{24}$/.test(String(invite.creatorId))
            ? new ObjectId(String(invite.creatorId))
            : invite.creatorId || null;

        const nowIso = new Date().toISOString();
        const createdConn = await db.collection('connections').insertOne({
          creatorId,
          creatorDisplayName: invite.creatorDisplayName || hintCreatorName,
          guestDisplayName,
          guestDeviceId: guestDeviceId || '',
          recipientHint: invite.recipientHint || guestDisplayName,
          inviteId: invite._id,
          inviteToken: effectiveInviteToken,
          tokenHash: effectiveTokenHash,
          verificationCode: suppliedOtp,
          codeHash: effectiveCodeHash,
          channelId,
          creatorPublicKeyJwk: invite.creatorPublicKeyJwk || null,
          guestPublicKeyJwk,
          status: 'active',
          createdAt: nowIso,
          approvedAt: nowIso
        });

        connection = await db.collection('connections').findOne({
          _id: createdConn.insertedId
        });

        await db.collection('invites').updateOne(
          { _id: invite._id },
          {
            $set: {
              status: 'active',
              connectionId: createdConn.insertedId,
              channelId,
              guestDisplayName,
              guestDeviceId: guestDeviceId || '',
              approvedAt: nowIso
            }
          }
        );

        const plainWelcome = `${guestDisplayName} joined the chat ♥`;
        let encryptedWelcome = plainWelcome;
        try {
          encryptedWelcome = await encryptChatMessage(plainWelcome, {
            verificationCode: suppliedOtp,
            channelId,
            senderRole: 'guest'
          });
        } catch {
          encryptedWelcome = plainWelcome;
        }

        await db.collection('messages').insertOne({
          connectionId: createdConn.insertedId,
          ownerCreatorId: creatorId ? String(creatorId) : '',
          inviteToken: String(effectiveInviteToken || ''),
          channelId,
          senderRole: 'guest',
          senderName: guestDisplayName,
          body: encryptedWelcome,
          text: encryptedWelcome,
          e2eeCiphertext: encryptedWelcome,
          e2ee: true,
          e2eeAlg: 'HKDF-AES-256-GCM',
          keyFingerprint: deriveE2eeFingerprint(suppliedOtp),
          createdAt: nowIso
        });
      }

      const guestSessionToken = issueSignedGuestToken({
        connectionId: connection._id,
        inviteToken: effectiveInviteToken,
        channelId,
        creatorId: connection.creatorId ? String(connection.creatorId) : '',
        verificationCode: suppliedOtp,
        guestDeviceId: connection.guestDeviceId || guestDeviceId || '',
        guestDisplayName: connection.guestDisplayName || guestDisplayName,
        creatorDisplayName: connection.creatorDisplayName || hintCreatorName
      });
      await db.collection('guest_sessions').insertOne({
        tokenHash: hashValue(guestSessionToken),
        connectionId: connection._id,
        creatorId: connection.creatorId || invite.creatorId || null,
        inviteId: invite._id || connection.inviteId || null,
        inviteToken: effectiveInviteToken,
        inviteTokenHash: effectiveTokenHash,
        verificationCode: suppliedOtp,
        codeHash: effectiveCodeHash,
        channelId,
        guestDeviceId: connection.guestDeviceId || guestDeviceId || '',
        guestDisplayName: connection.guestDisplayName || guestDisplayName,
        createdAt: new Date().toISOString()
      });

      const formattedConn = formatConnectionForGuest(connection);
      return json(
        res,
        200,
        {
          status: 'active',
          paired: true,
          channelId: formattedConn.channelId,
          guestSessionToken,
          sessionToken: guestSessionToken,
          user: {
            id: connection._id.toString(),
            handle: formattedConn.guestDisplayName,
            displayName: formattedConn.guestDisplayName,
            guest: true
          },
          connection: formattedConn
        },
        req
      );
    }

    // -------------------------------------------------------------------------
    // 4. GUEST SESSION & GUEST CONNECTION ENDPOINTS (/api/guest/*)
    // -------------------------------------------------------------------------
    if ((action === 'guest/me' || action === 'guest/session') && req.method === 'GET') {
      const guestCtx = await getGuestFromRequest(req, db);
      if (guestCtx?.revoked) {
        return json(res, 410, { revoked: true, error: guestCtx.error }, req);
      }
      if (guestCtx?.expired) {
        return json(res, 410, { expired: true, revoked: false, error: guestCtx.error }, req);
      }
      if (guestCtx?.intrusionBlocked) {
        return json(res, 403, { error: guestCtx.error }, req);
      }
      if (!guestCtx || !guestCtx.connection) {
        return json(
          res,
          401,
          { revoked: false, error: 'Guest session expired or not found. Please enter the 6-digit OTP to pair.' },
          req
        );
      }
      const formatted = formatConnectionForGuest(guestCtx.connection);
      return json(
        res,
        200,
        {
          user: {
            id: formatted.id,
            handle: formatted.guestDisplayName,
            displayName: formatted.guestDisplayName,
            guest: true
          },
          connection: formatted
        },
        req
      );
    }

    if (parts[0] === 'guest' && parts[1] === 'connections' && parts[2] && parts[3]) {
      const rawConnId = parts[2].trim();
      const guestCtx = await getGuestFromRequest(req, db);
      if (guestCtx?.revoked) {
        return json(res, 410, { revoked: true, error: guestCtx.error }, req);
      }
      if (guestCtx?.expired) {
        return json(res, 410, { expired: true, revoked: false, error: guestCtx.error }, req);
      }
      if (guestCtx?.intrusionBlocked) {
        return json(res, 403, { error: guestCtx.error }, req);
      }
      if (!guestCtx || !guestCtx.connection) {
        return json(
          res,
          401,
          { revoked: false, error: '🔒 Unauthorized guest session. Please verify the 6-digit OTP first.' },
          req
        );
      }

      const connection = guestCtx.connection;
      if (connection.status === 'closed') {
        return json(res, 410, { revoked: true, error: 'This private room has been closed or revoked.' }, req);
      }

      // Ensure guest token can ONLY access its own bound connectionId/channelId!
      if (
        connection._id.toString() !== rawConnId &&
        connection.channelId !== rawConnId
      ) {
        return json(
          res,
          403,
          { error: '🛡️ Security Shield: Access denied to another couple’s room.' },
          req
        );
      }

      const connId = connection._id;
      const roomChannelId = connection.channelId || buildChannelId(connection.inviteToken, connId.toString());
      const subRoute = parts[3];

      // ECDH P-256 Public Key Exchange (Guest publishes public JWK & reads Creator public JWK)
      if (subRoute === 'keys') {
        if (req.method === 'POST') {
          const guestKey = sanitizePublicJwk(body.publicKeyJwk || body.guestPublicKeyJwk);
          if (guestKey) {
            await db.collection('connections').updateOne(
              { _id: connId },
              { $set: { guestPublicKeyJwk: guestKey } }
            );
            connection.guestPublicKeyJwk = guestKey;
            publishChannelEvent(roomChannelId, {
              type: 'keys',
              channelId: roomChannelId,
              guestPublicKeyJwk: guestKey
            });
          }
        }
        return json(
          res,
          200,
          {
            channelId: roomChannelId,
            creatorPublicKeyJwk: connection.creatorPublicKeyJwk || null,
            guestPublicKeyJwk: connection.guestPublicKeyJwk || null
          },
          req
        );
      }

      if (subRoute === 'messages') {
        const channelQuery = {
          $or: [{ connectionId: connId }, { channelId: roomChannelId }]
        };
        if (req.method === 'GET') {
          const seenNow = new Date().toISOString();
          await db.collection('messages').updateMany(
            { ...channelQuery, senderRole: 'creator', seenAt: null },
            { $set: { seenAt: seenNow } }
          );
          const list = await db
            .collection('messages')
            .find(channelQuery)
            .sort({ createdAt: 1 })
            .toArray();
          const formattedMessages = await Promise.all(
            list.map((m) => formatMessageDocAsync(m, 'guest', connection.verificationCode || ''))
          );
          return json(
            res,
            200,
            {
              messages: formattedMessages,
              channelId: roomChannelId,
              creatorPublicKeyJwk: connection.creatorPublicKeyJwk || null,
              guestPublicKeyJwk: connection.guestPublicKeyJwk || null
            },
            req
          );
        }
        if (req.method === 'POST' && parts[4] && parts[5] === 'react') {
          const targetMsgId = parts[4].trim();
          const emoji = String(body.emoji || '').trim().slice(0, 8);
          if (!emoji) return json(res, 400, { error: 'Reaction emoji required.' }, req);
          const msgObjId = /^[a-fA-F0-9]{24}$/.test(targetMsgId) ? new ObjectId(targetMsgId) : targetMsgId;
          const existingMsg = await db.collection('messages').findOne({ _id: msgObjId, ...channelQuery });
          if (!existingMsg) return json(res, 404, { error: 'Message not found.' }, req);
          const reactions = { ...(existingMsg.reactions || {}) };
          if (reactions.guest === emoji) {
            delete reactions.guest;
          } else {
            reactions.guest = emoji;
          }
          await db.collection('messages').updateOne({ _id: existingMsg._id }, { $set: { reactions } });
          publishChannelEvent(roomChannelId, { type: 'message', channelId: roomChannelId });
          return json(res, 200, { ok: true, id: targetMsgId, reactions }, req);
        }
        if (req.method === 'POST') {
          const voiceMeta = body.voiceMeta && body.voiceMeta.dataUrl ? body.voiceMeta : null;
          const photoMeta = body.photoMeta && body.photoMeta.dataUrl ? body.photoMeta : null;
          const memeMeta =
            body.memeMeta && typeof body.memeMeta === 'object' && body.memeMeta.topText !== undefined
              ? {
                  id: String(body.memeMeta.id || 'custom').slice(0, 40),
                  title: String(body.memeMeta.title || 'Meme Drop').slice(0, 60),
                  topText: String(body.memeMeta.topText || '').slice(0, 120),
                  bottomText: String(body.memeMeta.bottomText || '').slice(0, 120),
                  category: String(body.memeMeta.category || 'Vibe').slice(0, 24),
                  sticker: String(body.memeMeta.sticker || '😂').slice(0, 10),
                  palette: String(body.memeMeta.palette || 'rose').slice(0, 24),
                  vibeTag: String(body.memeMeta.vibeTag || '').slice(0, 32)
                }
              : null;
          const rawText = String(body.body || body.text || '').trim();
          const fallbackText =
            rawText ||
            (memeMeta
              ? `Sent a meme: ${memeMeta.title}`
              : voiceMeta
              ? '🎤 Sent a voice note ♥'
              : photoMeta
              ? '📷 Sent a live camera snap ♥'
              : '');
          if (!fallbackText && !voiceMeta && !photoMeta && !memeMeta) {
            return json(res, 400, { error: 'Write a message, meme, or attach a voice/camera note first.' }, req);
          }

          // TRUE ZERO-KNOWLEDGE: Never decrypt client AD_E2EE_V2/V1 ciphertext on server!
          const clientSentCiphertext = isE2eeCiphertext(fallbackText);
          let storedBody = fallbackText;
          let e2eeCiphertext = clientSentCiphertext ? fallbackText : String(body.e2eeCiphertext || '');
          let serverEncryptedAtRest = false;
          if (!clientSentCiphertext && !e2eeCiphertext && fallbackText && connection.verificationCode) {
            try {
              e2eeCiphertext = await encryptChatMessage(fallbackText, {
                verificationCode: connection.verificationCode,
                channelId: roomChannelId,
                senderRole: 'guest'
              });
              storedBody = e2eeCiphertext;
              serverEncryptedAtRest = true;
            } catch {
              // ignore
            }
          }

          const nowIso = new Date().toISOString();
          const isEncrypted = Boolean(body.e2ee || e2eeCiphertext || clientSentCiphertext);
          const keyFp =
            body.keyFingerprint ||
            (connection.verificationCode
              ? deriveE2eeFingerprint(connection.verificationCode)
              : '');
          const e2eeAlg = body.e2eeAlg || (storedBody.startsWith('AD_E2EE_V2:ecdh:') ? 'ECDH-P256-HKDF-SHA256-AES-256-GCM' : 'HKDF-SHA256-AES-256-GCM');
          const inserted = await db.collection('messages').insertOne({
            connectionId: connId,
            channelId: roomChannelId,
            ownerCreatorId: connection.creatorId ? String(connection.creatorId) : '',
            inviteToken: String(connection.inviteToken || ''),
            senderRole: 'guest',
            senderName: connection.guestDisplayName || 'Meri Jaan',
            body: storedBody,
            text: storedBody,
            e2eeCiphertext,
            serverEncryptedAtRest,
            voiceMeta,
            photoMeta,
            memeMeta,
            reactions: {},
            e2ee: isEncrypted,
            e2eeAlg,
            keyFingerprint: keyFp,
            seenAt: null,
            createdAt: nowIso
          });
          const msgObj = {
            id: inserted.insertedId.toString(),
            channelId: roomChannelId,
            senderRole: 'guest',
            senderName: connection.guestDisplayName || 'Meri Jaan',
            body: storedBody,
            text: storedBody,
            e2eeCiphertext,
            voiceMeta,
            photoMeta,
            memeMeta,
            reactions: {},
            e2ee: isEncrypted,
            e2eeAlg,
            keyFingerprint: keyFp,
            seenAt: null,
            createdAt: nowIso
          };
          publishChannelEvent(roomChannelId, { type: 'message', channelId: roomChannelId, message: msgObj });
          return json(res, 201, { message: msgObj }, req);
        }
      }

      if (subRoute === 'orders') {
        if (req.method === 'GET') {
          const list = await db
            .collection('orders')
            .find({ connectionId: connId, orderedByRole: 'guest' })
            .sort({ createdAt: -1 })
            .toArray();
          return json(
            res,
            200,
            {
              orders: list.map((o) => ({
                id: o._id.toString(),
                brandId: o.brandId,
                brandName: o.brandName,
                itemId: o.itemId,
                itemName: o.itemName,
                etaMinutes: o.etaMinutes,
                phoneNumber: o.phoneNumber || '',
                note: o.note,
                orderedByName: o.orderedByName,
                privateOnly: true,
                createdAt: o.createdAt
              }))
            },
            req
          );
        }
        if (req.method === 'POST') {
          const brand =
            brandCatalog.find((b) => b.id === (body.brandId || body.brandSlug)) ||
            brandCatalog[0];
          const item =
            brand.items.find((i) => i.id === body.itemId) || brand.items[0];
          const note = String(body.note || '').trim();
          const phoneNumber = String(body.phoneNumber || '').replace(/\D/g, '').slice(0, 10);
          const nowIso = new Date().toISOString();
          const orderedByName = connection.guestDisplayName || 'Meri Jaan';

          // Strictly Private Order Record — NEVER insert into shared chat messages!
          const orderDoc = {
            connectionId: connId,
            brandId: brand.id,
            brandName: brand.name,
            itemId: item.id,
            itemName: body.itemTitle || item.name,
            etaMinutes: item.etaMinutes,
            phoneNumber,
            city: body.city || 'Hyderabad',
            address: body.address || '',
            note,
            orderedByRole: 'guest',
            orderedByName,
            privateOnly: true,
            createdAt: nowIso
          };
          const inserted = await db.collection('orders').insertOne(orderDoc);

          return json(
            res,
            201,
            { order: { ...orderDoc, id: inserted.insertedId.toString() } },
            req
          );
        }
      }

      if (subRoute === 'dates') {
        if (req.method === 'GET') {
          const list = await db
            .collection('dates')
            .find({ connectionId: connId })
            .sort({ createdAt: -1 })
            .toArray();
          return json(res, 200, { dates: list }, req);
        }
        if (req.method === 'POST') {
          const title = String(body.title || 'Candlelight Dinner Date ♥').trim();
          const location = String(body.location || 'Olive Bistro, Durgam Cheruvu').trim();
          const dateTime = String(body.dateTime || '').trim();
          const description = String(body.description || 'Just the two of us ♥').trim();
          const nowIso = new Date().toISOString();
          const senderName = connection.guestDisplayName || 'Meri Jaan';

          const dateMeta = {
            title,
            location,
            dateTime,
            description,
            createdBy: senderName,
            createdAt: nowIso
          };
          await db.collection('dates').insertOne({ connectionId: connId, ...dateMeta });

          await db.collection('messages').insertOne({
            connectionId: connId,
            channelId: roomChannelId,
            ownerCreatorId: connection.creatorId ? String(connection.creatorId) : '',
            inviteToken: String(connection.inviteToken || ''),
            senderRole: 'guest',
            senderName,
            body: `🕯️ ${senderName} planned an upcoming date: "${title}" at ${location}! Tap below to add it directly to Google Calendar ♥`,
            dateMeta,
            createdAt: nowIso
          });

          return json(res, 201, { date: dateMeta }, req);
        }
      }

      if (subRoute === 'photos') {
        if (req.method === 'GET') {
          const list = await db
            .collection('photos')
            .find({ connectionId: connId })
            .sort({ createdAt: -1 })
            .toArray();
          return json(
            res,
            200,
            {
              photos: list.map((p) => ({
                id: p._id.toString(),
                dataUrl: p.dataUrl,
                caption: p.caption,
                uploadedBy: p.uploadedBy || 'guest',
                createdAt: p.createdAt
              }))
            },
            req
          );
        }
        if (req.method === 'POST') {
          const dataUrl = String(body.dataUrl || '');
          const caption = String(body.caption || '').trim();
          if (!dataUrl.startsWith('data:image/')) {
            return json(res, 400, { error: 'Invalid image data.' }, req);
          }
          const nowIso = new Date().toISOString();
          const senderName = connection.guestDisplayName || 'Meri Jaan';
          const inserted = await db.collection('photos').insertOne({
            connectionId: connId,
            dataUrl,
            caption,
            uploadedBy: 'guest',
            createdAt: nowIso
          });
          const photoMeta = {
            id: inserted.insertedId.toString(),
            dataUrl,
            caption: caption || `Shared by ${senderName}`,
            createdAt: nowIso
          };

          await db.collection('messages').insertOne({
            connectionId: connId,
            channelId: roomChannelId,
            ownerCreatorId: connection.creatorId ? String(connection.creatorId) : '',
            inviteToken: String(connection.inviteToken || ''),
            senderRole: 'guest',
            senderName,
            body: caption ? `📸 ${caption}` : `📸 Shared a private photo`,
            photoMeta,
            createdAt: nowIso
          });

          return json(res, 201, { photo: photoMeta }, req);
        }
      }
    }

    // -------------------------------------------------------------------------
    // 5. CREATOR CONNECTION ENDPOINTS (/api/connections/*)
    //    STRICTLY ISOLATED PER CREATOR ACCOUNT — ZERO CROSS-USER MERGING!
    // -------------------------------------------------------------------------
    const creator = await getCreatorFromRequest(req, db);
    if (!creator) {
      return json(res, 401, { error: 'Unauthorized. Please sign in.' }, req);
    }

    if (action === 'connections' && req.method === 'GET') {
      const list = await db
        .collection('connections')
        .find({ creatorId: creator._id, status: 'active' })
        .sort({ createdAt: -1 })
        .toArray();

      // Secondary defense-in-depth filter: verify every returned connection strictly belongs to creator._id and is not revoked
      const strictlyOwnedList = [];
      for (const c of list) {
        if (!c.creatorId || c.creatorId.toString() !== creator._id.toString()) continue;
        const revoked = await isRoomRevoked(db, {
          inviteToken: c.inviteToken || '',
          tokenHash: c.tokenHash || (c.inviteToken ? hashValue(c.inviteToken) : ''),
          connectionId: c._id.toString(),
          channelId: c.channelId || ''
        });
        if (!revoked) {
          strictlyOwnedList.push(c);
        }
      }

      return json(
        res,
        200,
        { connections: strictlyOwnedList.map(formatConnectionForCreator) },
        req
      );
    }

    if (parts[0] === 'connections' && parts[1] && parts[2]) {
      const rawConnId = parts[1].trim();
      const isHexObjectId = /^[a-fA-F0-9]{24}$/.test(rawConnId);
      const idQuery = isHexObjectId
        ? { $or: [{ _id: new ObjectId(rawConnId) }, { _id: rawConnId }] }
        : { $or: [{ _id: rawConnId }, { id: rawConnId }, { channelId: rawConnId }] };

      const connection = await db.collection('connections').findOne(idQuery);

      // Strict Ownership Verification: NEVER allow Account B to read, adopt, or write Account A's or unowned connections!
      if (
        connection &&
        (!connection.creatorId ||
          connection.creatorId.toString() !== creator._id.toString())
      ) {
        return json(
          res,
          403,
          {
            error:
              '🛡️ Security Shield: Access denied. This private room belongs to a different account.'
          },
          req
        );
      }

      if (!connection) {
        const wasRevoked = await isRoomRevoked(db, {
          connectionId: rawConnId,
          channelId: rawConnId
        });
        if (wasRevoked) {
          return json(
            res,
            410,
            { revoked: true, error: 'Private connection has been revoked.' },
            req
          );
        }
        return json(res, 404, { error: 'Private connection not found.' }, req);
      }

      if (connection.status !== 'active') {
        return json(
          res,
          410,
          { revoked: true, error: 'Private connection has been closed or revoked.' },
          req
        );
      }

      const connRevoked = await isRoomRevoked(db, {
        inviteToken: connection.inviteToken || '',
        tokenHash: connection.tokenHash || (connection.inviteToken ? hashValue(connection.inviteToken) : ''),
        connectionId: connection._id.toString(),
        channelId: connection.channelId || ''
      });
      if (connRevoked) {
        return json(
          res,
          410,
          { revoked: true, error: 'Private connection has been revoked.' },
          req
        );
      }
      const connId = connection._id;
      const roomChannelId = connection.channelId || buildChannelId(connection.inviteToken, connId.toString());
      const ownerIdStr = String(creator._id);
      const subRoute = parts[2];

      if ((subRoute === 'close' || subRoute === 'end') && req.method === 'POST') {
        const result = await purgeAndRevokeRooms(db, {
          creatorId: creator._id,
          inviteToken: connection.inviteToken || '',
          connectionId: connId.toString(),
          channelId: roomChannelId
        });
        return json(res, 200, { ok: true, revoked: true, ...result }, req);
      }

      // ECDH P-256 Public Key Exchange (Creator publishes public JWK & reads Guest public JWK)
      if (subRoute === 'keys') {
        if (req.method === 'POST') {
          const creatorKey = sanitizePublicJwk(body.publicKeyJwk || body.creatorPublicKeyJwk);
          if (creatorKey) {
            await db.collection('connections').updateOne(
              { _id: connId },
              { $set: { creatorPublicKeyJwk: creatorKey } }
            );
            connection.creatorPublicKeyJwk = creatorKey;
            publishChannelEvent(roomChannelId, {
              type: 'keys',
              channelId: roomChannelId,
              creatorPublicKeyJwk: creatorKey
            });
          }
        }
        return json(
          res,
          200,
          {
            channelId: roomChannelId,
            creatorPublicKeyJwk: connection.creatorPublicKeyJwk || null,
            guestPublicKeyJwk: connection.guestPublicKeyJwk || null
          },
          req
        );
      }

      if (subRoute === 'messages') {
        const channelQuery = {
          $or: [{ connectionId: connId }, { channelId: roomChannelId }]
        };
        if (req.method === 'GET') {
          const seenNow = new Date().toISOString();
          await db.collection('messages').updateMany(
            { ...channelQuery, senderRole: 'guest', seenAt: null },
            { $set: { seenAt: seenNow } }
          );
          const rawList = await db
            .collection('messages')
            .find(channelQuery)
            .sort({ createdAt: 1 })
            .toArray();
          const list = rawList.filter(
            (m) => !m.ownerCreatorId || String(m.ownerCreatorId) === ownerIdStr
          );
          const formattedMessages = await Promise.all(
            list.map((m) => formatMessageDocAsync(m, 'creator', connection.verificationCode || ''))
          );
          return json(
            res,
            200,
            {
              messages: formattedMessages,
              channelId: roomChannelId,
              creatorPublicKeyJwk: connection.creatorPublicKeyJwk || null,
              guestPublicKeyJwk: connection.guestPublicKeyJwk || null
            },
            req
          );
        }
        if (req.method === 'POST' && parts[3] && parts[4] === 'react') {
          const targetMsgId = parts[3].trim();
          const emoji = String(body.emoji || '').trim().slice(0, 8);
          if (!emoji) return json(res, 400, { error: 'Reaction emoji required.' }, req);
          const msgObjId = /^[a-fA-F0-9]{24}$/.test(targetMsgId) ? new ObjectId(targetMsgId) : targetMsgId;
          const existingMsg = await db.collection('messages').findOne({ _id: msgObjId, ...channelQuery });
          if (!existingMsg) return json(res, 404, { error: 'Message not found.' }, req);
          const reactions = { ...(existingMsg.reactions || {}) };
          if (reactions.creator === emoji) {
            delete reactions.creator;
          } else {
            reactions.creator = emoji;
          }
          await db.collection('messages').updateOne({ _id: existingMsg._id }, { $set: { reactions } });
          publishChannelEvent(roomChannelId, { type: 'message', channelId: roomChannelId });
          return json(res, 200, { ok: true, id: targetMsgId, reactions }, req);
        }
        if (req.method === 'POST') {
          const voiceMeta = body.voiceMeta && body.voiceMeta.dataUrl ? body.voiceMeta : null;
          const photoMeta = body.photoMeta && body.photoMeta.dataUrl ? body.photoMeta : null;
          const memeMeta =
            body.memeMeta && typeof body.memeMeta === 'object' && body.memeMeta.topText !== undefined
              ? {
                  id: String(body.memeMeta.id || 'custom').slice(0, 40),
                  title: String(body.memeMeta.title || 'Meme Drop').slice(0, 60),
                  topText: String(body.memeMeta.topText || '').slice(0, 120),
                  bottomText: String(body.memeMeta.bottomText || '').slice(0, 120),
                  category: String(body.memeMeta.category || 'Vibe').slice(0, 24),
                  sticker: String(body.memeMeta.sticker || '😂').slice(0, 10),
                  palette: String(body.memeMeta.palette || 'rose').slice(0, 24),
                  vibeTag: String(body.memeMeta.vibeTag || '').slice(0, 32)
                }
              : null;
          const rawText = String(body.body || body.text || '').trim();
          const fallbackText =
            rawText ||
            (memeMeta
              ? `Sent a meme: ${memeMeta.title}`
              : voiceMeta
              ? '🎤 Sent a voice note ♥'
              : photoMeta
              ? '📷 Sent a live camera snap ♥'
              : '');
          if (!fallbackText && !voiceMeta && !photoMeta && !memeMeta) {
            return json(res, 400, { error: 'Write a message, meme, or attach a voice/camera note first.' }, req);
          }

          // TRUE ZERO-KNOWLEDGE: Never decrypt client AD_E2EE_V2/V1 ciphertext on server!
          const clientSentCiphertext = isE2eeCiphertext(fallbackText);
          let storedBody = fallbackText;
          let e2eeCiphertext = clientSentCiphertext ? fallbackText : String(body.e2eeCiphertext || '');
          let serverEncryptedAtRest = false;
          if (!clientSentCiphertext && !e2eeCiphertext && fallbackText && connection.verificationCode) {
            try {
              e2eeCiphertext = await encryptChatMessage(fallbackText, {
                verificationCode: connection.verificationCode,
                channelId: roomChannelId,
                senderRole: 'creator'
              });
              storedBody = e2eeCiphertext;
              serverEncryptedAtRest = true;
            } catch {
              // ignore
            }
          }

          const nowIso = new Date().toISOString();
          const isEncrypted = Boolean(body.e2ee || e2eeCiphertext || clientSentCiphertext);
          const keyFp =
            body.keyFingerprint ||
            (connection.verificationCode
              ? deriveE2eeFingerprint(connection.verificationCode)
              : '');
          const e2eeAlg = body.e2eeAlg || (storedBody.startsWith('AD_E2EE_V2:ecdh:') ? 'ECDH-P256-HKDF-SHA256-AES-256-GCM' : 'HKDF-SHA256-AES-256-GCM');
          const inserted = await db.collection('messages').insertOne({
            connectionId: connId,
            channelId: roomChannelId,
            ownerCreatorId: ownerIdStr,
            inviteToken: String(connection.inviteToken || ''),
            senderRole: 'creator',
            senderName: creator.displayName,
            body: storedBody,
            text: storedBody,
            e2eeCiphertext,
            serverEncryptedAtRest,
            voiceMeta,
            photoMeta,
            memeMeta,
            reactions: {},
            e2ee: isEncrypted,
            e2eeAlg,
            keyFingerprint: keyFp,
            seenAt: null,
            createdAt: nowIso
          });
          const msgObj = {
            id: inserted.insertedId.toString(),
            channelId: roomChannelId,
            senderRole: 'creator',
            senderName: creator.displayName,
            body: storedBody,
            text: storedBody,
            e2eeCiphertext,
            voiceMeta,
            photoMeta,
            memeMeta,
            reactions: {},
            e2ee: isEncrypted,
            e2eeAlg,
            keyFingerprint: keyFp,
            seenAt: null,
            createdAt: nowIso
          };
          publishChannelEvent(roomChannelId, { type: 'message', channelId: roomChannelId, message: msgObj });
          return json(res, 201, { message: msgObj }, req);
        }
      }

      if (subRoute === 'orders') {
        if (req.method === 'GET') {
          const list = await db
            .collection('orders')
            .find({ connectionId: connId, orderedByRole: 'creator' })
            .sort({ createdAt: -1 })
            .toArray();
          return json(
            res,
            200,
            {
              orders: list.map((o) => ({
                id: o._id.toString(),
                brandId: o.brandId,
                brandName: o.brandName,
                itemId: o.itemId,
                itemName: o.itemName,
                etaMinutes: o.etaMinutes,
                phoneNumber: o.phoneNumber || '',
                note: o.note,
                orderedByName: o.orderedByName,
                privateOnly: true,
                createdAt: o.createdAt
              }))
            },
            req
          );
        }
        if (req.method === 'POST') {
          const brand =
            brandCatalog.find((b) => b.id === (body.brandId || body.brandSlug)) ||
            brandCatalog[0];
          const item =
            brand.items.find((i) => i.id === body.itemId) || brand.items[0];
          const note = String(body.note || '').trim();
          const phoneNumber = String(body.phoneNumber || '').replace(/\D/g, '').slice(0, 10);
          const nowIso = new Date().toISOString();
          const orderedByName = creator.displayName;

          // Strictly Private Order Record — NEVER insert into shared chat messages!
          const orderDoc = {
            connectionId: connId,
            brandId: brand.id,
            brandName: brand.name,
            itemId: item.id,
            itemName: body.itemTitle || item.name,
            etaMinutes: item.etaMinutes,
            phoneNumber,
            city: body.city || 'Hyderabad',
            address: body.address || '',
            note,
            orderedByRole: 'creator',
            orderedByName,
            privateOnly: true,
            createdAt: nowIso
          };
          const inserted = await db.collection('orders').insertOne(orderDoc);

          return json(
            res,
            201,
            { order: { ...orderDoc, id: inserted.insertedId.toString() } },
            req
          );
        }
      }

      if (subRoute === 'dates') {
        if (req.method === 'GET') {
          const list = await db
            .collection('dates')
            .find({ connectionId: connId })
            .sort({ createdAt: -1 })
            .toArray();
          return json(res, 200, { dates: list }, req);
        }
        if (req.method === 'POST') {
          const title = String(body.title || 'Candlelight Dinner Date ♥').trim();
          const location = String(body.location || 'Olive Bistro, Durgam Cheruvu').trim();
          const dateTime = String(body.dateTime || '').trim();
          const description = String(body.description || 'Just the two of us ♥').trim();
          const nowIso = new Date().toISOString();
          const senderName = creator.displayName;

          const dateMeta = {
            title,
            location,
            dateTime,
            description,
            createdBy: senderName,
            createdAt: nowIso
          };
          await db.collection('dates').insertOne({ connectionId: connId, ...dateMeta });

          await db.collection('messages').insertOne({
            connectionId: connId,
            channelId: roomChannelId,
            ownerCreatorId: ownerIdStr,
            inviteToken: String(connection.inviteToken || ''),
            senderRole: 'creator',
            senderName,
            body: `🕯️ ${senderName} planned an upcoming date: "${title}" at ${location}! Tap below to add it directly to Google Calendar ♥`,
            dateMeta,
            createdAt: nowIso
          });

          return json(res, 201, { date: dateMeta }, req);
        }
      }

      if (subRoute === 'photos') {
        if (req.method === 'GET') {
          const list = await db
            .collection('photos')
            .find({ connectionId: connId })
            .sort({ createdAt: -1 })
            .toArray();
          return json(
            res,
            200,
            {
              photos: list.map((p) => ({
                id: p._id.toString(),
                dataUrl: p.dataUrl,
                caption: p.caption,
                uploadedBy: p.uploadedBy || 'creator',
                createdAt: p.createdAt
              }))
            },
            req
          );
        }
        if (req.method === 'POST') {
          const dataUrl = String(body.dataUrl || '');
          const caption = String(body.caption || '').trim();
          if (!dataUrl.startsWith('data:image/')) {
            return json(res, 400, { error: 'Invalid image data.' }, req);
          }
          const nowIso = new Date().toISOString();
          const senderName = creator.displayName;
          const inserted = await db.collection('photos').insertOne({
            connectionId: connId,
            dataUrl,
            caption,
            uploadedBy: 'creator',
            createdAt: nowIso
          });
          const photoMeta = {
            id: inserted.insertedId.toString(),
            dataUrl,
            caption: caption || `Shared by ${senderName}`,
            createdAt: nowIso
          };

          await db.collection('messages').insertOne({
            connectionId: connId,
            channelId: roomChannelId,
            ownerCreatorId: ownerIdStr,
            inviteToken: String(connection.inviteToken || ''),
            senderRole: 'creator',
            senderName,
            body: caption ? `📸 ${caption}` : `📸 Shared a private photo`,
            photoMeta,
            createdAt: nowIso
          });

          return json(res, 201, { photo: photoMeta }, req);
        }
      }
    }

    return json(res, 404, { error: `Endpoint /api/${action} not found.` }, req);
  } catch (error) {
    const statusCode =
      typeof error?.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 600
        ? error.statusCode
        : 500;
    console.error('API Error:', error);
    return json(
      res,
      statusCode,
      {
        error: error.message || 'Internal server error',
        ...(error?.code ? { code: error.code } : {})
      },
      req
    );
  }
}
