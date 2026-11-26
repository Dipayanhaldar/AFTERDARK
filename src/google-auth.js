/**
 * AFTERDARK — Verified Firebase Google Authentication Engine
 *
 * Uses REAL Firebase Authentication (`signInWithPopup`) configured via
 * `/src/firebase.js` (`/firebase-applet-config.json`), obtains a cryptographically
 * signed Firebase ID token (`getIdToken(true)`), syncs the verified profile to
 * Firestore `/users/{uid}`, and exchanges the verified ID token with `/api/auth/google`.
 *
 * SECURITY: Unverified email-typing fallbacks are permanently removed so nobody can
 * impersonate or log into another user's account.
 */

import { signInWithPopup, onAuthStateChanged, GoogleAuthProvider } from 'firebase/auth';
import { auth, googleProvider, syncUserProfileToFirestore } from './firebase.js';
import { resilientApiRequest } from './couple-sync';

let isSigningIn = false;
let cachedGoogleAccessToken = null;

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

/**
 * Signs in strictly with Firebase Google Sign-In (`signInWithPopup`) and exchanges
 * the verified Firebase ID token with `/api/auth/google`.
 */
export async function signInWithGoogleAccount(apiFn = resilientApiRequest) {
  if (!auth) {
    return {
      ok: false,
      error: 'Firebase Authentication is not configured. Please sign in with your email and password.'
    };
  }

  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, googleProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    cachedGoogleAccessToken = credential?.accessToken || 'firebase-verified';

    const fbUser = result.user;
    const idToken = await fbUser.getIdToken(true);

    // Best-effort sync to owner-isolated Firestore `/users/{uid}`
    syncUserProfileToFirestore(fbUser).catch(() => {});

    const backendSession = await apiFn('/auth/google', {
      method: 'POST',
      body: JSON.stringify({
        idToken,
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
    if (code === 'auth/popup-blocked') {
      return {
        ok: false,
        error: 'Google Sign-In popup was blocked by your browser. Please allow popups for this site and try again.'
      };
    }
    if (code === 'auth/unauthorized-domain') {
      const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
      return {
        ok: false,
        error: `This domain (${host}) is not authorized in Firebase Console → Authentication → Settings → Authorized domains. Add it there, or sign in with Email & Password below.`
      };
    }
    if (code === 'auth/operation-not-allowed') {
      return {
        ok: false,
        error: 'Google Sign-In provider is disabled in Firebase Console. Enable Google under Authentication → Sign-in method, or use Email & Password.'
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
