import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  clearQuestionReviewSession,
  clearQuestionReviewSessions,
  countSavedSessionsForStage,
  createEmptyQuestionReviewState,
  getQuestionReviewSession,
  getQuestionReviewStorageKey,
  hasSavedReviewSession,
  hasUnansweredLastUserMessage,
  loadQuestionReviewState,
  resolvePreferredCardIdForStage,
  saveQuestionReviewState,
  setActiveCardForStage,
  upsertQuestionReviewSession,
  type StorageLike,
} from '../src/utils/questionReviewSessions.ts';
import type { QuestionItem } from '../shared/types.ts';

class MemoryStorage implements StorageLike {
  data = new Map<string, string>();
  failQuotaOnFull = false;

  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.failQuotaOnFull && value.includes('"metadata"')) {
      throw new Error('QuotaExceededError');
    }
    this.data.set(key, value);
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }
}

function makeQuestion(id: number, stage: QuestionItem['stage'] = '2m'): QuestionItem {
  return {
    id,
    prompt: `Question ${id}`,
    answer: `Answer ${id}`,
    source: 'manual',
    subject_paths: [],
    tags: [],
    stage,
    repetitions: 0,
    interval_days: 0,
    ease_factor: 2.5,
    lapses: 0,
    due_at: '2026-12-27T00:00:00.000Z',
    last_reviewed_at: null,
    last_grade: null,
    review_history: [],
    created_at: '2026-12-20T00:00:00.000Z',
    updated_at: '2026-12-20T00:00:00.000Z',
  };
}

test('persists full question review conversation and draft across reload', () => {
  const storage = new MemoryStorage();
  let state = createEmptyQuestionReviewState();
  state = upsertQuestionReviewSession(
    state,
    7,
    {
      messages: [
        { id: 'u_1', role: 'user', text: 'First attempt answer' },
        {
          id: 'a_1',
          role: 'assistant',
          text: 'Good start — explain the transceiver step too.',
          thoughtInfo: { modelUsed: 'Mistral 5 Flash', generationLatencyMs: 420 },
        },
      ],
      draft: 'The transceiver converts both ways',
    },
    '2026-12-27T12:00:00.000Z',
  );
  state = setActiveCardForStage(state, '2m', 7);
  saveQuestionReviewState(storage, state, 'user_1');

  const reloaded = loadQuestionReviewState(storage, 'user_1');
  const session = getQuestionReviewSession(reloaded, 7);
  assert.ok(session);
  assert.equal(session.messages.length, 2);
  assert.equal(session.messages[0].text, 'First attempt answer');
  assert.equal(session.messages[1].thoughtInfo?.modelUsed, 'Mistral 5 Flash');
  assert.equal(session.draft, 'The transceiver converts both ways');
  assert.equal(reloaded.activeCardByStage['2m'], 7);
});

test('detects interrupted unanswered user message when power cuts mid-reply', () => {
  assert.equal(hasUnansweredLastUserMessage([]), false);
  assert.equal(
    hasUnansweredLastUserMessage([{ id: 'u_1', role: 'user', text: 'My answer' }]),
    true,
  );
  assert.equal(
    hasUnansweredLastUserMessage([
      { id: 'u_1', role: 'user', text: 'My answer' },
      { id: 'a_1', role: 'assistant', text: 'Feedback' },
    ]),
    false,
  );
});

test('clears session and stage pointer only when explicitly completed or deleted', () => {
  let state = createEmptyQuestionReviewState();
  state = upsertQuestionReviewSession(state, 10, {
    messages: [{ id: 'u_1', role: 'user', text: 'Answer' }],
    draft: 'Follow up',
  });
  state = upsertQuestionReviewSession(state, 11, {
    messages: [{ id: 'u_2', role: 'user', text: 'Other card' }],
  });
  state = setActiveCardForStage(state, '20m', 10);

  const afterClear = clearQuestionReviewSession(state, 10);
  assert.equal(hasSavedReviewSession(afterClear, 10), false);
  assert.equal(afterClear.activeCardByStage['20m'], undefined);
  assert.equal(hasSavedReviewSession(afterClear, 11), true);

  const afterBulk = clearQuestionReviewSessions(afterClear, [11]);
  assert.equal(hasSavedReviewSession(afterBulk, 11), false);
});

test('auto-prunes empty untouched card entries when both messages and draft are blank', () => {
  let state = upsertQuestionReviewSession(createEmptyQuestionReviewState(), 3, {
    draft: 'half typed',
  });
  assert.equal(hasSavedReviewSession(state, 3), true);

  state = upsertQuestionReviewSession(state, 3, { draft: '   ' });
  assert.equal(hasSavedReviewSession(state, 3), false);
  assert.equal(Object.keys(state.sessions).length, 0);
});

test('isolates saved question sessions per user account', () => {
  const storage = new MemoryStorage();
  const stateA = upsertQuestionReviewSession(createEmptyQuestionReviewState(), 1, {
    draft: 'User A secret draft',
  });
  saveQuestionReviewState(storage, stateA, 'alice');

  assert.equal(getQuestionReviewStorageKey('alice') !== getQuestionReviewStorageKey('bob'), true);
  assert.equal(loadQuestionReviewState(storage, 'bob').sessions['1'], undefined);
  assert.equal(loadQuestionReviewState(storage, null).sessions['1'], undefined);
  assert.equal(
    getQuestionReviewSession(loadQuestionReviewState(storage, 'alice'), 1)?.draft,
    'User A secret draft',
  );
});

test('recovers safely from corrupted JSON and drops invalid entries', () => {
  const storage = new MemoryStorage();
  const key = getQuestionReviewStorageKey('u1');
  storage.setItem(key, '{not valid json');
  assert.deepEqual(loadQuestionReviewState(storage, 'u1'), createEmptyQuestionReviewState());

  storage.setItem(
    key,
    JSON.stringify({
      version: 1,
      sessions: {
        bad_key: { messages: [{ id: 'u1', role: 'user', text: 'x' }], draft: '' },
        '5': {
          messages: [
            { id: 'ok', role: 'user', text: 'Valid message' },
            { id: 'bad', role: 'system', text: 'Ignored' },
          ],
          draft: 'Kept draft',
          updatedAt: '2026-12-27T00:00:00.000Z',
        },
      },
      activeCardByStage: { '2m': 5, invalid_stage: 9 },
    }),
  );
  const loaded = loadQuestionReviewState(storage, 'u1');
  assert.deepEqual(Object.keys(loaded.sessions), ['5']);
  assert.equal(loaded.sessions['5'].messages.length, 1);
  assert.equal(loaded.sessions['5'].draft, 'Kept draft');
  assert.deepEqual(loaded.activeCardByStage, { '2m': 5 });
});

test('falls back to stripping heavy metadata on quota error while preserving text and drafts', () => {
  const storage = new MemoryStorage();
  storage.failQuotaOnFull = true;
  const state = upsertQuestionReviewSession(createEmptyQuestionReviewState(), 42, {
    messages: [
      { id: 'u_1', role: 'user', text: 'User answer survives quota' },
      {
        id: 'a_1',
        role: 'assistant',
        text: 'Assistant reply survives quota',
        thoughtInfo: { modelUsed: 'Mistral 5 Flash' },
        metadata: { huge: true } as never,
      },
    ],
    draft: 'Unsent draft survives quota',
  });

  saveQuestionReviewState(storage, state, 'u_quota');
  const reloaded = loadQuestionReviewState(storage, 'u_quota');
  const session = getQuestionReviewSession(reloaded, 42);
  assert.ok(session);
  assert.equal(session.messages[0].text, 'User answer survives quota');
  assert.equal(session.messages[1].text, 'Assistant reply survives quota');
  assert.equal(session.messages[1].metadata, undefined);
  assert.equal(session.messages[1].thoughtInfo?.modelUsed, 'Mistral 5 Flash');
  assert.equal(session.draft, 'Unsent draft survives quota');
});

test('counts saved sessions per stage and restores remembered interrupted card', () => {
  const questions = [makeQuestion(1, '2m'), makeQuestion(2, '2m'), makeQuestion(3, '1d')];
  let state = createEmptyQuestionReviewState();
  state = upsertQuestionReviewSession(state, 2, { draft: 'Mid answer on Q2' });
  state = upsertQuestionReviewSession(state, 3, {
    messages: [{ id: 'u_1', role: 'user', text: 'Q3 attempt' }],
  });
  state = setActiveCardForStage(state, '2m', 2);

  assert.equal(countSavedSessionsForStage(state, questions, '2m'), 1);
  assert.equal(countSavedSessionsForStage(state, questions, '1d'), 1);
  assert.equal(countSavedSessionsForStage(state, questions, '20m'), 0);
  assert.equal(resolvePreferredCardIdForStage(state, '2m', questions.slice(0, 2)), 2);

  // If the card moved out of the stage, do not return a stale ID.
  assert.equal(resolvePreferredCardIdForStage(state, '2m', [questions[0]]), null);
});

test('static contract: ChatWorkspace does not swallow stage-move errors before clearing chat', () => {
  const root = process.cwd();
  const cw = fs.readFileSync(path.join(root, 'src/components/ChatWorkspace.tsx'), 'utf8');
  const qv = fs.readFileSync(path.join(root, 'src/components/QuestionsView.tsx'), 'utf8');
  assert.match(cw, /hadLearnError/);
  assert.match(cw, /userId=\{cloudSync\.user\?\.uid \?\? null\}/);
  assert.match(qv, /saveQuestionReviewState/);
  assert.match(qv, /clearQuestionReviewSession/);
  assert.match(qv, /review-interrupted-reply/);
});
