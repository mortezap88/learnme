import React, { useEffect, useState } from 'react';
import { Check, Globe, Layers } from 'lucide-react';
import type { LiveThoughtStatus } from '../../shared/types';
import { formatDurationMs } from '../../shared/traceDisplay';

interface LiveThoughtLineProps {
  steps: LiveThoughtStatus[];
  startedAtMs?: number;
}

function renderStepMarker(step: LiveThoughtStatus) {
  if (step.state === 'done') {
    return (
      <span
        aria-hidden="true"
        className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-neutral-100 text-neutral-500 dark:bg-neutral-800/80 dark:text-neutral-400"
      >
        <Check className="h-2.5 w-2.5 stroke-[2.5]" />
      </span>
    );
  }

  if (step.id === 'web_search') {
    return (
      <span
        aria-hidden="true"
        className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-neutral-300 bg-white text-neutral-800 dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-200"
      >
        <Globe className="h-2.5 w-2.5 animate-pulse" />
      </span>
    );
  }

  if (step.id === 'accumulate_sources') {
    return (
      <span
        aria-hidden="true"
        className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-neutral-300 bg-white text-neutral-800 dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-200"
      >
        <Layers className="h-2.5 w-2.5 animate-pulse" />
      </span>
    );
  }

  return (
    <span
      aria-hidden="true"
      className="flex h-4 w-4 shrink-0 items-center justify-center"
    >
      <span className="h-2 w-2 rounded-full bg-neutral-900 dark:bg-neutral-100 animate-pulse" />
    </span>
  );
}

/**
 * Editorial, title-based live thought-line indicator shown while the model
 * routes, searches the web, accumulates source text, or reasons.
 * Displays ONLY crisp step titles — never raw reasoning prose walls.
 */
export const LiveThoughtLine: React.FC<LiveThoughtLineProps> = ({
  steps,
  startedAtMs,
}) => {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 250);
    return () => window.clearInterval(id);
  }, []);

  const fallbackSteps: LiveThoughtStatus[] =
    steps.length > 0
      ? steps
      : [
          {
            id: 'routing',
            title: 'Reading context & routing',
            state: 'active',
            at_ms: startedAtMs ?? nowMs,
          },
        ];

  const baseMs = startedAtMs ?? fallbackSteps[0]?.at_ms ?? nowMs;
  const elapsedMs = Math.max(0, nowMs - baseMs);

  // Keep the latest completed trail compact so the live chat never jumps around
  const completedSteps = fallbackSteps.filter((s) => s.state === 'done').slice(-4);
  const activeStep =
    [...fallbackSteps].reverse().find((s) => s.state === 'active') ??
    fallbackSteps[fallbackSteps.length - 1];
  const visible =
    activeStep && !completedSteps.some((s) => s.id === activeStep.id)
      ? [...completedSteps, activeStep]
      : completedSteps.length > 0
        ? completedSteps
        : [activeStep];

  return (
    <div
      data-testid="live-thought-line"
      role="status"
      aria-live="polite"
      className="py-2.5 select-none"
    >
      <div className="relative flex flex-col gap-1.5">
        {visible.map((step, idx) => {
          const isLast = idx === visible.length - 1;
          const isActive = step.state === 'active' && isLast;
          return (
            <div key={`${step.id}-${idx}`} className="relative flex items-start gap-2.5 min-w-0">
              {!isLast && (
                <span
                  aria-hidden="true"
                  className="absolute left-[7.5px] top-4 bottom-[-8px] w-px bg-neutral-200 dark:bg-neutral-800"
                />
              )}
              <div className="mt-0.5 shrink-0">{renderStepMarker(step)}</div>
              <div className="min-w-0 flex-1 flex items-baseline justify-between gap-3">
                <div className="min-w-0 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span
                    className={
                      isActive
                        ? 'text-[13px] font-medium tracking-[-0.01em] text-neutral-900 dark:text-neutral-100 animate-pulse'
                        : 'text-[12px] font-medium text-neutral-400 dark:text-neutral-500'
                    }
                  >
                    {step.title}
                  </span>
                  {step.detail && (
                    <span
                      className={
                        isActive
                          ? 'text-[11px] text-neutral-500 dark:text-neutral-400 truncate max-w-[340px] rtl-auto'
                          : 'text-[11px] text-neutral-400/80 dark:text-neutral-600 truncate max-w-[280px] rtl-auto'
                      }
                    >
                      {step.detail}
                    </span>
                  )}
                </div>
                {isActive && elapsedMs >= 250 && (
                  <span className="font-mono text-[10.5px] text-neutral-400 dark:text-neutral-500 tabular-nums shrink-0 whitespace-nowrap">
                    {formatDurationMs(elapsedMs)}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
