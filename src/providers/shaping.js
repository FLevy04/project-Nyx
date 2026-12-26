const GRAPHEME_SEGMENTER = new Intl.Segmenter('en', { granularity: 'grapheme' });

/**
 * @param {string} text
 * @returns {string[]}
 */
export function splitGraphemes(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  return Array.from(GRAPHEME_SEGMENTER.segment(text), (part) => part.segment);
}

/**
 * @param {string} text
 * @returns {number}
 */
export function countGraphemes(text) {
  return splitGraphemes(text).length;
}

/**
 * Remove control and invisible characters while preserving visible graphemes
 * (including emoji ZWJ sequences), then NFKC-normalize and collapse spaces.
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function cleanText(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return '';

  let text = raw.normalize('NFKC');
  // Normalize line breaks and tabs to spaces; drop remaining C0/C1 controls later.
  text = text.replace(/[\t\n\r\f\v]+/g, ' ');
  text = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '');
  // Remove zero-width and bidi characters; ZWJ is handled per grapheme below.
  text = text.replace(/[\u00AD\u200B\u200C\u2060\uFEFF\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '');

  const visibleParts = [];
  for (const grapheme of splitGraphemes(text)) {
    if (/^\s+$/u.test(grapheme)) {
      visibleParts.push(' ');
      continue;
    }
    // Keep the entire grapheme when it contains a visible letter/number/punctuation/symbol.
    // This preserves emoji ZWJ sequences and variation selectors as one unit.
    if (/[\p{L}\p{N}\p{P}\p{S}]/u.test(grapheme)) {
      let kept = grapheme;
      if (kept.includes('\u200D') && /[\p{L}\p{N}]/u.test(kept)) {
        kept = kept.replace(/\u200D/gu, '');
      }
      if (kept) visibleParts.push(kept);
    }
  }

  return visibleParts.join('').replace(/\s+/gu, ' ').trim();
}

/**
 * @param {unknown} raw
 * @returns {boolean}
 */
export function hasVisibleText(raw) {
  return cleanText(raw).length > 0;
}

/**
 * Clean text and cut it to a grapheme limit without splitting surrogate pairs.
 * Prefers sentence or word boundaries and fits an ellipsis inside the limit.
 *
 * @param {unknown} raw
 * @param {{ maxChars?: number | null }} [options]
 * @returns {string}
 */
export function shapeText(raw, options = {}) {
  const cleaned = cleanText(raw);
  if (!cleaned) return '';

  const maxChars = options.maxChars;
  if (maxChars === undefined || maxChars === null || maxChars === Infinity) {
    return cleaned;
  }
  if (typeof maxChars !== 'number' || !Number.isFinite(maxChars)) return '';
  const limit = Math.floor(maxChars);
  if (limit < 1) return '';

  const graphemes = splitGraphemes(cleaned);
  if (graphemes.length <= limit) return cleaned;

  if (limit === 1) return graphemes[0];

  const contentBudget = limit - 1; // Reserve one grapheme for the ellipsis.
  let breakIndex = contentBudget;
  const sentenceEnd = /^[.!?。！？]$/u;
  const searchFloor = Math.max(1, Math.floor(contentBudget * 0.4));

  for (let index = contentBudget - 1; index >= searchFloor; index -= 1) {
    if (sentenceEnd.test(graphemes[index])) {
      breakIndex = index + 1;
      break;
    }
  }

  if (breakIndex === contentBudget) {
    for (let index = contentBudget - 1; index >= searchFloor; index -= 1) {
      if (/\s/u.test(graphemes[index])) {
        breakIndex = index;
        break;
      }
    }
  }

  let candidate = graphemes.slice(0, breakIndex).join('').trimEnd();
  if (!candidate) {
    candidate = graphemes.slice(0, contentBudget).join('').trimEnd();
  }
  if (!candidate) return splitGraphemes(cleaned).slice(0, limit).join('');

  const finalGraphemes = splitGraphemes(`${candidate}…`);
  if (finalGraphemes.length <= limit) return finalGraphemes.join('');
  return finalGraphemes.slice(0, limit).join('');
}
