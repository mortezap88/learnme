import { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeTtsSpeed, normalizeTtsVoice } from '../../shared/ttsText';
import type { TtsVoice } from '../../shared/types';
import { api } from '../api';

export type TtsPlaybackStatus = 'idle' | 'loading' | 'playing';

export interface TtsPlaybackOptions {
  voice?: TtsVoice;
  speed?: number;
}

export interface TtsPlaybackController {
  activeMessageId: string | null;
  status: TtsPlaybackStatus;
  error: string | null;
  readAloud: (messageId: string, text: string) => Promise<void>;
  stop: () => void;
  clearError: () => void;
}

/**
 * Manages single-active TTS playback across the app using /api/tts
 * (gemini-3.8-flash-lite-tts returning audio/wav).
 */
export function useTtsPlayback(options?: TtsPlaybackOptions): TtsPlaybackController {
  const normalizedVoice = normalizeTtsVoice(options?.voice);
  const normalizedSpeed = normalizeTtsSpeed(options?.speed);

  const [activeMessageId, setActiveMessageId] = useState<string | null>(null);
  const [status, setStatus] = useState<TtsPlaybackStatus>('idle');
  const [error, setError] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const blobUrlRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const requestTokenRef = useRef(0);
  const voiceRef = useRef<TtsVoice>(normalizedVoice);
  const speedRef = useRef<number>(normalizedSpeed);

  voiceRef.current = normalizedVoice;
  speedRef.current = normalizedSpeed;

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = normalizedSpeed;
      audioRef.current.preservesPitch = true;
    }
  }, [normalizedSpeed]);

  const cleanupPlayback = useCallback(() => {
    requestTokenRef.current += 1;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    if (audioRef.current) {
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
      audioRef.current = null;
    }
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    cleanupPlayback();
    setActiveMessageId(null);
    setStatus('idle');
  }, [cleanupPlayback]);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const readAloud = useCallback(
    async (messageId: string, text: string) => {
      cleanupPlayback();
      const token = requestTokenRef.current;
      const trimmed = text.trim();
      if (!trimmed) {
        setActiveMessageId(null);
        setStatus('idle');
        setError('There is no readable text in this message.');
        return;
      }

      const controller = new AbortController();
      abortRef.current = controller;
      setError(null);
      setActiveMessageId(messageId);
      setStatus('loading');

      try {
        const wavBlob = await api.synthesizeSpeech(trimmed, {
          voice: voiceRef.current,
          signal: controller.signal,
        });
        if (requestTokenRef.current !== token) return;
        abortRef.current = null;

        const url = URL.createObjectURL(wavBlob);
        blobUrlRef.current = url;
        const audio = new Audio(url);
        audio.preservesPitch = true;
        audio.playbackRate = speedRef.current;
        audioRef.current = audio;

        audio.onended = () => {
          if (requestTokenRef.current !== token) return;
          cleanupPlayback();
          setActiveMessageId(null);
          setStatus('idle');
        };
        audio.onerror = () => {
          if (requestTokenRef.current !== token) return;
          cleanupPlayback();
          setActiveMessageId(null);
          setStatus('idle');
          setError('Could not play the generated audio.');
        };

        await audio.play();
        if (requestTokenRef.current !== token) return;
        setStatus('playing');
      } catch (err: unknown) {
        if (controller.signal.aborted || requestTokenRef.current !== token) return;
        cleanupPlayback();
        setActiveMessageId(null);
        setStatus('idle');
        setError(err instanceof Error ? err.message : 'Failed to read message aloud.');
      }
    },
    [cleanupPlayback],
  );

  useEffect(() => {
    return () => {
      cleanupPlayback();
    };
  }, [cleanupPlayback]);

  return {
    activeMessageId,
    status,
    error,
    readAloud,
    stop,
    clearError,
  };
}
