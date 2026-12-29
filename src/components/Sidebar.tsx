import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Brain,
  CalendarCheck,
  History,
  Loader2,
  Pencil,
  Plus,
  Repeat,
  Settings,
  Trash2,
} from 'lucide-react';
import type { LearnerStore } from '../../shared/types';
import { summarizeQuestionQueue } from '../../shared/spacedRepetition';
import { getUninterpretedMessages } from '../../shared/learnerLogic';
import { reorderChatThreadIds, splitChatThreadsByArchive } from '../../shared/chatOrder';
import { SunglassesIcon } from './SunglassesIcon';

export type NavSection =
  | 'chat'
  | 'incognito'
  | 'textbooks'
  | 'state'
  | 'plans'
  | 'questions'
  | 'settings';

interface SidebarProps {
  store: LearnerStore;
  activeSection: NavSection;
  interpreting: boolean;
  onSelectSection: (section: NavSection) => void;
  onCreateChat: () => void;
  onSelectChat: (id: string) => void;
  onRenameChat: (id: string, nextTitle: string) => void | Promise<void>;
  onDeleteChat: (id: string) => void;
  onArchiveChat?: (id: string, archived: boolean) => void | Promise<void>;
  onReorderChats?: (orderedIds: string[]) => void | Promise<void>;
  unreadThreadIds?: ReadonlySet<string>;
  streamingThreadIds?: ReadonlySet<string>;
  onInterpretSession: () => void;
  onCloseDrawer: () => void;
}

interface ChatContextMenuState {
  threadId: string;
  x: number;
  y: number;
}

export const Sidebar: React.FC<SidebarProps> = ({
  store,
  activeSection,
  interpreting,
  onSelectSection,
  onCreateChat,
  onSelectChat,
  onRenameChat,
  onDeleteChat,
  onArchiveChat,
  onReorderChats,
  unreadThreadIds,
  streamingThreadIds,
  onInterpretSession,
  onCloseDrawer,
}) => {
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [contextMenu, setContextMenu] = useState<ChatContextMenuState | null>(null);
  const [showArchive, setShowArchive] = useState(false);
  const [archiveDragOver, setArchiveDragOver] = useState(false);
  const [draggedThreadId, setDraggedThreadId] = useState<string | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{
    threadId: string;
    position: 'before' | 'after';
  } | null>(null);
  const draggedThreadIdRef = useRef<string | null>(null);
  const suppressClickRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (editingThreadId && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editingThreadId]);

  useEffect(() => {
    if (!contextMenu) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (menuRef.current && menuRef.current.contains(e.target as Node)) return;
      setContextMenu(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    const handleClose = () => setContextMenu(null);

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleClose);
    window.addEventListener('scroll', handleClose, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleClose);
      window.removeEventListener('scroll', handleClose, true);
    };
  }, [contextMenu]);

  const qSummary = summarizeQuestionQueue(store.questions);
  const allThreads = Array.isArray(store.chat_threads) ? store.chat_threads : [];
  const { active: activeThreads, archived: archivedThreads } = splitChatThreadsByArchive(allThreads);
  const visibleThreads = showArchive ? archivedThreads : activeThreads;
  const activeThread = store.active_thread_id
    ? allThreads.find((t) => t.id === store.active_thread_id) ?? null
    : null;
  const pendingInterpretCount = activeThread
    ? getUninterpretedMessages(activeThread).length
    : store.active_chat.length;
  const contextThread = contextMenu
    ? allThreads.find((t) => t.id === contextMenu.threadId) ?? null
    : null;

  const commitRename = () => {
    if (!editingThreadId) return;
    const targetId = editingThreadId;
    const currentThread = allThreads.find((t) => t.id === targetId);
    const cleaned = draftTitle.trim();
    setEditingThreadId(null);
    if (cleaned && cleaned !== (currentThread?.title ?? '').trim()) {
      void onRenameChat(targetId, cleaned);
    }
  };

  const resetDragState = () => {
    draggedThreadIdRef.current = null;
    setDraggedThreadId(null);
    setDropIndicator(null);
    setArchiveDragOver(false);
  };

  const commitReorder = (draggedId: string, targetId: string, position: 'before' | 'after') => {
    if (!onReorderChats) return;
    const currentIds = activeThreads.map((t) => t.id);
    const nextIds = reorderChatThreadIds(currentIds, draggedId, targetId, position);
    const unchanged =
      nextIds.length === currentIds.length && nextIds.every((id, idx) => id === currentIds[idx]);
    if (!unchanged) {
      void onReorderChats(nextIds);
    }
  };

  const openPlansCount = (store.plans ?? []).filter((p) => p.status === 'open').length;

  const navItems: Array<{
    id: NavSection;
    label: string;
    icon: React.ReactNode;
    meta?: string;
  }> = [
    {
      id: 'state',
      label: 'My State',
      icon: <Brain className="w-4 h-4" />,
    },
    {
      id: 'plans',
      label: 'Plans',
      icon: <CalendarCheck className="w-4 h-4" />,
      meta: openPlansCount > 0 ? String(openPlansCount) : undefined,
    },
    {
      id: 'questions',
      label: 'Question List',
      icon: <Repeat className="w-4 h-4" />,
      meta:
        qSummary.due > 0
          ? `${qSummary.due} due`
          : qSummary.total > 0
            ? String(qSummary.total)
            : undefined,
    },
    {
      id: 'settings',
      label: 'Settings',
      icon: <Settings className="w-4 h-4" />,
    },
  ];

  const handleNav = (id: NavSection) => {
    onSelectSection(id);
    onCloseDrawer();
  };

  return (
    <div className="flex flex-col h-full w-full bg-transparent">
      {/* Primary Nav */}
      <nav aria-label="Workspace navigation" className="px-3 py-4 space-y-1 shrink-0">
        {navItems.map((item) => {
          const isActive = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNav(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                isActive
                  ? 'bg-neutral-900 text-white shadow-xs dark:bg-white dark:text-neutral-950 dark:shadow-none'
                  : 'text-neutral-700 dark:text-neutral-300 hover:bg-black/[0.055] dark:hover:bg-white/[0.07] hover:text-neutral-950 dark:hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2.5 truncate">
                {item.icon}
                <span>{item.label}</span>
              </span>
              {item.meta && (
                <span
                  className={`font-mono text-xs tabular-nums ${
                    isActive ? 'text-neutral-300 dark:text-neutral-600' : 'text-neutral-500 dark:text-neutral-500'
                  }`}
                >
                  {item.meta}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Multi-Chat Threads */}
      <div className="flex-1 min-h-0 flex flex-col px-3 pb-3 pt-1">
        <div className="flex items-center gap-2 px-1 mb-2.5 shrink-0 select-none">
          <button
            type="button"
            onClick={() => {
              if (showArchive) {
                setShowArchive(false);
                setContextMenu(null);
              }
            }}
            className={`shrink-0 text-[11px] font-medium tracking-[0.02em] transition-colors ${
              showArchive
                ? 'cursor-pointer text-neutral-500 hover:text-neutral-950 dark:text-neutral-400 dark:hover:text-white'
                : 'cursor-default text-neutral-500 dark:text-neutral-400'
            }`}
            aria-label="Active chats"
          >
            Chats
          </button>
          <span className="h-px flex-1 bg-black/[0.1] dark:bg-white/[0.1]" />
          <button
            type="button"
            onClick={() => {
              setContextMenu(null);
              setEditingThreadId(null);
              setShowArchive((prev) => !prev);
            }}
            onDragOver={(e) => {
              const activeDraggedId = draggedThreadIdRef.current;
              const hasThreadMime =
                Array.from(e.dataTransfer.types ?? []).includes('application/x-matn-thread-id');
              if (!activeDraggedId && !hasThreadMime) return;
              if (!onArchiveChat) return;
              if (activeDraggedId) {
                const dragged = allThreads.find((t) => t.id === activeDraggedId);
                if (!dragged || dragged.archived) return;
              }
              e.preventDefault();
              e.stopPropagation();
              e.dataTransfer.dropEffect = 'move';
              if (!archiveDragOver) setArchiveDragOver(true);
            }}
            onDragLeave={() => {
              setArchiveDragOver(false);
            }}
            onDrop={(e) => {
              const activeDraggedId =
                draggedThreadIdRef.current ||
                e.dataTransfer.getData('application/x-matn-thread-id') ||
                e.dataTransfer.getData('text/plain');
              setArchiveDragOver(false);
              if (!activeDraggedId || !onArchiveChat) return;
              const dragged = allThreads.find((t) => t.id === activeDraggedId);
              if (!dragged || dragged.archived) {
                resetDragState();
                return;
              }
              e.preventDefault();
              e.stopPropagation();
              resetDragState();
              void onArchiveChat(activeDraggedId, true);
            }}
            aria-label={
              archivedThreads.length > 0
                ? `Archived chats (${archivedThreads.length})`
                : 'Archived chats'
            }
            aria-pressed={showArchive}
            title={
              archivedThreads.length > 0
                ? `Archived chats (${archivedThreads.length}) — drag a chat here to archive`
                : 'Archived chats — drag a chat here to archive'
            }
            data-testid="archive-chats-button"
            className={`flex h-6 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition-all focus:outline-none focus-visible:ring-1 focus-visible:ring-neutral-400/60 dark:focus-visible:ring-white/30 ${
              archiveDragOver
                ? 'scale-110 bg-neutral-900 text-white ring-2 ring-neutral-900/25 dark:bg-white dark:text-neutral-950 dark:ring-white/30'
                : showArchive
                  ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-950'
                  : draggedThreadId && !allThreads.find((t) => t.id === draggedThreadId)?.archived
                    ? 'bg-black/[0.06] text-neutral-900 ring-1 ring-dashed ring-neutral-400 dark:bg-white/[0.1] dark:text-white dark:ring-neutral-500'
                    : 'text-neutral-500 dark:text-neutral-400 hover:bg-black/[0.06] dark:hover:bg-white/[0.08] hover:text-neutral-950 dark:hover:text-white'
            }`}
          >
            <Archive className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
          <span className="h-px flex-1 bg-black/[0.1] dark:bg-white/[0.1]" />
          <button
            type="button"
            onClick={() => handleNav('incognito')}
            aria-label="Incognito chat"
            aria-current={activeSection === 'incognito' ? 'page' : undefined}
            title="Incognito chat (private, temporary)"
            data-testid="incognito-chat-button"
            className={`flex h-5 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-neutral-400/60 dark:focus-visible:ring-white/30 ${
              activeSection === 'incognito'
                ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-950'
                : 'text-neutral-500 dark:text-neutral-400 hover:bg-black/[0.06] dark:hover:bg-white/[0.08] hover:text-neutral-950 dark:hover:text-white'
            }`}
          >
            <SunglassesIcon className="h-3.5 w-3.5" />
          </button>
        </div>

        {showArchive && (
          <div className="mb-1.5 flex items-center justify-between px-2 text-[11px] text-neutral-500 dark:text-neutral-400 shrink-0">
            <span className="font-medium tabular-nums">
              Archived{archivedThreads.length > 0 ? ` (${archivedThreads.length})` : ''}
            </span>
            <button
              type="button"
              onClick={() => setShowArchive(false)}
              className="inline-flex cursor-pointer items-center gap-1 hover:text-neutral-950 dark:hover:text-white transition-colors"
            >
              <ArrowLeft className="h-3 w-3" />
              <span>Back</span>
            </button>
          </div>
        )}

        <div
          className="flex-1 overflow-y-auto chat-scroll space-y-0.5 pr-0.5"
          onDragOver={(e) => {
            if (showArchive) return;
            const activeDraggedId = draggedThreadIdRef.current;
            if (!activeDraggedId || activeThreads.length < 2) return;
            const lastThread = activeThreads[activeThreads.length - 1];
            if (e.target === e.currentTarget && lastThread && lastThread.id !== activeDraggedId) {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              setDropIndicator((prev) =>
                prev?.threadId === lastThread.id && prev.position === 'after'
                  ? prev
                  : { threadId: lastThread.id, position: 'after' },
              );
            }
          }}
          onDrop={(e) => {
            if (showArchive) return;
            const activeDraggedId =
              draggedThreadIdRef.current || e.dataTransfer.getData('text/plain');
            const lastThread = activeThreads[activeThreads.length - 1];
            if (!activeDraggedId || !lastThread || e.target !== e.currentTarget) return;
            e.preventDefault();
            if (activeDraggedId !== lastThread.id) {
              commitReorder(activeDraggedId, lastThread.id, 'after');
            }
            resetDragState();
          }}
        >
          {visibleThreads.length === 0 ? (
            <div className="px-2 py-2 space-y-1">
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                {showArchive ? 'No archived chats yet' : 'No chats yet'}
              </p>
              {showArchive && (
                <p className="text-[11px] leading-snug text-neutral-400 dark:text-neutral-500">
                  Drag a chat onto the archive box above to store it here.
                </p>
              )}
            </div>
          ) : (
            visibleThreads.map((thread) => {
              const isSelected = activeSection === 'chat' && store.active_thread_id === thread.id;
              const isRenaming = editingThreadId === thread.id;
              const isPastReview = thread.kind === 'past_review';
              const isDragging = draggedThreadId === thread.id;
              const isStreaming = Boolean(streamingThreadIds?.has(thread.id));
              const isUnread = !isSelected && Boolean(unreadThreadIds?.has(thread.id));
              const canDrag =
                !showArchive &&
                !isRenaming &&
                (Boolean(onReorderChats) || Boolean(onArchiveChat));
              const showDropBefore =
                dropIndicator?.threadId === thread.id && dropIndicator.position === 'before';
              const showDropAfter =
                dropIndicator?.threadId === thread.id && dropIndicator.position === 'after';
              const displayTitle = thread.title || 'New chat';
              return (
                <div
                  key={thread.id}
                  data-thread-id={thread.id}
                  draggable={canDrag}
                  onDragStart={(e) => {
                    if (!canDrag) {
                      e.preventDefault();
                      return;
                    }
                    setContextMenu(null);
                    draggedThreadIdRef.current = thread.id;
                    suppressClickRef.current = true;
                    setDraggedThreadId(thread.id);
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('application/x-matn-thread-id', thread.id);
                    e.dataTransfer.setData('text/plain', thread.id);
                  }}
                  onDragOver={(e) => {
                    const activeDraggedId = draggedThreadIdRef.current;
                    if (!activeDraggedId || activeDraggedId === thread.id) return;
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = 'move';
                    const rect = e.currentTarget.getBoundingClientRect();
                    const position: 'before' | 'after' =
                      e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                    setDropIndicator((prev) =>
                      prev?.threadId === thread.id && prev.position === position
                        ? prev
                        : { threadId: thread.id, position },
                    );
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      setDropIndicator((prev) =>
                        prev?.threadId === thread.id ? null : prev,
                      );
                    }
                  }}
                  onDrop={(e) => {
                    const activeDraggedId =
                      draggedThreadIdRef.current || e.dataTransfer.getData('text/plain');
                    if (!activeDraggedId || activeDraggedId === thread.id) {
                      resetDragState();
                      return;
                    }
                    e.preventDefault();
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    const position: 'before' | 'after' =
                      e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                    commitReorder(activeDraggedId, thread.id, position);
                    resetDragState();
                  }}
                  onDragEnd={() => {
                    resetDragState();
                    window.setTimeout(() => {
                      suppressClickRef.current = false;
                    }, 0);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const menuWidth = 148;
                    const menuHeight = 84;
                    const x = Math.min(e.clientX, window.innerWidth - menuWidth - 8);
                    const y = Math.min(e.clientY, window.innerHeight - menuHeight - 8);
                    setContextMenu({
                      threadId: thread.id,
                      x: Math.max(8, x),
                      y: Math.max(8, y),
                    });
                  }}
                  className={`group relative flex items-center rounded-md px-2 py-1.5 text-xs transition-colors ${
                    isDragging ? 'opacity-40' : ''
                  } ${
                    isSelected
                      ? 'bg-white/90 dark:bg-white/[0.1] text-neutral-950 dark:text-white font-medium shadow-xs dark:shadow-none'
                      : isUnread
                        ? 'text-neutral-950 dark:text-white font-medium hover:bg-black/[0.05] dark:hover:bg-white/[0.06]'
                        : 'text-neutral-600 dark:text-neutral-400 hover:bg-black/[0.05] dark:hover:bg-white/[0.06] hover:text-neutral-950 dark:hover:text-neutral-100'
                  }`}
                >
                  {showDropBefore && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute -top-[2px] left-1.5 right-1.5 h-[2px] rounded-full bg-neutral-900 dark:bg-white"
                    />
                  )}
                  {isRenaming ? (
                    <input
                      ref={inputRef}
                      type="text"
                      value={draftTitle}
                      maxLength={120}
                      onChange={(e) => setDraftTitle(e.target.value)}
                      onBlur={commitRename}
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitRename();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          setEditingThreadId(null);
                        }
                      }}
                      aria-label="Rename chat session"
                      className="rtl-auto w-full rounded bg-neutral-100 px-1.5 py-0.5 text-xs font-normal text-neutral-950 outline-none ring-1 ring-neutral-400 dark:bg-[#262626] dark:text-[#f4f4f4] dark:ring-[#444444]"
                    />
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          if (suppressClickRef.current) return;
                          onSelectChat(thread.id);
                          onCloseDrawer();
                        }}
                        className={`flex flex-1 min-w-0 items-center gap-1.5 text-left ${
                          canDrag ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
                        }`}
                        title={displayTitle}
                      >
                        {isPastReview && (
                          <History className="w-3 h-3 shrink-0 opacity-65" />
                        )}
                        <span className="flex-1 min-w-0 truncate rtl-auto">{displayTitle}</span>
                        {isStreaming ? (
                          <Loader2
                            aria-label="Generating reply"
                            className="w-3 h-3 shrink-0 animate-spin opacity-60"
                          />
                        ) : isUnread ? (
                          <span
                            aria-label="Unread reply"
                            data-testid={`thread-unread-dot-${thread.id}`}
                            className="h-1.5 w-1.5 shrink-0 rounded-full bg-neutral-900 dark:bg-white"
                          />
                        ) : null}
                      </button>
                      {showArchive && onArchiveChat && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void onArchiveChat(thread.id, false);
                          }}
                          aria-label={`Restore ${displayTitle} to Chats`}
                          title="Restore to Chats"
                          className="ml-1 flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-neutral-400 opacity-0 transition-opacity hover:bg-black/[0.06] hover:text-neutral-950 focus:opacity-100 group-hover:opacity-100 dark:hover:bg-white/[0.08] dark:hover:text-white"
                        >
                          <ArchiveRestore className="h-3 w-3" />
                        </button>
                      )}
                    </>
                  )}
                  {showDropAfter && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute -bottom-[2px] left-1.5 right-1.5 h-[2px] rounded-full bg-neutral-900 dark:bg-white"
                    />
                  )}
                </div>
              );
            })
          )}

          {!showArchive && (
            <button
              type="button"
              onDragOver={(e) => {
                const activeDraggedId = draggedThreadIdRef.current;
                const lastThread = activeThreads[activeThreads.length - 1];
                if (!activeDraggedId || !lastThread || activeDraggedId === lastThread.id) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                setDropIndicator((prev) =>
                  prev?.threadId === lastThread.id && prev.position === 'after'
                    ? prev
                    : { threadId: lastThread.id, position: 'after' },
                );
              }}
              onDrop={(e) => {
                const activeDraggedId =
                  draggedThreadIdRef.current || e.dataTransfer.getData('text/plain');
                const lastThread = activeThreads[activeThreads.length - 1];
                if (!activeDraggedId || !lastThread) return;
                e.preventDefault();
                e.stopPropagation();
                if (activeDraggedId !== lastThread.id) {
                  commitReorder(activeDraggedId, lastThread.id, 'after');
                }
                resetDragState();
              }}
              onClick={() => {
                onCreateChat();
                onCloseDrawer();
              }}
              aria-label="New chat"
              className="mt-1 flex w-full items-center justify-center rounded-md py-1.5 text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-white cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {!showArchive && (
          <button
            type="button"
            onClick={() => {
              onInterpretSession();
              onCloseDrawer();
            }}
            disabled={pendingInterpretCount === 0 || interpreting}
            className="mt-2.5 w-full flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-black/[0.12] dark:border-white/[0.14] bg-white/75 dark:bg-white/[0.04] text-neutral-800 dark:text-neutral-200 hover:bg-white dark:hover:bg-white/[0.09] disabled:opacity-40 shrink-0 whitespace-nowrap transition-colors cursor-pointer"
          >
            {interpreting && <Loader2 className="w-3 h-3 animate-spin" />}
            <span>{interpreting ? 'Interpreting...' : 'Interpret Session'}</span>
          </button>
        )}
      </div>

      {contextMenu &&
        contextThread &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={`Actions for ${contextThread.title || 'New chat'}`}
            style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
            className="fixed z-50 min-w-[144px] rounded-lg border border-neutral-200 bg-white p-1 shadow-xl dark:border-neutral-700 dark:bg-[#1a1a1a]"
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = contextThread;
                setContextMenu(null);
                setEditingThreadId(target.id);
                setDraftTitle(target.title || '');
              }}
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] text-neutral-800 transition-colors hover:bg-neutral-100 hover:text-neutral-950 dark:text-neutral-200 dark:hover:bg-neutral-800 dark:hover:text-white"
            >
              <Pencil
                className="h-3.5 w-3.5 shrink-0 text-neutral-500 dark:text-neutral-400"
                strokeWidth={1.75}
              />
              <span>Rename</span>
            </button>
            {onArchiveChat && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = contextThread;
                  setContextMenu(null);
                  void onArchiveChat(target.id, !target.archived);
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] text-neutral-800 transition-colors hover:bg-neutral-100 hover:text-neutral-950 dark:text-neutral-200 dark:hover:bg-neutral-800 dark:hover:text-white"
              >
                {contextThread.archived ? (
                  <ArchiveRestore
                    className="h-3.5 w-3.5 shrink-0 text-neutral-500 dark:text-neutral-400"
                    strokeWidth={1.75}
                  />
                ) : (
                  <Archive
                    className="h-3.5 w-3.5 shrink-0 text-neutral-500 dark:text-neutral-400"
                    strokeWidth={1.75}
                  />
                )}
                <span>{contextThread.archived ? 'Restore to Chats' : 'Archive'}</span>
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const targetId = contextThread.id;
                setContextMenu(null);
                onDeleteChat(targetId);
              }}
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] text-neutral-800 transition-colors hover:bg-neutral-100 hover:text-neutral-950 dark:text-neutral-200 dark:hover:bg-neutral-800 dark:hover:text-white"
            >
              <Trash2
                className="h-3.5 w-3.5 shrink-0 text-neutral-500 dark:text-neutral-400"
                strokeWidth={1.75}
              />
              <span>Delete</span>
            </button>
          </div>,
          document.body
        )}
    </div>
  );
};
