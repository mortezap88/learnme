import React, { useState } from 'react';
import { Check, Copy, ExternalLink, Globe, Layers, Loader2, X } from 'lucide-react';
import type {
  ChatMessageMetadata,
  DecisionChoiceTrace,
  ThoughtTimelineItem,
  TraceStage,
  TraceTokenUsage,
  WebSearchSource,
} from '../../shared/types';
import { mergeWebSources, sanitizeSourceUrl } from '../../shared/learnerLogic';
import {
  buildTimingScale,
  formatBridgeReason,
  formatCompactStageDetail,
  formatDecisionAlternatives,
  formatDurationMs,
  formatTokenCount,
  humanizeDecisionToken,
  type TimingScaleSegment,
} from '../../shared/traceDisplay';
import {
  buildThoughtTimeline,
  extractThoughtTitlesFromSummary,
} from '../../shared/thoughtTimeline';
import { MarkdownText } from './MarkdownText';

interface MessageTraceBoxProps {
  meta?: ChatMessageMetadata;
  sources?: WebSearchSource[];
  open: boolean;
  onToggle: () => void;
}

function getSourceHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return url;
  }
}

const SEGMENT_FILL_CLASS: Record<TimingScaleSegment['id'], string> = {
  decision: 'fill-neutral-400 dark:fill-neutral-500',
  web: 'fill-neutral-600 dark:fill-neutral-400',
  generation: 'fill-neutral-900 dark:fill-neutral-100',
};

const SEGMENT_DOT_CLASS: Record<TimingScaleSegment['id'], string> = {
  decision: 'bg-neutral-400 dark:bg-neutral-500',
  web: 'bg-neutral-600 dark:bg-neutral-400',
  generation: 'bg-neutral-900 dark:bg-neutral-100',
};

const STAGE_DOT_CLASS: Record<TraceStage['status'], string> = {
  completed: 'bg-neutral-900 dark:bg-neutral-100',
  empty: 'border border-neutral-400 dark:border-neutral-500 bg-transparent',
  skipped: 'bg-neutral-300 dark:bg-neutral-700',
};

function TimingScaleBar({
  segments,
  totalFormatted,
}: {
  segments: TimingScaleSegment[];
  totalFormatted: string;
}) {
  if (segments.length === 0) return null;

  // Compute viewBox x/width coordinates out of 100 with small visual gap between segments
  const rects: Array<{ id: TimingScaleSegment['id']; x: number; w: number }> = [];
  let cursor = 0;
  const rawWidths = segments.map((s) => Math.max(s.percent, 2.5));
  const rawSum = rawWidths.reduce((a, b) => a + b, 0);
  const gap = segments.length > 1 ? 0.6 : 0;
  const totalGap = gap * (segments.length - 1);
  const usable = 100 - totalGap;

  segments.forEach((seg, idx) => {
    const w = (rawWidths[idx] / rawSum) * usable;
    rects.push({ id: seg.id, x: cursor, w });
    cursor += w + gap;
  });

  return (
    <div data-testid="trace-timing-scale" className="space-y-2">
      <svg
        role="img"
        aria-label={`Timing breakdown: ${segments
          .map((s) => `${s.label} ${s.formatted}`)
          .join(', ')}, total ${totalFormatted}`}
        viewBox="0 0 100 8"
        preserveAspectRatio="none"
        className="block h-2 w-full rounded-full overflow-hidden bg-neutral-200/80 dark:bg-neutral-800"
      >
        {rects.map((r) => (
          <rect
            key={r.id}
            x={r.x}
            y={0}
            width={r.w}
            height={8}
            className={SEGMENT_FILL_CLASS[r.id]}
          />
        ))}
      </svg>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {segments.map((seg) => (
            <span key={seg.id} className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span
                aria-hidden="true"
                className={`h-2 w-2 rounded-full shrink-0 ${SEGMENT_DOT_CLASS[seg.id]}`}
              />
              <span className="text-neutral-500 dark:text-neutral-400">{seg.label}</span>
              <span className="font-mono font-medium text-neutral-900 dark:text-neutral-100 tabular-nums">
                {seg.formatted}
              </span>
              <span className="font-mono text-[10px] text-neutral-400 dark:text-neutral-500 tabular-nums">
                {Math.round(seg.percent)}%
              </span>
            </span>
          ))}
        </div>
        <span className="font-mono text-[11px] text-neutral-500 dark:text-neutral-400 tabular-nums whitespace-nowrap">
          Total <span className="font-medium text-neutral-900 dark:text-neutral-100">{totalFormatted}</span>
        </span>
      </div>
    </div>
  );
}

function ConfidenceBar({ confidence }: { confidence: number }) {
  const pct = Math.max(0, Math.min(100, Math.round(confidence * 100)));
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 100 4"
      preserveAspectRatio="none"
      className="block h-1 w-full rounded-full overflow-hidden bg-neutral-200/80 dark:bg-neutral-800"
    >
      <rect
        x={0}
        y={0}
        width={pct}
        height={4}
        className="fill-neutral-700 dark:fill-neutral-300"
      />
    </svg>
  );
}

function buildFallbackStages(meta: ChatMessageMetadata): TraceStage[] {
  const imgCount = meta.image_count ?? 0;
  return [
    {
      name: 'Input Check',
      status: 'completed',
      detail:
        imgCount > 0
          ? `Text + ${imgCount} image${imgCount === 1 ? '' : 's'}`
          : 'Text only',
    },
    {
      name: 'Decision 2 Routing',
      status: 'completed',
      latency_ms: meta.decision_latency_ms,
      detail: `mode=${meta.mode}, cap=${meta.retrieval_capacity}, thinking=${meta.thinking_level}, stance=${meta.decision_plan.response_stance.value}, style=${meta.decision_plan.response_style.value}, rigor=${meta.decision_plan.advisory_rigor.value}`,
    },
    {
      name: 'My State Retrieval',
      status: meta.retrieved_state.length > 0 ? 'completed' : 'empty',
      detail: `${meta.retrieved_state.length} notes${meta.full_profile_triggered ? ' (full profile)' : ''}`,
    },
    {
      name: 'Active Textbook Feed',
      status: meta.active_textbook_words > 0 ? 'completed' : 'skipped',
      detail:
        meta.active_textbook_words > 0
          ? `${meta.active_textbook_words} words${meta.active_textbook_title ? ` (${meta.active_textbook_title})` : ''}`
          : 'None linked',
    },
    {
      name: 'Web Search',
      status: meta.used_web_search ? 'completed' : 'skipped',
      detail: meta.used_web_search
        ? meta.web_search_queries?.join(', ') || 'Used'
        : 'Skipped',
    },
    {
      name: 'Model Generation',
      status: 'completed',
      latency_ms: meta.generation_latency_ms,
      detail: `${meta.model_used} · ${meta.thinking_level}`,
    },
  ];
}

export const MessageTraceBox: React.FC<MessageTraceBoxProps> = ({
  meta,
  sources,
  open,
  onToggle,
}) => {
  const [copiedAccumulated, setCopiedAccumulated] = useState(false);
  const mergedSources = mergeWebSources(meta?.web_search_sources, sources);

  if (!open) return null;

  const accumulatedText = meta?.web_search_accumulated_text?.trim() ?? '';
  const isAccumulationPending =
    !accumulatedText && meta?.web_search_accumulation_status === 'pending';

  const handleCopyAccumulated = async () => {
    if (!accumulatedText) return;
    try {
      await navigator.clipboard.writeText(accumulatedText);
      setCopiedAccumulated(true);
      window.setTimeout(() => setCopiedAccumulated(false), 1800);
    } catch {
      // ignore clipboard errors in restricted frames
    }
  };

  const accumulatedSection = accumulatedText ? (
    <div data-testid="message-trace-accumulated" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-neutral-700 dark:text-neutral-200 truncate">
            Accumulated Source Text
          </p>
          <span className="text-[10px] font-mono text-neutral-400 dark:text-neutral-500 whitespace-nowrap">
            · Carried in context
          </span>
        </div>
        <button
          type="button"
          onClick={() => void handleCopyAccumulated()}
          aria-label="Copy accumulated source text"
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100 hover:bg-neutral-200/60 dark:hover:bg-neutral-800 transition-colors cursor-pointer shrink-0"
        >
          {copiedAccumulated ? (
            <>
              <Check className="w-3 h-3" />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <div className="max-h-96 overflow-y-auto pr-1.5 rounded-lg bg-white/85 dark:bg-neutral-950/50 border border-neutral-200/80 dark:border-neutral-800 px-3.5 py-3">
        <MarkdownText
          content={accumulatedText}
          className="text-[12px] leading-relaxed text-neutral-800 dark:text-neutral-200 rtl-auto"
        />
      </div>
    </div>
  ) : isAccumulationPending ? (
    <div data-testid="message-trace-accumulated-pending" className="space-y-2">
      <div className="flex items-center gap-2 min-w-0">
        <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-neutral-700 dark:text-neutral-200 truncate">
          Accumulated Source Text
        </p>
        <span className="text-[10px] font-mono text-neutral-400 dark:text-neutral-500 whitespace-nowrap">
          · Underway
        </span>
      </div>
      <div className="flex items-center gap-2 rounded-lg bg-white/85 dark:bg-neutral-950/50 border border-neutral-200/80 dark:border-neutral-800 px-3.5 py-3 text-[11px] text-neutral-500 dark:text-neutral-400">
        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-neutral-400 dark:text-neutral-500" />
        <span>Accumulating relevant source text in the background…</span>
      </div>
    </div>
  ) : null;

  const sourcesSection =
    mergedSources.length > 0 ? (
      <div data-testid="message-trace-sources" className="space-y-2">
        <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-neutral-500 dark:text-neutral-400">
          Sources ({mergedSources.length})
        </p>
        <ul className="space-y-1.5">
          {mergedSources.map((src) => {
            const safeHref = sanitizeSourceUrl(src.url);
            if (!safeHref) return null;
            const host = getSourceHost(safeHref);
            return (
              <li
                key={safeHref}
                className="rounded-lg border border-neutral-200/70 dark:border-neutral-800 bg-white/80 dark:bg-neutral-950/50 px-3 py-2"
              >
                <a
                  href={safeHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group flex items-start justify-between gap-2 text-[11px] text-neutral-800 dark:text-neutral-200 hover:text-black dark:hover:text-white"
                >
                  <span className="min-w-0 flex-1 space-y-0.5">
                    <span className="block font-medium leading-snug group-hover:underline break-words">
                      {src.title}
                    </span>
                    <span className="block font-mono text-[10px] text-neutral-500 dark:text-neutral-400 truncate">
                      {host}
                    </span>
                  </span>
                  <ExternalLink className="w-3 h-3 mt-0.5 shrink-0 text-neutral-400 group-hover:text-neutral-900 dark:group-hover:text-neutral-100" />
                </a>
                {src.snippet && (
                  <p className="mt-1 text-[11px] text-neutral-600 dark:text-neutral-400 leading-relaxed line-clamp-2">
                    {src.snippet}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    ) : null;

  if (!meta) {
    return (
      <div
        data-testid="message-trace-panel"
        className="rounded-xl border border-neutral-200/90 dark:border-neutral-800 bg-neutral-50/60 dark:bg-neutral-900/40 overflow-hidden"
      >
        <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-neutral-200/70 dark:border-neutral-800">
          <span className="text-[11px] font-medium text-neutral-800 dark:text-neutral-200">
            Thoughts
          </span>
          <button
            type="button"
            onClick={onToggle}
            aria-label="Hide thoughts"
            className="inline-flex items-center justify-center rounded-md p-1 text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-200/60 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
        <div className="px-4 py-3.5 text-xs">
          {sourcesSection ?? (
            <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
              No details attached to this message.
            </p>
          )}
        </div>
      </div>
    );
  }

  const plan = meta.decision_plan;
  const stages = meta.stages && meta.stages.length > 0 ? meta.stages : buildFallbackStages(meta);
  const usage = meta.token_usage;
  const thoughtTokens = usage?.thought_tokens;
  const hasImages = Boolean(meta.has_images || (meta.image_count ?? 0) > 0);
  const usedWeb = Boolean(meta.used_web_search);
  const timing = buildTimingScale(meta);
  const thoughtTimeline = buildThoughtTimeline(meta);

  const inputSummaryParts = [
    hasImages
      ? `Text + ${meta.image_count ?? 1} img`
      : 'Text',
  ];
  if (usedWeb) inputSummaryParts.push('Web');

  const decisionRows: Array<{ label: string; trace: DecisionChoiceTrace<string | number> }> = [
    { label: 'Mode', trace: plan.retrieval_mode },
    { label: 'Capacity', trace: plan.retrieval_capacity },
    { label: 'Thinking', trace: plan.thinking_level },
    { label: 'Style', trace: plan.response_style },
    { label: 'Stance', trace: plan.response_stance },
    { label: 'Rigor', trace: plan.advisory_rigor },
  ];

  return (
    <div
      data-testid="message-trace-panel"
      className="rounded-xl border border-neutral-200/90 dark:border-neutral-800 bg-neutral-50/60 dark:bg-neutral-900/40 overflow-hidden"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-neutral-200/70 dark:border-neutral-800">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="text-[11px] font-semibold tracking-[0.01em] text-neutral-900 dark:text-neutral-100">
            Thoughts
          </span>
          {timing.totalMs > 0 && (
            <span className="font-mono text-[10px] text-neutral-500 dark:text-neutral-400 tabular-nums">
              {timing.totalFormatted}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onToggle}
          aria-label="Hide thoughts"
          className="inline-flex items-center justify-center rounded-md p-1 text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-200/60 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="px-4 py-3.5 space-y-4 text-xs">
        {/* Top Timing Scale */}
        {timing.segments.length > 0 && (
          <TimingScaleBar
            segments={timing.segments}
            totalFormatted={timing.totalFormatted}
          />
        )}

        {/* Compact Summary Strip */}
        <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-neutral-200/70 dark:border-neutral-800 text-[11px]">
          <div className="space-y-0.5 min-w-0">
            <dt className="text-[10px] text-neutral-400 dark:text-neutral-500">Model</dt>
            <dd className="font-medium text-neutral-900 dark:text-neutral-100 truncate">
              {meta.model_used}
            </dd>
          </div>
          <div className="space-y-0.5 min-w-0">
            <dt className="text-[10px] text-neutral-400 dark:text-neutral-500">Thinking</dt>
            <dd className="text-neutral-800 dark:text-neutral-200 tabular-nums">
              <span className="font-medium">{humanizeDecisionToken(meta.thinking_level)}</span>
              {typeof thoughtTokens === 'number' && (
                <span className="font-mono text-[10px] text-neutral-400 dark:text-neutral-500">
                  {' '}· {formatTokenCount(thoughtTokens)} tok
                </span>
              )}
            </dd>
          </div>
          <div className="space-y-0.5 min-w-0">
            <dt className="text-[10px] text-neutral-400 dark:text-neutral-500">Tokens</dt>
            <dd className="font-mono text-neutral-800 dark:text-neutral-200 tabular-nums">
              {typeof usage?.total_tokens === 'number' ? (
                <>
                  <span className="font-medium text-neutral-900 dark:text-neutral-100">
                    {formatTokenCount(usage.total_tokens)}
                  </span>
                  <span className="text-[10px] text-neutral-400 dark:text-neutral-500">
                    {' '}({formatTokenCount(usage.input_tokens)}/{formatTokenCount(usage.output_tokens)})
                  </span>
                </>
              ) : (
                '—'
              )}
            </dd>
          </div>
          <div className="space-y-0.5 min-w-0">
            <dt className="text-[10px] text-neutral-400 dark:text-neutral-500">Inputs</dt>
            <dd className="font-medium text-neutral-800 dark:text-neutral-200 truncate">
              {inputSummaryParts.join(' · ')}
            </dd>
          </div>
        </dl>

        {/* Accumulated Web Source Text (carried across turns) */}
        {accumulatedSection && (
          <div className="pt-3 border-t border-neutral-200/70 dark:border-neutral-800">
            {accumulatedSection}
          </div>
        )}

        {/* Web Sources */}
        {sourcesSection && (
          <div className="pt-3 border-t border-neutral-200/70 dark:border-neutral-800">
            {sourcesSection}
          </div>
        )}

        {/* Pipeline Stages */}
        <div className="space-y-2 pt-3 border-t border-neutral-200/70 dark:border-neutral-800">
          <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-neutral-500 dark:text-neutral-400">
            Pipeline
          </p>
          <ul className="space-y-1.5">
            {stages.map((st, idx) => {
              const isMuted = st.status === 'skipped' || st.status === 'empty';
              const detail = formatCompactStageDetail(st);
              return (
                <li
                  key={`${st.name}-${idx}`}
                  className="flex items-start justify-between gap-3 text-[11px] leading-snug"
                >
                  <span className="flex items-start gap-2 min-w-0 flex-1">
                    <span
                      aria-hidden="true"
                      className={`mt-1.5 h-1.5 w-1.5 rounded-full shrink-0 ${STAGE_DOT_CLASS[st.status]}`}
                    />
                    <span className="min-w-0 flex-1">
                      <span
                        className={
                          isMuted
                            ? 'font-medium text-neutral-500 dark:text-neutral-400'
                            : 'font-medium text-neutral-800 dark:text-neutral-200'
                        }
                      >
                        {st.name}
                      </span>
                      <span className="text-neutral-300 dark:text-neutral-600 mx-1.5">·</span>
                      <span className={isMuted ? 'text-neutral-400 dark:text-neutral-500' : 'text-neutral-600 dark:text-neutral-400'}>
                        {detail}
                      </span>
                    </span>
                  </span>
                  {typeof st.latency_ms === 'number' && (
                    <span className="font-mono text-[10px] text-neutral-500 dark:text-neutral-400 shrink-0 whitespace-nowrap tabular-nums">
                      {formatDurationMs(st.latency_ms)}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>

        {/* Decision 2 */}
        <div className="space-y-2.5 pt-3 border-t border-neutral-200/70 dark:border-neutral-800">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-neutral-500 dark:text-neutral-400">
              Decision 2
            </p>
            <span className="font-mono text-[10px] text-neutral-400 dark:text-neutral-500 tabular-nums">
              Bridge {plan.textbook_bridge_score.toFixed(2)} · Profile {plan.full_profile_score.toFixed(2)}
              {plan.full_profile_triggered ? ' (on)' : ''} · Web {(plan.web_search_score ?? 0).toFixed(2)}
              {plan.web_search_triggered
                ? ` (${(plan.web_search_language ?? 'en').toUpperCase()})`
                : ''}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {decisionRows.map(({ label, trace }) => {
              const alt = formatDecisionAlternatives(trace, 1);
              return (
                <div
                  key={label}
                  className="rounded-lg border border-neutral-200/70 dark:border-neutral-800/90 bg-white/70 dark:bg-neutral-950/35 px-2.5 py-2 space-y-1"
                >
                  <div className="flex items-center justify-between gap-1 text-[10px]">
                    <span className="text-neutral-400 dark:text-neutral-500">{label}</span>
                    <span className="font-mono text-neutral-500 dark:text-neutral-400 tabular-nums">
                      {Math.round((trace.confidence ?? 0) * 100)}%
                    </span>
                  </div>
                  <p className="text-[11px] font-medium text-neutral-900 dark:text-neutral-100 truncate">
                    {humanizeDecisionToken(trace.value)}
                  </p>
                  <ConfidenceBar confidence={trace.confidence ?? 0} />
                  {alt && (
                    <p className="font-mono text-[9.5px] text-neutral-400 dark:text-neutral-500 truncate">
                      Next: {alt}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Title-based Thought Line (no raw prose dump) */}
        <div data-testid="message-trace-thought-line" className="space-y-2 pt-3 border-t border-neutral-200/70 dark:border-neutral-800">
          <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-neutral-500 dark:text-neutral-400">
            Thought Line
          </p>
          {thoughtTimeline.length > 0 ? (
            <ol className="relative space-y-2 pl-0.5">
              {thoughtTimeline.map((step: ThoughtTimelineItem, idx: number) => {
                const isLast = idx === thoughtTimeline.length - 1;
                return (
                  <li key={step.id} className="relative flex items-start justify-between gap-3">
                    {!isLast && (
                      <span
                        aria-hidden="true"
                        className="absolute left-[7px] top-4 bottom-[-10px] w-px bg-neutral-200 dark:bg-neutral-800"
                      />
                    )}
                    <span className="flex items-start gap-2.5 min-w-0 flex-1">
                      <span
                        aria-hidden="true"
                        className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 text-neutral-500 dark:text-neutral-400"
                      >
                        {step.kind === 'search' ? (
                          <Globe className="h-2.5 w-2.5" />
                        ) : step.kind === 'accumulate' ? (
                          <Layers className="h-2.5 w-2.5" />
                        ) : step.kind === 'compose' ? (
                          <span className="h-1.5 w-1.5 rounded-full bg-neutral-900 dark:bg-neutral-100" />
                        ) : (
                          <span className="h-1.5 w-1.5 rounded-full bg-neutral-400 dark:bg-neutral-500" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1 space-y-0.5">
                        <span className="block text-[11.5px] font-medium leading-snug text-neutral-900 dark:text-neutral-100 tracking-[-0.005em] rtl-auto">
                          {step.title}
                        </span>
                        {step.detail && (
                          <span className="block text-[10.5px] leading-snug text-neutral-400 dark:text-neutral-500 truncate rtl-auto">
                            {step.detail}
                          </span>
                        )}
                      </span>
                    </span>
                    {typeof step.latency_ms === 'number' && step.latency_ms > 0 && (
                      <span className="font-mono text-[10px] text-neutral-400 dark:text-neutral-500 shrink-0 whitespace-nowrap tabular-nums">
                        {formatDurationMs(step.latency_ms)}
                      </span>
                    )}
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="text-[11px] text-neutral-400 dark:text-neutral-500">
              No thought steps recorded for this turn.
            </p>
          )}
        </div>

        {/* My State Entries Used */}
        <div className="space-y-2 pt-3 border-t border-neutral-200/70 dark:border-neutral-800">
          <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-neutral-500 dark:text-neutral-400">
            My State Used ({meta.retrieved_state.length})
          </p>
          {meta.retrieved_state.length > 0 ? (
            <div className="divide-y divide-neutral-200/60 dark:divide-neutral-800/80">
              {meta.retrieved_state.map((hit) => {
                const reason = formatBridgeReason(hit.bridge_reason);
                return (
                  <div key={hit.id} className="py-2 first:pt-0 last:pb-0 space-y-0.5">
                    <div className="flex items-center justify-between gap-2 text-[10px] text-neutral-400 dark:text-neutral-500">
                      <span className="truncate">
                        <span className="font-mono font-medium text-neutral-800 dark:text-neutral-200">
                          #{hit.id}
                        </span>{' '}
                        <span>
                          {hit.scope} · {hit.stance}
                        </span>
                        {reason && <span> · {reason}</span>}
                      </span>
                      <span className="font-mono shrink-0 whitespace-nowrap tabular-nums">
                        {hit.decision_score.toFixed(2)}
                        {hit.path_proximity > 0 ? ` · p${hit.path_proximity.toFixed(2)}` : ''}
                      </span>
                    </div>
                    <p className="text-[11px] text-neutral-700 dark:text-neutral-300 leading-relaxed rtl-auto">
                      {hit.text}
                    </p>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-[11px] text-neutral-400 dark:text-neutral-500">
              No My State notes matched this turn.
            </p>
          )}
        </div>

        {/* Matched Question List */}
        {meta.retrieved_questions && meta.retrieved_questions.length > 0 && (
          <div className="space-y-2 pt-3 border-t border-neutral-200/70 dark:border-neutral-800">
            <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-neutral-500 dark:text-neutral-400">
              Textbook Questions Carried ({meta.retrieved_questions.length})
            </p>
            <div className="divide-y divide-neutral-200/60 dark:divide-neutral-800/80">
              {meta.retrieved_questions.map((qh) => (
                <div key={qh.id} className="py-2 first:pt-0 last:pb-0 space-y-0.5">
                  <div className="flex items-center justify-between gap-2 text-[10px] text-neutral-400 dark:text-neutral-500">
                    <span className="truncate">
                      <span className="font-mono font-medium text-neutral-800 dark:text-neutral-200">
                        Q#{qh.id}
                      </span>{' '}
                      <span>
                        {qh.due ? 'due' : `reps ${qh.repetitions}`} · lapses {qh.lapses}
                      </span>
                    </span>
                    <span className="font-mono shrink-0 whitespace-nowrap tabular-nums">
                      {qh.bridge_reason.startsWith('Active textbook')
                        ? 'carried'
                        : qh.decision_score.toFixed(2)}
                    </span>
                  </div>
                  <p className="text-[11px] text-neutral-700 dark:text-neutral-300 leading-relaxed rtl-auto">
                    {qh.prompt}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Web Search Queries if used */}
        {usedWeb && meta.web_search_queries && meta.web_search_queries.length > 0 && (
          <div className="space-y-1 pt-3 border-t border-neutral-200/70 dark:border-neutral-800">
            <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-neutral-500 dark:text-neutral-400">
              Search Queries
            </p>
            <p className="text-[11px] font-mono text-neutral-600 dark:text-neutral-400">
              {meta.web_search_queries.join(' · ')}
            </p>
          </div>
        )}
      </div>
    </div>
  );
};

export interface ReviewThoughtsInfo {
  modelUsed: string;
  thinkingSummary?: string;
  tokenUsage?: TraceTokenUsage;
  generationLatencyMs?: number;
}

export const ReviewThoughtsPanel: React.FC<{
  info: ReviewThoughtsInfo;
  open: boolean;
  onClose: () => void;
}> = ({ info, open, onClose }) => {
  if (!open) return null;
  const usage = info.tokenUsage;
  const thoughtTokens = usage?.thought_tokens;
  const timing = buildTimingScale({
    decision_latency_ms: 0,
    generation_latency_ms: info.generationLatencyMs,
    used_web_search: false,
  });

  return (
    <div
      data-testid="review-trace-panel"
      className="mt-2 rounded-xl border border-neutral-200/90 dark:border-neutral-800 bg-neutral-50/60 dark:bg-neutral-900/40 overflow-hidden"
    >
      <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-neutral-200/70 dark:border-neutral-800">
        <div className="flex items-center gap-2.5">
          <span className="text-[11px] font-semibold tracking-[0.01em] text-neutral-900 dark:text-neutral-100">
            Thoughts
          </span>
          {timing.totalMs > 0 && (
            <span className="font-mono text-[10px] text-neutral-500 dark:text-neutral-400 tabular-nums">
              {timing.totalFormatted}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Hide thoughts"
          className="inline-flex items-center justify-center rounded-md p-1 text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-200/60 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="px-4 py-3.5 space-y-3.5 text-xs">
        {timing.segments.length > 0 && (
          <TimingScaleBar
            segments={timing.segments}
            totalFormatted={timing.totalFormatted}
          />
        )}

        <dl className="grid grid-cols-3 gap-3 pt-3 border-t border-neutral-200/70 dark:border-neutral-800 text-[11px]">
          <div className="space-y-0.5 min-w-0">
            <dt className="text-[10px] text-neutral-400 dark:text-neutral-500">Model</dt>
            <dd className="font-medium text-neutral-900 dark:text-neutral-100 truncate">
              {info.modelUsed}
            </dd>
          </div>
          <div className="space-y-0.5 min-w-0">
            <dt className="text-[10px] text-neutral-400 dark:text-neutral-500">Thinking tokens</dt>
            <dd className="font-mono text-neutral-800 dark:text-neutral-200 tabular-nums">
              {formatTokenCount(thoughtTokens)}
            </dd>
          </div>
          <div className="space-y-0.5 min-w-0">
            <dt className="text-[10px] text-neutral-400 dark:text-neutral-500">Tokens</dt>
            <dd className="font-mono text-neutral-800 dark:text-neutral-200 tabular-nums">
              {typeof usage?.total_tokens === 'number' ? (
                <>
                  <span className="font-medium text-neutral-900 dark:text-neutral-100">
                    {formatTokenCount(usage.total_tokens)}
                  </span>
                  <span className="text-[10px] text-neutral-400 dark:text-neutral-500">
                    {' '}({formatTokenCount(usage.input_tokens)}/{formatTokenCount(usage.output_tokens)})
                  </span>
                </>
              ) : (
                '—'
              )}
            </dd>
          </div>
        </dl>

        <div className="space-y-2 pt-3 border-t border-neutral-200/70 dark:border-neutral-800">
          <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-neutral-500 dark:text-neutral-400">
            Thought Line
          </p>
          {(() => {
            const titles = extractThoughtTitlesFromSummary(info.thinkingSummary);
            if (titles.length === 0) {
              return (
                <p className="text-[11px] text-neutral-400 dark:text-neutral-500">
                  No thought steps recorded for this turn.
                </p>
              );
            }
            return (
              <ol className="relative space-y-2 pl-0.5">
                {titles.map((title, idx) => (
                  <li key={`${title}-${idx}`} className="relative flex items-start gap-2.5">
                    {idx < titles.length - 1 && (
                      <span
                        aria-hidden="true"
                        className="absolute left-[7px] top-4 bottom-[-10px] w-px bg-neutral-200 dark:bg-neutral-800"
                      />
                    )}
                    <span
                      aria-hidden="true"
                      className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800"
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-neutral-400 dark:bg-neutral-500" />
                    </span>
                    <span className="text-[11.5px] font-medium leading-snug text-neutral-900 dark:text-neutral-100 rtl-auto">
                      {title}
                    </span>
                  </li>
                ))}
              </ol>
            );
          })()}
        </div>
      </div>
    </div>
  );
};
