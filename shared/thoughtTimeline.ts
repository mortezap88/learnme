import type {
  ChatMessageMetadata,
  ThoughtTimelineItem,
  TraceStage,
} from './types.ts';

const MAX_TITLE_CHARS = 72;
const MAX_TIMELINE_TITLES = 12;

const FILLER_PREFIX_RE =
  /^(?:okay|ok|alright|well|hmm|hm|let(?:'s| me)|now|first|next|then|so|wait|actually|to answer this|in order to|i need to|i should|i will|i'll)\b[,:\s—-]*/i;

const GENERIC_SKIP_RE =
  /^(?:thinking|thought|reasoning|step\s*\d*|analysis|plan|summary|note|output|answer|response|final answer|final response|draft)$/i;

/**
 * Cleans a candidate reasoning heading/line into a crisp, editorial short title
 * suitable for the live thought-line indicator and Thoughts tab.
 * Returns `null` if the line is filler, too short, or empty.
 */
export function normalizeThoughtTitle(raw: string): string | null {
  let clean = (raw || '')
    .replace(/[*_`~#>]/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  // Strip leading numbered/bullet markers like "1. " or "- "
  clean = clean.replace(/^(?:\d+[.)]\s*|[-•*–—]\s*)+/, '').trim();
  // Strip trailing colon/punctuation clutter
  clean = clean.replace(/[:;.,!?…—-]+$/g, '').trim();

  // Strip common conversational filler openings once or twice
  for (let i = 0; i < 2; i += 1) {
    const next = clean.replace(FILLER_PREFIX_RE, '').trim();
    if (next === clean) break;
    clean = next;
  }

  clean = clean.replace(/^["'«»“”]+|["'«»“”]+$/g, '').trim();
  if (clean.length < 4) return null;
  if (GENERIC_SKIP_RE.test(clean)) return null;

  // Cap overly long sentences cleanly at word boundary (max ~9 words / MAX_TITLE_CHARS)
  const words = clean.split(' ');
  if (words.length > 9) {
    clean = words.slice(0, 9).join(' ').replace(/[,;:\-–—]+$/, '');
  }
  if (clean.length > MAX_TITLE_CHARS) {
    const cut = clean.slice(0, MAX_TITLE_CHARS);
    const space = cut.lastIndexOf(' ');
    clean = `${(space > 28 ? cut.slice(0, space) : cut).trim().replace(/[,;:\-–—]+$/, '')}…`;
  }

  // Capitalize first ASCII letter softly without altering Persian or acronyms
  if (/^[a-z]/.test(clean)) {
    clean = clean.charAt(0).toUpperCase() + clean.slice(1);
  }
  return clean.length >= 4 ? clean : null;
}

/**
 * Checks whether a normalized title looks like an actual step heading rather than
 * a bare single-word noun/label (e.g. "Customer", "Client", "Option").
 */
function isValidStepTitle(title: string | null): title is string {
  if (!title) return false;
  const wordCount = title.split(/\s+/).filter(Boolean).length;
  return wordCount >= 2;
}

const STANDALONE_BOLD_HEADER_RE =
  /^[ \t]*(?:#{1,4}\s+)?(?:\d+[.)]\s+)?\*\*([^*\n]{4,96})\*\*[ \t]*:?[ \t]*$/gm;

const STANDALONE_MD_HEADING_RE = /^[ \t]{0,3}#{1,4}\s+([^\n]{4,96})$/gm;

const STANDALONE_MD_HEADING_DONE_RE = /^[ \t]{0,3}#{1,4}\s+([^\n]{4,96})\n/gm;

/**
 * Extracts all concise, ordered, deduplicated step titles from a model's raw
 * reasoning/thought summary text. Only standalone heading lines are captured so
 * inline bold words inside prose/lists (like vocabulary examples) never leak in.
 */
export function extractThoughtTitlesFromSummary(rawSummary: string | undefined): string[] {
  const text = (rawSummary || '').replace(/\r\n/g, '\n').trim();
  if (!text) return [];

  const candidates: string[] = [];
  const pushUnique = (raw: string) => {
    const title = normalizeThoughtTitle(raw);
    if (!isValidStepTitle(title)) return;
    const key = title.toLowerCase();
    if (candidates.some((existing) => existing.toLowerCase() === key)) return;
    candidates.push(title);
  };

  // Pass 1: standalone bold header lines (**Title** alone on a line)
  let m: RegExpExecArray | null;
  STANDALONE_BOLD_HEADER_RE.lastIndex = 0;
  while ((m = STANDALONE_BOLD_HEADER_RE.exec(text)) !== null) {
    pushUnique(m[1]);
    if (candidates.length >= MAX_TIMELINE_TITLES) return candidates;
  }

  // Pass 2: standalone markdown heading lines (# Heading, ## Heading, ### Heading)
  if (candidates.length < 2) {
    STANDALONE_MD_HEADING_RE.lastIndex = 0;
    while ((m = STANDALONE_MD_HEADING_RE.exec(text)) !== null) {
      pushUnique(m[1]);
      if (candidates.length >= MAX_TIMELINE_TITLES) return candidates;
    }
  }

  // Pass 3: standalone short heading-like lines separated by blank lines (no bullet items)
  if (candidates.length === 0) {
    const paragraphs = text
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    for (const para of paragraphs) {
      const firstLine = para.split('\n')[0]?.trim() ?? '';
      if (/^[-•*]\s/.test(firstLine)) continue;
      // Skip lines containing inline bold emphasis to avoid picking up prose sentences/examples
      if (/\*\*/.test(firstLine) && !/^\*\*[^*\n]+\*\*:?$/.test(firstLine)) continue;
      const firstClause = firstLine.split(/[.!?؟؛]\s+/)[0] ?? firstLine;
      pushUnique(firstClause);
      if (candidates.length >= 6) break;
    }
  }

  return candidates.slice(0, MAX_TIMELINE_TITLES);
}

/**
 * Extracts the single freshest live step title from a streaming reasoning buffer.
 * Matches only standalone heading lines so inline bold words inside prose never
 * flash as thought-line steps.
 */
export function extractLatestLiveThoughtTitle(rawBuffer: string): string | null {
  const text = (rawBuffer || '').replace(/\r\n/g, '\n');
  if (!text.trim()) return null;

  // Prefer the most recent complete standalone bold header line
  STANDALONE_BOLD_HEADER_RE.lastIndex = 0;
  const boldMatches = Array.from(text.matchAll(STANDALONE_BOLD_HEADER_RE));
  for (let i = boldMatches.length - 1; i >= 0; i -= 1) {
    const title = normalizeThoughtTitle(boldMatches[i][1]);
    if (isValidStepTitle(title)) return title;
  }

  // Otherwise check the most recent completed markdown heading line
  STANDALONE_MD_HEADING_DONE_RE.lastIndex = 0;
  const headingMatches = Array.from(text.matchAll(STANDALONE_MD_HEADING_DONE_RE));
  for (let i = headingMatches.length - 1; i >= 0; i -= 1) {
    const title = normalizeThoughtTitle(headingMatches[i][1]);
    if (isValidStepTitle(title)) return title;
  }

  // Fallback: once an opening sentence/clause exists (and isn't a bullet or inline bold), pull a concise title
  const firstBreak = text.search(/[.!?:\n]/);
  if (firstBreak >= 12) {
    const lead = text.slice(0, firstBreak).trim();
    if (!/^[-•*]\s/.test(lead) && !/\*\*/.test(lead)) {
      const title = normalizeThoughtTitle(lead);
      if (isValidStepTitle(title)) return title;
    }
  }

  return null;
}

/**
 * Builds the final, unified, title-based Thought Line shown in the Thoughts tab.
 * Combines real pipeline milestones (routing, web search, source accumulation,
 * response composition) with concise reasoning titles — zero raw prose dump.
 */
export function buildThoughtTimeline(
  meta: Pick<
    ChatMessageMetadata,
    | 'decision_latency_ms'
    | 'generation_latency_ms'
    | 'used_web_search'
    | 'web_search_queries'
    | 'web_search_sources'
    | 'web_search_accumulated_text'
    | 'web_search_accumulation_status'
    | 'thinking_summary'
    | 'thought_titles'
    | 'stages'
    | 'retrieved_state'
    | 'active_textbook_title'
  >,
): ThoughtTimelineItem[] {
  const items: ThoughtTimelineItem[] = [];
  const seen = new Set<string>();
  const addItem = (item: ThoughtTimelineItem) => {
    const key = item.title.trim().toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    items.push(item);
  };

  const stages: TraceStage[] = Array.isArray(meta.stages) ? meta.stages : [];
  const findStage = (name: string) => stages.find((s) => s.name === name);

  const routingStage = findStage('Decision 2 Routing');
  const tbTitle = meta.active_textbook_title?.trim();
  const stateCount = Array.isArray(meta.retrieved_state) ? meta.retrieved_state.length : 0;
  const contextParts: string[] = [];
  if (tbTitle) contextParts.push(tbTitle);
  if (stateCount > 0) contextParts.push(`${stateCount} note${stateCount === 1 ? '' : 's'}`);

  addItem({
    id: 'routing',
    title: 'Reading context & routing',
    kind: 'phase',
    ...(typeof (routingStage?.latency_ms ?? meta.decision_latency_ms) === 'number' &&
    (routingStage?.latency_ms ?? meta.decision_latency_ms) > 0
      ? { latency_ms: routingStage?.latency_ms ?? meta.decision_latency_ms }
      : {}),
    ...(contextParts.length > 0 ? { detail: contextParts.join(' · ') } : {}),
  });

  const webStage = findStage('Web Search');
  if (meta.used_web_search) {
    const sourceCount = meta.web_search_sources?.length ?? 0;
    const queryPreview = meta.web_search_queries?.[0]?.trim();
    addItem({
      id: 'web_search',
      title: 'Searching the web',
      kind: 'search',
      ...(typeof webStage?.latency_ms === 'number' && webStage.latency_ms > 0
        ? { latency_ms: webStage.latency_ms }
        : {}),
      ...(queryPreview
        ? { detail: sourceCount > 0 ? `${sourceCount} sources · ${queryPreview}` : queryPreview }
        : sourceCount > 0
          ? { detail: `${sourceCount} sources found` }
          : {}),
    });

    if (meta.web_search_accumulated_text?.trim()) {
      const accumStage = findStage('Accumulate Web Sources');
      addItem({
        id: 'accumulate_sources',
        title: 'Accumulating source texts',
        kind: 'accumulate',
        ...(typeof accumStage?.latency_ms === 'number' && accumStage.latency_ms > 0
          ? { latency_ms: accumStage.latency_ms }
          : {}),
        detail: 'Merged into context',
      });
    } else if (meta.web_search_accumulation_status === 'pending') {
      addItem({
        id: 'accumulate_sources',
        title: 'Accumulating source texts',
        kind: 'accumulate',
        detail: 'Running in background…',
      });
    }
  }

  // Add model reasoning step titles: prefer re-parsing thinking_summary when present so
  // previously saved messages with inline-bold noise are cleaned up automatically.
  const parsedFromSummary = extractThoughtTitlesFromSummary(meta.thinking_summary);
  const storedTitles = Array.isArray(meta.thought_titles)
    ? meta.thought_titles
        .map((t) => normalizeThoughtTitle(t))
        .filter((t): t is string => isValidStepTitle(t))
    : [];
  const reasoningTitles = meta.thinking_summary?.trim() ? parsedFromSummary : storedTitles;

  reasoningTitles.slice(0, 8).forEach((title, idx) => {
    addItem({
      id: `reason_${idx}`,
      title,
      kind: 'reasoning',
    });
  });

  addItem({
    id: 'compose',
    title: 'Writing final response',
    kind: 'compose',
    ...(typeof meta.generation_latency_ms === 'number' && meta.generation_latency_ms > 0
      ? { latency_ms: meta.generation_latency_ms }
      : {}),
  });

  return items;
}
