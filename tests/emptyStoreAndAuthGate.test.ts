import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createEmptyStore, isStoreEmpty } from '../shared/emptyStore.ts';
import { loadStore, saveStore } from '../server/store.ts';
import { runWithStoreUser } from '../server/auth.ts';

test('createEmptyStore returns zero user-activity records across all collections', () => {
  const store = createEmptyStore();
  assert.equal(store.textbooks.length, 0);
  assert.equal(store.state_items.length, 0);
  assert.equal(store.plans?.length ?? 0, 0);
  assert.equal(store.questions.length, 0);
  assert.equal(store.sessions.length, 0);
  assert.equal(store.chat_threads.length, 0);
  assert.equal(store.active_chat.length, 0);
  assert.equal(store.active_textbook_id, null);
  assert.deepEqual(store.active_textbook_ids, []);
  assert.equal(store.active_thread_id, null);
  assert.equal(isStoreEmpty(store), true);
});

test('isStoreEmpty returns false when any user-activity collection is populated', () => {
  const base = createEmptyStore();
  assert.equal(isStoreEmpty(base), true);

  assert.equal(
    isStoreEmpty({
      ...base,
      textbooks: [
        {
          id: 'tb_1',
          title: 'Demo',
          subject_path: 'demo',
          domain_tags: [],
          content: '',
          archived: false,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ],
    }),
    false,
  );

  assert.equal(
    isStoreEmpty({
      ...base,
      state_items: [
        {
          id: 1,
          text: 'note',
          scope: 'domain',
          stance: 'fact',
          source_type: 'manual',
          subject_paths: [],
          tags: [],
          updated_at: new Date().toISOString(),
        },
      ],
    }),
    false,
  );

  assert.equal(
    isStoreEmpty({
      ...base,
      chat_threads: [
        {
          id: 'chat_1',
          title: 'New chat',
          textbook_id: null,
          textbook_ids: [],
          messages: [],
          interpretation_markers: [],
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ],
    }),
    false,
  );
});

test('loadStore returns empty store and saveStore refuses to persist when unauthenticated', () => {
  const store = loadStore();
  assert.equal(isStoreEmpty(store), true);
  assert.throws(() => saveStore(store), /Authentication is required/i);
  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'data', 'learner-store.json')), false);
});

test('saveStore and loadStore isolate data strictly per authenticated UID', () => {
  const uidA = `__test_uid_a_${Date.now()}`;
  const uidB = `__test_uid_b_${Date.now()}`;
  const fileA = path.resolve(process.cwd(), 'data', 'users', `${uidA}.json`);
  const fileB = path.resolve(process.cwd(), 'data', 'users', `${uidB}.json`);

  try {
    runWithStoreUser(uidA, () => {
      const storeA = loadStore();
      assert.equal(isStoreEmpty(storeA), true);
      storeA.state_items.push({
        id: 1,
        text: 'User A private note',
        scope: 'personal',
        stance: 'fact',
        source_type: 'manual',
        subject_paths: [],
        tags: [],
        updated_at: new Date().toISOString(),
      });
      saveStore(storeA);
    });

    runWithStoreUser(uidB, () => {
      const storeB = loadStore();
      assert.equal(isStoreEmpty(storeB), true);
    });

    runWithStoreUser(null, () => {
      const anon = loadStore();
      assert.equal(isStoreEmpty(anon), true);
    });

    runWithStoreUser(uidA, () => {
      const reloadedA = loadStore();
      assert.equal(reloadedA.state_items.length, 1);
      assert.equal(reloadedA.state_items[0].text, 'User A private note');
    });
  } finally {
    if (fs.existsSync(fileA)) fs.unlinkSync(fileA);
    if (fs.existsSync(fileB)) fs.unlinkSync(fileB);
  }
});
