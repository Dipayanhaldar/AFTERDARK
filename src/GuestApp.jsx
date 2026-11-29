import React, { useEffect, useMemo, useRef, useState } from 'react';
import { preparePhotoFiles } from './photo-helper';
import {
  CITY_PROFILES,
  detectUserLiveCityAndAddress,
  flirtyHindiDrops,
  getPersonalizedInChatBrandAd,
  analyzeChatContextLocally,
  QuickDropChipBar,
  InlineCommerceDrawer,
  LocationTreasureHuntDrawer,
  MessageWithBrandCards,
  InChatBrandPromoCard,
  IncomingMessageToast,
  ChatMediaInputActions,
  GoogleSignInButton,
  FlirtyHumanVerificationModal
} from './commerce-catalog';
import {
  playIncomingMessageSound,
  playOutgoingMessageSound,
  playMessageSeenSound,
  triggerIncomingPartnerAlert,
  requestNativeNotificationPermission,
  isAndroidApkRuntime
} from './notification-sound';
import {
  purgeStaleServiceWorkers,
  getClientDeviceId,
  enableSingleDevicePartnerTestMode,
  isSingleDevicePartnerTestMode,
  isCurrentDeviceTheLinkGenerator,
  getOrCreateRoomKeyPair,
  clearAllRoomE2eeKeys,
  saveSessionE2eeContext,
  resilientApiRequest,
  verifyGuestSixDigitOtp,
  subscribeChannelLiveEvents,
  subscribeToCoupleSync
} from './couple-sync';
import {
  signInWithGoogleAccount,
  consumeGoogleRedirectSignIn,
  pollGoogleAuthBridge
} from './google-auth';
import { getAdaptivePollIntervalMs } from './traffic-control';
import { ThreeRomanticScene } from './ThreeRomanticScene';
import { E2eeSafetyModal } from './E2eeSafetyModal';
import { ChatFormatToolbar, MemeStudioDrawer } from './chat-format-memes';
import './style.css';

purgeStaleServiceWorkers();

const GUEST_TOKEN_PREFIX = 'afterdark_guest_token_';

const hyderabadCandlelightVenues = [
  'Olive Bistro, Durgam Cheruvu (Lakeview Candlelight)',
  'Taj Falaknuma Palace — Celeste Terrace',
  'Jewel of Nizam — The Minar (Golkonda Resort)',
  'Exotica Rooftop, Banjara Hills Road No. 12',
  'Café Niloufer Lounge, Banjara Hills (Midnight Chai Date)'
];

export function readInviteParamsFromLocation() {
  const params = new URLSearchParams(window.location.search);
  const direct = params.get('invite') || params.get('inviteToken') || params.get('token') || '';
  const otp = (params.get('otp') || '').replace(/\D/g, '').slice(0, 6);
  const k = params.get('k') || '';
  const creator = params.get('creator') || '';
  const hint = params.get('hint') || '';
  const cdev = params.get('cdev') || '';
  const cip = params.get('cip') || '';
  const apiOrigin = params.get('api') || '';

  if (direct) {
    return { token: direct.trim(), otp, k, creator, hint, cdev, cip, apiOrigin };
  }

  const hash = String(window.location.hash || '').replace(/^#\/?/, '');
  if (hash) {
    const hashParams = new URLSearchParams(hash.replace(/^\?/, ''));
    const fromHash =
      hashParams.get('invite') || hashParams.get('inviteToken') || hashParams.get('token') || '';
    if (fromHash) {
      return {
        token: fromHash.trim(),
        otp: (hashParams.get('otp') || otp).replace(/\D/g, '').slice(0, 6),
        k: hashParams.get('k') || k,
        creator: hashParams.get('creator') || creator,
        hint: hashParams.get('hint') || hint,
        cdev: hashParams.get('cdev') || cdev,
        cip: hashParams.get('cip') || cip,
        apiOrigin: hashParams.get('api') || apiOrigin
      };
    }
  }

  const pathParts = window.location.pathname.split('/').filter(Boolean);
  if (pathParts[0] === 'invite' && pathParts[1]) {
    return {
      token: decodeURIComponent(pathParts[1]).trim(),
      otp,
      k,
      creator,
      hint,
      cdev,
      cip,
      apiOrigin
    };
  }

  return { token: '', otp: '', k, creator, hint, cdev, cip, apiOrigin };
}

function stabilizeGuestConnection(prev, next) {
  if (!next) return prev;
  if (
    prev &&
    prev.id === next.id &&
    prev.status === next.status &&
    prev.creatorDisplayName === next.creatorDisplayName &&
    prev.guestDisplayName === next.guestDisplayName
  ) {
    return prev;
  }
  return next;
}

function mergeMessagesStable(prev, incoming) {
  if (!Array.isArray(incoming)) return prev;
  if (incoming.length === 0 && prev.length > 0) {
    return prev;
  }
  const byId = new Map();
  for (const m of prev) {
    if (m && m.id) byId.set(m.id, m);
  }
  for (const m of incoming) {
    if (m && m.id) {
      const existing = byId.get(m.id);
      byId.set(m.id, existing ? { ...existing, ...m } : m);
    }
  }
  const merged = Array.from(byId.values()).sort((a, b) => {
    const ta = a.createdAt ? Date.parse(a.createdAt) : 0;
    const tb = b.createdAt ? Date.parse(b.createdAt) : 0;
    return ta - tb;
  });
  if (merged.length === prev.length) {
    let identical = true;
    for (let i = 0; i < merged.length; i += 1) {
      const a = prev[i];
      const b = merged[i];
      if (
        a.id !== b.id ||
        (a.body || a.text) !== (b.body || b.text) ||
        (a.seenAt || null) !== (b.seenAt || null) ||
        JSON.stringify(a.reactions || {}) !== JSON.stringify(b.reactions || {})
      ) {
        identical = false;
        break;
      }
    }
    if (identical) return prev;
  }
  return merged;
}

function mergePhotosStable(prev, incoming) {
  if (!Array.isArray(incoming)) return prev;
  if (incoming.length === 0 && prev.length > 0) {
    return prev;
  }
  if (incoming.length === prev.length) {
    let identical = true;
    for (let i = 0; i < incoming.length; i += 1) {
      if (prev[i]?.id !== incoming[i]?.id) {
        identical = false;
        break;
      }
    }
    if (identical) return prev;
  }
  return incoming;
}

export function GuestApp({ onSwitchToHost = null } = {}) {
  const urlContext = useMemo(() => readInviteParamsFromLocation(), []);
  const inviteToken = urlContext.token;
  const storageKey = `${GUEST_TOKEN_PREFIX}${inviteToken || 'default'}`;

  const [guestToken, setGuestToken] = useState(
    () => (inviteToken ? localStorage.getItem(storageKey) || '' : '')
  );
  const [invitePreview, setInvitePreview] = useState(() =>
    urlContext.creator || urlContext.hint
      ? {
          status: 'pending',
          creatorDisplayName: urlContext.creator || 'Your Partner',
          recipientHint: urlContext.hint || 'Meri Jaan'
        }
      : null
  );
  const [revokedError, setRevokedError] = useState('');
  const [sameDeviceOrIpBlock, setSameDeviceOrIpBlock] = useState(() => {
    if (isSingleDevicePartnerTestMode()) return '';
    const myDev = getClientDeviceId();
    if (
      isCurrentDeviceTheLinkGenerator(inviteToken) ||
      (urlContext.cdev && urlContext.cdev === myDev)
    ) {
      return '🚫 Same-Device Blocked: You generated this Couple Link on this device! One device cannot chat with itself. Send the QR code or link to your partner’s separate phone/device, or tap "Test as Partner on This Device" below.';
    }
    return '';
  });

  const [guestName, setGuestName] = useState(() => urlContext.hint || '');
  const [verificationCode, setVerificationCode] = useState(() => urlContext.otp || '');
  const [consentConfirmed, setConsentConfirmed] = useState(true);

  const [stage, setStage] = useState('otp-gate');
  const [banner, setBanner] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const [connection, setConnection] = useState(null);
  const [messages, setMessages] = useState([]);
  const [photos, setPhotos] = useState([]);
  const [messageBody, setMessageBody] = useState('');
  const [photoCaption, setPhotoCaption] = useState('');

  // Hidden tool drawers inside chat so the UI is clean and uncluttered
  const [activeDrawer, setActiveDrawer] = useState('none'); // 'none' | 'photos' | 'calendar' | 'flirt' | 'rooftop3d' | 'store' | 'treasure'
  const [showExtrasMenu, setShowExtrasMenu] = useState(false);
  const [showSafetyModal, setShowSafetyModal] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [guestBridge, setGuestBridge] = useState(null);
  const [activeBrandId, setActiveBrandId] = useState('flipkart_minutes');
  const [userCity, setUserCity] = useState('Hyderabad');
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [incomingToast, setIncomingToast] = useState(null);
  const [aiInsight, setAiInsight] = useState(null);
  const [elapsedChatMinutes, setElapsedChatMinutes] = useState(0);
  const chatStartTimeRef = useRef(Date.now());
  const lastSeenMsgIdRef = useRef(null);
  const initializedMsgStreamRef = useRef(false);
  const seenByPartnerIdsRef = useRef(new Set());
  const lastAnalyzedCountRef = useRef(0);
  const ecdhPublishedConnRef = useRef('');

  useEffect(() => {
    if (stage !== 'chat' || !connection) return undefined;
    const baseStart =
      (connection.approvedAt && Date.parse(connection.approvedAt)) ||
      (messages[0]?.createdAt && Date.parse(messages[0].createdAt)) ||
      chatStartTimeRef.current;
    const updateElapsed = () => {
      const mins = Math.max(0, Math.floor((Date.now() - baseStart) / 60000));
      setElapsedChatMinutes(mins);
    };
    updateElapsed();
    const timer = setInterval(updateElapsed, 15000);
    return () => clearInterval(timer);
  }, [stage, connection?.id, messages.length]);

  const [dateForm, setDateForm] = useState({
    title: 'Romantic Candlelight Dinner ♥',
    location: hyderabadCandlelightVenues[0],
    dateTime: '',
    description: 'Can’t wait to see you tonight ♥'
  });
  const [groundedSpots, setGroundedSpots] = useState([]);
  const [loadingSpots, setLoadingSpots] = useState(false);

  useEffect(() => {
    let mounted = true;
    detectUserLiveCityAndAddress().then((detected) => {
      if (mounted && detected?.city) {
        setUserCity(detected.city);
        const firstSpot = CITY_PROFILES[detected.city]?.cafesAndSpots?.[0]?.name;
        if (firstSpot) {
          setDateForm((prev) => ({ ...prev, location: firstSpot }));
        }
      }
    });
    return () => {
      mounted = false;
    };
  }, []);

  const chatEndRef = useRef(null);
  const chatInputRef = useRef(null);

  function clearFeedback() {
    setBanner('');
    setError('');
  }

  async function api(path, options = {}, activeGuestToken = guestToken) {
    return resilientApiRequest(path, options, activeGuestToken, urlContext);
  }

  function handleRoomRevoked(reason = 'Your partner revoked access and closed this private room.') {
    try {
      localStorage.removeItem(storageKey);
      if (connection?.inviteToken) {
        localStorage.removeItem(`${GUEST_TOKEN_PREFIX}${connection.inviteToken}`);
      }
    } catch {
      // ignore storage errors
    }
    clearAllRoomE2eeKeys();
    ecdhPublishedConnRef.current = '';
    setGuestToken('');
    setConnection(null);
    setMessages([]);
    setPhotos([]);
    setIncomingToast(null);
    setActiveDrawer('none');
    setShowExtrasMenu(false);
    setShowSafetyModal(false);
    setRevokedError(reason);
    setStage('otp-gate');
  }

  function isExplicitRevocationError(err) {
    if (!err) return false;
    if (err.expired === true) return false;
    if (err.revoked === true) return true;
    if (err.status === 410 && err.revoked !== false) return true;
    const msgLower = String(err.message || '').toLowerCase();
    return (
      err.status !== 401 &&
      err.status !== 404 &&
      (msgLower.includes('revoked') || msgLower.includes('permanently closed'))
    );
  }

  function clearStaleGuestSessionOnly() {
    try {
      localStorage.removeItem(storageKey);
      if (connection?.inviteToken) {
        localStorage.removeItem(`${GUEST_TOKEN_PREFIX}${connection.inviteToken}`);
      }
    } catch {
      // ignore storage errors
    }
    setGuestToken('');
    setConnection(null);
    setStage('otp-gate');
  }

  async function loadGuestSession(activeGuestToken = guestToken, knownConnection = connection) {
    if (!activeGuestToken && !knownConnection) return false;
    try {
      let activeConnection = knownConnection;
      if (!activeConnection) {
        const me = await api('/guest/me', {}, activeGuestToken);
        activeConnection = me.connection || null;
      }
      if (!activeConnection) return false;

      if (
        inviteToken &&
        activeConnection.inviteToken &&
        activeConnection.inviteToken !== inviteToken
      ) {
        return false;
      }

      setConnection((prev) => stabilizeGuestConnection(prev, activeConnection));
      const [messageData, photoData] = await Promise.all([
        api(`/guest/connections/${activeConnection.id}/messages`, {}, activeGuestToken),
        api(`/guest/connections/${activeConnection.id}/photos`, {}, activeGuestToken)
      ]);
      const nextMsgs = messageData.messages || [];
      setMessages((prev) => mergeMessagesStable(prev, nextMsgs));
      if (!initializedMsgStreamRef.current) {
        initializedMsgStreamRef.current = true;
        if (nextMsgs.length > 0) {
          lastSeenMsgIdRef.current = nextMsgs[nextMsgs.length - 1].id;
          nextMsgs.forEach((m) => {
            if (m.senderRole === 'guest' && m.seenAt) {
              seenByPartnerIdsRef.current.add(m.id);
            }
          });
        }
      }
      setPhotos((prev) => mergePhotosStable(prev, photoData.photos || []));
      setStage('chat');
      return true;
    } catch (err) {
      if (isExplicitRevocationError(err)) {
        handleRoomRevoked(
          err?.message || 'Your partner revoked access and closed this private room.'
        );
      } else if (err?.expired === true) {
        clearStaleGuestSessionOnly();
        setError(err?.message || 'This invitation has expired. Ask your partner for a fresh link.');
      } else if (err?.status === 401) {
        clearStaleGuestSessionOnly();
        if (knownConnection) {
          setError('Session expired — please re-enter the 6-digit code to reconnect.');
        }
      }
      return false;
    }
  }

  useEffect(() => {
    let mounted = true;
    async function init() {
      const myDev = getClientDeviceId();
      if (
        !isSingleDevicePartnerTestMode() &&
        (isCurrentDeviceTheLinkGenerator(inviteToken) ||
          (urlContext.cdev && urlContext.cdev === myDev))
      ) {
        if (mounted) {
          setSameDeviceOrIpBlock(
            '🚫 Same-Device Blocked: You generated this Couple Link on this device! One device cannot chat with itself. Send the QR code or link to your partner’s separate phone/device, or tap "Test as Partner on This Device" below.'
          );
        }
        return;
      }

      if (!inviteToken) return;
      try {
        const data = await api(
          `/invites/${encodeURIComponent(inviteToken)}?creator=${encodeURIComponent(
            urlContext.creator || ''
          )}&hint=${encodeURIComponent(urlContext.hint || '')}`
        );
        if (data?.invite?.status === 'revoked') {
          if (mounted) {
            clearStaleGuestSessionOnly();
            setRevokedError(
              'This QR code and invite link was revoked by your partner and is no longer active.'
            );
          }
          return;
        }
        if (data?.invite?.status === 'expired') {
          if (mounted) {
            clearStaleGuestSessionOnly();
            setError('This invitation link has expired. Ask your partner to share a fresh link.');
          }
          return;
        }
        if (
          !isSingleDevicePartnerTestMode() &&
          (data?.invite?.sameDeviceOrIpBlocked || data?.invite?.ownInvite)
        ) {
          if (mounted) {
            setSameDeviceOrIpBlock(
              data.invite.blockReason ||
                '🚫 Security Block: Same Device Detected! The link generator cannot open or chat as the Guest from the same device unless Partner Test Mode is enabled below.'
            );
          }
          return;
        }
        if (data?.invite && mounted) {
          setInvitePreview((prev) => ({
            ...prev,
            ...data.invite,
            creatorDisplayName:
              data.invite.creatorDisplayName || urlContext.creator || 'Your Partner',
            recipientHint: data.invite.recipientHint || urlContext.hint || 'Meri Jaan'
          }));
          if ((data.invite.recipientHint || urlContext.hint) && !guestName) {
            setGuestName(data.invite.recipientHint || urlContext.hint);
          }
        }
      } catch (err) {
        if (!mounted) return;
        if (isExplicitRevocationError(err)) {
          clearStaleGuestSessionOnly();
          setRevokedError(
            err.message ||
              'This QR code and invite link was revoked by your partner and is no longer active.'
          );
          return;
        }
        if (err?.expired === true) {
          clearStaleGuestSessionOnly();
          setError(
            err.message || 'This invitation link has expired. Ask your partner for a new link.'
          );
          return;
        }
        if (err?.status === 404) {
          clearStaleGuestSessionOnly();
          setError(
            err.message || 'Invitation link not found or no longer active. Ask your partner for a fresh link.'
          );
          return;
        }
      }

      if (guestToken) {
        const ok = await loadGuestSession(guestToken);
        if (!ok && mounted) {
          setStage('otp-gate');
        }
      }
    }
    init();
    return () => {
      mounted = false;
    };
  }, [inviteToken]);

  useEffect(() => {
    if (stage !== 'chat' || !connection?.id || !guestToken) return undefined;

    let pollInFlight = false;
    const refresh = async () => {
      if (pollInFlight) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      pollInFlight = true;
      try {
        const [messageData, photoData] = await Promise.all([
          api(`/guest/connections/${connection.id}/messages`, {}, guestToken),
          api(`/guest/connections/${connection.id}/photos`, {}, guestToken)
        ]);
        const nextMessages = messageData.messages || [];
        setMessages((prev) => mergeMessagesStable(prev, nextMessages));
        if (photoData.photos) {
          setPhotos((prev) => mergePhotosStable(prev, photoData.photos));
        }

        // Detect newly arrived message from Host (creator) and play chime + show visual toast
        if (!initializedMsgStreamRef.current) {
          initializedMsgStreamRef.current = true;
          if (nextMessages.length > 0) {
            const latest = nextMessages[nextMessages.length - 1];
            lastSeenMsgIdRef.current = latest.id;
            nextMessages.forEach((m) => {
              if (m.senderRole === 'guest' && m.seenAt) {
                seenByPartnerIdsRef.current.add(m.id);
              }
            });
          }
        } else if (nextMessages.length > 0) {
          const latest = nextMessages[nextMessages.length - 1];
          if (latest.id && latest.id !== lastSeenMsgIdRef.current) {
            lastSeenMsgIdRef.current = latest.id;
            if (latest.senderRole && latest.senderRole !== 'guest') {
              const partnerName = connection.creatorDisplayName || 'Your Partner';
              const textPreview =
                latest.body || latest.text || 'Sent you a voice note / live snap ♥';
              triggerIncomingPartnerAlert({
                senderName: partnerName,
                messageText: textPreview,
                soundEnabled,
                viewerRole: 'guest'
              });
              setIncomingToast({
                id: latest.id,
                senderName: partnerName,
                text: textPreview
              });
            }
          }

          // Detect when partner reads our sent message (seenAt transitions from null -> timestamp)
          let newlySeen = false;
          for (const m of nextMessages) {
            if (m.senderRole === 'guest' && m.seenAt && !seenByPartnerIdsRef.current.has(m.id)) {
              seenByPartnerIdsRef.current.add(m.id);
              newlySeen = true;
            }
          }
          if (newlySeen) {
            playMessageSeenSound(soundEnabled);
          }
        }

        if (nextMessages.length > 0) {
          if (nextMessages.length !== lastAnalyzedCountRef.current) {
            lastAnalyzedCountRef.current = nextMessages.length;
            setAiInsight(analyzeChatContextLocally(nextMessages.slice(-6), '', 'guest'));
          }
        }
      } catch (err) {
        if (isExplicitRevocationError(err)) {
          handleRoomRevoked(
            err?.message || 'Your partner revoked access and closed this private room.'
          );
        } else if (err?.expired === true) {
          clearStaleGuestSessionOnly();
          setError(err?.message || 'This invitation has expired.');
        } else if (err?.status === 401) {
          clearStaleGuestSessionOnly();
          setError('Session expired — please re-enter the 6-digit code to reconnect.');
        }
      } finally {
        pollInFlight = false;
      }
    };

    // Publish guest ECDH P-256 public key and pull creator key
    let cancelled = false;
    const channelScope = connection.channelId || connection.inviteToken || connection.id;
    if (ecdhPublishedConnRef.current !== connection.id && guestToken) {
      ecdhPublishedConnRef.current = connection.id;
      (async () => {
        try {
          const kp = await getOrCreateRoomKeyPair(`guest:${channelScope}`);
          if (cancelled || !kp?.publicKeyJwk) return;
          const res = await api(
            `/guest/connections/${connection.id}/keys`,
            {
              method: 'POST',
              body: JSON.stringify({ publicKeyJwk: kp.publicKeyJwk })
            },
            guestToken
          );
          if (cancelled) return;
          const seed = {
            verificationCode: connection.verificationCode || verificationCode || '',
            channelId: res?.channelId || connection.channelId || '',
            creatorPublicKeyJwk: res?.creatorPublicKeyJwk || connection.creatorPublicKeyJwk || null,
            guestPublicKeyJwk: res?.guestPublicKeyJwk || kp.publicKeyJwk,
            peerPublicKeyJwk: res?.creatorPublicKeyJwk || connection.creatorPublicKeyJwk || null,
            locked: false
          };
          saveSessionE2eeContext(connection.id, seed);
          if (connection.inviteToken) {
            saveSessionE2eeContext(connection.inviteToken, seed);
          }
          if (seed.channelId) {
            saveSessionE2eeContext(seed.channelId, seed);
          }
        } catch {
          // Will retry on next refresh
        }
      })();
    }

    const unsubscribeSse = subscribeChannelLiveEvents({
      channelId: connection.channelId || '',
      token: guestToken,
      role: 'guest',
      apiOrigin: urlContext.apiOrigin || '',
      onEvent: (evt) => {
        if (!evt || typeof evt !== 'object') return;
        if (evt.type === 'revoked') {
          handleRoomRevoked('Your partner revoked access and closed this private room.');
          return;
        }
        if (evt.type === 'message' || evt.type === 'keys') {
          refresh();
        }
      }
    });

    const pollMs = getAdaptivePollIntervalMs(2200, stage === 'chat' && Boolean(connection?.id));
    const interval = setInterval(refresh, pollMs);
    const unsubscribe = subscribeToCoupleSync(refresh);
    return () => {
      cancelled = true;
      clearInterval(interval);
      unsubscribe();
      unsubscribeSse();
    };
  }, [stage, guestToken, connection?.id, connection?.channelId]);

  useEffect(() => {
    if (stage === 'chat') return undefined;
    let active = true;
    consumeGoogleRedirectSignIn(resilientApiRequest)
      .then((res) => {
        if (!active) return;
        if (res?.error) {
          setError(res.error);
          return;
        }
        if (!res?.ok || !res?.user) return;
        const safeHandle =
          res.user.groupAlias || res.user.maskedEmail || 'Google Privacy Shield';
        setGuestName((prev) => res.user.displayName || prev);
        setBanner(
          `✅ Google Account verified as ${res.user.displayName} (${safeHandle} — personal mail ID hidden)! Enter your partner’s 6-digit OTP below to pair ♥`
        );
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [stage]);

  useEffect(() => {
    if (!guestBridge?.bridgeId || !guestBridge?.bridgeSecret) return undefined;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await pollGoogleAuthBridge(
          guestBridge.bridgeId,
          guestBridge.bridgeSecret,
          resilientApiRequest
        );
        if (cancelled) return;
        if (res?.status === 'completed' && res?.user) {
          const safeHandle =
            res.user.groupAlias || res.user.maskedEmail || 'Google Privacy Shield';
          setGuestBridge(null);
          setGuestName((prev) => res.user.displayName || prev);
          setBanner(
            `✅ Google Bridge verified as ${res.user.displayName} (${safeHandle} — personal mail ID hidden)! Enter your partner’s 6-digit OTP below ♥`
          );
        } else if (res?.status === 'expired' || res?.status === 'consumed') {
          setGuestBridge(null);
        }
      } catch {
        // retry on next tick
      }
    };
    const timer = setInterval(poll, 2200);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [guestBridge?.bridgeId, guestBridge?.bridgeSecret]);

  async function handleGoogleQuickFill() {
    clearFeedback();
    setGoogleBusy(true);
    try {
      const result = await signInWithGoogleAccount(resilientApiRequest, {
        hideEmail: true
      });
      if (result.cancelled) return;
      if (result.requiresBridge && result.bridge) {
        setGuestBridge(result.bridge);
        setBanner(
          result.bridgeReason ||
            'Open the secure Google Sign-In link below in your browser, then return here.'
        );
        return;
      }
      if (result.ok && result.user) {
        const safeHandle =
          result.user.groupAlias || result.user.maskedEmail || 'Google Privacy Shield';
        setGuestName(result.user.displayName || guestName);
        setBanner(
          `✅ Google Account verified as ${result.user.displayName} (${safeHandle} — personal mail ID hidden)! Enter your partner’s 6-digit OTP below to pair ♥`
        );
      } else if (result.error) {
        setError(result.error);
      }
    } catch (err) {
      setError(err?.message || 'Google verification failed.');
    } finally {
      setGoogleBusy(false);
    }
  }

  async function acceptInvite(event) {
    event.preventDefault();
    clearFeedback();
    requestNativeNotificationPermission();

    if (!consentConfirmed) {
      setError('Please confirm your mutual consent to enter the private chat.');
      return;
    }

    const normalizedCode = verificationCode.replace(/\D/g, '').slice(0, 6);
    if (normalizedCode.length !== 6) {
      setError('Please enter the 6-digit OTP shared by your partner.');
      return;
    }

    setBusy(true);
    try {
      const targetToken = inviteToken || 'otp-direct';
      const preScope = `guest:chan_${String(targetToken).replace(/[^a-zA-Z0-9]/g, '').slice(0, 14)}`;
      const kp = await getOrCreateRoomKeyPair(preScope).catch(() => null);

      const data = await verifyGuestSixDigitOtp({
        inviteToken: targetToken,
        verificationCode: normalizedCode,
        guestDisplayName:
          guestName.trim() || invitePreview?.recipientHint || urlContext.hint || 'Meri Jaan',
        creatorDisplayName:
          invitePreview?.creatorDisplayName || urlContext.creator || 'Your Partner',
        expectedSignature: urlContext.k || '',
        creatorDeviceId: urlContext.cdev || '',
        creatorIp: urlContext.cip || '',
        allowSameDeviceTest: isSingleDevicePartnerTestMode(),
        guestPublicKeyJwk: kp?.publicKeyJwk || null,
        urlContext
      });

      const issuedToken = data.guestSessionToken || data.sessionToken;
      const effectiveStorageKey = `${GUEST_TOKEN_PREFIX}${
        data.connection?.inviteToken || inviteToken || 'default'
      }`;
      if (issuedToken) {
        localStorage.setItem(effectiveStorageKey, issuedToken);
        localStorage.setItem(storageKey, issuedToken);
        setGuestToken(issuedToken);
      }
      setConnection(data.connection);
      setStage('chat');
      setBanner(
        `Connected privately with ${
          data.connection?.creatorDisplayName || 'your partner'
        }.`
      );
      await loadGuestSession(issuedToken, data.connection);
    } catch (err) {
      if (isExplicitRevocationError(err)) {
        handleRoomRevoked(err.message || 'This QR code / invite link was revoked by your partner.');
      } else {
        setError(err.message || 'Invalid OTP. Please check the 6-digit OTP with your partner.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function sendMessage(event) {
    event.preventDefault();
    if (!messageBody.trim() || !connection) return;
    clearFeedback();
    try {
      const textToSend = messageBody;
      setMessageBody('');
      playOutgoingMessageSound(soundEnabled, 'guest');
      await api(
        `/guest/connections/${connection.id}/messages`,
        {
          method: 'POST',
          body: JSON.stringify({ body: textToSend, text: textToSend })
        },
        guestToken
      );
      await loadGuestSession(guestToken, connection);
      setTimeout(() => {
        chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      }, 80);
    } catch (err) {
      if (isExplicitRevocationError(err)) {
        handleRoomRevoked(err.message || 'Your partner revoked access and closed this private room.');
      } else if (err?.expired === true) {
        clearStaleGuestSessionOnly();
        setError(err.message || 'This invitation has expired.');
      } else if (err?.status === 401) {
        clearStaleGuestSessionOnly();
        setError('Session expired — please re-enter the 6-digit code to reconnect.');
      } else {
        setError(err.message || 'Could not send message. Please try again.');
      }
    }
  }

  async function handleSendQuickFlirt(text) {
    if (!connection) return;
    clearFeedback();
    try {
      playOutgoingMessageSound(soundEnabled, 'guest');
      await api(
        `/guest/connections/${connection.id}/messages`,
        {
          method: 'POST',
          body: JSON.stringify({ body: text, text })
        },
        guestToken
      );
      setActiveDrawer('none');
      await loadGuestSession(guestToken, connection);
      setTimeout(() => {
        chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      }, 80);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleSendMeme(memeMeta) {
    if (!connection || !memeMeta) return;
    clearFeedback();
    try {
      playOutgoingMessageSound(soundEnabled, 'guest');
      await api(
        `/guest/connections/${connection.id}/messages`,
        {
          method: 'POST',
          body: JSON.stringify({
            body: `Sent a meme: ${memeMeta.title}`,
            text: `Sent a meme: ${memeMeta.title}`,
            memeMeta
          })
        },
        guestToken
      );
      setActiveDrawer('none');
      await loadGuestSession(guestToken, connection);
      setTimeout(() => {
        chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      }, 80);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleReactMessage(messageId, emoji) {
    if (!connection || !messageId || !emoji) return;
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id !== messageId) return m;
        const nextReactions = { ...(m.reactions || {}) };
        if (nextReactions.guest === emoji) {
          delete nextReactions.guest;
        } else {
          nextReactions.guest = emoji;
        }
        return { ...m, reactions: nextReactions };
      })
    );
    try {
      await api(
        `/guest/connections/${connection.id}/messages/${messageId}/react`,
        {
          method: 'POST',
          body: JSON.stringify({ emoji })
        },
        guestToken
      );
    } catch {
      // optimistic UI already updated; next poll syncs
    }
  }

  async function handleSendVoiceNote(voiceMeta) {
    if (!connection || !voiceMeta?.dataUrl) return;
    clearFeedback();
    try {
      playOutgoingMessageSound(soundEnabled, 'guest');
      await api(
        `/guest/connections/${connection.id}/messages`,
        {
          method: 'POST',
          body: JSON.stringify({
            body: `🎤 Sent a private voice note (${voiceMeta.durationSec || 1}s) ♥`,
            voiceMeta
          })
        },
        guestToken
      );
      await loadGuestSession(guestToken, connection);
      setTimeout(() => {
        chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      }, 80);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleSendLiveCameraSnap(photoMeta) {
    if (!connection || !photoMeta?.dataUrl) return;
    clearFeedback();
    try {
      playOutgoingMessageSound(soundEnabled, 'guest');
      await api(
        `/guest/connections/${connection.id}/messages`,
        {
          method: 'POST',
          body: JSON.stringify({
            body: `📷 ${photoMeta.caption || 'Live Camera Snap ♥'}`,
            photoMeta
          })
        },
        guestToken
      );
      await loadGuestSession(guestToken, connection);
      setTimeout(() => {
        chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      }, 80);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleDiscoverGroundedSpots() {
    setLoadingSpots(true);
    try {
      const res = await api('/ai/discover-date-spots', {
        method: 'POST',
        body: JSON.stringify({ city: userCity || 'Hyderabad', mood: dateForm.title })
      });
      setGroundedSpots(res.spots || []);
    } catch {
      // Ignore
    } finally {
      setLoadingSpots(false);
    }
  }

  async function handleBookAffiliateOrder({
    brandId,
    itemId,
    itemTitle,
    phoneNumber,
    city,
    address,
    note
  }) {
    clearFeedback();
    if (!connection) {
      setBanner(
        `🔒 Private order details ready for "${itemTitle}"! Redirecting to official store checkout...`
      );
      return;
    }
    try {
      const res = await api(
        `/guest/connections/${connection.id}/orders`,
        {
          method: 'POST',
          body: JSON.stringify({
            brandId,
            itemId,
            itemTitle,
            phoneNumber,
            city: city || userCity,
            address,
            note,
            privateOnly: true
          })
        },
        guestToken
      );
      setBanner(
        isAndroidApkRuntime()
          ? `🔒 Saved "${res.order.itemName}" (${res.order.brandName}). Complete via PhonePe / UPI (0% fee) or open ${res.order.brandName} directly!`
          : `🔒 Private order details saved for "${res.order.itemName}" on ${res.order.brandName} (Hidden from partner chat). Click "Proceed to Official ${res.order.brandName}" to pay!`
      );
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleShareCafeDateInChat(customDateMeta) {
    if (!connection || !customDateMeta) return;
    clearFeedback();
    try {
      await api(
        `/guest/connections/${connection.id}/dates`,
        {
          method: 'POST',
          body: JSON.stringify(customDateMeta)
        },
        guestToken
      );
      setBanner('🕯️ Cafe / Dinner Date shared in chat with direct Google Calendar button!');
      await loadGuestSession(guestToken, connection);
      setTimeout(() => {
        chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      }, 100);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleScheduleCandlelightDate(event) {
    event.preventDefault();
    if (!connection) return;
    clearFeedback();
    setBusy(true);
    try {
      await api(
        `/guest/connections/${connection.id}/dates`,
        {
          method: 'POST',
          body: JSON.stringify(dateForm)
        },
        guestToken
      );
      setActiveDrawer('none');
      setBanner('🕯️ Candlelight Dinner Date shared in chat! Tap "Add to Google Calendar" on the card.');
      await loadGuestSession(guestToken, connection);
      setTimeout(() => {
        chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      }, 100);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function uploadPhoto(event) {
    const files = event.target.files;
    if (!files?.length || !connection) return;
    clearFeedback();
    setBusy(true);
    try {
      const prepared = await preparePhotoFiles(files);
      for (const file of prepared) {
        await api(
          `/guest/connections/${connection.id}/photos`,
          {
            method: 'POST',
            body: JSON.stringify({
              dataUrl: file.dataUrl,
              caption: photoCaption || file.name
            })
          },
          guestToken
        );
      }
      setPhotoCaption('');
      setActiveDrawer('none');
      await loadGuestSession(guestToken, connection);
      setBanner('📸 Photo shared in chat!');
      setTimeout(() => {
        chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      }, 100);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function handleOpenBrandDrawer(brandId) {
    setActiveBrandId(brandId || 'flipkart_minutes');
    setActiveDrawer('store');
  }

  function downloadDataUrl(dataUrl, filename) {
    if (!dataUrl) return;
    const anchor = document.createElement('a');
    anchor.href = dataUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  }

  const otpInputRef = useRef(null);

  async function handlePasteOtpFromClipboard() {
    clearFeedback();
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        const text = await navigator.clipboard.readText();
        const digits = String(text || '').replace(/\D/g, '').slice(0, 6);
        if (digits.length > 0) {
          setVerificationCode(digits);
          setBanner(`📋 Pasted ${digits.length}-digit code! Tap Verify below ♥`);
          otpInputRef.current?.focus();
          return;
        }
      }
      otpInputRef.current?.focus();
    } catch {
      otpInputRef.current?.focus();
    }
  }

  return (
    <div className="ad-shell guest-shell">
      <FlirtyHumanVerificationModal />
      <div className="ad-ambient ad-ambient-one" />
      <div className="ad-ambient ad-ambient-two" />

      <header className="ad-header guest-topbar">
        <div className="ad-brand guest-brand">
          <span className="ad-brand-mark guest-moon-icon ad-animated-logo" aria-hidden="true">
            <svg
              className="ad-logo-moon-glyph"
              viewBox="0 0 24 24"
              width="20"
              height="20"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M14.8 3.2C9.7 3.2 5.6 7.3 5.6 12.4C5.6 17.5 9.7 21.6 14.8 21.6C16.7 21.6 18.4 21 19.9 20C18.8 20.4 17.7 20.5 16.5 20.4C11.9 20.1 8.3 16.2 8.5 11.5C8.6 7.4 11.7 4 15.6 3.3C15.4 3.2 15.1 3.2 14.8 3.2Z" />
            </svg>
          </span>
          <p className="ad-brand-title guest-brand-name">AFTERDARK</p>
        </div>

        <nav className="ad-nav guest-topbar-actions" aria-label="Guest Room Actions">
          {stage === 'chat' && connection && (
            <div className="ad-user-chip">
              <span>● {connection.creatorDisplayName}</span>
            </div>
          )}
          <button
            type="button"
            className="ad-tool-btn guest-tool-btn"
            onClick={() => {
              if (typeof onSwitchToHost === 'function') {
                onSwitchToHost();
              } else {
                window.location.href = '/';
              }
            }}
          >
            Host Dashboard
          </button>
        </nav>
      </header>

      <IncomingMessageToast
        notification={incomingToast}
        soundEnabled={soundEnabled}
        onToggleSound={() => setSoundEnabled((prev) => !prev)}
        onTestSound={() => playIncomingMessageSound(true, 'guest')}
        onDismiss={() => setIncomingToast(null)}
      />

      {(banner || error) && (
        <div className="ad-banner-stack guest-banner-wrap">
          {banner && (
            <div className="ad-banner success guest-banner ok" onClick={() => setBanner('')}>
              <span>{banner}</span>
              <small style={{ marginLeft: 12, cursor: 'pointer' }}>✕</small>
            </div>
          )}
          {error && (
            <div className="ad-banner error guest-banner err" onClick={() => setError('')}>
              <span>{error}</span>
              <small style={{ marginLeft: 12, cursor: 'pointer' }}>✕</small>
            </div>
          )}
        </div>
      )}

      {/* Global Built-in Brand Store & Flipkart Redirect when on OTP Gate */}
      {(stage !== 'chat' || !connection) && activeDrawer === 'store' && (
        <div style={{ marginTop: '12px' }}>
          <InlineCommerceDrawer
            open={activeDrawer === 'store'}
            activeBrandId={activeBrandId}
            onSelectBrand={setActiveBrandId}
            onClose={() => setActiveDrawer('none')}
            onBookFreeItem={handleBookAffiliateOrder}
            onShareDateInChat={handleShareCafeDateInChat}
            userCity={userCity}
            onChangeCity={setUserCity}
          />
        </div>
      )}

      <main className="ad-main guest-main">
        {/* CASE 0: Same-Device Security Block (Generator cannot open or chat with their own Guest link!) */}
        {sameDeviceOrIpBlock ? (
          <section className="ad-section">
            <div className="ad-card ad-narrow guest-otp-card">
              <div className="ad-pill-row guest-pill-row">
                <span className="ad-pill guest-pill">🚫 SAME DEVICE DETECTED</span>
                <span className="ad-pill guest-pill">🔐 PARTNER OR TEST MODE</span>
              </div>
              <h1 className="guest-hero-title">One Device Cannot Chat With Itself</h1>
              <p className="ad-lead guest-hero-lead">{sameDeviceOrIpBlock}</p>
              <div className="ad-cta-row" style={{ marginTop: '16px', display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="ad-btn ad-btn-primary guest-btn guest-btn-primary"
                  onClick={() => {
                    enableSingleDevicePartnerTestMode();
                    setSameDeviceOrIpBlock('');
                  }}
                >
                  🔓 Test as Partner on This Device (Open 6-Digit OTP Gate) →
                </button>
                <button
                  type="button"
                  className="ad-btn ad-btn-secondary guest-btn"
                  onClick={() => {
                    if (typeof onSwitchToHost === 'function') {
                      onSwitchToHost();
                    } else {
                      window.location.href = '/';
                    }
                  }}
                >
                  ← Return to My Host Dashboard
                </button>
              </div>
            </div>
          </section>
        ) : revokedError ? (
          /* CASE 1: Invite was explicitly Revoked by Host */
          <section className="ad-section">
            <div className="ad-card ad-narrow guest-otp-card">
              <div className="ad-pill-row guest-pill-row">
                <span className="ad-pill guest-pill">🔒 INVITE REVOKED</span>
              </div>
              <h1 className="guest-hero-title">QR Code &amp; Link Revoked</h1>
              <p className="ad-lead guest-hero-lead">{revokedError}</p>
            </div>
          </section>
        ) : stage !== 'chat' || !connection ? (
          /* CASE 2: Clean 2-Column Hero + 6-Digit OTP Gate */
          <section className="ad-hero guest-apk-hero">
            <div className="ad-hero-copy">
              <span className="ad-eyebrow">
                PRIVATE INVITE FOR TWO
              </span>
              <h1 className="guest-hero-title">
                Join {invitePreview?.creatorDisplayName || 'Your Partner'} <br />
                <span>in Your Private Space.</span>
              </h1>
              <p className="ad-lead guest-hero-lead">
                Enter your nickname and the 6-digit code shared by{' '}
                {invitePreview?.creatorDisplayName || 'your partner'}. No account needed — jump
                straight into memes, whispers, and late-night chats.
              </p>

              <div className="ad-hero-specs" aria-label="Inside your private room">
                <div className="ad-hero-spec-row">
                  <strong>Format &amp; Secret Whispers</strong>
                  <span>Style messages in bold, italic, or blurred tap-to-reveal secrets.</span>
                </div>
                <div className="ad-hero-spec-row">
                  <strong>Gen-Z &amp; Desi Meme Drops</strong>
                  <span>Send ready-made dating memes or remix captions live in chat.</span>
                </div>
                <div className="ad-hero-spec-row">
                  <strong>Curated Date &amp; Brand Links</strong>
                  <span>Tap mentioned cravings or cafes to explore gifts and plan dates together.</span>
                </div>
              </div>
            </div>

            <div className="ad-card guest-otp-card">
              <span className="ad-eyebrow">
                {inviteToken ? 'INVITE READY' : 'ENTER 6-DIGIT CODE'}
              </span>

              <h2>Enter 6-Digit Passcode</h2>
              <p className="ad-muted">
                Enter your nickname and the 6-digit code shared by{' '}
                {invitePreview?.creatorDisplayName || 'your partner'}.
              </p>

              <div style={{ margin: '10px 0 14px' }}>
                <GoogleSignInButton
                  onClick={handleGoogleQuickFill}
                  busy={googleBusy || busy}
                  label="Quick-Fill Shielded Identity with Google"
                />
                {guestBridge && (
                  <div
                    style={{
                      marginTop: '10px',
                      padding: '12px',
                      borderRadius: '14px',
                      background: 'rgba(255, 214, 153, 0.08)',
                      border: '1px solid rgba(255, 214, 153, 0.35)'
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '8px',
                        marginBottom: '8px'
                      }}
                    >
                      <strong style={{ fontSize: '12.5px', color: '#ffe8bf' }}>
                        APK / Cross-Site Bridge ({guestBridge.pairingCode})
                      </strong>
                      <button
                        type="button"
                        className="ad-tool-btn"
                        onClick={() => setGuestBridge(null)}
                        style={{ padding: '2px 8px', fontSize: '11px' }}
                      >
                        Dismiss
                      </button>
                    </div>
                    <a
                      href={guestBridge.bridgeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ad-btn ad-btn-primary"
                      style={{
                        display: 'inline-flex',
                        justifyContent: 'center',
                        alignItems: 'center',
                        width: '100%',
                        textDecoration: 'none',
                        padding: '9px 12px',
                        fontSize: '12.5px'
                      }}
                    >
                      Continue Google Sign-In in Browser ↗
                    </a>
                  </div>
                )}
              </div>

              <form className="ad-form guest-otp-form" onSubmit={acceptInvite}>
                <label className="guest-field">
                  <span>Your Nickname</span>
                  <input
                    type="text"
                    required
                    placeholder={invitePreview?.recipientHint || 'e.g. Zoya'}
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                  />
                </label>

                <div className="guest-field">
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '8px',
                      marginBottom: '6px'
                    }}
                  >
                    <span style={{ fontSize: '13px', fontWeight: 600, color: '#f3d9e8' }}>
                      6-Digit Couple OTP ({verificationCode.length}/6 digits)
                    </span>
                    <button
                      type="button"
                      className="ad-tool-btn"
                      onClick={handlePasteOtpFromClipboard}
                      style={{ padding: '4px 10px', fontSize: '11.5px' }}
                    >
                      📋 Paste OTP
                    </button>
                  </div>

                  {/* Interactive 6-Slot Visual OTP Display */}
                  <div
                    className="ad-otp-slot-row"
                    onClick={() => otpInputRef.current?.focus()}
                    role="presentation"
                  >
                    {[0, 1, 2, 3, 4, 5].map((slotIdx) => {
                      const digit = verificationCode[slotIdx] || '';
                      const isActive =
                        verificationCode.length === slotIdx ||
                        (verificationCode.length === 6 && slotIdx === 5);
                      return (
                        <div
                          key={slotIdx}
                          className={`ad-otp-slot-box ${digit ? 'filled' : ''} ${
                            isActive ? 'active' : ''
                          }`}
                        >
                          {digit || '•'}
                        </div>
                      );
                    })}
                  </div>

                  <input
                    ref={otpInputRef}
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    required
                    aria-label="6-Digit Couple OTP"
                    className="guest-otp-input"
                    placeholder="Type or paste 6-digit OTP here"
                    value={verificationCode}
                    onChange={(e) =>
                      setVerificationCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                    }
                  />
                </div>

                <label className="ad-checkbox guest-checkbox">
                  <input
                    type="checkbox"
                    checked={consentConfirmed}
                    onChange={(e) => setConsentConfirmed(e.target.checked)}
                  />
                  <span>
                    I am 18+ and enter this private 1-on-1 chat with my full consent ♥
                  </span>
                </label>

                <button
                  type="submit"
                  className="ad-btn ad-btn-primary guest-btn guest-btn-primary guest-submit-btn"
                  disabled={busy}
                >
                  {busy
                    ? 'Validating OTP & Pairing Channel...'
                    : '✨ Verify 6-Digit OTP & Pair Secure Chat →'}
                </button>
              </form>
            </div>
          </section>
        ) : (
          /* CASE 3: Verified -> Focused, Calm Private Chat */
          <section className="ad-section">
            <div className="ad-card ad-focused-chat-shell guest-card guest-focused-chat">
              <div className="ad-chat-header ad-chat-header-clean guest-chat-head">
                <div className="ad-chat-title-group">
                  <h2>{connection.creatorDisplayName}</h2>
                  <span className="ad-chat-live-meta">
                    Private chat · Just you two
                  </span>
                </div>

                <div className="ad-chat-compact-actions">
                  <button
                    type="button"
                    className={`ad-tool-btn ${activeDrawer === 'memes' ? 'active' : ''}`}
                    onClick={() => {
                      setActiveDrawer((prev) => (prev === 'memes' ? 'none' : 'memes'));
                      setShowExtrasMenu(false);
                    }}
                  >
                    Memes
                  </button>
                  <button
                    type="button"
                    className={`ad-tool-btn ${activeDrawer === 'store' ? 'active' : ''}`}
                    onClick={() => {
                      setActiveBrandId('flipkart_minutes');
                      setActiveDrawer((prev) => (prev === 'store' ? 'none' : 'store'));
                      setShowExtrasMenu(false);
                    }}
                  >
                    Brands
                  </button>
                  <button
                    type="button"
                    className={`ad-tool-btn ${showExtrasMenu ? 'active' : ''}`}
                    onClick={() => setShowExtrasMenu((prev) => !prev)}
                    aria-expanded={showExtrasMenu}
                  >
                    More {showExtrasMenu ? '▴' : '▾'}
                  </button>
                </div>
              </div>

              {showExtrasMenu && (
                <div className="ad-extras-menu" role="menu">
                  <button
                    type="button"
                    className={`ad-extras-item ${activeDrawer === 'photos' ? 'active' : ''}`}
                    onClick={() => {
                      setActiveDrawer((prev) => (prev === 'photos' ? 'none' : 'photos'));
                      setShowExtrasMenu(false);
                    }}
                  >
                    Photos ({photos.length})
                  </button>
                  <button
                    type="button"
                    className={`ad-extras-item ${activeDrawer === 'calendar' ? 'active' : ''}`}
                    onClick={() => {
                      setActiveDrawer((prev) => (prev === 'calendar' ? 'none' : 'calendar'));
                      setShowExtrasMenu(false);
                    }}
                  >
                    Plan Date
                  </button>
                  <button
                    type="button"
                    className={`ad-extras-item ${activeDrawer === 'flirt' ? 'active' : ''}`}
                    onClick={() => {
                      setActiveDrawer((prev) => (prev === 'flirt' ? 'none' : 'flirt'));
                      setShowExtrasMenu(false);
                    }}
                  >
                    Flirt Lines
                  </button>
                  <button
                    type="button"
                    className={`ad-extras-item ${activeDrawer === 'rooftop3d' ? 'active' : ''}`}
                    onClick={() => {
                      setActiveDrawer((prev) => (prev === 'rooftop3d' ? 'none' : 'rooftop3d'));
                      setShowExtrasMenu(false);
                    }}
                  >
                    3D Rooftop
                  </button>
                  <button
                    type="button"
                    className={`ad-extras-item ${activeDrawer === 'treasure' ? 'active' : ''}`}
                    onClick={() => {
                      setActiveDrawer((prev) => (prev === 'treasure' ? 'none' : 'treasure'));
                      setShowExtrasMenu(false);
                    }}
                  >
                    Treasure Hunt
                  </button>
                  <button
                    type="button"
                    className="ad-extras-item"
                    onClick={() => {
                      setShowSafetyModal(true);
                      setShowExtrasMenu(false);
                    }}
                  >
                    Room Lock
                  </button>
                  <button
                    type="button"
                    className={`ad-extras-item ${soundEnabled ? 'active' : ''}`}
                    onClick={() => {
                      const next = !soundEnabled;
                      setSoundEnabled(next);
                      if (next) playIncomingMessageSound(true, 'guest');
                    }}
                  >
                    {soundEnabled ? 'Sound: On' : 'Sound: Off'}
                  </button>
                </div>
              )}

              <MemeStudioDrawer
                open={activeDrawer === 'memes'}
                onClose={() => setActiveDrawer('none')}
                onSendMeme={handleSendMeme}
              />

              <E2eeSafetyModal
                open={showSafetyModal}
                onClose={() => setShowSafetyModal(false)}
                inviteToken={connection.inviteToken || inviteToken || ''}
                connectionId={connection.id}
                channelId={connection.channelId || ''}
                partnerName={connection.creatorDisplayName}
                onPassphraseUpdated={() => loadGuestSession(guestToken, connection)}
              />

              {/* COLLAPSIBLE DRAWER 1: SEND & SAVE PHOTOS */}
              {activeDrawer === 'photos' && (
                <div className="ad-collapsible-drawer guest-collapsible-drawer">
                  <div className="ad-drawer-head guest-drawer-head">
                    <strong>📸 Send or Save Private Couple Photos</strong>
                    <button
                      type="button"
                      className="ad-btn-close"
                      onClick={() => setActiveDrawer('none')}
                    >
                      ✕ Close
                    </button>
                  </div>
                  <div className="ad-photo-upload-bar guest-photo-controls">
                    <input
                      type="text"
                      placeholder="Caption (optional)..."
                      value={photoCaption}
                      onChange={(e) => setPhotoCaption(e.target.value)}
                    />
                    <label className="ad-upload-btn guest-upload-label">
                      <span>+ Choose Photo to Send</span>
                      <input type="file" accept="image/*" multiple onChange={uploadPhoto} />
                    </label>
                  </div>
                  {photos.length > 0 && (
                    <div className="ad-photo-grid guest-photos-grid">
                      {photos.map((photo) => (
                        <figure key={photo.id} className="ad-photo-item guest-photo-item">
                          <img src={photo.dataUrl} alt={photo.caption || 'Shared photo'} />
                          <figcaption>
                            <span>{photo.caption || 'Photo'}</span>
                            <button
                              type="button"
                              className="ad-save-photo-btn"
                              onClick={() =>
                                downloadDataUrl(photo.dataUrl, `couple-photo-${photo.id}.jpg`)
                              }
                            >
                              ⬇ Save
                            </button>
                          </figcaption>
                        </figure>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* COLLAPSIBLE DRAWER 2: CANDLELIGHT DINNER / GOOGLE CALENDAR */}
              {activeDrawer === 'calendar' && (
                <div className="ad-collapsible-drawer guest-collapsible-drawer">
                  <div className="ad-drawer-head guest-drawer-head">
                    <strong>🕯️ Plan an Upcoming Candlelight Dinner (Google Calendar)</strong>
                    <button
                      type="button"
                      className="ad-btn-close"
                      onClick={() => setActiveDrawer('none')}
                    >
                      ✕ Close
                    </button>
                  </div>
                  <form className="ad-form guest-otp-form" onSubmit={handleScheduleCandlelightDate}>
                    <div className="ad-two-col-inputs guest-form-grid">
                      <label className="guest-field">
                        <span>Date Title</span>
                        <input
                          type="text"
                          required
                          value={dateForm.title}
                          onChange={(e) =>
                            setDateForm({ ...dateForm, title: e.target.value })
                          }
                        />
                      </label>
                      <label className="guest-field">
                        <span>Date &amp; Time</span>
                        <input
                          type="datetime-local"
                          required
                          value={dateForm.dateTime}
                          onChange={(e) =>
                            setDateForm({ ...dateForm, dateTime: e.target.value })
                          }
                        />
                      </label>
                    </div>
                    <div className="ad-two-col-inputs guest-form-grid">
                      <label className="guest-field">
                        <span>Venue / Location</span>
                        <input
                          type="text"
                          required
                          list="guest-venues"
                          value={dateForm.location}
                          onChange={(e) =>
                            setDateForm({ ...dateForm, location: e.target.value })
                          }
                        />
                        <datalist id="guest-venues">
                          {hyderabadCandlelightVenues.map((v) => (
                            <option key={v} value={v} />
                          ))}
                        </datalist>
                      </label>
                      <label className="guest-field">
                        <span>Romantic Description</span>
                        <input
                          type="text"
                          value={dateForm.description}
                          onChange={(e) =>
                            setDateForm({ ...dateForm, description: e.target.value })
                          }
                        />
                      </label>
                    </div>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <button type="submit" className="ad-btn ad-btn-primary guest-btn guest-btn-primary" disabled={busy}>
                        📅 Share Date Invite &amp; Google Calendar Link →
                      </button>
                      <button
                        type="button"
                        className="ad-btn ad-btn-secondary guest-tool-btn"
                        onClick={handleDiscoverGroundedSpots}
                        disabled={loadingSpots}
                      >
                        {loadingSpots
                          ? 'Searching Google Maps...'
                          : `📍 Discover Live ${userCity} Cafes & Couple Spots`}
                      </button>
                    </div>
                  </form>
                  {groundedSpots.length > 0 && (
                    <div className="ad-grounded-spots-list" style={{ marginTop: 10 }}>
                      {groundedSpots.map((spot, i) => (
                        <div key={i} className="ad-grounded-spot-item">
                          <div>
                            <strong>{spot.name}</strong>
                            <small>{spot.vibe} — {spot.highlight}</small>
                          </div>
                          <div style={{ display: 'flex', gap: '6px' }}>
                            {spot.mapsUrl && (
                              <a
                                href={spot.mapsUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="ad-tool-btn guest-tool-btn"
                                style={{ textDecoration: 'none' }}
                              >
                                📍 Maps ↗
                              </a>
                            )}
                            <button
                              type="button"
                              className="ad-tool-btn guest-tool-btn"
                              onClick={() => setDateForm((prev) => ({ ...prev, location: spot.name }))}
                            >
                              Select Venue
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* COLLAPSIBLE DRAWER 3: INTERACTIVE 3D ROOFTOP */}
              {activeDrawer === 'rooftop3d' && (
                <div className="ad-collapsible-drawer guest-collapsible-drawer">
                  <div className="ad-drawer-head guest-drawer-head">
                    <strong>🌙 3D Moonlit Candlelight Rooftop Preview</strong>
                    <button
                      type="button"
                      className="ad-btn-close"
                      onClick={() => setActiveDrawer('none')}
                    >
                      ✕ Close
                    </button>
                  </div>
                  <ThreeRomanticScene
                    creatorName={connection.creatorDisplayName}
                    partnerName={connection.guestDisplayName || 'You'}
                    onSelectMoodVenue={(venue) => {
                      setDateForm((prev) => ({ ...prev, location: venue }));
                      setActiveDrawer('calendar');
                    }}
                  />
                </div>
              )}

              {/* COLLAPSIBLE DRAWER 4: FUN BESTIE & FLIRT LINES */}
              {activeDrawer === 'flirt' && (
                <div className="ad-collapsible-drawer guest-collapsible-drawer">
                  <div className="ad-drawer-head guest-drawer-head">
                    <strong>💬 Tap to Send a Fun Bestie Banter or Flirty Line</strong>
                    <button
                      type="button"
                      className="ad-btn-close"
                      onClick={() => setActiveDrawer('none')}
                    >
                      ✕ Close
                    </button>
                  </div>
                  <QuickDropChipBar
                    drops={flirtyHindiDrops}
                    onSendQuickFlirt={handleSendQuickFlirt}
                  />
                </div>
              )}

              {/* COLLAPSIBLE DRAWER 5: 10-MINUTE LOCATION TREASURE HUNT & DUO TASK GAME */}
              <LocationTreasureHuntDrawer
                open={activeDrawer === 'treasure'}
                userCity={userCity}
                elapsedMinutes={elapsedChatMinutes}
                onClose={() => setActiveDrawer('none')}
                onSendChallengeToChat={(challengeText) => {
                  handleSendQuickFlirt(challengeText);
                  setActiveDrawer('none');
                }}
              />

              {/* CENTERED PRIVATE MODAL: ONE-SIDED PARTNER CHECKOUT & LOCAL CAFE DISCOVERY */}
              <InlineCommerceDrawer
                open={activeDrawer === 'store'}
                activeBrandId={activeBrandId}
                onSelectBrand={setActiveBrandId}
                onClose={() => setActiveDrawer('none')}
                onBookFreeItem={handleBookAffiliateOrder}
                onShareDateInChat={handleShareCafeDateInChat}
                userCity={userCity}
                onChangeCity={setUserCity}
                partnerDisplayName={connection?.creatorDisplayName || ''}
              />

              {/* PRIVATE CHAT MESSAGES + RATE-LIMITED, STRICTLY CONTEXTUAL ONE-SIDED BRAND PROMOTIONS */}
              <div className="ad-messages guest-messages">
                {messages.length === 0 ? (
                  <p className="ad-empty guest-empty">
                    You are connected with {connection.creatorDisplayName} ♥ Send a message, voice note (🎤), live camera snap (📷), or plan a candlelight date!
                  </p>
                ) : (
                  messages.map((msg, idx) => {
                    const inStreamAd = getPersonalizedInChatBrandAd(
                      messages,
                      idx,
                      'guest',
                      userCity,
                      aiInsight
                    );
                    return (
                      <React.Fragment key={msg.id}>
                        <div
                          className={`ad-bubble guest-bubble ${
                            msg.senderRole === 'guest' ? 'mine' : 'theirs'
                          }`}
                        >
                          <MessageWithBrandCards
                            messageId={msg.id}
                            body={msg.body || msg.text}
                            dateMeta={msg.dateMeta}
                            photoMeta={msg.photoMeta}
                            voiceMeta={msg.voiceMeta}
                            memeMeta={msg.memeMeta}
                            reactions={msg.reactions}
                            viewerRole="guest"
                            isMine={msg.senderRole === 'guest'}
                            seenAt={msg.seenAt}
                            onOpenBrandDrawer={handleOpenBrandDrawer}
                            onSavePhoto={downloadDataUrl}
                            onReact={handleReactMessage}
                          />
                          <small>
                            {msg.senderRole === 'guest'
                              ? connection.guestDisplayName || 'You'
                              : connection.creatorDisplayName}{' '}
                            ·{' '}
                            {new Date(msg.createdAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit'
                            })}
                          </small>
                        </div>

                        {/* Guest-Personalized In-Between Chat Brand Promotion Card */}
                        {inStreamAd && (
                          <InChatBrandPromoCard
                            adData={inStreamAd}
                            onOpenBrandDrawer={handleOpenBrandDrawer}
                          />
                        )}
                      </React.Fragment>
                    );
                  })
                )}
                <div ref={chatEndRef} />
              </div>

              <div className="ad-composer-dock">
                <ChatFormatToolbar
                  inputRef={chatInputRef}
                  value={messageBody}
                  onChange={setMessageBody}
                  activeDrawer={activeDrawer}
                  onOpenMemes={() =>
                    setActiveDrawer((prev) => (prev === 'memes' ? 'none' : 'memes'))
                  }
                  onOpenBrands={() => {
                    setActiveBrandId('flipkart_minutes');
                    setActiveDrawer((prev) => (prev === 'store' ? 'none' : 'store'));
                  }}
                />
                <form className="ad-chat-input guest-chat-form" onSubmit={sendMessage}>
                  <ChatMediaInputActions
                    onSendVoiceNote={handleSendVoiceNote}
                    onSendLiveCameraSnap={handleSendLiveCameraSnap}
                    disabled={busy}
                  />
                  <input
                    ref={chatInputRef}
                    type="text"
                    placeholder={`Message ${connection.creatorDisplayName}... (try *bold* or ||whisper||)`}
                    value={messageBody}
                    onChange={(e) => setMessageBody(e.target.value)}
                  />
                  <button type="submit" className="ad-btn ad-btn-primary ad-send-btn guest-btn guest-btn-primary">
                    Send
                  </button>
                </form>
              </div>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
