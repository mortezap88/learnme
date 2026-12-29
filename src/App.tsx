import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LearnerStore, Textbook } from "../shared/types";
import { createEmptyStore } from "../shared/emptyStore";
import { api, isNetworkFetchError } from "./api";
import { ChatWorkspace } from "./components/ChatWorkspace";
import { NotebookWorkspace } from "./components/NotebookWorkspace";
import { useCloudSync } from "./hooks/useCloudSync";
import { useDualMassDrawer } from "./hooks/useDualMassDrawer";
import { syncTagsOnTextbookRename } from "../shared/tagging";
import { resolveThreadArchiveConflict } from "../shared/chatOrder";

const SPLIT_STORAGE_KEY = "matn_chat_split_ratio_v1";
const SELECTED_TB_STORAGE_KEY = "matn_selected_textbook_id_v1";

function loadSplitRatio(): number {
  try {
    const raw = window.localStorage.getItem(SPLIT_STORAGE_KEY);
    const num = raw ? Number(raw) : NaN;
    if (Number.isFinite(num) && num >= 28 && num <= 72) return num;
  } catch {
    // ignore storage errors
  }
  return 46;
}

export default function App() {
  const [store, setStore] = useState<LearnerStore | null>(() => createEmptyStore());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [authPromptTick, setAuthPromptTick] = useState(0);

  const [selectedTextbookId, setSelectedTextbookId] = useState<string | null>(() => {
    try {
      return window.localStorage.getItem(SELECTED_TB_STORAGE_KEY);
    } catch {
      return null;
    }
  });

  const [splitPercent, setSplitPercent] = useState<number>(loadSplitRatio);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [isChatStreaming, setIsChatStreaming] = useState(false);
  const [structuringTextbookId, setStructuringTextbookId] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<"chat" | "notebook">("chat");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerContainer, setDrawerContainer] = useState<HTMLElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const storeRef = useRef<LearnerStore | null>(store);
  storeRef.current = store;
  const pendingPersistTimersRef = useRef<Map<string, number>>(new Map());

  const handleCloseDrawer = useCallback(() => setDrawerOpen(false), []);
  const handleToggleDrawer = useCallback(() => setDrawerOpen((o) => !o), []);

  const {
    setStageRef,
    drawerRef,
    chatRef,
    docRef,
    dividerRef,
    chatScrimRef,
    docScrimRef,
  } = useDualMassDrawer({
    isOpen: drawerOpen,
    onClose: handleCloseDrawer,
    drawerWidth: 248,
    gutter: 18,
    splitRatio: splitPercent / 100,
    compactBreakpoint: 1024,
    activeMobilePane: mobilePane,
    dividerRgb: "229, 231, 235",
    darkDividerRgb: "30, 30, 30",
  });

  const setStageNode = useCallback(
    (node: HTMLDivElement | null) => {
      containerRef.current = node;
      setStageRef(node);
    },
    [setStageRef]
  );

  const setDrawerNode = useCallback(
    (node: HTMLElement | null) => {
      drawerRef.current = node;
      setDrawerContainer(node);
    },
    [drawerRef]
  );

  const cloudSync = useCloudSync({
    store,
    setStore,
    pausedTextbookId: structuringTextbookId,
    isStreaming: isChatStreaming,
  });

  // Automatically follow the user's system/browser light or dark theme in real time.
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const applyTheme = (isDark: boolean) => {
      document.documentElement.classList.toggle("dark", isDark);
      document.documentElement.style.colorScheme = isDark ? "dark" : "light";
    };
    applyTheme(mediaQuery.matches);
    const onChange = (event: MediaQueryListEvent) => applyTheme(event.matches);
    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", onChange);
      return () => mediaQuery.removeEventListener("change", onChange);
    }
    mediaQuery.addListener(onChange);
    return () => mediaQuery.removeListener(onChange);
  }, []);

  const isSignedIn = Boolean(cloudSync.user && cloudSync.user.emailVerified);

  const requireAuthForNotebook = useCallback((): boolean => {
    if (isSignedIn) return true;
    setAuthPromptTick((t) => t + 1);
    return false;
  }, [isSignedIn]);

  // Load store once Firebase auth state is known: signed-out always gets a clean empty workspace.
  useEffect(() => {
    if (!cloudSync.authReady) return;
    if (!isSignedIn) {
      setStore(createEmptyStore());
      setSelectedTextbookId(null);
      try {
        window.localStorage.removeItem(SELECTED_TB_STORAGE_KEY);
      } catch {
        // ignore
      }
      setLoadError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    api
      .getStore()
      .then((res) => {
        if (cancelled) return;
        setStore(res.store);
        setLoadError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : "Failed to load workspace.");
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [cloudSync.authReady, isSignedIn, cloudSync.user?.uid]);

  // Sync font scale for chat prose from shared settings.
  useEffect(() => {
    if (!store) return;
    document.documentElement.style.setProperty(
      "--app-font-scale",
      String((store.settings.font_scale || 100) / 100)
    );
  }, [store?.settings.font_scale]);

  // Persist selected textbook tab id only when signed in.
  useEffect(() => {
    if (!isSignedIn) return;
    if (selectedTextbookId) {
      try {
        window.localStorage.setItem(SELECTED_TB_STORAGE_KEY, selectedTextbookId);
      } catch {
        // ignore
      }
    }
  }, [isSignedIn, selectedTextbookId]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SPLIT_STORAGE_KEY, String(splitPercent));
    } catch {
      // ignore
    }
  }, [splitPercent]);

  // Non-archived textbooks are shared 1:1 between Chat and Notebook.
  const sharedTextbooks = useMemo(
    () => (store ? store.textbooks.filter((t) => !t.archived) : []),
    [store]
  );

  const archivedTextbooks = useMemo(
    () => (store ? store.textbooks.filter((t) => Boolean(t.archived)) : []),
    [store]
  );

  const activeTextbookIds = useMemo(() => {
    if (!store) return [];
    const validSet = new Set(sharedTextbooks.map((t) => t.id));
    const raw = Array.isArray(store.active_textbook_ids)
      ? store.active_textbook_ids
      : store.active_textbook_id
        ? [store.active_textbook_id]
        : [];
    const firstValid = raw.find((id) => validSet.has(id));
    return firstValid ? [firstValid] : [];
  }, [store, sharedTextbooks]);

  const prevActiveIdRef = useRef<string | null>(null);
  const syncedInitRef = useRef(false);

  // Sync the right-side viewed tab when switching chats without ever force-activating a textbook on a neutral chat.
  useEffect(() => {
    if (!store) return;
    if (sharedTextbooks.length === 0) {
      if (selectedTextbookId !== null) setSelectedTextbookId(null);
      prevActiveIdRef.current = null;
      return;
    }

    const activeId = activeTextbookIds[0] ?? null;
    const selectedIsValid = sharedTextbooks.some((t) => t.id === selectedTextbookId);

    if (!syncedInitRef.current) {
      syncedInitRef.current = true;
      prevActiveIdRef.current = activeId;
      const targetId = activeId ?? (selectedIsValid ? (selectedTextbookId as string) : sharedTextbooks[0].id);
      if (selectedTextbookId !== targetId) {
        setSelectedTextbookId(targetId);
      }
      return;
    }

    if (!selectedIsValid) {
      const nextId = activeId ?? sharedTextbooks[0].id;
      setSelectedTextbookId(nextId);
      prevActiveIdRef.current = activeId;
      return;
    }

    // Only jump the right-hand tab when the current chat's active textbook actually changed to a specific textbook.
    if (activeId && activeId !== prevActiveIdRef.current && activeId !== selectedTextbookId) {
      setSelectedTextbookId(activeId);
    }
    prevActiveIdRef.current = activeId;
  }, [store, sharedTextbooks, selectedTextbookId, activeTextbookIds]);

  // Drag handler for split-screen divider.
  useEffect(() => {
    if (!isDraggingSplit) return;
    const onMove = (e: PointerEvent) => {
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const rawPct = ((e.clientX - rect.left) / rect.width) * 100;
      setSplitPercent(Math.min(72, Math.max(28, rawPct)));
    };
    const onUp = () => setIsDraggingSplit(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [isDraggingSplit]);

  // Clear pending timers on unmount.
  useEffect(() => {
    const timers = pendingPersistTimersRef.current;
    return () => {
      for (const timerId of timers.values()) {
        window.clearTimeout(timerId);
      }
      timers.clear();
    };
  }, []);

  // Immediate shared state update + server persistence when Notebook edits a textbook.
  const handleUpdateTextbookContent = useCallback(
    (id: string, nextContent: string, persist = true) => {
      if (!requireAuthForNotebook()) return;
      const nowIso = new Date().toISOString();
      setStore((curr) => {
        if (!curr) return curr;
        return {
          ...curr,
          textbooks: curr.textbooks.map((tb) =>
            tb.id === id ? { ...tb, content: nextContent, updated_at: nowIso } : tb
          ),
        };
      });

      if (!persist) return;

      const existingTimer = pendingPersistTimersRef.current.get(id);
      if (existingTimer) window.clearTimeout(existingTimer);
      pendingPersistTimersRef.current.delete(id);

      api
        .updateTextbook(id, { content: nextContent })
        .catch(() => {
          // Keep local edit visible; next explicit save/reload reconciles cleanly.
        });
    },
    [requireAuthForNotebook]
  );

  const handleRenameTextbook = useCallback(
    (id: string, nextTitle: string) => {
      if (!requireAuthForNotebook()) return;
      const cleaned = nextTitle.trim();
      if (!cleaned) return;
      const nowIso = new Date().toISOString();
      setStore((curr) => {
        if (!curr) return curr;
        const target = curr.textbooks.find((tb) => tb.id === id);
        if (!target) return curr;
        const oldTitle = target.title;
        const nextTextbooks = curr.textbooks.map((tb) =>
          tb.id === id ? { ...tb, title: cleaned, updated_at: nowIso } : tb
        );
        if (cleaned === oldTitle) {
          return { ...curr, textbooks: nextTextbooks };
        }
        const syncedQuestions = syncTagsOnTextbookRename(
          curr.questions,
          id,
          oldTitle,
          cleaned,
          nowIso,
          { ensureNewTag: true }
        ).items;
        const syncedStateItems = syncTagsOnTextbookRename(
          curr.state_items,
          id,
          oldTitle,
          cleaned,
          nowIso,
          { ensureNewTag: true }
        ).items;
        return {
          ...curr,
          textbooks: nextTextbooks,
          questions: syncedQuestions,
          state_items: syncedStateItems,
        };
      });
      api
        .updateTextbook(id, { title: cleaned })
        .then((res) => {
          if (res?.store) setStore(res.store);
        })
        .catch(() => {});
    },
    [requireAuthForNotebook]
  );

  const handleCreateTextbook = useCallback(
    async (input: { title: string; content: string; activate?: boolean }) => {
      if (!requireAuthForNotebook()) return;
      try {
        const res = await api.createTextbook({
          title: input.title,
          content: input.content,
          activate: true,
        });
        setStore(res.store);
        setSelectedTextbookId(res.textbook.id);
      } catch (err) {
        console.error("Failed to create notebook:", err);
      }
    },
    [requireAuthForNotebook]
  );

  const handleDeleteTextbook = useCallback(
    async (id: string) => {
      if (!requireAuthForNotebook()) return;
      try {
        const res = await api.deleteTextbook(id);
        setStore(res.store);
        setSelectedTextbookId(res.store.active_textbook_id ?? null);
      } catch (err) {
        console.error("Failed to delete notebook:", err);
      }
    },
    [requireAuthForNotebook]
  );

  const handleToggleArchiveTextbook = useCallback(
    async (id: string, archived: boolean) => {
      if (!requireAuthForNotebook()) return;
      const baseStore = storeRef.current;
      if (!baseStore) return;
      const target = baseStore.textbooks.find((tb) => tb.id === id);
      if (!target || Boolean(target.archived) === archived) return;

      const nowMs = Date.now();
      const prevMs = Date.parse(target.updated_at || '');
      const stampIso = new Date(
        Number.isFinite(prevMs) && prevMs >= nowMs ? prevMs + 1 : nowMs
      ).toISOString();
      const prevTargetSnapshot: Textbook = target;
      const prevSelectedId: string | null = selectedTextbookId;
      let nextSelectedAfterArchive: string | null | undefined = undefined;
      if (!archived) {
        nextSelectedAfterArchive = id;
      } else if (prevSelectedId === id) {
        const remaining = baseStore.textbooks.filter((tb) => tb.id !== id && !tb.archived);
        nextSelectedAfterArchive = remaining[0]?.id ?? null;
      }

      setStore((curr) => {
        if (!curr) return curr;
        const currTarget = curr.textbooks.find((tb) => tb.id === id);
        if (!currTarget || Boolean(currTarget.archived) === archived) return curr;

        const nextTextbooks = curr.textbooks.map((tb) =>
          tb.id === id ? { ...tb, archived, updated_at: stampIso } : tb
        );
        const currActiveIds = Array.isArray(curr.active_textbook_ids)
          ? curr.active_textbook_ids
          : curr.active_textbook_id
            ? [curr.active_textbook_id]
            : [];
        const nextActiveIds = archived
          ? currActiveIds.filter((activeId) => activeId !== id)
          : currActiveIds;
        const nextActiveId = nextActiveIds[0] ?? null;
        const nextThreads = archived
          ? (curr.chat_threads ?? []).map((thread) => {
              const rawIds = Array.isArray(thread.textbook_ids)
                ? thread.textbook_ids
                : thread.textbook_id
                  ? [thread.textbook_id]
                  : [];
              if (!rawIds.includes(id)) return thread;
              const filtered = rawIds.filter((tid) => tid !== id).slice(0, 1);
              const resolved = filtered[0] ?? null;
              return {
                ...thread,
                textbook_ids: resolved ? [resolved] : [],
                textbook_id: resolved,
                ...(thread.archived ? {} : { updated_at: stampIso }),
              };
            })
          : curr.chat_threads;

        return {
          ...curr,
          textbooks: nextTextbooks,
          active_textbook_ids: nextActiveId ? [nextActiveId] : [],
          active_textbook_id: nextActiveId,
          chat_threads: nextThreads,
        };
      });

      if (nextSelectedAfterArchive !== undefined) {
        setSelectedTextbookId(nextSelectedAfterArchive);
      }

      try {
        const res = await api.setTextbookArchived(id, archived);
        setStore((curr) => {
          if (!curr) return res.store;
          const currTbById = new Map(curr.textbooks.map((tb) => [tb.id, tb]));
          const nextTextbooks = res.store.textbooks.map((serverTb) => {
            const localTb = currTbById.get(serverTb.id);
            if (!localTb || serverTb.id === id) return serverTb;
            const localMs = Date.parse(localTb.updated_at || '');
            const serverMs = Date.parse(serverTb.updated_at || '');
            if (
              Boolean(localTb.archived) !== Boolean(serverTb.archived) &&
              Number.isFinite(localMs) &&
              Number.isFinite(serverMs) &&
              localMs > serverMs
            ) {
              return localTb;
            }
            return serverTb;
          });
          const validActiveSet = new Set(
            nextTextbooks.filter((tb) => !tb.archived).map((tb) => tb.id)
          );
          const rawActiveIds = Array.isArray(res.store.active_textbook_ids)
            ? res.store.active_textbook_ids
            : res.store.active_textbook_id
              ? [res.store.active_textbook_id]
              : [];
          const nextActiveId = rawActiveIds.find((tid) => validActiveSet.has(tid)) ?? null;
          const currThreadById = new Map((curr.chat_threads ?? []).map((t) => [t.id, t]));
          const nextThreads = (res.store.chat_threads ?? []).map((serverThread) => {
            const localThread = currThreadById.get(serverThread.id);
            if (!localThread) return serverThread;
            if (
              Boolean(localThread.archived) !== Boolean(serverThread.archived) &&
              resolveThreadArchiveConflict(localThread, serverThread) === 'local'
            ) {
              return localThread;
            }
            return serverThread;
          });
          return {
            ...res.store,
            textbooks: nextTextbooks,
            active_textbook_ids: nextActiveId ? [nextActiveId] : [],
            active_textbook_id: nextActiveId,
            chat_threads: nextThreads,
          };
        });
      } catch (err) {
        if (isNetworkFetchError(err)) {
          console.warn(
            "Local server temporarily unreachable while archiving notebook; keeping change for cloud sync."
          );
          return;
        }
        if (prevTargetSnapshot) {
          const rollbackTb = prevTargetSnapshot;
          setStore((curr) => {
            if (!curr) return curr;
            return {
              ...curr,
              textbooks: curr.textbooks.map((tb) => (tb.id === id ? rollbackTb : tb)),
            };
          });
        }
        setSelectedTextbookId(prevSelectedId);
        console.error("Failed to update textbook archive status:", err);
      }
    },
    [requireAuthForNotebook, selectedTextbookId]
  );

  const handleSelectActiveTextbook = useCallback(
    async (id: string) => {
      if (!requireAuthForNotebook()) return;
      setSelectedTextbookId(id);
      if (!store) return;
      const currentSingle =
        Array.isArray(store.active_textbook_ids) && store.active_textbook_ids.length === 1
          ? store.active_textbook_ids[0]
          : null;
      if (currentSingle === id && store.active_textbook_id === id) return;
      const prevStore = store;
      const nextIds = [id];
      const nextThreads = (store.chat_threads ?? []).map((t) =>
        t.id === store.active_thread_id
          ? { ...t, textbook_ids: nextIds, textbook_id: id }
          : t
      );
      setStore({
        ...store,
        active_textbook_ids: nextIds,
        active_textbook_id: id,
        chat_threads: nextThreads,
      });
      try {
        const res = await api.setActiveTextbooks(nextIds);
        setStore(res.store);
      } catch {
        setStore(prevStore);
      }
    },
    [requireAuthForNotebook, store]
  );

  const handleDeactivateTextbook = useCallback(async () => {
    if (!store || !requireAuthForNotebook()) return;
    const prevStore = store;
    const nextThreads = (store.chat_threads ?? []).map((t) =>
      t.id === store.active_thread_id
        ? { ...t, textbook_ids: [], textbook_id: null }
        : t
    );
    setStore({
      ...store,
      active_textbook_ids: [],
      active_textbook_id: null,
      chat_threads: nextThreads,
    });
    try {
      const res = await api.setActiveTextbooks([]);
      setStore(res.store);
    } catch {
      setStore(prevStore);
    }
  }, [requireAuthForNotebook, store]);

  const handleOpenTextbookInNotebook = useCallback(
    (id: string) => {
      setMobilePane("notebook");
      void handleSelectActiveTextbook(id);
    },
    [handleSelectActiveTextbook]
  );

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center bg-white dark:bg-[#141414] text-sm text-neutral-500 dark:text-[#8a8a8a]">
        Loading workspace…
      </div>
    );
  }

  if (loadError || !store) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-white dark:bg-[#141414] p-6 text-neutral-900 dark:text-[#e8e8e8]">
        <p className="text-sm font-medium">{loadError ?? "Unable to load workspace."}</p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="cursor-pointer rounded-full bg-neutral-900 dark:bg-[#f2f2f2] px-4 py-1.5 text-xs font-medium text-white dark:text-[#141414]"
        >
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#f6f6f6] dark:bg-[#121212]">
      {/* Mobile pane switcher (< lg) */}
      <div className="flex shrink-0 border-b border-neutral-200 dark:border-[#262626] bg-[#f6f6f6] dark:bg-[#121212] p-1 lg:hidden">
        <button
          type="button"
          onClick={() => {
            setMobilePane("chat");
            setDrawerOpen(false);
          }}
          className={`flex-1 rounded-md py-1.5 text-xs font-medium transition-colors ${
            mobilePane === "chat"
              ? "bg-white text-neutral-950 shadow-xs dark:bg-[#242424] dark:text-[#f4f4f4] dark:shadow-none"
              : "text-neutral-500 hover:text-neutral-800 dark:text-[#8a8a8a] dark:hover:text-[#d0d0d0]"
          }`}
        >
          Chat
        </button>
        <button
          type="button"
          onClick={() => {
            setMobilePane("notebook");
            setDrawerOpen(false);
          }}
          className={`flex-1 rounded-md py-1.5 text-xs font-medium transition-colors ${
            mobilePane === "notebook"
              ? "bg-white text-neutral-950 shadow-xs dark:bg-[#242424] dark:text-[#f4f4f4] dark:shadow-none"
              : "text-neutral-500 hover:text-neutral-800 dark:text-[#8a8a8a] dark:hover:text-[#d0d0d0]"
          }`}
        >
          Notebook
        </button>
      </div>

      {/* Desktop dual-mass spring split workspace (Recessed Drawer | Chat Card | Divider | Notebook Card) */}
      <div
        ref={setStageNode}
        className={`dual-stage flex-1 min-h-0 ${
          isDraggingSplit ? "select-none cursor-col-resize" : ""
        }`}
      >
        {/* 1. Always-mounted recessed left sidebar (populated via portal from ChatWorkspace) */}
        <aside
          ref={setDrawerNode}
          aria-label="Workspace menu"
          aria-hidden={!drawerOpen}
          className="dual-drawer"
        />

        {/* 2. Right: Textbook Notebook card */}
        <section
          ref={docRef}
          aria-label="Textbook notebook"
          className={`dual-doc ${mobilePane === "notebook" ? "flex" : "hidden lg:flex"}`}
        >
          <NotebookWorkspace
            textbooks={sharedTextbooks}
            archivedTextbooks={archivedTextbooks}
            activeTextbookIds={activeTextbookIds}
            selectedTextbookId={selectedTextbookId}
            onSelectTextbook={(id) => {
              void handleSelectActiveTextbook(id);
            }}
            onUpdateContent={handleUpdateTextbookContent}
            onRenameTextbook={handleRenameTextbook}
            onCreateTextbook={handleCreateTextbook}
            onDeleteTextbook={handleDeleteTextbook}
            onArchiveTextbook={handleToggleArchiveTextbook}
            onToggleActivateTextbook={(id) => {
              void handleSelectActiveTextbook(id);
            }}
            onStructuringChange={setStructuringTextbookId}
          />
          <div
            ref={docScrimRef}
            className="dual-scrim"
            onClick={handleCloseDrawer}
          />
        </section>

        {/* 3. Left: Chat card (slightly higher z-index so overshoot skims cleanly over doc) */}
        <section
          ref={chatRef}
          aria-label="Chat workspace"
          className={`dual-chat ${mobilePane === "chat" ? "flex" : "hidden lg:flex"}`}
        >
          <ChatWorkspace
            store={store}
            setStore={setStore}
            cloudSync={cloudSync}
            authPromptTick={authPromptTick}
            drawerOpen={drawerOpen}
            drawerContainer={drawerContainer}
            onToggleDrawer={handleToggleDrawer}
            onCloseDrawer={handleCloseDrawer}
            onStreamingChange={setIsChatStreaming}
            onOpenTextbookInNotebook={handleOpenTextbookInNotebook}
            onDeactivateTextbook={handleDeactivateTextbook}
          />
          <div
            ref={chatScrimRef}
            className="dual-scrim"
            onClick={handleCloseDrawer}
          />
        </section>

        {/* 4. Draggable split divider (desktop only; fades seamlessly when drawer opens) */}
        <div
          ref={dividerRef}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize chat and notebook panels"
          aria-valuemin={28}
          aria-valuemax={72}
          aria-valuenow={Math.round(splitPercent)}
          tabIndex={drawerOpen ? -1 : 0}
          onPointerDown={(e) => {
            e.preventDefault();
            setIsDraggingSplit(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") {
              setSplitPercent((p) => Math.max(28, p - 3));
            } else if (e.key === "ArrowRight") {
              setSplitPercent((p) => Math.min(72, p + 3));
            }
          }}
          className="dual-divider group hidden cursor-col-resize items-center justify-center bg-neutral-200 dark:bg-[#1e1e1e] transition-colors hover:bg-neutral-300 dark:hover:bg-[#3a3a3a] focus-visible:bg-neutral-400 dark:focus-visible:bg-[#4a4a4a] focus-visible:outline-none lg:flex"
        >
          <span
            aria-hidden="true"
            className="h-8 w-[1px] rounded-full bg-neutral-400 dark:bg-[#383838] transition-colors group-hover:bg-neutral-600 dark:group-hover:bg-[#707070]"
          />
        </div>
      </div>
    </div>
  );
}
