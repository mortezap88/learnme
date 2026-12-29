import type {
  QuestionItem,
  QuestionReviewAttempt,
  QuestionStage,
  Textbook,
} from './types.ts';
import { getQuestionStageMeta } from './spacedRepetition.ts';
import { deriveTextbookTag, formatExactTextbookTag } from './tagging.ts';

export const MAX_REVIEW_ATTEMPTS = 25;
export const MAX_ATTEMPT_BULLETS = 6;
export const MAX_ATTEMPT_SUMMARY_LEN = 400;
export const MAX_ATTEMPT_BULLET_LEN = 200;

export interface ResolvedQuestionTextbook {
  textbook: Textbook;
  matchReason: 'linked_ref' | 'exact_tag' | 'chapter_tag';
  matchedTag?: string;
}

/**
 * Resolves every textbook linked to a question either via `textbook_ref.textbook_id`
 * or via matching textbook title / unique chapter tags on `question.tags`.
 */
export function resolveQuestionLinkedTextbooks(
  question: Pick<QuestionItem, 'tags' | 'textbook_ref'>,
  textbooks: Textbook[],
): ResolvedQuestionTextbook[] {
  if (!Array.isArray(textbooks) || textbooks.length === 0) return [];
  const results: ResolvedQuestionTextbook[] = [];
  const seenIds = new Set<string>();

  const refId = question.textbook_ref?.textbook_id?.trim();
  if (refId) {
    const byId = textbooks.find((tb) => tb.id === refId);
    if (byId) {
      results.push({ textbook: byId, matchReason: 'linked_ref' });
      seenIds.add(byId.id);
    }
  }

  const rawTags = Array.isArray(question.tags) ? question.tags : [];
  const cleanedTagSet = new Set(
    rawTags.map((t) => formatExactTextbookTag(t)).filter((t): t is string => Boolean(t)),
  );
  const lowerTagSet = new Set(Array.from(cleanedTagSet).map((t) => t.toLowerCase()));
  const refTitleExact = formatExactTextbookTag(question.textbook_ref?.textbook_title);

  // Build unique chapter-tag index over non-archived textbooks (matching reconcileQuestionTagsWithTextbooks)
  const chapterCandidates = new Map<string, Textbook[]>();
  for (const tb of textbooks) {
    if (tb.archived) continue;
    const derived = deriveTextbookTag(tb.title);
    if (!derived) continue;
    const list = chapterCandidates.get(derived) ?? [];
    list.push(tb);
    chapterCandidates.set(derived, list);
  }

  for (const tb of textbooks) {
    if (seenIds.has(tb.id)) continue;
    const cleanTitle = formatExactTextbookTag(tb.title);
    if (!cleanTitle) continue;
    const matchesExactTag =
      cleanedTagSet.has(cleanTitle) ||
      lowerTagSet.has(cleanTitle.toLowerCase()) ||
      (refTitleExact !== null && refTitleExact.toLowerCase() === cleanTitle.toLowerCase());
    if (matchesExactTag) {
      results.push({
        textbook: tb,
        matchReason: 'exact_tag',
        matchedTag: cleanTitle,
      });
      seenIds.add(tb.id);
      continue;
    }

    const derived = deriveTextbookTag(cleanTitle);
    if (derived && lowerTagSet.has(derived.toLowerCase())) {
      const candidates = chapterCandidates.get(derived) ?? [];
      if (candidates.length === 1 && candidates[0].id === tb.id) {
        results.push({
          textbook: tb,
          matchReason: 'chapter_tag',
          matchedTag: derived,
        });
        seenIds.add(tb.id);
      }
    }
  }

  return results;
}

function cleanBulletList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const cleaned = item.replace(/^[-•*\s]+/, '').replace(/\s+/g, ' ').trim();
    if (!cleaned) continue;
    const clamped = cleaned.slice(0, MAX_ATTEMPT_BULLET_LEN);
    const key = clamped.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clamped);
    if (out.length >= MAX_ATTEMPT_BULLETS) break;
  }
  return out;
}

/** Sanitizes model-extracted review attempt notes into bounded, Firestore-safe records. */
export function sanitizeReviewAttempt(
  raw: unknown,
  stageAfter: QuestionStage,
  nowIso: string = new Date().toISOString(),
  idSeed?: string,
): QuestionReviewAttempt {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawSummary = typeof obj.summary === 'string' ? obj.summary.replace(/\s+/g, ' ').trim() : '';
  const understood = cleanBulletList(obj.understood);
  const missed = cleanBulletList(obj.missed);

  let summary = rawSummary.slice(0, MAX_ATTEMPT_SUMMARY_LEN);
  if (!summary) {
    if (missed.length > 0 && understood.length > 0) {
      summary = `Covered ${understood[0]}; missed ${missed[0]}.`.slice(0, MAX_ATTEMPT_SUMMARY_LEN);
    } else if (missed.length > 0) {
      summary = `Missed: ${missed.slice(0, 2).join('; ')}.`.slice(0, MAX_ATTEMPT_SUMMARY_LEN);
    } else if (understood.length > 0) {
      summary = `Recalled: ${understood.slice(0, 2).join('; ')}.`.slice(0, MAX_ATTEMPT_SUMMARY_LEN);
    } else {
      summary = `Reviewed and moved to ${getQuestionStageMeta(stageAfter).label}.`;
    }
  }

  return {
    id: idSeed?.trim() || `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    reviewed_at: nowIso,
    stage_after: stageAfter,
    summary,
    understood,
    missed,
  };
}

/** Appends a review attempt immutably while keeping the list bounded. */
export function appendReviewAttempt(
  question: QuestionItem,
  attempt: QuestionReviewAttempt,
): QuestionItem {
  const existing = Array.isArray(question.review_attempts) ? question.review_attempts : [];
  const nextAttempts = [...existing, attempt].slice(-MAX_REVIEW_ATTEMPTS);
  return {
    ...question,
    review_attempts: nextAttempts,
    updated_at: attempt.reviewed_at || new Date().toISOString(),
  };
}

/** Quiet one-line label rendered above the question when previous attempts exist. */
export function buildAttemptBannerLabel(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '';
  const n = Math.floor(count);
  return n === 1 ? 'Last attempt considered' : `Last ${n} attempts considered`;
}

/** Formats concise per-question attempt history fed into Decision 2 as prior context. */
export function formatAttemptsSummaryForDecision(
  attempts: QuestionReviewAttempt[] | undefined,
): string {
  if (!Array.isArray(attempts) || attempts.length === 0) return '';
  const recent = attempts.slice(-8);
  const lines = recent.map((a, idx) => {
    const attemptNum = attempts.length - recent.length + idx + 1;
    const stageLabel = getQuestionStageMeta(a.stage_after).shortLabel;
    const parts: string[] = [`Attempt #${attemptNum} (${stageLabel}): ${a.summary}`];
    if (a.missed.length > 0) parts.push(`Missed: ${a.missed.join(', ')}`);
    if (a.understood.length > 0) parts.push(`Got right: ${a.understood.join(', ')}`);
    return `- ${parts.join(' | ')}`;
  });
  return `PREVIOUS REVIEW ATTEMPTS ON THIS QUESTION (${attempts.length} total):\n${lines.join('\n')}`;
}

/** Formats full past attempts block injected into the review assistant system prompt. */
export function formatAttemptsForPrompt(
  attempts: QuestionReviewAttempt[] | undefined,
): string {
  if (!Array.isArray(attempts) || attempts.length === 0) {
    return '(No previous recorded attempts on this question yet.)';
  }
  const recent = attempts.slice(-15);
  return recent
    .map((a, idx) => {
      const attemptNum = attempts.length - recent.length + idx + 1;
      const datePart = (a.reviewed_at || '').slice(0, 10) || 'unknown date';
      const stageLabel = getQuestionStageMeta(a.stage_after).label;
      const sections: string[] = [
        `Attempt #${attemptNum} [${datePart} · moved to ${stageLabel}]: ${a.summary}`,
      ];
      if (a.understood.length > 0) {
        sections.push(`  Understood: ${a.understood.join(' | ')}`);
      }
      if (a.missed.length > 0) {
        sections.push(`  Missed / struggled with: ${a.missed.join(' | ')}`);
      }
      return sections.join('\n');
    })
    .join('\n\n');
}

/** Formats the learning prompt used when the user finishes reviewing a question. */
export function buildReviewLearningPrompt(params: {
  question: QuestionItem;
  stageAfter: QuestionStage;
  messages: Array<{ role: 'user' | 'assistant'; text: string }>;
  existingStateSnapshot: string;
  existingTagVocabulary: string[];
}): string {
  const { question, stageAfter, messages, existingStateSnapshot, existingTagVocabulary } = params;
  const stageLabel = getQuestionStageMeta(stageAfter).label;
  const previousAttempts = formatAttemptsForPrompt(question.review_attempts);
  const transcript = messages
    .slice(-24)
    .map((m) => `${m.role === 'user' ? 'USER' : 'ASSISTANT'}: ${m.text.trim()}`)
    .join('\n\n');

  const tbInfo = question.textbook_ref
    ? `Linked Textbook: ${question.textbook_ref.textbook_title} (id: ${question.textbook_ref.textbook_id})${
        question.textbook_ref.section_hint ? ` · section: ${question.textbook_ref.section_hint}` : ''
      }`
    : 'Linked Textbook: none';

  return `Analyze this completed active-recall question review and extract:
1. A compact, exact record of what the user got right and what exact ideas, terms, words, or details they missed/couldn't recall in THIS attempt.
2. Any durable updates to the user's global **My State** (e.g., cognitive \`gap\`, \`partial\`, \`understood\`, or \`strength\`) so future reviews and Main Chat remember what they struggle with across all conversations.

QUESTION (#${question.id}):
${question.prompt}

REFERENCE ANSWER:
${question.answer}
${question.hint ? `\nHINT:\n${question.hint}\n` : ''}
${tbInfo}
Question Subject Paths: ${question.subject_paths.join(', ') || '(none)'}
Question Tags: ${question.tags.join(', ') || '(none)'}
Stage Selected After Review: ${stageLabel} (${stageAfter})

PREVIOUS ATTEMPTS ON THIS QUESTION:
${previousAttempts}

THIS ATTEMPT'S CONVERSATION:
${transcript}

EXISTING MY STATE SNAPSHOT (use \`replace\`/\`remove\` instead of duplicating):
${existingStateSnapshot || '(empty)'}

CANONICAL TAG VOCABULARY (reuse existing tags when fitting):
${existingTagVocabulary.join(', ') || '(none yet)'}

INSTRUCTIONS:
- \`summary\`: 1–2 crisp sentences stating what the user got right and what exact flaw/gap showed up (in the same language as the user's answer/conversation, keeping exact technical terms in English when clearer).
- \`understood\`: 0–6 short, specific ideas/terms/points the user accurately recalled or explained.
- \`missed\`: 0–6 short, specific words, ideas, misconceptions, or concepts the user forgot, confused, or phrased inaccurately. Be exact (name the actual missing concept/term, not vague prose like "needs improvement").
- \`operations\`: 0–4 atomic My State operations (\`add\`, \`replace\`, or \`remove\`).
  - Only emit \`operations\` for genuine learning signals revealed in this attempt (especially exact recurring gaps, specific terms they keep forgetting, or a previously noted gap they now mastered).
  - If an existing My State note already records this exact gap/concept and their stance changed (e.g. from \`gap\` -> \`partial\` or \`understood\`), use \`replace\` with its \`id\`.
  - Never copy the raw reference answer verbatim as a pure textbook fact — record the USER'S cognitive stance toward the concept (e.g., "User remembers X and Y in mobile RF architecture, but forgets that transceiver conversion is bidirectional and confuses PA/FEM/antenna switch routing with 'transmitter/receiver'.").
  - Keep \`scope\` as \`"cognitive"\` or \`"domain"\` (NEVER \`"personal"\` for technical concepts) and \`source_type\` as \`"reinterpreted"\`.`;
}

/** Builds a short user-facing notice after a review attempt is analyzed and saved. */
export function formatReviewLearningNotice(
  attemptCount: number,
  stateChanges: { added: number; updated: number; removed: number },
): string {
  const totalStateChanges = stateChanges.added + stateChanges.updated + stateChanges.removed;
  const parts: string[] = [`Learned from attempt #${attemptCount}`];
  if (totalStateChanges > 0) {
    const bits: string[] = [];
    if (stateChanges.added > 0) bits.push(`${stateChanges.added} added`);
    if (stateChanges.updated > 0) bits.push(`${stateChanges.updated} updated`);
    if (stateChanges.removed > 0) bits.push(`${stateChanges.removed} removed`);
    parts.push(`My State: ${bits.join(', ')}`);
  }
  return `${parts.join(' · ')}.`;
}
