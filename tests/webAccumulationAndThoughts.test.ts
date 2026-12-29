import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import {
  buildAccumulatedSourcePrompt,
  enrichChatWithCarriedWebContext,
  filterRelevantRawSources,
  formatFallbackAccumulatedText,
  formatLiveWebSearchPromptSection,
} from '../shared/webSearchSynthesis.ts';
import {
  buildThoughtTimeline,
  extractLatestLiveThoughtTitle,
  extractThoughtTitlesFromSummary,
  normalizeThoughtTitle,
} from '../shared/thoughtTimeline.ts';
import { buildTriStateSystemInstruction } from '../shared/learnerLogic.ts';
import type { ChatMessage, ChatMessageMetadata, PreAnswerDecisionPlan } from '../shared/types.ts';

function samplePlan(): PreAnswerDecisionPlan {
  return {
    retrieval_mode: { value: 'strict', confidence: 0.9, probabilities: { strict: 0.9, creative: 0.1 } },
    retrieval_capacity: { value: 300, confidence: 0.8, probabilities: { '300': 0.8 } },
    thinking_level: { value: 'medium', confidence: 0.8, probabilities: { medium: 0.8 } },
    response_style: { value: 'balanced', confidence: 0.8, probabilities: { balanced: 0.8 } },
    response_stance: { value: 'direct_answer', confidence: 0.8, probabilities: { direct_answer: 0.8 } },
    advisory_rigor: { value: 'objective_mentor', confidence: 0.8, probabilities: { objective_mentor: 0.8 } },
    full_profile_score: 0.1,
    full_profile_triggered: false,
    textbook_bridge_score: 0.2,
    web_search_score: 0.92,
    web_search_triggered: true,
    web_search_language: 'en',
    steering_preset_applied: 'auto',
    decision_latency_ms: 140,
  };
}

function makeMeta(overrides: Partial<ChatMessageMetadata> = {}): ChatMessageMetadata {
  return {
    retrieved_state: [],
    decision_latency_ms: 140,
    generation_latency_ms: 1850,
    mode: 'strict',
    retrieval_capacity: 300,
    model_used: 'Gemini Helium',
    active_textbook_id: null,
    active_textbook_title: null,
    active_textbook_words: 0,
    full_profile_triggered: false,
    thinking_level: 'medium',
    used_web_search: true,
    web_search_queries: ['USB PD 3.2 voltage'],
    web_search_sources: [
      { title: 'USB-IF Spec', url: 'https://www.usb.org/pd', snippet: 'Extended power range up to 48V.' },
      { title: 'TechReview', url: 'https://techreview.example/pd', snippet: 'Some cables cap at 28V.' },
    ],
    web_search_accumulated_text:
      'According to USB-IF Spec, USB PD 3.2 supports Extended Power Range up to 48V (240W). However, TechReview notes that older passive cables remain capped at 28V or 100W.',
    stages: [
      { name: 'Decision 2 Routing', status: 'completed', latency_ms: 140, detail: 'mode=strict' },
      { name: 'Web Search', status: 'completed', latency_ms: 620, detail: '2 results' },
      { name: 'Accumulate Web Sources', status: 'completed', latency_ms: 810, detail: '169 chars merged' },
    ],
    decision_plan: samplePlan(),
    ...overrides,
  };
}

describe('web search accumulation & multi-turn context carryover', () => {
  it('formats deterministic fallback accumulated text cleanly with titles and hosts', () => {
    const out = formatFallbackAccumulatedText({
      query: 'USB PD 3.2',
      answer: 'USB PD 3.2 defines EPR up to 240W.',
      results: [
        { title: 'USB-IF', url: 'https://www.usb.org/spec', content: 'Supports 48V at 5A.\n\n\nExtra spacing.' },
        { title: 'TechReview', url: 'https://techreview.example/test', content: 'Measured 28V limit on legacy cable.' },
      ],
    });
    assert.ok(out.includes('Overview from retrieved sources:'));
    assert.ok(out.includes('USB-IF (usb.org)'));
    assert.ok(out.includes('Supports 48V at 5A.'));
    assert.ok(out.includes('TechReview (techreview.example)'));
    assert.ok(!out.includes('\n\n\n'));
  });

  it('builds accumulation prompt that preserves contradictions and avoids hallucination', () => {
    const { systemInstruction, userPrompt } = buildAccumulatedSourcePrompt({
      query: 'iPhone charging watts',
      userQuestion: 'What is the max charging wattage?',
      targetLanguage: 'English',
      results: [
        { title: 'Source A', url: 'https://a.example', content: 'Claims 45W peak.' },
        { title: 'Source B', url: 'https://b.example', content: 'Measured only 37W sustained.' },
      ],
    });
    assert.ok(systemInstruction.toLowerCase().includes('contradiction'));
    assert.ok(systemInstruction.toLowerCase().includes('opposing'));
    assert.ok(systemInstruction.toLowerCase().includes('zero hallucination'));
    assert.ok(systemInstruction.toLowerCase().includes('similarities:'));
    assert.ok(userPrompt.includes('Source A (a.example)'));
    assert.ok(userPrompt.includes('Source B (b.example)'));
  });

  it('carries accumulated web source text into subsequent turns without mutating original messages', () => {
    const originalMsg: ChatMessage = {
      id: 'a1',
      role: 'assistant',
      text: 'The max supported range is 48V depending on cable rating.',
      timestamp: '2026-12-29T03:00:00.000Z',
      metadata: makeMeta(),
    };
    const chat: ChatMessage[] = [
      { id: 'u1', role: 'user', text: 'What is USB PD 3.2 max voltage?', timestamp: '2026-12-29T02:59:00.000Z' },
      originalMsg,
      { id: 'u2', role: 'user', text: 'Wait why did the other review say 28V?', timestamp: '2026-12-29T03:01:00.000Z' },
    ];

    const enriched = enrichChatWithCarriedWebContext(chat);
    assert.equal(originalMsg.text, 'The max supported range is 48V depending on cable rating.');
    assert.ok(enriched[1].text.includes('CARRIED WEB SOURCE CONTEXT'));
    assert.ok(enriched[1].text.includes('According to USB-IF Spec'));
    assert.ok(enriched[1].text.includes('TechReview notes that older passive cables remain capped at 28V'));
    assert.equal(enriched[0].text, chat[0].text);
    assert.equal(enriched[2].text, chat[2].text);
  });

  it('prioritizes newest web-searched turns when applying carried context budget', () => {
    const oldText = 'OLD_SOURCE_MARKER ' + 'x'.repeat(500);
    const newText = 'NEW_SOURCE_MARKER ' + 'y'.repeat(500);
    const chat: ChatMessage[] = [
      {
        id: 'a1',
        role: 'assistant',
        text: 'Older answer',
        timestamp: '2026-12-29T02:00:00.000Z',
        metadata: makeMeta({ web_search_accumulated_text: oldText }),
      },
      {
        id: 'a2',
        role: 'assistant',
        text: 'Newer answer',
        timestamp: '2026-12-29T03:00:00.000Z',
        metadata: makeMeta({ web_search_accumulated_text: newText }),
      },
    ];
    const enriched = enrichChatWithCarriedWebContext(chat, {
      perMessageMaxChars: 400,
      totalMaxChars: 450,
    });
    assert.ok(enriched[1].text.includes('NEW_SOURCE_MARKER'));
    assert.ok(!enriched[0].text.includes('OLD_SOURCE_MARKER'));
  });

  it('formats live web search prompt section preserving Tavily & Thoughts tab contract', () => {
    const section = formatLiveWebSearchPromptSection({
      query: 'test',
      targetLanguage: 'Persian',
      accumulatedText: 'Combined facts from retrieved sites.',
      rawFallbackContext: 'fallback',
    });
    assert.ok(section.includes('LIVE WEB SEARCH RESULTS (TAVILY'));
    assert.ok(section.includes('ACCUMULATED SOURCE TEXT'));
    assert.ok(section.includes('even if the sources are in English, still reply in Persian'));
    assert.ok(section.includes('Thoughts tab'));
    assert.ok(section.includes('Combined facts from retrieved sites.'));
  });
});

describe('title-based thought timeline extraction', () => {
  it('normalizes thought titles cleanly and filters generic filler', () => {
    assert.equal(normalizeThoughtTitle('**Thinking**'), null);
    assert.equal(normalizeThoughtTitle('Okay, let me check the voltage rails:'), 'Check the voltage rails');
    assert.equal(normalizeThoughtTitle('### Comparing source contradictions'), 'Comparing source contradictions');
  });

  it('extracts concise bold headers without keeping prose paragraphs underneath', () => {
    const raw = `
**Reviewing the question**
The user is asking about USB PD 3.2 charging voltage limits and why two reviews disagree.

**Comparing source contradictions**
One article reports 48V while the other reports 28V because of cable certification differences.

**Structuring the answer**
Keep the reply direct and cite the cable rating condition clearly.
`;
    const titles = extractThoughtTitlesFromSummary(raw);
    assert.deepEqual(titles, [
      'Reviewing the question',
      'Comparing source contradictions',
      'Structuring the answer',
    ]);
    assert.equal(
      titles.some((t) => t.includes('cable certification differences')),
      false,
    );
  });

  it('extracts the freshest completed bold heading during streaming', () => {
    const partial = '**Reading notebook notes**\nSome long thought text...\n\n**Checking charging specs**\nStill typing';
    assert.equal(extractLatestLiveThoughtTitle(partial), 'Checking charging specs');
  });

  it('builds a complete title-based Thought Line including search and accumulation steps', () => {
    const timeline = buildThoughtTimeline(
      makeMeta({
        thought_titles: ['Comparing cable limits', 'Drafting concise explanation'],
      }),
    );
    assert.deepEqual(
      timeline.map((s) => s.title),
      [
        'Reading context & routing',
        'Searching the web',
        'Accumulating source texts',
        'Comparing cable limits',
        'Drafting concise explanation',
        'Writing final response',
      ],
    );
  });

  it('wires Thoughts tab to show Accumulated Source Text & Thought Line without raw Thinking Process dump', () => {
    const traceSrc = fs.readFileSync('src/components/MessageTraceBox.tsx', 'utf8');
    const chatSrc = fs.readFileSync('src/components/ChatView.tsx', 'utf8');
    const wsSrc = fs.readFileSync('src/components/ChatWorkspace.tsx', 'utf8');
    const geminiSrc = fs.readFileSync('server/gemini.ts', 'utf8');

    assert.ok(traceSrc.includes('Accumulated Source Text'));
    assert.ok(traceSrc.includes('Carried in context'));
    assert.ok(traceSrc.includes('Thought Line'));
    assert.ok(!traceSrc.includes('Thinking Process'));
    assert.ok(chatSrc.includes('<LiveThoughtLine'));
    assert.ok(wsSrc.includes('onStatus:'));
    assert.ok(geminiSrc.includes('enrichChatWithCarriedWebContext'));
  });

  it('ignores inline bold prose words and single-word labels in Thought Line (e.g. Customer, Client)', () => {
    const raw = `
**Translating the phrase**
Depending on context, you can say **Customer**, **Our customer**, **A regular customer**, or **Client**.
- **Customer** is the most common.
- **Our customer** implies an ongoing relationship.

**Choosing the best phrasing**
Keep the explanation concise and direct.
`;
    const titles = extractThoughtTitlesFromSummary(raw);
    assert.deepEqual(titles, [
      'Translating the phrase',
      'Choosing the best phrasing',
    ]);
    assert.equal(extractLatestLiveThoughtTitle('Consider **Customer** or **Client**.'), null);

    // Even if an older saved message persisted noisy thought_titles, buildThoughtTimeline
    // re-parses thinking_summary cleanly so those bogus steps vanish immediately.
    const timeline = buildThoughtTimeline(
      makeMeta({
        used_web_search: false,
        web_search_accumulated_text: undefined,
        thinking_summary: raw,
        thought_titles: ['Customer', 'Our customer', 'A regular customer', 'Client'],
      }),
    );
    assert.deepEqual(
      timeline.map((s) => s.title),
      [
        'Reading context & routing',
        'Translating the phrase',
        'Choosing the best phrasing',
        'Writing final response',
      ],
    );
  });

  it('shows pending background accumulation status in Thought Line and Thoughts tab', () => {
    const timeline = buildThoughtTimeline(
      makeMeta({
        web_search_accumulated_text: undefined,
        web_search_accumulation_status: 'pending',
      }),
    );
    const accumStep = timeline.find((s) => s.id === 'accumulate_sources');
    assert.ok(accumStep);
    assert.equal(accumStep.detail, 'Running in background…');

    const traceSrc = fs.readFileSync('src/components/MessageTraceBox.tsx', 'utf8');
    assert.ok(traceSrc.includes('message-trace-accumulated-pending'));
    assert.ok(traceSrc.includes('Underway'));
  });
});

describe('relevance filtering & My State anti-repetition', () => {
  it('filters low-score irrelevant outliers when stronger matches exist', () => {
    const filtered = filterRelevantRawSources([
      { title: 'Current AI tracker', score: 0.88 },
      { title: 'Latest releases table', score: 0.72 },
      { title: 'Old Medium roundup from last year', score: 0.14 },
    ]);
    assert.deepEqual(
      filtered.map((r) => r.title),
      ['Current AI tracker', 'Latest releases table'],
    );
  });

  it('keeps results intact when fewer than 2 strong scores exist or scores are omitted', () => {
    const unscored: Array<{ title: string; score?: number }> = [
      { title: 'Result 1' },
      { title: 'Result 2' },
    ];
    assert.equal(filterRelevantRawSources(unscored).length, 2);

    const weakOnly = [
      { title: 'Weak 1', score: 0.2 },
      { title: 'Weak 2', score: 0.18 },
    ];
    assert.equal(filterRelevantRawSources(weakOnly).length, 2);
  });

  it('includes strict freshness/relevance gate and current date in accumulation prompt', () => {
    const { systemInstruction, userPrompt } = buildAccumulatedSourcePrompt({
      query: 'latest AI model released this week',
      userQuestion: 'What is the latest AI model released this week?',
      targetLanguage: 'English',
      currentDateLabel: '2026-12-29 17:00',
      results: [
        { title: 'Dec 2026 Tracker', url: 'https://tracker.example', content: 'Ling 3.3 Flash released Dec 25.', score: 0.86 },
        { title: 'Minrax Model Table', url: 'https://minrax.example', content: 'Kimi K3.2 Flash released Dec 22.', score: 0.78 },
        { title: 'Old Medium Excerpt', url: 'https://medium.example', content: 'Gemini 2.0 Pro released.', score: 0.12 },
      ],
    });
    assert.ok(systemInstruction.includes('2026-12-29 17:00'));
    assert.ok(systemInstruction.includes('STRICT RELEVANCE & FRESHNESS GATE'));
    assert.ok(userPrompt.includes('Dec 2026 Tracker'));
    assert.ok(userPrompt.includes('Minrax Model Table'));
    assert.ok(!userPrompt.includes('Old Medium Excerpt'));
  });

  it('instructs the model not to repeat already-known items from My State', () => {
    const sys = buildTriStateSystemInstruction({
      activeModelLabel: 'Gemini Helium',
      activeTextbook: null,
      retrievedState: [],
      matchingQuestions: [],
      plan: samplePlan(),
      operatingRules: '',
      targetLanguage: 'English',
    });
    assert.ok(sys.includes('Do Not Repeat Already-Known Information'));
    assert.ok(sys.includes('even if it was released recently or two weeks ago'));
    assert.ok(sys.includes('explicitly asks'));
  });

  it('fires answer streaming and accumulation concurrently via deferAccumulation & polling route', () => {
    const geminiSrc = fs.readFileSync('server/gemini.ts', 'utf8');
    const routesSrc = fs.readFileSync('server/chatchatRoutes.ts', 'utf8');
    const wsSrc = fs.readFileSync('src/components/ChatWorkspace.tsx', 'utf8');
    assert.ok(geminiSrc.includes('deferAccumulation: true'));
    assert.ok(geminiSrc.includes('synthesizeWebSourcesInBackground'));
    assert.ok(routesSrc.includes('/api/chat/messages/:threadId/:messageId/accumulation'));
    assert.ok(wsSrc.includes('pollMessageAccumulation'));
  });
});
