import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  MISTRAL_FLASH_BOTTOM_DIRECTIVE,
  MISTRAL_FLASH_TOP_DIRECTIVE,
  applyMistralFlashDirectives,
  parseJsonFromModelText,
  type FarsiRouterMessage,
} from '../server/farsirouter.ts';

test('parseJsonFromModelText parses plain JSON objects and arrays', () => {
  assert.deepEqual(parseJsonFromModelText('{"ok":true,"count":2}'), { ok: true, count: 2 });
  assert.deepEqual(parseJsonFromModelText('[{"prompt":"Q","answer":"A"}]'), [
    { prompt: 'Q', answer: 'A' },
  ]);
});

test('parseJsonFromModelText strips markdown json code fences', () => {
  const fenced = '```json\n{\n  "summary": "Updated note",\n  "ops": []\n}\n```';
  assert.deepEqual(parseJsonFromModelText(fenced), { summary: 'Updated note', ops: [] });
});

test('parseJsonFromModelText extracts JSON object wrapped in prose', () => {
  const wrapped = 'Here is the JSON result:\n{"chat_summary":"- **Key**: Point","operations":[],"proposed_questions":[]}\nDone.';
  assert.deepEqual(parseJsonFromModelText(wrapped), {
    chat_summary: '- **Key**: Point',
    operations: [],
    proposed_questions: [],
  });
});

test('parseJsonFromModelText throws on invalid non-JSON text', () => {
  assert.throws(() => parseJsonFromModelText('Not JSON at all'), /valid JSON/);
});

test('model normalization keeps supported models and migrates legacy ids', async () => {
  const { normalizeChatModelId, getModelDisplayLabel } = await import('../shared/learnerLogic.ts');
  const { CHAT_MODEL_OPTIONS } = await import('../shared/types.ts');

  assert.deepEqual(
    CHAT_MODEL_OPTIONS.map((o) => o.id),
    ['mistral-5-flash', 'gemini-helium']
  );
  assert.equal(normalizeChatModelId('mistral-5-flash'), 'mistral-5-flash');
  assert.equal(
    normalizeChatModelId('deepseek-v4.1-flash-1214-unrestricted'),
    'mistral-5-flash'
  );
  assert.equal(normalizeChatModelId('gemini-helium'), 'gemini-helium');
  assert.equal(normalizeChatModelId('gpt-6-luna'), 'mistral-5-flash');
  assert.equal(normalizeChatModelId('gpt-6.2-sol'), 'mistral-5-flash');
  assert.equal(normalizeChatModelId('deepseek-v4.1-flash-1214'), 'mistral-5-flash');
  assert.equal(normalizeChatModelId('muse-ember-1.1'), 'mistral-5-flash');
  assert.equal(getModelDisplayLabel('mistral-5-flash'), 'Mistral 5 Flash');
  assert.equal(getModelDisplayLabel('gemini-helium'), 'Gemini Helium');
});

test('applyMistralFlashDirectives wraps only mistral-5-flash without mutating input', () => {
  const original: FarsiRouterMessage[] = [
    { role: 'system', content: 'Be helpful.' },
    { role: 'user', content: 'First question' },
    { role: 'assistant', content: 'First answer' },
    { role: 'user', content: 'Final Persian question' },
  ];

  const wrapped = applyMistralFlashDirectives('mistral-5-flash', original);
  assert.notEqual(wrapped, original);
  assert.equal(wrapped[0].content, `${MISTRAL_FLASH_TOP_DIRECTIVE}\n\nBe helpful.`);
  assert.equal(wrapped[1].content, 'First question');
  assert.equal(wrapped[2].content, 'First answer');
  assert.equal(wrapped[3].content, `Final Persian question\n\n${MISTRAL_FLASH_BOTTOM_DIRECTIVE}`);

  // Original messages stay untouched so UI/history/storage never see the directives.
  assert.equal(original[0].content, 'Be helpful.');
  assert.equal(original[3].content, 'Final Persian question');

  // Other models return the exact untouched array reference.
  assert.equal(
    applyMistralFlashDirectives('deepseek-v4.1-flash-1214-unrestricted', original),
    original,
  );
  assert.equal(applyMistralFlashDirectives('gemini-helium', original), original);
});

test('applyMistralFlashDirectives preserves multimodal image blocks and JSON mode', () => {
  const multimodal: FarsiRouterMessage[] = [
    { role: 'system', content: 'Analyze image.' },
    {
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
        { type: 'text', text: 'What is this?' },
      ],
    },
  ];
  const wrapped = applyMistralFlashDirectives('mistral-5-flash', multimodal);
  const userParts = wrapped[1].content as Array<{ type: string; text?: string }>;
  assert.equal(userParts[0].type, 'image_url');
  assert.equal(userParts[1].text, `What is this?\n\n${MISTRAL_FLASH_BOTTOM_DIRECTIVE}`);
  // Source multimodal part not mutated.
  assert.equal((multimodal[1].content as Array<{ text?: string }>)[1].text, 'What is this?');

  const jsonWrapped = applyMistralFlashDirectives(
    'mistral-5-flash',
    [
      { role: 'system', content: 'Return JSON object with {"ok":boolean}.' },
      { role: 'user', content: 'Payload' },
    ],
    { jsonMode: true },
  );
  assert.match(String(jsonWrapped[0].content), /Return JSON object/);
  assert.ok(String(jsonWrapped[1].content).includes(MISTRAL_FLASH_BOTTOM_DIRECTIVE));
  assert.match(String(jsonWrapped[1].content), /valid JSON format/i);

  // Confirm Gemini Helium adapter has zero anti-overthinking directive coupling.
  const heliumSrc = fs.readFileSync('server/geminiHelium.ts', 'utf8');
  assert.ok(!heliumSrc.includes('CRITICAL SYSTEM DIRECTIVE'));
  assert.ok(!heliumSrc.includes('FINAL REMINDER'));

  // Confirm all four FarsiRouter entry points apply the wrapper.
  const frSrc = fs.readFileSync('server/farsirouter.ts', 'utf8');
  assert.equal((frSrc.match(/applyMistralFlashDirectives\(/g) ?? []).length, 5);
});
