/**
 * AFTERDARK — Firebase Authentication & Firestore Initialization
 *
 * Uses the provisioned `/firebase-applet-config.json` (projectId + named Firestore database)
 * with strict Firestore error reporting and connection verification.
 */

import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  updateDoc,
  serverTimestamp
} from 'firebase/firestore';
import {
  maskEmailAddress,
  normalizeGoogleGroupEmail,
  derivePrivateGroupHandle
} from './auth-privacy.js';

const optionalConfigModules =
  typeof import.meta !== 'undefined' && typeof import.meta.glob === 'function'
    ? import.meta.glob('../firebase-applet-config.json', { eager: true, import: 'default' })
    : {};
const bundledAppletConfig = optionalConfigModules['../firebase-applet-config.json'] || {};
const viteEnv = (typeof import.meta !== 'undefined' && import.meta.env) || {};

function resolveFirebaseConfig(override = {}) {
  const projectId = String(
    override.projectId || viteEnv.VITE_FIREBASE_PROJECT_ID || bundledAppletConfig.projectId || ''
  ).trim();
  const apiKey = String(
    override.apiKey || viteEnv.VITE_FIREBASE_API_KEY || bundledAppletConfig.apiKey || ''
  ).trim();
  const authDomain = String(
    override.authDomain ||
      viteEnv.VITE_FIREBASE_AUTH_DOMAIN ||
      bundledAppletConfig.authDomain ||
      (projectId ? `${projectId}.firebaseapp.com` : '')
  ).trim();
  const appId = String(
    override.appId || viteEnv.VITE_FIREBASE_APP_ID || bundledAppletConfig.appId || ''
  ).trim();
  const firestoreDatabaseId = String(
    override.firestoreDatabaseId ||
      viteEnv.VITE_FIREBASE_DATABASE_ID ||
      bundledAppletConfig.firestoreDatabaseId ||
      ''
  ).trim();

  return {
    ...bundledAppletConfig,
    ...override,
    apiKey,
    authDomain,
    projectId,
    appId,
    firestoreDatabaseId
  };
}

let activeFirebaseConfig = resolveFirebaseConfig();

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write'
});

let appInstance = null;
let authInstance = null;
let dbInstance = null;

function ensureFirebaseInitialized(overrideConfig = null) {
  if (overrideConfig) {
    activeFirebaseConfig = resolveFirebaseConfig(overrideConfig);
  }
  if (!activeFirebaseConfig?.apiKey || !activeFirebaseConfig?.projectId) {
    return { app: appInstance, auth: authInstance, db: dbInstance };
  }
  if (!appInstance) {
    appInstance = getApps().length > 0 ? getApp() : initializeApp(activeFirebaseConfig);
  }
  if (!authInstance) {
    authInstance = getAuth(appInstance);
  }
  if (!dbInstance) {
    dbInstance = activeFirebaseConfig.firestoreDatabaseId
      ? getFirestore(appInstance, activeFirebaseConfig.firestoreDatabaseId)
      : getFirestore(appInstance);
  }
  return { app: appInstance, auth: authInstance, db: dbInstance };
}

const initialized = ensureFirebaseInitialized();
export let app = initialized.app;
export let auth = initialized.auth;
export let db = initialized.db;
export let firebaseAppletConfig = activeFirebaseConfig;

export async function ensureFirebaseReady(apiFn = null) {
  if (authInstance) {
    return { app: appInstance, auth: authInstance, db: dbInstance };
  }
  if (typeof apiFn === 'function') {
    try {
      const discovered = await apiFn('/auth/firebase-config');
      if (discovered?.configured && discovered?.config?.apiKey && discovered?.config?.projectId) {
        const next = ensureFirebaseInitialized(discovered.config);
        app = next.app;
        auth = next.auth;
        db = next.db;
        firebaseAppletConfig = activeFirebaseConfig;
        return next;
      }
    } catch {
      // ignore runtime discovery errors
    }
  }
  return { app: appInstance, auth: authInstance, db: dbInstance };
}

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({
  prompt: 'select_account'
});

export function handleFirestoreError(error, operationType, path) {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth?.currentUser?.uid,
      email: auth?.currentUser?.email,
      emailVerified: auth?.currentUser?.emailVerified,
      isAnonymous: auth?.currentUser?.isAnonymous,
      tenantId: auth?.currentUser?.tenantId,
      providerInfo:
        auth?.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL
        })) || []
    },
    operationType,
    path
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  if (!db || typeof window === 'undefined') return;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
    // Other errors (like permission-denied on default-deny test doc) confirm Firestore is reachable
  }
}

if (typeof window !== 'undefined') {
  testConnection();
}

/**
 * Persists or updates the authenticated user's isolated profile in `/users/{uid}`.
 * Enforces exact schema keys matching `firestore.rules` and `firebase-blueprint.json`.
 */
export async function syncUserProfileToFirestore(
  fbUser,
  { hideEmail = true, groupAlias = '' } = {}
) {
  if (!db || !fbUser?.uid || !fbUser?.email || !fbUser?.emailVerified) return false;
  const userPath = `users/${fbUser.uid}`;
  const ref = doc(db, 'users', fbUser.uid);
  const displayName = String(
    fbUser.displayName || fbUser.email.split('@')[0] || 'Creator'
  )
    .trim()
    .slice(0, 80);
  const rawEmail = String(fbUser.email).trim().toLowerCase().slice(0, 160);
  const cleanGroup = normalizeGoogleGroupEmail(groupAlias);
  const shieldedEmail =
    cleanGroup ||
    maskEmailAddress(rawEmail) ||
    derivePrivateGroupHandle(fbUser.uid);
  const email = (hideEmail !== false ? shieldedEmail : rawEmail).slice(0, 160);
  const photoURL = String(fbUser.photoURL || '').trim().slice(0, 512);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: fbUser.uid,
        displayName,
        email,
        photoURL,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    } else {
      await updateDoc(ref, {
        displayName,
        email,
        photoURL,
        updatedAt: serverTimestamp()
      });
    }
    return true;
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.WRITE, userPath);
    } catch {
      // Do not break login flow if Firestore sync fails offline
    }
    return false;
  }
}

/**
 * Syncs private room metadata to `/rooms/{roomId}` when signed in via Firebase Auth.
 */
export async function syncRoomToFirestore({
  roomId,
  channelId,
  inviteTokenHash,
  creatorPublicKeyFingerprint = ''
}) {
  const currentUser = auth?.currentUser;
  if (!db || !currentUser?.uid || !currentUser?.emailVerified) return false;
  const cleanRoomId = String(roomId || channelId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
  const cleanChannelId = String(channelId || cleanRoomId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
  if (!cleanRoomId || cleanChannelId.length < 4 || !inviteTokenHash) return false;

  const path = `rooms/${cleanRoomId}`;
  const ref = doc(db, 'rooms', cleanRoomId);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ownerUid: currentUser.uid,
        channelId: cleanChannelId,
        inviteTokenHash: String(inviteTokenHash).slice(0, 128),
        creatorPublicKeyFingerprint: String(creatorPublicKeyFingerprint || '').slice(0, 64),
        status: 'pending',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    } else if (snap.data()?.status !== 'revoked' && creatorPublicKeyFingerprint) {
      await updateDoc(ref, {
        creatorPublicKeyFingerprint: String(creatorPublicKeyFingerprint).slice(0, 64),
        updatedAt: serverTimestamp()
      });
    }
    return true;
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.WRITE, path);
    } catch {
      // Best-effort mirror alongside backend API
    }
    return false;
  }
}

/**
 * Permanently locks a room in Firestore (`status: 'revoked'`) matching terminal state rules.
 */
export async function revokeRoomInFirestore(roomId) {
  const currentUser = auth?.currentUser;
  if (!db || !currentUser?.uid || !currentUser?.emailVerified || !roomId) return false;
  const cleanRoomId = String(roomId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
  if (!cleanRoomId) return false;

  const path = `rooms/${cleanRoomId}`;
  const ref = doc(db, 'rooms', cleanRoomId);
  try {
    const snap = await getDoc(ref);
    if (snap.exists() && snap.data()?.status !== 'revoked') {
      await updateDoc(ref, {
        status: 'revoked',
        updatedAt: serverTimestamp()
      });
    }
    return true;
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.UPDATE, path);
    } catch {
      // ignore if room was never synced to Firestore
    }
    return false;
  }
}
