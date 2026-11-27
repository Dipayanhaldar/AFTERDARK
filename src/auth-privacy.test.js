import test from 'node:test';
import assert from 'node:assert/strict';
import {
  maskEmailAddress,
  normalizeGoogleGroupEmail,
  derivePrivateGroupHandle,
  buildPrivacySafeUserView,
  isAllowedByGoogleGroupPolicy,
  resolveAuthBridgeOrigin
} from './auth-privacy.js';

test('maskEmailAddress thoroughly hides personal email local-part and domain', () => {
  const masked = maskEmailAddress('connect.dipayanhaldar@gmail.com');
  assert.equal(masked, 'co***ar@g***l.com');
  assert.equal(masked.includes('dipayan'), false);
  assert.equal(masked.includes('connect.'), false);

  assert.equal(maskEmailAddress('ab@yahoo.co.in'), 'a***@y***o.co.in');
  assert.equal(maskEmailAddress('invalid'), 'shielded@afterdark.group');
});

test('normalizeGoogleGroupEmail and derivePrivateGroupHandle produce safe Google Group aliases', () => {
  assert.equal(normalizeGoogleGroupEmail('  Couples-Club@GoogleGroups.com '), 'couples-club@googlegroups.com');
  assert.equal(normalizeGoogleGroupEmail('not an email'), '');

  assert.equal(
    derivePrivateGroupHandle('uid_123', 'my-private-circle@googlegroups.com'),
    'my-private-circle@googlegroups.com'
  );
  const autoHandle = derivePrivateGroupHandle('uid_123456', '');
  assert.match(autoHandle, /^ad-shield-[a-z0-9]{6}@googlegroups\.com$/);
});

test('buildPrivacySafeUserView hides raw email when privacyShield is enabled', () => {
  const safeUser = buildPrivacySafeUserView(
    {
      id: 'u1',
      displayName: 'Dipayan',
      email: 'connect.dipayanhaldar@gmail.com'
    },
    { hideEmail: true, groupAlias: 'afterdark-vip@googlegroups.com' }
  );

  assert.equal(safeUser.email, 'co***ar@g***l.com');
  assert.equal(safeUser.maskedEmail, 'co***ar@g***l.com');
  assert.equal(safeUser.groupAlias, 'afterdark-vip@googlegroups.com');
  assert.equal(safeUser.privacyShield, true);
});

test('isAllowedByGoogleGroupPolicy enforces optional group/domain lists cleanly', () => {
  assert.equal(isAllowedByGoogleGroupPolicy('anyone@gmail.com', {}), true);
  assert.equal(
    isAllowedByGoogleGroupPolicy('member@company.com', { allowedDomains: 'company.com' }),
    true
  );
  assert.equal(
    isAllowedByGoogleGroupPolicy('outsider@gmail.com', { allowedDomains: 'company.com' }),
    false
  );
  assert.equal(
    isAllowedByGoogleGroupPolicy('vip@gmail.com', { allowedGroupEmails: 'vip@gmail.com' }),
    true
  );
});

test('resolveAuthBridgeOrigin picks public https origin for APKs and arbitrary published sites', () => {
  assert.equal(
    resolveAuthBridgeOrigin({
      currentOrigin: 'capacitor://localhost',
      apiOrigin: 'https://ais-dev-demo.run.app/api'
    }),
    'https://ais-pre-demo.run.app'
  );

  assert.equal(
    resolveAuthBridgeOrigin({
      currentOrigin: 'https://localhost',
      configuredBridgeOrigin: 'https://custom-host.example.com/'
    }),
    'https://custom-host.example.com'
  );

  assert.equal(
    resolveAuthBridgeOrigin({
      currentOrigin: 'capacitor://localhost'
    }),
    'https://afterdark-social-universe.vercel.app'
  );
});
