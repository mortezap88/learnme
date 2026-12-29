import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import {
  ANTI_HALLUCINATION_DIRECTIVE,
  buildTriStateSystemInstruction,
} from '../shared/learnerLogic.ts';
import type { PreAnswerDecisionPlan } from '../shared/types.ts';

function makePlan(): PreAnswerDecisionPlan {
  return {
    retrieval_mode: { value: 'strict', confidence: 0.9, probabilities: { strict: 0.9, creative: 0.1 } },
    retrieval_capacity: { value: 100, confidence: 0.9, probabilities: { '100': 0.9 } },
    thinking_level: { value: 'medium', confidence: 0.9, probabilities: { medium: 0.9 } },
    response_style: { value: 'concise', confidence: 0.9, probabilities: { concise: 0.9 } },
    response_stance: { value: 'direct_answer', confidence: 0.9, probabilities: { direct_answer: 0.9 } },
    advisory_rigor: { value: 'objective_mentor', confidence: 0.9, probabilities: { objective_mentor: 0.9 } },
    full_profile_score: 0,
    full_profile_triggered: false,
    textbook_bridge_score: 0,
    steering_preset_applied: 'auto',
    decision_latency_ms: 10,
  };
}

describe('strict anti-hallucination rule across all chat surfaces', () => {
  it('embeds explicit zero-guessing and "I don\'t know" instructions in English and Persian', () => {
    const prompt = buildTriStateSystemInstruction({
      activeModelLabel: 'Gemini Helium',
      activeTextbook: null,
      retrievedState: [],
      plan: makePlan(),
      operatingRules: '',
      targetLanguage: 'English',
    });
    assert.ok(prompt.includes(ANTI_HALLUCINATION_DIRECTIVE));
    assert.ok(prompt.includes('NEVER guess'));
    assert.ok(prompt.includes("I don't know."));
    assert.ok(prompt.includes("I truly don't know."));
    assert.ok(prompt.includes("I'm not really sure"));
    assert.ok(prompt.includes('نمی‌دونم'));
    assert.ok(prompt.includes('مطمئن نیستم'));
    // Must keep structured block rules intact
    assert.ok(prompt.includes('mnemos_questions'));
    assert.ok(prompt.includes('mnemos_plans'));
    assert.ok(prompt.includes('mnemos_notebook'));
  });

  it('applies the directive to Incognito, Past Notes Review, and Question Review without touching Mistral wrapper', () => {
    const routesSrc = fs.readFileSync('server/chatchatRoutes.ts', 'utf8');
    const incognitoStart = routesSrc.indexOf("app.post('/api/incognito/chat/stream'");
    const incognitoEnd = routesSrc.indexOf("app.post('/api/chats/messages/", incognitoStart);
    const incognitoBlock = routesSrc.slice(incognitoStart, incognitoEnd);
    assert.ok(incognitoBlock.includes('ANTI_HALLUCINATION_DIRECTIVE'));

    const geminiSrc = fs.readFileSync('server/gemini.ts', 'utf8');
    assert.ok(geminiSrc.includes('simply say you don\'t know or aren\'t sure'));

    const frSrc = fs.readFileSync('server/farsirouter.ts', 'utf8');
    assert.ok(frSrc.includes('MISTRAL_FLASH_TOP_DIRECTIVE'));
    assert.ok(!frSrc.includes('ANTI_HALLUCINATION_DIRECTIVE'));
  });
});
