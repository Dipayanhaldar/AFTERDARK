/**
 * Peer-to-Peer (P2P) UPI Gifting Helpers for AFTERDARK
 *
 * Strictly peer-to-peer between two matched chat partners:
 * - Recipient UPI ID (VPA) must ALWAYS be entered manually by the sender.
 * - No global/env merchant VPA or hardcoded developer fallback is ever used.
 * - Generates standard generic NPCI UPI intents (`upi://pay?...`) plus optional
 *   installed UPI app launchers without forcing any single provider.
 * - Never claims payment succeeded, never fabricates UTRs or receipts, and
 *   never collects UPI PINs, bank credentials, or payment passwords.
 */

const UPI_VPA_REGEX = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z][a-zA-Z0-9.-]{1,63}$/;
const UPI_AMOUNT_REGEX = /^\d+(?:\.\d{1,2})?$/;
const MAX_UPI_AMOUNT_INR = 100000;
const MAX_UPI_NOTE_LENGTH = 50;
const MAX_PAYEE_NAME_LENGTH = 40;

export function validateUpiVpa(rawVpa) {
  const normalized = String(rawVpa || '').trim().toLowerCase();
  if (!normalized) {
    return {
      valid: false,
      normalized: '',
      error: "Enter your partner's UPI ID (for example: name@okaxis, name@ybl, or name@upi)."
    };
  }
  if (/\s/.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'UPI ID cannot contain spaces.'
    };
  }
  if (!UPI_VPA_REGEX.test(normalized) || normalized.endsWith('.') || normalized.includes('..')) {
    return {
      valid: false,
      normalized,
      error: 'Enter a valid UPI ID in the format handle@bank (e.g. partner@okaxis or partner@upi).'
    };
  }
  return {
    valid: true,
    normalized,
    error: ''
  };
}

export function validateUpiAmount(rawAmount) {
  const cleaned = String(rawAmount ?? '').trim();
  if (!cleaned) {
    return {
      valid: false,
      formatted: '',
      numericValue: 0,
      error: 'Enter an amount in INR (₹1 to ₹1,00,000).'
    };
  }
  if (!UPI_AMOUNT_REGEX.test(cleaned)) {
    return {
      valid: false,
      formatted: cleaned,
      numericValue: NaN,
      error: 'Enter a valid positive number with up to 2 decimal places.'
    };
  }
  const numericValue = Number.parseFloat(cleaned);
  if (!Number.isFinite(numericValue) || numericValue < 1) {
    return {
      valid: false,
      formatted: cleaned,
      numericValue,
      error: 'Amount must be at least ₹1.'
    };
  }
  if (numericValue > MAX_UPI_AMOUNT_INR) {
    return {
      valid: false,
      formatted: cleaned,
      numericValue,
      error: 'Amount cannot exceed ₹1,00,000 per UPI transfer.'
    };
  }
  const formatted = Number.isInteger(numericValue)
    ? String(numericValue)
    : numericValue.toFixed(2);
  return {
    valid: true,
    formatted,
    numericValue,
    error: ''
  };
}

export function sanitizeUpiNote(rawNote) {
  const cleaned = String(rawNote || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, MAX_UPI_NOTE_LENGTH);
  return cleaned || 'Personal gift';
}

export function resolvePartnerPayeeName(rawPartnerName, normalizedVpa) {
  const cleaned = String(rawPartnerName || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, MAX_PAYEE_NAME_LENGTH);
  if (cleaned && cleaned.toLowerCase() !== 'afterdark') {
    return cleaned;
  }
  const handle = String(normalizedVpa || '').split('@')[0]?.trim();
  if (handle) {
    return handle.slice(0, MAX_PAYEE_NAME_LENGTH);
  }
  return 'Chat Partner';
}

export function buildPeerUpiQueryString({ recipientVpa, recipientName = '', amount, note = '' }) {
  const vpaCheck = validateUpiVpa(recipientVpa);
  const amountCheck = validateUpiAmount(amount);
  if (!vpaCheck.valid || !amountCheck.valid) {
    return '';
  }
  const payeeName = resolvePartnerPayeeName(recipientName, vpaCheck.normalized);
  const cleanNote = sanitizeUpiNote(note);

  return [
    `pa=${encodeURIComponent(vpaCheck.normalized)}`,
    `pn=${encodeURIComponent(payeeName)}`,
    `am=${encodeURIComponent(amountCheck.formatted)}`,
    'cu=INR',
    `tn=${encodeURIComponent(cleanNote)}`
  ].join('&');
}

export function buildPeerUpiIntentUri({ recipientVpa, recipientName = '', amount, note = '' }) {
  const qs = buildPeerUpiQueryString({ recipientVpa, recipientName, amount, note });
  return qs ? `upi://pay?${qs}` : '';
}

export function buildAvailableUpiAppOptions({ recipientVpa, recipientName = '', amount, note = '' }) {
  const qs = buildPeerUpiQueryString({ recipientVpa, recipientName, amount, note });
  if (!qs) return [];
  return [
    {
      id: 'generic_upi',
      label: 'Open Any Installed UPI App',
      shortLabel: 'Any UPI App',
      uri: `upi://pay?${qs}`,
      isGeneric: true
    },
    {
      id: 'gpay',
      label: 'Google Pay (GPay)',
      shortLabel: 'Google Pay',
      uri: `tez://upi/pay?${qs}`,
      isGeneric: false
    },
    {
      id: 'phonepe',
      label: 'PhonePe',
      shortLabel: 'PhonePe',
      uri: `phonepe://pay?${qs}`,
      isGeneric: false
    },
    {
      id: 'paytm',
      label: 'Paytm',
      shortLabel: 'Paytm',
      uri: `paytmmp://pay?${qs}`,
      isGeneric: false
    },
    {
      id: 'bhim',
      label: 'BHIM / Other UPI App',
      shortLabel: 'BHIM',
      uri: `bhim://pay?${qs}`,
      isGeneric: false
    }
  ];
}

export function createPendingUpiTransferState({
  recipientVpa,
  recipientName = '',
  amount,
  note = '',
  appLabel = 'UPI App'
}) {
  const vpaCheck = validateUpiVpa(recipientVpa);
  const amountCheck = validateUpiAmount(amount);
  const payeeName = resolvePartnerPayeeName(recipientName, vpaCheck.normalized);
  const cleanNote = sanitizeUpiNote(note);

  return {
    status: 'pending',
    verificationAvailable: false,
    recipientVpa: vpaCheck.normalized,
    recipientName: payeeName,
    amount: amountCheck.formatted || String(amount || '').trim(),
    note: cleanNote,
    appLabel: String(appLabel || 'UPI App').trim(),
    initiatedAt: new Date().toLocaleTimeString(),
    statusTitle: 'Payment Pending — Verification Unavailable',
    statusMessage:
      'Opening a UPI app does not confirm that payment succeeded. AFTERDARK is not a payment gateway and cannot automatically verify transfers or generate UTR receipts. Please check your UPI or bank app and confirm directly with your partner in chat.'
  };
}
