/**
 * AFTERDARK — Verified Firebase Google Authentication Engine + Universal APK/Cross-Site Bridge
 *
 * Uses REAL Firebase Authentication (`signInWithPopup` + `signInWithRedirect` fallback +
 * Universal Cross-Site / Android APK Auth Bridge) configured via `/src/firebase.js`
 * (`/firebase-applet-config.json`), obtains a cryptographically signed Firebase ID token,
 * masks personal email addresses via Privacy Shield / Google Groups alias, syncs the
 * shielded profile to Firestore `/users/{uid}`, and exchanges the verified ID token with `/api/auth/google`.
 */

import {
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  onAuthStateChanged,
  GoogleAuthProvider
} from 'firebase/auth';
import {
  auth,
  ensureFirebaseReady,
  googleProvider,
  syncUserProfileToFirestore
} from './firebase.js';
import {
  resilientApiRequest,
  isCapacitorNativeOrigin,
  getPublicOrigin
} from './couple-sync';
import { isAndroidApkRuntime } from './notification-sound';
import { resolveAuthBridgeOrigin, normalizeGoogleGroupEmail } from './auth-privacy.js';

let isSigningIn = false;
let cachedGoogleAccessToken = null;
const PENDING_REDIRECT_PRIVACY_KEY = 'afterdark_google_privacy_opts_v1';

export function getAuthBridgeIdFromLocation() {
  if (typeof window === 'undefined') return '';
  const params = new URLSearchParams(window.location.search || '');
  const id = String(params.get('auth_bridge') || '').trim();
  if (id) return id;
  const pathname = String(window.location.pathname || '').replace(/\/+$/, '');
  if (pathname === '/auth-bridge') {
    return String(params.get('bridgeId') || 'direct').trim();
  }
  return '';
}

export const initGoogleAuthListener = (onAuthSuccess, onAuthFailure) => {
  if (!auth) {
    if (onAuthFailure) onAuthFailure();
    return () => {};
  }
  try {
    return onAuthStateChanged(auth, (user) => {
      if (user) {
        if (cachedGoogleAccessToken) {
          if (onAuthSuccess) onAuthSuccess(user, cachedGoogleAccessToken);
        } else if (!isSigningIn) {
          cachedGoogleAccessToken = null;
          if (onAuthFailure) onAuthFailure();
        }
      } else {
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

export function hasPendingGoogleRedirectSignIn() {
  if (typeof window === 'undefined') return false;
  try {
    return Boolean(window.sessionStorage.getItem(PENDING_REDIRECT_PRIVACY_KEY));
  } catch {
    return false;
  }
}

async function resolveBridgeHostOrigin(apiFn = resilientApiRequest) {
  const envObj = (typeof import.meta !== 'undefined' && import.meta.env) || {};
  let serverBridgeOrigin = '';
  try {
    const cfg = await apiFn('/auth/firebase-config');
    if (cfg?.authBridgeOrigin) {
      serverBridgeOrigin = String(cfg.authBridgeOrigin).trim();
    }
  } catch {
    // ignore discovery error
  }
  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  return resolveAuthBridgeOrigin({
    currentOrigin,
    apiOrigin: envObj.VITE_API_BASE_URL || serverBridgeOrigin,
    configuredBridgeOrigin: serverBridgeOrigin,
    fallbackOrigin: getPublicOrigin()
  });
}

/**
 * Starts a short-lived one-time cryptographic Auth Bridge session so any Android APK
 * or externally published site can sign in via an authorized browser tab.
 */
export async function startGoogleAuthBridge(
  apiFn = resilientApiRequest,
  { hideEmail = true, groupAlias = '' } = {}
) {
  const cleanGroup = normalizeGoogleGroupEmail(groupAlias);
  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const platform =
    isAndroidApkRuntime() || isCapacitorNativeOrigin() ? 'android-apk' : 'external-web';

  const [initRes, bridgeOrigin] = await Promise.all([
    apiFn('/auth/bridge/init', {
      method: 'POST',
      body: JSON.stringify({
        origin: currentOrigin,
        platform,
        hideEmail: hideEmail !== false,
        groupAlias: cleanGroup
      })
    }),
    resolveBridgeHostOrigin(apiFn)
  ]);

  const bridgeUrl = `${bridgeOrigin}/?auth_bridge=${encodeURIComponent(initRes.bridgeId)}`;
  return {
    bridgeId: initRes.bridgeId,
    bridgeSecret: initRes.bridgeSecret,
    pairingCode: initRes.pairingCode,
    expiresAt: initRes.expiresAt,
    bridgeOrigin,
    bridgeUrl,
    currentOrigin,
    platform
  };
}

export async function pollGoogleAuthBridge(bridgeId, bridgeSecret, apiFn = resilientApiRequest) {
  if (!bridgeId || !bridgeSecret) return { ok: false, status: 'invalid' };
  return apiFn(`/auth/bridge/poll?bridgeId=${encodeURIComponent(bridgeId)}`, {
    method: 'GET',
    headers: {
      'X-Bridge-Secret': bridgeSecret
    }
  });
}

export async function completeGoogleAuthBridge(
  bridgeId,
  apiFn = resilientApiRequest,
  { hideEmail = true, groupAlias = '' } = {}
) {
  const activeAuth = auth || (await ensureFirebaseReady(apiFn)).auth;
  if (!activeAuth) {
    return { ok: false, error: 'Firebase Authentication is not configured on this host.' };
  }
  try {
    isSigningIn = true;
    const result = await signInWithPopup(activeAuth, googleProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    cachedGoogleAccessToken = credential?.accessToken || 'firebase-verified';

    const fbUser = result.user;
    const idToken = await fbUser.getIdToken(true);
    const cleanGroup = normalizeGoogleGroupEmail(groupAlias);

    syncUserProfileToFirestore(fbUser, {
      hideEmail: hideEmail !== false,
      groupAlias: cleanGroup
    }).catch(() => {});

    const completed = await apiFn('/auth/bridge/complete', {
      method: 'POST',
      body: JSON.stringify({
        bridgeId,
        idToken,
        hideEmail: hideEmail !== false,
        groupAlias: cleanGroup
      })
    });

    return {
      ok: true,
      completed: true,
      pairingCode: completed.pairingCode,
      user: completed.user
    };
  } catch (err) {
    const code = String(err?.code || '');
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      return { ok: false, cancelled: true };
    }
    return {
      ok: false,
      error: err?.message || 'Google Bridge Sign-In could not complete.'
    };
  } finally {
    isSigningIn = false;
  }
}

export async function consumeGoogleRedirectSignIn(apiFn = resilientApiRequest) {
  if (typeof window === 'undefined') return null;
  const activeAuth = auth || (await ensureFirebaseReady(apiFn)).auth;
  if (!activeAuth) return null;
  try {
    const result = await getRedirectResult(activeAuth);
    if (!result?.user) {
      try {
        sessionStorage.removeItem(PENDING_REDIRECT_PRIVACY_KEY);
      } catch {
        // ignore unavailable session storage
      }
      return null;
    }
    const credential = GoogleAuthProvider.credentialFromResult(result);
    cachedGoogleAccessToken = credential?.accessToken || 'firebase-verified';
    const fbUser = result.user;
    const idToken = await fbUser.getIdToken(true);

    let savedOpts = { hideEmail: true, groupAlias: '' };
    try {
      const raw = sessionStorage.getItem(PENDING_REDIRECT_PRIVACY_KEY);
      if (raw) savedOpts = JSON.parse(raw);
      sessionStorage.removeItem(PENDING_REDIRECT_PRIVACY_KEY);
    } catch {
      // ignore
    }

    syncUserProfileToFirestore(fbUser, savedOpts).catch(() => {});

    const backendSession = await apiFn('/auth/google', {
      method: 'POST',
      body: JSON.stringify({
        idToken,
        hideEmail: savedOpts.hideEmail !== false,
        groupAlias: normalizeGoogleGroupEmail(savedOpts.groupAlias || ''),
        isAdultConfirmed: true
      })
    });
    if (!backendSession?.sessionToken || !backendSession?.user) return null;
    return {
      ok: true,
      firebaseUser: fbUser,
      accessToken: cachedGoogleAccessToken,
      sessionToken: backendSession.sessionToken,
      user: backendSession.user
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.message || 'Google Sign-In redirect could not complete. Please try again.'
    };
  }
}

/**
 * Signs in strictly with Firebase Google Sign-In (`signInWithPopup`), masking personal email
 * via Privacy Shield / Google Groups Alias, and automatically falling back to the Universal
 * Cross-Site & Android APK Auth Bridge whenever running inside an APK WebView or on an
 * external/unauthorized domain.
 */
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
          'APK / App WebView detected: Complete 1-tap Google Sign-In in your system browser to unlock this app.',
        bridge
      };
    } catch (bridgeErr) {
      return {
        ok: false,
        error: bridgeErr?.message || 'Could not initialize APK Google Sign-In bridge.'
      };
    }
  }

  const activeAuth = auth || (await ensureFirebaseReady(apiFn)).auth;
  if (!activeAuth) {
    return {
      ok: false,
      error: 'Firebase Authentication is not configured. Please sign in with your email and password.'
    };
  }

  try {
    isSigningIn = true;
    const result = await signInWithPopup(activeAuth, googleProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    cachedGoogleAccessToken = credential?.accessToken || 'firebase-verified';

    const fbUser = result.user;
    const idToken = await fbUser.getIdToken(true);

    // Best-effort sync to owner-isolated Firestore `/users/{uid}` with Privacy Shield
    syncUserProfileToFirestore(fbUser, {
      hideEmail: hideEmail !== false,
      groupAlias: cleanGroup
    }).catch(() => {});

    const backendSession = await apiFn('/auth/google', {
      method: 'POST',
      body: JSON.stringify({
        idToken,
        hideEmail: hideEmail !== false,
        groupAlias: cleanGroup,
        isAdultConfirmed: true
      })
    });

    if (!backendSession?.sessionToken || !backendSession?.user) {
      throw new Error('Server could not verify your Google Sign-In session.');
    }

    return {
      ok: true,
      firebaseUser: fbUser,
      accessToken: cachedGoogleAccessToken,
      sessionToken: backendSession.sessionToken,
      user: backendSession.user
    };
  } catch (err) {
    const code = String(err?.code || '');
    if (
      code === 'auth/popup-closed-by-user' ||
      code === 'auth/cancelled-popup-request'
    ) {
      return { ok: false, cancelled: true };
    }
    if (
      code === 'auth/unauthorized-domain' ||
      code === 'auth/operation-not-supported-in-this-environment' ||
      code === 'auth/web-storage-unsupported'
    ) {
      try {
        const bridge = await startGoogleAuthBridge(apiFn, { hideEmail, groupAlias: cleanGroup });
        const host = typeof window !== 'undefined' ? window.location.hostname : 'this site';
        return {
          ok: false,
          requiresBridge: true,
          bridgeReason: `Publishing on ${host}? Use the Universal Google Auth Bridge below (works on any site & APK without domain setup).`,
          bridge
        };
      } catch {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
        return {
          ok: false,
          error: `Domain ${host} needs the Auth Bridge or Authorized Domain setup in Firebase Console.`
        };
      }
    }
    if (code === 'auth/popup-blocked') {
      try {
        sessionStorage.setItem(
          PENDING_REDIRECT_PRIVACY_KEY,
          JSON.stringify({ hideEmail: hideEmail !== false, groupAlias: cleanGroup })
        );
        await signInWithRedirect(activeAuth, googleProvider);
        return { ok: false, redirecting: true };
      } catch {
        const bridge = await startGoogleAuthBridge(apiFn, { hideEmail, groupAlias: cleanGroup }).catch(() => null);
        if (bridge) {
          return {
            ok: false,
            requiresBridge: true,
            bridgeReason: 'Popup was blocked by your browser — use the 1-tap Google Auth Bridge below.',
            bridge
          };
        }
        return {
          ok: false,
          error: 'Google Sign-In popup was blocked by your browser. Please allow popups and try again.'
        };
      }
    }
    if (code === 'auth/operation-not-allowed') {
      return {
        ok: false,
        error: 'Google Sign-In provider is disabled in Firebase Console. Enable Google under Authentication → Sign-in method.'
      };
    }
    return {
      ok: false,
      error: err?.message || 'Firebase Google Sign-In could not complete. Please try again.'
    };
  } finally {
    isSigningIn = false;
  }
}

export async function signOutGoogleAccount() {
  try {
    if (auth) {
      await auth.signOut();
    }
  } catch {
    // ignore signout error if not signed into firebase
  } finally {
    cachedGoogleAccessToken = null;
  }
}
