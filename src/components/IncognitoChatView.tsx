import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { ChatImageAttachment } from '../../shared/types';
import {
  INCOGNITO_IDLE_MINUTES,
  INCOGNITO_MODEL_LABEL,
  MAX_INCOGNITO_IMAGES,
  type IncognitoMessage,
} from '../../shared/incognito';
import { MarkdownText } from './MarkdownText';
import { SunglassesIcon } from './SunglassesIcon';
import { SttMicButton } from './SttMicButton';
import { useLiveTranscription } from '../hooks/useLiveTranscription';
import { mergeTranscript } from '../utils/stt';

interface IncognitoChatViewProps {
  messages: IncognitoMessage[];
  draft: string;
  onDraftChange: (value: string) => void;
  sending: boolean;
  error: string | null;
  resetSignal?: number;
  onSendMessage: (text: string, images?: ChatImageAttachment[]) => Promise<void>;
  onDismissError: () => void;
}

export const IncognitoChatView: React.FC<IncognitoChatViewProps> = ({
  messages,
  draft,
  onDraftChange,
  sending,
  error,
  resetSignal = 0,
  onSendMessage,
  onDismissError,
}) => {
  const [pastedImages, setPastedImages] = useState<ChatImageAttachment[]>([]);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const isNearBottomRef = useRef(true);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const sttBaseDraftRef = useRef('');
  const prevResetSignalRef = useRef(resetSignal);

  const stt = useLiveTranscription({
    onSessionStart: () => {
      sttBaseDraftRef.current = draftRef.current;
    },
    onTranscriptUpdate: (committed, interim) => {
      onDraftChange(mergeTranscript(sttBaseDraftRef.current, committed, interim, ' '));
    },
  });
  const sttStopRef = useRef(stt.stop);
  sttStopRef.current = stt.stop;

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(Math.max(el.scrollHeight, 44), 200);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = el.scrollHeight > 200 ? 'auto' : 'hidden';
  }, [draft]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || !isNearBottomRef.current) return;
    scroller.scrollTop = scroller.scrollHeight;
  }, [messages, sending]);

  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  useEffect(() => {
    if (resetSignal !== prevResetSignalRef.current) {
      prevResetSignalRef.current = resetSignal;
      sttStopRef.current();
      setPastedImages([]);
    }
  }, [resetSignal]);

  const submit = async () => {
    if (sending) return;
    if (stt.isActive) stt.stop();
    const trimmed = draft.trim();
    if (!trimmed && pastedImages.length === 0) return;
    const imagesToSend = pastedImages.length > 0 ? pastedImages : undefined;
    isNearBottomRef.current = true;
    setPastedImages([]);
    onDraftChange('');
    await onSendMessage(trimmed, imagesToSend);
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imageItems = items.filter((item) => item.type.startsWith('image/'));
    if (imageItems.length === 0) return;
    e.preventDefault();
    for (const item of imageItems) {
      const file = item.getAsFile();
      if (!file) continue;
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const commaIdx = result.indexOf(',');
        if (commaIdx < 0) return;
        const base64 = result.slice(commaIdx + 1);
        setPastedImages((prev) =>
          prev.length >= MAX_INCOGNITO_IMAGES
            ? prev
            : [...prev, { mime_type: file.type || 'image/png', data: base64 }],
        );
      };
      reader.readAsDataURL(file);
    }
  };

  return (
    <div
      className="flex h-full w-full flex-col bg-neutral-50/60 dark:bg-[#101010]"
      data-testid="incognito-chat-view"
    >
      {/* Message stream */}
      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          isNearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
        }}
        className="flex-1 min-h-0 overflow-y-auto chat-scroll px-5 md:px-8 pt-6 pb-4"
      >
        <div className="max-w-3xl mx-auto space-y-6">
          {messages.length === 0 ? (
            <div className="py-16 md:py-24 text-center space-y-3 select-none">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#171717] text-neutral-900 dark:text-neutral-100">
                <SunglassesIcon className="h-6 w-6" />
              </div>
              <h1 className="text-base font-semibold tracking-tight text-neutral-900 dark:text-neutral-100">
                Incognito chat
              </h1>
              <p className="mx-auto max-w-md text-xs leading-relaxed text-neutral-500 dark:text-neutral-400">
                Ask anything privately using {INCOGNITO_MODEL_LABEL}. Nothing from this conversation is saved, added to My State, or reinterpreted — it clears automatically after {INCOGNITO_IDLE_MINUTES} minutes of inactivity or whenever you clear it.
              </p>
            </div>
          ) : (
            messages.map((msg) => {
              const isUser = msg.role === 'user';
              return (
                <article
                  key={msg.id}
                  className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                >
                  {isUser ? (
                    <div
                      data-testid="incognito-user-message"
                      className="max-w-[85%] space-y-2 px-4 py-3 rounded-xl bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-950 text-sm leading-relaxed rtl-auto whitespace-pre-wrap"
                    >
                      {msg.images && msg.images.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {msg.images.map((img, i) => (
                            <img
                              key={i}
                              src={`data:${img.mime_type};base64,${img.data}`}
                              alt={`Attachment ${i + 1}`}
                              className="max-h-40 rounded-lg object-cover border border-black/15 dark:border-white/20"
                            />
                          ))}
                        </div>
                      )}
                      {msg.text && <span>{msg.text}</span>}
                    </div>
                  ) : (
                    <div
                      data-testid="incognito-assistant-message"
                      className="w-full space-y-2"
                    >
                      {msg.text ? (
                        <MarkdownText content={msg.text} className="prose-scale" />
                      ) : null}
                    </div>
                  )}
                </article>
              );
            })
          )}

          {sending && !messages[messages.length - 1]?.text && (
            <div className="py-2" role="status" aria-live="polite">
              <span className="quiet-breath">Working</span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-lg border border-neutral-300 dark:border-neutral-700 bg-neutral-100 dark:bg-[#1a1a1a] px-3.5 py-2 text-xs text-neutral-900 dark:text-neutral-200"
            >
              <span className="min-w-0 break-words">{error}</span>
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={onDismissError}
                className="shrink-0 p-0.5 hover:opacity-70 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Composer */}
      <div className="px-5 md:px-8 pb-5 pt-2 shrink-0">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          className="max-w-3xl mx-auto"
        >
          <div className="rounded-xl border border-neutral-300/90 dark:border-neutral-700 bg-white dark:bg-[#171717] focus-within:ring-2 focus-within:ring-neutral-400/40 dark:focus-within:ring-white/25 transition-shadow">
            {pastedImages.length > 0 && (
              <div className="flex flex-wrap gap-2 px-3 pt-3">
                {pastedImages.map((img, idx) => (
                  <div key={idx} className="relative group">
                    <img
                      src={`data:${img.mime_type};base64,${img.data}`}
                      alt={`Pasted image ${idx + 1}`}
                      className="h-14 w-14 rounded-lg object-cover border border-neutral-200 dark:border-neutral-700"
                    />
                    <button
                      type="button"
                      aria-label={`Remove image ${idx + 1}`}
                      onClick={() => setPastedImages((prev) => prev.filter((_, i) => i !== idx))}
                      className="absolute -top-1.5 -right-1.5 h-5 w-5 rounded-full bg-neutral-900 text-white dark:bg-neutral-200 dark:text-neutral-900 flex items-center justify-center shadow"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="flex items-end gap-1.5">
              <textarea
                ref={textareaRef}
                aria-label="Incognito message input"
                rows={1}
                value={draft}
                onChange={(e) => {
                  if (stt.isActive) sttBaseDraftRef.current = e.target.value;
                  onDraftChange(e.target.value);
                }}
                onPaste={handlePaste}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void submit();
                  }
                }}
                placeholder="Ask privately..."
                className="chat-scroll block box-border flex-1 min-w-0 resize-none pl-4 pr-1 py-2.5 text-sm leading-6 min-h-[44px] max-h-[200px] overflow-y-hidden bg-transparent text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 focus:outline-none rtl-auto"
              />
              <div className="flex h-[44px] shrink-0 items-center justify-center pr-2">
                <SttMicButton
                  status={stt.status}
                  onClick={stt.toggle}
                  disabled={sending}
                  label="incognito dictation"
                />
              </div>
            </div>
          </div>
          {stt.error && (
            <p role="alert" className="mt-1.5 px-1 text-[11px] text-neutral-400">
              {stt.error}
            </p>
          )}
        </form>
      </div>
    </div>
  );
};
