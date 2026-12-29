import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTimingScale,
  formatBridgeReason,
  formatCompactStageDetail,
  formatDecisionAlternatives,
  formatDurationMs,
  formatTokenCount,
  humanizeDecisionToken,
} from '../shared/traceDisplay.ts';

test('formatDurationMs and formatTokenCount produce clean readable strings', () => {
  assert.equal(formatDurationMs(767), '767ms');
  assert.equal(formatDurationMs(5286), '5.29s');
  assert.equal(formatDurationMs(12430), '12.4s');
  assert.equal(formatDurationMs(72000), '1m 12s');
  assert.equal(formatDurationMs(undefined), '—');

  assert.equal(formatTokenCount(4767), '4,767');
  assert.equal(formatTokenCount(0), '0');
  assert.equal(formatTokenCount(null), '—');

  assert.equal(humanizeDecisionToken('direct_answer'), 'direct answer');
  assert.equal(humanizeDecisionToken('c100'), '100');
});

test('buildTimingScale breaks down Decision 2, Web search, and Main model proportionally', () => {
  const twoStage = buildTimingScale({
    decision_latency_ms: 767,
    generation_latency_ms: 5286,
    used_web_search: false,
    stages: [],
  });
  assert.equal(twoStage.totalMs, 6053);
  assert.equal(twoStage.totalFormatted, '6.05s');
  assert.deepEqual(
    twoStage.segments.map((s) => s.id),
    ['decision', 'generation'],
  );
  assert.equal(twoStage.segments[0].formatted, '767ms');
  assert.equal(twoStage.segments[1].formatted, '5.29s');
  assert.ok(Math.abs(twoStage.segments[0].percent + twoStage.segments[1].percent - 100) <= 0.2);

  const threeStage = buildTimingScale({
    decision_latency_ms: 500,
    generation_latency_ms: 3500,
    used_web_search: true,
    stages: [{ name: 'Web Search', status: 'completed', detail: 'Used', latency_ms: 1000 }],
  });
  assert.equal(threeStage.totalMs, 5000);
  assert.deepEqual(
    threeStage.segments.map((s) => [s.id, s.percent]),
    [
      ['decision', 10],
      ['web', 20],
      ['generation', 70],
    ],
  );
});

test('formatDecisionAlternatives, formatCompactStageDetail, and formatBridgeReason tidy verbose strings', () => {
  assert.equal(
    formatDecisionAlternatives(
      { value: 'strict', confidence: 0.62, probabilities: { strict: 0.62, creative: 0.38 } },
      1,
    ),
    'creative 38%',
  );
  assert.equal(
    formatCompactStageDetail({
      name: 'Decision 2 Routing',
      status: 'completed',
      detail: 'mode=strict, cap=100, thinking=minimal, stance=direct_answer, style=concise, rigor=objective_mentor',
    }),
    'strict · cap 100 · direct answer · concise',
  );
  assert.equal(
    formatCompactStageDetail({
      name: 'My State Retrieval',
      status: 'completed',
      detail: '3 matched out of 187',
    }),
    '3 of 187 notes',
  );
  assert.equal(
    formatCompactStageDetail({
      name: 'Previous Attempts',
      status: 'empty',
      detail: '0 prior attempts recorded for this question',
    }),
    'None yet',
  );
  assert.equal(
    formatCompactStageDetail({
      name: 'Textbook Feed',
      status: 'skipped',
      detail: 'No textbook linked or tagged on this question',
    }),
    'None linked',
  );
  assert.equal(
    formatCompactStageDetail({
      name: 'Web Search',
      status: 'skipped',
      detail: 'Skipped (Decision 2 score 0.02)',
    }),
    'Skipped (score 0.02)',
  );
  assert.equal(formatBridgeReason('Open chat (no active textbook)'), '');
  assert.equal(formatBridgeReason('Direct path match: electronics/rf'), 'Direct path match: electronics/rf');
});
