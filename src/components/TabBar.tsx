import { useEffect, useRef, useState } from "react";
import { ArchiveRestore, Library, Pencil, Plus, Trash2 } from "lucide-react";
import type { NoteTab } from "../utils/storage";

export interface ShelfTextbookItem {
  id: string;
  title: string;
  archived: boolean;
}

interface TabBarProps {
  tabs: NoteTab[];
  activeTabId: string;
  archivedTextbooks?: ShelfTextbookItem[];
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onNewTab: () => void;
  onRenameTab: (id: string, nextTitle: string) => void;
  onArchiveTab?: (id: string, archived: boolean) => void | Promise<void>;
  activeInChatIds?: string[];
  shelfOpen?: boolean;
  onShelfOpenChange?: (open: boolean) => void;
}

interface TabContextMenuState {
  tabId: string;
  x: number;
  y: number;
}

export function TabBar({
  tabs,
  activeTabId,
  archivedTextbooks = [],
  onSelectTab,
  onCloseTab,
  onNewTab,
  onRenameTab,
  onArchiveTab,
  activeInChatIds = [],
  shelfOpen: controlledShelfOpen,
  onShelfOpenChange,
}: TabBarProps) {
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [contextMenu, setContextMenu] = useState<TabContextMenuState | null>(null);
  const [internalShelfOpen, setInternalShelfOpen] = useState(false);
  const [draggedTabId, setDraggedTabId] = useState<string | null>(null);
  const [shelfDragOver, setShelfDragOver] = useState(false);
  const draggedTabIdRef = useRef<string | null>(null);
  const suppressClickRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const shelfRef = useRef<HTMLDivElement | null>(null);
  const shelfBtnRef = useRef<HTMLButtonElement | null>(null);

  const isShelfOpen = controlledShelfOpen ?? internalShelfOpen;
  const setShelfOpen = (next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === "function" ? next(isShelfOpen) : next;
    if (controlledShelfOpen === undefined) {
      setInternalShelfOpen(resolved);
    }
    onShelfOpenChange?.(resolved);
  };

  useEffect(() => {
    if (editingTabId && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editingTabId]);

  useEffect(() => {
    if (!contextMenu) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (menuRef.current && menuRef.current.contains(e.target as Node)) return;
      setContextMenu(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    const handleClose = () => setContextMenu(null);

    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", handleClose);
    window.addEventListener("scroll", handleClose, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", handleClose);
      window.removeEventListener("scroll", handleClose, true);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (!isShelfOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (shelfRef.current?.contains(target)) return;
      if (shelfBtnRef.current?.contains(target)) return;
      setShelfOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShelfOpen(false);
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isShelfOpen]);

  const resetDrag = () => {
    draggedTabIdRef.current = null;
    setDraggedTabId(null);
    setShelfDragOver(false);
  };

  const commitRename = () => {
    if (editingTabId) {
      const cleaned = draftTitle.trim();
      if (cleaned) {
        onRenameTab(editingTabId, cleaned);
      }
      setEditingTabId(null);
    }
  };

  const contextTab = contextMenu ? tabs.find((t) => t.id === contextMenu.tabId) ?? null : null;
  const activeInChatSet = new Set(activeInChatIds);
  const archivedCount = archivedTextbooks.length;

  return (
    <header
      className="relative flex h-[38px] shrink-0 items-center justify-between border-b border-neutral-200 dark:border-[#252525] bg-[#f6f6f6] dark:bg-[#121212] select-none"
      aria-label="Note tabs and view controls"
    >
      {/* Left: minimal note tabs */}
      <div
        className="matn-tabs-scroll flex h-full min-w-0 flex-1 items-center overflow-x-auto"
        role="tablist"
        aria-label="Open notes"
      >
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const isRenaming = editingTabId === tab.id;
          const isDragging = draggedTabId === tab.id;
          const canDrag = Boolean(onArchiveTab) && !isRenaming;

          return (
            <div
              key={tab.id}
              draggable={canDrag}
              onDragStart={(e) => {
                if (!canDrag) {
                  e.preventDefault();
                  return;
                }
                setContextMenu(null);
                draggedTabIdRef.current = tab.id;
                suppressClickRef.current = true;
                setDraggedTabId(tab.id);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("application/x-matn-textbook-id", tab.id);
                e.dataTransfer.setData("text/plain", tab.id);
              }}
              onDragEnd={() => {
                resetDrag();
                window.setTimeout(() => {
                  suppressClickRef.current = false;
                }, 0);
              }}
              className={`group relative flex h-full shrink-0 items-center transition-colors ${
                isDragging ? "opacity-40" : ""
              } ${
                isActive
                  ? "bg-white text-neutral-950 dark:bg-[#1a1a1a] dark:text-[#f2f2f2]"
                  : "bg-transparent text-neutral-500 hover:bg-neutral-200/60 hover:text-neutral-900 dark:text-[#888888] dark:hover:bg-[#171717] dark:hover:text-[#d0d0d0]"
              }`}
            >
              {isRenaming ? (
                <input
                  ref={inputRef}
                  type="text"
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  onBlur={commitRename}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitRename();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setEditingTabId(null);
                    }
                  }}
                  aria-label="Rename note tab"
                  className="mx-2.5 w-36 rounded bg-neutral-100 px-1.5 py-0.5 text-[12px] text-neutral-950 outline-none ring-1 ring-neutral-400 dark:bg-[#262626] dark:text-[#f4f4f4] dark:ring-[#444444]"
                />
              ) : (
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => {
                    if (suppressClickRef.current) return;
                    onSelectTab(tab.id);
                  }}
                  onDoubleClick={() => {
                    setEditingTabId(tab.id);
                    setDraftTitle(tab.title);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const menuWidth = 152;
                    const menuHeight = onArchiveTab ? 116 : 84;
                    const x = Math.min(e.clientX, window.innerWidth - menuWidth - 8);
                    const y = Math.min(e.clientY, window.innerHeight - menuHeight - 8);
                    setContextMenu({ tabId: tab.id, x: Math.max(8, x), y: Math.max(8, y) });
                  }}
                  className={`flex h-full items-center whitespace-nowrap px-3.5 text-[12px] font-medium tracking-[0.01em] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-neutral-400/60 dark:focus-visible:ring-white/30 ${
                    canDrag ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"
                  }`}
                  title={tab.title}
                >
                  <span className="max-w-[180px] truncate">{tab.title}</span>
                </button>
              )}

              {isActive && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute right-0 bottom-0 left-0 h-[1.5px] bg-neutral-900 dark:bg-[#eaeaea]"
                />
              )}
            </div>
          );
        })}

        <button
          type="button"
          onClick={onNewTab}
          aria-label="New note"
          title="New note"
          className="flex h-full shrink-0 cursor-pointer items-center px-3 text-neutral-500 transition-colors hover:text-neutral-950 dark:text-[#7a7a7a] dark:hover:text-[#e8e8e8] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-neutral-400/60 dark:focus-visible:ring-white/30"
        >
          <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
        </button>
      </div>

      {/* Far right: textbook shelf / archive drop target (visually distinct Library icon) */}
      <button
        ref={shelfBtnRef}
        type="button"
        onClick={() => {
          setContextMenu(null);
          setShelfOpen((prev) => !prev);
        }}
        onDragOver={(e) => {
          const activeDraggedId = draggedTabIdRef.current;
          if (!activeDraggedId || !onArchiveTab) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = "move";
          if (!shelfDragOver) setShelfDragOver(true);
        }}
        onDragLeave={() => {
          setShelfDragOver(false);
        }}
        onDrop={(e) => {
          const activeDraggedId =
            draggedTabIdRef.current || e.dataTransfer.getData("application/x-matn-textbook-id");
          setShelfDragOver(false);
          if (!activeDraggedId || !onArchiveTab) return;
          if (!tabs.some((t) => t.id === activeDraggedId)) {
            resetDrag();
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          resetDrag();
          void onArchiveTab(activeDraggedId, true);
        }}
        aria-label={
          archivedCount > 0
            ? `Textbook shelf (${archivedCount} archived)`
            : "Textbook shelf"
        }
        aria-expanded={isShelfOpen}
        aria-haspopup="dialog"
        title={
          archivedCount > 0
            ? `Textbook shelf (${archivedCount} archived) — drag a tab here to archive`
            : "Textbook shelf — drag a tab here to archive"
        }
        data-testid="textbook-shelf-button"
        className={`relative flex h-full w-[42px] shrink-0 cursor-pointer items-center justify-center border-l border-neutral-200 dark:border-[#252525] transition-all focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-neutral-400/60 dark:focus-visible:ring-white/30 ${
          shelfDragOver
            ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-950"
            : isShelfOpen
              ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-950"
              : draggedTabId
                ? "bg-neutral-200/70 text-neutral-950 ring-1 ring-inset ring-dashed ring-neutral-500 dark:bg-[#222222] dark:text-white dark:ring-neutral-400"
                : "text-neutral-500 hover:bg-neutral-200/60 hover:text-neutral-950 dark:text-[#8a8a8a] dark:hover:bg-[#1b1b1b] dark:hover:text-[#f2f2f2]"
        }`}
      >
        <Library className="h-[15px] w-[15px]" strokeWidth={1.75} />
        {archivedCount > 0 && !isShelfOpen && !shelfDragOver && (
          <span
            aria-hidden="true"
            className="absolute top-1.5 right-1.5 font-mono text-[9px] leading-none font-medium tabular-nums text-neutral-500 dark:text-neutral-400"
          >
            {archivedCount > 99 ? "99" : archivedCount}
          </span>
        )}
      </button>

      {/* Textbook Shelf Popover */}
      {isShelfOpen && (
        <div
          ref={shelfRef}
          role="dialog"
          aria-label="Textbook shelf"
          data-testid="textbook-shelf-popover"
          className="absolute top-[calc(100%+6px)] right-2 z-50 w-72 max-w-[calc(100vw-24px)] overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-xl dark:border-[#2e2e2e] dark:bg-[#181818]"
        >
          <div className="flex items-center justify-between border-b border-neutral-200 px-3 py-2 dark:border-[#282828]">
            <span className="flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.02em] text-neutral-900 dark:text-neutral-100">
              <Library className="h-3.5 w-3.5 text-neutral-500 dark:text-neutral-400" strokeWidth={1.75} />
              <span>Textbook shelf</span>
            </span>
            <span className="font-mono text-[10px] tabular-nums text-neutral-500 dark:text-neutral-400">
              {tabs.length} active · {archivedCount} archived
            </span>
          </div>

          <div className="max-h-80 overflow-y-auto chat-scroll p-1.5 space-y-2">
            {/* Archived / Passive Textbooks */}
            <div>
              <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                Archived
              </div>
              {archivedTextbooks.length === 0 ? (
                <p className="px-2 py-1.5 text-[11px] leading-snug text-neutral-400 dark:text-neutral-500">
                  No archived textbooks yet. Drag a tab onto the shelf icon or right-click a tab to archive it.
                </p>
              ) : (
                <div className="space-y-0.5">
                  {archivedTextbooks.map((tb) => (
                    <div
                      key={tb.id}
                      className="group flex items-center justify-between gap-1 rounded-md px-2 py-1.5 text-[12px] text-neutral-600 transition-colors hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-[#232323]"
                    >
                      <span className="min-w-0 flex-1 truncate rtl-auto" title={tb.title}>
                        {tb.title}
                      </span>
                      {onArchiveTab && (
                        <button
                          type="button"
                          onClick={() => void onArchiveTab(tb.id, false)}
                          aria-label={`Restore ${tb.title}`}
                          title="Bring back to tabs"
                          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-neutral-700 transition-colors hover:bg-neutral-900 hover:text-white dark:text-neutral-200 dark:hover:bg-white dark:hover:text-neutral-950"
                        >
                          <ArchiveRestore className="h-3 w-3" strokeWidth={1.75} />
                          <span>Restore</span>
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Active Textbooks */}
            {tabs.length > 0 && (
              <div className="border-t border-neutral-100 pt-1.5 dark:border-[#242424]">
                <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                  Active tabs
                </div>
                <div className="space-y-0.5">
                  {tabs.map((tab) => {
                    const isSelected = tab.id === activeTabId;
                    const isLinked = activeInChatSet.has(tab.id);
                    return (
                      <div
                        key={tab.id}
                        className={`group flex items-center justify-between gap-1 rounded-md px-2 py-1.5 text-[12px] transition-colors ${
                          isSelected
                            ? "bg-neutral-100 text-neutral-950 font-medium dark:bg-[#242424] dark:text-white"
                            : "text-neutral-600 hover:bg-neutral-100/80 hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-[#222222] dark:hover:text-neutral-100"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            onSelectTab(tab.id);
                            setShelfOpen(false);
                          }}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                          title={tab.title}
                        >
                          <span className="truncate rtl-auto">{tab.title}</span>
                          {isLinked && (
                            <span
                              aria-label="Active in chat"
                              className="h-1.5 w-1.5 shrink-0 rounded-full bg-neutral-900 dark:bg-white"
                            />
                          )}
                        </button>
                        {onArchiveTab && (
                          <button
                            type="button"
                            onClick={() => void onArchiveTab(tab.id, true)}
                            aria-label={`Archive ${tab.title}`}
                            title="Archive textbook"
                            className="shrink-0 cursor-pointer rounded px-1.5 py-0.5 text-[11px] text-neutral-500 opacity-70 transition-colors hover:bg-neutral-200/80 hover:text-neutral-950 hover:opacity-100 dark:text-neutral-400 dark:hover:bg-[#303030] dark:hover:text-white"
                          >
                            Archive
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {contextMenu && contextTab && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={`Actions for ${contextTab.title}`}
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          className="fixed z-50 min-w-[144px] rounded-lg border border-neutral-200 bg-white p-1 shadow-xl dark:border-neutral-700 dark:bg-[#1a1a1a]"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = contextTab;
              setContextMenu(null);
              setEditingTabId(target.id);
              setDraftTitle(target.title);
            }}
            className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] text-neutral-800 transition-colors hover:bg-neutral-100 hover:text-neutral-950 dark:text-neutral-200 dark:hover:bg-neutral-800 dark:hover:text-white"
          >
            <Pencil className="h-3.5 w-3.5 shrink-0 text-neutral-500 dark:text-neutral-400" strokeWidth={1.75} />
            <span>Rename</span>
          </button>
          {onArchiveTab && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const targetId = contextTab.id;
                setContextMenu(null);
                void onArchiveTab(targetId, true);
              }}
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] text-neutral-800 transition-colors hover:bg-neutral-100 hover:text-neutral-950 dark:text-neutral-200 dark:hover:bg-neutral-800 dark:hover:text-white"
            >
              <Library className="h-3.5 w-3.5 shrink-0 text-neutral-500 dark:text-neutral-400" strokeWidth={1.75} />
              <span>Archive</span>
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const targetId = contextTab.id;
              setContextMenu(null);
              onCloseTab(targetId);
            }}
            className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] text-neutral-800 transition-colors hover:bg-neutral-100 hover:text-neutral-950 dark:text-neutral-200 dark:hover:bg-neutral-800 dark:hover:text-white"
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0 text-neutral-500 dark:text-neutral-400" strokeWidth={1.75} />
            <span>Delete</span>
          </button>
        </div>
      )}
    </header>
  );
}
