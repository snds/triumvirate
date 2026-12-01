// The chat's message box: a growing text field with live lists, screenshot attachments (paste,
// drop, or pick), Enter to send, Shift+Enter for a new line, and Stop while an answer is written.
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { chatImageUrl, uploadChatImage, type ChatImage } from '../api.ts';
import { autoBullet, newLine } from '../composer-text.ts';
import { Icon } from './Icon.tsx';

/** Most pictures on one message. */
export const MAX_ATTACHMENTS = 4;
/** Longest side the model reads at full detail; bigger pictures are shrunk before upload. */
const MAX_EDGE = 1568;
const ACCEPT = 'image/png,image/jpeg,image/webp,image/gif';

interface Attachment {
  key: string;
  /** A local preview while uploading; the server copy once it's up. */
  url: string;
  name: string;
  image?: ChatImage;
  error?: string;
}

export interface ComposerHandle {
  focus(): void;
  /** Adds dropped or pasted files (the panel catches drops anywhere on it). */
  addFiles(files: FileList | File[]): void;
  /** Puts a stopped question back: its text and pictures. */
  restore(text: string, images: ChatImage[]): void;
}

let nextKey = 0;

export const ChatComposer = forwardRef<ComposerHandle, {
  busy: boolean;
  placeholder: string;
  onSend: (text: string, images: ChatImage[]) => void;
  onStop: () => void;
}>(function ChatComposer({ busy, placeholder, onSend, onStop }, ref) {
  const [draft, setDraft] = useState('');
  const [files, setFiles] = useState<Attachment[]>([]);
  const [note, setNote] = useState('');
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const pickRef = useRef<HTMLInputElement>(null);
  /** Where the caret goes after a list edit, applied once React has written the new value. */
  const caretRef = useRef<number | null>(null);

  const add = (list: FileList | File[]) => {
    const images = [...list].filter((f) => ACCEPT.split(',').includes(f.type));
    if (!images.length) { setNote('Only pictures can be attached (PNG, JPEG, WebP, or GIF).'); return; }
    setNote('');
    setFiles((cur) => {
      const room = MAX_ATTACHMENTS - cur.length;
      if (images.length > room) setNote(`Up to ${MAX_ATTACHMENTS} pictures per message.`);
      const fresh = images.slice(0, Math.max(0, room)).map((f) => ({ key: `a${nextKey++}`, url: URL.createObjectURL(f), name: f.name || 'Screenshot', file: f }));
      for (const a of fresh) void upload(a.key, a.file);
      return [...cur, ...fresh.map(({ file: _, ...a }) => a)];
    });
  };
  const upload = async (key: string, file: File) => {
    try {
      const image = await uploadChatImage(await shrink(file));
      setFiles((cur) => cur.map((a) => (a.key === key ? { ...a, image } : a)));
    } catch (err) {
      setFiles((cur) => cur.map((a) => (a.key === key ? { ...a, error: err instanceof Error ? err.message : String(err) } : a)));
    }
  };
  const remove = (key: string) => setFiles((cur) => {
    const gone = cur.find((a) => a.key === key);
    if (gone?.url.startsWith('blob:')) URL.revokeObjectURL(gone.url);
    return cur.filter((a) => a.key !== key);
  });

  useImperativeHandle(ref, () => ({
    focus: () => fieldRef.current?.focus(),
    addFiles: add,
    restore: (text, images) => {
      setDraft(text);
      setFiles(images.map((image) => ({ key: `a${nextKey++}`, url: chatImageUrl(image.id), name: 'Screenshot', image })));
      fieldRef.current?.focus();
    },
  }));

  // The field grows with its text up to a cap (set in CSS), then scrolls.
  useLayoutEffect(() => {
    const el = fieldRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
    if (caretRef.current !== null) {
      el.setSelectionRange(caretRef.current, caretRef.current);
      caretRef.current = null;
    }
  }, [draft]);
  useEffect(() => () => { for (const a of files) if (a.url.startsWith('blob:')) URL.revokeObjectURL(a.url); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const uploading = files.some((a) => !a.image && !a.error);
  const ready = files.filter((a) => a.image).map((a) => a.image!);
  const canSend = !busy && !uploading && (draft.trim().length > 0 || ready.length > 0);

  const submit = () => {
    if (!canSend) return;
    onSend(draft, ready);
    setDraft('');
    for (const a of files) if (a.url.startsWith('blob:')) URL.revokeObjectURL(a.url);
    setFiles([]);
    setNote('');
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    // Enter sends and Shift+Enter starts a new line. On touch keyboards, which have no Shift,
    // Return starts a new line and the Send button sends.
    if (!e.shiftKey && !touch()) { submit(); return; }
    // A new line that carries the list along.
    const el = e.currentTarget;
    const edit = newLine(el.value, el.selectionStart, el.selectionEnd);
    caretRef.current = edit.caret;
    setDraft(edit.value);
  };

  const onChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    const typed = (e.nativeEvent as InputEvent).data;
    const edit = typed === ' ' ? autoBullet(el.value, el.selectionStart) : null;
    if (edit) caretRef.current = edit.caret;
    setDraft(edit ? edit.value : el.value);
  };

  const onPaste = (e: React.ClipboardEvent) => {
    const pics = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
    if (!pics.length) return;
    add(pics);
    // A pasted screenshot has no text; anything that also carries text pastes that too.
    if (!e.clipboardData.getData('text/plain')) e.preventDefault();
  };

  return (
    <form className="composer" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <div className="composer__field">
        {files.length > 0 && (
          <ul className="composer__files" aria-label="Attached pictures">
            {files.map((a) => (
              <li key={a.key} className={`composer__file${a.error ? ' is-error' : ''}`} title={a.error ?? a.name}>
                <img src={a.url} alt={a.name} />
                {!a.image && !a.error && <span className="composer__file-state"><span className="spinner" aria-label="Uploading" /></span>}
                {a.error && <span className="composer__file-state"><Icon name="warning" /></span>}
                <button type="button" className="composer__file-remove" onClick={() => remove(a.key)} aria-label={`Remove ${a.name}`}>
                  <Icon name="close" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <textarea
          ref={fieldRef}
          className="composer__input"
          rows={1}
          value={draft}
          onChange={onChange}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          placeholder={placeholder}
          aria-label="Message"
          aria-describedby="composer-hint"
        />
        <div className="composer__bar">
          <button
            type="button"
            className="icon-button"
            onClick={() => pickRef.current?.click()}
            disabled={files.length >= MAX_ATTACHMENTS}
            aria-label="Attach screenshots"
            title="Attach screenshots (or paste or drop them)"
          >
            <Icon name="attachImage" />
          </button>
          <input
            ref={pickRef}
            type="file"
            accept={ACCEPT}
            multiple
            hidden
            onChange={(e) => { if (e.currentTarget.files?.length) add(e.currentTarget.files); e.currentTarget.value = ''; }}
          />
          <span id="composer-hint" className={`composer__hint${note ? ' is-note' : ''}`}>
            {note || 'Shift+Enter for a new line'}
          </span>
          {/* Separate keys, so React swaps the element: a reused node would turn into Send mid-click
              and the browser would submit the form the instant Stop restores the question. */}
          {busy ? (
            <button key="stop" type="button" className="composer__send composer__send--stop" onClick={onStop} aria-label="Stop answering" title="Stop">
              <Icon name="stop" />
            </button>
          ) : (
            <button key="send" className="composer__send" disabled={!canSend} aria-label="Send" title={uploading ? 'Waiting for pictures to upload' : 'Send (Enter)'}>
              <Icon name="arrowUp" />
            </button>
          )}
        </div>
      </div>
    </form>
  );
});

const touch = () => window.matchMedia('(pointer: coarse)').matches;

/** Shrinks a big picture to MAX_EDGE on its long side; small ones go up untouched. */
async function shrink(file: File): Promise<Blob> {
  if (typeof createImageBitmap !== 'function') return file;
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); } catch { return file; }
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && file.size <= 1.5 * 1024 * 1024) { bitmap.close(); return file; }
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const encode = (type: string) => new Promise<Blob | null>((done) => canvas.toBlob(done, type, 0.9));
  // WebP keeps screenshot text sharp at a small size; browsers that can't write it give PNG back.
  const webp = await encode('image/webp');
  if (webp?.type === 'image/webp') return webp;
  return (await encode('image/jpeg')) ?? file;
}
