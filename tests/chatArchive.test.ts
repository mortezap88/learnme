import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import {
  applyChatThreadArchive,
  isChatThreadArchived,
  splitChatThreadsByArchive,
} from '../shared/chatOrder.ts';
import type { ChatThread } from '../shared/types.ts';

function makeThread(overrides: Partial<ChatThread> & { id: string }): ChatThread {
  const ts = overrides.created_at ?? '2026-11-01T10:00:00.000Z';
  return {
    title: overrides.id,
    messages: [],
    created_at: ts,
    updated_at: overrides.updated_at ?? ts,
    last_activity_at: overrides.last_activity_at ?? ts,
    ...overrides,
  };
}

describe('manual chat archive helpers', () => {
  it('keeps old inactive chats active unless manually archived (no automatic 7-day archiving)', () => {
    const oldChat = makeThread({
      id: 'chat_old',
      created_at: '2025-01-01T00:00:00.000Z',
      last_activity_at: '2025-01-01T00:00:00.000Z',
      updated_at: '2025-01-01T00:00:00.000Z',
    });
    assert.equal(isChatThreadArchived(oldChat), false);
    const { active, archived } = splitChatThreadsByArchive([oldChat]);
    assert.deepEqual(active.map((t) => t.id), ['chat_old']);
    assert.deepEqual(archived, []);
  });

  it('archives and restores chats manually with timestamps and idempotency', () => {
    const t1 = makeThread({ id: 'c1', created_at: '2026-11-01T00:00:00.000Z' });
    const t2 = makeThread({ id: 'c2', created_at: '2026-11-02T00:00:00.000Z' });

    const r1 = applyChatThreadArchive([t1, t2], 'c1', true, '2026-12-28T10:00:00.000Z');
    assert.equal(r1.changed, true);
    assert.equal(r1.thread?.archived, true);
    assert.equal(r1.thread?.archived_at, '2026-12-28T10:00:00.000Z');
    assert.equal(r1.thread?.updated_at, '2026-12-28T10:00:00.000Z');

    // Idempotent archive
    const rSame = applyChatThreadArchive(r1.threads, 'c1', true, '2026-12-28T11:00:00.000Z');
    assert.equal(rSame.changed, false);

    // Unknown id
    const rMissing = applyChatThreadArchive(r1.threads, 'nope', true);
    assert.equal(rMissing.changed, false);
    assert.equal(rMissing.thread, null);

    // Restore
    const rRestore = applyChatThreadArchive(r1.threads, 'c1', false, '2026-12-28T12:00:00.000Z');
    assert.equal(rRestore.changed, true);
    assert.equal(rRestore.thread?.archived, false);
    assert.equal(rRestore.thread?.archived_at, null);
    assert.equal(rRestore.thread?.updated_at, '2026-12-28T12:00:00.000Z');
  });

  it('splits active chats by manual order and archived chats most-recently-archived first', () => {
    const a1 = makeThread({ id: 'a1', sort_order: 1 });
    const a2 = makeThread({ id: 'a2', sort_order: 0 });
    const arOld = makeThread({
      id: 'ar_old',
      archived: true,
      archived_at: '2026-12-20T00:00:00.000Z',
    });
    const arNew = makeThread({
      id: 'ar_new',
      archived: true,
      archived_at: '2026-12-27T00:00:00.000Z',
    });

    const { active, archived } = splitChatThreadsByArchive([a1, arOld, a2, arNew]);
    assert.deepEqual(active.map((t) => t.id), ['a2', 'a1']);
    assert.deepEqual(archived.map((t) => t.id), ['ar_new', 'ar_old']);
  });

  it('places Archive drop target between Chats and Incognito sunglasses in Sidebar', () => {
    const sidebarSrc = fs.readFileSync('src/components/Sidebar.tsx', 'utf8');
    const chatsIdx = sidebarSrc.indexOf('aria-label="Active chats"');
    const archiveIdx = sidebarSrc.indexOf('data-testid="archive-chats-button"');
    const incognitoIdx = sidebarSrc.indexOf('data-testid="incognito-chat-button"');
    assert.ok(chatsIdx > 0 && archiveIdx > chatsIdx && incognitoIdx > archiveIdx);
    assert.ok(sidebarSrc.includes('onArchiveChat(activeDraggedId, true)'));
    assert.ok(sidebarSrc.includes('No archived chats yet'));
  });

  it('supports archived flag in PATCH /api/chats/:id and Firestore rules', () => {
    const routesSrc = fs.readFileSync('server/chatchatRoutes.ts', 'utf8');
    const patchStart = routesSrc.indexOf("app.patch('/api/chats/:id'");
    const patchEnd = routesSrc.indexOf("app.delete('/api/chats/:id'", patchStart);
    const patchBlock = routesSrc.slice(patchStart, patchEnd);
    assert.ok(patchBlock.includes("typeof req.body?.archived === 'boolean'"));
    assert.ok(patchBlock.includes('thread.archived = nextArchived'));

    const rulesSrc = fs.readFileSync('firestore.rules', 'utf8');
    assert.ok(rulesSrc.includes("'archived', 'archivedAt'"));
    assert.ok(rulesSrc.includes("data.archived is bool"));
  });

  it('uses a distinct Library shelf icon pinned at the far right of TabBar with drag and context-menu archiving', () => {
    const tabBarSrc = fs.readFileSync('src/components/TabBar.tsx', 'utf8');
    assert.ok(tabBarSrc.includes('Library'));
    assert.ok(tabBarSrc.includes('data-testid="textbook-shelf-button"'));
    assert.ok(tabBarSrc.includes('onArchiveTab(activeDraggedId, true)'));
    assert.ok(tabBarSrc.includes('<span>Archive</span>'));
    assert.ok(tabBarSrc.includes('data-testid="textbook-shelf-popover"'));
  });

  it('preserves archived flag and updated_at on 0-message compacted chats during cloud merge', async () => {
    const { mergeCloudAndLocalStore } = await import('../src/services/cloudSyncHelpers.ts');
    const makeStore = (thread: ChatThread) => ({
      version: 2 as const,
      next_state_id: 1,
      state_items: [],
      next_plan_id: 1,
      plans: [],
      next_question_id: 1,
      questions: [],
      textbooks: [],
      active_textbook_id: null,
      active_textbook_ids: [],
      next_session_id: 1,
      sessions: [],
      active_chat: [],
      chat_threads: [thread],
      active_thread_id: thread.id,
      last_activity_at: thread.updated_at,
      settings: {
        retrieval_capacity: 100 as const,
        mode: 'strict' as const,
        selected_model: 'gemini-helium' as const,
        steering_preset: 'auto' as const,
        operating_rules: '',
        font_scale: 100,
        hide_user_messages: false,
        hide_thoughts: false,
        theme: 'light' as const,
        tts_voice: 'Kore' as const,
        tts_speed: 1,
        questions_new_queue_v1: true,
      },
    });
    const compacted = {
      text: 'summary',
      updated_at: '2026-12-25T23:00:47.104Z',
      session_id: 37,
      compacted_message_count: 45,
    };
    const localThread = makeThread({
      id: 'chat_compacted_1',
      messages: [],
      compacted_summary: compacted,
      archived: true,
      archived_at: '2026-12-29T09:56:29.627Z',
      // Even if updated_at was previously rewound to compacted.updated_at, archived_at must still win
      updated_at: '2026-12-25T23:00:47.104Z',
      last_activity_at: '2026-12-25T22:59:59.929Z',
    });
    const cloudThread = makeThread({
      id: 'chat_compacted_1',
      messages: [],
      compacted_summary: compacted,
      archived: false,
      updated_at: '2026-12-25T23:00:47.104Z',
      last_activity_at: '2026-12-25T22:59:59.929Z',
    });
    const snapshot = {
      hasAnyCloudData: true,
      hasSettings: true,
      hasTextbooks: false,
      hasStateItems: false,
      hasPlans: false,
      hasQuestions: false,
      hasSessions: false,
      hasChatThreads: true,
    };
    const { merged, needsInitialPush } = mergeCloudAndLocalStore(
      makeStore(localThread),
      makeStore(cloudThread),
      snapshot,
    );
    const mergedThread = merged.chat_threads[0];
    assert.equal(mergedThread.archived, true);
    assert.equal(mergedThread.archived_at, '2026-12-29T09:56:29.627Z');
    assert.equal(mergedThread.updated_at, '2026-12-29T09:56:29.627Z');
    assert.equal(needsInitialPush, true);

    // Second merge when cloud ALREADY has archived: true must NOT rewind updated_at to compacted.updated_at
    const { merged: second } = mergeCloudAndLocalStore(
      makeStore(mergedThread),
      makeStore(mergedThread),
      snapshot,
    );
    assert.equal(second.chat_threads[0].archived, true);
    assert.equal(second.chat_threads[0].updated_at, '2026-12-29T09:56:29.627Z');
  });

  it('clears stale archived/archivedAt keys on update and preserves newer local archive in /api/import', () => {
    const syncSrc = fs.readFileSync('src/services/firestoreSync.ts', 'utf8');
    const optStart = syncSrc.indexOf('const THREAD_OPTIONAL_KEYS = [');
    const optEnd = syncSrc.indexOf('];', optStart);
    const optBlock = syncSrc.slice(optStart, optEnd);
    assert.ok(optBlock.includes("'archived'"));
    assert.ok(optBlock.includes("'archivedAt'"));

    const routesSrc = fs.readFileSync('server/chatchatRoutes.ts', 'utf8');
    const importStart = routesSrc.indexOf("app.post('/api/import'");
    const importEnd = routesSrc.indexOf('finalThreads = sortChatThreads', importStart);
    const importBlock = routesSrc.slice(importStart, importEnd);
    assert.ok(importBlock.includes('localArchived !== incomingArchived'));
    assert.ok(importBlock.includes('ex.archived = localArchived'));
  });

  it('uses functional state merges and monotonic timestamps when archiving notebooks', () => {
    const appSrc = fs.readFileSync('src/App.tsx', 'utf8');
    const handlerStart = appSrc.indexOf('const handleToggleArchiveTextbook = useCallback(');
    const handlerEnd = appSrc.indexOf('const handleSelectActiveTextbook = useCallback(', handlerStart);
    const handlerBlock = appSrc.slice(handlerStart, handlerEnd);
    assert.ok(handlerBlock.includes('setStore((curr) => {'));
    assert.ok(handlerBlock.includes('prevMs >= nowMs ? prevMs + 1 : nowMs'));
    assert.ok(handlerBlock.includes('Boolean(localTb.archived) !== Boolean(serverTb.archived)'));
    assert.ok(handlerBlock.includes('Boolean(localThread.archived) !== Boolean(serverThread.archived)'));
    assert.ok(handlerBlock.includes('tb.id === id ? rollbackTb : tb'));
    assert.ok(!handlerBlock.includes('setStore(res.store)'));
  });

  it('preserves newer in-flight textbook and chat archives after cloud import and restore complete', () => {
    const hookSrc = fs.readFileSync('src/hooks/useCloudSync.ts', 'utf8');
    const helperStart = hookSrc.indexOf('function preserveLiveArchiveEdits(');
    const helperEnd = hookSrc.indexOf('export function useCloudSync(', helperStart);
    const helperBlock = hookSrc.slice(helperStart, helperEnd);
    assert.ok(helperBlock.includes('Boolean(liveTb.archived) !== Boolean(serverTb.archived)'));
    assert.ok(helperBlock.includes('Boolean(liveThread.archived) !== Boolean(serverThread.archived)'));
    const importStart = hookSrc.indexOf('const imported = await api.importStore(merged');
    const importEnd = hookSrc.indexOf('baselineFp = buildCloudBaselineFingerprints', importStart);
    const importBlock = hookSrc.slice(importStart, importEnd);
    assert.ok(importBlock.includes('preserveLiveArchiveEdits(imported.store, storeRef.current)'));
    assert.ok(importBlock.includes('effectiveStore = resolvedStore;'));
    assert.ok(importBlock.includes('setStore(resolvedStore);'));
    const restoreStart = hookSrc.indexOf('const restoreNow = useCallback(');
    const restoreEnd = hookSrc.indexOf('const retrySync = useCallback(', restoreStart);
    const restoreBlock = hookSrc.slice(restoreStart, restoreEnd);
    assert.ok(restoreBlock.includes('preserveLiveArchiveEdits(imported.store, storeRef.current)'));
  });

  it('uses functional state merges, monotonic timestamps, and scoped rollback when archiving chats', () => {
    const chatSrc = fs.readFileSync('src/components/ChatWorkspace.tsx', 'utf8');
    const start = chatSrc.indexOf('const handleArchiveChat = async');
    const end = chatSrc.indexOf('const handleReorderChats = async', start);
    const block = chatSrc.slice(start, end);
    assert.ok(block.includes('setStore((curr) => {'));
    assert.ok(block.includes('prevMs >= nowMs ? prevMs + 1 : nowMs'));
    assert.ok(block.includes('t.id === id ? rollbackThread : t'));
    assert.ok(!block.includes('setStore(prevStore)'));
  });

  it('advances textbook updated_at monotonically and bumps unlinked thread updated_at on archive', () => {
    const routesSrc = fs.readFileSync('server/chatchatRoutes.ts', 'utf8');
    const patchStart = routesSrc.indexOf("app.patch('/api/textbooks/:id'");
    const patchEnd = routesSrc.indexOf("app.delete('/api/textbooks/:id'", patchStart);
    const patchBlock = routesSrc.slice(patchStart, patchEnd);
    assert.ok(patchBlock.includes('Number.isFinite(prevTbMs) && prevTbMs >= nowMs ? prevTbMs + 1 : nowMs'));
    assert.ok(patchBlock.includes('if (!rawIds.includes(tb.id)) continue;'));
    assert.ok(patchBlock.includes('thread.updated_at = nowIso;'));
  });

  it('uses POST archive routes with network retry and keeps optimistic archive state on transient fetch failures', () => {
    const routesSrc = fs.readFileSync('server/chatchatRoutes.ts', 'utf8');
    assert.ok(routesSrc.includes("app.post('/api/chats/:id/archive'"));
    assert.ok(routesSrc.includes("app.post('/api/textbooks/:id/archive'"));

    const apiSrc = fs.readFileSync('src/api.ts', 'utf8');
    assert.ok(apiSrc.includes('export function isNetworkFetchError('));
    assert.ok(apiSrc.includes('RETRY_DELAYS_MS'));
    assert.ok(apiSrc.includes('`/api/chats/${encodeURIComponent(id)}/archive`'));
    assert.ok(apiSrc.includes('`/api/textbooks/${encodeURIComponent(id)}/archive`'));

    const appSrc = fs.readFileSync('src/App.tsx', 'utf8');
    assert.ok(appSrc.includes('api.setTextbookArchived(id, archived)'));
    assert.ok(appSrc.includes('if (isNetworkFetchError(err))'));

    const chatSrc = fs.readFileSync('src/components/ChatWorkspace.tsx', 'utf8');
    const start = chatSrc.indexOf('const handleArchiveChat = async');
    const end = chatSrc.indexOf('const handleReorderChats = async', start);
    assert.ok(chatSrc.slice(start, end).includes('if (isNetworkFetchError(err))'));
  });

  it('never lets an unarchived (undefined) local copy with a bumped updated_at un-archive a cloud chat', async () => {
    const { applyChatThreadOrder, resolveThreadArchiveConflict } = await import('../shared/chatOrder.ts');
    const { mergeCloudAndLocalStore } = await import('../src/services/cloudSyncHelpers.ts');

    // Local thread was never explicitly archived/restored (archived: undefined),
    // and its updated_at was bumped later when archiving its linked textbook.
    const localStale = makeThread({
      id: 'chat_linked',
      archived: undefined,
      updated_at: '2026-12-29T14:53:00.000Z',
    });
    const cloudArchived = makeThread({
      id: 'chat_linked',
      archived: true,
      archived_at: '2026-12-28T11:50:20.000Z',
      updated_at: '2026-12-28T11:50:20.000Z',
    });

    assert.equal(resolveThreadArchiveConflict(localStale, cloudArchived), 'incoming');
    assert.equal(resolveThreadArchiveConflict(cloudArchived, localStale), 'local');

    // Explicit restore (archived: false) with a newer timestamp DOES win over an older archive.
    const localRestored = makeThread({
      id: 'chat_linked',
      archived: false,
      archived_at: null,
      updated_at: '2026-12-29T15:00:00.000Z',
    });
    assert.equal(resolveThreadArchiveConflict(localRestored, cloudArchived), 'local');

    // Full cloud merge keeps the chat archived even when local.updated_at is newer.
    const makeStore = (thread: ChatThread) => ({
      version: 2 as const,
      next_state_id: 1,
      state_items: [],
      next_plan_id: 1,
      plans: [],
      next_question_id: 1,
      questions: [],
      textbooks: [],
      active_textbook_id: null,
      active_textbook_ids: [],
      next_session_id: 1,
      sessions: [],
      active_chat: [],
      chat_threads: [thread],
      active_thread_id: thread.id,
      last_activity_at: thread.updated_at,
      settings: {
        retrieval_capacity: 100 as const,
        mode: 'strict' as const,
        selected_model: 'gemini-helium' as const,
        steering_preset: 'auto' as const,
        operating_rules: '',
        font_scale: 100,
        hide_user_messages: false,
        hide_thoughts: false,
        theme: 'light' as const,
        tts_voice: 'Kore' as const,
        tts_speed: 1,
        questions_new_queue_v1: true,
      },
    });
    const snapshot = {
      hasAnyCloudData: true,
      hasSettings: true,
      hasTextbooks: false,
      hasStateItems: false,
      hasPlans: false,
      hasQuestions: false,
      hasSessions: false,
      hasChatThreads: true,
    };
    const { merged } = mergeCloudAndLocalStore(
      makeStore(localStale),
      makeStore(cloudArchived),
      snapshot,
    );
    assert.equal(merged.chat_threads[0].archived, true);
    assert.equal(merged.chat_threads[0].archived_at, '2026-12-28T11:50:20.000Z');

    // Reordering active chats must not bump updated_at on already-archived threads.
    const activeA = makeThread({ id: 'a', sort_order: 0, updated_at: '2026-12-20T00:00:00.000Z' });
    const activeB = makeThread({ id: 'b', sort_order: 2, updated_at: '2026-12-20T00:00:00.000Z' });
    const archivedMid = makeThread({
      id: 'mid',
      sort_order: 1,
      archived: true,
      archived_at: '2026-12-28T11:50:00.000Z',
      updated_at: '2026-12-28T11:50:00.000Z',
    });
    const reordered = applyChatThreadOrder(
      [activeA, archivedMid, activeB],
      ['b', 'a'],
      '2026-12-29T16:00:00.000Z',
    );
    const midAfter = reordered.threads.find((t) => t.id === 'mid');
    assert.equal(midAfter?.updated_at, '2026-12-28T11:50:00.000Z');
    assert.equal(midAfter?.sort_order, 2);
  });

  it('computes archive guards synchronously before setStore instead of reading flags mutated inside updater', () => {
    const chatSrc = fs.readFileSync('src/components/ChatWorkspace.tsx', 'utf8');
    const chatStart = chatSrc.indexOf('const handleArchiveChat = async');
    const chatEnd = chatSrc.indexOf('const handleReorderChats = async', chatStart);
    const chatBlock = chatSrc.slice(chatStart, chatEnd);
    assert.ok(!chatBlock.includes('let changed = false;'));
    assert.ok(chatBlock.includes('const baseStore = storeRef.current;'));
    assert.ok(chatBlock.includes("resolveThreadArchiveConflict(localThread, serverThread) === 'local'"));

    const appSrc = fs.readFileSync('src/App.tsx', 'utf8');
    const appStart = appSrc.indexOf('const handleToggleArchiveTextbook = useCallback(');
    const appEnd = appSrc.indexOf('const handleSelectActiveTextbook = useCallback(', appStart);
    const appBlock = appSrc.slice(appStart, appEnd);
    assert.ok(!appBlock.includes('let changed = false;'));
    assert.ok(appBlock.includes('const baseStore = storeRef.current;'));
    assert.ok(appBlock.includes("resolveThreadArchiveConflict(localThread, serverThread) === 'local'"));
  });
});

