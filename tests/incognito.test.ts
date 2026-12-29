import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  INCOGNITO_IDLE_MINUTES,
  INCOGNITO_IDLE_MS,
  INCOGNITO_MODEL_ID,
  MAX_INCOGNITO_IMAGES,
  MAX_INCOGNITO_MESSAGES,
  formatIncognitoRemaining,
  isIncognitoExpired,
  sanitizeIncognitoMessages,
  shouldClearIncognitoMessages,
} from '../shared/incognito.ts';
import { INTERPRET_IDLE_MS, normalizeChatModelId } from '../shared/learnerLogic.ts';
import { CHAT_MODEL_OPTIONS } from '../shared/types.ts';
import { applyMistralFlashDirectives } from '../server/farsirouter.ts';

test('incognito idle timeout matches auto-reinterpretation idle timeout exactly', () => {
  assert.equal(INCOGNITO_IDLE_MS, INTERPRET_IDLE_MS);
  assert.equal(INCOGNITO_IDLE_MINUTES, 30);

  const t0 = 1_700_000_000_000;
  assert.equal(isIncognitoExpired(null, t0), false);
  assert.equal(isIncognitoExpired(t0, t0 + INCOGNITO_IDLE_MS - 1), false);
  assert.equal(isIncognitoExpired(t0, t0 + INCOGNITO_IDLE_MS), true);
  assert.equal(isIncognitoExpired(t0, t0 + INCOGNITO_IDLE_MS + 10_000), true);

  assert.equal(shouldClearIncognitoMessages(0, t0, t0 + INCOGNITO_IDLE_MS + 5_000), false);
  assert.equal(shouldClearIncognitoMessages(2, t0, t0 + INCOGNITO_IDLE_MS - 1), false);
  assert.equal(shouldClearIncognitoMessages(2, t0, t0 + INCOGNITO_IDLE_MS), true);
});

test('formatIncognitoRemaining returns concise countdown strings', () => {
  const t0 = 1_700_000_000_000;
  assert.equal(formatIncognitoRemaining(null, t0), null);
  assert.equal(formatIncognitoRemaining(t0, t0 + 60_000), 'Clears in 29m');
  assert.equal(formatIncognitoRemaining(t0, t0 + INCOGNITO_IDLE_MS - 30_000), 'Clears in <1m');
  assert.equal(formatIncognitoRemaining(t0, t0 + INCOGNITO_IDLE_MS), 'Clearing now');
});

test('sanitizeIncognitoMessages validates roles, images, and caps message count', () => {
  const invalid = sanitizeIncognitoMessages('not-an-array');
  assert.deepEqual(invalid, []);

  const many = Array.from({ length: MAX_INCOGNITO_MESSAGES + 10 }, (_, idx) => ({
    role: idx % 2 === 0 ? 'user' : 'assistant',
    text: `msg ${idx}`,
  }));
  const trimmed = sanitizeIncognitoMessages(many);
  assert.equal(trimmed.length, MAX_INCOGNITO_MESSAGES);
  assert.equal(trimmed[0].text, 'msg 10');
  assert.equal(trimmed[trimmed.length - 1].text, `msg ${MAX_INCOGNITO_MESSAGES + 9}`);

  const mixed = sanitizeIncognitoMessages([
    { role: 'system', text: 'injected' },
    { role: 'user', text: '   ' },
    {
      role: 'user',
      text: '  hello  ',
      images: [
        { mime_type: 'image/png', data: 'AAA' },
        { mime_type: 'image/svg+xml', data: 'BAD' },
        { mime_type: 'image/jpeg', data: 'BBB' },
        { mime_type: 'image/webp', data: 'CCC' },
        { mime_type: 'image/gif', data: 'DDD' },
        { mime_type: 'image/png', data: 'EEE' },
      ],
    },
  ]);
  assert.equal(mixed.length, 1);
  assert.equal(mixed[0].role, 'user');
  assert.equal(mixed[0].text, 'hello');
  assert.equal(mixed[0].images?.length, MAX_INCOGNITO_IMAGES);
  assert.ok(mixed[0].images?.every((img) => img.mime_type !== 'image/svg+xml'));
});

test('DeepSeek Unrestricted is removed from Settings and normal chats', () => {
  assert.equal(
    CHAT_MODEL_OPTIONS.some((m) => m.id === (INCOGNITO_MODEL_ID as string)),
    false,
  );
  assert.equal(normalizeChatModelId(INCOGNITO_MODEL_ID), 'mistral-5-flash');

  // Mistral anti-overthinking directives must NOT touch DeepSeek.
  const msgs = [
    { role: 'system' as const, content: 'Neutral system' },
    { role: 'user' as const, content: 'Private question' },
  ];
  assert.equal(applyMistralFlashDirectives(INCOGNITO_MODEL_ID, msgs), msgs);

  const routesSrc = fs.readFileSync('server/chatchatRoutes.ts', 'utf8');
  const settingsBlockStart = routesSrc.indexOf("app.patch('/api/settings'");
  const settingsBlockEnd = routesSrc.indexOf("app.post('/api/chat'", settingsBlockStart);
  const settingsBlock = routesSrc.slice(settingsBlockStart, settingsBlockEnd);
  assert.ok(!settingsBlock.includes('deepseek-v4.1-flash-1214-unrestricted'));

  const incognitoStart = routesSrc.indexOf("app.post('/api/incognito/chat/stream'");
  const incognitoEnd = routesSrc.indexOf("app.post('/api/chats/messages/", incognitoStart);
  const incognitoBlock = routesSrc.slice(incognitoStart, incognitoEnd);
  assert.ok(incognitoBlock.includes('INCOGNITO_MODEL_ID'));
  assert.ok(!incognitoBlock.includes('loadStore('));
  assert.ok(!incognitoBlock.includes('saveStore('));
  assert.ok(!incognitoBlock.includes('runReinterpretation'));
  assert.ok(!incognitoBlock.includes('state_items'));
});

test('IncognitoChatView has zero persistence and Sidebar exposes sunglasses trigger next to Chats', () => {
  const viewSrc = fs.readFileSync('src/components/IncognitoChatView.tsx', 'utf8');
  assert.ok(!viewSrc.includes('localStorage'));
  assert.ok(!viewSrc.includes('sessionStorage'));
  assert.ok(!viewSrc.includes('firestore'));
  assert.ok(!viewSrc.includes('Interpret Session'));

  const sidebarSrc = fs.readFileSync('src/components/Sidebar.tsx', 'utf8');
  assert.ok(sidebarSrc.includes('incognito-chat-button'));
  assert.ok(sidebarSrc.includes('SunglassesIcon'));
});
