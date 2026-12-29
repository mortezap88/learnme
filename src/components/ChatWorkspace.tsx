import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Bell, Loader2, LogIn, Menu, Square, Trash2, Volume2, X } from "lucide-react";
import type {
  AppSettings,
  ChatImageAttachment,
  ChatMessage,
  ChatThread,
  LearnerStore,
  LiveThoughtStatus,
  PlanItem,
  QuestionStage,
  Textbook,
} from "../../shared/types";
import { INTERPRET_IDLE_MS, isThreadDueForAutoInterpret } from "../../shared/learnerLogic";
import {
  INCOGNITO_IDLE_MINUTES,
  INCOGNITO_IDLE_MS,
  INCOGNITO_MODEL_LABEL,
  formatIncognitoRemaining,
  shouldClearIncognitoMessages,
  type IncognitoMessage,
} from "../../shared/incognito";
import {
  applyChatThreadArchive,
  applyChatThreadOrder,
  resolveThreadArchiveConflict,
} from "../../shared/chatOrder";
import { formatReviewLearningNotice } from "../../shared/questionReviewMemory";
import {
  formatTehranDateTime,
  isPlanReminderDue,
  parsePlanDueAtMs,
} from "../../shared/time";
import { api, isNetworkFetchError } from "../api";
import { Sidebar, type NavSection } from "./Sidebar";
import { ChatView } from "./ChatView";
import { IncognitoChatView } from "./IncognitoChatView";
import { SunglassesIcon } from "./SunglassesIcon";
import { TextbooksView } from "./TextbooksView";
import { MyStateView } from "./MyStateView";
import { PlansView } from "./PlansView";
import { QuestionsView } from "./QuestionsView";
import { SettingsView } from "./SettingsView";
import type { CloudSyncController } from "../hooks/useCloudSync";
import { useTtsPlayback } from "../hooks/useTtsPlayback";
import {
  buildReplyPreview,
  evaluateReplyNotification,
  upsertReplyAlert,
  type ReplyReadyAlert,
} from "../../shared/replyNotification";
import { playReplyReadySound, primeNotificationSound } from "../utils/notificationSound";
import { ReplyReadyToast } from "./ReplyReadyToast";
import { SttMicButton } from "./SttMicButton";
import { useLiveTranscription } from "../hooks/useLiveTranscription";
import { mergeTranscript } from "../utils/stt";

interface ChatWorkspaceProps {
  store: LearnerStore;
  setStore: React.Dispatch<React.SetStateAction<LearnerStore | null>>;
  cloudSync: CloudSyncController;
  authPromptTick?: number;
  drawerOpen: boolean;
  drawerContainer: HTMLElement | null;
  onToggleDrawer: () => void;
  onCloseDrawer: () => void;
  onStreamingChange?: (streaming: boolean) => void;
  onOpenTextbookInNotebook: (id: string) => void;
  onDeactivateTextbook: () => void | Promise<void>;
}

const SECTION_LABELS: Record<NavSection, string> = {
  chat: "Active textbook:",
  incognito: "Incognito",
  textbooks: "Textbooks",
  state: "My State",
  plans: "Plans",
  questions: "Question List",
  settings: "Settings",
};

export function ChatWorkspace({
  store,
  setStore,
  cloudSync,
  authPromptTick = 0,
  drawerOpen,
  drawerContainer,
  onToggleDrawer,
  onCloseDrawer,
  onStreamingChange,
  onOpenTextbookInNotebook,
  onDeactivateTextbook,
}: ChatWorkspaceProps) {
  const [activeSection, setActiveSection] = useState<NavSection>("chat");
  const [sendingThreadIds, setSendingThreadIds] = useState<Set<string>>(() => new Set());
  const [streamingThreadIds, setStreamingThreadIds] = useState<Set<string>>(() => new Set());
  const [liveThoughtsByThread, setLiveThoughtsByThread] = useState<
    Record<string, { startedAtMs: number; steps: LiveThoughtStatus[] }>
  >({});
  const [unreadThreadIds, setUnreadThreadIds] = useState<Set<string>>(() => new Set());
  const [replyAlerts, setReplyAlerts] = useState<ReplyReadyAlert[]>([]);
  const [scrollToBottomSignal, setScrollToBottomSignal] = useState(0);
  const [interpretingThreads, setInterpretingThreads] = useState<Record<string, boolean>>({});
  const [startingPastReview, setStartingPastReview] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const tts = useTtsPlayback({
    voice: store.settings.tts_voice,
    speed: store.settings.tts_speed,
  });
  const [notice, setNotice] = useState<{
    id: number;
    message: string;
    action?: { label: string; onClick: () => void | Promise<void> };
  } | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const noticeIdRef = useRef(0);
  const pendingAccumulationKeysRef = useRef<Set<string>>(new Set());
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);
  const [reminderNow, setReminderNow] = useState(() => new Date());
  const notifiedKeysRef = useRef<Set<string>>(new Set());

  // Ephemeral in-memory incognito chat state (never persisted, never reinterpreted).
  const [incognitoMessages, setIncognitoMessages] = useState<IncognitoMessage[]>([]);
  const [incognitoDraft, setIncognitoDraft] = useState("");
  const [incognitoSending, setIncognitoSending] = useState(false);
  const [incognitoError, setIncognitoError] = useState<string | null>(null);
  const [incognitoLastActivityAt, setIncognitoLastActivityAt] = useState<number | null>(null);
  const [incognitoResetSignal, setIncognitoResetSignal] = useState(0);
  const incognitoAbortRef = useRef<AbortController | null>(null);
  const incognitoMessagesRef = useRef<IncognitoMessage[]>(incognitoMessages);
  incognitoMessagesRef.current = incognitoMessages;
  const incognitoLastActivityRef = useRef<number | null>(incognitoLastActivityAt);
  incognitoLastActivityRef.current = incognitoLastActivityAt;
  const incognitoSendingRef = useRef(incognitoSending);
  incognitoSendingRef.current = incognitoSending;

  const storeRef = useRef(store);
  storeRef.current = store;

  const pollMessageAccumulation = useCallback(
    async (threadId: string, messageId: string) => {
      const key = `${threadId}:${messageId}`;
      if (pendingAccumulationKeysRef.current.has(key)) return;
      pendingAccumulationKeysRef.current.add(key);

      const patchMessage = (updater: (msg: ChatMessage) => ChatMessage) => {
        setStore((curr) => {
          if (!curr) return curr;
          let changed = false;
          const nextThreads = curr.chat_threads.map((t) => {
            if (t.id !== threadId) return t;
            const nextMsgs = t.messages.map((m) => {
              if (m.id !== messageId || m.role !== "assistant") return m;
              const updated = updater(m);
              if (updated !== m) changed = true;
              return updated;
            });
            return changed ? { ...t, messages: nextMsgs } : t;
          });
          if (!changed) return curr;
          const activeThread = nextThreads.find((t) => t.id === curr.active_thread_id);
          return {
            ...curr,
            chat_threads: nextThreads,
            active_chat: activeThread ? activeThread.messages : curr.active_chat,
          };
        });
      };

      try {
        for (let attempt = 0; attempt < 50; attempt += 1) {
          if (!isMountedRef.current) return;
          if (attempt > 0) {
            await new Promise<void>((resolve) => window.setTimeout(resolve, 1200));
            if (!isMountedRef.current) return;
          }
          try {
            const res = await api.getMessageAccumulation(threadId, messageId);
            if (!isMountedRef.current) return;
            if (res.status === "ready" && res.accumulatedText?.trim()) {
              const cleanText = res.accumulatedText.trim();
              const latencyMs = res.latencyMs;
              patchMessage((m) => {
                if (!m.metadata) return m;
                const stages = Array.isArray(m.metadata.stages) ? [...m.metadata.stages] : [];
                const accumStage = {
                  name: "Accumulate Web Sources",
                  status: "completed" as const,
                  ...(typeof latencyMs === "number" && latencyMs > 0
                    ? { latency_ms: latencyMs }
                    : {}),
                  detail: `${cleanText.length.toLocaleString("en-US")} chars merged & carried in context`,
                };
                const existingIdx = stages.findIndex((s) => s.name === "Accumulate Web Sources");
                if (existingIdx >= 0) {
                  stages[existingIdx] = accumStage;
                } else {
                  const webIdx = stages.findIndex((s) => s.name === "Web Search");
                  if (webIdx >= 0) stages.splice(webIdx + 1, 0, accumStage);
                  else stages.push(accumStage);
                }
                return {
                  ...m,
                  metadata: {
                    ...m.metadata,
                    web_search_accumulated_text: cleanText,
                    web_search_accumulation_status: "ready",
                    stages,
                  },
                };
              });
              return;
            }
            if (res.status === "failed") {
              patchMessage((m) =>
                m.metadata
                  ? {
                      ...m,
                      metadata: {
                        ...m.metadata,
                        web_search_accumulation_status: "failed",
                      },
                    }
                  : m,
              );
              return;
            }
          } catch {
            // Keep retrying briefly on transient network blips
          }
        }
        patchMessage((m) =>
          m.metadata && m.metadata.web_search_accumulation_status === "pending"
            ? {
                ...m,
                metadata: {
                  ...m.metadata,
                  web_search_accumulation_status: "failed",
                },
              }
            : m,
        );
      } finally {
        pendingAccumulationKeysRef.current.delete(key);
      }
    },
    [setStore],
  );

  useEffect(() => {
    for (const thread of store.chat_threads) {
      for (const msg of thread.messages) {
        if (
          msg.role === "assistant" &&
          !msg.metadata?.web_search_accumulated_text?.trim() &&
          msg.metadata?.web_search_accumulation_status === "pending"
        ) {
          void pollMessageAccumulation(thread.id, msg.id);
        }
      }
    }
  }, [store.chat_threads, pollMessageAccumulation]);
  const activeSectionRef = useRef<NavSection>(activeSection);
  activeSectionRef.current = activeSection;
  const isChatAtBottomRef = useRef(true);
  const streamActive = streamingThreadIds.size > 0;
  const sendingRef = useRef(streamActive);
  sendingRef.current = streamActive;
  const activeStreamingThreadsRef = useRef<Set<string>>(new Set());
  const interpretingRef = useRef<Set<string>>(new Set());
  const openReplyAlertRef = useRef<(alert: ReplyReadyAlert) => void>(() => {});

  // Poll every 15s so plan reminders fire promptly across every view.
  useEffect(() => {
    const timer = window.setInterval(() => setReminderNow(new Date()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  const dueReminderPlans = (store.plans ?? []).filter((p) => isPlanReminderDue(p, reminderNow));

  useEffect(() => {
    if (dueReminderPlans.length === 0) return;
    if (typeof window === "undefined" || !("Notification" in window)) return;
    try {
      if (window.Notification.permission !== "granted") return;
      for (const plan of dueReminderPlans) {
        const key = `${plan.id}:${plan.due_at ?? ""}:${plan.reminder_minutes_before ?? 45}`;
        if (notifiedKeysRef.current.has(key)) continue;
        notifiedKeysRef.current.add(key);
        const dueLabel = plan.due_at ? formatTehranDateTime(plan.due_at) : "";
        new window.Notification("Matn Plan Reminder", {
          body: dueLabel ? `${plan.text} (${dueLabel} Tehran)` : plan.text,
        });
      }
    } catch {
      // Ignore Notification errors inside restricted iframes.
    }
  }, [dueReminderPlans]);

  useEffect(() => {
    onStreamingChange?.(streamActive);
  }, [streamActive, onStreamingChange]);

  const dismissReplyAlert = useCallback((id: string) => {
    setReplyAlerts((prev) => prev.filter((a) => a.id !== id));
  }, []);

  const clearThreadUnread = useCallback((threadId: string | null | undefined) => {
    if (!threadId) return;
    setUnreadThreadIds((prev) => {
      if (!prev.has(threadId)) return prev;
      const next = new Set(prev);
      next.delete(threadId);
      return next;
    });
    setReplyAlerts((prev) => {
      if (!prev.some((a) => a.threadId === threadId)) return prev;
      return prev.filter((a) => a.threadId !== threadId);
    });
  }, []);

  const handleChatScrollStateChange = useCallback(
    (isNearBottom: boolean) => {
      isChatAtBottomRef.current = isNearBottom;
      if (
        isNearBottom &&
        activeSectionRef.current === "chat" &&
        (typeof document === "undefined" || !document.hidden)
      ) {
        clearThreadUnread(storeRef.current.active_thread_id);
      }
    },
    [clearThreadUnread],
  );

  // Clear unread indicator when user returns to an already-visible chat at the bottom.
  useEffect(() => {
    const syncVisibility = () => {
      if (
        !document.hidden &&
        activeSectionRef.current === "chat" &&
        isChatAtBottomRef.current
      ) {
        clearThreadUnread(storeRef.current.active_thread_id);
      }
    };
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return () => document.removeEventListener("visibilitychange", syncVisibility);
  }, [activeSection, store.active_thread_id, clearThreadUnread]);

  useEffect(() => {
    if (tts.error) {
      setErrorBanner(tts.error);
      tts.clearError();
    }
  }, [tts.error, tts.clearError]);

  const [draftQuestion, setDraftQuestion] = useState<{
    prompt: string;
    answer: string;
    subject_paths: string[];
    tags: string[];
  } | null>(null);
  const [modalSttField, setModalSttField] = useState<"prompt" | "answer" | null>(null);
  const modalSttFieldRef = useRef<"prompt" | "answer" | null>(null);
  const modalSttBaseRef = useRef("");
  const draftQuestionRef = useRef(draftQuestion);
  draftQuestionRef.current = draftQuestion;

  const modalStt = useLiveTranscription({
    onSessionStart: () => {
      const field = modalSttFieldRef.current;
      const curr = draftQuestionRef.current;
      if (!field || !curr) return;
      modalSttBaseRef.current = curr[field];
    },
    onTranscriptUpdate: (committed, interim) => {
      const field = modalSttFieldRef.current;
      if (!field) return;
      const next = mergeTranscript(modalSttBaseRef.current, committed, interim, " ");
      setDraftQuestion((prev) => (prev ? { ...prev, [field]: next } : prev));
    },
  });

  const stopModalStt = useCallback(() => {
    if (modalStt.isActive) modalStt.stop();
    modalSttFieldRef.current = null;
    setModalSttField(null);
  }, [modalStt]);

  const toggleModalStt = (field: "prompt" | "answer") => {
    if (modalSttFieldRef.current === field && modalStt.isActive) {
      stopModalStt();
      return;
    }
    if (modalStt.isActive) modalStt.stop();
    modalSttFieldRef.current = field;
    setModalSttField(field);
    void modalStt.start();
  };

  useEffect(() => {
    if (!draftQuestion && modalStt.isActive) {
      stopModalStt();
    }
  }, [draftQuestion, modalStt.isActive, stopModalStt]);

  const wasModalSttActiveRef = useRef(false);
  useEffect(() => {
    if (wasModalSttActiveRef.current && !modalStt.isActive && modalSttField !== null) {
      modalSttFieldRef.current = null;
      setModalSttField(null);
    }
    wasModalSttActiveRef.current = modalStt.isActive;
  }, [modalStt.isActive, modalSttField]);

  const dismissNotice = useCallback(() => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setNotice(null);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  const showNotice = useCallback(
    (
      message: string,
      options?: {
        action?: { label: string; onClick: () => void | Promise<void> };
        durationMs?: number;
      },
    ) => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
      const nextId = ++noticeIdRef.current;
      setNotice({ id: nextId, message, action: options?.action });
      const durationMs = options?.durationMs ?? (options?.action ? 10_000 : 4_500);
      noticeTimerRef.current = window.setTimeout(() => {
        noticeTimerRef.current = null;
        setNotice((prev) => (prev?.id === nextId ? null : prev));
      }, durationMs);
    },
    [],
  );

  const handleUndoAddedPlans = useCallback(
    async (ids: number[]) => {
      dismissNotice();
      setErrorBanner(null);
      const uniqueIds = Array.from(new Set(ids));
      if (uniqueIds.length === 0) return;
      let latestStore: LearnerStore | null = null;
      let removedCount = 0;
      try {
        for (const id of uniqueIds) {
          const res = await api.deletePlan(id);
          latestStore = res.store;
          removedCount += 1;
        }
        if (latestStore) setStore(latestStore);
        showNotice(
          removedCount === 1 ? "Plan removed." : `Removed ${removedCount} plans.`,
        );
      } catch (err: unknown) {
        if (latestStore) setStore(latestStore);
        setErrorBanner(err instanceof Error ? err.message : "Failed to undo plan.");
      }
    },
    [dismissNotice, setStore, showNotice],
  );

  const handleUndoNotebookEdit = useCallback(
    async (messageId: string, editId: string) => {
      dismissNotice();
      setErrorBanner(null);
      try {
        const res = await api.undoNotebookEdit(messageId, editId);
        setStore(res.store);
        showNotice("Undone in notebook.", {
          durationMs: 8_000,
          action: {
            label: "Redo",
            onClick: () => {
              void handleRedoNotebookEdit(messageId, editId);
            },
          },
        });
      } catch (err: unknown) {
        setErrorBanner(
          err instanceof Error ? err.message : "Failed to undo notebook change.",
        );
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dismissNotice, setStore, showNotice],
  );

  const handleRedoNotebookEdit = useCallback(
    async (messageId: string, editId: string) => {
      dismissNotice();
      setErrorBanner(null);
      try {
        const res = await api.redoNotebookEdit(messageId, editId);
        setStore(res.store);
        showNotice("Re-applied notebook change.", {
          durationMs: 8_000,
          action: {
            label: "Undo",
            onClick: () => {
              void handleUndoNotebookEdit(messageId, editId);
            },
          },
        });
      } catch (err: unknown) {
        setErrorBanner(
          err instanceof Error ? err.message : "Failed to re-apply notebook change.",
        );
      }
    },
    [dismissNotice, handleUndoNotebookEdit, setStore, showNotice],
  );

  const handleUndoNotebookEditsBatch = useCallback(
    async (messageId: string, editIds: string[]) => {
      dismissNotice();
      setErrorBanner(null);
      const uniqueReverseIds = Array.from(new Set(editIds)).reverse();
      if (uniqueReverseIds.length === 0) return;
      let latestStore: LearnerStore | null = null;
      let undoneCount = 0;
      try {
        for (const editId of uniqueReverseIds) {
          const res = await api.undoNotebookEdit(messageId, editId);
          latestStore = res.store;
          undoneCount += 1;
        }
        if (latestStore) setStore(latestStore);
        showNotice(
          undoneCount === 1
            ? "Undone in notebook."
            : `Undone ${undoneCount} notebook changes.`,
        );
      } catch (err: unknown) {
        if (latestStore) setStore(latestStore);
        setErrorBanner(
          err instanceof Error ? err.message : "Failed to undo notebook changes.",
        );
      }
    },
    [dismissNotice, setStore, showNotice],
  );

  const isSignedIn = Boolean(cloudSync.user && cloudSync.user.emailVerified);
  const [authBannerHighlighted, setAuthBannerHighlighted] = useState(false);
  const authHighlightTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (authHighlightTimerRef.current !== null) {
        window.clearTimeout(authHighlightTimerRef.current);
      }
    };
  }, []);

  const promptSignInToSave = useCallback(() => {
    setAuthBannerHighlighted(true);
    if (authHighlightTimerRef.current !== null) {
      window.clearTimeout(authHighlightTimerRef.current);
    }
    authHighlightTimerRef.current = window.setTimeout(() => {
      authHighlightTimerRef.current = null;
      setAuthBannerHighlighted(false);
    }, 1800);
  }, []);

  const requireSignedIn = useCallback((): boolean => {
    if (isSignedIn) return true;
    promptSignInToSave();
    return false;
  }, [isSignedIn, promptSignInToSave]);

  const prevAuthPromptTickRef = useRef(authPromptTick);
  useEffect(() => {
    if (authPromptTick !== prevAuthPromptTickRef.current) {
      prevAuthPromptTickRef.current = authPromptTick;
      if (!isSignedIn) {
        promptSignInToSave();
      }
    }
  }, [authPromptTick, isSignedIn, promptSignInToSave]);

  const runAction = async <T,>(fn: () => Promise<T>, onOk?: (res: T) => void) => {
    if (!requireSignedIn()) return;
    setErrorBanner(null);
    try {
      const res = await fn();
      onOk?.(res);
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : "Operation failed.");
    }
  };

  const handleUpdateSettings = async (patch: Partial<AppSettings>) => {
    await runAction(
      () => api.updateSettings(patch),
      (res) => setStore(res.store)
    );
  };

  const handleSendMessage = async (
    text: string,
    images?: Array<{ mime_type: string; data: string }>
  ) => {
    if (!requireSignedIn()) return;
    primeNotificationSound();
    const initialThreadId = storeRef.current.active_thread_id;
    const prevStoreSnapshot = storeRef.current;
    const prevTargetMessages =
      initialThreadId
        ? prevStoreSnapshot.chat_threads.find((t) => t.id === initialThreadId)?.messages ??
          prevStoreSnapshot.active_chat
        : prevStoreSnapshot.active_chat;
    const tempUserId = `temp_u_${Date.now()}`;
    const tempAssistantId = `temp_a_${Date.now()}`;
    const optimisticMsg: ChatMessage = {
      id: tempUserId,
      role: "user",
      text,
      ...(images && images.length > 0 ? { images } : {}),
      timestamp: new Date().toISOString(),
      textbook_id: prevStoreSnapshot.active_textbook_id,
    };

    const tempStreamKey = initialThreadId ?? "__active__";
    let trackedStreamKey = tempStreamKey;
    let targetThreadId: string | null = initialThreadId;

    const addKey = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, key: string) => {
      setter((prev) => {
        if (prev.has(key)) return prev;
        const next = new Set(prev);
        next.add(key);
        return next;
      });
    };
    const removeKey = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, key: string) => {
      setter((prev) => {
        if (!prev.has(key)) return prev;
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    };

    const requestStartedAtMs = Date.now();
    activeStreamingThreadsRef.current.add(trackedStreamKey);
    addKey(setSendingThreadIds, trackedStreamKey);
    addKey(setStreamingThreadIds, trackedStreamKey);
    setLiveThoughtsByThread((prev) => ({
      ...prev,
      [trackedStreamKey]: {
        startedAtMs: requestStartedAtMs,
        steps: [
          {
            id: "routing",
            title: "Reading context & routing",
            state: "active",
            at_ms: requestStartedAtMs,
          },
        ],
      },
    }));
    setStore((curr) => {
      if (!curr) return curr;
      const nextActiveChat = [...curr.active_chat, optimisticMsg];
      return {
        ...curr,
        active_chat: nextActiveChat,
        chat_threads: curr.chat_threads.map((t) =>
          t.id === initialThreadId ? { ...t, messages: nextActiveChat } : t,
        ),
      };
    });
    setErrorBanner(null);

    let streamedText = "";
    let startedStore: LearnerStore | null = null;
    try {
      await api.sendChatStream(text, images, {
        onStart: (serverStore) => {
          startedStore = serverStore;
          const resolvedId = serverStore.active_thread_id ?? targetThreadId;
          if (resolvedId && resolvedId !== trackedStreamKey) {
            const oldKey = trackedStreamKey;
            activeStreamingThreadsRef.current.delete(trackedStreamKey);
            removeKey(setSendingThreadIds, trackedStreamKey);
            removeKey(setStreamingThreadIds, trackedStreamKey);
            trackedStreamKey = resolvedId;
            activeStreamingThreadsRef.current.add(trackedStreamKey);
            addKey(setSendingThreadIds, trackedStreamKey);
            addKey(setStreamingThreadIds, trackedStreamKey);
            setLiveThoughtsByThread((prev) => {
              const existing = prev[oldKey];
              if (!existing) return prev;
              const next = { ...prev };
              delete next[oldKey];
              next[resolvedId] = existing;
              return next;
            });
          }
          targetThreadId = resolvedId;

          setStore((curr) => {
            if (!curr || !resolvedId || curr.active_thread_id === resolvedId) {
              return serverStore;
            }
            const serverTargetThread = serverStore.chat_threads.find((t) => t.id === resolvedId);
            if (!serverTargetThread) return curr;
            const exists = curr.chat_threads.some((t) => t.id === resolvedId);
            return {
              ...curr,
              chat_threads: exists
                ? curr.chat_threads.map((t) => (t.id === resolvedId ? serverTargetThread : t))
                : [...curr.chat_threads, serverTargetThread],
            };
          });
        },
        onStatus: (status) => {
          const key = trackedStreamKey;
          setLiveThoughtsByThread((prev) => {
            const current = prev[key] ?? { startedAtMs: requestStartedAtMs, steps: [] };
            const idx = current.steps.findIndex((s) => s.id === status.id);
            const nextSteps =
              idx >= 0
                ? current.steps.map((s, i) => (i === idx ? { ...s, ...status } : s))
                : [
                    ...current.steps.map((s) =>
                      status.state === "active" && s.state === "active"
                        ? { ...s, state: "done" as const }
                        : s,
                    ),
                    status,
                  ].slice(-12);
            return {
              ...prev,
              [key]: { ...current, steps: nextSteps },
            };
          });
        },
        onDelta: (chunk) => {
          streamedText += chunk;
          removeKey(setSendingThreadIds, trackedStreamKey);
          setLiveThoughtsByThread((prev) => {
            if (!(trackedStreamKey in prev)) return prev;
            const next = { ...prev };
            delete next[trackedStreamKey];
            return next;
          });
          setStore((curr) => {
            if (!curr) return curr;
            const appendOrUpdate = (list: ChatMessage[], textbookId: string | null): ChatMessage[] => {
              const existingIdx = list.findIndex((m) => m.id === tempAssistantId);
              if (existingIdx >= 0) {
                const updated = [...list];
                updated[existingIdx] = { ...updated[existingIdx], text: streamedText };
                return updated;
              }
              return [
                ...list,
                {
                  id: tempAssistantId,
                  role: "assistant",
                  text: streamedText,
                  timestamp: new Date().toISOString(),
                  textbook_id: textbookId,
                },
              ];
            };

            const isViewingTarget = !targetThreadId || curr.active_thread_id === targetThreadId;
            const nextThreads = targetThreadId
              ? curr.chat_threads.map((t) =>
                  t.id === targetThreadId
                    ? { ...t, messages: appendOrUpdate(t.messages, t.textbook_id ?? null) }
                    : t,
                )
              : curr.chat_threads;

            return {
              ...curr,
              active_chat: isViewingTarget
                ? appendOrUpdate(curr.active_chat, curr.active_textbook_id)
                : curr.active_chat,
              chat_threads: nextThreads,
            };
          });
        },
        onDone: (finalStore, _proposedQuestions, planUpdates, notebookEdits) => {
          const viewerThreadId = storeRef.current.active_thread_id;
          const resolvedThreadId = targetThreadId ?? finalStore.active_thread_id ?? "";
          const serverTargetThread = resolvedThreadId
            ? finalStore.chat_threads.find((t) => t.id === resolvedThreadId) ?? null
            : null;
          const targetMessages = serverTargetThread?.messages ?? finalStore.active_chat ?? [];

          setStore((curr) => {
            if (!curr || !resolvedThreadId || curr.active_thread_id === resolvedThreadId) {
              return finalStore;
            }
            const exists = curr.chat_threads.some((t) => t.id === resolvedThreadId);
            const nextThreads = serverTargetThread
              ? exists
                ? curr.chat_threads.map((t) => (t.id === resolvedThreadId ? serverTargetThread : t))
                : [...curr.chat_threads, serverTargetThread]
              : curr.chat_threads;
            return {
              ...curr,
              textbooks: finalStore.textbooks,
              plans: finalStore.plans,
              next_plan_id: finalStore.next_plan_id,
              questions: finalStore.questions,
              next_question_id: finalStore.next_question_id,
              state_items: finalStore.state_items,
              next_state_id: finalStore.next_state_id,
              sessions: finalStore.sessions,
              next_session_id: finalStore.next_session_id,
              chat_threads: nextThreads,
            };
          });

          const lastAssistantMsg = [...targetMessages]
            .reverse()
            .find((m) => m.role === "assistant");
          if (
            resolvedThreadId &&
            lastAssistantMsg &&
            !lastAssistantMsg.metadata?.web_search_accumulated_text?.trim() &&
            lastAssistantMsg.metadata?.web_search_accumulation_status === "pending"
          ) {
            void pollMessageAccumulation(resolvedThreadId, lastAssistantMsg.id);
          }
          const assistantText = lastAssistantMsg?.text || streamedText;
          const threadTitle = (serverTargetThread?.title || "Chat").trim() || "Chat";
          const decision = evaluateReplyNotification({
            activeSection: activeSectionRef.current,
            activeThreadId: viewerThreadId,
            targetThreadId: resolvedThreadId,
            isChatAtBottom: isChatAtBottomRef.current,
            documentHidden: typeof document !== "undefined" ? document.hidden : false,
          });

          if (decision.shouldNotify && resolvedThreadId) {
            if (decision.playSound) {
              playReplyReadySound();
            }
            if (decision.markUnread) {
              setUnreadThreadIds((prev) => {
                const next = new Set(prev);
                next.add(resolvedThreadId);
                return next;
              });
            }
            const alertObj: ReplyReadyAlert = {
              id: `reply_${resolvedThreadId}_${Date.now()}`,
              threadId: resolvedThreadId,
              threadTitle,
              preview: buildReplyPreview(assistantText),
              createdAt: Date.now(),
            };
            if (decision.showPopup) {
              setReplyAlerts((prev) => upsertReplyAlert(prev, alertObj));
            }
            if (
              decision.sendBrowserNotification &&
              typeof window !== "undefined" &&
              "Notification" in window &&
              window.Notification.permission === "granted"
            ) {
              try {
                const notification = new window.Notification(threadTitle, {
                  body: alertObj.preview,
                  tag: `matn-reply-${resolvedThreadId}`,
                });
                notification.onclick = () => {
                  try {
                    window.focus();
                  } catch {
                    // Ignore focus restrictions in embedded frames.
                  }
                  openReplyAlertRef.current(alertObj);
                  notification.close();
                };
              } catch {
                // Ignore Notification errors inside restricted iframes.
              }
            }
          }

          if (notebookEdits && notebookEdits.length > 0) {
            const appliedEdits = notebookEdits.filter((e) => !e.failed_reason);
            if (appliedEdits.length > 0) {
              const firstEdit = appliedEdits[0];
              const ownerMsg =
                targetMessages.find((m) =>
                  m.metadata?.notebook_edits?.some((e) => e.id === firstEdit.id),
                ) ?? lastAssistantMsg;
              const appliedIds = appliedEdits.map((e) => e.id);
              showNotice(
                appliedEdits.length === 1
                  ? `Updated notebook: ${firstEdit.summary}`
                  : `Updated notebook (${appliedEdits.length} changes).`,
                ownerMsg
                  ? {
                      durationMs: 12_000,
                      action: {
                        label: "Undo",
                        onClick: () => {
                          if (appliedIds.length === 1) {
                            void handleUndoNotebookEdit(ownerMsg.id, appliedIds[0]);
                          } else {
                            void handleUndoNotebookEditsBatch(ownerMsg.id, appliedIds);
                          }
                        },
                      },
                    }
                  : undefined,
              );
            } else {
              const firstFailure = notebookEdits[0].failed_reason;
              showNotice(
                firstFailure
                  ? `Notebook not updated: ${firstFailure}`
                  : "Notebook edit could not be applied.",
              );
            }
          } else if (planUpdates) {
            const addedCount = planUpdates.added?.length ?? 0;
            const updatedCount = planUpdates.updated?.length ?? 0;
            const completedCount = planUpdates.completed?.length ?? 0;
            const removedCount = planUpdates.removedIds?.length ?? 0;
            if (addedCount > 0) {
              const first = planUpdates.added[0];
              const addedIds = planUpdates.added.map((p) => p.id);
              showNotice(
                addedCount === 1
                  ? `Saved to Plans: ${first.text}`
                  : `Saved ${addedCount} plans.`,
                {
                  durationMs: 10_000,
                  action: {
                    label: "Undo",
                    onClick: () => handleUndoAddedPlans(addedIds),
                  },
                },
              );
            } else if (updatedCount > 0) {
              showNotice(updatedCount === 1 ? "Updated plan." : `Updated ${updatedCount} plans.`);
            } else if (completedCount > 0) {
              showNotice(completedCount === 1 ? "Marked plan done." : `Completed ${completedCount} plans.`);
            } else if (removedCount > 0) {
              showNotice("Removed plan.");
            }
          }
        },
      });
    } catch (err: unknown) {
      const rollbackThreadId = targetThreadId ?? initialThreadId;
      setStore((curr) => {
        if (!curr) return startedStore ?? prevStoreSnapshot;
        if (!rollbackThreadId || curr.active_thread_id === rollbackThreadId) {
          return startedStore ?? prevStoreSnapshot;
        }
        const rollbackMessages =
          startedStore?.chat_threads.find((t) => t.id === rollbackThreadId)?.messages ??
          prevTargetMessages;
        return {
          ...curr,
          chat_threads: curr.chat_threads.map((t) =>
            t.id === rollbackThreadId ? { ...t, messages: rollbackMessages } : t,
          ),
        };
      });
      setErrorBanner(err instanceof Error ? err.message : "Operation failed.");
    } finally {
      activeStreamingThreadsRef.current.delete(trackedStreamKey);
      removeKey(setSendingThreadIds, trackedStreamKey);
      removeKey(setStreamingThreadIds, trackedStreamKey);
      setLiveThoughtsByThread((prev) => {
        if (!(trackedStreamKey in prev)) return prev;
        const next = { ...prev };
        delete next[trackedStreamKey];
        return next;
      });
    }
  };

  const handleCreateChat = async () => {
    await runAction(
      () => api.createChatThread(),
      (res) => {
        setStore(res.store);
        setActiveSection("chat");
      }
    );
  };

  const handleSelectChat = async (id: string) => {
    await runAction(
      () => api.selectChatThread(id),
      (res) => {
        setStore(res.store);
        setActiveSection("chat");
        clearThreadUnread(id);
        setScrollToBottomSignal((n) => n + 1);
      }
    );
  };

  const handleOpenReplyAlert = (alert: ReplyReadyAlert) => {
    dismissReplyAlert(alert.id);
    clearThreadUnread(alert.threadId);
    setScrollToBottomSignal((n) => n + 1);
    if (storeRef.current.active_thread_id !== alert.threadId) {
      void handleSelectChat(alert.threadId);
    } else {
      setActiveSection("chat");
    }
  };
  openReplyAlertRef.current = handleOpenReplyAlert;

  const handleRenameChat = async (id: string, title: string) => {
    await runAction(
      () => api.renameChatThread(id, title),
      (res) => {
        setStore(res.store);
      }
    );
  };

  const handleDeleteChat = async (id: string) => {
    tts.stop();
    clearThreadUnread(id);
    cloudSync.markThreadDeleted(id);
    await runAction(
      () => api.deleteChatThread(id),
      (res) => {
        setStore(res.store);
        showNotice("Chat deleted.");
      }
    );
  };

  const handleArchiveChat = async (id: string, archived: boolean) => {
    if (!requireSignedIn()) return;
    const baseStore = storeRef.current;
    if (!baseStore) return;
    const baseList = baseStore.chat_threads ?? [];
    const target = baseList.find((t) => t.id === id);
    if (!target || Boolean(target.archived) === archived) return;

    const nowMs = Date.now();
    const prevMs = Math.max(
      Date.parse(target.updated_at || "") || 0,
      Date.parse(target.archived_at || "") || 0,
    );
    const stampIso = new Date(prevMs >= nowMs ? prevMs + 1 : nowMs).toISOString();
    const previewResult = applyChatThreadArchive(baseList, id, archived, stampIso);
    if (!previewResult.changed) return;

    const prevThreadSnapshot: ChatThread = target;
    const prevActiveThreadId = baseStore.active_thread_id;
    const prevActiveChat = baseStore.active_chat;
    const shouldStopTts = archived && baseStore.active_thread_id === id;

    setStore((curr) => {
      if (!curr) return curr;
      const list = curr.chat_threads ?? [];
      const result = applyChatThreadArchive(list, id, archived, stampIso);
      if (!result.changed) return curr;
      let nextActiveThreadId = curr.active_thread_id;
      let nextActiveChat = curr.active_chat;
      if (archived && curr.active_thread_id === id) {
        const remaining = result.threads.filter((t) => !t.archived);
        const fallback = remaining[remaining.length - 1] ?? null;
        nextActiveThreadId = fallback?.id ?? null;
        nextActiveChat = fallback ? fallback.messages : [];
      }
      return {
        ...curr,
        chat_threads: result.threads,
        active_thread_id: nextActiveThreadId,
        active_chat: nextActiveChat,
      };
    });

    if (archived) {
      if (shouldStopTts) {
        tts.stop();
      }
      clearThreadUnread(id);
    }
    setErrorBanner(null);
    try {
      const res = await api.setChatThreadArchived(id, archived);
      setStore((curr) => {
        if (!curr) return res.store;
        const currById = new Map((curr.chat_threads ?? []).map((t) => [t.id, t]));
        const nextThreads = (res.store.chat_threads ?? []).map((serverThread) => {
          const localThread = currById.get(serverThread.id);
          if (!localThread || serverThread.id === id) return serverThread;
          if (
            Boolean(localThread.archived) !== Boolean(serverThread.archived) &&
            resolveThreadArchiveConflict(localThread, serverThread) === 'local'
          ) {
            return localThread;
          }
          return serverThread;
        });
        const nextActiveId =
          res.store.active_thread_id &&
          !nextThreads.find((t) => t.id === res.store.active_thread_id)?.archived
            ? res.store.active_thread_id
            : nextThreads.find((t) => !t.archived)?.id ?? res.store.active_thread_id;
        const nextActiveThread = nextThreads.find((t) => t.id === nextActiveId);
        return {
          ...res.store,
          chat_threads: nextThreads,
          active_thread_id: nextActiveId ?? null,
          active_chat: nextActiveThread ? nextActiveThread.messages : res.store.active_chat,
        };
      });
      showNotice(archived ? "Chat archived." : "Chat moved back to Chats.");
    } catch (err: unknown) {
      if (isNetworkFetchError(err)) {
        showNotice(
          archived
            ? "Chat archived (saving to cloud)."
            : "Chat moved back to Chats (saving to cloud).",
        );
        return;
      }
      if (prevThreadSnapshot) {
        const rollbackThread = prevThreadSnapshot;
        const restoreActiveId = prevActiveThreadId;
        const restoreActiveChat = prevActiveChat;
        setStore((curr) => {
          if (!curr) return curr;
          return {
            ...curr,
            chat_threads: (curr.chat_threads ?? []).map((t) =>
              t.id === id ? rollbackThread : t,
            ),
            ...(curr.active_thread_id === null || restoreActiveId === id
              ? { active_thread_id: restoreActiveId, active_chat: restoreActiveChat }
              : {}),
          };
        });
      }
      setErrorBanner(err instanceof Error ? err.message : "Failed to update chat archive state.");
    }
  };

  const handleReorderChats = async (orderedIds: string[]) => {
    if (!requireSignedIn()) return;
    const prevStore = storeRef.current;
    const { threads, changed } = applyChatThreadOrder(prevStore.chat_threads ?? [], orderedIds);
    if (!changed) return;
    setErrorBanner(null);
    setStore({ ...prevStore, chat_threads: threads });
    try {
      const res = await api.reorderChatThreads(orderedIds);
      setStore(res.store);
    } catch (err: unknown) {
      setStore(prevStore);
      setErrorBanner(err instanceof Error ? err.message : "Failed to reorder chats.");
    }
  };

  const handleDeleteMessage = async (messageId: string, threadId?: string | null) => {
    if (!requireSignedIn()) return;
    if (messageId.startsWith("temp_")) {
      showNotice("Wait for this message to finish before deleting it.");
      return;
    }
    if (tts.activeMessageId === messageId) {
      tts.stop();
    }
    setErrorBanner(null);
    try {
      const res = await api.deleteChatMessage(messageId, threadId);
      if (res.threadId) {
        cloudSync.markMessageDeleted(res.threadId, messageId);
      }
      setStore(res.store);
      showNotice("Message deleted.");
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to delete message.");
    }
  };

  const handleDeleteBelowMessage = async (messageId: string, threadId?: string | null) => {
    if (!requireSignedIn()) return;
    if (messageId.startsWith("temp_")) {
      showNotice("Wait for this message to finish before editing below it.");
      return;
    }
    const targetKey = threadId ?? storeRef.current.active_thread_id ?? "__active__";
    if (activeStreamingThreadsRef.current.has(targetKey)) {
      showNotice("Wait for the current reply to finish first.");
      return;
    }
    setErrorBanner(null);
    try {
      const res = await api.truncateChatFromMessage(messageId, threadId, { inclusive: false });
      if (tts.activeMessageId && res.removedMessageIds.includes(tts.activeMessageId)) {
        tts.stop();
      }
      if (res.threadId) {
        for (const removedId of res.removedMessageIds) {
          cloudSync.markMessageDeleted(res.threadId, removedId);
        }
      }
      storeRef.current = res.store;
      setStore(res.store);
      if (res.removedMessageIds.length > 0) {
        showNotice(
          res.removedMessageIds.length === 1
            ? "Deleted 1 message below."
            : `Deleted ${res.removedMessageIds.length} messages below.`,
        );
      }
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to delete messages below.");
    }
  };

  const handleResendMessage = async (messageId: string, threadId?: string | null) => {
    if (!requireSignedIn()) return;
    if (messageId.startsWith("temp_")) {
      showNotice("Wait for this message to finish before resending it.");
      return;
    }
    const currentStore = storeRef.current;
    const resolvedThreadId = threadId ?? currentStore.active_thread_id;
    const targetKey = resolvedThreadId ?? "__active__";
    if (activeStreamingThreadsRef.current.has(targetKey)) {
      showNotice("Wait for the current reply to finish before resending.");
      return;
    }
    const threadMsgs = resolvedThreadId
      ? currentStore.chat_threads.find((t) => t.id === resolvedThreadId)?.messages ?? currentStore.active_chat
      : currentStore.active_chat;
    const targetMsg = threadMsgs.find((m) => m.id === messageId);
    if (!targetMsg || targetMsg.role !== "user") return;
    const resendText = targetMsg.text;
    const resendImages = targetMsg.images;

    setErrorBanner(null);
    try {
      const res = await api.truncateChatFromMessage(messageId, resolvedThreadId, {
        inclusive: true,
      });
      if (tts.activeMessageId && res.removedMessageIds.includes(tts.activeMessageId)) {
        tts.stop();
      }
      if (res.threadId) {
        for (const removedId of res.removedMessageIds) {
          cloudSync.markMessageDeleted(res.threadId, removedId);
        }
      }
      storeRef.current = res.store;
      setStore(res.store);
      await handleSendMessage(resendText, resendImages);
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to resend message.");
    }
  };

  const handleStartPastReview = async () => {
    if (startingPastReview) return;
    setStartingPastReview(true);
    try {
      await runAction(
        () => api.startPastReviewChat(),
        (res) => {
          setStore(res.store);
          setActiveSection("chat");
        }
      );
    } finally {
      setStartingPastReview(false);
    }
  };

  const handleInterpretThread = useCallback(
    async (threadId?: string, auto = false) => {
      const targetId = threadId ?? storeRef.current.active_thread_id ?? "__active__";
      if (interpretingRef.current.has(targetId)) return;
      interpretingRef.current.add(targetId);
      setInterpretingThreads((prev) => ({ ...prev, [targetId]: true }));
      if (!auto) setErrorBanner(null);

      const preInterpretIds = new Set(
        (
          storeRef.current.chat_threads.find((t) => t.id === targetId)?.messages ??
          storeRef.current.active_chat ??
          []
        ).map((m) => m.id),
      );

      try {
        const res = await api.interpretSession({
          threadId: targetId === "__active__" ? undefined : targetId,
          auto,
        });
        setStore((curr) => {
          if (!curr) return res.store;
          // If the user is actively streaming a reply in the active thread, preserve ONLY
          // newly arrived/in-flight messages on top of the compacted server thread so removed
          // past messages are never restored.
          if (sendingRef.current) {
            const activeServerThread = res.store.chat_threads.find(
              (t) => t.id === curr.active_thread_id,
            );
            const mergedActiveChat = activeServerThread
              ? [
                  ...activeServerThread.messages,
                  ...curr.active_chat.filter(
                    (m) =>
                      !preInterpretIds.has(m.id) &&
                      !activeServerThread.messages.some((sm) => sm.id === m.id),
                  ),
                ]
              : curr.active_chat;
            return {
              ...curr,
              next_state_id: res.store.next_state_id,
              state_items: res.store.state_items,
              next_plan_id: res.store.next_plan_id,
              plans: res.store.plans,
              next_session_id: res.store.next_session_id,
              sessions: res.store.sessions,
              active_chat: mergedActiveChat,
              chat_threads: res.store.chat_threads.map((serverThread) =>
                serverThread.id === curr.active_thread_id
                  ? {
                      ...serverThread,
                      messages: mergedActiveChat,
                    }
                  : serverThread
              ),
            };
          }
          // Preserve currently selected thread if user switched chats while a background auto-run executed
          if (auto && curr.active_thread_id && curr.active_thread_id !== targetId) {
            const activeThread =
              res.store.chat_threads.find((t) => t.id === curr.active_thread_id) ?? null;
            return {
              ...res.store,
              active_thread_id: curr.active_thread_id,
              active_chat: activeThread ? activeThread.messages : curr.active_chat,
              active_textbook_id: curr.active_textbook_id,
              active_textbook_ids: curr.active_textbook_ids,
            };
          }
          return res.store;
        });

        const s = res.session;
        if (!res.skipped && s) {
          const compactedCount = s.compacted_message_count ?? 0;
          const compactNote =
            compactedCount > 0
              ? ` · compacted ${compactedCount} msg${compactedCount === 1 ? "" : "s"}`
              : "";
          const prefix = auto ? `Auto-interpreted "${s.thread_title ?? "Chat"}" · ` : "";
          showNotice(
            `${prefix}Session #${s.session_id}: ${s.added.length} added, ${s.changed.length} updated, ${s.rejected.length} rejected${compactNote}.`
          );
        }
      } catch (err: unknown) {
        if (!auto) {
          setErrorBanner(err instanceof Error ? err.message : "Operation failed.");
        }
      } finally {
        interpretingRef.current.delete(targetId);
        setInterpretingThreads((prev) => {
          const next = { ...prev };
          delete next[targetId];
          return next;
        });
      }
    },
    [setStore]
  );

  // Per-chat independent 30-minute inactivity check (switching chats does not reset idle timers on other threads)
  useEffect(() => {
    const checkIdleThreads = () => {
      const curr = storeRef.current;
      const threads = Array.isArray(curr.chat_threads) ? curr.chat_threads : [];
      const nowMs = Date.now();
      for (const thread of threads) {
        if (interpretingRef.current.has(thread.id)) continue;
        if (activeStreamingThreadsRef.current.has(thread.id)) continue;
        if (isThreadDueForAutoInterpret(thread, nowMs, INTERPRET_IDLE_MS)) {
          void handleInterpretThread(thread.id, true);
        }
      }
    };

    checkIdleThreads();
    const timer = window.setInterval(checkIdleThreads, 30_000);
    return () => window.clearInterval(timer);
  }, [handleInterpretThread]);

  const clearIncognitoChat = useCallback(() => {
    incognitoAbortRef.current?.abort();
    incognitoAbortRef.current = null;
    setIncognitoSending(false);
    setIncognitoMessages([]);
    setIncognitoDraft("");
    setIncognitoError(null);
    setIncognitoLastActivityAt(null);
    setIncognitoResetSignal((n) => n + 1);
  }, []);

  // Auto-clear incognito chat after the exact same idle interval as auto-reinterpretation.
  useEffect(() => {
    const checkIncognitoExpiry = () => {
      if (incognitoSendingRef.current) return;
      if (
        shouldClearIncognitoMessages(
          incognitoMessagesRef.current.length,
          incognitoLastActivityRef.current,
          Date.now(),
          INCOGNITO_IDLE_MS
        )
      ) {
        clearIncognitoChat();
      }
    };
    checkIncognitoExpiry();
    const timer = window.setInterval(checkIncognitoExpiry, 15_000);
    return () => window.clearInterval(timer);
  }, [clearIncognitoChat]);

  useEffect(() => {
    return () => {
      incognitoAbortRef.current?.abort();
    };
  }, []);

  const handleSendIncognitoMessage = useCallback(
    async (text: string, images?: ChatImageAttachment[]) => {
      if (!requireSignedIn()) {
        setIncognitoDraft(text);
        return;
      }
      if (incognitoSendingRef.current) return;

      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const userMsg: IncognitoMessage = {
        id: `inc_u_${now}`,
        role: "user",
        text,
        ...(images && images.length > 0 ? { images } : {}),
        timestamp: nowIso,
      };
      const assistantId = `inc_a_${now}`;
      const historyForApi = [...incognitoMessagesRef.current, userMsg].map((m) => ({
        role: m.role,
        text: m.text,
        ...(m.images && m.images.length > 0 ? { images: m.images } : {}),
      }));

      setIncognitoError(null);
      setIncognitoSending(true);
      setIncognitoLastActivityAt(now);
      setIncognitoMessages((prev) => [
        ...prev,
        userMsg,
        { id: assistantId, role: "assistant", text: "", timestamp: nowIso },
      ]);

      const controller = new AbortController();
      incognitoAbortRef.current = controller;

      try {
        await api.streamIncognitoChat(
          historyForApi,
          {
            onDelta: (chunk) => {
              if (controller.signal.aborted) return;
              setIncognitoMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, text: m.text + chunk } : m
                )
              );
            },
            onDone: (result) => {
              if (controller.signal.aborted) return;
              setIncognitoMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, text: result.replyText } : m
                )
              );
              setIncognitoLastActivityAt(Date.now());
            },
          },
          { signal: controller.signal }
        );
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        const message =
          err instanceof Error ? err.message : "Failed to generate reply.";
        setIncognitoError(message);
        setIncognitoMessages((prev) =>
          prev.filter((m) => !(m.id === assistantId && !m.text.trim()))
        );
      } finally {
        if (incognitoAbortRef.current === controller) {
          incognitoAbortRef.current = null;
          setIncognitoSending(false);
        }
      }
    },
    [requireSignedIn]
  );

  const activeInterpreting = Boolean(
    interpretingThreads[store.active_thread_id ?? "__active__"]
  );

  const handleAcceptProposal = async (sessionId: number, proposalId: string) => {
    await runAction(
      () => api.acceptProposedQuestion(sessionId, proposalId),
      (res) => {
        setStore(res.store);
        if (res.question) {
          showNotice(`Added Q#${res.question.id} to Question List.`);
        }
      }
    );
  };

  const handleUnacceptProposal = async (sessionId: number, proposalId: string) => {
    await runAction(
      () => api.unacceptProposedQuestion(sessionId, proposalId),
      (res) => {
        setStore(res.store);
        if (typeof res.removed_question_id === "number") {
          showNotice(`Removed Q#${res.removed_question_id} from Question List.`);
        }
      }
    );
  };

  const handleAcceptChatProposal = async (messageId: string, proposalId: string) => {
    await runAction(
      () => api.acceptChatProposedQuestion(messageId, proposalId),
      (res) => {
        setStore(res.store);
      }
    );
  };

  const handleUnacceptChatProposal = async (messageId: string, proposalId: string) => {
    await runAction(
      () => api.unacceptChatProposedQuestion(messageId, proposalId),
      (res) => {
        setStore(res.store);
      }
    );
  };

  const handleExtractQuestions = async (textbookId: string) => {
    setExtracting(true);
    try {
      await runAction(
        () => api.extractQuestions({ source: "textbook", textbook_id: textbookId, count: 4 }),
        (res) => {
          setStore(res.store);
          showNotice(`Extracted ${res.created.length} questions into Question List.`);
        }
      );
    } finally {
      setExtracting(false);
    }
  };

  const handleMoveQuestionStage = async (
    id: number,
    stage: QuestionStage,
    messages?: Array<{ role: "user" | "assistant"; text: string }>
  ): Promise<{ ok: boolean; learned?: boolean; hadLearnError?: boolean; error?: string }> => {
    if (!requireSignedIn()) {
      return { ok: false, error: "Sign in with Google to save your progress." };
    }
    setErrorBanner(null);
    try {
      const res = await api.moveQuestionStage(id, stage, messages);
      setStore(res.store);
      const hasUserTurn = Boolean(messages?.some((m) => m.role === "user"));
      if (res.learned && res.question) {
        const attemptCount = res.question.review_attempts?.length ?? 1;
        const changes = res.stateChanges ?? { added: 0, updated: 0, removed: 0 };
        showNotice(formatReviewLearningNotice(attemptCount, changes));
        return { ok: true, learned: true };
      }
      if (res.learnError) {
        showNotice("Moved stage (kept your chat so attempt memory isn't lost).");
        return { ok: true, learned: false, hadLearnError: true, error: res.learnError };
      }
      if (hasUserTurn) {
        return { ok: true, learned: false, hadLearnError: true };
      }
      return { ok: true, learned: false };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Operation failed.";
      setErrorBanner(message);
      return { ok: false, error: message };
    }
  };

  const handleChatQuestionReview = async (
    id: number,
    messages: Array<{ role: "user" | "assistant"; text: string }>
  ) => {
    return api.chatQuestionReview(id, messages);
  };

  const activeTextbookIds = Array.isArray(store.active_textbook_ids)
    ? store.active_textbook_ids
    : store.active_textbook_id
      ? [store.active_textbook_id]
      : [];
  const activeBook = store.textbooks.find(
    (t) => !t.archived && activeTextbookIds.includes(t.id)
  );

  const activeThread = store.active_thread_id
    ? (store.chat_threads ?? []).find((t) => t.id === store.active_thread_id) ?? null
    : null;
  const isPastReviewChat = activeSection === "chat" && activeThread?.kind === "past_review";

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-white dark:bg-[#141414] text-neutral-900 dark:text-neutral-100">
      {/* Slim 38px top bar aligned with right Notebook TabBar */}
      <header className="flex h-[38px] shrink-0 items-center justify-between border-b border-neutral-200 dark:border-[#252525] bg-[#f6f6f6] dark:bg-[#121212] px-2.5 select-none">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onToggleDrawer}
            aria-expanded={drawerOpen}
            aria-label={drawerOpen ? "Close chat menu" : "Open chat menu"}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-neutral-600 dark:text-[#b8b8b8] transition-colors hover:bg-neutral-200/80 dark:hover:bg-[#222222] hover:text-neutral-950 dark:hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-400/50 dark:focus-visible:ring-white/30"
          >
            <Menu className="h-4 w-4" />
          </button>
          {activeSection === "incognito" ? (
            <div className="flex min-w-0 items-center gap-2" data-testid="incognito-header-info">
              <SunglassesIcon className="h-3.5 w-3.5 shrink-0 text-neutral-900 dark:text-[#e6e6e6]" />
              <span className="truncate text-[12px] font-medium tracking-[0.01em] text-neutral-900 dark:text-[#e6e6e6]">
                {INCOGNITO_MODEL_LABEL}
              </span>
              <span className="hidden md:inline shrink-0 text-[12px] text-neutral-400 dark:text-neutral-500">
                ·
              </span>
              <span className="hidden md:inline shrink-0 text-[11px] text-neutral-500 dark:text-neutral-400">
                Not saved or interpreted
              </span>
            </div>
          ) : activeSection !== "chat" ? (
            <span className="shrink-0 text-[12px] font-medium tracking-[0.01em] text-neutral-900 dark:text-[#e6e6e6]">
              {SECTION_LABELS[activeSection]}
            </span>
          ) : isPastReviewChat ? (
            <>
              <span className="shrink-0 text-[12px] font-medium tracking-[0.01em] text-neutral-900 dark:text-[#e6e6e6]">
                Reviewing:
              </span>
              <span className="text-[12px] text-neutral-500 dark:text-neutral-300">
                Past Notes
              </span>
            </>
          ) : activeBook ? (
            <>
              <span className="shrink-0 text-[12px] font-medium tracking-[0.01em] text-neutral-900 dark:text-[#e6e6e6]">
                {SECTION_LABELS.chat}
              </span>
              <span className="flex min-w-0 items-center gap-1">
                <span className="min-w-0 truncate text-[12px] text-neutral-500 dark:text-neutral-300 rtl-auto">
                  {activeBook.title}
                </span>
                <button
                  type="button"
                  onClick={() => void onDeactivateTextbook()}
                  aria-label={`Deactivate textbook ${activeBook.title}`}
                  title="Deactivate textbook for this chat"
                  className="flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded text-neutral-400 transition-colors hover:bg-neutral-200/80 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-[#2a2a2a] dark:hover:text-white focus:outline-none focus-visible:ring-1 focus-visible:ring-neutral-400/60 dark:focus-visible:ring-white/30"
                >
                  <X className="h-3 w-3" strokeWidth={2} />
                </button>
              </span>
            </>
          ) : null}
        </div>
        {activeSection === "incognito" && (
          <div className="flex shrink-0 items-center gap-2.5 pl-3">
            <span className="hidden sm:inline whitespace-nowrap text-[11px] tabular-nums text-neutral-500 dark:text-neutral-400">
              {incognitoMessages.length > 0
                ? formatIncognitoRemaining(incognitoLastActivityAt, reminderNow.getTime())
                : `Auto-clears after ${INCOGNITO_IDLE_MINUTES}m idle`}
            </span>
            {(incognitoMessages.length > 0 || incognitoSending) && (
              <button
                type="button"
                onClick={clearIncognitoChat}
                data-testid="incognito-clear-button"
                className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#1a1a1a] px-2 text-[11px] font-medium text-neutral-800 dark:text-neutral-200 transition-colors hover:bg-neutral-200/80 dark:hover:bg-neutral-800"
              >
                <Trash2 className="h-3 w-3" />
                <span>Clear</span>
              </button>
            )}
          </div>
        )}
      </header>

      {cloudSync.authReady && !isSignedIn && (
        <div
          role="status"
          className={`flex shrink-0 items-center justify-between gap-3 border-b px-3.5 py-2 text-xs transition-colors ${
            authBannerHighlighted
              ? "border-neutral-400 bg-neutral-200 text-neutral-950 dark:border-neutral-600 dark:bg-[#2a2a2a] dark:text-white"
              : "border-neutral-200 bg-neutral-50 text-neutral-700 dark:border-[#262626] dark:bg-[#181818] dark:text-neutral-300"
          }`}
        >
          <span className="min-w-0 font-medium">
            {cloudSync.user && !cloudSync.user.emailVerified
              ? "Verify your Google email to save your work permanently."
              : "Sign in with Google to save your work permanently."}
          </span>
          <button
            type="button"
            disabled={cloudSync.busy === "auth"}
            onClick={() => void cloudSync.signIn()}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-neutral-900 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-neutral-800 disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-neutral-200"
          >
            <LogIn className="h-3 w-3" />
            <span>{cloudSync.busy === "auth" ? "Logging in…" : "Log in"}</span>
          </button>
        </div>
      )}

      {(tts.status === "loading" || tts.status === "playing") && (
        <div
          role="status"
          aria-live="polite"
          data-testid="tts-active-bar"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#181818] px-4 py-1.5 text-xs text-neutral-700 dark:text-neutral-300"
        >
          <span className="inline-flex items-center gap-2 min-w-0 font-medium">
            {tts.status === "loading" ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
            ) : (
              <Volume2 className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="truncate">
              {tts.status === "loading" ? "Preparing audio…" : "Reading aloud"}
            </span>
          </span>
          <button
            type="button"
            onClick={tts.stop}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded px-2 py-0.5 border border-neutral-300 dark:border-neutral-600 text-[11px] font-medium hover:bg-neutral-200 dark:hover:bg-neutral-800 whitespace-nowrap"
          >
            <Square className="h-2.5 w-2.5 fill-current" />
            <span>Stop</span>
          </button>
        </div>
      )}

      {errorBanner && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-neutral-200 dark:border-neutral-700 bg-neutral-100 dark:bg-neutral-900 px-4 py-2 text-xs text-neutral-900 dark:text-neutral-200"
        >
          <span className="break-words">{errorBanner}</span>
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={() => setErrorBanner(null)}
            className="shrink-0 p-0.5 hover:opacity-70"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {!errorBanner && activeSection !== "settings" && cloudSync.message?.kind === "error" && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 px-4 py-2 text-xs text-red-700 dark:text-red-300"
        >
          <span className="min-w-0 break-words">{cloudSync.message.text}</span>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={cloudSync.busy === "pull" || cloudSync.busy === "push"}
              onClick={() => void cloudSync.retrySync()}
              className="cursor-pointer font-medium underline underline-offset-2 hover:opacity-80 disabled:opacity-50"
            >
              Retry
            </button>
            <button
              type="button"
              aria-label="Dismiss sync error"
              onClick={cloudSync.dismissMessage}
              className="p-0.5 hover:opacity-70"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="flex shrink-0 items-center justify-between gap-3 bg-neutral-100 dark:bg-neutral-800 px-4 py-1.5 text-xs text-neutral-900 dark:text-neutral-100 border-b border-neutral-200 dark:border-neutral-700"
        >
          <span className="min-w-0 truncate rtl-auto">{notice.message}</span>
          <div className="flex shrink-0 items-center gap-2">
            {notice.action && (
              <button
                type="button"
                onClick={() => void notice.action!.onClick()}
                className="rounded px-2 py-0.5 border border-neutral-300 dark:border-neutral-600 text-[11px] font-medium hover:bg-neutral-200 dark:hover:bg-neutral-700 whitespace-nowrap cursor-pointer"
              >
                {notice.action.label}
              </button>
            )}
            <button
              type="button"
              aria-label="Dismiss notice"
              onClick={dismissNotice}
              className="shrink-0 p-0.5 hover:opacity-70 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {dueReminderPlans.length > 0 && (
        <div
          role="status"
          aria-live="polite"
          className="shrink-0 border-b border-neutral-300 bg-neutral-100 px-4 py-2 text-xs text-neutral-900 dark:border-neutral-700 dark:bg-[#1a1a1a] dark:text-neutral-100"
        >
          {dueReminderPlans.slice(0, 2).map((plan: PlanItem) => {
            const dueMs = parsePlanDueAtMs(plan.due_at);
            const minsLeft = dueMs !== null ? Math.round((dueMs - reminderNow.getTime()) / 60_000) : null;
            const timingText =
              minsLeft === null
                ? ""
                : minsLeft > 0
                  ? `in ${minsLeft}m`
                  : minsLeft === 0
                    ? "now"
                    : `${Math.abs(minsLeft)}m overdue`;
            return (
              <div key={plan.id} className="flex flex-wrap items-center justify-between gap-2 py-0.5">
                <button
                  type="button"
                  onClick={() => setActiveSection("plans")}
                  className="flex min-w-0 items-center gap-2 text-left hover:underline cursor-pointer"
                >
                  <Bell className="h-3.5 w-3.5 shrink-0 opacity-75" />
                  <span className="truncate font-medium rtl-auto">{plan.text}</span>
                  {timingText && (
                    <span className="shrink-0 font-mono text-[11px] text-neutral-500 dark:text-neutral-400">
                      {timingText}
                    </span>
                  )}
                </button>
                <div className="flex shrink-0 items-center gap-2 text-[11px] font-medium">
                  <button
                    type="button"
                    onClick={() =>
                      void runAction(
                        () => api.updatePlan(plan.id, { status: "done" }),
                        (res) => {
                          setStore(res.store);
                          showNotice(
                            res.advanced_recurrence
                              ? "Done — scheduled next occurrence."
                              : "Plan marked done.",
                          );
                        },
                      )
                    }
                    className="rounded px-2 py-0.5 bg-neutral-900 text-white hover:bg-neutral-700 dark:bg-white dark:text-neutral-950 dark:hover:bg-neutral-200 cursor-pointer"
                  >
                    Done
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void runAction(
                        () => api.updatePlan(plan.id, { snooze_minutes: 15 }),
                        (res) => {
                          setStore(res.store);
                          showNotice("Reminder snoozed 15 min.");
                        },
                      )
                    }
                    className="rounded px-2 py-0.5 border border-neutral-300 dark:border-neutral-600 hover:bg-neutral-200 dark:hover:bg-neutral-800 cursor-pointer"
                  >
                    Snooze 15m
                  </button>
                  <button
                    type="button"
                    aria-label={`Dismiss reminder for ${plan.text}`}
                    onClick={() =>
                      void runAction(
                        () => api.updatePlan(plan.id, { reminded_at: new Date().toISOString() }),
                        (res) => setStore(res.store),
                      )
                    }
                    className="p-0.5 text-neutral-500 hover:text-neutral-900 dark:hover:text-white cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <main className="relative min-h-0 flex-1 overflow-hidden">
        {activeSection === "chat" && (
          <ChatView
            store={store}
            sending={sendingThreadIds.has(store.active_thread_id ?? "__active__")}
            liveThoughts={liveThoughtsByThread[store.active_thread_id ?? "__active__"]}
            busy={
              sendingThreadIds.has(store.active_thread_id ?? "__active__") ||
              streamingThreadIds.has(store.active_thread_id ?? "__active__")
            }
            extractingQuestions={extracting}
            hideSourceToggle
            onSendMessage={handleSendMessage}
            onExtractQuestionsFromTextbook={handleExtractQuestions}
            onAcceptProposedQuestion={handleAcceptChatProposal}
            onUnacceptProposedQuestion={handleUnacceptChatProposal}
            onUndoNotebookEdit={handleUndoNotebookEdit}
            onRedoNotebookEdit={handleRedoNotebookEdit}
            onDeleteMessage={handleDeleteMessage}
            onResendMessage={handleResendMessage}
            onDeleteBelowMessage={handleDeleteBelowMessage}
            tts={tts}
            onOpenTextbooks={() => setActiveSection("textbooks")}
            onScrollStateChange={handleChatScrollStateChange}
            scrollToBottomSignal={scrollToBottomSignal}
          />
        )}
        {activeSection === "incognito" && (
          <IncognitoChatView
            messages={incognitoMessages}
            draft={incognitoDraft}
            onDraftChange={setIncognitoDraft}
            sending={incognitoSending}
            error={incognitoError}
            resetSignal={incognitoResetSignal}
            onSendMessage={handleSendIncognitoMessage}
            onDismissError={() => setIncognitoError(null)}
          />
        )}
        {activeSection === "textbooks" && (
          <TextbooksView
            store={store}
            extracting={extracting}
            onCreate={async (input) => {
              await runAction(
                () => api.createTextbook(input),
                (res) => {
                  setStore(res.store);
                  onOpenTextbookInNotebook(res.textbook.id);
                  showNotice(`Textbook "${res.textbook.title}" added.`);
                }
              );
            }}
            onUpdate={async (id, patch: Partial<Textbook>) => {
              await runAction(
                () => api.updateTextbook(id, patch),
                (res) => {
                  setStore(res.store);
                  showNotice("Textbook updated.");
                }
              );
            }}
            onDelete={async (id) => {
              await runAction(
                () => api.deleteTextbook(id),
                (res) => {
                  setStore(res.store);
                  showNotice("Textbook deleted.");
                }
              );
            }}
            onExtractQuestions={handleExtractQuestions}
          />
        )}
        {activeSection === "state" && (
          <MyStateView
            store={store}
            interpreting={activeInterpreting}
            startingPastReview={startingPastReview}
            onStartPastReview={handleStartPastReview}
            onInterpretNow={() => handleInterpretThread(store.active_thread_id ?? undefined, false)}
            onAcceptProposal={handleAcceptProposal}
            onUnacceptProposal={handleUnacceptProposal}
            onOpenQuestions={() => setActiveSection("questions")}
            onOpenChatThread={handleSelectChat}
            onCreateState={async ({ text, tags, scope, time_precision, time_ref }) => {
              if (!requireSignedIn()) {
                throw new Error("Sign in with Google to save your changes permanently.");
              }
              const res = await api.createState({
                text,
                tags,
                scope,
                stance: "fact",
                source_type: "manual",
                subject_paths: [],
                ...(time_precision !== undefined ? { time_precision } : {}),
                ...(time_ref !== undefined ? { time_ref } : {}),
              });
              setStore(res.store);
              showNotice("Note saved to My State.");
            }}
            onUpdateState={async (id, { text, tags, scope, time_precision, time_ref }) => {
              if (!requireSignedIn()) {
                throw new Error("Sign in with Google to save your changes permanently.");
              }
              const res = await api.updateState(id, {
                text,
                tags,
                scope,
                ...(time_precision !== undefined ? { time_precision } : {}),
                ...(time_ref !== undefined ? { time_ref } : {}),
              });
              setStore(res.store);
              showNotice("Note updated.");
            }}
            onDeleteState={async (id) => {
              await runAction(
                () => api.deleteState(id),
                (res) => {
                  setStore(res.store);
                  showNotice("Note deleted.");
                }
              );
            }}
          />
        )}
        {activeSection === "plans" && (
          <PlansView
            store={store}
            onOpenMyState={() => setActiveSection("state")}
            onCreatePlan={async (input) => {
              if (!requireSignedIn()) {
                throw new Error("Sign in with Google to save your changes permanently.");
              }
              const res = await api.createPlan(input);
              setStore(res.store);
              showNotice(`Saved to Plans: ${res.plan.text}`, {
                durationMs: 10_000,
                action: {
                  label: "Undo",
                  onClick: () => handleUndoAddedPlans([res.plan.id]),
                },
              });
            }}
            onUpdatePlan={async (id, patch) => {
              if (!requireSignedIn()) {
                throw new Error("Sign in with Google to save your changes permanently.");
              }
              const res = await api.updatePlan(id, patch);
              setStore(res.store);
              if (res.advanced_recurrence) {
                showNotice("Done — scheduled next occurrence.");
              }
            }}
            onDeletePlan={async (id) => {
              await runAction(
                () => api.deletePlan(id),
                (res) => {
                  setStore(res.store);
                  showNotice("Plan deleted.");
                }
              );
            }}
          />
        )}
        {activeSection === "questions" && (
          <QuestionsView
            store={store}
            userId={cloudSync.user?.uid ?? null}
            onMoveStage={handleMoveQuestionStage}
            onChatReview={handleChatQuestionReview}
            tts={tts}
            onCreate={async ({ prompt, answer, hint, tags }) => {
              if (!requireSignedIn()) {
                throw new Error("Sign in with Google to save your changes permanently.");
              }
              const res = await api.createQuestion({
                prompt,
                answer,
                hint,
                tags,
                source: "manual",
              });
              setStore(res.store);
              showNotice(`Added Q#${res.question.id} to Question List.`);
            }}
            onUpdate={async (id, { prompt, answer, hint, tags }) => {
              if (!requireSignedIn()) {
                throw new Error("Sign in with Google to save your changes permanently.");
              }
              const res = await api.updateQuestion(id, {
                prompt,
                answer,
                hint,
                tags,
              });
              setStore(res.store);
              showNotice(`Updated Q#${id}.`);
            }}
            onDelete={async (id) => {
              await runAction(
                () => api.deleteQuestion(id),
                (res) => {
                  setStore(res.store);
                  showNotice(`Deleted Q#${id}.`);
                }
              );
            }}
            onDeleteBulk={async (ids) => {
              await runAction(
                () => api.deleteQuestionsBulk(ids),
                (res) => {
                  setStore(res.store);
                  showNotice(
                    res.deletedCount > 0
                      ? `Deleted ${res.deletedCount} ${res.deletedCount === 1 ? 'question' : 'questions'}.`
                      : "No matching questions to delete."
                  );
                }
              );
            }}
            onDeleteAll={async () => {
              await runAction(
                () => api.deleteAllQuestions(),
                (res) => {
                  setStore(res.store);
                  showNotice(
                    res.deletedCount > 0
                      ? `Deleted all ${res.deletedCount} questions.`
                      : "No questions to delete."
                  );
                }
              );
            }}
          />
        )}
        {activeSection === "settings" && (
          <SettingsView
            store={store}
            cloudSync={cloudSync}
            onUpdateSettings={handleUpdateSettings}
            onImportStore={async (incoming) => {
              if (!requireSignedIn()) {
                throw new Error("Sign in with Google to import and save a backup.");
              }
              setErrorBanner(null);
              try {
                const res = await api.importStore(incoming);
                setStore(res.store);
              } catch (err: unknown) {
                const message = err instanceof Error ? err.message : "Failed to import backup.";
                setErrorBanner(message);
                throw err instanceof Error ? err : new Error(message);
              }
            }}
            onNotify={showNotice}
          />
        )}
      </main>

      <ReplyReadyToast
        alerts={replyAlerts}
        onOpen={handleOpenReplyAlert}
        onDismiss={dismissReplyAlert}
      />

      {drawerContainer
        ? createPortal(
            <Sidebar
              store={store}
              activeSection={activeSection}
              interpreting={activeInterpreting}
              onSelectSection={setActiveSection}
              onCreateChat={handleCreateChat}
              onSelectChat={handleSelectChat}
              onRenameChat={handleRenameChat}
              onDeleteChat={handleDeleteChat}
              onArchiveChat={handleArchiveChat}
              onReorderChats={handleReorderChats}
              unreadThreadIds={unreadThreadIds}
              streamingThreadIds={streamingThreadIds}
              onInterpretSession={() =>
                void handleInterpretThread(store.active_thread_id ?? undefined, false)
              }
              onCloseDrawer={onCloseDrawer}
            />,
            drawerContainer
          )
        : null}

      {draftQuestion && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Save answer to Question List"
          className="fixed inset-0 z-50 flex items-center justify-center bg-neutral-950/50 p-4"
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!draftQuestion.prompt.trim() || !draftQuestion.answer.trim()) return;
              await runAction(
                () =>
                  api.createQuestion({
                    prompt: draftQuestion.prompt,
                    answer: draftQuestion.answer,
                    source: "chat_extracted",
                    subject_paths: draftQuestion.subject_paths,
                    tags: draftQuestion.tags,
                  }),
                (res) => {
                  setStore(res.store);
                  setDraftQuestion(null);
                  showNotice(`Saved Q#${res.question.id} to Question List.`);
                }
              );
            }}
            className="w-full max-w-lg space-y-4 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#171717] p-6 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                Save to Question List (SM-2)
              </h2>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setDraftQuestion(null)}
                className="p-1 text-neutral-500 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label
                  htmlFor="modal-q-prompt"
                  className="block text-xs font-medium text-neutral-600 dark:text-neutral-400"
                >
                  Question Prompt
                </label>
                <SttMicButton
                  status={modalSttField === "prompt" ? modalStt.status : "idle"}
                  onClick={() => toggleModalStt("prompt")}
                  label="question prompt dictation"
                />
              </div>
              <textarea
                id="modal-q-prompt"
                required
                rows={2}
                value={draftQuestion.prompt}
                onChange={(e) => {
                  if (modalSttFieldRef.current === "prompt" && modalStt.isActive) {
                    modalSttBaseRef.current = e.target.value;
                  }
                  setDraftQuestion({ ...draftQuestion, prompt: e.target.value });
                }}
                className="rtl-auto w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 px-3 py-2 text-sm"
              />
              {modalSttField === "prompt" && modalStt.error && (
                <p role="alert" className="mt-1 text-[11px] text-neutral-400">
                  {modalStt.error}
                </p>
              )}
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label
                  htmlFor="modal-q-answer"
                  className="block text-xs font-medium text-neutral-600 dark:text-neutral-400"
                >
                  Answer
                </label>
                <SttMicButton
                  status={modalSttField === "answer" ? modalStt.status : "idle"}
                  onClick={() => toggleModalStt("answer")}
                  label="question answer dictation"
                />
              </div>
              <textarea
                id="modal-q-answer"
                required
                rows={4}
                value={draftQuestion.answer}
                onChange={(e) => {
                  if (modalSttFieldRef.current === "answer" && modalStt.isActive) {
                    modalSttBaseRef.current = e.target.value;
                  }
                  setDraftQuestion({ ...draftQuestion, answer: e.target.value });
                }}
                className="rtl-auto w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 px-3 py-2 text-sm"
              />
              {modalSttField === "answer" && modalStt.error && (
                <p role="alert" className="mt-1 text-[11px] text-neutral-400">
                  {modalStt.error}
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDraftQuestion(null)}
                className="rounded-lg px-3.5 py-2 text-xs font-medium text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-neutral-900 dark:bg-white px-4 py-2 text-xs font-medium text-white dark:text-black hover:bg-neutral-800 dark:hover:bg-neutral-200"
              >
                Save Card
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
