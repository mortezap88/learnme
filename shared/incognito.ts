import { INTERPRET_IDLE_MS } from './learnerLogic.ts';
import type { ChatImageAttachment, ChatMessage } from './types.ts';

export const INCOGNITO_MODEL_ID = 'deepseek-v4.1-flash-1214-unrestricted' as const;
export const INCOGNITO_MODEL_LABEL = 'DeepSeek V4.1 Flash 1214 Unrestricted' as const;

/** Matches the app's exact auto-reinterpretation idle timeout (30 minutes). */
export const INCOGNITO_IDLE_MS = INTERPRET_IDLE_MS;
export const INCOGNITO_IDLE_MINUTES = Math.round(INCOGNITO_IDLE_MS / 60_000);

export const MAX_INCOGNITO_MESSAGES = 40;
export const MAX_INCOGNITO_TEXT_LEN = 16_000;
export const MAX_INCOGNITO_IMAGES = 4;
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

export interface IncognitoMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  images?: ChatImageAttachment[];
  timestamp: string;
}

export function isIncognitoExpired(
  lastActivityAtMs: number | null,
  nowMs: number,
  idleMs: number = INCOGNITO_IDLE_MS,
): boolean {
  if (lastActivityAtMs === null || !Number.isFinite(lastActivityAtMs)) {
    return false;
  }
  return nowMs - lastActivityAtMs >= idleMs;
}

export function shouldClearIncognitoMessages(
  messagesLength: number,
  lastActivityAtMs: number | null,
  nowMs: number,
  idleMs: number = INCOGNITO_IDLE_MS,
): boolean {
  if (messagesLength <= 0) return false;
  return isIncognitoExpired(lastActivityAtMs, nowMs, idleMs);
}

export function formatIncognitoRemaining(
  lastActivityAtMs: number | null,
  nowMs: number,
  idleMs: number = INCOGNITO_IDLE_MS,
): string | null {
  if (lastActivityAtMs === null || !Number.isFinite(lastActivityAtMs)) {
    return null;
  }
  const remainingMs = idleMs - (nowMs - lastActivityAtMs);
  if (remainingMs <= 0) return 'Clearing now';
  const remainingMinutes = Math.ceil(remainingMs / 60_000);
  if (remainingMinutes <= 1) return 'Clears in <1m';
  return `Clears in ${remainingMinutes}m`;
}

export function sanitizeIncognitoMessages(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw)) return [];
  const cleaned: ChatMessage[] = [];
  const slice = raw.slice(-MAX_INCOGNITO_MESSAGES);

  for (let i = 0; i < slice.length; i += 1) {
    const entry = slice[i];
    if (!entry || typeof entry !== 'object') continue;
    const role = (entry as { role?: unknown }).role;
    if (role !== 'user' && role !== 'assistant') continue;

    const rawText = (entry as { text?: unknown }).text;
    const text = typeof rawText === 'string' ? rawText.trim().slice(0, MAX_INCOGNITO_TEXT_LEN) : '';

    const rawImages = Array.isArray((entry as { images?: unknown }).images)
      ? ((entry as { images?: unknown }).images as unknown[])
      : [];
    const images: ChatImageAttachment[] = rawImages
      .filter(
        (img): img is ChatImageAttachment =>
          Boolean(
            img &&
              typeof img === 'object' &&
              typeof (img as { mime_type?: unknown }).mime_type === 'string' &&
              ALLOWED_IMAGE_MIMES.has((img as { mime_type: string }).mime_type) &&
              typeof (img as { data?: unknown }).data === 'string' &&
              (img as { data: string }).data.length > 0 &&
              (img as { data: string }).data.length <= 8_000_000,
          ),
      )
      .slice(0, MAX_INCOGNITO_IMAGES);

    if (!text && images.length === 0) continue;

    cleaned.push({
      id: `inc_${i}`,
      role,
      text,
      ...(images.length > 0 ? { images } : {}),
      timestamp: new Date(0).toISOString(),
    });
  }

  return cleaned;
}
