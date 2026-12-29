import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReplyPreview,
  evaluateReplyNotification,
  isViewportNearBottom,
  upsertReplyAlert,
  type ReplyReadyAlert,
} from '../shared/replyNotification.ts';

test('evaluateReplyNotification suppresses alerts when user is viewing the exact response', () => {
  const res = evaluateReplyNotification({
    activeSection: 'chat',
    activeThreadId: 'chat_1',
    targetThreadId: 'chat_1',
    isChatAtBottom: true,
    documentHidden: false,
  });
  assert.deepEqual(res, {
    shouldNotify: false,
    showPopup: false,
    playSound: false,
    markUnread: false,
    sendBrowserNotification: false,
  });
});

test('evaluateReplyNotification alerts with unread dot when user is in Settings or another chat', () => {
  const inSettings = evaluateReplyNotification({
    activeSection: 'settings',
    activeThreadId: 'chat_1',
    targetThreadId: 'chat_1',
    isChatAtBottom: true,
    documentHidden: false,
  });
  assert.equal(inSettings.shouldNotify, true);
  assert.equal(inSettings.showPopup, true);
  assert.equal(inSettings.playSound, true);
  assert.equal(inSettings.markUnread, true);
  assert.equal(inSettings.sendBrowserNotification, false);

  const otherChat = evaluateReplyNotification({
    activeSection: 'chat',
    activeThreadId: 'chat_2',
    targetThreadId: 'chat_1',
    isChatAtBottom: true,
    documentHidden: false,
  });
  assert.equal(otherChat.shouldNotify, true);
  assert.equal(otherChat.markUnread, true);
  assert.equal(otherChat.playSound, true);
});

test('evaluateReplyNotification alerts without marking sidebar unread when scrolled up in the same chat', () => {
  const scrolledUp = evaluateReplyNotification({
    activeSection: 'chat',
    activeThreadId: 'chat_1',
    targetThreadId: 'chat_1',
    isChatAtBottom: false,
    documentHidden: false,
  });
  assert.equal(scrolledUp.shouldNotify, true);
  assert.equal(scrolledUp.showPopup, true);
  assert.equal(scrolledUp.playSound, true);
  assert.equal(scrolledUp.markUnread, false);
});

test('evaluateReplyNotification enables browser notification when tab is hidden', () => {
  const hidden = evaluateReplyNotification({
    activeSection: 'chat',
    activeThreadId: 'chat_1',
    targetThreadId: 'chat_1',
    isChatAtBottom: true,
    documentHidden: true,
  });
  assert.equal(hidden.shouldNotify, true);
  assert.equal(hidden.markUnread, true);
  assert.equal(hidden.sendBrowserNotification, true);
});

test('isViewportNearBottom detects when user is scrolled away from the latest message', () => {
  assert.equal(isViewportNearBottom(880, 500, 1400, 120), true);
  assert.equal(isViewportNearBottom(600, 500, 1400, 120), false);
});

test('buildReplyPreview strips markdown, links, code fences, and truncates cleanly', () => {
  const md = '## Answer\nHere is **bold** and [docs](https://example.com).\n```ts\nconst x = 1;\n```';
  const preview = buildReplyPreview(md);
  assert.ok(!preview.includes('##'));
  assert.ok(!preview.includes('**'));
  assert.ok(!preview.includes('https://'));
  assert.match(preview, /Answer Here is bold and docs\./);

  const persian = '**پاسخ کامل** درباره مدارهای تغذیه و نحوه تست با منبع تغذیه آزمایشگاهی روی میز کار';
  const clipped = buildReplyPreview(persian, 40);
  assert.ok(clipped.length <= 40);
  assert.ok(clipped.endsWith('…'));
});

test('upsertReplyAlert deduplicates per thread, keeps newest first, and caps stack size', () => {
  const mk = (id: string, threadId: string): ReplyReadyAlert => ({
    id,
    threadId,
    threadTitle: threadId,
    preview: `preview ${id}`,
    createdAt: 1,
  });
  let list: ReplyReadyAlert[] = [];
  list = upsertReplyAlert(list, mk('1', 't1'), 2);
  list = upsertReplyAlert(list, mk('2', 't2'), 2);
  list = upsertReplyAlert(list, mk('3', 't3'), 2);
  assert.deepEqual(list.map((a) => a.threadId), ['t3', 't2']);

  list = upsertReplyAlert(list, mk('4', 't2'), 2);
  assert.deepEqual(list.map((a) => [a.id, a.threadId]), [
    ['4', 't2'],
    ['3', 't3'],
  ]);
});
