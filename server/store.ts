import fs from 'fs';
import path from 'path';
import type { ChatThread, LearnerStore } from '../shared/types.ts';
import { normalizeChatModelId } from '../shared/learnerLogic.ts';
import {
  reconcileQuestionTagsWithTextbooks,
  reconcileStateTagsWithTextbooks,
} from '../shared/tagging.ts';
import { migrateQuestionsToNewQueue } from '../shared/spacedRepetition.ts';
import { sortChatThreads } from '../shared/chatOrder.ts';
import { createSeedStore } from './seed.ts';
import { getActiveStoreUserId, isValidFirebaseUid } from './auth.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const USERS_DIR = path.join(DATA_DIR, 'users');

function resolveStorePathForUser(uid: string): string {
  if (!isValidFirebaseUid(uid)) {
    throw new Error('Invalid user identifier.');
  }
  return path.join(USERS_DIR, `${uid}.json`);
}

function ensureUsersDir() {
  if (!fs.existsSync(USERS_DIR)) {
    fs.mkdirSync(USERS_DIR, { recursive: true });
  }
}

function normalizeLoadedStore(parsed: Partial<LearnerStore>): LearnerStore {
  const seed = createSeedStore();
  const legacyChat = Array.isArray(parsed.active_chat) ? parsed.active_chat : [];
  const nowIso = new Date().toISOString();
  const legacyActiveIds = Array.isArray(parsed.active_textbook_ids)
    ? parsed.active_textbook_ids.filter((id): id is string => typeof id === 'string')
    : parsed.active_textbook_id
      ? [parsed.active_textbook_id]
      : [];
  let chatThreads: ChatThread[] = Array.isArray(parsed.chat_threads)
    ? parsed.chat_threads
        .filter((t) => t && typeof t.id === 'string' && Array.isArray(t.messages))
        .map((t) => {
          const ids = Array.isArray(t.textbook_ids)
            ? t.textbook_ids.filter((id): id is string => typeof id === 'string')
            : t.textbook_id
              ? [t.textbook_id]
              : [];
          const markers = Array.isArray(t.interpretation_markers)
            ? t.interpretation_markers.filter(
                (m) =>
                  m &&
                  typeof m === 'object' &&
                  typeof m.id === 'string' &&
                  typeof m.after_message_id === 'string' &&
                  typeof m.session_id === 'number' &&
                  typeof m.timestamp === 'string',
              )
            : [];
          const rawSummary = t.compacted_summary;
          const compactedSummary =
            rawSummary &&
            typeof rawSummary === 'object' &&
            typeof rawSummary.text === 'string' &&
            rawSummary.text.trim() &&
            typeof rawSummary.session_id === 'number' &&
            typeof rawSummary.updated_at === 'string'
              ? {
                  text: rawSummary.text.trim(),
                  updated_at: rawSummary.updated_at,
                  session_id: rawSummary.session_id,
                  compacted_message_count:
                    typeof rawSummary.compacted_message_count === 'number' &&
                    rawSummary.compacted_message_count >= 0
                      ? rawSummary.compacted_message_count
                      : 0,
                  ...(typeof rawSummary.original_tokens === 'number' &&
                  Number.isFinite(rawSummary.original_tokens) &&
                  rawSummary.original_tokens >= 0
                    ? { original_tokens: rawSummary.original_tokens }
                    : {}),
                  ...(rawSummary.original_tokens_partial === true
                    ? { original_tokens_partial: true }
                    : {}),
                  ...(typeof rawSummary.compacted_tokens === 'number' &&
                  Number.isFinite(rawSummary.compacted_tokens) &&
                  rawSummary.compacted_tokens >= 0
                    ? { compacted_tokens: rawSummary.compacted_tokens }
                    : {}),
                  ...(rawSummary.auto ? { auto: true } : {}),
                }
              : undefined;
          const lastMsgTs = t.messages[t.messages.length - 1]?.timestamp;
          return {
            ...t,
            textbook_ids: ids,
            textbook_id: ids[0] ?? null,
            last_activity_at:
              typeof t.last_activity_at === 'string'
                ? t.last_activity_at
                : typeof lastMsgTs === 'string'
                  ? lastMsgTs
                  : t.updated_at,
            ...(t.archived === true
              ? {
                  archived: true,
                  ...(typeof t.archived_at === 'string' && t.archived_at.trim()
                    ? { archived_at: t.archived_at }
                    : {}),
                }
              : t.archived === false
                ? { archived: false }
                : {}),
            ...(typeof t.interpreted_through_message_id === 'string'
              ? { interpreted_through_message_id: t.interpreted_through_message_id }
              : {}),
            ...(compactedSummary ? { compacted_summary: compactedSummary } : {}),
            interpretation_markers: markers,
          };
        })
    : [];
  if (chatThreads.length === 0 && legacyChat.length > 0) {
    const firstUser = legacyChat.find((m) => m.role === 'user' && m.text.trim());
    chatThreads = [
      {
        id: `chat_${Date.now()}`,
        title: firstUser ? firstUser.text.trim().slice(0, 42) : 'Previous chat',
        textbook_id: legacyActiveIds[0] ?? null,
        textbook_ids: legacyActiveIds,
        messages: legacyChat,
        last_activity_at: legacyChat[legacyChat.length - 1]?.timestamp ?? nowIso,
        interpretation_markers: [],
        created_at: legacyChat[0]?.timestamp ?? nowIso,
        updated_at: legacyChat[legacyChat.length - 1]?.timestamp ?? nowIso,
      },
    ];
  }
  chatThreads = sortChatThreads(chatThreads);
  const nonArchivedThreads = chatThreads.filter((t) => !t.archived);
  const activeThreadId =
    typeof parsed.active_thread_id === 'string' &&
    chatThreads.some((t) => t.id === parsed.active_thread_id)
      ? parsed.active_thread_id
      : nonArchivedThreads[nonArchivedThreads.length - 1]?.id ??
        chatThreads[chatThreads.length - 1]?.id ??
        null;
  const activeThread = activeThreadId
    ? chatThreads.find((t) => t.id === activeThreadId)
    : undefined;
  const activeTextbookIds = activeThread
    ? activeThread.textbook_ids ?? []
    : legacyActiveIds;
  const activeTextbookId = activeTextbookIds[0] ?? null;

  const rawTextbooks = Array.isArray(parsed.textbooks) ? parsed.textbooks : [];
  const rawQuestions = Array.isArray(parsed.questions) ? parsed.questions : [];
  const rawStateItems = Array.isArray(parsed.state_items) ? parsed.state_items : [];
  const reconciled = reconcileQuestionTagsWithTextbooks(rawQuestions, rawTextbooks);
  const reconciledState = reconcileStateTagsWithTextbooks(rawStateItems, rawTextbooks);
  const alreadyMigratedQuestions = Boolean(parsed.settings?.questions_new_queue_v1);
  const migratedQuestions = alreadyMigratedQuestions
    ? { questions: reconciled.questions, changed: false }
    : migrateQuestionsToNewQueue(reconciled.questions, nowIso);

  const rawPlans = Array.isArray(parsed.plans)
    ? parsed.plans
        .filter((p) => p && typeof p.id === 'number' && typeof p.text === 'string')
        .map((p) => ({
          ...p,
          recurrence:
            p.recurrence === 'daily' ||
            p.recurrence === 'weekly' ||
            p.recurrence === 'monthly' ||
            p.recurrence === 'yearly'
              ? p.recurrence
              : ('once' as const),
          reminder_minutes_before:
            p.reminder_minutes_before === null
              ? null
              : typeof p.reminder_minutes_before === 'number' &&
                  Number.isFinite(p.reminder_minutes_before)
                ? p.reminder_minutes_before
                : 45,
        }))
    : [];
  const maxPlanId = rawPlans.reduce((max, p) => Math.max(max, p.id), 0);
  const nextPlanId =
    typeof parsed.next_plan_id === 'number' && parsed.next_plan_id > maxPlanId
      ? parsed.next_plan_id
      : maxPlanId + 1;

  return {
    version: 2,
    next_state_id: typeof parsed.next_state_id === 'number' ? parsed.next_state_id : seed.next_state_id,
    state_items: reconciledState.items,
    next_plan_id: nextPlanId,
    plans: rawPlans,
    next_question_id: typeof parsed.next_question_id === 'number' ? parsed.next_question_id : 1,
    questions: migratedQuestions.questions,
    textbooks: rawTextbooks,
    active_textbook_id: activeTextbookId,
    active_textbook_ids: activeTextbookIds,
    next_session_id: typeof parsed.next_session_id === 'number' ? parsed.next_session_id : 1,
    sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
    active_chat: activeThread ? activeThread.messages : [],
    chat_threads: chatThreads,
    active_thread_id: activeThreadId,
    last_activity_at: typeof parsed.last_activity_at === 'string' ? parsed.last_activity_at : nowIso,
    settings: {
      ...seed.settings,
      ...(parsed.settings ?? {}),
      selected_model: normalizeChatModelId(parsed.settings?.selected_model),
      questions_new_queue_v1: true,
    },
  };
}

/**
 * Loads the isolated store for the currently authenticated user.
 * When signed out (no active uid), always returns a fresh empty store and never touches disk.
 */
export function loadStore(uidOverride?: string | null): LearnerStore {
  const uid = uidOverride !== undefined ? uidOverride : getActiveStoreUserId();
  if (!uid || !isValidFirebaseUid(uid)) {
    return createSeedStore();
  }

  const storePath = resolveStorePathForUser(uid);
  if (!fs.existsSync(storePath)) {
    return createSeedStore();
  }

  try {
    const raw = fs.readFileSync(storePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<LearnerStore>;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.state_items)) {
      return createSeedStore();
    }
    return normalizeLoadedStore(parsed);
  } catch {
    return createSeedStore();
  }
}

/**
 * Persists the store only for an authenticated user (scoped by UID).
 * Refuses to write anything when unauthenticated.
 */
export function saveStore(store: LearnerStore, uidOverride?: string | null): void {
  const uid = uidOverride !== undefined ? uidOverride : getActiveStoreUserId();
  if (!uid || !isValidFirebaseUid(uid)) {
    throw new Error('Authentication is required to save changes.');
  }

  ensureUsersDir();
  const storePath = resolveStorePathForUser(uid);
  store.last_activity_at = new Date().toISOString();
  const tmpPath = `${storePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmpPath, storePath);
}
