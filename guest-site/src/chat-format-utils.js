/**
 * Pure message formatting & Gen-Z / Desi meme studio logic.
 * Kept DOM-free so unit tests (node:test) can verify every edge case directly.
 */

export const QUICK_REACTION_EMOJIS = ['❤️', '😂', '🔥', '🥹', '💀'];

export const MEME_CATEGORIES = ['All', 'Flirty', 'Late Night', 'Foodie', 'Delulu', 'Desi'];

export const MEME_PALETTES = {
  rose: {
    bg: 'linear-gradient(145deg, #2a1026 0%, #5c1640 52%, #ff4d79 100%)',
    border: 'rgba(255, 114, 159, 0.5)',
    accent: '#ff8da8'
  },
  midnight: {
    bg: 'linear-gradient(145deg, #131126 0%, #241b4b 54%, #593399 100%)',
    border: 'rgba(167, 139, 250, 0.45)',
    accent: '#c4b5fd'
  },
  peach: {
    bg: 'linear-gradient(145deg, #2b1414 0%, #632329 52%, #ff7b54 100%)',
    border: 'rgba(255, 155, 113, 0.5)',
    accent: '#ffb899'
  },
  emerald: {
    bg: 'linear-gradient(145deg, #0d1f22 0%, #13403c 55%, #1f8a70 100%)',
    border: 'rgba(74, 222, 128, 0.4)',
    accent: '#86efac'
  },
  gold: {
    bg: 'linear-gradient(145deg, #21180d 0%, #4f3513 55%, #c98a2e 100%)',
    border: 'rgba(251, 191, 36, 0.45)',
    accent: '#fde68a'
  }
};

export const MEME_TEMPLATES = [
  {
    id: 'seen_2am',
    title: '2 AM Sleep Promise',
    category: 'Late Night',
    sticker: '🌙',
    palette: 'midnight',
    vibeTag: '2:14 AM ENERGY',
    topText: 'ME: "OKAY LAST TEXT, GOING TO SLEEP"',
    bottomText: 'ALSO ME 2 HOURS LATER STILL TYPING A PARAGRAPH'
  },
  {
    id: 'chai_date',
    title: 'Chai & Gossip',
    category: 'Desi',
    sticker: '☕',
    palette: 'gold',
    vibeTag: 'DESI DATE CORE',
    topText: 'NOT ASKING FOR MUCH',
    bottomText: 'JUST 11 PM CHAI, RAIN, AND UNFILTERED TEA WITH YOU'
  },
  {
    id: 'biryani_love',
    title: 'Biryani Priority',
    category: 'Foodie',
    sticker: '🍛',
    palette: 'peach',
    vibeTag: 'FOODIE CHECK',
    topText: 'MY LOVE LANGUAGE?',
    bottomText: 'SHARING THE LAST PIECE OF BIRYANI WITHOUT FIGHTING'
  },
  {
    id: 'delulu_solulu',
    title: 'Delulu Is Solulu',
    category: 'Delulu',
    sticker: '✨',
    palette: 'rose',
    vibeTag: 'CERTIFIED DELULU',
    topText: 'YOU: REPLIES IN 0.4 SECONDS',
    bottomText: 'MY BRAIN: SO WHEN ARE WE BOOKING THE GOA TRIP?'
  },
  {
    id: 'rizz_check',
    title: 'Unspoken Rizz',
    category: 'Flirty',
    sticker: '💘',
    palette: 'rose',
    vibeTag: 'MAIN CHARACTER',
    topText: 'STOP LOOKING THAT CUTE',
    bottomText: 'I AM TRYING TO ACT NONCHALANT AND IT IS NOT WORKING'
  },
  {
    id: 'hoodie_tax',
    title: 'Hoodie Tax',
    category: 'Flirty',
    sticker: '🧥',
    palette: 'midnight',
    vibeTag: 'COUPLE RULES',
    topText: 'YOUR HOODIE?',
    bottomText: 'BOLD OF YOU TO ASSUME THAT IS STILL YOURS'
  },
  {
    id: 'zomato_crisis',
    title: 'Midnight Cravings',
    category: 'Foodie',
    sticker: '🍕',
    palette: 'peach',
    vibeTag: 'HUNGRY HOURS',
    topText: 'ME: "I AM NOT EVEN HUNGRY"',
    bottomText: 'ME 4 MINS LATER: "WAIT ADD GARLIC BREAD TO ZOMATO"'
  },
  {
    id: 'typing_bubble',
    title: 'Typing... Panic',
    category: 'Delulu',
    sticker: '👀',
    palette: 'emerald',
    vibeTag: 'TEXTING LORE',
    topText: 'WHEN THEY TYPE FOR 40 SECONDS',
    bottomText: 'AND ONLY SEND "HAHAHA SAME"'
  },
  {
    id: 'pookie_energy',
    title: 'Certified Pookie',
    category: 'Flirty',
    sticker: '🎀',
    palette: 'rose',
    vibeTag: 'POOKIE ALERT',
    topText: 'POV: YOU JUST MADE MY WHOLE DAY',
    bottomText: 'BY LITERALLY JUST EXISTING AND TEXTING ME'
  },
  {
    id: 'desi_drama',
    title: 'Karan Johar Entry',
    category: 'Desi',
    sticker: '🎬',
    palette: 'gold',
    vibeTag: 'BOLLYWOOD MODE',
    topText: 'THE WAY I SMILE AT MY PHONE',
    bottomText: 'PEOPLE THINK I JUST WON A LOTTERY (IT IS JUST YOU)'
  }
];

/**
 * Parses inline chat formatting markers:
 *  - *bold*
 *  - _italic_
 *  - ~strike~
 *  - ||whisper|| (tap-to-reveal blurred secret)
 *
 * Returns an array of { type, value } segments in display order.
 */
export function parseFormattedSegments(input) {
  const raw = String(input || '');
  if (!raw) return [];

  const tokenRegex = /(\|\|[^|\n]+?\|\||\*[^*\n]+?\*|_[^_\n]+?_|~[^~\n]+?~)/g;
  const segments = [];
  let lastIndex = 0;
  let match;

  while ((match = tokenRegex.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: 'text', value: raw.slice(lastIndex, match.index) });
    }
    const token = match[0];
    if (token.startsWith('||') && token.endsWith('||') && token.length > 4) {
      segments.push({ type: 'whisper', value: token.slice(2, -2) });
    } else if (token.startsWith('*') && token.endsWith('*') && token.length > 2) {
      segments.push({ type: 'bold', value: token.slice(1, -1) });
    } else if (token.startsWith('_') && token.endsWith('_') && token.length > 2) {
      segments.push({ type: 'italic', value: token.slice(1, -1) });
    } else if (token.startsWith('~') && token.endsWith('~') && token.length > 2) {
      segments.push({ type: 'strike', value: token.slice(1, -1) });
    } else {
      segments.push({ type: 'text', value: token });
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < raw.length) {
    segments.push({ type: 'text', value: raw.slice(lastIndex) });
  }

  return segments;
}

/**
 * Applies a formatting marker around the active selection or inserts a quick placeholder.
 */
export function applyFormatToken(currentText, formatType, selStart = null, selEnd = null) {
  const text = String(currentText || '');
  const wrappers = {
    bold: { open: '*', close: '*', sample: 'bold text' },
    italic: { open: '_', close: '_', sample: 'mood' },
    strike: { open: '~', close: '~', sample: 'jk' },
    whisper: { open: '||', close: '||', sample: 'secret whisper' }
  };
  const spec = wrappers[formatType];
  if (!spec) return { text, cursor: text.length };

  const start = typeof selStart === 'number' && selStart >= 0 ? Math.min(selStart, text.length) : text.length;
  const end = typeof selEnd === 'number' && selEnd >= start ? Math.min(selEnd, text.length) : start;

  if (end > start) {
    const selected = text.slice(start, end);
    const wrapped = `${spec.open}${selected}${spec.close}`;
    const nextText = text.slice(0, start) + wrapped + text.slice(end);
    return { text: nextText, cursor: start + wrapped.length };
  }

  const prefixSpace = start > 0 && !/\s$/.test(text.slice(0, start)) ? ' ' : '';
  const inserted = `${prefixSpace}${spec.open}${spec.sample}${spec.close}`;
  const nextText = text.slice(0, start) + inserted + text.slice(end);
  return {
    text: nextText,
    cursor: start + prefixSpace.length + spec.open.length + spec.sample.length
  };
}

export function sanitizeMemePayload(input) {
  if (!input || typeof input !== 'object') return null;
  const topText = String(input.topText || '').trim().slice(0, 120);
  const bottomText = String(input.bottomText || '').trim().slice(0, 120);
  if (!topText && !bottomText) return null;
  const paletteKey = MEME_PALETTES[input.palette] ? input.palette : 'rose';
  return {
    id: String(input.id || 'custom').slice(0, 40),
    title: String(input.title || 'Meme Drop').trim().slice(0, 60) || 'Meme Drop',
    topText,
    bottomText,
    category: String(input.category || 'Flirty').slice(0, 24),
    sticker: String(input.sticker || '😂').slice(0, 10),
    palette: paletteKey,
    vibeTag: String(input.vibeTag || 'MEME DROP').slice(0, 32)
  };
}
