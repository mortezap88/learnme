import type { ChatThread, InterpretationMarker } from './types';

/**
 * Removes a single message from a chat thread while keeping interpretation
 * markers and the interpreted_through_message_id cursor consistent.
 */
export function removeMessageFromThread(
  thread: ChatThread,
  messageId: string,
  nowIso: string = new Date().toISOString(),
): { thread: ChatThread; removed: boolean } {
  const idx = thread.messages.findIndex((m) => m.id === messageId);
  if (idx < 0) {
    return { thread, removed: false };
  }

  const prevMsgId = idx > 0 ? thread.messages[idx - 1].id : null;
  const nextMessages = thread.messages.filter((m) => m.id !== messageId);

  let nextMarkers: InterpretationMarker[] | undefined = thread.interpretation_markers;
  if (Array.isArray(thread.interpretation_markers) && thread.interpretation_markers.length > 0) {
    const reanchored: InterpretationMarker[] = [];
    for (const marker of thread.interpretation_markers) {
      if (marker.after_message_id !== messageId) {
        reanchored.push(marker);
        continue;
      }
      if (prevMsgId) {
        reanchored.push({ ...marker, after_message_id: prevMsgId });
      }
      // If the deleted message was the very first message, drop the orphaned marker.
    }
    nextMarkers = reanchored;
  }

  const updatedThread: ChatThread = {
    ...thread,
    messages: nextMessages,
    ...(nextMarkers !== undefined ? { interpretation_markers: nextMarkers } : {}),
    updated_at: nowIso,
  };

  if (thread.interpreted_through_message_id === messageId) {
    if (prevMsgId) {
      updatedThread.interpreted_through_message_id = prevMsgId;
    } else {
      delete updatedThread.interpreted_through_message_id;
    }
  }

  const lastMsgTs = nextMessages[nextMessages.length - 1]?.timestamp;
  if (lastMsgTs) {
    updatedThread.last_activity_at = lastMsgTs;
  }

  return { thread: updatedThread, removed: true };
}

/**
 * Truncates a thread starting at the given message ID (inclusive by default),
 * removing that message and everything after it while keeping interpretation
 * markers and the interpreted_through_message_id cursor consistent.
 */
export function truncateThreadFromMessage(
  thread: ChatThread,
  messageId: string,
  options?: { inclusive?: boolean },
  nowIso: string = new Date().toISOString(),
): { thread: ChatThread; removedMessageIds: string[]; removed: boolean } {
  const idx = thread.messages.findIndex((m) => m.id === messageId);
  if (idx < 0) {
    return { thread, removedMessageIds: [], removed: false };
  }

  const inclusive = options?.inclusive !== false;
  const cutIndex = inclusive ? idx : idx + 1;
  const nextMessages = thread.messages.slice(0, cutIndex);
  const removedMessageIds = thread.messages.slice(cutIndex).map((m) => m.id);
  const removedSet = new Set(removedMessageIds);
  const lastKeptMsg = nextMessages[nextMessages.length - 1] ?? null;

  let nextMarkers: InterpretationMarker[] | undefined = thread.interpretation_markers;
  if (Array.isArray(thread.interpretation_markers) && thread.interpretation_markers.length > 0) {
    nextMarkers = thread.interpretation_markers.filter(
      (marker) => !removedSet.has(marker.after_message_id),
    );
  }

  const updatedThread: ChatThread = {
    ...thread,
    messages: nextMessages,
    ...(nextMarkers !== undefined ? { interpretation_markers: nextMarkers } : {}),
    updated_at: nowIso,
  };

  if (
    thread.interpreted_through_message_id &&
    removedSet.has(thread.interpreted_through_message_id)
  ) {
    if (lastKeptMsg) {
      updatedThread.interpreted_through_message_id = lastKeptMsg.id;
    } else {
      delete updatedThread.interpreted_through_message_id;
    }
  }

  if (lastKeptMsg?.timestamp) {
    updatedThread.last_activity_at = lastKeptMsg.timestamp;
  } else {
    updatedThread.last_activity_at = thread.created_at || nowIso;
  }

  return { thread: updatedThread, removedMessageIds, removed: removedMessageIds.length > 0 };
}

