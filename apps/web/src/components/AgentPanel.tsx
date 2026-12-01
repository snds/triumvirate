import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AppraisedItem } from '@triumvirate/core/browser';
import { archiveChat, chatImageUrl, deleteChat, getChat, listChats, newChatId, type ChatImage, type ChatSummary, type ChatTurn } from '../api.ts';
import { useAgentChat, type Pending } from '../chat-session.ts';
import { toMarkdown, userBlocks } from '../composer-text.ts';
import { ChatComposer, type ComposerHandle } from './ChatComposer.tsx';
import { usePref } from '../prefs.ts';
import { timeAgo } from '../inventory.ts';
import { Mark } from './Mark.tsx';
import { Icon } from './Icon.tsx';
import { ChatMarkdown } from './ChatMarkdown.tsx';
import { ResizeHandle } from './ResizeHandle.tsx';

const STARTERS = [
  'What should I dismantle first?',
  'Which of my weapons are god rolls?',
  'Build me a Void Warlock setup from what I own.',
];

/** Starter questions about one item, for chats opened from its dialog. */
function itemStarters(item: AppraisedItem) {
  return [
    `Is my ${item.name}${item.power ? ` (${item.power})` : ''} worth keeping, and what would I use it for?`,
    ...(item.itemType === 3
      ? [`What's the god roll for ${item.name}, and how close is mine?`, `What pairs well with ${item.name} in a build?`]
      : [`Which builds is this ${item.name} best for?`]),
  ];
}

/** What the chat button shows while the chat is hidden. */
export interface ChatStatus {
  /** A conversation is going (it has messages). */
  active: boolean;
  /** An answer is being written. */
  busy: boolean;
  /** Answers that arrived while the chat was hidden. */
  unread: number;
}

// The floating chat. Stays mounted while hidden so the conversation survives toggling.
export function AgentPanel({ enabled, open, about, onClose, onStatus, width, onWidth, onConnect, onGearChanged }: {
  enabled: boolean; open: boolean; width: number; onWidth: (w: number) => void;
  /** The agent moved, equipped, or changed gear; the app reloads the inventory. */
  onGearChanged?: () => void;
  /** Opens Settings at Agents, where Claude or an API key can be connected. */
  onConnect?: () => void;
  onClose: () => void;
  onStatus: (s: ChatStatus) => void;
  /** An item to talk about (from "Ask about this item"); `id` changes on each ask. */
  about?: { id: number; item: AppraisedItem };
}) {
  // The item this conversation is about, if it was started from an item dialog.
  const [subject, setSubject] = useState<AppraisedItem | null>(null);
  const composer = useRef<ComposerHandle>(null);
  // The open conversation, remembered so a reload picks up where you left off.
  const [chatId, setChatId] = usePref<string>('chatId', newChatId());
  const { turns, setTurns, pending, error, setError, busy, send: sendTurn, stop } = useAgentChat(chatId, () => { follow.current = true; }, onGearChanged);
  const [history, setHistory] = useState<ChatSummary[] | null>(null);
  /** Past chats shows the recent list or the archive. */
  const [showArchived, setShowArchived] = useState(false);
  /** How many saved (unarchived) chats there are, for the badge on Past chats. */
  const [chatCount, setChatCount] = useState(0);
  const [dropping, setDropping] = useState(false);
  const restored = useRef(false);
  /** Set when turns come back from a saved chat, so its old answers don't count as new. */
  const restoring = useRef(false);
  useEffect(() => {
    if (restored.current || !enabled) return;
    restored.current = true;
    getChat(chatId).then((c) => { restoring.current = true; setTurns((t) => (t.length ? t : c.turns)); }).catch(() => { /* not saved yet */ });
  }, [chatId, enabled]);

  // A new chat mid-answer stops the answer first; what was written so far is kept in the old chat.
  const startNew = () => { stop(); setTurns([]); setError(''); setChatId(newChatId()); setHistory(null); setSubject(null); composer.current?.focus(); };
  const countFrom = (list: ChatSummary[]) => setChatCount(list.filter((c) => !c.archived).length);
  const openHistory = async () => {
    setError('');
    try { const list = await listChats(); countFrom(list); setHistory(list); } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };
  // The badge count: read when the chat turns on and again after each answer is saved.
  useEffect(() => {
    if (!enabled || busy) return;
    const t = setTimeout(() => { listChats().then(countFrom).catch(() => {}); }, turns.length ? 800 : 0);
    return () => clearTimeout(t);
  }, [enabled, busy, turns.length]);
  const setArchived = async (id: string, archived: boolean) => {
    try {
      await archiveChat(id, archived);
      setHistory((h) => {
        const next = h && h.map((c) => (c.id === id ? { ...c, archived: archived || undefined } : c));
        if (next) countFrom(next);
        return next;
      });
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };
  const openChat = async (id: string) => {
    try {
      const c = await getChat(id);
      setTurns(c.turns);
      setChatId(id);
      setSubject(null);
      setHistory(null);
      setError('');
      follow.current = true;
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };
  const removeChat = async (id: string) => {
    await deleteChat(id);
    setHistory((h) => {
      const next = h && h.filter((c) => c.id !== id);
      if (next) countFrom(next);
      return next;
    });
    if (id === chatId) { setTurns([]); setChatId(newChatId()); }
  };
  const logRef = useRef<HTMLDivElement>(null);
  // Follow new output only while the reader is at the bottom; scrolling up or selecting text stops it.
  const follow = useRef(true);

  const onLogScroll = () => {
    const el = logRef.current;
    if (el) follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  };

  // Instant (not smooth) scroll after layout. A smooth scroll restarted on every streamed chunk,
  // fighting an active text selection, is what froze the page.
  useLayoutEffect(() => {
    const el = logRef.current;
    if (!el || !follow.current || selectionInside(el)) return;
    el.scrollTop = el.scrollHeight;
  }, [turns, pending]);

  const send = async (text: string, images: ChatImage[] = []) => {
    const q = toMarkdown(text.trim());
    if ((!q && !images.length) || busy) return;
    // The agent finds gear by name, so a question about the subject item that doesn't name it gets it added.
    const named = !subject || !q || q.toLowerCase().includes(subject.name.toLowerCase());
    const unsent = await sendTurn(named ? q : `About my ${subject.name}${subject.power ? ` (${subject.power})` : ''}: ${q}`, images);
    // Stopped before any answer: the question goes back in the box to edit and resend.
    if (unsent) composer.current?.restore(text, unsent.images);
  };

  // "Ask about this item": start a fresh chat about it (unless this one is already about it, still empty).
  const lastAbout = useRef(0);
  useEffect(() => {
    if (!about || about.id === lastAbout.current) return;
    lastAbout.current = about.id;
    if (turns.length > 0 || subject?.instanceId !== about.item.instanceId) {
      setTurns([]); setError(''); setChatId(newChatId());
    }
    setHistory(null);
    setSubject(about.item);
  });
  // Count answers that land while hidden; opening the chat clears the count.
  const [unread, setUnread] = useState(0);
  const seen = useRef(0);
  useEffect(() => {
    const answers = turns.filter((t) => t.role === 'assistant').length;
    // Work out the new count now: the updater runs later, after `seen` has moved on.
    const fresh = restoring.current ? 0 : answers - seen.current;
    restoring.current = false;
    seen.current = answers;
    if (open) setUnread(0);
    else if (fresh > 0) setUnread((u) => u + fresh);
  }, [turns, open]);
  useEffect(() => { onStatus({ active: turns.length > 0, busy, unread }); }, [turns.length, busy, unread, onStatus]);

  // Opening the chat puts the cursor in the message box.
  useEffect(() => { if (open && enabled) composer.current?.focus(); }, [open, enabled, about?.id]);

  // Screenshots dropped anywhere on the panel attach to the message. Only file drags count, so
  // dragging gear around the app (pointer-based, not HTML drag and drop) never lights this up.
  const hasFiles = (e: React.DragEvent) => enabled && !history && e.dataTransfer.types.includes('Files');
  const dropProps = {
    onDragEnter: (e: React.DragEvent) => { if (hasFiles(e)) { e.preventDefault(); setDropping(true); } },
    onDragOver: (e: React.DragEvent) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } },
    onDragLeave: (e: React.DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false); },
    onDrop: (e: React.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDropping(false);
      composer.current?.addFiles(e.dataTransfer.files);
      composer.current?.focus();
    },
  };
  const shown = history?.filter((c) => !!c.archived === showArchived) ?? [];
  const archivedCount = history?.filter((c) => c.archived).length ?? 0;

  return (
    <aside
      className="agent"
      aria-label="Ask Triumvirate"
      hidden={!open}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}
      {...dropProps}
    >
      {dropping && (
        <div className="agent__drop" aria-hidden="true">
          <Icon name="attachImage" />
          <span>Drop screenshots to attach</span>
        </div>
      )}
      <ResizeHandle width={width} onWidth={onWidth} />
      <header className="agent__header">
        {history ? (
          <button className="icon-button agent__back" onClick={() => setHistory(null)} aria-label="Back to chat" title="Back to chat">
            <Icon name="back" />
          </button>
        ) : null}
        <strong className="agent__title">{history ? (showArchived ? 'Archived chats' : 'Past chats') : 'Ask Triumvirate'}</strong>
        {subject && !history && (
          <span className="chip agent__subject" title={`This chat is about your ${subject.name}`}>
            {subject.icon && <img src={subject.icon} alt="" />}
            {subject.name}
          </span>
        )}
        {/* The top bar's chat button is the only open/close control; these manage conversations. */}
        <span className="agent__tools">
          <button
            className={`icon-button${history ? ' is-selected' : ''}`}
            onClick={() => (history ? setHistory(null) : (setShowArchived(false), void openHistory()))}
            disabled={!enabled}
            aria-pressed={!!history}
            aria-label={chatCount ? `Past chats (${chatCount})` : 'Past chats'}
            title="Past chats"
          >
            <Icon name="history" />
            {chatCount > 0 && !history && <span className="agent__count count-badge count-badge--neutral">{chatCount > 99 ? '99+' : chatCount}</span>}
          </button>
          <button
            className="icon-button"
            onClick={startNew}
            disabled={turns.length === 0 && !busy && !history}
            aria-label="New chat"
            title={busy ? 'New chat (stops this answer)' : 'New chat'}
          >
            <Icon name="newChat" />
          </button>
          <button className="icon-button" onClick={onClose} aria-label="Hide chat" title="Hide chat (Esc)">
            <Icon name="chevronDown" />
          </button>
        </span>
      </header>
      {/* Screen readers hear a short status, not every streamed word of the whole log. */}
      <p className="visually-hidden" role="status">
        {pending ? (pending.text ? 'Writing the answer' : pending.steps.at(-1) ?? 'Thinking') : ''}
      </p>
      {history && (
        <div className="agent__history">
          {shown.length === 0 && (
            <p className="muted agent__empty">
              {showArchived ? 'No archived chats.' : 'No saved chats yet. Each chat is saved after every answer.'}
            </p>
          )}
          <ul className="chat-list">
            {shown.map((c) => (
              <li key={c.id} className={`chat-list__item${c.id === chatId ? ' is-current' : ''}`}>
                <button className="chat-list__open" onClick={() => void openChat(c.id)}>
                  <span className="chat-list__title">{c.title}</span>
                  <span className="chat-list__meta">{timeAgo(c.updatedAt)} · {Math.ceil(c.turnCount / 2)} {c.turnCount > 2 ? 'questions' : 'question'}</span>
                </button>
                <button
                  className="icon-button"
                  onClick={() => void setArchived(c.id, !c.archived)}
                  aria-label={`${c.archived ? 'Unarchive' : 'Archive'} "${c.title}"`}
                  title={c.archived ? 'Unarchive' : 'Archive'}
                >
                  <Icon name={c.archived ? 'unarchive' : 'archive'} />
                </button>
                <button className="icon-button" onClick={() => void removeChat(c.id)} aria-label={`Delete "${c.title}"`} title="Delete">
                  <Icon name="delete" />
                </button>
              </li>
            ))}
          </ul>
          {(showArchived || archivedCount > 0) && (
            <button className="button button--quiet agent__archive-toggle" onClick={() => setShowArchived((a) => !a)}>
              <Icon name={showArchived ? 'back' : 'archive'} />
              {showArchived ? 'Back to recent chats' : `Archived (${archivedCount})`}
            </button>
          )}
        </div>
      )}
      <div className="agent__log" ref={logRef} onScroll={onLogScroll} hidden={!!history}>
        {!enabled && (
          <div className="agent__off">
            <Mark className="agent__off-mark" />
            <strong>Chat is off on this server</strong>
            <p className="muted">Ask about rolls, builds, and what to clean up. Connect Claude with your own Claude account, or add an API key to this server.</p>
            {onConnect && <button className="button button--primary" onClick={onConnect}>Connect an agent</button>}
          </div>
        )}
        {enabled && turns.length === 0 && !busy && (
          <div className="agent__starters">
            <p className="muted">{subject ? `Ask anything about your ${subject.name}.` : 'Ask about your gear. Answers only use items you own.'}</p>
            {(subject ? itemStarters(subject) : STARTERS).map((s) => (
              <button key={s} className="button" onClick={() => void send(s)}>{s}</button>
            ))}
          </div>
        )}
        {turns.map((t, n) =>
          t.role === 'user'
            ? <UserBubble key={n} turn={t} />
            : (
              <div key={n} className="reply">
                <ChatMarkdown text={t.content} />
                {t.stopped && <p className="reply__stopped"><Icon name="stop" />Stopped</p>}
              </div>
            ),
        )}
        {pending && <Working pending={pending} />}
        {error && <p className="error">{error}</p>}
      </div>
      {enabled && (
        <ChatComposer
          ref={composer}
          busy={busy}
          onSend={(text, images) => void send(text, images)}
          onStop={stop}
          placeholder={subject ? `Ask about ${subject.name}…` : 'Ask about your vault…'}
        />
      )}
    </aside>
  );
}

/** Your message: its pictures, then the text with any lists shown as lists. */
function UserBubble({ turn }: { turn: ChatTurn }) {
  return (
    <div className="bubble bubble--user">
      {turn.images && turn.images.length > 0 && (
        <div className="bubble__images">
          {turn.images.map((img) => (
            <a key={img.id} href={chatImageUrl(img.id)} target="_blank" rel="noreferrer" title="Open full size">
              <img src={chatImageUrl(img.id)} alt="Attached screenshot" loading="lazy" />
            </a>
          ))}
        </div>
      )}
      {userBlocks(turn.content).map((b, n) =>
        b.type === 'p' ? <p key={n}>{b.text}</p>
          : b.type === 'ul' ? <ul key={n}>{b.items.map((it, i) => <li key={i}>{it}</li>)}</ul>
            : <ol key={n} start={b.start}>{b.items.map((it, i) => <li key={i}>{it}</li>)}</ol>,
      )}
    </div>
  );
}

/** The in-progress state: each step as it happens, then the answer as it streams in. */
export function Working({ pending }: { pending: Pending }) {
  const writing = pending.text.length > 0;
  return (
    <div className="reply reply--pending">
      <ol className="steps">
        {pending.steps.map((s, n) => {
          const current = !writing && n === pending.steps.length - 1;
          return (
            <li key={n} className={`step${current ? ' is-current' : ''}`}>
              {current ? <span className="spinner" /> : <Icon name="check" className="step__done" />}
              {s}
            </li>
          );
        })}
        {pending.steps.length === 0 && !writing && (
          <li className="step is-current"><span className="spinner" />Thinking</li>
        )}
      </ol>
      {writing && <ChatMarkdown text={pending.text} />}
    </div>
  );
}

/** True when the reader has text selected inside `el`, so new output shouldn't move it. */
export function selectionInside(el: HTMLElement) {
  const sel = document.getSelection();
  return !!sel && !sel.isCollapsed && sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).commonAncestorContainer);
}
