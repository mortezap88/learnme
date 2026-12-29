import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import {
  DEFAULT_TTS_VOICE,
  MAX_TTS_CHARS,
  normalizeTtsVoice,
  prepareTextForTts,
  resolveTtsLanguage,
} from '../shared/ttsText.ts';

export const TTS_MODEL = 'gemini-3.8-flash-lite-tts';
export const TTS_DEFAULT_VOICE = DEFAULT_TTS_VOICE;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function readGeminiApiKey(): string | undefined {
  const envKey = process.env.GEMINI_API_KEY?.trim();
  if (envKey && envKey !== 'MY_GEMINI_API_KEY') {
    return envKey;
  }
  const keyFilePath = path.resolve(__dirname, '..', 'gemini.key');
  try {
    if (fs.existsSync(keyFilePath)) {
      const fileKey = fs.readFileSync(keyFilePath, 'utf8').trim();
      if (fileKey && !fileKey.startsWith('#')) {
        return fileKey;
      }
    }
  } catch {
    // Ignore unreadable local key file.
  }
  return undefined;
}

// Dedicated module-scope v1beta client for Gemini 3.8 TTS (SDK 3.0+ defaults to v1).
let cachedAudioAi: GoogleGenAI | null = null;
let cachedKey: string | null = null;

function getAudioAiClient(): GoogleGenAI {
  const apiKey = readGeminiApiKey();
  if (!apiKey) {
    throw new TtsServiceError('GEMINI_API_KEY is not configured in environment secrets.', 500);
  }
  if (!cachedAudioAi || cachedKey !== apiKey) {
    cachedAudioAi = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedKey = apiKey;
  }
  return cachedAudioAi;
}

export class TtsServiceError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'TtsServiceError';
    this.status = status;
  }
}

export function formatTtsError(err: unknown): { status: number; message: string } {
  if (err instanceof TtsServiceError) {
    return { status: err.status, message: err.message };
  }
  const raw =
    err instanceof Error
      ? err.message
      : err && typeof err === 'object' && 'message' in err && typeof (err as { message?: unknown }).message === 'string'
        ? (err as { message: string }).message
        : String(err);

  if (/API_KEY_INVALID|invalid.*api key|\b401\b/i.test(raw)) {
    return { status: 401, message: 'Gemini API key is invalid or missing.' };
  }
  if (/PERMISSION_DENIED|\b403\b/i.test(raw)) {
    return { status: 403, message: 'Permission denied by the Gemini TTS service.' };
  }
  if (/RESOURCE_EXHAUSTED|quota|\b429\b/i.test(raw)) {
    return { status: 429, message: 'Speech rate limit reached. Wait a moment and try again.' };
  }
  if (/NOT_FOUND|\b404\b/i.test(raw)) {
    return { status: 404, message: `TTS model "${TTS_MODEL}" is unavailable.` };
  }
  return { status: 502, message: raw || 'Failed to synthesize speech.' };
}

/**
 * Synthesizes an AI message into a complete WAV audio buffer (audio/wav, 24kHz, mono, 16-bit)
 * using gemini-3.8-flash-lite-tts on the v1beta Interactions API.
 */
export async function synthesizeSpeechWav(
  rawText: string,
  options?: { signal?: AbortSignal; voice?: unknown },
): Promise<{ wavBuffer: Buffer; mimeType: string; textUsed: string }> {
  const speakable = prepareTextForTts(rawText, MAX_TTS_CHARS);
  if (!speakable) {
    throw new TtsServiceError('There is no readable text in this message.', 400);
  }

  const audioAi = getAudioAiClient();
  const language = resolveTtsLanguage(speakable);
  const voice = normalizeTtsVoice(options?.voice);

  const speechConfig: Array<{ voice: string; language?: string }> = [
    language ? { voice, language } : { voice },
  ];

  const interaction = await audioAi.interactions.create(
    {
      model: TTS_MODEL,
      input: [
        {
          type: 'text',
          text: speakable,
          annotations: [
            {
              type: 'speech_metadata',
              style: 'Clear, natural, calm reading voice',
            },
          ],
        },
      ],
      response_format: { type: 'audio' },
      generation_config: {
        speech_config: speechConfig,
      },
      store: false,
    },
    options?.signal ? { signal: options.signal } : undefined,
  );

  const audio = interaction.output_audio;
  if (!audio?.data) {
    throw new TtsServiceError('TTS model returned no audio data.', 502);
  }

  return {
    wavBuffer: Buffer.from(audio.data, 'base64'),
    mimeType: 'audio/wav',
    textUsed: speakable,
  };
}
