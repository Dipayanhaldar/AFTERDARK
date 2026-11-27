import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/[...route].js';
import {
  recordUserAdInteraction,
  getBehaviorRankedBrands,
  getUserAdBehaviorProfile,
  analyzeChatContextLocally
} from './commerce-data.js';

function invokeApi(method, urlPath, { body = null, headers = {}, query = {} } = {}) {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(urlPath, 'http://localhost:3000');
    const mergedQuery = { ... Object.fromEntries(parsedUrl.searchParams.entries()), ...query };

    const req = {
      method,
      url: parsedUrl.pathname + parsedUrl.search,
      headers: {
        'content-type': 'application/json',
        ...Object.fromEntries(
          Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
        )
      },
      query: mergedQuery,
      body: body || {},
      socket: { remoteAddress: headers['x-forwarded-for'] || '127.0.0.1' }
    };

    const resHeaders = {};
    const res = {
      statusCode: 200,
      setHeader(k, v) {
        resHeaders[k.toLowerCase()] = v;
      },
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        resolve({
          status: this.statusCode,
          headers: resHeaders,
          body: payload
        });
        return this;
      },
      send(payload) {
        resolve({
          status: this.statusCode,
          headers: resHeaders,
          body: payload
        });
        return this;
      },
      end(chunk) {
        let parsed = null;
        if (typeof chunk === 'string' && chunk.trim()) {
          try {
            parsed = JSON.parse(chunk);
          } catch {
            parsed = chunk;
          }
        } else if (chunk) {
          parsed = chunk;
        }
        resolve({
          status: this.statusCode,
          headers: resHeaders,
          body: parsed
        });
        return this;
      }
    };

    Promise.resolve(handler(req, res)).catch(reject);
  });
}

describe('Account Isolation & Anti-Hijack Security Suite', () => {
  const suffix = Date.now().toString(36);
  const userAEmail = `creator_a_${suffix}@afterdark.app`;
  const userBEmail = `dummy_b_${suffix}@afterdark.app`;
  let userAToken = '';
  let userAId = '';
  let userBToken = '';
  let inviteTokenA = '';
  let otpA = '';
  let connectionIdA = '';
  let guestTokenA = '';

  it('1. User A signs up, creates a 1-on-1 invite, pairs with Partner Device 1, and exchanges private chat messages', async () => {
    const signupRes = await invokeApi('POST', '/api/auth/signup', {
      body: {
        email: userAEmail,
        password: 'StrongPasswordA!123',
        displayName: 'Aarav',
        ageConfirmed: true
      },
      headers: { 'x-device-id': `creator_dev_a_${suffix}` }
    });
    assert.equal(signupRes.status, 201);
    assert.ok(signupRes.body.sessionToken.startsWith('ad_s2.'));
    userAToken = signupRes.body.sessionToken;
    userAId = signupRes.body.user.id;

    const inviteRes = await invokeApi('POST', '/api/invites', {
      body: {
        creatorCustomName: 'Aarav',
        partnerCustomName: 'Ananya',
        recipientHint: 'Ananya',
        deviceId: `creator_dev_a_${suffix}`
      },
      headers: {
        authorization: `Bearer ${userAToken}`,
        'x-device-id': `creator_dev_a_${suffix}`
      }
    });
    assert.equal(inviteRes.status, 201);
    inviteTokenA = inviteRes.body.inviteToken;
    otpA = inviteRes.body.verificationCode;
    assert.equal(inviteRes.body.creatorId, userAId);

    // Partner Device 1 approves the 1-on-1 invite using the 6-digit OTP
    const approveRes = await invokeApi('POST', `/api/guest/invites/${inviteTokenA}/approve`, {
      body: {
        otpCode: otpA,
        guestDisplayName: 'Ananya',
        ageConfirmed: true,
        deviceId: `partner_dev_1_${suffix}`
      },
      headers: {
        'x-device-id': `partner_dev_1_${suffix}`,
        'x-forwarded-for': '203.0.113.10'
      }
    });
    assert.equal(approveRes.status, 200);
    connectionIdA = approveRes.body.connection.id;
    guestTokenA = approveRes.body.guestSessionToken;
    assert.ok(guestTokenA.startsWith('ad_g2.'));

    // User A sends a private message in the couple chat
    const msgRes = await invokeApi('POST', `/api/connections/${connectionIdA}/messages`, {
      body: { body: 'Secret romantic message only for Aarav & Ananya ♥' },
      headers: {
        authorization: `Bearer ${userAToken}`,
        'x-device-id': `creator_dev_a_${suffix}`
      }
    });
    assert.equal(msgRes.status, 201);
  });

  it('2. Creating a new Dummy Account (User B) NEVER inherits or merges User A chat history or invite', async () => {
    const signupB = await invokeApi('POST', '/api/auth/signup', {
      body: {
        email: userBEmail,
        password: 'DummyPasswordB!456',
        displayName: 'DummyUserB',
        ageConfirmed: true
      },
      headers: { 'x-device-id': `creator_dev_a_${suffix}` }
    });
    assert.equal(signupB.status, 201);
    userBToken = signupB.body.sessionToken;
    assert.notEqual(signupB.body.user.id, userAId);

    // Check /api/invites/current for User B -> must be null
    const currentInviteB = await invokeApi('GET', '/api/invites/current', {
      headers: { authorization: `Bearer ${userBToken}` }
    });
    assert.equal(currentInviteB.status, 200);
    assert.equal(currentInviteB.body.invite, null);

    // Even if a stale browser passes User A's inviteToken, otp, and connId in query params under User B's token,
    // User B MUST receive empty connections and MUST NOT hijack User A's connection!
    const connResB = await invokeApi(
      'GET',
      `/api/connections?inviteToken=${encodeURIComponent(inviteTokenA)}&otp=${encodeURIComponent(otpA)}&connId=${encodeURIComponent(connectionIdA)}`,
      {
        headers: { authorization: `Bearer ${userBToken}` }
      }
    );
    assert.equal(connResB.status, 200);
    assert.deepEqual(connResB.body.connections, []);

    // Direct attempt by User B to read User A's messages by connection ID is strictly blocked with 403
    const hijackMessagesRes = await invokeApi(
      'GET',
      `/api/connections/${connectionIdA}/messages`,
      {
        headers: { authorization: `Bearer ${userBToken}` }
      }
    );
    assert.equal(hijackMessagesRes.status, 403);

    // Verify User A still owns their connection and secret messages intact
    const connResA = await invokeApi('GET', '/api/connections', {
      headers: { authorization: `Bearer ${userAToken}` }
    });
    assert.equal(connResA.status, 200);
    assert.equal(connResA.body.connections.length, 1);
    assert.equal(connResA.body.connections[0].id, connectionIdA);

    const msgListA = await invokeApi('GET', `/api/connections/${connectionIdA}/messages`, {
      headers: { authorization: `Bearer ${userAToken}` }
    });
    assert.equal(msgListA.status, 200);
    assert.ok(msgListA.body.messages.length >= 1);
    assert.ok(msgListA.body.messages.some((m) => /Secret romantic message/.test(m.body)));
  });

  it('3. Blocks account takeover via /api/auth/signup with existing email and wrong password', async () => {
    const takeoverAttempt = await invokeApi('POST', '/api/auth/signup', {
      body: {
        email: userAEmail,
        password: 'HackerWrongPassword999!',
        displayName: 'Hacker',
        ageConfirmed: true
      }
    });
    assert.equal(takeoverAttempt.status, 409);
    assert.match(takeoverAttempt.body.error, /already exists/i);
  });

  it('4. Blocks X-User-Email header spoofing with forged or unsigned bearer tokens', async () => {
    const spoofAttempt = await invokeApi('GET', '/api/me', {
      headers: {
        authorization: 'Bearer ses_forged_token_999999',
        'x-user-email': userAEmail
      }
    });
    assert.equal(spoofAttempt.status, 401);
  });

  it('5. Enforces 1-on-1 Single-Guest Device Lock so no 3rd person or hacker can enter in between', async () => {
    // Hacker on a 3rd device tries to preview the active invite link
    const hackerPreview = await invokeApi('GET', `/api/guest/invites/${inviteTokenA}`, {
      headers: {
        'x-device-id': `hacker_third_device_${suffix}`,
        'x-forwarded-for': '198.51.100.77'
      }
    });
    assert.equal(hackerPreview.status, 200);
    assert.equal(hackerPreview.body.invite.sameDeviceOrIpBlocked, true);
    assert.match(hackerPreview.body.invite.blockReason, /No third person can enter in between/i);

    // Hacker on a 3rd device tries to approve with the 6-digit OTP
    const hackerApprove = await invokeApi('POST', `/api/guest/invites/${inviteTokenA}/approve`, {
      body: {
        verificationCode: otpA,
        guestDisplayName: 'Intruder',
        ageConfirmed: true,
        deviceId: `hacker_third_device_${suffix}`
      },
      headers: {
        'x-device-id': `hacker_third_device_${suffix}`,
        'x-forwarded-for': '198.51.100.77'
      }
    });
    assert.equal(hackerApprove.status, 403);
    assert.match(hackerApprove.body.error, /No third person can enter in between/i);

    // Hacker tries to read guest messages without a valid guest token or from a different device
    const hackerReadNoToken = await invokeApi(
      'GET',
      `/api/guest/connections/${connectionIdA}/messages`,
      {
        headers: {
          'x-device-id': `hacker_third_device_${suffix}`
        }
      }
    );
    assert.equal(hackerReadNoToken.status, 401);

    // Even if hacker steals the guestSessionToken, using it from a different device ID is blocked with 403
    const hackerStolenToken = await invokeApi(
      'GET',
      `/api/guest/connections/${connectionIdA}/messages`,
      {
        headers: {
          authorization: `Bearer ${guestTokenA}`,
          'x-device-id': `hacker_third_device_${suffix}`
        }
      }
    );
    assert.equal(hackerStolenToken.status, 403);

    // Legitimate paired Partner Device 1 can still read messages normally
    const partnerRead = await invokeApi(
      'GET',
      `/api/guest/connections/${connectionIdA}/messages`,
      {
        headers: {
          authorization: `Bearer ${guestTokenA}`,
          'x-device-id': `partner_dev_1_${suffix}`
        }
      }
    );
    assert.equal(partnerRead.status, 200);
    assert.ok(partnerRead.body.messages.length >= 1);
  });

  it('6. Brute-force protection locks out repeated wrong 6-digit OTP attempts with 429', async () => {
    // User B generates a fresh pending invite
    const inviteResB = await invokeApi('POST', '/api/invites', {
      body: {
        creatorCustomName: 'DummyUserB',
        partnerCustomName: 'PartnerB',
        deviceId: `creator_dev_b_${suffix}`
      },
      headers: {
        authorization: `Bearer ${userBToken}`,
        'x-device-id': `creator_dev_b_${suffix}`
      }
    });
    assert.equal(inviteResB.status, 201);
    const tokenB = inviteResB.body.inviteToken;

    // Attacker tries 5 wrong OTPs
    for (let i = 0; i < 5; i++) {
      const wrongRes = await invokeApi('POST', `/api/guest/invites/${tokenB}/approve`, {
        body: {
          verificationCode: '000000',
          guestDisplayName: 'BruteForcer',
          ageConfirmed: true,
          deviceId: `brute_dev_${suffix}`
        },
        headers: {
          'x-device-id': `brute_dev_${suffix}`,
          'x-forwarded-for': '192.0.2.99'
        }
      });
      assert.equal(wrongRes.status, 401);
    }

    // 6th attempt is locked out with 429 Too Many Requests
    const lockedRes = await invokeApi('POST', `/api/guest/invites/${tokenB}/approve`, {
      body: {
        verificationCode: inviteResB.body.verificationCode,
        guestDisplayName: 'BruteForcer',
        ageConfirmed: true,
        deviceId: `brute_dev_${suffix}`
      },
      headers: {
        'x-device-id': `brute_dev_${suffix}`,
        'x-forwarded-for': '192.0.2.99'
      }
    });
    assert.equal(lockedRes.status, 429);
    assert.match(lockedRes.body.error, /Too many incorrect 6-digit OTP attempts/i);
  });

  it('7. Bot Detection blocks automated scraper traffic with Flirty Human Challenge and unlocks with signed ad_hp2 pass token', async () => {
    // Automated scraper UA attempting to hit API without human pass token gets 429 with requiresFlirtyChallenge: true
    const botRes = await invokeApi('POST', '/api/ai/analyze-chat', {
      body: { messages: [], draftText: 'hello' },
      headers: {
        'user-agent': 'python-requests/2.31.0',
        'x-device-id': `bot_scraper_${suffix}`
      }
    });
    assert.equal(botRes.status, 429);
    assert.equal(botRes.body.requiresFlirtyChallenge, true);
    assert.equal(botRes.headers['x-afterdark-bot-challenge'], 'required');

    // Selecting a robotic answer on /api/security/verify-human is rejected with 403
    const failChallenge = await invokeApi('POST', '/api/security/verify-human', {
      body: {
        challengeId: 'flirt_chai_1',
        selectedOptionId: 'bot_1',
        holdDurationMs: 1200
      },
      headers: { 'x-device-id': `bot_scraper_${suffix}` }
    });
    assert.equal(failChallenge.status, 403);
    assert.equal(failChallenge.body.requiresFlirtyChallenge, true);

    // Selecting the genuine romantic human option + holding heart >= 800ms issues a signed ad_hp2 token
    const passChallenge = await invokeApi('POST', '/api/security/verify-human', {
      body: {
        challengeId: 'flirt_chai_1',
        selectedOptionId: 'human_1',
        holdDurationMs: 1250
      },
      headers: { 'x-device-id': `bot_scraper_${suffix}` }
    });
    assert.equal(passChallenge.status, 200);
    assert.equal(passChallenge.body.verified, true);
    assert.ok(passChallenge.body.humanPassToken.startsWith('ad_hp2.'));

    // Subsequent request with X-AfterDark-Human-Pass succeeds with 200
    const unlockedRes = await invokeApi('POST', '/api/ai/analyze-chat', {
      body: { messages: [], draftText: 'coffee date' },
      headers: {
        'user-agent': 'python-requests/2.31.0',
        'x-device-id': `bot_scraper_${suffix}`,
        'x-afterdark-human-pass': passChallenge.body.humanPassToken
      }
    });
    assert.equal(unlockedRes.status, 200);
    assert.ok(unlockedRes.body.insight?.primaryBrand);
  });

  it('8. In-Built Invisible Free Behavioral & Ad-History AI Engine ranks brands from user activity with zero external keys', () => {
    // Record user interactions with Nykaa & Tira (beauty category + coupon copy + checkout click)
    recordUserAdInteraction({
      brandId: 'nykaa',
      category: 'beauty',
      action: 'coupon_copy'
    });
    recordUserAdInteraction({
      brandId: 'nykaa',
      category: 'beauty',
      action: 'checkout_click',
      query: 'luxury perfume gift set'
    });
    recordUserAdInteraction({
      brandId: 'zomato',
      category: 'food',
      action: 'dismiss'
    });

    const profile = getUserAdBehaviorProfile();
    assert.ok(profile.brandScores.nykaa >= 14);
    assert.ok(profile.dismissedBrandIds.includes('zomato'));

    const topBrands = getBehaviorRankedBrands(5);
    assert.equal(topBrands[0].id, 'nykaa');

    // Local chat context analyzer uses behavioral affinity when chat has no explicit brand keyword
    const localInsight = analyzeChatContextLocally([], '', 'creator');
    assert.equal(localInsight.primaryBrand.id, 'nykaa');
  });

  it('9. Validates Cross-Device 6-Digit OTP reliably across direct OTP entry and stale URL tabs without merging chats', async () => {
    // First revoke User B's previous invite from Test 6 (Strict Single-Partner Rule)
    const revokeResB = await invokeApi('POST', '/api/invites/revoke', {
      headers: { authorization: `Bearer ${userBToken}` }
    });
    assert.equal(revokeResB.status, 200);

    // User B generates their own Couple Invite & 6-Digit OTP on Device 1
    const inviteResB = await invokeApi('POST', '/api/invites', {
      body: {
        recipientHint: 'Meera',
        creatorCustomName: 'DummyUserB',
        partnerCustomName: 'Meera',
        deviceId: `creator_dev_b_${suffix}`
      },
      headers: {
        authorization: `Bearer ${userBToken}`,
        'x-device-id': `creator_dev_b_${suffix}`
      }
    });
    assert.equal(inviteResB.status, 201);
    const otpB = inviteResB.body.verificationCode;
    const tokenB = inviteResB.body.inviteToken;
    assert.equal(otpB.length, 6);

    // Partner on Device 2 enters User B's 6-digit OTP even when their browser tab had an older/stale URL token
    const approveResB = await invokeApi('POST', '/api/guest/invites/stale_old_token_from_yesterday/approve', {
      body: {
        verificationCode: otpB,
        guestDisplayName: 'Meera',
        deviceId: `guest_dev_b_${suffix}`
      },
      headers: {
        'x-device-id': `guest_dev_b_${suffix}`,
        'x-forwarded-for': '203.0.113.88'
      }
    });
    assert.equal(approveResB.status, 200);
    assert.equal(approveResB.body.paired, true);
    assert.equal(approveResB.body.connection.inviteToken, tokenB);

    // User B polls /api/connections and sees ONLY their own connection with Meera (never User A's chat)
    const connListB = await invokeApi(
      'GET',
      `/api/connections?inviteToken=${encodeURIComponent(tokenB)}&otp=${encodeURIComponent(otpB)}`,
      {
        headers: { authorization: `Bearer ${userBToken}` }
      }
    );
    assert.equal(connListB.status, 200);
    assert.equal(connListB.body.connections.length, 1);
    assert.equal(connListB.body.connections[0].peerDisplayName, 'Meera');
  });

  it('10. Rejects missing or forged Firebase ID tokens on POST /api/auth/google with 401 (prevents anyone logging into anyone)', async () => {
    const missingTokenRes = await invokeApi('POST', '/api/auth/google', {
      body: {
        email: userAEmail,
        displayName: 'Imposter'
      }
    });
    assert.equal(missingTokenRes.status, 401);

    // Forged unsigned/tampered JWT pretending to be userAEmail
    const fakeHeader = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'fake_kid' })).toString('base64url');
    const fakePayload = Buffer.from(
      JSON.stringify({
        aud: 'banded-field-nbcxw',
        iss: 'https://securetoken.google.com/banded-field-nbcxw',
        sub: 'attacker_uid',
        email: userAEmail,
        email_verified: true,
        exp: Math.floor(Date.now() / 1000) + 3600,
        iat: Math.floor(Date.now() / 1000)
      })
    ).toString('base64url');
    const forgedJwt = `${fakeHeader}.${fakePayload}.forged_signature_bytes`;

    const forgedRes = await invokeApi('POST', '/api/auth/google', {
      body: { idToken: forgedJwt, email: userAEmail }
    });
    assert.equal(forgedRes.status, 401);
  });

  it('11. Relays Zero-Knowledge AD_E2EE_V2 ciphertext verbatim between Creator and Guest and exchanges ECDH P-256 public keys', async () => {
    const { generateEcdhKeyPair, encryptChatMessage, decryptChatMessage } = await import('./e2ee-crypto.js');
    const creatorKp = await generateEcdhKeyPair();
    const guestKp = await generateEcdhKeyPair();

    // Creator publishes ECDH public key
    const creatorKeyRes = await invokeApi('POST', `/api/connections/${connectionIdA}/keys`, {
      body: { publicKeyJwk: creatorKp.publicKeyJwk },
      headers: {
        authorization: `Bearer ${userAToken}`,
        'x-device-id': `creator_dev_a_${suffix}`
      }
    });
    assert.equal(creatorKeyRes.status, 200);
    assert.deepEqual(creatorKeyRes.body.creatorPublicKeyJwk, creatorKp.publicKeyJwk);

    // Guest publishes ECDH public key and receives Creator public key
    const guestKeyRes = await invokeApi('POST', `/api/guest/connections/${connectionIdA}/keys`, {
      body: { publicKeyJwk: guestKp.publicKeyJwk },
      headers: {
        authorization: `Bearer ${guestTokenA}`,
        'x-device-id': `partner_dev_1_${suffix}`
      }
    });
    assert.equal(guestKeyRes.status, 200);
    assert.deepEqual(guestKeyRes.body.creatorPublicKeyJwk, creatorKp.publicKeyJwk);
    assert.deepEqual(guestKeyRes.body.guestPublicKeyJwk, guestKp.publicKeyJwk);

    const channelId = guestKeyRes.body.channelId;
    const secretText = 'True zero-knowledge delivery from Guest to Creator!';
    const ciphertext = await encryptChatMessage(secretText, {
      verificationCode: otpA,
      channelId,
      senderRole: 'guest',
      myPrivateKeyJwk: guestKp.privateKeyJwk,
      peerPublicKeyJwk: creatorKp.publicKeyJwk
    });

    // Guest posts ciphertext to server
    const sendRes = await invokeApi('POST', `/api/guest/connections/${connectionIdA}/messages`, {
      body: {
        body: ciphertext,
        text: ciphertext,
        e2ee: true,
        e2eeAlg: 'ECDH-P256-HKDF-SHA256-AES-256-GCM'
      },
      headers: {
        authorization: `Bearer ${guestTokenA}`,
        'x-device-id': `partner_dev_1_${suffix}`
      }
    });
    assert.equal(sendRes.status, 201);
    // Server must relay ciphertext verbatim (never decrypt or expose plaintext)
    assert.equal(sendRes.body.message.body, ciphertext);

    // Creator fetches messages and decrypts locally using Creator private key + Guest public key
    const creatorMsgs = await invokeApi('GET', `/api/connections/${connectionIdA}/messages`, {
      headers: {
        authorization: `Bearer ${userAToken}`,
        'x-device-id': `creator_dev_a_${suffix}`
      }
    });
    assert.equal(creatorMsgs.status, 200);
    const relayed = creatorMsgs.body.messages.find((m) => m.body === ciphertext);
    assert.ok(relayed, 'Creator must receive Guest zero-knowledge ciphertext');

    const decrypted = await decryptChatMessage(relayed.body, {
      verificationCode: otpA,
      channelId,
      senderRole: 'guest',
      myPrivateKeyJwk: creatorKp.privateKeyJwk,
      peerPublicKeyJwk: guestKp.publicKeyJwk
    });
    assert.equal(decrypted.verified, true);
    assert.equal(decrypted.plaintext, secretText);
  });

  it('12. Revoking an invite permanently wipes chat, returns HTTP 410 Gone to Guest, and prevents cold-start rehydration', async () => {
    // Creator revokes the room
    const revokeRes = await invokeApi('POST', '/api/invites/revoke', {
      body: {
        inviteToken: inviteTokenA,
        connectionId: connectionIdA
      },
      headers: {
        authorization: `Bearer ${userAToken}`,
        'x-device-id': `creator_dev_a_${suffix}`
      }
    });
    assert.equal(revokeRes.status, 200);
    assert.equal(revokeRes.body.revoked, true);

    // Creator remains signed in (/api/me succeeds) and sees 0 active connections
    const meAfter = await invokeApi('GET', '/api/me', {
      headers: { authorization: `Bearer ${userAToken}` }
    });
    assert.equal(meAfter.status, 200);
    assert.equal(meAfter.body.user.id, userAId);

    const connAfter = await invokeApi(
      'GET',
      `/api/connections?inviteToken=${encodeURIComponent(inviteTokenA)}&otp=${encodeURIComponent(otpA)}&connId=${encodeURIComponent(connectionIdA)}`,
      {
        headers: { authorization: `Bearer ${userAToken}` }
      }
    );
    assert.equal(connAfter.status, 200);
    assert.deepEqual(connAfter.body.connections, []);

    // Guest trying to fetch /guest/me or messages receives HTTP 410 Gone with revoked: true
    const guestMeAfter = await invokeApi('GET', '/api/guest/me', {
      headers: {
        authorization: `Bearer ${guestTokenA}`,
        'x-device-id': `partner_dev_1_${suffix}`
      }
    });
    assert.equal(guestMeAfter.status, 410);
    assert.equal(guestMeAfter.body.revoked, true);

    const guestMsgsAfter = await invokeApi('GET', `/api/guest/connections/${connectionIdA}/messages`, {
      headers: {
        authorization: `Bearer ${guestTokenA}`,
        'x-device-id': `partner_dev_1_${suffix}`
      }
    });
    assert.equal(guestMsgsAfter.status, 410);
    assert.equal(guestMsgsAfter.body.revoked, true);

    // Guest trying to re-approve the revoked OTP/invite is permanently blocked with 410
    const reapproveAfter = await invokeApi('POST', `/api/guest/invites/${inviteTokenA}/approve`, {
      body: {
        verificationCode: otpA,
        guestDisplayName: 'Ananya',
        deviceId: `partner_dev_1_${suffix}`
      },
      headers: {
        'x-device-id': `partner_dev_1_${suffix}`,
        'x-forwarded-for': '203.0.113.10'
      }
    });
    assert.equal(reapproveAfter.status, 410);
  });

  it('13. Non-revoked guest with signed ad_g2 token survives serverless cold-start without false revoked 410, and supports memes + reactions', async () => {
    const { getLocalDatabase } = await import('../api/local-db.js');
    const { parseFormattedSegments, applyFormatToken, sanitizeMemePayload } = await import('./chat-format-utils.js');

    // Pure formatting & meme logic assertions
    const segments = parseFormattedSegments('Hey *bold* _italic_ ~nah~ ||secret||');
    assert.deepEqual(
      segments.map((s) => `${s.type}:${s.value}`),
      ['text:Hey ', 'bold:bold', 'text: ', 'italic:italic', 'text: ', 'strike:nah', 'text: ', 'whisper:secret']
    );
    const wrapped = applyFormatToken('hello world', 'whisper', 6, 11);
    assert.equal(wrapped.text, 'hello ||world||');
    const sanitizedMeme = sanitizeMemePayload({
      id: 'chai_date',
      title: 'Chai & Gossip',
      topText: 'NOT ASKING FOR MUCH',
      bottomText: 'JUST 11 PM CHAI',
      palette: 'gold'
    });
    assert.equal(sanitizedMeme.palette, 'gold');

    // Create a brand new non-revoked room for User A
    const inv2 = await invokeApi('POST', '/api/invites', {
      body: {
        creatorCustomName: 'Aarav',
        partnerCustomName: 'Meera',
        recipientHint: 'Meera',
        deviceId: `creator_dev_a_${suffix}`
      },
      headers: {
        authorization: `Bearer ${userAToken}`,
        'x-device-id': `creator_dev_a_${suffix}`
      }
    });
    assert.equal(inv2.status, 201);

    const approve2 = await invokeApi('POST', `/api/guest/invites/${inv2.body.inviteToken}/approve`, {
      body: {
        otpCode: inv2.body.verificationCode,
        guestDisplayName: 'Meera',
        ageConfirmed: true,
        deviceId: `partner_dev_2_${suffix}`
      },
      headers: {
        'x-device-id': `partner_dev_2_${suffix}`,
        'x-forwarded-for': '203.0.113.22'
      }
    });
    assert.equal(approve2.status, 200);
    const conn2Id = approve2.body.connection.id;
    const guest2Token = approve2.body.guestSessionToken;

    // Guest drops a meme and Creator reacts to it
    const memePost = await invokeApi('POST', `/api/guest/connections/${conn2Id}/messages`, {
      body: {
        body: 'Sent a meme: Chai & Gossip',
        memeMeta: sanitizedMeme
      },
      headers: {
        authorization: `Bearer ${guest2Token}`,
        'x-device-id': `partner_dev_2_${suffix}`
      }
    });
    assert.equal(memePost.status, 201);
    assert.equal(memePost.body.message.memeMeta.id, 'chai_date');

    const reactRes = await invokeApi('POST', `/api/connections/${conn2Id}/messages/${memePost.body.message.id}/react`, {
      body: { emoji: '❤️' },
      headers: {
        authorization: `Bearer ${userAToken}`,
        'x-device-id': `creator_dev_a_${suffix}`
      }
    });
    assert.equal(reactRes.status, 200);
    assert.equal(reactRes.body.reactions.creator, '❤️');

    // Simulate serverless cold-start (remove in-memory guest_sessions & connections doc, WITHOUT revoking!)
    const db = await getLocalDatabase();
    await db.collection('guest_sessions').deleteMany({ inviteToken: inv2.body.inviteToken });
    await db.collection('connections').deleteMany({ inviteToken: inv2.body.inviteToken });

    // Guest calling /api/guest/me MUST succeed (HTTP 200) and NOT falsely claim "QR Code & Link Revoked"!
    const coldMe = await invokeApi('GET', '/api/guest/me', {
      headers: {
        authorization: `Bearer ${guest2Token}`,
        'x-device-id': `partner_dev_2_${suffix}`
      }
    });
    assert.equal(coldMe.status, 200);
    assert.equal(coldMe.body.connection.guestDisplayName, 'Meera');
    assert.equal(coldMe.body.connection.creatorDisplayName, 'Aarav');
  });
});

describe('Priority 1-4 Invitation, OTP, Cold-Start, Isolation & Fail-Secure Suite', () => {
  const sfx = `${Date.now().toString(36)}_p4`;
  let creator1Token = '';
  let creator1Id = '';
  let creator2Token = '';
  let activeInviteToken = '';
  let activeOtp = '';
  let activeChannelId = '';
  let activeConnId = '';
  let activeGuestToken = '';
  let room2ConnId = '';
  let room2GuestToken = '';

  it('T1. New invitation creation persists consistent inviteToken, tokenHash, codeHash, verificationCode, and channelId', async () => {
    const { getLocalDatabase } = await import('../api/local-db.js');
    const signup = await invokeApi('POST', '/api/auth/signup', {
      body: {
        email: `p4_creator1_${sfx}@afterdark.app`,
        password: 'StrongPassword!2026',
        displayName: 'Kabir',
        ageConfirmed: true
      },
      headers: { 'x-device-id': `p4_c1_dev_${sfx}` }
    });
    assert.equal(signup.status, 201);
    creator1Token = signup.body.sessionToken;
    creator1Id = signup.body.user.id;

    const inv = await invokeApi('POST', '/api/invites', {
      body: {
        creatorCustomName: 'Kabir',
        partnerCustomName: 'Tara',
        recipientHint: 'Tara',
        deviceId: `p4_c1_dev_${sfx}`
      },
      headers: {
        authorization: `Bearer ${creator1Token}`,
        'x-device-id': `p4_c1_dev_${sfx}`
      }
    });
    assert.equal(inv.status, 201);
    activeInviteToken = inv.body.inviteToken;
    activeOtp = inv.body.verificationCode;
    activeChannelId = inv.body.channelId;
    assert.equal(activeOtp.length, 6);
    assert.ok(activeChannelId.startsWith('chan_'));

    const db = await getLocalDatabase();
    const doc = await db.collection('invites').findOne({ inviteToken: activeInviteToken });
    assert.ok(doc, 'Invite must be stored in persistent DB');
    assert.equal(String(doc.creatorId), creator1Id);
    assert.equal(doc.verificationCode, activeOtp);
    assert.equal(doc.channelId, activeChannelId);
    assert.ok(doc.tokenHash && doc.tokenHash.length === 64, 'tokenHash must be SHA-256 hex');
    assert.ok(doc.codeHash && doc.codeHash.length === 64, 'codeHash must be SHA-256 hex');
    assert.equal(doc.connectionId, null);
    assert.equal(doc.status, 'pending');
  });

  it('T2. Valid guest invitation lookup succeeds with 200 (never revoked) and unknown token returns 404 (not revoked)', async () => {
    const validLookup = await invokeApi('GET', `/api/guest/invites/${activeInviteToken}`, {
      headers: {
        'x-device-id': `p4_g1_dev_${sfx}`,
        'x-forwarded-for': '198.51.100.11'
      }
    });
    assert.equal(validLookup.status, 200);
    assert.equal(validLookup.body.invite.status, 'pending');
    assert.equal(validLookup.body.invite.inviteToken, activeInviteToken);
    assert.equal(validLookup.body.invite.channelId, activeChannelId);
    assert.equal(validLookup.body.invite.sameDeviceOrIpBlocked, false);
    assert.notEqual(validLookup.body.revoked, true);

    const unknownLookup = await invokeApi('GET', `/api/invites/inv_does_not_exist_${sfx}`, {
      headers: {
        'x-device-id': `p4_g1_dev_${sfx}`,
        'x-forwarded-for': '198.51.100.11'
      }
    });
    assert.equal(unknownLookup.status, 404);
    assert.equal(unknownLookup.body.revoked, false);
  });

  it('T4. Incorrect OTP is rejected with 401 on known invite AND on direct/unknown token without fabricating invites', async () => {
    const { getLocalDatabase } = await import('../api/local-db.js');
    const wrongOtp = activeOtp === '111111' ? '222222' : '111111';

    const wrongOnToken = await invokeApi('POST', '/api/guest/verify-otp', {
      body: {
        inviteToken: activeInviteToken,
        verificationCode: wrongOtp,
        guestDisplayName: 'Tara',
        deviceId: `p4_wrong_dev_${sfx}`
      },
      headers: {
        'x-device-id': `p4_wrong_dev_${sfx}`,
        'x-forwarded-for': '198.51.100.12'
      }
    });
    assert.equal(wrongOnToken.status, 401);

    const wrongDirect = await invokeApi('POST', '/api/guest/verify-otp', {
      body: {
        inviteToken: 'otp-direct',
        verificationCode: '999999',
        guestDisplayName: 'Stranger',
        deviceId: `p4_stranger_dev_${sfx}`
      },
      headers: {
        'x-device-id': `p4_stranger_dev_${sfx}`,
        'x-forwarded-for': '198.51.100.13'
      }
    });
    assert.equal(wrongDirect.status, 401);

    const db = await getLocalDatabase();
    const fabricated = await db.collection('invites').findOne({ verificationCode: '999999' });
    assert.equal(fabricated, null, 'Must never fabricate an invite for an unknown OTP');
  });

  it('T3, T6 & T9. Active invitation survives server cold start, accepts correct OTP, and pairs Creator & Guest across two devices', async () => {
    const { resetDatabaseCacheForTests, getLocalDatabase } = await import('../api/local-db.js');

    // Simulate a server cold start BEFORE guest verifies OTP
    resetDatabaseCacheForTests();

    const lookupAfterColdStart = await invokeApi('GET', `/api/invites/${activeInviteToken}`, {
      headers: {
        'x-device-id': `p4_g1_dev_${sfx}`,
        'x-forwarded-for': '198.51.100.11'
      }
    });
    assert.equal(lookupAfterColdStart.status, 200);
    assert.equal(lookupAfterColdStart.body.invite.status, 'pending');

    // Correct OTP accepted on separate Guest device
    const verifyRes = await invokeApi('POST', '/api/guest/verify-otp', {
      body: {
        inviteToken: activeInviteToken,
        verificationCode: activeOtp,
        guestDisplayName: 'Tara',
        deviceId: `p4_g1_dev_${sfx}`,
        ageConfirmed: true
      },
      headers: {
        'x-device-id': `p4_g1_dev_${sfx}`,
        'x-forwarded-for': '198.51.100.11'
      }
    });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.body.paired, true);
    assert.ok(verifyRes.body.guestSessionToken.startsWith('ad_g2.'));
    activeGuestToken = verifyRes.body.guestSessionToken;
    activeConnId = verifyRes.body.connection.id;
    assert.equal(verifyRes.body.connection.channelId, activeChannelId);

    // Verify invite, connection, and guest_session records are linked consistently
    const db = await getLocalDatabase();
    const invDoc = await db.collection('invites').findOne({ inviteToken: activeInviteToken });
    const connDoc = await db.collection('connections').findOne({ inviteToken: activeInviteToken });
    const gsDoc = await db.collection('guest_sessions').findOne({ inviteToken: activeInviteToken });
    assert.equal(invDoc.status, 'active');
    assert.equal(String(invDoc.connectionId), activeConnId);
    assert.equal(String(connDoc._id), activeConnId);
    assert.equal(connDoc.inviteToken, activeInviteToken);
    assert.equal(connDoc.tokenHash, invDoc.tokenHash);
    assert.equal(connDoc.codeHash, invDoc.codeHash);
    assert.equal(connDoc.channelId, activeChannelId);
    assert.equal(String(gsDoc.connectionId), activeConnId);
    assert.equal(String(gsDoc.creatorId), creator1Id);

    // Bidirectional messaging across Creator device and Guest device
    const cSend = await invokeApi('POST', `/api/connections/${activeConnId}/messages`, {
      body: { body: 'Hello Tara from Device 1' },
      headers: {
        authorization: `Bearer ${creator1Token}`,
        'x-device-id': `p4_c1_dev_${sfx}`
      }
    });
    assert.equal(cSend.status, 201);

    const gSend = await invokeApi('POST', `/api/guest/connections/${activeConnId}/messages`, {
      body: { body: 'Hey Kabir from Device 2' },
      headers: {
        authorization: `Bearer ${activeGuestToken}`,
        'x-device-id': `p4_g1_dev_${sfx}`
      }
    });
    assert.equal(gSend.status, 201);

    const cRead = await invokeApi('GET', `/api/connections/${activeConnId}/messages`, {
      headers: {
        authorization: `Bearer ${creator1Token}`,
        'x-device-id': `p4_c1_dev_${sfx}`
      }
    });
    assert.equal(cRead.status, 200);
    assert.ok(cRead.body.messages.some((m) => m.body === 'Hey Kabir from Device 2'));

    const gRead = await invokeApi('GET', `/api/guest/connections/${activeConnId}/messages`, {
      headers: {
        authorization: `Bearer ${activeGuestToken}`,
        'x-device-id': `p4_g1_dev_${sfx}`
      }
    });
    assert.equal(gRead.status, 200);
    assert.ok(gRead.body.messages.some((m) => m.body === 'Hello Tara from Device 1'));
  });

  it('T8. Guest session persists across server cold starts and missing/bad guest token returns 401 without "revoked" wording', async () => {
    const { resetDatabaseCacheForTests } = await import('../api/local-db.js');
    resetDatabaseCacheForTests();

    const meRes = await invokeApi('GET', '/api/guest/me', {
      headers: {
        authorization: `Bearer ${activeGuestToken}`,
        'x-device-id': `p4_g1_dev_${sfx}`
      }
    });
    assert.equal(meRes.status, 200);
    assert.equal(meRes.body.connection.id, activeConnId);
    assert.equal(meRes.body.connection.guestDisplayName, 'Tara');

    const badGuestRes = await invokeApi('GET', '/api/guest/me', {
      headers: {
        authorization: 'Bearer ad_g2.invalid.signature',
        'x-device-id': `p4_g1_dev_${sfx}`
      }
    });
    assert.equal(badGuestRes.status, 401);
    assert.equal(badGuestRes.body.revoked, false);
    assert.doesNotMatch(String(badGuestRes.body.error || ''), /revoked/i);
  });

  it('T10. Strict room isolation blocks cross-room message, photo, date, and key access between Room 1 and Room 2', async () => {
    const signup2 = await invokeApi('POST', '/api/auth/signup', {
      body: {
        email: `p4_creator2_${sfx}@afterdark.app`,
        password: 'StrongPassword!2026',
        displayName: 'Rohan',
        ageConfirmed: true
      },
      headers: { 'x-device-id': `p4_c2_dev_${sfx}` }
    });
    assert.equal(signup2.status, 201);
    creator2Token = signup2.body.sessionToken;

    const inv2 = await invokeApi('POST', '/api/invites', {
      body: {
        creatorCustomName: 'Rohan',
        partnerCustomName: 'Sana',
        deviceId: `p4_c2_dev_${sfx}`
      },
      headers: {
        authorization: `Bearer ${creator2Token}`,
        'x-device-id': `p4_c2_dev_${sfx}`
      }
    });
    assert.equal(inv2.status, 201);

    const approve2 = await invokeApi('POST', '/api/guest/verify-otp', {
      body: {
        inviteToken: inv2.body.inviteToken,
        verificationCode: inv2.body.verificationCode,
        guestDisplayName: 'Sana',
        deviceId: `p4_g2_dev_${sfx}`
      },
      headers: {
        'x-device-id': `p4_g2_dev_${sfx}`,
        'x-forwarded-for': '198.51.100.22'
      }
    });
    assert.equal(approve2.status, 200);
    room2ConnId = approve2.body.connection.id;
    room2GuestToken = approve2.body.guestSessionToken;
    assert.notEqual(room2ConnId, activeConnId);

    // Room 2 Creator cannot read or post into Room 1
    const c2ReadR1 = await invokeApi('GET', `/api/connections/${activeConnId}/messages`, {
      headers: { authorization: `Bearer ${creator2Token}`, 'x-device-id': `p4_c2_dev_${sfx}` }
    });
    assert.equal(c2ReadR1.status, 403);

    const c2PostR1 = await invokeApi('POST', `/api/connections/${activeConnId}/messages`, {
      body: { body: 'Cross-room injection attempt' },
      headers: { authorization: `Bearer ${creator2Token}`, 'x-device-id': `p4_c2_dev_${sfx}` }
    });
    assert.equal(c2PostR1.status, 403);

    // Room 2 Guest cannot read or post into Room 1
    const g2ReadR1 = await invokeApi('GET', `/api/guest/connections/${activeConnId}/messages`, {
      headers: { authorization: `Bearer ${room2GuestToken}`, 'x-device-id': `p4_g2_dev_${sfx}` }
    });
    assert.equal(g2ReadR1.status, 403);

    const g2PostR1 = await invokeApi('POST', `/api/guest/connections/${activeConnId}/messages`, {
      body: { body: 'Cross-room guest injection attempt' },
      headers: { authorization: `Bearer ${room2GuestToken}`, 'x-device-id': `p4_g2_dev_${sfx}` }
    });
    assert.equal(g2PostR1.status, 403);
  });

  it('T5. Expired OTP & invitation link are rejected with 410 expired (NOT falsely marked revoked)', async () => {
    const { getLocalDatabase } = await import('../api/local-db.js');

    // Create a 3rd creator with an invitation and expire it in DB
    const signup3 = await invokeApi('POST', '/api/auth/signup', {
      body: {
        email: `p4_creator3_${sfx}@afterdark.app`,
        password: 'StrongPassword!2026',
        displayName: 'Vikram',
        ageConfirmed: true
      },
      headers: { 'x-device-id': `p4_c3_dev_${sfx}` }
    });
    assert.equal(signup3.status, 201);

    const inv3 = await invokeApi('POST', '/api/invites', {
      body: {
        creatorCustomName: 'Vikram',
        partnerCustomName: 'Nisha',
        deviceId: `p4_c3_dev_${sfx}`
      },
      headers: {
        authorization: `Bearer ${signup3.body.sessionToken}`,
        'x-device-id': `p4_c3_dev_${sfx}`
      }
    });
    assert.equal(inv3.status, 201);

    // Expire the invitation in persistent storage
    const db = await getLocalDatabase();
    await db.collection('invites').updateOne(
      { inviteToken: inv3.body.inviteToken },
      { $set: { expiresAt: new Date(Date.now() - 60_000).toISOString() } }
    );

    const expiredLookup = await invokeApi('GET', `/api/invites/${inv3.body.inviteToken}`, {
      headers: { 'x-device-id': `p4_g3_dev_${sfx}`, 'x-forwarded-for': '198.51.100.33' }
    });
    assert.equal(expiredLookup.status, 410);
    assert.equal(expiredLookup.body.expired, true);
    assert.equal(expiredLookup.body.revoked, false);

    const expiredVerify = await invokeApi('POST', '/api/guest/verify-otp', {
      body: {
        inviteToken: inv3.body.inviteToken,
        verificationCode: inv3.body.verificationCode,
        guestDisplayName: 'Nisha',
        deviceId: `p4_g3_dev_${sfx}`
      },
      headers: { 'x-device-id': `p4_g3_dev_${sfx}`, 'x-forwarded-for': '198.51.100.33' }
    });
    assert.equal(expiredVerify.status, 410);
    assert.equal(expiredVerify.body.expired, true);
    assert.equal(expiredVerify.body.revoked, false);
  });

  it('T7. Revoked invitation writes tokenHash tombstones, rejects lookup/OTP/sync resurrection, and tells creator to purge stale localStorage', async () => {
    const { getLocalDatabase } = await import('../api/local-db.js');

    const revokeRes = await invokeApi('POST', '/api/invites/revoke', {
      body: { inviteToken: activeInviteToken, connectionId: activeConnId },
      headers: {
        authorization: `Bearer ${creator1Token}`,
        'x-device-id': `p4_c1_dev_${sfx}`
      }
    });
    assert.equal(revokeRes.status, 200);
    assert.equal(revokeRes.body.revoked, true);

    const db = await getLocalDatabase();
    const invDoc = await db.collection('invites').findOne({ inviteToken: activeInviteToken });
    const tombByHash = await db.collection('revoked_rooms').findOne({ tokenHash: invDoc.tokenHash });
    assert.ok(tombByHash, 'revoked_rooms must include tokenHash tombstone');

    // Stale creator localStorage querying /api/invites/current?inviteToken=<revoked> gets { invite: null, revoked: true }
    const currentCheck = await invokeApi(
      'GET',
      `/api/invites/current?inviteToken=${encodeURIComponent(activeInviteToken)}`,
      { headers: { authorization: `Bearer ${creator1Token}` } }
    );
    assert.equal(currentCheck.status, 200);
    assert.equal(currentCheck.body.invite, null);
    assert.equal(currentCheck.body.revoked, true);

    // Attempting to resurrect revoked invite via /api/invites/sync is blocked with 410
    const syncAttempt = await invokeApi('POST', '/api/invites/sync', {
      body: { inviteToken: activeInviteToken, verificationCode: activeOtp },
      headers: { authorization: `Bearer ${creator1Token}` }
    });
    assert.equal(syncAttempt.status, 410);
    assert.equal(syncAttempt.body.revoked, true);

    // Guest lookup & OTP verify & /guest/me all return 410 revoked: true
    const revLookup = await invokeApi('GET', `/api/guest/invites/${activeInviteToken}`, {
      headers: { 'x-device-id': `p4_g1_dev_${sfx}`, 'x-forwarded-for': '198.51.100.11' }
    });
    assert.equal(revLookup.status, 410);
    assert.equal(revLookup.body.revoked, true);

    const revGuestMe = await invokeApi('GET', '/api/guest/me', {
      headers: {
        authorization: `Bearer ${activeGuestToken}`,
        'x-device-id': `p4_g1_dev_${sfx}`
      }
    });
    assert.equal(revGuestMe.status, 410);
    assert.equal(revGuestMe.body.revoked, true);
  });

  it('T11. Production fail-secure guards return HTTP 503 when AFTERDARK_SESSION_SECRET or MONGODB_URI is missing', async () => {
    const { resetDatabaseCacheForTests } = await import('../api/local-db.js');
    const prevVercel = process.env.VERCEL;
    const prevSecret = process.env.AFTERDARK_SESSION_SECRET;
    const prevMongo = process.env.MONGODB_URI;

    try {
      process.env.VERCEL = '1';
      delete process.env.AFTERDARK_SESSION_SECRET;
      delete process.env.MONGODB_URI;
      resetDatabaseCacheForTests();

      // 1. Missing AFTERDARK_SESSION_SECRET in Vercel production must fail securely with 503
      const missingSecretRes = await invokeApi('GET', '/api/me', {
        headers: { authorization: 'Bearer ad_s2.fake.sig' }
      });
      assert.equal(missingSecretRes.status, 503);
      assert.equal(missingSecretRes.body.code, 'MISSING_SESSION_SECRET');

      // 2. Short weak AFTERDARK_SESSION_SECRET (< 32 chars) must fail with 503
      process.env.AFTERDARK_SESSION_SECRET = 'too_short_secret';
      const weakSecretRes = await invokeApi('GET', '/api/me', {
        headers: { authorization: 'Bearer ad_s2.fake.sig' }
      });
      assert.equal(weakSecretRes.status, 503);
      assert.equal(weakSecretRes.body.code, 'WEAK_SESSION_SECRET');

      // 3. Strong secret set, but missing MONGODB_URI in Vercel serverless must fail securely with 503 (never fall back to /tmp)
      process.env.AFTERDARK_SESSION_SECRET = 'a_valid_production_secret_with_more_than_32_characters_0123456789';
      resetDatabaseCacheForTests();
      const missingMongoRes = await invokeApi('GET', `/api/invites/${activeInviteToken}`);
      assert.equal(missingMongoRes.status, 503);
      assert.equal(missingMongoRes.body.code, 'MONGODB_REQUIRED');
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
      if (prevSecret === undefined) delete process.env.AFTERDARK_SESSION_SECRET;
      else process.env.AFTERDARK_SESSION_SECRET = prevSecret;
      if (prevMongo === undefined) delete process.env.MONGODB_URI;
      else process.env.MONGODB_URI = prevMongo;
      resetDatabaseCacheForTests();
    }
  });
});




