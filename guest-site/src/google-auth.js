/**
 * AFTERDARK Guest Site — Verified Firebase Google Authentication Engine
 * Discovers public Firebase config from `/api/auth/firebase-config` or `VITE_FIREBASE_*`
 * and strictly uses `signInWithPopup` + cryptographic Firebase ID token verification.
 */

import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, signInWithPopup, GoogleAuthProvider, onAuthStateChanged } from 'firebase/auth';
import { resilientApiRequest } from './couple-sync';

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
let isSigningIn = false;
let cachedGoogleAccessToken = null;

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

async function getFirebaseAuthInstance(apiFn = resilientApiRequest) {
  if (cachedAuthInstance) return cachedAuthInstance;
  let config = resolveStaticFirebaseConfig();

  if ((!config.apiKey || !config.projectId) && !runtimeFirebaseConfig) {
    try {
      const discovered = await apiFn('/auth/firebase-config');
      if (discovered?.configured && discovered?.config?.apiKey && discovered?.config?.projectId) {
        runtimeFirebaseConfig = discovered.config;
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

export async function signInWithGoogleAccount(apiFn = resilientApiRequest) {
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
      body: JSON.stringify({ idToken, isAdultConfirmed: true })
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
