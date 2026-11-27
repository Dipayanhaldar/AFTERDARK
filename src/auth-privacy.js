/**
 * AFTERDARK — Email Privacy Shield, Google Groups Alias & Cross-Site Auth Bridge Helpers
 *
 * Pure utilities so personal Gmail/mail IDs are masked or replaced with a Google Group /
 * privacy alias everywhere in the UI, client caches, request headers, and public payloads.
 */

export function maskEmailAddress(rawEmail = '') {
  const email = String(rawEmail || '').trim().toLowerCase();
  const atIndex = email.indexOf('@');
  if (atIndex <= 0 || atIndex === email.length - 1) {
    return 'shielded@afterdark.group';
  }
  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);

  const maskedLocal =
    local.length <= 2
      ? `${local[0] || 'u'}***`
      : local.length <= 5
      ? `${local.slice(0, 1)}***${local.slice(-1)}`
      : `${local.slice(0, 2)}***${local.slice(-2)}`;

  const domainParts = domain.split('.');
  if (domainParts.length >= 2) {
    const mainLabel = domainParts[0];
    const tld = domainParts.slice(1).join('.');
    const maskedDomain =
      mainLabel.length <= 2
        ? `${mainLabel[0] || 'g'}***`
        : `${mainLabel.slice(0, 1)}***${mainLabel.slice(-1)}`;
    return `${maskedLocal}@${maskedDomain}.${tld}`;
  }

  return `${maskedLocal}@***`;
}

export function normalizeGoogleGroupEmail(rawInput = '') {
  const clean = String(rawInput || '').trim().toLowerCase().slice(0, 160);
  if (!clean) return '';
  // Accept standard email/group address format like my-group@googlegroups.com
  const match = clean.match(/^[a-z0-9._+-]{2,64}@[a-z0-9.-]{2,64}\.[a-z]{2,24}$/i);
  return match ? clean : '';
}

export function derivePrivateGroupHandle(seed = '', customGroupEmail = '') {
  const normalizedGroup = normalizeGoogleGroupEmail(customGroupEmail);
  if (normalizedGroup) return normalizedGroup;

  const cleanSeed = String(seed || 'afterdark').replace(/[^a-zA-Z0-9]/g, '');
  let hash = 2166136261;
  for (let i = 0; i < cleanSeed.length; i += 1) {
    hash ^= cleanSeed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const tag = (hash >>> 0).toString(36).slice(0, 6).padStart(6, '0');
  return `ad-shield-${tag}@googlegroups.com`;
}

export function buildPrivacySafeUserView(rawUser, { hideEmail = true, groupAlias = '' } = {}) {
  if (!rawUser || typeof rawUser !== 'object') return null;
  const rawEmail = String(rawUser.email || '').trim().toLowerCase();
  const masked = rawUser.maskedEmail || (rawEmail ? maskEmailAddress(rawEmail) : 'shielded@afterdark.group');
  const resolvedGroupAlias =
    normalizeGoogleGroupEmail(groupAlias || rawUser.groupAlias || '') ||
    derivePrivateGroupHandle(rawUser.id || rawUser.googleUid || rawEmail || rawUser.displayName);

  const privacyShield = hideEmail !== false && rawUser.privacyShield !== false;

  return {
    id: String(rawUser.id || rawUser._id || ''),
    displayName: String(rawUser.displayName || rawUser.handle || 'Creator').slice(0, 80),
    handle: String(rawUser.handle || rawUser.displayName || 'Creator').slice(0, 80),
    email: privacyShield ? masked : rawEmail || masked,
    maskedEmail: masked,
    groupAlias: resolvedGroupAlias,
    emailHash: String(rawUser.emailHash || ''),
    photoURL: String(rawUser.photoURL || ''),
    authProvider: String(rawUser.authProvider || 'google'),
    privacyShield
  };
}

export function isAllowedByGoogleGroupPolicy(
  userEmail = '',
  { allowedGroupEmails = '', allowedDomains = '' } = {}
) {
  const email = String(userEmail || '').trim().toLowerCase();
  if (!email || !email.includes('@')) return false;

  const allowedList = String(allowedGroupEmails || '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  const domainList = String(allowedDomains || '')
    .split(',')
    .map((item) => item.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);

  if (allowedList.length === 0 && domainList.length === 0) {
    return true;
  }

  if (allowedList.includes(email)) {
    return true;
  }

  const domain = email.split('@')[1] || '';
  if (domainList.includes(domain)) {
    return true;
  }

  return false;
}

export function resolveAuthBridgeOrigin({
  currentOrigin = '',
  apiOrigin = '',
  configuredBridgeOrigin = '',
  fallbackOrigin = 'https://afterdark-social-universe.vercel.app'
} = {}) {
  const normalize = (val) => String(val || '').trim().replace(/\/+$/, '');
  const isNativeOrLocal = (origin) => {
    const lower = origin.toLowerCase();
    return (
      !lower ||
      lower.startsWith('capacitor://') ||
      lower.startsWith('file://') ||
      /^https?:\/\/localhost(:\d+)?$/i.test(lower) ||
      /^https?:\/\/127\.0\.0\.1(:\d+)?$/i.test(lower)
    );
  };

  const explicit = normalize(configuredBridgeOrigin);
  if (explicit && /^https?:\/\//i.test(explicit)) {
    return explicit.includes('://ais-dev-')
      ? explicit.replace('://ais-dev-', '://ais-pre-')
      : explicit;
  }

  const cleanApi = normalize(apiOrigin).replace(/\/api$/i, '');
  if (cleanApi && /^https:\/\//i.test(cleanApi) && !isNativeOrLocal(cleanApi)) {
    return cleanApi.includes('://ais-dev-')
      ? cleanApi.replace('://ais-dev-', '://ais-pre-')
      : cleanApi;
  }

  const cleanCurrent = normalize(currentOrigin);
  if (cleanCurrent && /^https?:\/\//i.test(cleanCurrent) && !isNativeOrLocal(cleanCurrent)) {
    return cleanCurrent.includes('://ais-dev-')
      ? cleanCurrent.replace('://ais-dev-', '://ais-pre-')
      : cleanCurrent;
  }

  return normalize(fallbackOrigin);
}
