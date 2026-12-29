import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Brain, ListEnd, Loader2, RotateCcw, Square, Trash2, Volume2 } from 'lucide-react';
import type { TtsPlaybackStatus } from '../hooks/useTtsPlayback';

export interface MessageContextMenuProps {
  x: number;
  y: number;
  role: 'user' | 'assistant';
  ttsStatus?: TtsPlaybackStatus;
  canReadAloud?: boolean;
  onReadAloud?: () => void;
  onStopReading?: () => void;
  canToggleThoughts?: boolean;
  thoughtsOpen?: boolean;
  onToggleThoughts?: () => void;
  canResend?: boolean;
  onResend?: () => void;
  canDeleteBelow?: boolean;
  onDeleteBelow?: () => void;
  onDelete: () => void;
  onClose: () => void;
}

/**
 * Monochrome right-click menu for chat messages.
 * - Assistant messages: Read aloud (or Stop reading) + Thoughts + Delete below + Delete.
 * - User messages: Resend + Delete below + Delete.
 */
export function MessageContextMenu({
  x,
  y,
  role,
  ttsStatus = 'idle',
  canReadAloud = true,
  onReadAloud,
  onStopReading,
  canToggleThoughts = false,
  thoughtsOpen = false,
  onToggleThoughts,
  canResend = false,
  onResend,
  canDeleteBelow = false,
  onDeleteBelow,
  onDelete,
  onClose,
}: MessageContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    const nextLeft = Math.min(Math.max(pad, x), window.innerWidth - rect.width - pad);
    const nextTop = Math.min(Math.max(pad, y), window.innerHeight - rect.height - pad);
    setPos({ left: nextLeft, top: nextTop });
  }, [x, y]);

  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    const handleScroll = () => onClose();
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScroll, true);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [onClose]);

  const isReading = ttsStatus === 'playing';
  const isLoading = ttsStatus === 'loading';

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Message actions"
      data-testid="message-context-menu"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-50 min-w-[168px] rounded-lg border border-neutral-200 bg-white p-1.5 text-[12.5px] text-neutral-800 shadow-[0_14px_38px_rgba(0,0,0,0.16)] dark:border-[#343434] dark:bg-[#202020] dark:text-[#dedede] dark:shadow-[0_14px_38px_rgba(0,0,0,0.55)]"
    >
      {role === 'assistant' && (
        <>
          <button
            type="button"
            role="menuitem"
            data-testid="context-menu-read-aloud"
            disabled={!canReadAloud && !isReading && !isLoading}
            onClick={() => {
              if (isReading || isLoading) {
                onStopReading?.();
              } else {
                onReadAloud?.();
              }
              onClose();
            }}
            className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-neutral-100 hover:text-neutral-950 disabled:cursor-default disabled:opacity-40 dark:hover:bg-[#2a2a2a] dark:hover:text-white"
          >
            {isLoading ? (
              <>
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                <span>Stop reading</span>
              </>
            ) : isReading ? (
              <>
                <Square className="h-3.5 w-3.5 shrink-0 fill-current" />
                <span>Stop reading</span>
              </>
            ) : (
              <>
                <Volume2 className="h-3.5 w-3.5 shrink-0" />
                <span>Read aloud</span>
              </>
            )}
          </button>
          {onToggleThoughts && (
            <button
              type="button"
              role="menuitem"
              data-testid="context-menu-thoughts"
              disabled={!canToggleThoughts}
              onClick={() => {
                onToggleThoughts();
                onClose();
              }}
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-neutral-100 hover:text-neutral-950 disabled:cursor-default disabled:opacity-40 dark:hover:bg-[#2a2a2a] dark:hover:text-white"
            >
              <Brain className="h-3.5 w-3.5 shrink-0" />
              <span>{thoughtsOpen ? 'Hide thoughts' : 'Thoughts'}</span>
            </button>
          )}
        </>
      )}

      {role === 'user' && onResend && (
        <button
          type="button"
          role="menuitem"
          data-testid="context-menu-resend"
          disabled={!canResend}
          onClick={() => {
            onResend();
            onClose();
          }}
          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-neutral-100 hover:text-neutral-950 disabled:cursor-default disabled:opacity-40 dark:hover:bg-[#2a2a2a] dark:hover:text-white"
        >
          <RotateCcw className="h-3.5 w-3.5 shrink-0" />
          <span>Resend</span>
        </button>
      )}

      {onDeleteBelow && (
        <button
          type="button"
          role="menuitem"
          data-testid="context-menu-delete-below"
          disabled={!canDeleteBelow}
          onClick={() => {
            onDeleteBelow();
            onClose();
          }}
          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-neutral-100 hover:text-neutral-950 disabled:cursor-default disabled:opacity-40 dark:hover:bg-[#2a2a2a] dark:hover:text-white"
        >
          <ListEnd className="h-3.5 w-3.5 shrink-0" />
          <span>Delete below</span>
        </button>
      )}

      {(role === 'assistant' || (role === 'user' && onResend) || onDeleteBelow) && (
        <div className="my-1 h-px bg-neutral-200 dark:bg-[#2e2e2e]" />
      )}

      <button
        type="button"
        role="menuitem"
        data-testid="context-menu-delete"
        onClick={() => {
          onDelete();
          onClose();
        }}
        className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-neutral-800 transition-colors hover:bg-neutral-100 hover:text-neutral-950 dark:text-[#e5e5e5] dark:hover:bg-[#2b2b2b] dark:hover:text-white"
      >
        <Trash2 className="h-3.5 w-3.5 shrink-0" />
        <span>Delete</span>
      </button>
    </div>
  );
}
