import type {
  ChatMessageMetadata,
  DecisionChoiceTrace,
  TraceStage,
} from './types.ts';

export interface TimingScaleSegment {
  id: 'decision' | 'web' | 'generation';
  label: string;
  ms: number;
  percent: number;
  formatted: string;
}

export interface TimingScaleBreakdown {
  totalMs: number;
  totalFormatted: string;
  segments: TimingScaleSegment[];
}

/** Formats milliseconds into a crisp human string (e.g. `767ms`, `5.29s`, `1m 12s`). */
export function formatDurationMs(ms: number | undefined | null): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—';
  const rounded = Math.round(ms);
  if (rounded < 1000) return `${rounded}ms`;
  const seconds = rounded / 1000;
  if (seconds < 60) {
    return `${seconds >= 10 ? seconds.toFixed(1) : seconds.toFixed(2)}s`;
  }
  const mins = Math.floor(seconds / 60);
  const remSec = Math.round(seconds - mins * 60);
  return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
}

/** Formats token counts with clean thousands separators (e.g. `4,767`). */
export function formatTokenCount(count: number | undefined | null): string {
  if (typeof count !== 'number' || !Number.isFinite(count) || count < 0) return '—';
  return Math.round(count).toLocaleString('en-US');
}

/** Converts snake_case / compact tokens to clean readable labels. */
export function humanizeDecisionToken(value: string | number): string {
  const raw = String(value).trim();
  if (!raw) return '—';
  if (/^c\d+$/i.test(raw)) return raw.slice(1);
  return raw.replace(/_/g, ' ');
}

/** Builds a clean proportional timing breakdown for the Thoughts panel scale bar. */
export function buildTimingScale(
  meta: Pick<
    ChatMessageMetadata,
    'decision_latency_ms' | 'generation_latency_ms' | 'used_web_search' | 'stages'
  >,
): TimingScaleBreakdown {
  const decisionMs =
    typeof meta.decision_latency_ms === 'number' && meta.decision_latency_ms > 0
      ? Math.round(meta.decision_latency_ms)
      : 0;

  const webStage = (meta.stages ?? []).find((st) => st.name === 'Web Search');
  const webMs =
    meta.used_web_search && typeof webStage?.latency_ms === 'number' && webStage.latency_ms > 0
      ? Math.round(webStage.latency_ms)
      : 0;

  const genMs =
    typeof meta.generation_latency_ms === 'number' && meta.generation_latency_ms > 0
      ? Math.round(meta.generation_latency_ms)
      : 0;

  const rawSegments: Array<{ id: TimingScaleSegment['id']; label: string; ms: number }> = [];
  if (decisionMs > 0) rawSegments.push({ id: 'decision', label: 'Decision 2', ms: decisionMs });
  if (webMs > 0) rawSegments.push({ id: 'web', label: 'Web search', ms: webMs });
  if (genMs > 0) rawSegments.push({ id: 'generation', label: 'Main model', ms: genMs });

  const totalMs = rawSegments.reduce((sum, s) => sum + s.ms, 0);
  if (totalMs <= 0) {
    return {
      totalMs: 0,
      totalFormatted: '—',
      segments: [],
    };
  }

  // Ensure very fast stages remain faintly visible while keeping percentages exact to 100
  const segments: TimingScaleSegment[] = rawSegments.map((seg) => ({
    ...seg,
    percent: Number(((seg.ms / totalMs) * 100).toFixed(1)),
    formatted: formatDurationMs(seg.ms),
  }));

  return {
    totalMs,
    totalFormatted: formatDurationMs(totalMs),
    segments,
  };
}

/** Formats probability runners-up concisely (e.g. `creative 38%`). */
export function formatDecisionAlternatives(
  trace: DecisionChoiceTrace<string | number>,
  maxItems = 2,
): string {
  const chosenKey = String(trace.value);
  const entries = Object.entries(trace.probabilities ?? {})
    .filter(([k, v]) => k !== chosenKey && typeof v === 'number' && v >= 0.01)
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxItems);
  if (entries.length === 0) return '';
  return entries
    .map(([k, v]) => `${humanizeDecisionToken(k)} ${Math.round(v * 100)}%`)
    .join(' · ');
}

/** Tightens verbose pipeline stage strings into clean, scannable copy (works for old + new messages). */
export function formatCompactStageDetail(stage: TraceStage): string {
  const raw = (stage.detail || '').trim();
  if (!raw) return '—';

  switch (stage.name) {
    case 'Input Check': {
      const reviewMatch = raw.match(/(\d+)\s*msg/i);
      if (reviewMatch) {
        const n = Number(reviewMatch[1]);
        return `${n} message${n === 1 ? '' : 's'} in review`;
      }
      if (/no images/i.test(raw)) return 'Text only';
      return raw.replace(/^Text\s*\+\s*/i, 'Text + ');
    }
    case 'Decision 2 Routing': {
      const parts: string[] = [];
      const mode = raw.match(/mode=([^,]+)/i)?.[1]?.trim();
      const cap = raw.match(/cap=([^,]+)/i)?.[1]?.trim();
      const stance = raw.match(/stance=([^,]+)/i)?.[1]?.trim();
      const style = raw.match(/style=([^,]+)/i)?.[1]?.trim();
      if (mode) parts.push(humanizeDecisionToken(mode));
      if (cap) parts.push(`cap ${cap}`);
      if (stance) parts.push(humanizeDecisionToken(stance));
      if (style) parts.push(humanizeDecisionToken(style));
      return parts.length > 0 ? parts.join(' · ') : raw;
    }
    case 'Question & Answer Focus': {
      return raw
        .replace(/\s*·\s*ref answer carried\s*/i, ' · Answer ')
        .replace(/\((\d+)w\)/gi, '($1 words)')
        .replace(/\s*·\s*hint\b/i, ' · Hint')
        .replace(/\s*·\s*tags:\s*/i, ' · ');
    }
    case 'Previous Attempts': {
      if (/^0 prior attempts/i.test(raw)) return 'None yet';
      return raw.replace(/\s*fed verbatim/i, '').replace(/\(last missed:\s*/i, '(missed: ');
    }
    case 'Textbook Feed':
    case 'Active Textbook Feed': {
      if (/^No textbook/i.test(raw)) return 'None linked';
      return raw.replace(/^Fed verbatim:\s*/i, '').replace(/(\d+)w\b/g, '$1 words');
    }
    case 'My State Retrieval': {
      const matched = raw.match(/^(\d+)\s+matched\s+out\s+of\s+(\d+)/i);
      if (matched) {
        const suffix = /full profile/i.test(raw) ? ' (full profile)' : '';
        return `${matched[1]} of ${matched[2]} notes${suffix}`;
      }
      return raw.replace(/^(\d+)\s+matched/i, '$1 notes');
    }
    case 'Active Textbook Questions': {
      if (/^0 carried/i.test(raw) || /^0 saved/i.test(raw)) return 'None linked';
      const carried = raw.match(/All\s+(\d+)\s+carried/i);
      if (carried) return `${carried[1]} questions carried`;
      return raw;
    }
    case 'Web Search': {
      if (/^Not used$/i.test(raw)) return 'Skipped';
      const score = raw.match(/score\s+([\d.]+)/i)?.[1];
      if (/^Skipped/i.test(raw) && score) return `Skipped (score ${score})`;
      return raw.replace(/^Used via Tavily\s*/i, '');
    }
    case 'Model Generation': {
      return raw
        .replace(/\s*·\s*thinking=([^·]+)/i, (_m, lvl: string) => ` · ${lvl.trim()}`)
        .replace(/\bthought tok\b/i, 'thinking tok')
        .replace(/\btotal tok\b/i, 'total');
    }
    default:
      return raw;
  }
}

/** Filters noisy default bridge explanations so My State rows stay quiet and readable. */
export function formatBridgeReason(reason: string | undefined): string {
  const clean = (reason || '').trim();
  if (!clean) return '';
  if (/^Open chat \(no active textbook\)$/i.test(clean)) return '';
  return clean;
}
