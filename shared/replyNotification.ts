export type NotificationNavSection =
  | 'chat'
  | 'incognito'
  | 'textbooks'
  | 'state'
  | 'plans'
  | 'questions'
  | 'settings';

export interface ReplyReadyAlert {
  id: string;
  threadId: string;
  threadTitle: string;
  preview: string;
  createdAt: number;
}

export interface ReplyVisibilityContext {
  activeSection: NotificationNavSection;
  activeThreadId: string | null;
  targetThreadId: string;
  isChatAtBottom: boolean;
  documentHidden: boolean;
}

export interface ReplyNotificationDecision {
  /** Whether the user is not currently looking at the exact completed response. */
  shouldNotify: boolean;
  /** Whether to show the clickable top popup banner. */
  showPopup: boolean;
  /** Whether to play the completion chime sound. */
  playSound: boolean;
  /** Whether to keep an unread dot on that chat inside the Chats sidebar. */
  markUnread: boolean;
  /** Whether to send a native browser Notification when tab is hidden. */
  sendBrowserNotification: boolean;
}

/**
 * Decides whether a finished AI response should alert the user.
 * Alerts fire whenever the user is in another section (e.g. Settings),
 * viewing a different chat thread, scrolled up away from the new reply,
 * or has the browser tab hidden/backgrounded.
 */
export function evaluateReplyNotification(
  ctx: ReplyVisibilityContext,
): ReplyNotificationDecision {
  const isDifferentSection = ctx.activeSection !== 'chat';
  const isDifferentThread = !ctx.targetThreadId || ctx.activeThreadId !== ctx.targetThreadId;
  const isScrolledUp = !isDifferentSection && !isDifferentThread && !ctx.isChatAtBottom;
  const isTabHidden = ctx.documentHidden;

  const shouldNotify = isDifferentSection || isDifferentThread || isScrolledUp || isTabHidden;

  return {
    shouldNotify,
    showPopup: shouldNotify,
    playSound: shouldNotify,
    markUnread: isDifferentSection || isDifferentThread || isTabHidden,
    sendBrowserNotification: isTabHidden,
  };
}

/**
 * Checks whether a scrollable chat viewport is close enough to the bottom
 * that a newly completed response is visibly on screen.
 */
export function isViewportNearBottom(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  thresholdPx = 120,
): boolean {
  const distanceFromBottom = scrollHeight - (scrollTop + clientHeight);
  return distanceFromBottom <= thresholdPx;
}

/**
 * Produces a clean, single-line plain-text preview from an assistant markdown reply
 * suitable for the top notification popup and browser notification body.
 */
export function buildReplyPreview(rawText: string, maxChars = 96): string {
  if (!rawText || typeof rawText !== 'string') return 'Response is ready.';

  let cleaned = rawText;
  // Remove hidden metadata/code blocks
  cleaned = cleaned.replace(/```(?:mnemos_questions|mnemos_plans|mnemos_notebook)\b[\s\S]*?```/gi, ' ');
  cleaned = cleaned.replace(/```[\s\S]*?```/g, ' [code] ');
  // Convert markdown links to their label
  cleaned = cleaned.replace(/\[([^\]]+)\]\((?:https?:\/\/|mailto:|\/)[^)]+\)/g, '$1');
  // Strip bare URLs
  cleaned = cleaned.replace(/https?:\/\/\S+/g, ' ');
  // Strip markdown formatting symbols and heading/list markers
  cleaned = cleaned.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  cleaned = cleaned.replace(/^\s*[-*+•]\s+/gm, '');
  cleaned = cleaned.replace(/[*_`~>|]+/g, ' ');
  cleaned = cleaned.replace(/\s+/g, ' ').trim();

  if (!cleaned) return 'Response is ready.';
  if (cleaned.length <= maxChars) return cleaned;

  const sliced = cleaned.slice(0, maxChars - 1);
  const lastSpace = sliced.lastIndexOf(' ');
  const trimmed = lastSpace >= Math.floor(maxChars * 0.6) ? sliced.slice(0, lastSpace) : sliced;
  return `${trimmed.trimEnd()}…`;
}

/** Adds an alert to the front of the queue, deduplicating by threadId and capping list size. */
export function upsertReplyAlert(
  existing: readonly ReplyReadyAlert[],
  next: ReplyReadyAlert,
  maxItems = 3,
): ReplyReadyAlert[] {
  const filtered = existing.filter((a) => a.threadId !== next.threadId);
  return [next, ...filtered].slice(0, Math.max(1, maxItems));
}
