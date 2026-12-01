// One conversation with the agent: its turns, the answer being streamed, sending, and stopping.
import { useCallback, useRef, useState } from 'react';
import { saveChat, streamAgent, type ChatImage, type ChatTurn } from './api.ts';

/** An assistant reply while it's being made: the steps taken so far and the text written so far. */
export interface Pending {
  steps: string[];
  text: string;
}

/** What Stop hands back when nothing was written yet, so the question can go back in the composer. */
export interface Unsent { text: string; images: ChatImage[] }

export function useAgentChat(chatId: string, onStart?: () => void, onChanged?: () => void) {
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState('');
  // Read through refs so `send` keeps one identity and always sees the latest turns.
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const chatRef = useRef(chatId);
  chatRef.current = chatId;
  const onStartRef = useRef(onStart);
  onStartRef.current = onStart;
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const busyRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  /** Text streamed so far, kept outside state so Stop can read it synchronously. */
  const partialRef = useRef('');

  const send = useCallback(async (text: string, images: ChatImage[] = []): Promise<Unsent | undefined> => {
    const question = text.trim();
    if ((!question && !images.length) || busyRef.current) return;
    busyRef.current = true;
    const ask: ChatTurn = { role: 'user', content: question, ...(images.length ? { images } : {}) };
    const next: ChatTurn[] = [...turnsRef.current, ask];
    // The chat this answer belongs to; starting a new chat mid-answer stops it.
    const forChat = chatRef.current;
    setTurns(next);
    setError('');
    setPending({ steps: [], text: '' });
    partialRef.current = '';
    onStartRef.current?.();
    const abort = new AbortController();
    abortRef.current = abort;
    let final = '';
    // The agent equipped or moved something: reload the gear once the answer is done.
    let changed = false;
    // Text arrives in many tiny chunks; collect them and render at most once per frame.
    let buffered = '';
    let frame = 0;
    const flush = () => {
      frame = 0;
      const delta = buffered;
      buffered = '';
      if (delta) setPending((p) => p && { ...p, text: p.text + delta });
    };
    try {
      await streamAgent(next, (e) => {
        if (e.type === 'status') setPending((p) => p && { ...p, steps: [...p.steps, e.text] });
        else if (e.type === 'text') {
          buffered += e.delta;
          partialRef.current += e.delta;
          if (!frame) frame = requestAnimationFrame(flush);
        } else if (e.type === 'done') final = e.text;
        else if (e.type === 'changed') changed = true;
        else if (e.type === 'error') throw new Error(e.message);
      }, abort.signal);
      if (final) {
        const done: ChatTurn[] = [...next, { role: 'assistant', content: final }];
        setTurns(done);
        // Saved after every answer, so it shows up in Past chats; a failed save shouldn't interrupt.
        saveChat(forChat, done).catch(() => {});
      }
    } catch (err) {
      if (abort.signal.aborted) {
        // Stopped: keep what was written so far as the answer, marked as stopped. With nothing
        // written, the question comes back out of the log and into the composer.
        const partial = partialRef.current.trim();
        if (chatRef.current !== forChat) return;
        if (partial) {
          const done: ChatTurn[] = [...next, { role: 'assistant', content: partial, stopped: true }];
          setTurns(done);
          saveChat(forChat, done).catch(() => {});
        } else {
          setTurns(next.slice(0, -1));
          return { text: question, images };
        }
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (frame) cancelAnimationFrame(frame);
      if (abortRef.current === abort) abortRef.current = null;
      setPending(null);
      busyRef.current = false;
      if (changed) onChangedRef.current?.();
    }
  }, []);

  /** Stops the answer being written. The server cancels the model call when the request closes. */
  const stop = useCallback(() => { abortRef.current?.abort(); }, []);

  return { turns, setTurns, pending, error, setError, busy: pending !== null, send, stop };
}
