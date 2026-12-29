import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { createEmptyStore } from '../shared/emptyStore.ts';
import type { LearnerStore, PlanItem, QuestionItem } from '../shared/types.ts';
import {
  buildStoreSyncFingerprints,
  diffStoreFingerprints,
  mergeCloudAndLocalStore,
  type CloudCollectionSnapshot,
} from '../src/services/cloudSyncHelpers.ts';

function makePlan(overrides: Partial<PlanItem> = {}): PlanItem {
  return {
    id: 1,
    text: 'Review notes',
    status: 'open',
    due_at: '2026-12-28T10:00:00.000Z',
    recurrence: 'once',
    reminder_minutes_before: 45,
    reminded_at: null,
    tags: ['study'],
    source_thread_id: null,
    created_at: '2026-12-27T08:00:00.000Z',
    updated_at: '2026-12-27T08:00:00.000Z',
    ...overrides,
  };
}

function makeQuestion(overrides: Partial<QuestionItem> = {}): QuestionItem {
  return {
    id: 1,
    prompt: 'What is Ohm’s law?',
    answer: 'V = I * R',
    source: 'manual',
    subject_paths: ['electronics/basics'],
    tags: ['electronics'],
    stage: 'new',
    repetitions: 0,
    interval_days: 0,
    ease_factor: 2.5,
    lapses: 0,
    due_at: '2026-12-27T08:00:00.000Z',
    last_reviewed_at: null,
    last_grade: null,
    review_history: [],
    created_at: '2026-12-27T08:00:00.000Z',
    updated_at: '2026-12-27T08:00:00.000Z',
    ...overrides,
  };
}

test('PlanItem.completed_at changes trigger a plan sync upsert', () => {
  const openStore = createEmptyStore();
  openStore.plans = [makePlan({ status: 'open' })];

  const doneStore: LearnerStore = {
    ...openStore,
    plans: [
      makePlan({
        status: 'done',
        completed_at: '2026-12-27T09:00:00.000Z',
        last_completed_at: '2026-12-27T09:00:00.000Z',
      }),
    ],
  };

  const diffDone = diffStoreFingerprints(
    buildStoreSyncFingerprints(openStore),
    buildStoreSyncFingerprints(doneStore),
  );
  assert.equal(diffDone.hasAnyChange, true);
  assert.deepEqual(Array.from(diffDone.upsertPlanIds), ['pl_1']);

  const reopenedStore: LearnerStore = {
    ...doneStore,
    plans: [makePlan({ status: 'done', last_completed_at: '2026-12-27T09:00:00.000Z' })],
  };
  const diffCleared = diffStoreFingerprints(
    buildStoreSyncFingerprints(doneStore),
    buildStoreSyncFingerprints(reopenedStore),
  );
  assert.equal(diffCleared.hasAnyChange, true);
  assert.deepEqual(Array.from(diffCleared.upsertPlanIds), ['pl_1']);
});

test('Settings, QuestionItem.stage, and ChatThread.sort_order changes trigger sync diffs', () => {
  const base = createEmptyStore();
  base.questions = [makeQuestion({ stage: 'new' })];
  base.chat_threads = [
    {
      id: 'chat_1',
      title: 'Thread 1',
      sort_order: 0,
      messages: [],
      created_at: '2026-12-27T08:00:00.000Z',
      updated_at: '2026-12-27T08:00:00.000Z',
    },
    {
      id: 'chat_2',
      title: 'Thread 2',
      sort_order: 1,
      messages: [],
      created_at: '2026-12-27T08:01:00.000Z',
      updated_at: '2026-12-27T08:01:00.000Z',
    },
  ];

  const modified: LearnerStore = {
    ...base,
    settings: {
      ...base.settings,
      tts_voice: 'Puck',
      tts_speed: 1.5,
      questions_new_queue_v1: true,
    },
    questions: [makeQuestion({ stage: '2m' })],
    chat_threads: [
      { ...base.chat_threads[0], sort_order: 1, updated_at: '2026-12-27T08:05:00.000Z' },
      { ...base.chat_threads[1], sort_order: 0, updated_at: '2026-12-27T08:05:00.000Z' },
    ],
  };

  const diff = diffStoreFingerprints(
    buildStoreSyncFingerprints(base),
    buildStoreSyncFingerprints(modified),
  );
  assert.equal(diff.settingsChanged, true);
  assert.deepEqual(Array.from(diff.upsertQuestionIds), ['q_1']);
  assert.deepEqual(Array.from(diff.upsertThreadIds).sort(), ['chat_1', 'chat_2']);
});

test('mergeCloudAndLocalStore preserves newer local PlanItem.completed_at and ChatThread.sort_order', () => {
  const cloud = createEmptyStore();
  cloud.settings = { ...cloud.settings, questions_new_queue_v1: true };
  cloud.plans = [makePlan({ status: 'open', updated_at: '2026-12-27T08:00:00.000Z' })];
  cloud.chat_threads = [
    {
      id: 'chat_1',
      title: 'One',
      sort_order: 0,
      messages: [],
      created_at: '2026-12-27T08:00:00.000Z',
      updated_at: '2026-12-27T08:00:00.000Z',
    },
    {
      id: 'chat_2',
      title: 'Two',
      sort_order: 1,
      messages: [],
      created_at: '2026-12-27T08:01:00.000Z',
      updated_at: '2026-12-27T08:01:00.000Z',
    },
  ];

  const local: LearnerStore = {
    ...cloud,
    plans: [
      makePlan({
        status: 'done',
        completed_at: '2026-12-27T09:00:00.000Z',
        last_completed_at: '2026-12-27T09:00:00.000Z',
        updated_at: '2026-12-27T09:00:00.000Z',
      }),
    ],
    chat_threads: [
      { ...cloud.chat_threads[0], sort_order: 1, updated_at: '2026-12-27T09:00:00.000Z' },
      { ...cloud.chat_threads[1], sort_order: 0, updated_at: '2026-12-27T09:00:00.000Z' },
    ],
  };

  const snapshot: CloudCollectionSnapshot = {
    hasSettings: true,
    hasTextbooks: false,
    hasStateItems: false,
    hasPlans: true,
    hasQuestions: false,
    hasSessions: false,
    hasChatThreads: true,
    hasAnyCloudData: true,
  };

  const { merged, needsInitialPush } = mergeCloudAndLocalStore(local, cloud, snapshot);
  assert.equal(needsInitialPush, true);
  assert.equal(merged.plans[0]?.completed_at, '2026-12-27T09:00:00.000Z');
  assert.deepEqual(
    merged.chat_threads.map((t) => t.id),
    ['chat_2', 'chat_1'],
  );
});

test('firestore.rules and firestoreSync.ts include completedAt, new stage, TTS, and sortOrder', () => {
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const syncSrc = fs.readFileSync('src/services/firestoreSync.ts', 'utf8');

  for (const token of ['completedAt', 'questionsNewQueueV1', 'ttsVoice', 'ttsSpeed', 'sortOrder', "'new'"]) {
    assert.ok(rules.includes(token), `firestore.rules missing ${token}`);
  }
  assert.match(rules, /'lastCompletedAt',\s*'completedAt'/);
  assert.ok(syncSrc.includes('completedAt: plan.completed_at'), 'buildPlanPayload missing completedAt');
  assert.ok(syncSrc.includes("'completedAt'"), 'PLAN_OPTIONAL_KEYS missing completedAt');
  assert.ok(syncSrc.includes('completed_at: d.completedAt'), 'pullCloudSnapshot missing completedAt');
});
