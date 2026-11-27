import React, { useEffect, useState } from 'react';
import { GoogleSignInButton } from './commerce-catalog';
import { resilientApiRequest } from './couple-sync';
import { completeGoogleAuthBridge } from './google-auth';
import { normalizeGoogleGroupEmail } from './auth-privacy';

/**
 * Authorized Google Sign-In Bridge Screen (`/?auth_bridge=<bridgeId>`)
 * Mounted when an Android APK or any externally published site opens the authorized
 * web origin to complete real Firebase Google Sign-In with Email Privacy Shield.
 */
export function GoogleAuthBridgeView({ bridgeId }) {
  const [bridgeMeta, setBridgeMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [hideEmail, setHideEmail] = useState(true);
  const [groupAlias, setGroupAlias] = useState('');
  const [error, setError] = useState('');
  const [completedUser, setCompletedUser] = useState(null);

  useEffect(() => {
    let active = true;
    async function loadBridge() {
      setLoading(true);
      setError('');
      try {
        const res = await resilientApiRequest(
          `/auth/bridge/status?bridgeId=${encodeURIComponent(bridgeId)}`
        );
        if (!active) return;
        setBridgeMeta(res);
        setHideEmail(res.hideEmail !== false);
        setGroupAlias(res.groupAlias || '');
      } catch (err) {
        if (active) {
          setError(err?.message || 'Unable to load this Google Auth Bridge session.');
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    if (bridgeId && bridgeId !== 'direct') {
      loadBridge();
    } else {
      setLoading(false);
    }
    return () => {
      active = false;
    };
  }, [bridgeId]);

  async function handleCompleteBridgeSignIn() {
    setError('');
    setBusy(true);
    try {
      const cleanGroup = normalizeGoogleGroupEmail(groupAlias);
      const res = await completeGoogleAuthBridge(bridgeId, resilientApiRequest, {
        hideEmail,
        groupAlias: cleanGroup
      });
      if (res.cancelled) return;
      if (!res.ok) {
        setError(res.error || 'Could not complete Google Sign-In bridge.');
        return;
      }
      setCompletedUser(res.user);
      if (typeof window !== 'undefined' && window.opener && !window.opener.closed) {
        try {
          window.opener.postMessage(
            { type: 'AFTERDARK_AUTH_BRIDGE_DONE', bridgeId },
            '*'
          );
        } catch {
          // ignore cross-origin opener errors; polling picks it up cleanly
        }
      }
    } catch (err) {
      setError(err?.message || 'Google Sign-In bridge failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ad-shell">
      <div className="ad-ambient ad-ambient-one" />
      <div className="ad-ambient ad-ambient-two" />
      <header className="ad-header">
        <div className="ad-brand">
          <p className="ad-brand-title">AFTERDARK</p>
        </div>
        <nav className="ad-nav" aria-label="Auth Bridge Navigation">
          <a href="/" className="ad-tool-btn" style={{ textDecoration: 'none' }}>
            ← Main App
          </a>
        </nav>
      </header>

      <main className="ad-main">
        <section className="ad-section">
          <div className="ad-card ad-narrow">
            <span className="ad-tag">UNIVERSAL APK &amp; CROSS-SITE GOOGLE AUTH BRIDGE</span>
            <h2>Verify Google Account Safely</h2>
            <p className="ad-muted">
              Sign in once on this authorized page to unlock your AFTERDARK APK or external published site without exposing your real mail ID.
            </p>

            {bridgeMeta?.pairingCode && (
              <div className="ad-otp-highlight" style={{ marginBottom: 14 }}>
                <div>
                  <span className="ad-otp-label">BRIDGE PAIRING CODE</span>
                  <div className="ad-otp-digits">{bridgeMeta.pairingCode}</div>
                </div>
                <span style={{ fontSize: '0.78rem', color: '#86efac', fontWeight: 700 }}>
                  {completedUser ? 'Unlocked ✓' : 'Waiting for Google Sign-In'}
                </span>
              </div>
            )}

            {error && (
              <div className="ad-banner error" style={{ marginBottom: 12 }}>
                <span>{error}</span>
              </div>
            )}

            {loading ? (
              <p className="ad-muted">Preparing secure Firebase Google Sign-In bridge...</p>
            ) : completedUser ? (
              <div
                style={{
                  padding: '16px',
                  borderRadius: '14px',
                  background: 'rgba(16, 185, 129, 0.14)',
                  border: '1px solid rgba(52, 211, 153, 0.45)',
                  color: '#ecfdf5'
                }}
              >
                <strong style={{ display: 'block', marginBottom: 6 }}>
                  ✅ Signed in as {completedUser.displayName}
                </strong>
                <p style={{ margin: '0 0 8px', fontSize: '0.84rem', opacity: 0.92 }}>
                  Privacy Shield ID: <code>{completedUser.maskedEmail || completedUser.email}</code>
                  <br />
                  Google Group Alias: <code>{completedUser.groupAlias}</code>
                </p>
                <p style={{ margin: 0, fontSize: '0.82rem', color: '#a7f3d0' }}>
                  You can now return to your AFTERDARK APK or published site tab — it is automatically unlocked.
                </p>
              </div>
            ) : (
              <div className="ad-form" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <label className="ad-checkbox">
                  <input
                    type="checkbox"
                    checked={hideEmail}
                    onChange={(e) => setHideEmail(e.target.checked)}
                  />
                  <span>
                    Hide my personal mail ID (Google Privacy Shield &amp; Group Masking)
                  </span>
                </label>

                <label>
                  <span>Google Group Alias (Optional, e.g. club@googlegroups.com)</span>
                  <input
                    type="email"
                    placeholder="Auto-shielded Google Group alias if blank"
                    value={groupAlias}
                    onChange={(e) => setGroupAlias(e.target.value)}
                  />
                </label>

                <GoogleSignInButton
                  onClick={handleCompleteBridgeSignIn}
                  busy={busy}
                  label="Verify & Unlock App with Google"
                />
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}

/**
 * Compact Google Privacy Shield + Universal APK / Cross-Site Bridge Panel
 * Embedded cleanly inside the Auth Card without cluttering the UI.
 */
export function GooglePrivacyShieldPanel({
  hideEmail,
  onToggleHideEmail,
  groupAlias,
  onChangeGroupAlias,
  bridgeSession,
  onStartBridge,
  onCancelBridge,
  busy
}) {
  const [showOptions, setShowOptions] = useState(false);

  return (
    <div style={{ marginTop: 8 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          flexWrap: 'wrap'
        }}
      >
        <label className="ad-checkbox" style={{ margin: 0, fontSize: '0.78rem' }}>
          <input
            type="checkbox"
            checked={hideEmail}
            onChange={(e) => onToggleHideEmail(e.target.checked)}
          />
          <span>Hide mail ID (Google Privacy Shield)</span>
        </label>

        <button
          type="button"
          className="ad-link-toggle"
          onClick={() => setShowOptions((prev) => !prev)}
          style={{ fontSize: '0.75rem' }}
        >
          {showOptions ? 'Hide Group & APK options ▴' : 'Google Group & APK / Any-Site login ▾'}
        </button>
      </div>

      {showOptions && (
        <div
          className="ad-form"
          style={{
            marginTop: 8,
            padding: '10px 12px',
            borderRadius: '12px',
            background: 'rgba(255, 255, 255, 0.04)',
            border: '1px solid rgba(255, 255, 255, 0.12)',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px'
          }}
        >
          <label style={{ fontSize: '0.76rem' }}>
            <span>Google Group Alias (Optional — hides your Gmail ID)</span>
            <input
              type="email"
              placeholder="e.g. afterdark-circle@googlegroups.com"
              value={groupAlias}
              onChange={(e) => onChangeGroupAlias(e.target.value)}
            />
          </label>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              flexWrap: 'wrap'
            }}
          >
            <small style={{ color: 'rgba(255,255,255,0.68)', fontSize: '0.72rem' }}>
              Publishing on another site or inside an Android APK?
            </small>
            <button
              type="button"
              className="ad-tool-btn"
              disabled={busy}
              onClick={onStartBridge}
            >
              🌐 Open APK / Cross-Site Auth Bridge
            </button>
          </div>
        </div>
      )}

      {bridgeSession && (
        <div
          role="region"
          aria-label="Universal APK and Cross-Site Google Auth Bridge"
          style={{
            marginTop: 10,
            padding: '12px',
            borderRadius: '12px',
            background: 'rgba(56, 189, 248, 0.12)',
            border: '1px solid rgba(56, 189, 248, 0.42)',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px'
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: '0.82rem', color: '#e0f2fe' }}>
              🔗 Universal APK &amp; Any-Site Google Login
            </strong>
            <button
              type="button"
              className="ad-tool-btn"
              onClick={onCancelBridge}
              style={{ padding: '4px 10px', fontSize: '0.72rem' }}
            >
              ✕ Cancel
            </button>
          </div>

          <p style={{ margin: 0, fontSize: '0.76rem', color: '#bae6fd', lineHeight: 1.4 }}>
            Tap below to verify with Google in your system browser (Code:{' '}
            <strong>{bridgeSession.pairingCode}</strong>). This app unlocks automatically once you sign in.
          </p>

          <a
            href={bridgeSession.bridgeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="ad-btn ad-btn-primary"
            style={{
              textDecoration: 'none',
              textAlign: 'center',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}
          >
            Continue Google Sign-In in Browser ↗
          </a>
        </div>
      )}
    </div>
  );
}
