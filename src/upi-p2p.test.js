import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  validateUpiVpa,
  validateUpiAmount,
  sanitizeUpiNote,
  resolvePartnerPayeeName,
  buildPeerUpiIntentUri,
  buildAvailableUpiAppOptions,
  createPendingUpiTransferState
} from './upi-p2p.js';

const ROOT_DIR = process.cwd();

test('validateUpiVpa requires manual valid UPI ID with zero merchant fallback', () => {
  assert.equal(validateUpiVpa('').valid, false);
  assert.equal(validateUpiVpa('   ').valid, false);
  assert.equal(validateUpiVpa('invalid-without-at').valid, false);
  assert.equal(validateUpiVpa('has space@upi').valid, false);
  assert.equal(validateUpiVpa('two@@upi').valid, false);
  assert.equal(validateUpiVpa('trailing.@upi').valid, true); // valid local handle chars
  assert.equal(validateUpiVpa('name@bank.').valid, false);

  const ok = validateUpiVpa('  Meera.K@okAxis  ');
  assert.equal(ok.valid, true);
  assert.equal(ok.normalized, 'meera.k@okaxis');
  assert.equal(ok.error, '');
});

test('validateUpiAmount enforces valid positive INR amounts', () => {
  assert.equal(validateUpiAmount('').valid, false);
  assert.equal(validateUpiAmount('0').valid, false);
  assert.equal(validateUpiAmount('-50').valid, false);
  assert.equal(validateUpiAmount('abc').valid, false);
  assert.equal(validateUpiAmount('100001').valid, false);
  assert.equal(validateUpiAmount('12.345').valid, false);

  const intAmount = validateUpiAmount('250');
  assert.equal(intAmount.valid, true);
  assert.equal(intAmount.formatted, '250');

  const decAmount = validateUpiAmount('199.5');
  assert.equal(decAmount.valid, true);
  assert.equal(decAmount.formatted, '199.50');
});

test('buildPeerUpiIntentUri returns empty string when recipient UPI ID or amount is missing/invalid', () => {
  assert.equal(
    buildPeerUpiIntentUri({ recipientVpa: '', recipientName: 'Meera', amount: '250', note: 'Coffee' }),
    ''
  );
  assert.equal(
    buildPeerUpiIntentUri({ recipientVpa: 'bad-vpa', recipientName: 'Meera', amount: '250', note: 'Coffee' }),
    ''
  );
  assert.equal(
    buildPeerUpiIntentUri({ recipientVpa: 'meera@okaxis', recipientName: 'Meera', amount: '0', note: 'Coffee' }),
    ''
  );
});

test('buildPeerUpiIntentUri constructs standard generic NPCI upi://pay intent strictly to partner VPA', () => {
  const uri = buildPeerUpiIntentUri({
    recipientVpa: 'Meera@okaxis',
    recipientName: 'Meera',
    amount: '250',
    note: 'Coffee date treat'
  });

  assert.ok(uri.startsWith('upi://pay?'), `Expected upi://pay URI, got: ${uri}`);
  const params = new URLSearchParams(uri.slice('upi://pay?'.length));
  assert.equal(params.get('pa'), 'meera@okaxis');
  assert.equal(params.get('pn'), 'Meera');
  assert.equal(params.get('am'), '250');
  assert.equal(params.get('cu'), 'INR');
  assert.equal(params.get('tn'), 'Coffee date treat');
  assert.notEqual(params.get('pn').toLowerCase(), 'afterdark');
  assert.ok(!uri.includes('afterdark.merchant'), 'Must never include hardcoded developer VPA');
});

test('resolvePartnerPayeeName never defaults to AFTERDARK and derives from partner handle if blank', () => {
  assert.equal(resolvePartnerPayeeName('AFTERDARK', 'riya@okhdfcbank'), 'riya');
  assert.equal(resolvePartnerPayeeName('', 'arjun.k@upi'), 'arjun.k');
  assert.equal(resolvePartnerPayeeName('Riya Sharma', 'riya@upi'), 'Riya Sharma');
  assert.equal(sanitizeUpiNote(''), 'Personal gift');
});

test('buildAvailableUpiAppOptions offers generic UPI chooser and multiple UPI apps without forcing PhonePe', () => {
  const options = buildAvailableUpiAppOptions({
    recipientVpa: 'partner@okicici',
    recipientName: 'Partner',
    amount: '150',
    note: 'Dinner split'
  });

  assert.ok(options.length >= 4, 'Should provide generic UPI chooser plus multiple UPI apps');
  assert.equal(options[0].isGeneric, true);
  assert.ok(options[0].uri.startsWith('upi://pay?pa=partner%40okicici&'));

  const ids = options.map((o) => o.id);
  assert.ok(ids.includes('generic_upi'));
  assert.ok(ids.includes('gpay'));
  assert.ok(ids.includes('phonepe'));
  assert.ok(ids.includes('paytm'));
  assert.ok(ids.includes('bhim'));

  for (const opt of options) {
    assert.ok(opt.uri.includes('pa=partner%40okicici'), `${opt.id} must route strictly to entered partner VPA`);
    assert.ok(!opt.uri.includes('afterdark.merchant'), `${opt.id} must never reference developer VPA`);
  }
});

test('createPendingUpiTransferState never claims success and never fabricates UTR or receipt IDs', () => {
  const pending = createPendingUpiTransferState({
    recipientVpa: 'partner@okaxis',
    recipientName: 'Partner',
    amount: '300',
    note: 'Movie tickets',
    appLabel: 'System UPI App Chooser'
  });

  assert.equal(pending.status, 'pending');
  assert.equal(pending.verificationAvailable, false);
  assert.equal(pending.recipientVpa, 'partner@okaxis');
  assert.equal(pending.amount, '300');
  assert.equal('utr' in pending, false, 'Must never fabricate UTR');
  assert.equal('orderId' in pending, false, 'Must never fabricate Order ID');
  assert.equal('transactionId' in pending, false, 'Must never fabricate Transaction ID');
  assert.equal('verified' in pending, false, 'Must never mark payment verified');
  assert.match(pending.statusTitle, /pending/i);
  assert.match(pending.statusMessage, /cannot automatically verify/i);
});

test('src and guest-site commerce catalogs are consistent and free of merchant UPI / simulated checkout code', () => {
  const mainCatalog = fs.readFileSync(path.join(ROOT_DIR, 'src/commerce-catalog.jsx'), 'utf8');
  const guestCatalog = fs.readFileSync(path.join(ROOT_DIR, 'guest-site/src/commerce-catalog.jsx'), 'utf8');
  const mainUpi = fs.readFileSync(path.join(ROOT_DIR, 'src/upi-p2p.js'), 'utf8');
  const guestUpi = fs.readFileSync(path.join(ROOT_DIR, 'guest-site/src/upi-p2p.js'), 'utf8');
  const envExample = fs.readFileSync(path.join(ROOT_DIR, '.env.example'), 'utf8');
  const privacyPolicy = fs.readFileSync(path.join(ROOT_DIR, 'public/privacy-policy.html'), 'utf8');
  const privacyShort = fs.readFileSync(path.join(ROOT_DIR, 'public/privacy.html'), 'utf8');

  assert.equal(mainCatalog, guestCatalog, 'src/commerce-catalog.jsx and guest-site/src/commerce-catalog.jsx must match');
  assert.equal(mainUpi, guestUpi, 'src/upi-p2p.js and guest-site/src/upi-p2p.js must match');

  const forbiddenPatterns = [
    'VITE_MERCHANT_UPI_VPA',
    'afterdark.merchant@ybl',
    'handleInstantPhoneAppCheckout',
    'AFTERDARK Verified Store',
    'indus.reviewer@ybl',
    'Payment Verified &amp; Completed Securely',
    'PhonePe / UPI Gateway'
  ];

  for (const pattern of forbiddenPatterns) {
    assert.ok(!mainCatalog.includes(pattern), `src/commerce-catalog.jsx must not contain "${pattern}"`);
    assert.ok(!guestCatalog.includes(pattern), `guest-site/src/commerce-catalog.jsx must not contain "${pattern}"`);
  }

  assert.ok(!envExample.includes('VITE_MERCHANT_UPI_VPA'), '.env.example must not define VITE_MERCHANT_UPI_VPA');
  assert.match(privacyPolicy, /manually enter/i);
  assert.match(privacyPolicy, /pending/i);
  assert.match(privacyPolicy, /UPI PIN/i);
  assert.match(privacyShort, /manually enter/i);
  assert.match(privacyShort, /pending/i);
  assert.match(privacyShort, /UPI PIN/i);
});
