// Saved chat conversations: one JSON file each under .data/chats, newest kept, oldest pruned.
// Images attached to messages live beside them in .data/chat-images, referenced from turns by id.
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChatImage, ChatTurn } from './agent.ts';

/** Recent chats kept; older ones are pruned. Archived chats are never pruned. */
const KEEP = 200;
/** Ids are made by the web app; keep them to a safe file-name alphabet. */
const ID = /^[a-z0-9-]{6,64}$/;

export interface SavedChat {
  id: string;
  title: string;
  updatedAt: string;
  /** Moved out of the recent list by the player; kept until they delete it. */
  archived?: boolean;
  turns: ChatTurn[];
}
export type ChatSummary = Omit<SavedChat, 'turns'> & { turnCount: number };

export const validChatId = (id: string) => ID.test(id);

/** Biggest attachment accepted. The web app shrinks screenshots well under this before upload. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_ID = /^img-[a-z0-9]{6,40}$/;
/** Unsent uploads (attached, then removed or abandoned) are dropped after a day. */
const ORPHAN_MS = 24 * 3600 * 1000;
const EXT: Record<ChatImage['mediaType'], string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

/** The image type from the file's first bytes; the browser's Content-Type isn't trusted. */
export function sniffImage(b: Uint8Array): ChatImage['mediaType'] | undefined {
  const at = (i: number, ...bytes: number[]) => bytes.every((x, n) => b[i + n] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  return undefined;
}

const imagesOf = (turns: ChatTurn[]) => turns.flatMap((t) => t.images ?? []).map((i) => i.id);

/** A short title from the first question. */
export function chatTitle(turns: ChatTurn[]): string {
  const first = turns.find((t) => t.role === 'user')?.content.replace(/\s+/g, ' ').trim() ?? 'New chat';
  return first.length > 70 ? `${first.slice(0, 67).trimEnd()}…` : first;
}

export function createChatStore(dataDir: string) {
  const dir = join(dataDir, 'chats');
  const file = (id: string) => join(dir, `${id}.json`);
  const imageDir = join(dataDir, 'chat-images');
  const imageFile = (img: ChatImage) => join(imageDir, `${img.id}.${EXT[img.mediaType]}`);
  const removeImages = (ids: string[]) => Promise.all(ids.filter((i) => IMAGE_ID.test(i)).map(async (id) => {
    for (const ext of Object.values(EXT)) await rm(join(imageDir, `${id}.${ext}`), { force: true });
  }));
  const readAll = async (): Promise<SavedChat[]> => {
    let names: string[];
    try { names = (await readdir(dir)).filter((f) => f.endsWith('.json')); } catch { return []; }
    const chats = await Promise.all(names.map(async (n) => {
      try { return JSON.parse(await readFile(join(dir, n), 'utf8')) as SavedChat; } catch { return undefined; }
    }));
    return chats.filter((c): c is SavedChat => !!c).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  };
  return {
    async list(): Promise<ChatSummary[]> {
      return (await readAll()).map(({ turns, ...rest }) => ({ ...rest, turnCount: turns.length }));
    },
    async get(id: string): Promise<SavedChat | undefined> {
      if (!validChatId(id)) return undefined;
      try { return JSON.parse(await readFile(file(id), 'utf8')); } catch { return undefined; }
    },
    async save(id: string, turns: ChatTurn[]): Promise<SavedChat> {
      if (!validChatId(id)) throw new Error('Bad chat id');
      await mkdir(dir, { recursive: true });
      // A new answer in an archived chat brings it back to the recent list.
      const chat: SavedChat = { id, title: chatTitle(turns), updatedAt: new Date().toISOString(), turns };
      await writeFile(file(id), JSON.stringify(chat));
      const all = await readAll();
      for (const old of all.filter((c) => !c.archived).slice(KEEP)) {
        await rm(file(old.id), { force: true });
        await removeImages(imagesOf(old.turns));
      }
      await this.sweepImages(all).catch(() => {});
      return chat;
    },
    /** Archives or unarchives a chat without touching when it was last used. */
    async setArchived(id: string, archived: boolean): Promise<SavedChat | undefined> {
      const chat = await this.get(id);
      if (!chat) return undefined;
      const next = { ...chat, archived: archived || undefined };
      await writeFile(file(id), JSON.stringify(next));
      return next;
    },
    async remove(id: string) {
      if (!validChatId(id)) return;
      const chat = await this.get(id);
      await rm(file(id), { force: true });
      if (chat) await removeImages(imagesOf(chat.turns));
    },
    /** Stores an uploaded image; undefined when it isn't a PNG, JPEG, WebP, or GIF. */
    async saveImage(bytes: Uint8Array): Promise<ChatImage | undefined> {
      const mediaType = sniffImage(bytes);
      if (!mediaType) return undefined;
      await mkdir(imageDir, { recursive: true });
      const img: ChatImage = { id: `img-${Date.now().toString(36)}${randomBytes(6).toString('hex')}`, mediaType };
      await writeFile(imageFile(img), bytes);
      return img;
    },
    async readImage(id: string): Promise<{ bytes: Buffer; mediaType: ChatImage['mediaType'] } | undefined> {
      if (!IMAGE_ID.test(id)) return undefined;
      for (const [mediaType, ext] of Object.entries(EXT) as [ChatImage['mediaType'], string][]) {
        try { return { bytes: await readFile(join(imageDir, `${id}.${ext}`)), mediaType }; } catch { /* try the next type */ }
      }
      return undefined;
    },
    /** Drops uploads no saved chat uses, once they're a day old. */
    async sweepImages(all: SavedChat[]) {
      const used = new Set(all.flatMap((c) => imagesOf(c.turns)));
      let names: string[];
      try { names = await readdir(imageDir); } catch { return; }
      for (const n of names) {
        const id = n.replace(/\.[a-z]+$/, '');
        if (used.has(id)) continue;
        const { mtimeMs } = await stat(join(imageDir, n));
        if (Date.now() - mtimeMs > ORPHAN_MS) await rm(join(imageDir, n), { force: true });
      }
    },
  };
}
