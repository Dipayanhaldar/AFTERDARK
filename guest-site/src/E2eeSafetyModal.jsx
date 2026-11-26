import React, { useEffect, useState } from 'react';
import {
  deriveSafetyNumber,
  resolveActiveE2eeKeyContext,
  saveSessionE2eeContext
} from './couple-sync';

/**
 * Compact, zero-knowledge E2EE verification & Safety Number modal.
 * Displays ECDH P-256 + HKDF-SHA256 + AES-256-GCM handshake state,
 * 30-digit verifiable Safety Number, and optional extra passphrase.
 */
export function E2eeSafetyModal({
  open,
  onClose,
  inviteToken = '',
  connectionId = '',
  channelId = '',
  partnerName = 'Partner',
  onPassphraseUpdated = null
}) {
  const [safety, setSafety] = useState(null);
  const [passphrase, setPassphrase] = useState('');
  const [savedNotice, setSavedNotice] = useState('');

  useEffect(() => {
    if (!open) return;
    const ctx = resolveActiveE2eeKeyContext(inviteToken, connectionId);
    setPassphrase(ctx.customPassphrase || '');
    setSavedNotice('');

    try {
      const res = deriveSafetyNumber({
        creatorPublicKeyJwk: ctx.creatorPublicKeyJwk,
        guestPublicKeyJwk: ctx.guestPublicKeyJwk,
        verificationCode: ctx.verificationCode,
        customPassphrase: ctx.customPassphrase,
        channelId: channelId || ctx.channelId || ''
      });
      setSafety(res || null);
    } catch {
      setSafety(null);
    }
  }, [open, inviteToken, connectionId, channelId]);

  if (!open) return null;

  const ctx = resolveActiveE2eeKeyContext(inviteToken, connectionId);
  const ecdhActive = Boolean(ctx.creatorPublicKeyJwk && ctx.guestPublicKeyJwk);

  async function handleSavePassphrase(e) {
    e.preventDefault();
    const cleaned = passphrase.trim();
    const payload = {
      verificationCode: ctx.verificationCode,
      customPassphrase: cleaned,
      channelId: channelId || ctx.channelId || '',
      creatorPublicKeyJwk: ctx.creatorPublicKeyJwk || null,
      guestPublicKeyJwk: ctx.guestPublicKeyJwk || null,
      peerPublicKeyJwk: ctx.peerPublicKeyJwk || null,
      locked: false
    };
    if (connectionId) saveSessionE2eeContext(connectionId, payload);
    if (inviteToken) saveSessionE2eeContext(inviteToken, payload);
    if (channelId || ctx.channelId) saveSessionE2eeContext(channelId || ctx.channelId, payload);

    const updated = await deriveSafetyNumber({
      creatorPublicKeyJwk: ctx.creatorPublicKeyJwk,
      guestPublicKeyJwk: ctx.guestPublicKeyJwk,
      verificationCode: ctx.verificationCode,
      customPassphrase: cleaned,
      channelId: channelId || ctx.channelId || ''
    });
    setSafety(updated);
    setSavedNotice(
      cleaned
        ? 'Extra E2EE passphrase enabled. Share it verbally with your partner to match.'
        : 'Extra passphrase cleared — using ECDH P-256 + 6-digit OTP key.'
    );
    if (typeof onPassphraseUpdated === 'function') {
      onPassphraseUpdated(cleaned);
    }
  }

  return (
    <div
      className="ad-safety-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="End-to-End Encryption Verification"
      onClick={onClose}
    >
      <div className="ad-safety-modal" onClick={(e) => e.stopPropagation()}>
        <div className="ad-safety-head">
          <div>
            <span className="ad-tag" style={{ marginBottom: 4 }}>
              ZERO-KNOWLEDGE ENCRYPTION
            </span>
            <h3>Verify Security with {partnerName}</h3>
          </div>
          <button type="button" className="ad-btn-close" onClick={onClose}>
            ✕
          </button>
        </div>

        <p className="ad-muted" style={{ marginBottom: 14, fontSize: '0.86rem' }}>
          Messages are encrypted on your device before leaving the browser. The server only relays
          opaque ciphertext and cannot read your chat.
        </p>

        <div className="ad-safety-meta-grid">
          <div className="ad-safety-meta-box">
            <small>Protocol</small>
            <strong>{ecdhActive ? 'ECDH P-256 + AES-256-GCM' : 'HKDF-SHA256 + AES-256-GCM'}</strong>
          </div>
          <div className="ad-safety-meta-box">
            <small>Key Fingerprint</small>
            <strong className="ad-mono">{safety?.fingerprint || ctx.keyFingerprint || '—'}</strong>
          </div>
        </div>

        <div className="ad-safety-number-card">
          <small>30-DIGIT SAFETY NUMBER (COMPARE WITH PARTNER)</small>
          <div className="ad-safety-digits">{safety?.safetyNumber || 'Computing...'}</div>
          <p className="ad-muted" style={{ fontSize: '0.78rem', margin: '6px 0 0' }}>
            {ecdhActive
              ? 'Both devices exchanged ephemeral ECDH P-256 public keys. If these numbers match, your room is end-to-end verified.'
              : 'Waiting for partner’s ECDH public key — messages remain encrypted with your shared 6-digit room secret.'}
          </p>
        </div>

        <form className="ad-safety-pass-form" onSubmit={handleSavePassphrase}>
          <label>
            <span>Optional Extra E2EE Passphrase (Never sent to server)</span>
            <div className="ad-safety-pass-row">
              <input
                type="password"
                placeholder="Optional shared secret word..."
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                maxLength={64}
              />
              <button type="submit" className="ad-btn ad-btn-secondary">
                Save Key
              </button>
            </div>
          </label>
          {savedNotice && <p className="ad-safety-notice">{savedNotice}</p>}
        </form>
      </div>
    </div>
  );
}
