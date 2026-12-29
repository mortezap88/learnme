import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeTtsSpeed,
  normalizeTtsVoice,
  prepareTextForTts,
  resolveTtsLanguage,
} from '../shared/ttsText.ts';
import { removeMessageFromThread } from '../shared/chatMessages.ts';
import { createEmptyStore } from '../shared/emptyStore.ts';
import { mergeCloudAndLocalStore, type CloudCollectionSnapshot } from '../src/services/cloudSyncHelpers.ts';
import { formatTtsError, TtsServiceError } from '../server/tts.ts';
import type { ChatThread } from '../shared/types.ts';

function makeThread(overrides?: Partial<ChatThread>): ChatThread {
  return {
    id: 'chat_1',
    title: 'Test chat',
    textbook_id: null,
    textbook_ids: [],
    messages: [
      { id: 'm1', role: 'user', text: 'Hi', timestamp: '2026-01-01T00:00:00.000Z', textbook_id: null },
      { id: 'm2', role: 'assistant', text: 'Hello!', timestamp: '2026-01-01T00:00:01.000Z', textbook_id: null },
      { id: 'm3', role: 'user', text: 'Next', timestamp: '2026-01-01T00:00:02.000Z', textbook_id: null },
    ],
    last_activity_at: '2026-01-01T00:00:02.000Z',
    interpretation_markers: [],
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:02.000Z',
    ...overrides,
  };
}

test('prepareTextForTts strips markdown, URLs, code fences, and internal blocks', () => {
  const raw = [
    '## Heading',
    'Here is **bold** and `inline` with a [reference](https://example.com/a?b=1).',
    'Visit https://raw.example.com/path too.',
    '```ts\nconst secret = 123;\n```',
    '```mnemos_plans\n[{"op":"add"}]\n```',
    '- First bullet',
    '- Second bullet',
  ].join('\n');

  const out = prepareTextForTts(raw);
  assert.ok(!out.includes('##'));
  assert.ok(!out.includes('**'));
  assert.ok(!out.includes('https://'));
  assert.ok(!out.includes('const secret'));
  assert.ok(!out.includes('mnemos_plans'));
  assert.match(out, /Heading/);
  assert.match(out, /Here is bold and inline with a reference\./);
  assert.match(out, /First bullet/);
  assert.match(out, /Second bullet/);
});

test('prepareTextForTts preserves Persian prose cleanly and truncates on sentence boundary', () => {
  const persian = '**سلام!** این یک *آزمایش* است.\nجمله دوم اینجا قرار دارد.';
  const cleaned = prepareTextForTts(persian);
  assert.equal(cleaned, 'سلام! این یک آزمایش است.\nجمله دوم اینجا قرار دارد.');

  const longText = `${'Sentence one is here. '.repeat(20)}End.`;
  const truncated = prepareTextForTts(longText, 120);
  assert.ok(truncated.length <= 120);
  assert.ok(truncated.endsWith('.'));
});

test('resolveTtsLanguage returns en-US for Latin-only and null for Persian or bilingual', () => {
  assert.equal(resolveTtsLanguage('Hello world from Matn.'), 'en-US');
  assert.equal(resolveTtsLanguage('سلام دنیا'), null);
  assert.equal(resolveTtsLanguage('در TypeScript از `async` استفاده می‌کنیم.'), null);
  assert.equal(resolveTtsLanguage('12345 !!!'), null);
});

test('removeMessageFromThread removes message and re-anchors markers and cursor', () => {
  const thread = makeThread({
    interpreted_through_message_id: 'm2',
    interpretation_markers: [
      {
        id: 'mk1',
        after_message_id: 'm2',
        session_id: 1,
        timestamp: '2026-01-01T00:00:01.500Z',
        added_count: 1,
        updated_count: 0,
      },
    ],
  });

  const res = removeMessageFromThread(thread, 'm2', '2026-01-01T00:05:00.000Z');
  assert.equal(res.removed, true);
  assert.deepEqual(res.thread.messages.map((m) => m.id), ['m1', 'm3']);
  assert.equal(res.thread.interpreted_through_message_id, 'm1');
  assert.equal(res.thread.interpretation_markers?.[0]?.after_message_id, 'm1');
  assert.equal(res.thread.updated_at, '2026-01-01T00:05:00.000Z');
});

test('removeMessageFromThread drops orphaned marker and clears cursor when deleting first message', () => {
  const thread = makeThread({
    interpreted_through_message_id: 'm1',
    interpretation_markers: [
      {
        id: 'mk1',
        after_message_id: 'm1',
        session_id: 1,
        timestamp: '2026-01-01T00:00:00.500Z',
        added_count: 0,
        updated_count: 0,
      },
    ],
  });

  const res = removeMessageFromThread(thread, 'm1');
  assert.equal(res.removed, true);
  assert.deepEqual(res.thread.messages.map((m) => m.id), ['m2', 'm3']);
  assert.equal(res.thread.interpreted_through_message_id, undefined);
  assert.deepEqual(res.thread.interpretation_markers, []);

  const miss = removeMessageFromThread(thread, 'does_not_exist');
  assert.equal(miss.removed, false);
});

test('mergeCloudAndLocalStore does not resurrect tombstoned deleted messages', () => {
  const thread = makeThread();
  const cloud = createEmptyStore();
  cloud.chat_threads = [thread];
  cloud.active_thread_id = 'chat_1';
  cloud.active_chat = thread.messages;

  const local = createEmptyStore();
  local.chat_threads = [
    { ...thread, messages: thread.messages.filter((m) => m.id !== 'm2') },
  ];
  local.active_thread_id = 'chat_1';
  local.active_chat = local.chat_threads[0].messages;

  const snapshot: CloudCollectionSnapshot = {
    hasSettings: false,
    hasTextbooks: false,
    hasStateItems: false,
    hasPlans: false,
    hasQuestions: false,
    hasSessions: false,
    hasChatThreads: true,
    hasAnyCloudData: true,
  };

  const { merged, needsInitialPush } = mergeCloudAndLocalStore(local, cloud, snapshot, {
    deletedMessageKeys: new Set(['chat_1::m2']),
  });

  assert.deepEqual(merged.chat_threads[0].messages.map((m) => m.id), ['m1', 'm3']);
  assert.equal(needsInitialPush, true);
});

test('formatTtsError maps known HTTP errors and preserves TtsServiceError status', () => {
  assert.deepEqual(formatTtsError(new TtsServiceError('Empty text', 400)), {
    status: 400,
    message: 'Empty text',
  });
  assert.equal(formatTtsError(new Error('401 API_KEY_INVALID')).status, 401);
  assert.equal(formatTtsError(new Error('403 PERMISSION_DENIED')).status, 403);
  assert.equal(formatTtsError(new Error('404 NOT_FOUND')).status, 404);
  assert.equal(formatTtsError(new Error('429 RESOURCE_EXHAUSTED')).status, 429);
});

test('normalizeTtsVoice accepts supported voices and falls back to Kore', () => {
  for (const voice of ['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'] as const) {
    assert.equal(normalizeTtsVoice(voice), voice);
  }
  assert.equal(normalizeTtsVoice('UnknownVoice'), 'Kore');
  assert.equal(normalizeTtsVoice(undefined), 'Kore');
  assert.equal(normalizeTtsVoice(123), 'Kore');
});

test('normalizeTtsSpeed clamps, rounds, and falls back to 1', () => {
  assert.equal(normalizeTtsSpeed(0.5), 0.5);
  assert.equal(normalizeTtsSpeed(1.25), 1.25);
  assert.equal(normalizeTtsSpeed(2), 2);
  assert.equal(normalizeTtsSpeed(0.1), 0.5);
  assert.equal(normalizeTtsSpeed(5), 2);
  assert.equal(normalizeTtsSpeed(1.3333), 1.33);
  assert.equal(normalizeTtsSpeed(Number.NaN), 1);
  assert.equal(normalizeTtsSpeed(Number.POSITIVE_INFINITY), 1);
  assert.equal(normalizeTtsSpeed(undefined), 1);
});
