import type { LearnerStore } from './types.ts';

/**
 * Clean empty initial store: no textbooks, state items, plans, questions, sessions, or chats.
 * Every user starts with a blank workspace until they sign in and create or sync data.
 */
export function createEmptyStore(): LearnerStore {
  const nowIso = new Date().toISOString();

  return {
    version: 2,
    next_state_id: 1,
    next_plan_id: 1,
    next_question_id: 1,
    next_session_id: 1,
    active_textbook_id: null,
    active_textbook_ids: [],
    last_activity_at: nowIso,
    settings: {
      retrieval_capacity: 300,
      mode: 'strict',
      selected_model: 'mistral-5-flash',
      steering_preset: 'auto',
      operating_rules:
        'Keep the tone casual, direct, and friendly—skip heavy lectures, formal professor talk, and robotic rule recitations. Highlight blind spots cleanly. Bridge concepts from previous textbooks whenever a sibling path matches.',
      font_scale: 100,
      hide_user_messages: false,
      hide_thoughts: false,
      theme: 'light',
      tts_voice: 'Kore',
      tts_speed: 1,
      questions_new_queue_v1: true,
    },
    textbooks: [],
    state_items: [],
    plans: [],
    questions: [],
    sessions: [],
    active_chat: [],
    chat_threads: [],
    active_thread_id: null,
  };
}

/**
 * Returns true when the store contains zero user-activity records across every collection.
 */
export function isStoreEmpty(store: LearnerStore): boolean {
  return (
    store.textbooks.length === 0 &&
    store.state_items.length === 0 &&
    (store.plans?.length ?? 0) === 0 &&
    store.questions.length === 0 &&
    store.sessions.length === 0 &&
    (store.chat_threads?.length ?? 0) === 0 &&
    store.active_chat.length === 0
  );
}
