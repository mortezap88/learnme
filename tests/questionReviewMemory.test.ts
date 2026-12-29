import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_REVIEW_ATTEMPTS,
  appendReviewAttempt,
  buildAttemptBannerLabel,
  formatAttemptsForPrompt,
  formatAttemptsSummaryForDecision,
  formatReviewLearningNotice,
  resolveQuestionLinkedTextbooks,
  sanitizeReviewAttempt,
} from '../shared/questionReviewMemory.ts';
import { createEmptyStore } from '../shared/emptyStore.ts';
import {
  buildStoreSyncFingerprints,
  diffStoreFingerprints,
  mergeCloudAndLocalStore,
  type CloudCollectionSnapshot,
} from '../src/services/cloudSyncHelpers.ts';
import type { LearnerStore, QuestionItem, Textbook } from '../shared/types.ts';

function makeTextbook(overrides: Partial<Textbook> = {}): Textbook {
  return {
    id: 'tb_1',
    title: 'فصل ۸: معماری RF',
    subject_path: 'electronics/mobile/rf',
    domain_tags: ['rf'],
    content: 'Baseband, RF Transceiver, PA, FEM, antenna switch, coaxial cable.',
    archived: false,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeQuestion(overrides: Partial<QuestionItem> = {}): QuestionItem {
  return {
    id: 42,
    prompt: 'معماری مخابرات موبایل چند طبقه دارد؟',
    answer: '۱. Baseband ۲. RF Transceiver (دوطرفه) ۳. تقویت و مسیر آنتن (PA, FEM, switch, coax).',
    source: 'manual',
    subject_paths: ['electronics/mobile/rf'],
    tags: ['rf'],
    repetitions: 1,
    interval_days: 0,
    ease_factor: 2.5,
    lapses: 0,
    due_at: '2026-12-27T00:00:00.000Z',
    last_reviewed_at: null,
    last_grade: null,
    review_history: [],
    created_at: '2026-12-20T00:00:00.000Z',
    updated_at: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

function makeMinimalStore(questions: QuestionItem[]): LearnerStore {
  const store = createEmptyStore();
  store.questions = questions;
  store.settings = {
    ...store.settings,
    questions_new_queue_v1: true,
  };
  return store;
}

test('resolveQuestionLinkedTextbooks matches explicit ref, exact title tags, and unique chapter tags', () => {
  const tb1 = makeTextbook({ id: 'tb_rf', title: 'فصل ۸: معماری RF' });
  const tb2 = makeTextbook({ id: 'tb_pwr', title: 'Chapter 3: Power Rails' });
  const tb3 = makeTextbook({ id: 'tb_other', title: 'فصل ۵: صدا و اسپیکر' });
  const tbArchived = makeTextbook({ id: 'tb_arch', title: 'فصل ۹: آرشیو', archived: true });
  const tbDupA = makeTextbook({ id: 'tb_dup_a', title: 'Chapter 10: A' });
  const tbDupB = makeTextbook({ id: 'tb_dup_b', title: 'Chapter 10: B' });

  const q = makeQuestion({
    textbook_ref: { textbook_id: 'tb_rf', textbook_title: tb1.title },
    tags: ['rf', 'Chapter 3: Power Rails', 'ch-5', 'ch-9', 'ch-10'],
  });

  const resolved = resolveQuestionLinkedTextbooks(q, [tb1, tb2, tb3, tbArchived, tbDupA, tbDupB]);
  assert.deepEqual(
    resolved.map((r) => [r.textbook.id, r.matchReason]),
    [
      ['tb_rf', 'linked_ref'],
      ['tb_pwr', 'exact_tag'],
      ['tb_other', 'chapter_tag'],
    ],
  );
});

test('sanitizeReviewAttempt cleans bullets, deduplicates, and supplies fallback summary', () => {
  const attempt = sanitizeReviewAttempt(
    {
      summary: '   ',
      understood: ['- Baseband', 'baseband', '• RF Transceiver'],
      missed: ['PA/FEM/antenna switch', 'bidirectional conversion'],
    },
    '20m',
    '2026-12-27T10:00:00.000Z',
    'att_fixed',
  );
  assert.equal(attempt.id, 'att_fixed');
  assert.equal(attempt.stage_after, '20m');
  assert.deepEqual(attempt.understood, ['Baseband', 'RF Transceiver']);
  assert.deepEqual(attempt.missed, ['PA/FEM/antenna switch', 'bidirectional conversion']);
  assert.match(attempt.summary, /Baseband/);
  assert.match(attempt.summary, /PA\/FEM\/antenna switch/);
});

test('appendReviewAttempt stays immutable and caps at MAX_REVIEW_ATTEMPTS', () => {
  let q = makeQuestion();
  for (let i = 1; i <= MAX_REVIEW_ATTEMPTS + 5; i += 1) {
    const att = sanitizeReviewAttempt(
      { summary: `Attempt ${i}`, understood: [], missed: [`gap-${i}`] },
      '2m',
      `2026-12-27T10:${String(i).padStart(2, '0')}:00.000Z`,
      `att_${i}`,
    );
    q = appendReviewAttempt(q, att);
  }
  assert.equal(q.review_attempts?.length, MAX_REVIEW_ATTEMPTS);
  assert.equal(q.review_attempts?.[0].id, 'att_6');
  assert.equal(q.review_attempts?.[MAX_REVIEW_ATTEMPTS - 1].id, `att_${MAX_REVIEW_ATTEMPTS + 5}`);
});

test('banner labels, prompt formatters, and learning notices match expectations', () => {
  assert.equal(buildAttemptBannerLabel(0), '');
  assert.equal(buildAttemptBannerLabel(1), 'Last attempt considered');
  assert.equal(buildAttemptBannerLabel(4), 'Last 4 attempts considered');

  const attempts = [
    sanitizeReviewAttempt(
      {
        summary: 'Missed antenna path terms.',
        understood: ['Baseband'],
        missed: ['FEM', 'bidirectional'],
      },
      '2m',
      '2026-12-27T08:00:00.000Z',
      'att_1',
    ),
  ];
  const decisionSummary = formatAttemptsSummaryForDecision(attempts);
  assert.match(decisionSummary, /Attempt #1/);
  assert.match(decisionSummary, /FEM/);

  const promptBlock = formatAttemptsForPrompt(attempts);
  assert.match(promptBlock, /2026-12-27/);
  assert.match(promptBlock, /Understood: Baseband/);
  assert.match(promptBlock, /Missed \/ struggled with: FEM \| bidirectional/);

  assert.equal(
    formatReviewLearningNotice(2, { added: 1, updated: 1, removed: 0 }),
    'Learned from attempt #2 · My State: 1 added, 1 updated.',
  );
  assert.equal(
    formatReviewLearningNotice(1, { added: 0, updated: 0, removed: 0 }),
    'Learned from attempt #1.',
  );
});

test('cloud sync diff detects review_attempts changes and merge backfills missing attempts', () => {
  const attempt = sanitizeReviewAttempt(
    { summary: 'Forgot FEM', understood: ['Baseband'], missed: ['FEM'] },
    '2m',
    '2026-12-27T09:00:00.000Z',
    'att_sync_1',
  );
  const qBase = makeQuestion({ id: 7, updated_at: '2026-12-27T09:00:00.000Z' });
  const qWithAttempt = appendReviewAttempt(qBase, attempt);

  const diff = diffStoreFingerprints(
    buildStoreSyncFingerprints(makeMinimalStore([qBase])),
    buildStoreSyncFingerprints(makeMinimalStore([qWithAttempt])),
  );
  assert.equal(diff.hasAnyChange, true);
  assert.deepEqual(Array.from(diff.upsertQuestionIds), ['q_7']);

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
  const { merged, needsInitialPush } = mergeCloudAndLocalStore(
    makeMinimalStore([qWithAttempt]),
    makeMinimalStore([qBase]),
    snapshot,
  );
  assert.equal(needsInitialPush, true);
  assert.equal(merged.questions[0].review_attempts?.length, 1);
  assert.equal(merged.questions[0].review_attempts?.[0].id, 'att_sync_1');
});

test('static contracts: Firestore sync, same-person review pipeline, Thoughts trace, and no mic button', () => {
  const root = process.cwd();
  const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  const blueprint = fs.readFileSync(path.join(root, 'firebase-blueprint.json'), 'utf8');
  const firestoreSync = fs.readFileSync(path.join(root, 'src/services/firestoreSync.ts'), 'utf8');
  const gemini = fs.readFileSync(path.join(root, 'server/gemini.ts'), 'utf8');
  const questionsView = fs.readFileSync(path.join(root, 'src/components/QuestionsView.tsx'), 'utf8');

  assert.match(rules, /'reviewAttemptsJson'/);
  assert.match(rules, /isOptionalString\(data, 'reviewAttemptsJson', 25000\)/);
  assert.match(blueprint, /"reviewAttemptsJson"/);
  assert.match(firestoreSync, /serializeReviewAttempts/);
  assert.match(firestoreSync, /reviewAttemptsJson/);

  assert.match(gemini, /resolveQuestionLinkedTextbooks/);
  assert.match(gemini, /buildTriStateSystemInstruction/);
  assert.match(gemini, /name: 'Question & Answer Focus'/);
  assert.match(gemini, /name: 'Previous Attempts'/);
  assert.match(gemini, /name: 'Textbook Feed'/);
  assert.match(gemini, /name: 'My State Retrieval'/);
  assert.match(gemini, /name: 'Decision 2 Routing'/);

  assert.match(questionsView, /<MessageTraceBox/);
  assert.match(questionsView, /review-attempts-toggle/);
  assert.match(questionsView, /review-learning-indicator/);
  assert.doesNotMatch(questionsView, /Mic\b|useVoice|SpeechRecognition|getUserMedia/);
});
