import { GoogleGenAI, type Interactions } from '@google/genai';
import type { ChatMessage, TraceTokenUsage } from '../shared/types.ts';

export const GEMINI_HELIUM_MODEL_ID = 'gemini-helium';
const REQUEST_TIMEOUT_MS = 90_000;

export function hasGeminiApiKey(): boolean {
  const key = process.env.GEMINI_API_KEY?.trim();
  return Boolean(key && key !== 'MY_GEMINI_API_KEY');
}

function requireGeminiApiKey(): string {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key || key === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured in Settings > Secrets.');
  }
  return key;
}

let _heliumClient: GoogleGenAI | null = null;
let _heliumClientKey = '';

function getHeliumClient(): GoogleGenAI {
  const apiKey = requireGeminiApiKey();
  if (!_heliumClient || _heliumClientKey !== apiKey) {
    _heliumClientKey = apiKey;
    _heliumClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return _heliumClient;
}

function mapUsage(usage: unknown): TraceTokenUsage | undefined {
  if (!usage || typeof usage !== 'object') return undefined;
  const u = usage as Record<string, unknown>;
  const out: TraceTokenUsage = {};
  if (typeof u.total_input_tokens === 'number') out.input_tokens = u.total_input_tokens;
  if (typeof u.total_output_tokens === 'number') out.output_tokens = u.total_output_tokens;
  if (typeof u.total_thought_tokens === 'number') out.thought_tokens = u.total_thought_tokens;
  if (typeof u.total_tokens === 'number') out.total_tokens = u.total_tokens;
  if (typeof u.total_cached_tokens === 'number') out.cached_tokens = u.total_cached_tokens;
  if (typeof u.total_tool_use_tokens === 'number') out.tool_use_tokens = u.total_tool_use_tokens;
  return Object.keys(out).length > 0 ? out : undefined;
}

function extractThoughtSummary(steps: unknown): string {
  if (!Array.isArray(steps)) return '';
  const parts: string[] = [];
  for (const step of steps) {
    if (!step || typeof step !== 'object') continue;
    const typed = step as { type?: string; summary?: unknown };
    if (typed.type === 'thought' && Array.isArray(typed.summary)) {
      const chunk = typed.summary
        .filter(
          (c): c is { type: string; text: string } =>
            Boolean(
              c &&
                typeof c === 'object' &&
                (c as { type?: string }).type === 'text' &&
                typeof (c as { text?: unknown }).text === 'string',
            ),
        )
        .map((c) => c.text)
        .join('');
      if (chunk.trim()) parts.push(chunk.trim());
    }
  }
  return parts.join('\n\n').slice(0, 6000);
}

function extractModelOutputText(steps: unknown): string {
  if (!Array.isArray(steps)) return '';
  const parts: string[] = [];
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i] as { type?: string; content?: unknown } | null;
    if (!step || typeof step !== 'object') continue;
    if (step.type !== 'model_output') {
      if (parts.length > 0) break;
      continue;
    }
    if (Array.isArray(step.content)) {
      const chunk = step.content
        .filter(
          (c): c is { type: string; text: string } =>
            Boolean(
              c &&
                typeof c === 'object' &&
                (c as { type?: string }).type === 'text' &&
                typeof (c as { text?: unknown }).text === 'string',
            ),
        )
        .map((c) => c.text)
        .join('');
      if (chunk) parts.unshift(chunk);
    }
  }
  return parts.join('');
}

type HeliumTurnStep =
  | { type: 'user_input'; content: Array<Interactions.Content> }
  | { type: 'model_output'; content: Array<{ type: 'text'; text: string }> };

function buildInput(
  activeChat: ChatMessage[],
): string | Array<Interactions.Content> | Array<HeliumTurnStep> {
  const recent = activeChat.slice(-18);
  if (recent.length === 0) return '';

  if (recent.length === 1 && recent[0].role === 'user') {
    const msg = recent[0];
    const text = msg.text?.trim() || '';
    if (msg.images && msg.images.length > 0) {
      const blocks: Array<Interactions.Content> = msg.images.map((img) => ({
        type: 'image',
        mime_type: img.mime_type,
        data: img.data,
      }));
      blocks.push({
        type: 'text',
        text: text || 'Describe or analyze the attached image(s).',
      });
      return blocks;
    }
    return text;
  }

  const turns: Array<HeliumTurnStep> = [];
  for (let idx = 0; idx < recent.length; idx += 1) {
    const msg = recent[idx];
    const isLatestUser = msg.role === 'user' && idx === recent.length - 1;
    const text = msg.text?.trim() || '';

    if (msg.role === 'assistant') {
      turns.push({
        type: 'model_output',
        content: [{ type: 'text', text: text || '(empty)' }],
      });
      continue;
    }

    const content: Array<Interactions.Content> = [];
    if (isLatestUser && msg.images && msg.images.length > 0) {
      for (const img of msg.images) {
        content.push({
          type: 'image',
          mime_type: img.mime_type,
          data: img.data,
        });
      }
      content.push({
        type: 'text',
        text: text || 'Describe or analyze the attached image(s).',
      });
    } else {
      content.push({
        type: 'text',
        text: text || (msg.images?.length ? '[attached image]' : ''),
      });
    }
    turns.push({
      type: 'user_input',
      content,
    });
  }
  return turns;
}

function buildAbortSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export async function callGeminiHeliumChat(params: {
  systemInstruction: string;
  activeChat: ChatMessage[];
}): Promise<{
  replyText: string;
  thinkingSummary: string;
  tokenUsage?: TraceTokenUsage;
  generationLatencyMs: number;
}> {
  const ai = getHeliumClient();
  const start = Date.now();
  const interaction = await ai.interactions.create(
    {
      model: GEMINI_HELIUM_MODEL_ID,
      system_instruction: params.systemInstruction,
      input: buildInput(params.activeChat) as Interactions.CreateModelInteractionParamsNonStreaming['input'],
      store: false,
    },
    { signal: buildAbortSignal() },
  );

  const replyText = (interaction.output_text ?? '').trim();
  if (!replyText) {
    throw new Error('Empty response returned from Gemini Helium.');
  }

  return {
    replyText,
    thinkingSummary: extractThoughtSummary(interaction.steps),
    tokenUsage: mapUsage(interaction.usage),
    generationLatencyMs: Date.now() - start,
  };
}

export async function callGeminiHeliumChatStream(
  params: {
    systemInstruction: string;
    activeChat: ChatMessage[];
  },
  callbacks: {
    onDelta: (text: string) => void;
    onReasoningDelta?: (text: string) => void;
  },
): Promise<{
  replyText: string;
  thinkingSummary: string;
  tokenUsage?: TraceTokenUsage;
  generationLatencyMs: number;
}> {
  const ai = getHeliumClient();
  const start = Date.now();
  const stream = await ai.interactions.create(
    {
      model: GEMINI_HELIUM_MODEL_ID,
      system_instruction: params.systemInstruction,
      input: buildInput(params.activeChat) as Interactions.CreateModelInteractionParamsStreaming['input'],
      stream: true,
      store: false,
    },
    { signal: buildAbortSignal() },
  );

  let replyText = '';
  let thinkingSummary = '';
  let usage: unknown = undefined;

  for await (const event of stream) {
    if (event.event_type === 'step.delta') {
      if (event.delta.type === 'text' && event.delta.text) {
        replyText += event.delta.text;
        callbacks.onDelta(event.delta.text);
      } else if (
        event.delta.type === 'thought_summary' &&
        'content' in event.delta &&
        event.delta.content &&
        typeof event.delta.content === 'object' &&
        (event.delta.content as { type?: string }).type === 'text' &&
        typeof (event.delta.content as { text?: unknown }).text === 'string'
      ) {
        const thoughtChunk = (event.delta.content as { text: string }).text;
        thinkingSummary += thoughtChunk;
        callbacks.onReasoningDelta?.(thoughtChunk);
      }
    } else if (event.event_type === 'interaction.completed') {
      usage = event.interaction.usage;
      if (!thinkingSummary.trim()) {
        thinkingSummary = extractThoughtSummary(event.interaction.steps);
      }
      if (!replyText.trim()) {
        const fallbackText = extractModelOutputText(event.interaction.steps);
        if (fallbackText) {
          replyText = fallbackText;
          callbacks.onDelta(replyText);
        }
      }
    }
  }

  const trimmed = replyText.trim();
  if (!trimmed) {
    throw new Error('Empty response returned from Gemini Helium.');
  }

  return {
    replyText: trimmed,
    thinkingSummary: thinkingSummary.trim().slice(0, 6000),
    tokenUsage: mapUsage(usage),
    generationLatencyMs: Date.now() - start,
  };
}

export async function callGeminiHeliumText(params: {
  systemInstruction: string;
  userPrompt: string;
  jsonMode?: boolean;
  signal?: AbortSignal;
}): Promise<{
  text: string;
  thinkingSummary: string;
  tokenUsage?: TraceTokenUsage;
  generationLatencyMs: number;
}> {
  const ai = getHeliumClient();
  const start = Date.now();
  const interaction = await ai.interactions.create(
    {
      model: GEMINI_HELIUM_MODEL_ID,
      system_instruction: params.systemInstruction,
      input: params.userPrompt,
      ...(params.jsonMode
        ? {
            response_format: {
              type: 'text' as const,
              mime_type: 'application/json' as const,
            },
          }
        : {}),
      store: false,
    },
    { signal: buildAbortSignal(params.signal) },
  );

  const text = (interaction.output_text ?? '').trim();
  if (!text) {
    throw new Error('Empty response returned from Gemini Helium.');
  }

  return {
    text,
    thinkingSummary: extractThoughtSummary(interaction.steps),
    tokenUsage: mapUsage(interaction.usage),
    generationLatencyMs: Date.now() - start,
  };
}

export async function callGeminiHeliumTextStream(
  params: {
    systemInstruction: string;
    userPrompt: string;
    signal?: AbortSignal;
  },
  callbacks: {
    onDelta: (text: string) => void;
  },
): Promise<{
  text: string;
  thinkingSummary: string;
  tokenUsage?: TraceTokenUsage;
  generationLatencyMs: number;
}> {
  const ai = getHeliumClient();
  const start = Date.now();
  const stream = await ai.interactions.create(
    {
      model: GEMINI_HELIUM_MODEL_ID,
      system_instruction: params.systemInstruction,
      input: params.userPrompt,
      stream: true,
      store: false,
    },
    { signal: buildAbortSignal(params.signal) },
  );

  let text = '';
  let thinkingSummary = '';
  let usage: unknown = undefined;

  for await (const event of stream) {
    if (params.signal?.aborted) {
      throw new Error('aborted');
    }
    if (event.event_type === 'step.delta') {
      if (event.delta.type === 'text' && event.delta.text) {
        text += event.delta.text;
        callbacks.onDelta(event.delta.text);
      }
    } else if (event.event_type === 'interaction.completed') {
      usage = event.interaction.usage;
      if (!thinkingSummary.trim()) {
        thinkingSummary = extractThoughtSummary(event.interaction.steps);
      }
      if (!text.trim()) {
        const fallbackText = extractModelOutputText(event.interaction.steps);
        if (fallbackText) {
          text = fallbackText;
          callbacks.onDelta(text);
        }
      }
    }
  }

  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error('Empty response returned from Gemini Helium.');
  }

  return {
    text: trimmed,
    thinkingSummary: thinkingSummary.trim().slice(0, 6000),
    tokenUsage: mapUsage(usage),
    generationLatencyMs: Date.now() - start,
  };
}
