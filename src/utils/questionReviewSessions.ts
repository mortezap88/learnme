import type {
  ChatMessageMetadata,
  QuestionItem,
  QuestionStage,
} from '../../shared/types';
import { getQuestionStage } from '../../shared/spacedRepetition';
import type { ReviewThoughtsInfo } from '../components/MessageTraceBox';

export interface ReviewChatEntry {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  thoughtInfo?: ReviewThoughtsInfo;
  metadata?: ChatMessageMetadata;
}

export interface QuestionReviewSession {
  messages: ReviewChatEntry[];
  draft: string;
  updatedAt: string;
}

export interface PersistedQuestionReviewState {
  version: 1;
  sessions: Record<string, QuestionReviewSession>;
  activeCardByStage: Partial<Record<QuestionStage, number>>;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

const STORAGE_KEY_PREFIX = 'matn_question_review_sessions_v1:';
const VALID_STAGES = new Set<QuestionStage>([
  'new',
  '2m',
  '20m',
  '2h',
  '1d',
  '3d',
  '1w',
  '2w',
  '1mo',
  'mastered',
]);

export function getQuestionReviewStorageKey(userId?: string | null): string {
  const safeUid = typeof userId === 'string' && userId.trim() ? userId.trim() : 'anon';
  return `${STORAGE_KEY_PREFIX}${safeUid}`;
}

export function createEmptyQuestionReviewState(): PersistedQuestionReviewState {
  return {
    version: 1,
    sessions: {},
    activeCardByStage: {},
  };
}

export function getBrowserStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors (private browsing / restricted context).
  }
  return null;
}

function sanitizeReviewMessage(raw: unknown): ReviewChatEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.role !== 'user' && obj.role !== 'assistant') return null;
  if (typeof obj.text !== 'string') return null;
  const id = typeof obj.id === 'string' && obj.id.trim()
    ? obj.id.trim()
    : `${obj.role === 'user' ? 'u' : 'a'}_${Math.random().toString(36).slice(2, 9)}`;

  const entry: ReviewChatEntry = {
    id,
    role: obj.role,
    text: obj.text,
  };
  if (obj.thoughtInfo && typeof obj.thoughtInfo === 'object') {
    entry.thoughtInfo = obj.thoughtInfo as ReviewThoughtsInfo;
  }
  if (obj.metadata && typeof obj.metadata === 'object') {
    entry.metadata = obj.metadata as ChatMessageMetadata;
  }
  return entry;
}

export function loadQuestionReviewState(
  storage: StorageLike | null,
  userId?: string | null,
): PersistedQuestionReviewState {
  if (!storage) return createEmptyQuestionReviewState();
  try {
    const raw = storage.getItem(getQuestionReviewStorageKey(userId));
    if (!raw) return createEmptyQuestionReviewState();
    const parsed = JSON.parse(raw) as Partial<PersistedQuestionReviewState>;
    if (!parsed || typeof parsed !== 'object') {
      return createEmptyQuestionReviewState();
    }

    const sessions: Record<string, QuestionReviewSession> = {};
    if (parsed.sessions && typeof parsed.sessions === 'object') {
      for (const [cardKey, rawSession] of Object.entries(parsed.sessions)) {
        if (!/^\d+$/.test(cardKey) || !rawSession || typeof rawSession !== 'object') continue;
        const s = rawSession as Partial<QuestionReviewSession>;
        const messages = Array.isArray(s.messages)
          ? s.messages
              .map(sanitizeReviewMessage)
              .filter((m): m is ReviewChatEntry => m !== null)
          : [];
        const draft = typeof s.draft === 'string' ? s.draft : '';
        if (messages.length === 0 && draft.trim().length === 0) continue;
        sessions[cardKey] = {
          messages,
          draft,
          updatedAt:
            typeof s.updatedAt === 'string' && s.updatedAt.trim()
              ? s.updatedAt
              : new Date().toISOString(),
        };
      }
    }

    const activeCardByStage: Partial<Record<QuestionStage, number>> = {};
    if (parsed.activeCardByStage && typeof parsed.activeCardByStage === 'object') {
      for (const [stageKey, cardId] of Object.entries(parsed.activeCardByStage)) {
        if (
          VALID_STAGES.has(stageKey as QuestionStage) &&
          typeof cardId === 'number' &&
          Number.isInteger(cardId) &&
          cardId > 0
        ) {
          activeCardByStage[stageKey as QuestionStage] = cardId;
        }
      }
    }

    return {
      version: 1,
      sessions,
      activeCardByStage,
    };
  } catch {
    return createEmptyQuestionReviewState();
  }
}

function stripHeavyMetadata(
  state: PersistedQuestionReviewState,
): PersistedQuestionReviewState {
  const sessions: Record<string, QuestionReviewSession> = {};
  for (const [key, session] of Object.entries(state.sessions)) {
    sessions[key] = {
      ...session,
      messages: session.messages.map((m) => ({
        id: m.id,
        role: m.role,
        text: m.text,
        ...(m.thoughtInfo ? { thoughtInfo: m.thoughtInfo } : {}),
      })),
    };
  }
  return {
    ...state,
    sessions,
  };
}

export function saveQuestionReviewState(
  storage: StorageLike | null,
  state: PersistedQuestionReviewState,
  userId?: string | null,
): void {
  if (!storage) return;
  const key = getQuestionReviewStorageKey(userId);
  const hasAnySession = Object.keys(state.sessions).length > 0;
  const hasAnyStageCard = Object.keys(state.activeCardByStage).length > 0;
  if (!hasAnySession && !hasAnyStageCard) {
    try {
      storage.removeItem?.(key);
    } catch {
      try {
        storage.setItem(key, JSON.stringify(createEmptyQuestionReviewState()));
      } catch {
        // ignore storage errors
      }
    }
    return;
  }

  try {
    storage.setItem(key, JSON.stringify(state));
  } catch {
    // Fallback if heavy message metadata pushes localStorage over quota:
    // keep every message text, thought summary, and draft intact.
    try {
      storage.setItem(key, JSON.stringify(stripHeavyMetadata(state)));
    } catch {
      // ignore unrecoverable storage quota errors
    }
  }
}

export function getQuestionReviewSession(
  state: PersistedQuestionReviewState,
  cardId: number,
): QuestionReviewSession | undefined {
  return state.sessions[String(cardId)];
}

export function hasSavedReviewSession(
  state: PersistedQuestionReviewState,
  cardId: number,
): boolean {
  const session = state.sessions[String(cardId)];
  if (!session) return false;
  return session.messages.length > 0 || session.draft.trim().length > 0;
}

export function upsertQuestionReviewSession(
  state: PersistedQuestionReviewState,
  cardId: number,
  patch: {
    messages?: ReviewChatEntry[];
    draft?: string;
  },
  nowIso: string = new Date().toISOString(),
): PersistedQuestionReviewState {
  const key = String(cardId);
  const existing = state.sessions[key];
  const nextMessages = patch.messages !== undefined ? patch.messages : existing?.messages ?? [];
  const nextDraft = patch.draft !== undefined ? patch.draft : existing?.draft ?? '';

  if (nextMessages.length === 0 && nextDraft.trim().length === 0) {
    if (!(key in state.sessions)) return state;
    const nextSessions = { ...state.sessions };
    delete nextSessions[key];
    return {
      ...state,
      sessions: nextSessions,
    };
  }

  return {
    ...state,
    sessions: {
      ...state.sessions,
      [key]: {
        messages: nextMessages,
        draft: nextDraft,
        updatedAt: nowIso,
      },
    },
  };
}

export function clearQuestionReviewSession(
  state: PersistedQuestionReviewState,
  cardId: number,
): PersistedQuestionReviewState {
  return clearQuestionReviewSessions(state, [cardId]);
}

export function clearQuestionReviewSessions(
  state: PersistedQuestionReviewState,
  cardIds: number[],
): PersistedQuestionReviewState {
  if (cardIds.length === 0) return state;
  const idSet = new Set(cardIds);
  let sessionsChanged = false;
  const nextSessions = { ...state.sessions };
  for (const id of cardIds) {
    const key = String(id);
    if (key in nextSessions) {
      delete nextSessions[key];
      sessionsChanged = true;
    }
  }

  let stagesChanged = false;
  const nextActive = { ...state.activeCardByStage };
  for (const [stageKey, storedId] of Object.entries(nextActive)) {
    if (typeof storedId === 'number' && idSet.has(storedId)) {
      delete nextActive[stageKey as QuestionStage];
      stagesChanged = true;
    }
  }

  if (!sessionsChanged && !stagesChanged) return state;
  return {
    ...state,
    sessions: nextSessions,
    activeCardByStage: nextActive,
  };
}

export function setActiveCardForStage(
  state: PersistedQuestionReviewState,
  stage: QuestionStage,
  cardId: number | null,
): PersistedQuestionReviewState {
  const current = state.activeCardByStage[stage];
  if (cardId === null) {
    if (current === undefined) return state;
    const nextActive = { ...state.activeCardByStage };
    delete nextActive[stage];
    return {
      ...state,
      activeCardByStage: nextActive,
    };
  }
  if (current === cardId) return state;
  return {
    ...state,
    activeCardByStage: {
      ...state.activeCardByStage,
      [stage]: cardId,
    },
  };
}

export function countSavedSessionsForStage(
  state: PersistedQuestionReviewState,
  questions: QuestionItem[],
  stage: QuestionStage,
): number {
  let count = 0;
  for (const q of questions) {
    if (getQuestionStage(q) === stage && hasSavedReviewSession(state, q.id)) {
      count += 1;
    }
  }
  return count;
}

export function hasUnansweredLastUserMessage(messages: ReviewChatEntry[]): boolean {
  if (messages.length === 0) return false;
  return messages[messages.length - 1].role === 'user';
}

export function resolvePreferredCardIdForStage(
  state: PersistedQuestionReviewState,
  stage: QuestionStage,
  stageQuestions: QuestionItem[],
): number | null {
  const remembered = state.activeCardByStage[stage];
  if (
    typeof remembered === 'number' &&
    stageQuestions.some((q) => q.id === remembered) &&
    hasSavedReviewSession(state, remembered)
  ) {
    return remembered;
  }
  const firstInProgress = stageQuestions.find((q) => hasSavedReviewSession(state, q.id));
  if (firstInProgress && stage === 'mastered') {
    return firstInProgress.id;
  }
  return null;
}
