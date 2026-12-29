import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { truncateThreadFromMessage } from '../shared/chatMessages.ts';
import type { ChatThread } from '../shared/types.ts';

function makeThread(): ChatThread {
  return {
    id: 'chat_1',
    title: 'Test chat',
    created_at: '2026-12-27T08:00:00.000Z',
    updated_at: '2026-12-27T08:05:00.000Z',
    last_activity_at: '2026-12-27T08:05:00.000Z',
    interpreted_through_message_id: 'm4',
    interpretation_markers: [
      { id: 'mk1', after_message_id: 'm2', session_id: 1, added_count: 1, updated_count: 0, timestamp: '2026-12-27T08:02:00.000Z' },
      { id: 'mk2', after_message_id: 'm4', session_id: 2, added_count: 1, updated_count: 0, timestamp: '2026-12-27T08:04:00.000Z' },
    ],
    messages: [
      { id: 'm1', role: 'user', text: 'first', timestamp: '2026-12-27T08:01:00.000Z' },
      { id: 'm2', role: 'assistant', text: 'reply 1', timestamp: '2026-12-27T08:02:00.000Z' },
      { id: 'm3', role: 'user', text: 'second', timestamp: '2026-12-27T08:03:00.000Z' },
      { id: 'm4', role: 'assistant', text: 'reply 2', timestamp: '2026-12-27T08:04:00.000Z' },
      { id: 'm5', role: 'user', text: 'detour', timestamp: '2026-12-27T08:05:00.000Z' },
    ],
  };
}

test('truncateThreadFromMessage removes target message and everything after it', () => {
  const thread = makeThread();
  const res = truncateThreadFromMessage(thread, 'm3', { inclusive: true }, '2026-12-27T09:00:00.000Z');
  assert.equal(res.removed, true);
  assert.deepEqual(res.removedMessageIds, ['m3', 'm4', 'm5']);
  assert.deepEqual(
    res.thread.messages.map((m) => m.id),
    ['m1', 'm2'],
  );
  assert.deepEqual(
    res.thread.interpretation_markers?.map((m) => m.id),
    ['mk1'],
  );
  assert.equal(res.thread.interpreted_through_message_id, 'm2');
  assert.equal(res.thread.last_activity_at, '2026-12-27T08:02:00.000Z');
  assert.equal(res.thread.updated_at, '2026-12-27T09:00:00.000Z');
});

test('truncateThreadFromMessage clears cursor and markers when truncating from the first message', () => {
  const thread = makeThread();
  const res = truncateThreadFromMessage(thread, 'm1', { inclusive: true }, '2026-12-27T09:00:00.000Z');
  assert.equal(res.removed, true);
  assert.deepEqual(res.removedMessageIds, ['m1', 'm2', 'm3', 'm4', 'm5']);
  assert.equal(res.thread.messages.length, 0);
  assert.equal(res.thread.interpretation_markers?.length, 0);
  assert.equal('interpreted_through_message_id' in res.thread, false);
  assert.equal(res.thread.last_activity_at, thread.created_at);
});

test('truncateThreadFromMessage with inclusive: false keeps target message as the last message', () => {
  const thread = makeThread();
  const res = truncateThreadFromMessage(thread, 'm2', { inclusive: false }, '2026-12-27T09:00:00.000Z');
  assert.equal(res.removed, true);
  assert.deepEqual(res.removedMessageIds, ['m3', 'm4', 'm5']);
  assert.deepEqual(
    res.thread.messages.map((m) => m.id),
    ['m1', 'm2'],
  );
  assert.deepEqual(
    res.thread.interpretation_markers?.map((m) => m.id),
    ['mk1'],
  );
  assert.equal(res.thread.interpreted_through_message_id, 'm2');
  assert.equal(res.thread.last_activity_at, '2026-12-27T08:02:00.000Z');
});

test('truncateThreadFromMessage returns removed: false when deleting below the last message', () => {
  const thread = makeThread();
  const res = truncateThreadFromMessage(thread, 'm5', { inclusive: false });
  assert.equal(res.removed, false);
  assert.deepEqual(res.removedMessageIds, []);
  assert.equal(res.thread.messages.length, 5);
});

test('truncateThreadFromMessage returns removed: false for missing message IDs', () => {
  const thread = makeThread();
  const res = truncateThreadFromMessage(thread, 'nonexistent');
  assert.equal(res.removed, false);
  assert.deepEqual(res.removedMessageIds, []);
  assert.equal(res.thread.messages.length, 5);
});

test('UI preserves no mic button in review chat and exposes Thoughts, Resend, and Delete below in right-click menu', () => {
  const menuSrc = fs.readFileSync('src/components/MessageContextMenu.tsx', 'utf8');
  const chatSrc = fs.readFileSync('src/components/ChatView.tsx', 'utf8');
  const qSrc = fs.readFileSync('src/components/QuestionsView.tsx', 'utf8');

  assert.ok(menuSrc.includes('context-menu-thoughts'), 'context menu missing Thoughts item');
  assert.ok(menuSrc.includes('context-menu-resend'), 'context menu missing Resend item');
  assert.ok(menuSrc.includes('context-menu-delete-below'), 'context menu missing Delete below item');
  assert.ok(!chatSrc.includes('onClick={handleMessageClick}'), 'ChatView should not toggle thoughts on left click');
  assert.ok(chatSrc.includes('onResend='), 'ChatView missing resend wiring');
  assert.ok(chatSrc.includes('onDeleteBelow='), 'ChatView missing delete below wiring');
  assert.ok(qSrc.includes('onToggleThoughts='), 'QuestionsView missing thoughts wiring');
  assert.ok(qSrc.includes('onResend='), 'QuestionsView missing resend wiring');
  assert.ok(qSrc.includes('onDeleteBelow='), 'QuestionsView missing delete below wiring');
  assert.ok(!qSrc.includes('SttMicButton'), 'QuestionsView must not include a microphone button');
});
