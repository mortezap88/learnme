import React, { useEffect, useState } from 'react';
import { ArrowRight, Bell, X } from 'lucide-react';
import type { ReplyReadyAlert } from '../../shared/replyNotification';

interface ReplyReadyToastProps {
  alerts: ReplyReadyAlert[];
  onOpen: (alert: ReplyReadyAlert) => void;
  onDismiss: (id: string) => void;
  autoDismissMs?: number;
}

const DEFAULT_AUTO_DISMISS_MS = 10_000;

interface SingleAlertCardProps {
  alert: ReplyReadyAlert;
  onOpen: (alert: ReplyReadyAlert) => void;
  onDismiss: (id: string) => void;
  autoDismissMs: number;
}

const SingleAlertCard: React.FC<SingleAlertCardProps> = ({
  alert,
  onOpen,
  onDismiss,
  autoDismissMs,
}) => {
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const timer = window.setTimeout(() => onDismiss(alert.id), autoDismissMs);
    return () => window.clearTimeout(timer);
  }, [alert.id, autoDismissMs, onDismiss, paused]);

  return (
    <div
      role="status"
      aria-live="polite"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className="pointer-events-auto group flex w-full max-w-md items-start gap-2.5 rounded-xl border border-neutral-200/90 bg-white/95 p-3 shadow-lg backdrop-blur-md transition-all dark:border-neutral-700/90 dark:bg-[#1a1a1a]/95"
    >
      <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-neutral-900 text-white dark:bg-white dark:text-neutral-950">
        <Bell className="h-3.5 w-3.5" strokeWidth={2} />
      </span>

      <button
        type="button"
        onClick={() => onOpen(alert)}
        className="min-w-0 flex-1 cursor-pointer text-left focus:outline-none"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-xs font-semibold text-neutral-950 dark:text-white rtl-auto">
              {alert.threadTitle}
            </span>
            <span className="shrink-0 text-[10px] font-medium text-neutral-500 dark:text-neutral-400">
              · Ready
            </span>
          </div>
          <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-neutral-500 transition-colors group-hover:text-neutral-950 dark:text-neutral-400 dark:group-hover:text-white">
            <span>Open</span>
            <ArrowRight className="h-3 w-3" />
          </span>
        </div>
        <p className="mt-0.5 truncate text-[11.5px] leading-snug text-neutral-600 dark:text-neutral-300 rtl-auto">
          {alert.preview}
        </p>
      </button>

      <button
        type="button"
        aria-label={`Dismiss notification for ${alert.threadTitle}`}
        onClick={(e) => {
          e.stopPropagation();
          onDismiss(alert.id);
        }}
        className="mt-0.5 shrink-0 cursor-pointer rounded-md p-1 text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-800 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};

export const ReplyReadyToast: React.FC<ReplyReadyToastProps> = ({
  alerts,
  onOpen,
  onDismiss,
  autoDismissMs = DEFAULT_AUTO_DISMISS_MS,
}) => {
  if (alerts.length === 0) return null;

  return (
    <div
      aria-label="Reply notifications"
      className="pointer-events-none absolute left-0 right-0 top-14 z-40 flex flex-col items-center gap-2 px-4"
    >
      {alerts.map((alert) => (
        <SingleAlertCard
          key={alert.id}
          alert={alert}
          onOpen={onOpen}
          onDismiss={onDismiss}
          autoDismissMs={autoDismissMs}
        />
      ))}
    </div>
  );
};
