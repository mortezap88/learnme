import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, ChevronRight, Inbox, SlidersHorizontal, Trash2 } from 'lucide-react';
import type {
  ChatMessageMetadata,
  LearnerStore,
  QuestionItem,
  QuestionStage,
  TraceTokenUsage,
} from '../../shared/types';
import {
  countNewQuestions,
  formatDurationUntil,
  getQuestionStage,
  getQuestionStageMeta,
  isQuestionDue,
  QUESTION_STAGES,
  summarizeQuestionStages,
} from '../../shared/spacedRepetition';
import { buildAttemptBannerLabel } from '../../shared/questionReviewMemory';
import { MarkdownText } from './MarkdownText';
import { BidiText } from './BidiText';
import { ManageQuestionsView } from './ManageQuestionsView';
import { MessageContextMenu } from './MessageContextMenu';
import { MessageTraceBox, ReviewThoughtsPanel, type ReviewThoughtsInfo } from './MessageTraceBox';
import { SttMicButton } from './SttMicButton';
import { useLiveTranscription } from '../hooks/useLiveTranscription';
import { mergeTranscript } from '../utils/stt';
import type { TtsPlaybackController } from '../hooks/useTtsPlayback';
import {
  clearQuestionReviewSession,
  clearQuestionReviewSessions,
  countSavedSessionsForStage,
  createEmptyQuestionReviewState,
  getBrowserStorage,
  getQuestionReviewSession,
  hasSavedReviewSession,
  hasUnansweredLastUserMessage,
  loadQuestionReviewState,
  resolvePreferredCardIdForStage,
  saveQuestionReviewState,
  setActiveCardForStage,
  upsertQuestionReviewSession,
  type PersistedQuestionReviewState,
  type ReviewChatEntry,
} from '../utils/questionReviewSessions';

export interface MoveStageResult {
  ok: boolean;
  learned?: boolean;
  hadLearnError?: boolean;
  error?: string;
}

interface QuestionsViewProps {
  store: LearnerStore;
  userId?: string | null;
  onMoveStage: (
    id: number,
    stage: QuestionStage,
    messages?: Array<{ role: 'user' | 'assistant'; text: string }>,
  ) => Promise<MoveStageResult | void>;
  onChatReview: (
    id: number,
    messages: Array<{ role: 'user' | 'assistant'; text: string }>,
  ) => Promise<{
    replyText: string;
    modelUsed?: string;
    thinkingSummary?: string;
    tokenUsage?: TraceTokenUsage;
    generationLatencyMs?: number;
    metadata?: ChatMessageMetadata;
  }>;
  onCreate: (input: {
    prompt: string;
    answer: string;
    hint?: string;
    tags: string[];
  }) => Promise<void>;
  onUpdate: (
    id: number,
    patch: {
      prompt: string;
      answer: string;
      hint?: string;
      tags: string[];
    },
  ) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
  onDeleteBulk: (ids: number[]) => Promise<void>;
  onDeleteAll: () => Promise<void>;
  tts?: TtsPlaybackController;
}

export const QuestionsView: React.FC<QuestionsViewProps> = ({
  store,
  userId = null,
  onMoveStage,
  onChatReview,
  onCreate,
  onUpdate,
  onDelete,
  onDeleteBulk,
  onDeleteAll,
  tts,
}) => {
  const [selectedStage, setSelectedStage] = useState<QuestionStage | null>(null);
  const [managing, setManaging] = useState(false);
  const [manualCardId, setManualCardId] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [reviewState, setReviewState] = useState<PersistedQuestionReviewState>(() =>
    loadQuestionReviewState(getBrowserStorage(), userId),
  );
  const [sendingCardId, setSendingCardId] = useState<number | null>(null);
  const [movingStage, setMovingStage] = useState<QuestionStage | null>(null);
  const [learningAttempt, setLearningAttempt] = useState(false);
  const [attemptsExpanded, setAttemptsExpanded] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>({});
  const [msgMenu, setMsgMenu] = useState<{
    x: number;
    y: number;
    cardId: number;
    messageId: string;
    role: 'user' | 'assistant';
    speakText: string;
    canToggleThoughts: boolean;
    hasBelow: boolean;
  } | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const reviewStateRef = useRef(reviewState);
  reviewStateRef.current = reviewState;
  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  const loadedUserIdRef = useRef(userId);

  const commitReviewState = (
    updater: (prev: PersistedQuestionReviewState) => PersistedQuestionReviewState,
  ) => {
    const next = updater(reviewStateRef.current);
    if (next === reviewStateRef.current) return;
    reviewStateRef.current = next;
    saveQuestionReviewState(getBrowserStorage(), next, userIdRef.current);
    setReviewState(next);
  };

  // Reload isolated per-account saved sessions whenever the signed-in user changes.
  useEffect(() => {
    if (loadedUserIdRef.current === userId) return;
    loadedUserIdRef.current = userId;
    const loaded = loadQuestionReviewState(getBrowserStorage(), userId);
    reviewStateRef.current = loaded;
    setReviewState(loaded);
    setChatError(null);
  }, [userId]);

  // Flush the latest snapshot on abrupt tab close / page hide / reload.
  useEffect(() => {
    const flush = () => {
      saveQuestionReviewState(getBrowserStorage(), reviewStateRef.current, userIdRef.current);
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => {
      flush();
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
    };
  }, []);

  // Live tick so 2m / 20m / 2h cards flip to "due" automatically without refreshing
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  const now = useMemo(() => new Date(nowMs), [nowMs]);
  const stageSummaries = useMemo(
    () => summarizeQuestionStages(store.questions, now),
    [store.questions, now],
  );
  const newItemsCount = useMemo(
    () => countNewQuestions(store.questions),
    [store.questions],
  );

  const stageQuestions = useMemo(() => {
    if (!selectedStage) return [];
    const filtered = store.questions.filter((q) => getQuestionStage(q) === selectedStage);
    if (selectedStage === 'new') {
      return filtered.sort((a, b) => {
        const cmp = (a.created_at || '').localeCompare(b.created_at || '');
        return cmp !== 0 ? cmp : a.id - b.id;
      });
    }
    return filtered.sort((a, b) => new Date(a.due_at).getTime() - new Date(b.due_at).getTime());
  }, [store.questions, selectedStage]);

  const dueInStage = useMemo(() => {
    if (!selectedStage || selectedStage === 'mastered') return [];
    if (selectedStage === 'new') return stageQuestions;
    return stageQuestions.filter((q) => isQuestionDue(q, now));
  }, [stageQuestions, selectedStage, now]);

  const activeCard: QuestionItem | undefined = useMemo(() => {
    if (!selectedStage) return undefined;
    if (manualCardId !== null) {
      const found = stageQuestions.find((q) => q.id === manualCardId);
      if (found) return found;
    }
    if (selectedStage === 'mastered') return undefined;
    return dueInStage[0];
  }, [selectedStage, manualCardId, stageQuestions, dueInStage]);

  const activeStageSummary = selectedStage
    ? stageSummaries.find((s) => s.stage === selectedStage)
    : undefined;

  const activeSession = activeCard ? getQuestionReviewSession(reviewState, activeCard.id) : undefined;
  const activeMessages = activeSession?.messages ?? [];
  const draft = activeSession?.draft ?? '';
  const sending = Boolean(activeCard && sendingCardId === activeCard.id);
  const anySending = sendingCardId !== null;
  const visibleMessages = store.settings.hide_user_messages
    ? activeMessages.filter((m) => m.role === 'assistant')
    : activeMessages;
  const hasInterruptedReply =
    Boolean(activeCard) &&
    !sending &&
    !learningAttempt &&
    !movingStage &&
    hasUnansweredLastUserMessage(activeMessages);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [activeCard?.id, activeMessages.length, sending, learningAttempt]);

  useEffect(() => {
    setAttemptsExpanded(false);
  }, [activeCard?.id]);

  // Remember which card is active inside the open stage so returning restores it.
  useEffect(() => {
    if (!selectedStage || !activeCard) return;
    if (hasSavedReviewSession(reviewStateRef.current, activeCard.id)) {
      commitReviewState((prev) => setActiveCardForStage(prev, selectedStage, activeCard.id));
    }
  }, [selectedStage, activeCard?.id]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [draft, activeCard?.id]);

  const sttTargetRef = useRef<{ cardId: number; stage: QuestionStage | null; base: string } | null>(
    null,
  );
  const activeCardIdRef = useRef<number | null>(null);
  activeCardIdRef.current = activeCard?.id ?? null;
  const selectedStageRef = useRef<QuestionStage | null>(selectedStage);
  selectedStageRef.current = selectedStage;

  const stt = useLiveTranscription({
    onSessionStart: () => {
      const cardId = activeCardIdRef.current;
      if (cardId === null) return;
      const currentDraft = getQuestionReviewSession(reviewStateRef.current, cardId)?.draft ?? '';
      sttTargetRef.current = {
        cardId,
        stage: selectedStageRef.current,
        base: currentDraft,
      };
    },
    onTranscriptUpdate: (committed, interim) => {
      const target = sttTargetRef.current;
      if (!target) return;
      const nextDraft = mergeTranscript(target.base, committed, interim, ' ');
      commitReviewState((prev) => {
        const updated = upsertQuestionReviewSession(prev, target.cardId, { draft: nextDraft });
        return target.stage && nextDraft.trim().length > 0
          ? setActiveCardForStage(updated, target.stage, target.cardId)
          : updated;
      });
    },
  });

  useEffect(() => {
    if (stt.isActive && sttTargetRef.current && sttTargetRef.current.cardId !== activeCard?.id) {
      stt.stop();
      sttTargetRef.current = null;
    }
  }, [activeCard?.id, stt.isActive, stt.stop]);

  const handleOpenStage = (stage: QuestionStage) => {
    if (stt.isActive) stt.stop();
    sttTargetRef.current = null;
    const filtered = store.questions.filter((q) => getQuestionStage(q) === stage);
    const preferredCardId = resolvePreferredCardIdForStage(reviewStateRef.current, stage, filtered);
    setSelectedStage(stage);
    setManualCardId(preferredCardId);
    setChatError(null);
    setNowMs(Date.now());
  };

  const handleBack = () => {
    if (stt.isActive) stt.stop();
    sttTargetRef.current = null;
    if (selectedStage && activeCard && hasSavedReviewSession(reviewStateRef.current, activeCard.id)) {
      commitReviewState((prev) => setActiveCardForStage(prev, selectedStage, activeCard.id));
    }
    setSelectedStage(null);
    setManualCardId(null);
    setChatError(null);
    setNowMs(Date.now());
  };

  const requestReviewReply = async (cardId: number, messagesToSend: ReviewChatEntry[]) => {
    setSendingCardId(cardId);
    setChatError(null);
    try {
      const res = await onChatReview(
        cardId,
        messagesToSend.map((m) => ({ role: m.role, text: m.text })),
      );
      const replyText = res.replyText.trim();
      if (replyText) {
        const thoughtInfo: ReviewThoughtsInfo | undefined = res.modelUsed
          ? {
              modelUsed: res.modelUsed,
              thinkingSummary: res.thinkingSummary,
              tokenUsage: res.tokenUsage,
              generationLatencyMs: res.generationLatencyMs,
            }
          : undefined;
        const assistantEntry: ReviewChatEntry = {
          id: `a_${Date.now()}`,
          role: 'assistant',
          text: replyText,
          ...(thoughtInfo ? { thoughtInfo } : {}),
          ...(res.metadata ? { metadata: res.metadata } : {}),
        };
        commitReviewState((prev) => {
          const current = getQuestionReviewSession(prev, cardId)?.messages ?? messagesToSend;
          return upsertQuestionReviewSession(prev, cardId, {
            messages: [...current, assistantEntry],
          });
        });
      }
    } catch (err: unknown) {
      setChatError(err instanceof Error ? err.message : 'Failed to evaluate answer.');
    } finally {
      setSendingCardId((prev) => (prev === cardId ? null : prev));
    }
  };

  const handleSendAnswer = async () => {
    if (!activeCard) return;
    if (stt.isActive) stt.stop();
    sttTargetRef.current = null;
    const cardId = activeCard.id;
    const currentSession = getQuestionReviewSession(reviewStateRef.current, cardId);
    const trimmed = (currentSession?.draft ?? '').trim();
    if (!trimmed || anySending) return;

    const existing = currentSession?.messages ?? [];
    const userMsg: ReviewChatEntry = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: trimmed,
    };
    const nextMessages = [...existing, userMsg];

    // Persist the user turn and active card BEFORE calling the API so even a sudden
    // power loss or refresh mid-reply keeps everything intact.
    commitReviewState((prev) => {
      const updated = upsertQuestionReviewSession(prev, cardId, {
        messages: nextMessages,
        draft: '',
      });
      return selectedStage ? setActiveCardForStage(updated, selectedStage, cardId) : updated;
    });

    await requestReviewReply(cardId, nextMessages);
  };

  const handleRetryLastReply = async () => {
    if (!activeCard || anySending) return;
    const cardId = activeCard.id;
    const existing = getQuestionReviewSession(reviewStateRef.current, cardId)?.messages ?? [];
    if (!hasUnansweredLastUserMessage(existing)) return;
    await requestReviewReply(cardId, existing);
  };

  const handleSelectStage = async (targetStage: QuestionStage) => {
    if (!activeCard || movingStage) return;
    if (stt.isActive) stt.stop();
    sttTargetRef.current = null;
    const movedCardId = activeCard.id;
    const messagesForCard = getQuestionReviewSession(reviewStateRef.current, movedCardId)?.messages ?? [];
    const hasUserTurn = messagesForCard.some((m) => m.role === 'user');
    const messagesPayload = hasUserTurn
      ? messagesForCard.map((m) => ({ role: m.role, text: m.text }))
      : undefined;

    setMovingStage(targetStage);
    if (hasUserTurn) {
      setLearningAttempt(true);
    }
    setChatError(null);
    try {
      const result = await onMoveStage(movedCardId, targetStage, messagesPayload);
      if (result && !result.ok) {
        setChatError(result.error || 'Could not move stage. Your conversation is saved.');
        return;
      }
      if (hasUserTurn && result && result.hadLearnError) {
        commitReviewState((prev) => {
          const cleared = selectedStage ? setActiveCardForStage(prev, selectedStage, null) : prev;
          return setActiveCardForStage(cleared, targetStage, movedCardId);
        });
        setManualCardId(null);
        setChatError('Stage moved, but this conversation could not be processed yet. It is kept with that card so nothing is lost.');
        return;
      }
      commitReviewState((prev) => clearQuestionReviewSession(prev, movedCardId));
      setManualCardId(null);
      setAttemptsExpanded(false);
      setNowMs(Date.now());
    } catch (err: unknown) {
      setChatError(
        err instanceof Error
          ? err.message
          : 'Could not move stage. Your conversation is saved.',
      );
    } finally {
      setMovingStage(null);
      setLearningAttempt(false);
    }
  };

  const handleDeleteCard = async (id: number) => {
    await onDelete(id);
    commitReviewState((prev) => clearQuestionReviewSession(prev, id));
    if (manualCardId === id) {
      setManualCardId(null);
    }
  };

  const handleDeleteBulkCards = async (ids: number[]) => {
    await onDeleteBulk(ids);
    const idSet = new Set(ids);
    commitReviewState((prev) => clearQuestionReviewSessions(prev, ids));
    if (manualCardId !== null && idSet.has(manualCardId)) {
      setManualCardId(null);
    }
  };

  const toggleReviewTrace = (cardId: number, messageId: string) => {
    const key = `${cardId}:${messageId}`;
    setExpandedTraces((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const clearTraceKeys = (cardId: number, messageIds: string[]) => {
    if (messageIds.length === 0) return;
    setExpandedTraces((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const id of messageIds) {
        const key = `${cardId}:${id}`;
        if (key in next) {
          delete next[key];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  };

  const handleDeleteReviewMessage = (cardId: number, messageId: string) => {
    const ttsKey = `qr:${cardId}:${messageId}`;
    if (tts && tts.activeMessageId === ttsKey) {
      tts.stop();
    }
    clearTraceKeys(cardId, [messageId]);
    commitReviewState((prev) => {
      const existing = getQuestionReviewSession(prev, cardId)?.messages;
      if (!existing) return prev;
      return upsertQuestionReviewSession(prev, cardId, {
        messages: existing.filter((m) => m.id !== messageId),
      });
    });
  };

  const handleDeleteBelowReviewMessage = (cardId: number, messageId: string) => {
    if (anySending) return;
    const existing = getQuestionReviewSession(reviewStateRef.current, cardId)?.messages ?? [];
    const idx = existing.findIndex((m) => m.id === messageId);
    if (idx < 0 || idx >= existing.length - 1) return;
    const removedIds = existing.slice(idx + 1).map((m) => m.id);
    if (tts && tts.activeMessageId && removedIds.some((id) => tts.activeMessageId === `qr:${cardId}:${id}`)) {
      tts.stop();
    }
    clearTraceKeys(cardId, removedIds);
    commitReviewState((prev) => {
      const current = getQuestionReviewSession(prev, cardId)?.messages ?? [];
      return upsertQuestionReviewSession(prev, cardId, {
        messages: current.slice(0, idx + 1),
      });
    });
  };

  const handleResendReviewMessage = async (cardId: number, messageId: string) => {
    if (anySending) return;
    const existing = getQuestionReviewSession(reviewStateRef.current, cardId)?.messages ?? [];
    const idx = existing.findIndex((m) => m.id === messageId);
    if (idx < 0) return;
    const target = existing[idx];
    if (target.role !== 'user' || !target.text.trim()) return;

    const removedIds = existing.slice(idx).map((m) => m.id);
    if (tts && tts.activeMessageId && removedIds.some((id) => tts.activeMessageId === `qr:${cardId}:${id}`)) {
      tts.stop();
    }
    clearTraceKeys(cardId, removedIds);

    const kept = existing.slice(0, idx);
    const freshUserMsg: ReviewChatEntry = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: target.text,
    };
    const nextMessages = [...kept, freshUserMsg];

    commitReviewState((prev) =>
      upsertQuestionReviewSession(prev, cardId, {
        messages: nextMessages,
      }),
    );
    await requestReviewReply(cardId, nextMessages);
  };

  const handleDeleteAllCards = async () => {
    await onDeleteAll();
    if (tts && tts.activeMessageId?.startsWith('qr:')) {
      tts.stop();
    }
    commitReviewState(() => createEmptyQuestionReviewState());
    setManualCardId(null);
    setChatError(null);
  };

  // === MANAGE ALL QUESTIONS VIEW ===
  if (managing) {
    return (
      <ManageQuestionsView
        store={store}
        now={now}
        onBack={() => {
          setManaging(false);
          setNowMs(Date.now());
        }}
        onCreate={onCreate}
        onUpdate={onUpdate}
        onDelete={handleDeleteCard}
        onDeleteBulk={handleDeleteBulkCards}
        onDeleteAll={handleDeleteAllCards}
      />
    );
  }

  // === STAGE BOXES OVERVIEW ===
  if (!selectedStage) {
    return (
      <div className="h-full overflow-y-auto px-5 md:px-10 pt-16 pb-10 lg:py-10">
        <div className="max-w-4xl mx-auto space-y-8">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <h1 className="text-2xl font-semibold tracking-tight text-neutral-900 dark:text-neutral-100">
              Question List
            </h1>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleOpenStage('new')}
                aria-label={`New Items: ${newItemsCount} ${newItemsCount === 1 ? 'card' : 'cards'}`}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#171717] text-neutral-900 dark:text-neutral-100 hover:border-black dark:hover:border-white hover:bg-neutral-50 dark:hover:bg-neutral-800 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Inbox className="w-3.5 h-3.5" />
                <span>New Items</span>
                {newItemsCount > 0 && (
                  <span className="font-mono text-[11px] tabular-nums text-neutral-500 dark:text-neutral-400">
                    {newItemsCount}
                  </span>
                )}
                {countSavedSessionsForStage(reviewState, store.questions, 'new') > 0 && (
                  <span className="h-1.5 w-1.5 rounded-full bg-neutral-900 dark:bg-neutral-100" title="Saved conversation in progress" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setManaging(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#171717] text-neutral-900 dark:text-neutral-100 hover:border-black dark:hover:border-white hover:bg-neutral-50 dark:hover:bg-neutral-800 transition-colors cursor-pointer whitespace-nowrap"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Manage Questions</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
            {stageSummaries.map((s) => {
              const isMastered = s.stage === 'mastered';
              const hasDue = !isMastered && s.due > 0;
              const nextWait =
                !isMastered && s.due === 0 && s.nextDueAt
                  ? formatDurationUntil(s.nextDueAt, now)
                  : null;

              const boxStyle = isMastered
                ? s.total > 0
                  ? 'border-neutral-400 dark:border-neutral-600 bg-neutral-100 dark:bg-neutral-900 hover:border-black dark:hover:border-neutral-400'
                  : 'border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#171717] hover:border-neutral-300 dark:hover:border-neutral-700'
                : hasDue
                  ? 'border-black dark:border-white bg-neutral-200/70 dark:bg-neutral-800/80 hover:border-neutral-700 dark:hover:border-neutral-200'
                  : 'border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#171717] hover:border-neutral-300 dark:hover:border-neutral-700';

              const inProgressCount = countSavedSessionsForStage(reviewState, store.questions, s.stage);

              return (
                <button
                  key={s.stage}
                  type="button"
                  onClick={() => handleOpenStage(s.stage)}
                  aria-label={`${s.label} stage: ${s.total} total${isMastered ? '' : `, ${s.due} due`}${inProgressCount > 0 ? `, ${inProgressCount} in progress` : ''}`}
                  className={`group flex flex-col justify-between text-left rounded-xl border p-5 min-h-[124px] transition-colors ${boxStyle}`}
                >
                  <div className="flex items-center justify-between gap-2 w-full">
                    <span
                      className={`text-sm font-medium ${
                        isMastered && s.total > 0
                          ? 'text-neutral-800 dark:text-neutral-200'
                          : hasDue
                            ? 'text-black dark:text-white'
                            : 'text-neutral-600 dark:text-neutral-400'
                      }`}
                    >
                      {s.label}
                    </span>
                    {inProgressCount > 0 && (
                      <span
                        data-testid={`stage-in-progress-${s.stage}`}
                        className="text-[11px] font-medium tabular-nums text-neutral-600 dark:text-neutral-300"
                      >
                        {inProgressCount} saved
                      </span>
                    )}
                  </div>

                  <div className="flex items-baseline justify-between gap-2 pt-4">
                    <span className="text-3xl font-semibold tracking-tight tabular-nums text-neutral-900 dark:text-neutral-100">
                      {s.total}
                    </span>

                    {isMastered ? (
                      <span className="text-xs font-medium text-neutral-600 dark:text-neutral-400 tabular-nums">
                        {s.total === 1 ? 'card' : 'cards'}
                      </span>
                    ) : (
                      <span
                        className={`text-xs font-medium tabular-nums ${
                          hasDue
                            ? 'text-black dark:text-white'
                            : 'text-neutral-400 dark:text-neutral-500'
                        }`}
                      >
                        {hasDue ? `${s.due} due` : nextWait ? nextWait : '0 due'}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  // === STAGE CHAT REVIEW VIEW ===
  const currentCardStage = activeCard ? getQuestionStage(activeCard) : selectedStage;

  return (
    <div className="relative flex flex-col h-full min-h-0">
      {/* Floating Back button — mirrors top-right trash button inside content area */}
      <button
        type="button"
        onClick={handleBack}
        aria-label="Back to stages"
        className="absolute top-2.5 left-3 z-30 h-9 w-9 inline-flex items-center justify-center rounded-lg text-neutral-400 hover:text-black dark:hover:text-white hover:bg-neutral-200/70 dark:hover:bg-neutral-800/70 transition-colors"
      >
        <ArrowLeft className="w-4 h-4" />
      </button>

      {/* Floating Trash button (top-right, no header bar) */}
      {activeCard && (
        <button
          type="button"
          onClick={() => void handleDeleteCard(activeCard.id)}
          aria-label={`Delete question ${activeCard.id}`}
          title="Delete question"
          className="absolute top-2.5 right-3 z-30 h-9 w-9 inline-flex items-center justify-center rounded-lg text-neutral-400 hover:text-black dark:hover:text-white hover:bg-neutral-200/70 dark:hover:bg-neutral-800/70 transition-colors"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      )}

      {/* Chat / Waiting Area */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-5 md:px-8 pt-14 pb-6">
        <div
          className={`max-w-3xl mx-auto ${
            activeCard ? 'space-y-6' : 'h-full flex flex-col justify-center'
          }`}
        >
          {activeCard ? (
            <>
              {/* Active Question Prompt (opens the conversation) */}
              <article className="flex flex-col items-start">
                <div className="w-full pb-4 border-b border-neutral-400 dark:border-neutral-500 space-y-2.5">
                  {Array.isArray(activeCard.review_attempts) && activeCard.review_attempts.length > 0 && (
                    <div className="space-y-2">
                      <button
                        type="button"
                        data-testid="review-attempts-toggle"
                        aria-expanded={attemptsExpanded}
                        onClick={() => setAttemptsExpanded((prev) => !prev)}
                        className="inline-flex items-center gap-1.5 text-[11px] font-medium text-neutral-500 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100 transition-colors cursor-pointer"
                      >
                        {attemptsExpanded ? (
                          <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span>{buildAttemptBannerLabel(activeCard.review_attempts.length)}</span>
                      </button>

                      {attemptsExpanded && (
                        <div
                          data-testid="review-attempts-panel"
                          className="rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-900/50 divide-y divide-neutral-200/70 dark:divide-neutral-800/80"
                        >
                          {[...activeCard.review_attempts].reverse().map((attempt, revIdx) => {
                            const attemptNumber = activeCard.review_attempts!.length - revIdx;
                            const stageMeta = getQuestionStageMeta(attempt.stage_after);
                            const dateStr = (attempt.reviewed_at || '').slice(0, 10);
                            return (
                              <div key={attempt.id || `${attemptNumber}-${dateStr}`} className="px-3.5 py-2.5 space-y-1.5 text-xs">
                                <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-neutral-500 dark:text-neutral-400">
                                  <span className="font-semibold text-neutral-800 dark:text-neutral-200">
                                    Attempt #{attemptNumber}
                                  </span>
                                  {dateStr && <span>{dateStr}</span>}
                                  <span className="px-1.5 py-0.5 rounded border border-neutral-200 dark:border-neutral-700 text-[10px] text-neutral-700 dark:text-neutral-300">
                                    {stageMeta.shortLabel}
                                  </span>
                                </div>
                                <p className="text-neutral-800 dark:text-neutral-200 leading-relaxed rtl-auto">
                                  {attempt.summary}
                                </p>
                                {attempt.understood.length > 0 && (
                                  <p className="text-[11px] text-neutral-600 dark:text-neutral-400 leading-relaxed rtl-auto">
                                    <span className="font-medium text-neutral-800 dark:text-neutral-200">Got right: </span>
                                    {attempt.understood.join(' · ')}
                                  </p>
                                )}
                                {attempt.missed.length > 0 && (
                                  <p className="text-[11px] text-neutral-600 dark:text-neutral-400 leading-relaxed rtl-auto">
                                    <span className="font-medium text-neutral-800 dark:text-neutral-200">Missed: </span>
                                    {attempt.missed.join(' · ')}
                                  </p>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                  <MarkdownText content={activeCard.prompt} className="prose-scale font-medium" />
                </div>
              </article>

              {/* Conversation messages (respects hide_user_messages just like main ChatView) */}
              {visibleMessages.map((msg) => {
                const isUser = msg.role === 'user';
                const msgIdx = activeMessages.findIndex((m) => m.id === msg.id);
                const hasBelow = msgIdx >= 0 && msgIdx < activeMessages.length - 1;
                const traceKey = `${activeCard.id}:${msg.id}`;
                return (
                  <article
                    key={msg.id}
                    className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                  >
                    {isUser ? (
                      <div
                        data-testid="review-user-message-bubble"
                        onContextMenu={(e) => {
                          if (!activeCard) return;
                          e.preventDefault();
                          e.stopPropagation();
                          setMsgMenu({
                            x: e.clientX,
                            y: e.clientY,
                            cardId: activeCard.id,
                            messageId: msg.id,
                            role: 'user',
                            speakText: '',
                            canToggleThoughts: false,
                            hasBelow,
                          });
                        }}
                        className="max-w-[85%] px-4 py-3 rounded-xl bg-black text-white dark:bg-white dark:text-black text-sm leading-relaxed whitespace-pre-wrap"
                      >
                        <BidiText text={msg.text} />
                      </div>
                    ) : (
                      <div
                        data-testid="review-assistant-message-bubble"
                        onContextMenu={(e) => {
                          if (!activeCard) return;
                          e.preventDefault();
                          e.stopPropagation();
                          setMsgMenu({
                            x: e.clientX,
                            y: e.clientY,
                            cardId: activeCard.id,
                            messageId: msg.id,
                            role: 'assistant',
                            speakText: msg.text,
                            canToggleThoughts: Boolean(msg.metadata || msg.thoughtInfo),
                            hasBelow,
                          });
                        }}
                        className={`w-full ${
                          store.settings.hide_user_messages
                            ? 'pb-4 border-b border-neutral-400 dark:border-neutral-500'
                            : ''
                        }`}
                      >
                        <MarkdownText content={msg.text} className="prose-scale" />
                        {msg.metadata ? (
                          <div className="mt-2">
                            <MessageTraceBox
                              meta={msg.metadata}
                              open={Boolean(expandedTraces[traceKey])}
                              onToggle={() => toggleReviewTrace(activeCard.id, msg.id)}
                            />
                          </div>
                        ) : (
                          msg.thoughtInfo && (
                            <ReviewThoughtsPanel
                              info={msg.thoughtInfo}
                              open={Boolean(expandedTraces[traceKey])}
                              onClose={() => toggleReviewTrace(activeCard.id, msg.id)}
                            />
                          )
                        )}
                      </div>
                    )}
                  </article>
                );
              })}

              {sending && (
                <div className="py-2" role="status" aria-live="polite">
                  <span className="quiet-breath">Working</span>
                </div>
              )}

              {hasInterruptedReply && (
                <div
                  data-testid="review-interrupted-reply"
                  className="flex items-center justify-end gap-3 text-xs text-neutral-500 dark:text-neutral-400"
                >
                  <span>Reply didn&apos;t finish. Your message is saved.</span>
                  <button
                    type="button"
                    onClick={() => void handleRetryLastReply()}
                    className="font-medium text-neutral-900 dark:text-neutral-100 underline underline-offset-4 hover:text-black dark:hover:text-white transition-colors cursor-pointer"
                  >
                    Retry reply
                  </button>
                </div>
              )}

              {learningAttempt && (
                <div
                  data-testid="review-learning-indicator"
                  className="py-2"
                  role="status"
                  aria-live="polite"
                >
                  <span className="quiet-breath">Learning from this conversation</span>
                </div>
              )}

              {chatError && (
                <p role="alert" className="text-xs text-neutral-800 dark:text-neutral-200">
                  {chatError}
                </p>
              )}
            </>
          ) : (
            <div className="space-y-6 w-full max-w-2xl mx-auto">
              <div className="text-center space-y-1.5">
                <p className="text-base font-medium text-neutral-700 dark:text-neutral-200">
                  {selectedStage === 'mastered'
                    ? stageQuestions.length === 0
                      ? 'No mastered questions yet'
                      : `${stageQuestions.length} mastered`
                    : selectedStage === 'new'
                      ? 'No new items'
                      : stageQuestions.length === 0
                        ? 'Empty'
                        : 'Nothing due right now'}
                </p>
                {selectedStage !== 'mastered' && selectedStage !== 'new' && activeStageSummary?.nextDueAt && (
                  <p className="text-xs text-neutral-400 dark:text-neutral-500 tabular-nums">
                    Next in {formatDurationUntil(activeStageSummary.nextDueAt, now)}
                  </p>
                )}
              </div>

              {stageQuestions.length > 0 && (
                <div className="divide-y divide-neutral-200/80 dark:divide-neutral-800/80 border-t border-b border-neutral-200/80 dark:border-neutral-800/80">
                  {stageQuestions.map((q) => {
                    const due = selectedStage !== 'new' && isQuestionDue(q, now);
                    const wait =
                      selectedStage === 'mastered' || selectedStage === 'new'
                        ? null
                        : due
                          ? 'due'
                          : formatDurationUntil(q.due_at, now);
                    return (
                      <div key={q.id} className="flex items-center justify-between gap-3 py-3">
                        <button
                          type="button"
                          onClick={() => setManualCardId(q.id)}
                          className="flex-1 min-w-0 text-left group"
                        >
                          <BidiText
                            text={q.prompt}
                            className="text-sm text-neutral-800 dark:text-neutral-200 group-hover:text-black dark:group-hover:text-white truncate transition-colors"
                          />
                        </button>
                        <div className="flex items-center gap-2 shrink-0">
                          {hasSavedReviewSession(reviewState, q.id) && (
                            <span className="text-[11px] font-medium text-neutral-700 dark:text-neutral-300">
                              saved
                            </span>
                          )}
                          {wait && (
                            <span
                              className={`text-xs tabular-nums ${
                                due
                                  ? 'text-black dark:text-white font-medium'
                                  : 'text-neutral-400 dark:text-neutral-500'
                              }`}
                            >
                              {wait}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleDeleteCard(q.id)}
                            aria-label={`Delete question ${q.id}`}
                            className="p-1 rounded text-neutral-400 hover:text-black dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Stage Strip + Minimal Empty Chat Box (no extra buttons) */}
      {activeCard && (
        <div className="px-5 md:px-8 pb-5 pt-2 shrink-0">
          <div className="max-w-3xl mx-auto space-y-2.5">
            {/* Clickable Stage Selector directly above the textbox */}
            <div
              role="group"
              aria-label="Move question to stage"
              className="flex items-center gap-1.5 overflow-x-auto pb-0.5"
            >
              {QUESTION_STAGES.map((s) => {
                const isCurrent = currentCardStage === s.id;
                const isMastered = s.id === 'mastered';
                const busy = movingStage === s.id;
                return (
                  <button
                    key={s.id}
                    type="button"
                    disabled={Boolean(movingStage)}
                    onClick={() => void handleSelectStage(s.id)}
                    aria-pressed={isCurrent}
                    className={`px-2.5 py-1 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                      isMastered
                        ? isCurrent
                          ? 'border-black bg-black text-white dark:border-white dark:bg-white dark:text-black'
                          : 'border-neutral-300 dark:border-neutral-700 text-neutral-800 dark:text-neutral-200 bg-neutral-100 dark:bg-neutral-900 hover:bg-neutral-200 dark:hover:bg-neutral-800'
                        : isCurrent
                          ? 'border-black bg-black text-white dark:border-white dark:bg-white dark:text-black'
                          : 'border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 bg-white dark:bg-[#171717] hover:border-black hover:text-black dark:hover:border-white dark:hover:text-white'
                    }`}
                  >
                    {busy ? '...' : s.shortLabel}
                  </button>
                );
              })}
            </div>

            {/* Quiz answer composer with live speech-to-text */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSendAnswer();
              }}
            >
              <div className="rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#171717] focus-within:ring-2 focus-within:ring-neutral-400/40 dark:focus-within:ring-white/25 transition-shadow">
                <div className="flex items-end gap-1.5">
                  <textarea
                    ref={textareaRef}
                    aria-label="Answer input"
                    rows={1}
                    value={draft}
                    disabled={learningAttempt || Boolean(movingStage)}
                    onChange={(e) => {
                      if (!activeCard) return;
                      const value = e.target.value;
                      const cardId = activeCard.id;
                      if (stt.isActive && sttTargetRef.current?.cardId === cardId) {
                        sttTargetRef.current.base = value;
                      }
                      commitReviewState((prev) => {
                        const updated = upsertQuestionReviewSession(prev, cardId, { draft: value });
                        return selectedStage && value.trim().length > 0
                          ? setActiveCardForStage(updated, selectedStage, cardId)
                          : updated;
                      });
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleSendAnswer();
                      }
                    }}
                    placeholder={learningAttempt ? 'Learning from this conversation...' : 'Type your answer...'}
                    className="block flex-1 min-w-0 resize-none pl-4 pr-1 py-2.5 text-sm leading-5 min-h-[42px] max-h-[180px] overflow-y-auto bg-transparent text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 focus:outline-none disabled:opacity-50 rtl-auto"
                  />
                  <div className="flex h-[42px] shrink-0 items-center justify-center pr-2">
                    <SttMicButton
                      status={stt.status}
                      onClick={stt.toggle}
                      disabled={learningAttempt || Boolean(movingStage)}
                      label="answer dictation"
                    />
                  </div>
                </div>
              </div>
              {stt.error && (
                <p role="alert" className="mt-1.5 px-1 text-[11px] text-neutral-400">
                  {stt.error}
                </p>
              )}
            </form>
          </div>
        </div>
      )}

      {msgMenu && (
        <MessageContextMenu
          x={msgMenu.x}
          y={msgMenu.y}
          role={msgMenu.role}
          ttsStatus={
            tts && tts.activeMessageId === `qr:${msgMenu.cardId}:${msgMenu.messageId}`
              ? tts.status
              : 'idle'
          }
          canReadAloud={Boolean(tts && msgMenu.speakText.trim())}
          onReadAloud={() => {
            if (tts && msgMenu.role === 'assistant') {
              void tts.readAloud(
                `qr:${msgMenu.cardId}:${msgMenu.messageId}`,
                msgMenu.speakText,
              );
            }
          }}
          onStopReading={() => {
            tts?.stop();
          }}
          canToggleThoughts={msgMenu.canToggleThoughts}
          thoughtsOpen={Boolean(expandedTraces[`${msgMenu.cardId}:${msgMenu.messageId}`])}
          onToggleThoughts={() => {
            toggleReviewTrace(msgMenu.cardId, msgMenu.messageId);
          }}
          canResend={!sending}
          onResend={() => {
            void handleResendReviewMessage(msgMenu.cardId, msgMenu.messageId);
          }}
          canDeleteBelow={!sending && msgMenu.hasBelow}
          onDeleteBelow={() => {
            handleDeleteBelowReviewMessage(msgMenu.cardId, msgMenu.messageId);
          }}
          onDelete={() => {
            handleDeleteReviewMessage(msgMenu.cardId, msgMenu.messageId);
          }}
          onClose={() => setMsgMenu(null)}
        />
      )}
    </div>
  );
};
