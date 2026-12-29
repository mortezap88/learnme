import type { ChatThread } from './types';

function isValidSortOrder(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1_000_000;
}

/**
 * Compares two chat threads for sidebar display.
 * Threads with an explicit manual `sort_order` appear first in ascending order.
 * Unordered threads (including newly created chats) stay sorted by creation date
 * ascending so new chats remain appended at the bottom.
 */
export function compareChatThreads(a: ChatThread, b: ChatThread): number {
  const aHasOrder = isValidSortOrder(a.sort_order);
  const bHasOrder = isValidSortOrder(b.sort_order);

  if (aHasOrder && bHasOrder && a.sort_order !== b.sort_order) {
    return (a.sort_order as number) - (b.sort_order as number);
  }
  if (aHasOrder !== bHasOrder) {
    return aHasOrder ? -1 : 1;
  }

  const aTime = a.created_at || a.last_activity_at || a.updated_at || '';
  const bTime = b.created_at || b.last_activity_at || b.updated_at || '';
  if (aTime !== bTime) {
    return aTime.localeCompare(bTime);
  }
  return a.id.localeCompare(b.id);
}

/** Returns a new array of chat threads sorted by manual order, then creation date. */
export function sortChatThreads(threads: readonly ChatThread[]): ChatThread[] {
  return [...threads].sort(compareChatThreads);
}

/**
 * Moves `draggedId` before or after `targetId` within `currentIds`.
 * Returns `currentIds` unchanged (as a shallow copy) if ids are invalid or order is unchanged.
 */
export function reorderChatThreadIds(
  currentIds: readonly string[],
  draggedId: string,
  targetId: string,
  position: 'before' | 'after',
): string[] {
  if (!draggedId || !targetId || draggedId === targetId) {
    return [...currentIds];
  }
  const fromIdx = currentIds.indexOf(draggedId);
  const targetIdx = currentIds.indexOf(targetId);
  if (fromIdx < 0 || targetIdx < 0) {
    return [...currentIds];
  }

  const next = [...currentIds];
  next.splice(fromIdx, 1);

  const newTargetIdx = next.indexOf(targetId);
  const insertIdx = position === 'before' ? newTargetIdx : newTargetIdx + 1;
  next.splice(insertIdx, 0, draggedId);
  return next;
}

/**
 * Assigns dense 0-based `sort_order` values matching `orderedIds`.
 * Any known thread omitted from `orderedIds` keeps its relative order at the end.
 */
export function applyChatThreadOrder(
  threads: readonly ChatThread[],
  orderedIds: readonly string[],
  nowIso: string = new Date().toISOString(),
): { threads: ChatThread[]; changed: boolean } {
  const byId = new Map<string, ChatThread>();
  for (const t of threads) {
    byId.set(t.id, t);
  }

  const seen = new Set<string>();
  const finalSequence: ChatThread[] = [];

  for (const id of orderedIds) {
    if (typeof id !== 'string' || seen.has(id)) continue;
    const thread = byId.get(id);
    if (!thread) continue;
    seen.add(id);
    finalSequence.push(thread);
  }

  // Append any threads not explicitly listed so nothing is ever lost.
  const remaining = sortChatThreads(threads.filter((t) => !seen.has(t.id)));
  finalSequence.push(...remaining);

  let changed = false;
  const updated = finalSequence.map((thread, idx) => {
    if (thread.sort_order === idx) {
      return thread;
    }
    changed = true;
    return {
      ...thread,
      sort_order: idx,
      // Do not bump updated_at on archived threads when active chats shift around them.
      ...(thread.archived === true ? {} : { updated_at: nowIso }),
    };
  });

  return { threads: updated, changed };
}

/** Returns true if a chat thread has been manually archived. */
export function isChatThreadArchived(thread: Pick<ChatThread, 'archived'> | null | undefined): boolean {
  return thread?.archived === true;
}

/**
 * Splits threads into sorted active chats and archived chats (most recently archived first).
 */
export function splitChatThreadsByArchive(threads: readonly ChatThread[]): {
  active: ChatThread[];
  archived: ChatThread[];
} {
  const active: ChatThread[] = [];
  const archived: ChatThread[] = [];
  for (const thread of threads) {
    if (isChatThreadArchived(thread)) {
      archived.push(thread);
    } else {
      active.push(thread);
    }
  }
  active.sort(compareChatThreads);
  archived.sort((a, b) => {
    const aTime = a.archived_at || a.updated_at || a.last_activity_at || a.created_at || '';
    const bTime = b.archived_at || b.updated_at || b.last_activity_at || b.created_at || '';
    if (aTime !== bTime) {
      return bTime.localeCompare(aTime);
    }
    return a.id.localeCompare(b.id);
  });
  return { active, archived };
}

/**
 * Manually archives or unarchives a single chat thread by id.
 * Returns the updated array (shallow copy when changed), target thread, and whether state changed.
 */
export function applyChatThreadArchive(
  threads: readonly ChatThread[],
  threadId: string,
  archived: boolean,
  nowIso: string = new Date().toISOString(),
): { threads: ChatThread[]; thread: ChatThread | null; changed: boolean } {
  const idx = threads.findIndex((t) => t.id === threadId);
  if (idx < 0) {
    return { threads: [...threads], thread: null, changed: false };
  }
  const current = threads[idx];
  const wasArchived = isChatThreadArchived(current);
  if (wasArchived === archived) {
    return { threads: [...threads], thread: current, changed: false };
  }
  const updatedThread: ChatThread = archived
    ? { ...current, archived: true, archived_at: nowIso, updated_at: nowIso }
    : { ...current, archived: false, archived_at: null, updated_at: nowIso };
  const next = [...threads];
  next[idx] = updatedThread;
  return { threads: next, thread: updatedThread, changed: true };
}

/**
 * Returns the latest relevant timestamp for comparing archive-state edits on a chat thread.
 * When `archived === true`, considers `max(updated_at, archived_at)` so a previously rewound
 * `updated_at` cannot hide a newer archive timestamp.
 */
export function getEffectiveThreadArchiveTs(
  thread: Pick<ChatThread, 'archived' | 'archived_at' | 'updated_at'>,
): string {
  const updated = typeof thread.updated_at === 'string' ? thread.updated_at.trim() : '';
  const archivedAt =
    thread.archived === true && typeof thread.archived_at === 'string'
      ? thread.archived_at.trim()
      : '';
  if (!updated) return archivedAt;
  if (!archivedAt) return updated;
  const uMs = Date.parse(updated);
  const aMs = Date.parse(archivedAt);
  if (Number.isFinite(uMs) && Number.isFinite(aMs)) {
    return aMs > uMs ? archivedAt : updated;
  }
  return archivedAt > updated ? archivedAt : updated;
}

/**
 * Resolves archive-state conflicts while preserving the 3-state `archived` flag:
 * - `true`: explicitly archived
 * - `false`: explicitly restored to active Chats
 * - `undefined`: never explicitly archived or restored (must never override an explicit archive
 *   just because `updated_at` was bumped by reordering, textbook unlinking, or compaction)
 */
export function resolveThreadArchiveConflict(
  local: Pick<ChatThread, 'archived' | 'archived_at' | 'updated_at'>,
  incoming: Pick<ChatThread, 'archived' | 'archived_at' | 'updated_at'>,
): 'local' | 'incoming' | 'none' {
  const localBool = Boolean(local.archived);
  const incomingBool = Boolean(incoming.archived);
  if (localBool === incomingBool) {
    return 'none';
  }
  if (local.archived === undefined && incoming.archived === true) {
    return 'incoming';
  }
  if (incoming.archived === undefined && local.archived === true) {
    return 'local';
  }
  const localTs = getEffectiveThreadArchiveTs(local);
  const incomingTs = getEffectiveThreadArchiveTs(incoming);
  const localMs = Date.parse(localTs);
  const incomingMs = Date.parse(incomingTs);
  if (Number.isFinite(localMs) && Number.isFinite(incomingMs)) {
    return localMs > incomingMs ? 'local' : 'incoming';
  }
  return localTs > incomingTs ? 'local' : 'incoming';
}

