import type { TtsVoice } from './types';

export const MAX_TTS_CHARS = 6000;
export const DEFAULT_TTS_VOICE: TtsVoice = 'Kore';
export const DEFAULT_TTS_SPEED = 1;
export const MIN_TTS_SPEED = 0.5;
export const MAX_TTS_SPEED = 2;

const ALLOWED_TTS_VOICES = new Set<TtsVoice>(['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr']);

export function normalizeTtsVoice(value: unknown): TtsVoice {
  return typeof value === 'string' && ALLOWED_TTS_VOICES.has(value as TtsVoice)
    ? (value as TtsVoice)
    : DEFAULT_TTS_VOICE;
}

export function normalizeTtsSpeed(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_TTS_SPEED;
  }
  const clamped = Math.max(MIN_TTS_SPEED, Math.min(MAX_TTS_SPEED, value));
  return Math.round(clamped * 100) / 100;
}

const PERSIAN_ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const LATIN_RE = /[A-Za-z]/g;

/**
 * Strips hidden app metadata blocks, Markdown syntax, URLs, and fenced code
 * into natural, speakable prose suitable for Text-to-Speech synthesis.
 */
export function prepareTextForTts(raw: string, maxChars: number = MAX_TTS_CHARS): string {
  if (!raw || typeof raw !== 'string') return '';

  let text = raw;

  // Strip internal app JSON blocks if any slipped through
  text = text.replace(/```(?:mnemos_questions|mnemos_plans|mnemos_notebook)\b[\s\S]*?```/gi, ' ');
  text = text.replace(/```(?:mnemos_questions|mnemos_plans|mnemos_notebook)\b[\s\S]*$/gi, ' ');

  // Replace remaining fenced code blocks with a brief spoken placeholder
  text = text.replace(/```[\s\S]*?```/g, ' ');

  // Remove inline HTML tags
  text = text.replace(/<[^>]+>/g, ' ');

  // Convert Markdown images ![alt](url) -> alt
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1');

  // Convert Markdown links [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\((?:https?:\/\/|mailto:|\/)[^)]+\)/g, '$1');

  // Remove bare URLs so TTS does not spell out query strings
  text = text.replace(/https?:\/\/\S+/g, ' ');

  // Remove table separator lines (e.g. | --- | --- |)
  text = text.replace(/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/gm, ' ');

  // Replace table cell pipes with pauses
  text = text.replace(/\|/g, ', ');

  // Strip Markdown heading markers, blockquotes, and horizontal rules
  text = text.replace(/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/gm, ' ');
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  text = text.replace(/^\s{0,3}>\s?/gm, '');

  // Strip bullet markers while keeping list items readable
  text = text.replace(/^\s*[-*+•]\s+/gm, '');
  text = text.replace(/^\s*\d+[.)]\s+/gm, '');

  // Strip inline formatting delimiters (bold, italic, strikethrough, inline code)
  text = text.replace(/`([^`]+)`/g, '$1');
  text = text.replace(/\*\*([^*]+)\*\*/g, '$1');
  text = text.replace(/__([^_]+)__/g, '$1');
  text = text.replace(/~~([^~]+)~~/g, '$1');
  text = text.replace(/(?<!\w)\*([^*\n]+)\*(?!\w)/g, '$1');
  text = text.replace(/(?<!\w)_([^_\n]+)_(?!\w)/g, '$1');
  text = text.replace(/[*`~]+/g, '');

  // Turn paragraph breaks into natural sentence pauses
  text = text
    .split(/\r?\n+/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length > 0 && !/^[,.;:،؛]+$/.test(line))
    .join('\n');

  // Clean up redundant punctuation introduced by table/link stripping
  text = text.replace(/,\s*,+/g, ',');
  text = text.replace(/\s+([,.;:!?،؛؟])/g, '$1');
  text = text.trim();

  if (text.length <= maxChars) return text;

  // Truncate cleanly at a sentence or word boundary
  const slice = text.slice(0, maxChars);
  const boundaryIdx = Math.max(
    slice.lastIndexOf('.'),
    slice.lastIndexOf('!'),
    slice.lastIndexOf('?'),
    slice.lastIndexOf('؟'),
    slice.lastIndexOf('\n'),
  );
  if (boundaryIdx >= Math.floor(maxChars * 0.6)) {
    return slice.slice(0, boundaryIdx + 1).trim();
  }
  const spaceIdx = slice.lastIndexOf(' ');
  if (spaceIdx >= Math.floor(maxChars * 0.75)) {
    return slice.slice(0, spaceIdx).trim();
  }
  return slice.trim();
}

/**
 * Returns 'en-US' for purely/predominantly Latin text, or null when Persian/Arabic
 * script is present so Gemini TTS naturally handles Persian and bilingual speech.
 */
export function resolveTtsLanguage(text: string): 'en-US' | null {
  const persianCount = text.match(PERSIAN_ARABIC_RE)?.length ?? 0;
  if (persianCount > 0) return null;
  const latinCount = text.match(LATIN_RE)?.length ?? 0;
  return latinCount > 0 ? 'en-US' : null;
}
