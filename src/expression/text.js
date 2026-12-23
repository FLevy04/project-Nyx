'use strict';

// Strip pictographs/emoji and control characters: avoids encoding issues in
// C#/JS chat and keeps replies as clean text.
const PICTOGRAPH_RE = /[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\u200D\u20E3]/gu;
const CONTROL_RE = /[\u0000-\u001F\u007F]/g;

function shapeReply(text, config) {
  if (typeof text !== 'string') return null;
  let clean = text
    .replace(PICTOGRAPH_RE, '')
    .replace(CONTROL_RE, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!clean) return null;

  const max = config.chat.maxChars;
  if (clean.length > max) {
    const cut = clean.slice(0, max);
    const lastSpace = cut.lastIndexOf(' ');
    clean = (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd();
  }
  return clean || null;
}

module.exports = { shapeReply };
