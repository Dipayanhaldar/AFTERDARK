import React, { useEffect, useState } from 'react';
import {
  deriveSafetyNumber,
  resolveActiveE2eeKeyContext,
  saveSessionE2eeContext
} from './couple-sync';

/**
 * Human-friendly Private Room Lock modal.
 * Keeps real device-level encryption and optional shared secret word active under the hood
 * without exposing intimidating cryptographic protocol acronyms to users.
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
  const bothPaired = Boolean(ctx.creatorPublicKeyJwk && ctx.guestPublicKeyJwk);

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
        ? 'Extra secret word saved. Tell your partner the same word so your chats stay unlocked.'
        : 'Extra secret word removed — back to your regular room lock.'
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
      aria-label="Private Room Lock"
      onClick={onClose}
    >
      <div className="ad-safety-modal" onClick={(e) => e.stopPropagation()}>
        <div className="ad-safety-head">
          <div>
            <span className="ad-eyebrow">PRIVATE ROOM LOCK</span>
            <h3>Just You &amp; {partnerName}</h3>
          </div>
          <button type="button" className="ad-btn-close" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        <p className="ad-muted" style={{ marginBottom: 16, fontSize: '0.9rem' }}>
          Messages are encrypted on your device before transmission. Check the room security status below before relying on device-key protection.
        </p>

        <div className="ad-safety-number-card">
          <small>ROOM MATCH CODE</small>
          <div className="ad-safety-digits">{safety?.safetyNumber || 'Loading...'}</div>
          <p className="ad-muted" style={{ fontSize: '0.8rem', margin: '8px 0 0' }}>
            {bothPaired
              ? 'Both device public keys are present. Compare this code with your partner over a separate trusted channel.'
              : 'Device-key exchange is not confirmed in this session. The room is using OTP compatibility mode; do not treat this code as verified device identity.'}
          </p>
        </div>

        <form className="ad-safety-pass-form" onSubmit={handleSavePassphrase}>
          <label>
            <span>Optional Secret Couple Word</span>
            <div className="ad-safety-pass-row">
              <input
                type="password"
                placeholder="e.g. midnight-chai (optional)"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                maxLength={64}
              />
              <button type="submit" className="ad-btn ad-btn-secondary">
                Save
              </button>
            </div>
          </label>
          {savedNotice && <p className="ad-safety-notice">{savedNotice}</p>}
        </form>
      </div>
    </div>
  );
}
