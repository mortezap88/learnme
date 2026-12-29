import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyChatThreadOrder,
  reorderChatThreadIds,
  sortChatThreads,
} from '../shared/chatOrder.ts';
import { createEmptyStore } from '../shared/emptyStore.ts';
import {
  mergeCloudAndLocalStore,
  type CloudCollectionSnapshot,
} from '../src/services/cloudSyncHelpers.ts';
import type { ChatThread } from '../shared/types.ts';

function makeThread(
  id: string,
  title: string,
  createdAt: string,
  extras?: Partial<ChatThread>,
): ChatThread {
  return {
    id,
    title,
    textbook_id: null,
    textbook_ids: [],
    messages: [],
    last_activity_at: createdAt,
    interpretation_markers: [],
    created_at: createdAt,
    updated_at: createdAt,
    ...extras,
  };
}

test('sortChatThreads orders by creation date ascending when no manual sort_order is set', () => {
  const threads = [
    makeThread('c3', 'فصل 3', '2026-01-03T00:00:00.000Z'),
    makeThread('c1', 'فصل 1', '2026-01-01T00:00:00.000Z'),
    makeThread('c2', 'فصل 2', '2026-01-02T00:00:00.000Z'),
  ];
  assert.deepEqual(
    sortChatThreads(threads).map((t) => t.id),
    ['c1', 'c2', 'c3'],
  );
});

test('sortChatThreads respects manual sort_order and appends newly created unordered chats at the bottom', () => {
  const threads = [
    makeThread('new2', 'فصل 5', '2026-01-05T00:00:00.000Z'),
    makeThread('c1', 'فصل 1', '2026-01-01T00:00:00.000Z', { sort_order: 2 }),
    makeThread('c3', 'فصل 3', '2026-01-03T00:00:00.000Z', { sort_order: 0 }),
    makeThread('new1', 'فصل 4', '2026-01-04T00:00:00.000Z'),
    makeThread('c2', 'فصل 2', '2026-01-02T00:00:00.000Z', { sort_order: 1 }),
  ];
  assert.deepEqual(
    sortChatThreads(threads).map((t) => t.id),
    ['c3', 'c2', 'c1', 'new1', 'new2'],
  );
});

test('reorderChatThreadIds moves dragged item before or after target cleanly', () => {
  const ids = ['personal', 'ch1', 'ch2', 'ch3', 'ch4'];
  assert.deepEqual(reorderChatThreadIds(ids, 'ch4', 'ch1', 'before'), [
    'personal',
    'ch4',
    'ch1',
    'ch2',
    'ch3',
  ]);
  assert.deepEqual(reorderChatThreadIds(ids, 'personal', 'ch2', 'after'), [
    'ch1',
    'ch2',
    'personal',
    'ch3',
    'ch4',
  ]);
  assert.deepEqual(reorderChatThreadIds(ids, 'ch2', 'ch2', 'before'), ids);
  assert.deepEqual(reorderChatThreadIds(ids, 'missing', 'ch2', 'after'), ids);
});

test('applyChatThreadOrder assigns dense 0-based sort_order and preserves omitted threads', () => {
  const threads = [
    makeThread('a', 'A', '2026-01-01T00:00:00.000Z'),
    makeThread('b', 'B', '2026-01-02T00:00:00.000Z'),
    makeThread('c', 'C', '2026-01-03T00:00:00.000Z'),
  ];
  const res = applyChatThreadOrder(threads, ['c', 'a'], '2026-02-01T00:00:00.000Z');
  assert.equal(res.changed, true);
  assert.deepEqual(
    res.threads.map((t) => [t.id, t.sort_order]),
    [
      ['c', 0],
      ['a', 1],
      ['b', 2],
    ],
  );
  assert.equal(res.threads[0].updated_at, '2026-02-01T00:00:00.000Z');

  const second = applyChatThreadOrder(res.threads, ['c', 'a', 'b'], '2026-02-02T00:00:00.000Z');
  assert.equal(second.changed, false);
});

test('mergeCloudAndLocalStore preserves newer manual sort_order from local over cloud', () => {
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

  const cloud = createEmptyStore();
  cloud.chat_threads = [
    makeThread('c1', 'فصل 1', '2026-01-01T00:00:00.000Z', {
      sort_order: 0,
      updated_at: '2026-01-01T00:00:00.000Z',
    }),
    makeThread('c2', 'فصل 2', '2026-01-02T00:00:00.000Z', {
      sort_order: 1,
      updated_at: '2026-01-02T00:00:00.000Z',
    }),
  ];

  const local = createEmptyStore();
  local.chat_threads = [
    makeThread('c2', 'فصل 2', '2026-01-02T00:00:00.000Z', {
      sort_order: 0,
      updated_at: '2026-02-01T00:00:00.000Z',
    }),
    makeThread('c1', 'فصل 1', '2026-01-01T00:00:00.000Z', {
      sort_order: 1,
      updated_at: '2026-02-01T00:00:00.000Z',
    }),
  ];

  const { merged, needsInitialPush } = mergeCloudAndLocalStore(local, cloud, snapshot);
  assert.deepEqual(
    merged.chat_threads.map((t) => t.id),
    ['c2', 'c1'],
  );
  assert.equal(needsInitialPush, true);
});
