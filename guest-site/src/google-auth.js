/**
 * AFTERDARK Guest Site — Verified Firebase Google Authentication Engine + Universal Auth Bridge
 * Discovers public Firebase config from `/api/auth/firebase-config` or `VITE_FIREBASE_*`,
 * masks personal mail IDs via Privacy Shield / Google Groups alias, and supports
 * cross-site / APK Auth Bridge handoff when hosted on any external domain.
 */

import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged
} from 'firebase/auth';
import { resilientApiRequest, isCapacitorNativeOrigin, getPublicOrigin } from './couple-sync';
import { isAndroidApkRuntime } from './notification-sound';
import { resolveAuthBridgeOrigin, normalizeGoogleGroupEmail } from './auth-privacy.js';

function resolveStaticFirebaseConfig() {
  const env = (typeof import.meta !== 'undefined' && import.meta.env) || {};
  return {
    apiKey: String(env.VITE_FIREBASE_API_KEY || '').trim(),
    authDomain: String(env.VITE_FIREBASE_AUTH_DOMAIN || '').trim(),
    projectId: String(env.VITE_FIREBASE_PROJECT_ID || '').trim(),
    storageBucket: String(env.VITE_FIREBASE_STORAGE_BUCKET || '').trim(),
    messagingSenderId: String(env.VITE_FIREBASE_MESSAGING_SENDER_ID || '').trim(),
    appId: String(env.VITE_FIREBASE_APP_ID || '').trim()
  };
}

let cachedAuthInstance = null;
let runtimeFirebaseConfig = null;
let runtimeAuthBridgeOrigin = '';
let isSigningIn = false;
let cachedGoogleAccessToken = null;

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

async function getFirebaseAuthInstance(apiFn = resilientApiRequest) {
  if (cachedAuthInstance) return cachedAuthInstance;
  let config = resolveStaticFirebaseConfig();

  if ((!config.apiKey || !config.projectId || !runtimeAuthBridgeOrigin) && !runtimeFirebaseConfig) {
    try {
      const discovered = await apiFn('/auth/firebase-config');
      if (discovered?.configured && discovered?.config?.apiKey && discovered?.config?.projectId) {
        runtimeFirebaseConfig = discovered.config;
      }
      if (discovered?.authBridgeOrigin) {
        runtimeAuthBridgeOrigin = String(discovered.authBridgeOrigin).trim();
      }
    } catch {
      // ignore discovery error
    }
  }

  if (runtimeFirebaseConfig) {
    config = { ...config, ...runtimeFirebaseConfig };
  }

  if (!config.apiKey || !config.projectId) {
    return null;
  }

  const app = getApps().length > 0 ? getApp() : initializeApp(config);
  cachedAuthInstance = getAuth(app);
  return cachedAuthInstance;
}

export const initGoogleAuthListener = (onAuthSuccess, onAuthFailure) => {
  const config = resolveStaticFirebaseConfig();
  if (!config.apiKey || !config.projectId) {
    if (onAuthFailure) onAuthFailure();
    return () => {};
  }
  try {
    const app = getApps().length > 0 ? getApp() : initializeApp(config);
    const auth = getAuth(app);
    return onAuthStateChanged(auth, (user) => {
      if (user && cachedGoogleAccessToken) {
        if (onAuthSuccess) onAuthSuccess(user, cachedGoogleAccessToken);
      } else if (!isSigningIn) {
        cachedGoogleAccessToken = null;
        if (onAuthFailure) onAuthFailure();
      }
    });
  } catch {
    if (onAuthFailure) onAuthFailure();
    return () => {};
  }
};

export const getGoogleAccessTokenInMemory = () => cachedGoogleAccessToken;

export async function startGoogleAuthBridge(
  apiFn = resilientApiRequest,
  { hideEmail = true, groupAlias = '' } = {}
) {
  await getFirebaseAuthInstance(apiFn);
  const envObj = (typeof import.meta !== 'undefined' && import.meta.env) || {};
  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const bridgeOrigin = resolveAuthBridgeOrigin({
    currentOrigin,
    apiOrigin: envObj.VITE_API_BASE_URL || envObj.VITE_PRIMARY_APP_URL || runtimeAuthBridgeOrigin,
    configuredBridgeOrigin: envObj.VITE_AUTH_BRIDGE_ORIGIN || runtimeAuthBridgeOrigin,
    fallbackOrigin: getPublicOrigin()
  });
  const initRes = await apiFn('/auth/bridge/init', {
    method: 'POST',
    body: JSON.stringify({
      origin: currentOrigin,
      platform: isAndroidApkRuntime() || isCapacitorNativeOrigin() ? 'android-apk' : 'guest-web',
      hideEmail: hideEmail !== false,
      groupAlias: normalizeGoogleGroupEmail(groupAlias)
    })
  });
  return {
    bridgeId: initRes.bridgeId,
    bridgeSecret: initRes.bridgeSecret,
    pairingCode: initRes.pairingCode,
    expiresAt: initRes.expiresAt,
    bridgeOrigin,
    bridgeUrl: `${bridgeOrigin}/?auth_bridge=${encodeURIComponent(initRes.bridgeId)}`,
    currentOrigin
  };
}

export async function pollGoogleAuthBridge(bridgeId, bridgeSecret, apiFn = resilientApiRequest) {
  if (!bridgeId || !bridgeSecret) return { ok: false, status: 'invalid' };
  return apiFn(`/auth/bridge/poll?bridgeId=${encodeURIComponent(bridgeId)}`, {
    method: 'GET',
    headers: { 'X-Bridge-Secret': bridgeSecret }
  });
}

export async function consumeGoogleRedirectSignIn(apiFn = resilientApiRequest) {
  const auth = await getFirebaseAuthInstance(apiFn);
  if (!auth) return null;
  try {
    const result = await getRedirectResult(auth);
    if (!result?.user) return null;
    const idToken = await result.user.getIdToken(true);
    const backendSession = await apiFn('/auth/google', {
      method: 'POST',
      body: JSON.stringify({ idToken, hideEmail: true, isAdultConfirmed: true })
    });
    return {
      ok: true,
      firebaseUser: result.user,
      sessionToken: backendSession.sessionToken,
      user: backendSession.user
    };
  } catch {
    return null;
  }
}

export async function signInWithGoogleAccount(
  apiFn = resilientApiRequest,
  { hideEmail = true, groupAlias = '', preferBridge = false } = {}
) {
  const cleanGroup = normalizeGoogleGroupEmail(groupAlias);

  if (preferBridge || isAndroidApkRuntime() || isCapacitorNativeOrigin()) {
    try {
      const bridge = await startGoogleAuthBridge(apiFn, { hideEmail, groupAlias: cleanGroup });
      return {
        ok: false,
        requiresBridge: true,
        bridgeReason:
          'APK / App WebView detected: Complete 1-tap Google Sign-In in your system browser.',
        bridge
      };
    } catch (bridgeErr) {
      return {
        ok: false,
        error: bridgeErr?.message || 'Could not initialize Google Sign-In bridge.'
      };
    }
  }

  const auth = await getFirebaseAuthInstance(apiFn);
  if (!auth) {
    return {
      ok: false,
      error: 'Firebase Sign-In is unavailable on this host. Please join using your partner’s 6-digit OTP.'
    };
  }

  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, googleProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    cachedGoogleAccessToken = credential?.accessToken || 'firebase-verified';
    const fbUser = result.user;
    const idToken = await fbUser.getIdToken(true);

    const backendSession = await apiFn('/auth/google', {
      method: 'POST',
      body: JSON.stringify({
        idToken,
        hideEmail: hideEmail !== false,
        groupAlias: cleanGroup,
        isAdultConfirmed: true
      })
    });

    return {
      ok: true,
      firebaseUser: fbUser,
      accessToken: cachedGoogleAccessToken,
      sessionToken: backendSession.sessionToken,
      user: backendSession.user
    };
  } catch (err) {
    const code = String(err?.code || '');
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      return { ok: false, cancelled: true };
    }
    if (
      code === 'auth/unauthorized-domain' ||
      code === 'auth/operation-not-supported-in-this-environment' ||
      code === 'auth/web-storage-unsupported'
    ) {
      try {
        const bridge = await startGoogleAuthBridge(apiFn, { hideEmail, groupAlias: cleanGroup });
        return {
          ok: false,
          requiresBridge: true,
          bridgeReason:
            'External site detected: Use the 1-tap Google Auth Bridge below (works on any published site).',
          bridge
        };
      } catch {
        // fall through
      }
    }
    if (code === 'auth/popup-blocked') {
      try {
        await signInWithRedirect(auth, googleProvider);
        return { ok: false, redirecting: true };
      } catch {
        // fall through
      }
    }
    return {
      ok: false,
      error: err?.message || 'Firebase Google Sign-In could not complete.'
    };
  } finally {
    isSigningIn = false;
  }
}

export async function signOutGoogleAccount() {
  try {
    if (cachedAuthInstance) await cachedAuthInstance.signOut();
  } catch {
    // ignore
  } finally {
    cachedGoogleAccessToken = null;
  }
}
