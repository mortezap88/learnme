import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyStore } from '../shared/emptyStore.ts';
import {
  applyQuestionStage,
  countNewQuestions,
  createQuestionItem,
  getQuestionStage,
  isQuestionDue,
  isValidQuestionStage,
  migrateQuestionsToNewQueue,
  QUESTION_STAGES,
  summarizeQuestionQueue,
  summarizeQuestionStages,
} from '../shared/spacedRepetition.ts';
import { mergeCloudAndLocalStore, type CloudCollectionSnapshot } from '../src/services/cloudSyncHelpers.ts';

test('new questions start in New Items stage, outside all 9 timed stage boxes', () => {
  const now = new Date('2026-12-27T08:00:00.000Z');
  const q = createQuestionItem({
    id: 1,
    prompt: 'What is PP_VDD_MAIN?',
    answer: 'Primary system power rail.',
    source: 'manual',
    subject_paths: [],
    tags: [],
    now,
  });

  assert.equal(isValidQuestionStage('new'), true);
  assert.equal(getQuestionStage(q), 'new');
  assert.equal(isQuestionDue(q, now), false);
  assert.equal(countNewQuestions([q]), 1);
  assert.equal(QUESTION_STAGES.some((s) => s.id === 'new'), false);

  const stageSummary = summarizeQuestionStages([q], now);
  assert.equal(stageSummary.reduce((sum, s) => sum + s.total, 0), 0);

  const queue = summarizeQuestionQueue([q], now);
  assert.equal(queue.total, 1);
  assert.equal(queue.newCount, 1);
  assert.equal(queue.due, 0);
});

test('migrateQuestionsToNewQueue moves existing 2m/timed questions into New Items without losing content', () => {
  const oldTime = '2026-12-20T10:00:00.000Z';
  const migrateTime = '2026-12-27T09:00:00.000Z';
  const existing2m = {
    ...createQuestionItem({
      id: 1,
      prompt: 'Q1',
      answer: 'A1',
      hint: 'H1',
      source: 'textbook_extracted',
      subject_paths: ['electronics/power'],
      tags: ['pmic'],
      now: new Date(oldTime),
    }),
    stage: '2m' as const,
    repetitions: 1,
    lapses: 2,
    last_reviewed_at: oldTime,
    last_grade: 'again' as const,
  };
  const existing2h = applyQuestionStage(
    createQuestionItem({
      id: 2,
      prompt: 'Q2',
      answer: 'A2',
      source: 'manual',
      subject_paths: [],
      tags: [],
      now: new Date(oldTime),
    }),
    '2h',
    new Date(oldTime),
  );

  const { questions, changed } = migrateQuestionsToNewQueue([existing2m, existing2h], migrateTime);
  assert.equal(changed, true);
  assert.equal(countNewQuestions(questions), 2);
  assert.equal(questions[0].prompt, 'Q1');
  assert.equal(questions[0].answer, 'A1');
  assert.equal(questions[0].hint, 'H1');
  assert.equal(questions[0].lapses, 0);
  assert.equal(questions[0].repetitions, 0);
  assert.equal(questions[0].last_reviewed_at, null);
  assert.equal(questions[0].last_grade, null);
  assert.equal(questions[0].updated_at, migrateTime);
  assert.equal(summarizeQuestionStages(questions, new Date(migrateTime)).reduce((s, b) => s + b.total, 0), 0);

  // Re-running migration on already migrated questions is a no-op
  const second = migrateQuestionsToNewQueue(questions, '2026-12-28T00:00:00.000Z');
  assert.equal(second.changed, false);
});

test('mergeCloudAndLocalStore migrates legacy cloud questions once, then preserves triaged stages', () => {
  const now = new Date('2026-12-27T08:00:00.000Z');
  const snapshot: CloudCollectionSnapshot = {
    hasSettings: true,
    hasTextbooks: false,
    hasStateItems: false,
    hasPlans: false,
    hasQuestions: true,
    hasSessions: false,
    hasChatThreads: false,
    hasAnyCloudData: true,
  };

  const legacyCloud = createEmptyStore();
  legacyCloud.settings = { ...legacyCloud.settings, questions_new_queue_v1: false };
  legacyCloud.questions = [
    {
      ...createQuestionItem({
        id: 1,
        prompt: 'Legacy Q',
        answer: 'Legacy A',
        source: 'manual',
        subject_paths: [],
        tags: [],
        now,
      }),
      stage: '2m',
    },
  ];

  const firstMerge = mergeCloudAndLocalStore(createEmptyStore(), legacyCloud, snapshot);
  assert.equal(firstMerge.merged.settings.questions_new_queue_v1, true);
  assert.equal(getQuestionStage(firstMerge.merged.questions[0]), 'new');
  assert.equal(firstMerge.needsInitialPush, true);

  // After migration flag is persisted, moving a card to 20m is respected on future syncs
  const triagedCloud = createEmptyStore();
  triagedCloud.settings = { ...triagedCloud.settings, questions_new_queue_v1: true };
  triagedCloud.questions = [applyQuestionStage(firstMerge.merged.questions[0], '20m', now)];

  const secondMerge = mergeCloudAndLocalStore(createEmptyStore(), triagedCloud, snapshot);
  assert.equal(getQuestionStage(secondMerge.merged.questions[0]), '20m');
  assert.equal(secondMerge.needsInitialPush, false);
});
