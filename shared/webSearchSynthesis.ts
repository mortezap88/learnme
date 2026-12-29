import type { ChatMessage } from './types.ts';

export interface RawWebSourceItem {
  title: string;
  url: string;
  content: string;
  score?: number;
}

export const ACCUMULATED_TEXT_MAX_CHARS = 12_000;
export const CARRIED_CONTEXT_PER_MESSAGE_CHARS = 6_000;
export const CARRIED_CONTEXT_TOTAL_CHARS = 18_000;

function getHostLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

function cleanSourceBody(text: string, maxChars: number): string {
  const normalized = (text || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!normalized) return '';
  if (normalized.length <= maxChars) return normalized;
  const sliced = normalized.slice(0, maxChars);
  const lastBreak = Math.max(sliced.lastIndexOf('. '), sliced.lastIndexOf('\n'), sliced.lastIndexOf('! '));
  return `${(lastBreak > maxChars * 0.65 ? sliced.slice(0, lastBreak + 1) : sliced).trim()}…`;
}

/**
 * Drops clearly irrelevant low-score web search outliers when stronger matches exist.
 * Leaves unscored results untouched so callers without Tavily scores behave identically.
 */
export function filterRelevantRawSources<T extends { score?: number }>(
  results: T[],
  options?: { minScore?: number; strongScore?: number; minStrongCount?: number },
): T[] {
  if (!Array.isArray(results) || results.length <= 1) return Array.isArray(results) ? results : [];
  const minScore = options?.minScore ?? 0.25;
  const strongScore = options?.strongScore ?? 0.35;
  const minStrongCount = options?.minStrongCount ?? 2;

  const strongCount = results.filter(
    (r) => typeof r.score === 'number' && Number.isFinite(r.score) && r.score >= strongScore,
  ).length;
  if (strongCount < minStrongCount) return results;

  const filtered = results.filter(
    (r) => typeof r.score !== 'number' || !Number.isFinite(r.score) || r.score >= minScore,
  );
  return filtered.length > 0 ? filtered : results;
}

/**
 * Deterministic, clean combined source text used as a fallback if LLM synthesis
 * fails or is unavailable. Strips noisy whitespace and organizes every source
 * clearly with title + host so nothing relevant is lost.
 */
export function formatFallbackAccumulatedText(params: {
  query: string;
  answer?: string;
  results: RawWebSourceItem[];
  maxChars?: number;
}): string {
  const maxChars = params.maxChars ?? ACCUMULATED_TEXT_MAX_CHARS;
  const sections: string[] = [];

  const cleanAnswer = cleanSourceBody(params.answer ?? '', 1_400);
  if (cleanAnswer) {
    sections.push(`Overview from retrieved sources:\n${cleanAnswer}`);
  }

  const perSourceLimit =
    params.results.length > 0
      ? Math.max(800, Math.floor((maxChars - 1_600) / Math.min(params.results.length, 5)))
      : 1_800;

  params.results.slice(0, 5).forEach((item, idx) => {
    const title = (item.title || '').replace(/\s+/g, ' ').trim();
    const host = getHostLabel(item.url);
    const label = title && host && !title.toLowerCase().includes(host.toLowerCase())
      ? `${title} (${host})`
      : title || host || `Source ${idx + 1}`;
    const body = cleanSourceBody(item.content, perSourceLimit);
    if (!body) return;
    sections.push(`**${label}**\n${body}`);
  });

  if (sections.length === 0) return '';
  const combined = sections.join('\n\n').trim();
  return combined.length > maxChars ? `${combined.slice(0, maxChars - 1).trim()}…` : combined;
}

/**
 * Builds the system instruction & user prompt for creating a clean, faithful,
 * full Accumulated Source Text from Tavily web search results before the main
 * answer is generated. Preserves contradictions, opposing claims, exact numbers,
 * and merges overlapping information naturally without hallucinating.
 */
export function buildAccumulatedSourcePrompt(params: {
  query: string;
  userQuestion: string;
  targetLanguage: 'Persian' | 'English';
  answer?: string;
  results: RawWebSourceItem[];
  currentDateLabel?: string;
}): { systemInstruction: string; userPrompt: string } {
  const dateClause = params.currentDateLabel?.trim()
    ? `Today's date is ${params.currentDateLabel.trim()}.`
    : '';
  const systemInstruction = `You are a meticulous research compiler. Your job is to merge ALL **genuinely relevant** text from the provided web search sources into ONE clean, faithful reference document ("Accumulated Source Text") that will be shown in the Thoughts tab AND carried into future conversation turns as context. ${dateClause}

STRICT RULES:
1. Write naturally in ${params.targetLanguage} (keep exact product names, model numbers, technical terms, units, dates, and quoted specs accurate in their original form).
2. **STRICT RELEVANCE & FRESHNESS GATE**: Include ONLY facts, claims, numbers, dates, and explanations that directly answer or bear on the **User Question** (and its implied timeframe, such as "this week", "latest", or a specific release/event).
   - **SKIP & OMIT** completely off-topic articles, unrelated product launches, undated legacy roundups from months or years earlier, podcasts/episodes about a different date range, sidebar promos, and filler.
   - Only include older/undated material if it directly explains or contradicts a specific fact the user asked about — otherwise leave it out entirely.
3. Combine overlapping/similar relevant facts seamlessly into flowing prose or clean structured notes — do NOT add headings like "Similarities:" or awkwardly repeat the same point multiple times.
4. Explicitly preserve **contradictions, disagreements, or opposing viewpoints** whenever relevant sources conflict (for example: "Source A states X, whereas Source B reports Y").
5. Attribute distinct claims cleanly by source name/site when helpful (e.g., "According to Apple Support..." or "TechPowerUp notes..."). Do NOT print raw URLs, markdown links, or bracketed citation numbers like [1].
6. ZERO HALLUCINATION: include ONLY information explicitly supported by the provided sources. Never invent, extrapolate, or fill gaps with guesses. If none of the retrieved sources contain relevant information for the asked question/timeframe, state that briefly in one sentence instead of dumping unrelated text.
7. Output ONLY the clean accumulated reference text (no preamble like "Here is the summary", no closing commentary).`;

  const relevantResults = filterRelevantRawSources(params.results).slice(0, 5);
  const sourceBlocks = relevantResults.map((item, idx) => {
    const host = getHostLabel(item.url);
    const title = (item.title || host || `Source ${idx + 1}`).trim();
    const body = cleanSourceBody(item.content, 3_200) || '(no body snippet returned)';
    return `### Source ${idx + 1}: ${title}${host ? ` (${host})` : ''}\n${body}`;
  });

  const userPrompt = [
    dateClause ? `Current Date: ${params.currentDateLabel!.trim()}` : '',
    `User Question: ${params.userQuestion.trim().slice(0, 1_200)}`,
    `Search Query: ${params.query.trim().slice(0, 400)}`,
    params.answer?.trim() ? `Quick Search Overview:\n${params.answer.trim().slice(0, 1_500)}` : '',
    `Retrieved Sources (${sourceBlocks.length}):`,
    sourceBlocks.join('\n\n'),
  ]
    .filter(Boolean)
    .join('\n\n');

  return { systemInstruction, userPrompt };
}

/**
 * Returns a clean copy of `activeChat` where prior assistant turns that used
 * web search carry their `web_search_accumulated_text` into the model context.
 * The original `activeChat` array and message objects are never mutated, so
 * visible UI bubbles and stored messages stay completely clean.
 *
 * Most recent web-searched turns receive priority when applying the total
 * carried-context character budget.
 */
export function enrichChatWithCarriedWebContext(
  activeChat: ChatMessage[],
  options?: {
    perMessageMaxChars?: number;
    totalMaxChars?: number;
  },
): ChatMessage[] {
  if (!Array.isArray(activeChat) || activeChat.length === 0) return [];
  const perMessageMax = options?.perMessageMaxChars ?? CARRIED_CONTEXT_PER_MESSAGE_CHARS;
  const totalMax = options?.totalMaxChars ?? CARRIED_CONTEXT_TOTAL_CHARS;

  let remaining = totalMax;
  const additions = new Map<number, string>();

  // Walk newest-to-oldest so the freshest web evidence always wins budget first.
  for (let i = activeChat.length - 1; i >= 0; i -= 1) {
    const msg = activeChat[i];
    if (msg.role !== 'assistant') continue;
    const rawAccumulated = msg.metadata?.web_search_accumulated_text?.trim() ?? '';
    if (!rawAccumulated || remaining <= 0) continue;

    const allowed = Math.min(perMessageMax, remaining);
    if (allowed < 120) continue;

    const slice =
      rawAccumulated.length > allowed
        ? `${rawAccumulated.slice(0, allowed - 1).trim()}…`
        : rawAccumulated;
    const queryLine =
      msg.metadata?.web_search_queries && msg.metadata.web_search_queries.length > 0
        ? `Query: ${msg.metadata.web_search_queries.join(', ')}\n`
        : '';
    const block = `\n\n[CARRIED WEB SOURCE CONTEXT — REFERENCE ONLY, DO NOT REPEAT VERBATIM]\n${queryLine}${slice}\n[/CARRIED WEB SOURCE CONTEXT]`;
    additions.set(i, block);
    remaining -= slice.length;
  }

  if (additions.size === 0) return activeChat;

  return activeChat.map((msg, idx) => {
    const extra = additions.get(idx);
    if (!extra) return msg;
    return {
      ...msg,
      text: `${msg.text ?? ''}${extra}`,
    };
  });
}

/**
 * Formats the accumulated web search context injected into the current turn's
 * system instruction when web search runs.
 */
export function formatLiveWebSearchPromptSection(params: {
  query: string;
  targetLanguage: 'Persian' | 'English';
  accumulatedText: string;
  rawFallbackContext: string;
}): string {
  const body = params.accumulatedText.trim() || params.rawFallbackContext.trim();
  if (!body) return '';
  const hasAccumulated = Boolean(params.accumulatedText.trim());
  const header = hasAccumulated
    ? '## LIVE WEB SEARCH RESULTS (TAVILY — ACCUMULATED SOURCE TEXT)'
    : '## LIVE WEB SEARCH RESULTS (TAVILY — RAW SNIPPETS)';
  const relevanceNote = hasAccumulated
    ? 'This clean accumulated source text is shown in the message\'s Thoughts tab and carried into future turns as context.'
    : 'Focus strictly on snippets that directly answer the user\'s question and match the current Tehran date above — ignore outdated/off-topic snippets (a clean accumulated version is being prepared in the background for the Thoughts tab).';
  return `\n${header}\nUse these up-to-date external sources when relevant (even if the sources are in English, still reply in ${params.targetLanguage}). ${relevanceNote} Preserve any contradictions or uncertainties faithfully — never guess beyond what these sources support. Do NOT print raw URLs, markdown links, "Source:"/"Sources:" lines, or bracketed citation tags in your visible reply — the app displays web sources automatically in the message's Thoughts tab:\n${body}\n`;
}
