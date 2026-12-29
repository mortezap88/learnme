import type { LearnerStore } from '../shared/types.ts';
import { createEmptyStore } from '../shared/emptyStore.ts';

/**
 * Clean empty initial store: no textbooks, state items, questions, sessions, or chats.
 * Users can start from scratch or import a JSON backup from Settings after signing in.
 */
export function createSeedStore(): LearnerStore {
  return createEmptyStore();
}
