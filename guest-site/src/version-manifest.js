/**
 * AFTERDARK Semantic 4-Segment Version Manifest (Guest Portal)
 *
 * Format: MAJOR_GEN . PLATFORM_CHANNEL . FEATURE_MILESTONE . PATCH_SCOPE
 * Current Release: 2.0.2.8
 */

export const APP_VERSION = '2.0.2.8';
export const APP_VERSION_TAG = 'v2.0.2.8';
export const APP_VERSION_CODENAME = 'Private Couple Sanctuary · P2P Partner Gifting · Unified Web & Android';
export const APP_RELEASE_DATE = '2026-11-09';

export const VERSION_SEGMENTS = [
  {
    index: 1,
    digit: '2',
    code: 'MAJOR_GEN',
    title: 'Gen-2 Host + Guest 1-on-1 Core',
    meaning:
      'Private 1-on-1 Host & Guest room architecture with custom QR pairing and 6-digit OTP verification.',
    hintLocation: 'Host & Guest Pairing Core'
  },
  {
    index: 2,
    digit: '0',
    code: 'STORE_CHANNEL',
    title: 'Web, PWA & Android Distribution Channel',
    meaning:
      'Unified compatibility across Desktop/Mobile Web, installable PWA, Uptodown Universal APK, PhonePe Indus Appstore, Microsoft Store (PWA) & GitHub Releases.',
    hintLocation: 'Web PWA & Android Packaging'
  },
  {
    index: 3,
    digit: '2',
    code: 'FEATURE_MILESTONE',
    title: '100 Top Indian Brands + Google Sign-In + Adaptive Traffic Shield',
    meaning:
      '100 curated Indian brands for in-chat discovery & direct brand links, 1-click Google Sign-In, and adaptive surge protection.',
    hintLocation: 'Brand Catalog, Auth & Surge Shield'
  },
  {
    index: 4,
    digit: '8',
    code: 'UPDATE_PATCH_LOC',
    title: 'Unified Single-Origin Deployment, P2P Partner UPI Gifting & Hardened Auth',
    meaning:
      'Unified Vercel host/API/guest deployment, peer-to-peer partner UPI intent gifting with user-entered recipient UPI IDs, and hardened session & revocation persistence.',
    hintLocation: 'Unified Deployment, P2P Gifting & Security'
  }
];

export const VERSION_UPDATE_LOCATIONS = [
  {
    id: 'loc-uptodown-autosync',
    version: '2.0.2.8',
    area: 'Uptodown Universal Android APK & Release Sync',
    file: 'Android Universal Release Pipeline',
    status: 'UPDATED',
    summary:
      'Universal all-ABI Android APK distribution with semantic versioning, Play-Services-free standalone execution, and automated release metadata.'
  },
  {
    id: 'loc-p2p-upi-gifting',
    version: '2.0.2.8',
    area: 'Peer-to-Peer Partner UPI Gifting',
    file: 'Partner Gifting & UPI Intent Flow',
    status: 'UPDATED',
    summary:
      'Strictly peer-to-peer UPI intent generation using the chat partner’s manually entered UPI ID, sender-chosen amount, optional note, and available UPI apps with honest pending status.'
  },
  {
    id: 'loc-version-core',
    version: '2.0.2.8',
    area: 'Release Metadata & Platform Matrix',
    file: 'Release Metadata Module',
    status: 'UPDATED',
    summary: '4-segment semantic version decoder (2.0.2.8) and cross-platform Web, PWA, and Android readiness matrix.'
  },
  {
    id: 'loc-apk-notif-audio',
    version: '2.0.2.6',
    area: 'Android Notification & Audio Synthesizer',
    file: 'Audio & Notification Experience',
    status: 'UPDATED',
    summary:
      'Distinct Android chime, notification support, and animated heads-up message banner.'
  },
  {
    id: 'loc-100-indian-brands',
    version: '2.0.2.6',
    area: '100 Top Indian Brands In-Chat Catalog',
    file: 'Indian Brand Discovery Engine',
    status: 'UPDATED',
    summary:
      '100 curated Indian brands across Quick Commerce, Food, Fashion, Jewellery, Beauty, Gadgets, Stays & OTT.'
  },
  {
    id: 'loc-traffic-control',
    version: '2.0.2.6',
    area: 'Adaptive Traffic Control & Surge Protection',
    file: 'Traffic & Reliability Layer',
    status: 'UPDATED',
    summary:
      'Token-bucket rate limiter, priority couple-chat lane, request coalescing, and automatic exponential backoff retry.'
  },
  {
    id: 'loc-google-auth',
    version: '2.0.2.6',
    area: 'Google Account Authentication (Web & Android)',
    file: 'Authentication Layer',
    status: 'UPDATED',
    summary:
      'Firebase-backed Google Sign-In with secure server-verified session tokens and persistent room state.'
  },
  {
    id: 'loc-e2ee-notch',
    version: '2.0.2.2',
    area: 'End-to-End Encrypted Chat & Mobile Safe-Area',
    file: 'Encryption & Mobile Layout',
    status: 'VERIFIED',
    summary:
      'Zero-knowledge encrypted messaging with seamless mobile notch safe-area support across devices.'
  }
];

export const STORE_COMPATIBILITY_MATRIX = [
  {
    storeId: 'uptodown-android',
    name: 'Uptodown Android App Store',
    packageId: 'com.afterdark.universe',
    status: 'READY',
    features: 'Universal APK (All ABIs) · Play-Services-Free · Automated Semantic Release Metadata'
  },
  {
    storeId: 'phonepe-indus',
    name: 'PhonePe Developer (Indus Appstore)',
    packageId: 'com.afterdark.universe',
    status: 'READY',
    features: 'Signed AAB & APK · 100 Indian Brands · Peer-to-Peer UPI Partner Gifting'
  },
  {
    storeId: 'microsoft-store-pwa',
    name: 'Microsoft Store (Windows 10/11 Free PWA)',
    packageId: 'com.afterdark.universe',
    status: 'READY',
    features: 'Free Hosted Web/PWA · Instant Auto-Updating Web Experience'
  },
  {
    storeId: 'github-releases-pwa',
    name: 'GitHub Releases APK & Universal PWA',
    packageId: 'com.afterdark.universe',
    status: 'READY',
    features: 'Automated CI/CD signed release APK + standalone installable Web App Manifest'
  }
];

export const VERSION_CHANGELOG = [
  {
    version: '2.0.2.8',
    date: '2026-11-09',
    badge: 'CURRENT RELEASE',
    highlights: [
      'Unified single-origin deployment serving Host web app, API, and /guest portal together with persistent MongoDB storage',
      'Peer-to-peer partner UPI gifting using user-entered recipient UPI IDs across installed UPI apps with no fabricated payment receipts',
      'Hardened session signing, strict CORS origin allowlisting, and private CI secret-based Android release signing'
    ]
  },
  {
    version: '2.0.2.6',
    date: '2026-11-08',
    badge: 'MILESTONE',
    highlights: [
      'Auto-incrementing Android versionCode, adaptive surge protection, and single-guest room lock'
    ]
  },
  {
    version: '2.0.2.3',
    date: '2026-11-05',
    badge: 'CORE 2.0',
    highlights: [
      '100 Top Indian Brands integrated into contextual in-chat discovery and brand links',
      '1-Click Google Account Authentication and Adaptive Surge Traffic Control'
    ]
  },
  {
    version: '2.0.1.2',
    date: '2026-11-05',
    badge: 'SECURITY PATCH',
    highlights: [
      'Improved host & guest encrypted message sync and mobile camera notch safe-area layout'
    ]
  },
  {
    version: '2.0.0.1',
    date: '2026-11-04',
    badge: 'FOUNDATION',
    highlights: [
      'Initial Gen-2 Host + Guest 1-on-1 pairing with 6-digit OTP and custom QR code'
    ]
  }
];

export function decodeVersionString(versionStr = APP_VERSION) {
  const parts = String(versionStr || APP_VERSION)
    .trim()
    .replace(/^v/i, '')
    .split('.');
  return {
    raw: `${parts[0] || '2'}.${parts[1] || '0'}.${parts[2] || '2'}.${parts[3] || '8'}`,
    majorGen: Number(parts[0] || 2),
    platformChannel: Number(parts[1] || 0),
    featureMilestone: Number(parts[2] || 2),
    patchScope: Number(parts[3] || 8),
    segments: VERSION_SEGMENTS,
    updateLocations: VERSION_UPDATE_LOCATIONS,
    storeMatrix: STORE_COMPATIBILITY_MATRIX
  };
}
