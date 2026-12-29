import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
export const shareRetentionMs = 92 * 24 * 60 * 60 * 1000;
const daily = 24 * 60 * 60 * 1000;
export type CacheKind = "score" | "audio" | "pdf";
export type ShareFile = {
  key: string;
  name: string;
  kind: CacheKind;
  processed?: boolean;
  modified: number | null;
  created?: number | null;
  version: string | null;
  download: () => Promise<Buffer>;
  prepare: (source: Buffer) => Promise<{ bytes: Buffer; type: string }>;
  discardLegacy?: () => Promise<void>;
};

type Entry = {
  key: string; name: string; kind: CacheKind; firstSeen: number; used: number; changed: number;
  version: string | null; hash: string | null; filename: string | null; type: string | null; size: number; checked: number;
};
type CachedFile = { bytes: Buffer; type: string; tag: string; sourceHash: string | null };

export class ShareFileCache {
  private db;
  private running = new Map<string, Promise<CachedFile>>();
  private eviction = Promise.resolve();

  constructor(private directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(directory, "index.sqlite"));
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS files (
        key TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL,
        firstSeen INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, changed INTEGER NOT NULL DEFAULT 0,
        version TEXT, hash TEXT, filename TEXT, type TEXT, size INTEGER NOT NULL DEFAULT 0,
        checked INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS configuration (id INTEGER PRIMARY KEY CHECK(id=1), sizeLimit INTEGER);
      CREATE TABLE IF NOT EXISTS processed_audio (key TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS recording_analysis (key TEXT PRIMARY KEY, result TEXT NOT NULL);
      INSERT OR IGNORE INTO configuration(id, sizeLimit) VALUES (1, NULL);
    `);
  }

  private entry(file: ShareFile): Entry {
    this.db.prepare("INSERT OR IGNORE INTO files(key,name,kind,firstSeen) VALUES(?,?,?,?)")
      .run(file.key, file.name, file.kind, Date.now());
    if (file.processed) this.db.prepare("INSERT OR IGNORE INTO processed_audio VALUES (?)").run(file.key);
    return this.db.prepare("SELECT * FROM files WHERE key=?").get(file.key) as unknown as Entry;
  }

  private async read(entry: Entry): Promise<CachedFile | undefined> {
    if (!entry.filename || !entry.type) return;
    try {
      return {
        bytes: await readFile(join(this.directory, entry.filename)),
        type: entry.type,
        tag: '"' + entry.filename + '"',
        sourceHash: entry.hash
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.db.prepare("UPDATE files SET filename=NULL,size=0 WHERE key=? AND filename=?").run(entry.key, entry.filename);
    }
  }

  async get(file: ShareFile, trackUsage = true): Promise<CachedFile> {
    const entry = this.entry(file);
    if (trackUsage) this.db.prepare("UPDATE files SET used=? WHERE key=?").run(Date.now(), file.key);
    const cached = await this.read(entry);
    if (cached) return cached;
    const result = await this.fetch(file, entry);
    return result.type ? result : this.fetch(file, this.entry(file));
  }

  touch(file: ShareFile) {
    this.entry(file);
    this.touchKey(file.key);
  }

  touchKey(key: string) {
    this.db.prepare("UPDATE files SET used=? WHERE key=?").run(Date.now(), key);
  }

  async locate(file: ShareFile) {
    const entry = this.entry(file);
    this.db.prepare("UPDATE files SET used=? WHERE key=?").run(Date.now(), file.key);
    if (!entry.filename || !entry.type) return;
    const path = join(this.directory, entry.filename);
    try {
      await stat(path);
      return { path, type: entry.type, tag: '"' + entry.filename + '"' };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  async peek(file: ShareFile): Promise<Buffer | undefined> {
    return (await this.read(this.entry(file)))?.bytes;
  }

  has(file: ShareFile) {
    return Boolean(this.entry(file).filename);
  }

  fingerprint(key: string) {
    return this.db.prepare("SELECT hash FROM files WHERE key=?").get(key)?.hash ?? null;
  }

  recordingAnalysis<T>(key: string): T | undefined {
    const result = this.db.prepare("SELECT result FROM recording_analysis WHERE key=?").get(key)?.result;
    return typeof result === "string" ? JSON.parse(result) as T : undefined;
  }

  saveRecordingAnalysis(key: string, result: unknown) {
    this.db.prepare("INSERT OR REPLACE INTO recording_analysis VALUES (?,?)").run(key, JSON.stringify(result));
  }

  async warm(file: ShareFile, force = false): Promise<void> {
    const entry = this.entry(file);
    const now = Date.now();
    const cutoff = now - shareRetentionMs;
    const recent = Math.max(file.modified ?? 0, file.created ?? 0, entry.used, entry.changed,
      file.modified === null && file.created == null ? entry.firstSeen : 0) >= cutoff;
    if (!recent) {
      // Drive listings may omit timestamps. Check the original hash for changes even after eviction.
      const checkHash = file.version === null && (force || entry.checked < now - daily);
      const changedVersion = file.version !== null && entry.version !== null && entry.version !== file.version;
      if (checkHash || changedVersion) await this.fetch(file, entry, true);
      return;
    }
    if (entry.filename && (file.version !== null
      ? entry.version === file.version : !force && entry.checked > now - daily)) return;
    await this.fetch(file, entry);
  }

  private fetch(file: ShareFile, entry: Entry, detectOnly = false): Promise<CachedFile> {
    const existing = this.running.get(file.key);
    if (existing) return existing;
    const job = this.download(file, entry, detectOnly).finally(() => this.running.delete(file.key));
    this.running.set(file.key, job);
    return job;
  }

  private async download(file: ShareFile, entry: Entry, detectOnly: boolean): Promise<CachedFile> {
    const original = await file.download();
    if (!original.length) throw new Error("The share returned an empty file.");
    const hash = createHash("sha256").update(original).digest("hex");
    const now = Date.now();
    if (entry.hash === hash) {
      const current = await this.read(entry);
      this.db.prepare("UPDATE files SET version=?,checked=?,name=?,changed=MAX(changed,?) WHERE key=?")
        .run(file.version, now, file.name, Math.max(file.modified ?? 0, file.created ?? 0), file.key);
      if (current) return current;
    }
    const changed = Math.max(file.modified ?? 0, file.created ?? 0,
      file.modified === null && file.created == null ? entry.firstSeen : 0,
      entry.hash && entry.hash !== hash ? now : entry.changed);
    if (detectOnly && changed < now - shareRetentionMs) {
      this.db.prepare("UPDATE files SET hash=?, version=?, checked=? WHERE key=?").run(hash, file.version, now, file.key);
      // The background caller discards this result. A foreground read retries below if it needs the file.
      return { bytes: original, type: "", tag: "", sourceHash: hash };
    }
    const prepared = await file.prepare(original);
    const filename = randomUUID();
    const temporary = join(this.directory, filename + ".tmp");
    try {
      await writeFile(temporary, prepared.bytes, { mode: 0o600 });
      await rename(temporary, join(this.directory, filename));
    } catch (error) {
      if (!["ENOSPC", "EDQUOT"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      return { ...prepared, tag: '"' + createHash("sha256").update(prepared.bytes).digest("hex") + '"', sourceHash: hash };
    } finally {
      await rm(temporary, { force: true });
    }
    this.db.prepare(`UPDATE files SET name=?, hash=?, filename=?, size=?, type=?,
      version=?, checked=?, changed=? WHERE key=?`)
      .run(file.name, hash, filename, prepared.bytes.length, prepared.type, file.version, now, changed, file.key);
    if (entry.filename) await rm(join(this.directory, entry.filename), { force: true });
    await file.discardLegacy?.();
    await this.trim();
    return { ...prepared, tag: '"' + filename + '"', sourceHash: hash };
  }

  stats() {
    const entries = this.db.prepare("SELECT name,kind,size,used FROM files WHERE filename IS NOT NULL ORDER BY size DESC")
      .all() as unknown as Pick<Entry, "name" | "kind" | "size" | "used">[];
    const sizeLimit = this.db.prepare("SELECT sizeLimit FROM configuration WHERE id=1").get()?.sizeLimit as number | null;
    return { sizeLimit, bytes: entries.reduce((sum, entry) => sum + entry.size, 0), count: entries.length, largest: entries.slice(0, 30) };
  }

  async setLimit(limit: number | null) {
    this.db.prepare("UPDATE configuration SET sizeLimit=? WHERE id=1").run(limit);
    await this.trim();
    return this.stats();
  }

  trim() {
    const task = this.eviction.then(async () => {
      const cutoff = Date.now() - shareRetentionMs;
      const limit = this.db.prepare("SELECT sizeLimit FROM configuration WHERE id=1").get()?.sizeLimit as number | null;
      const entries = this.db.prepare(`SELECT * FROM files WHERE filename IS NOT NULL
        ORDER BY CASE kind WHEN 'pdf' THEN 0 WHEN 'audio' THEN
          CASE WHEN key IN (SELECT key FROM processed_audio) OR name LIKE '% (time warped)' THEN 2 ELSE 1 END ELSE 3 END,
          MAX(used,changed,firstSeen) ASC`).all() as unknown as Entry[];
      let bytes = entries.reduce((sum, entry) => sum + entry.size, 0);
      for (const entry of entries) {
        if (Math.max(entry.used, entry.changed) >= cutoff && (limit === null || bytes <= limit)) continue;
        const removed = this.db.prepare("UPDATE files SET filename=NULL,size=0 WHERE key=? AND filename=?").run(entry.key, entry.filename);
        if (!removed.changes) continue;
        await rm(join(this.directory, entry.filename!), { force: true });
        bytes -= entry.size;
      }
    });
    this.eviction = task.catch(() => undefined);
    return task;
  }
}
