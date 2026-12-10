import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import type { Settings } from "../types";
import { applySettingsPatch, type SettingsPatch } from "../settings-patch";
import { SettingsStore, defaultSettings } from "./settings";

const { DatabaseSync: SqliteDatabase } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const id = () => randomBytes(16).toString("base64url");
const lifetime = 10 * 60 * 1000;

interface Device {
  profile: string;
  session: string;
  label: string;
  added: number;
}

export class SettingsSync {
  private db: DatabaseSync;
  private legacy: SettingsStore;

  constructor(directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const file = join(directory, "settings.sqlite");
    this.db = new SqliteDatabase(file);
    chmodSync(file, 0o600);
    this.legacy = new SettingsStore(directory);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS profiles (id TEXT PRIMARY KEY, settings TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS devices (
        session TEXT PRIMARY KEY, profile TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
        label TEXT NOT NULL, added INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS devices_by_profile ON devices(profile);
      CREATE TABLE IF NOT EXISTS codes (
        hash TEXT PRIMARY KEY, issuer TEXT NOT NULL REFERENCES devices(session) ON DELETE CASCADE, expires INTEGER NOT NULL
      );
    `);
  }

  private transaction<T>(change: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = change();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private device(session: string): Device | undefined {
    return this.db.prepare("SELECT * FROM devices WHERE session = ?").get(digest(session)) as unknown as Device | undefined;
  }

  private getProfile(profile: string): Settings {
    const row = this.db.prepare("SELECT settings FROM profiles WHERE id = ?").get(profile);
    return { ...defaultSettings, ...JSON.parse(String(row?.settings ?? "{}")) };
  }

  private createDevice(session: string, initial: Settings): Device {
    const profile = id();
    const device = { profile, session: digest(session), label: id(), added: Date.now() };
    this.db.prepare("INSERT INTO profiles VALUES (?, ?)").run(profile, JSON.stringify(initial));
    this.db.prepare("INSERT INTO devices VALUES (?, ?, ?, ?)").run(device.session, profile, device.label, device.added);
    return device;
  }

  profile(session: string): string {
    return this.transaction(() => {
      const device = this.device(session) ?? this.createDevice(session, structuredClone(defaultSettings));
      return device.profile;
    });
  }

  private disconnect(device: Device): void {
    this.db.prepare("DELETE FROM devices WHERE session = ?").run(device.session);
    this.db.prepare("DELETE FROM profiles WHERE id = ? AND NOT EXISTS (SELECT 1 FROM devices WHERE profile = ?)").run(device.profile, device.profile);
  }

  async get(session: string): Promise<Settings> {
    const device = this.device(session);
    return device ? this.getProfile(device.profile) : this.legacy.get(session);
  }

  async update(session: string, patch: SettingsPatch): Promise<Settings> {
    const initial = await this.get(session);
    const result = this.transaction(() => {
      const device = this.device(session) ?? this.createDevice(session, initial);
      const next = applySettingsPatch(this.getProfile(device.profile), patch);
      this.db.prepare("UPDATE profiles SET settings = ? WHERE id = ?").run(JSON.stringify(next), device.profile);
      return next;
    });
    await this.legacy.clear(session);
    return result;
  }

  async replace(session: string, settings: Settings): Promise<Settings> {
    this.transaction(() => {
      const device = this.device(session) ?? this.createDevice(session, settings);
      this.db.prepare("UPDATE profiles SET settings = ? WHERE id = ?").run(JSON.stringify(settings), device.profile);
    });
    await this.legacy.clear(session);
    return settings;
  }

  async issue(session: string, now = Date.now()): Promise<{ code: string; expires: number }> {
    const initial = await this.get(session);
    const result = this.transaction(() => {
      const device = this.device(session) ?? this.createDevice(session, initial);
      this.db.prepare("DELETE FROM codes WHERE expires <= ? OR issuer = ?").run(now, device.session);
      const code = id();
      const expires = now + lifetime;
      this.db.prepare("INSERT INTO codes VALUES (?, ?, ?)").run(digest(code), device.session, expires);
      return { code, expires };
    });
    await this.legacy.clear(session);
    return result;
  }

  async redeem(session: string, code: string, now = Date.now()): Promise<Settings | null> {
    const result = this.transaction(() => {
      const target = this.db.prepare(`
        SELECT devices.* FROM devices JOIN codes ON devices.session = codes.issuer
        WHERE hash = ? AND expires > ?
      `).get(digest(code), now) as unknown as Device | undefined;
      if (!target || target.session === digest(session)) return null;
      const previous = this.device(session);
      if (previous?.profile !== target.profile) {
        if (previous) this.disconnect(previous);
        this.db.prepare("INSERT INTO devices VALUES (?, ?, ?, ?)").run(digest(session), target.profile, id(), now);
      }
      this.db.prepare("DELETE FROM codes WHERE hash = ?").run(digest(code));
      return this.getProfile(target.profile);
    });
    if (result) await this.legacy.clear(session);
    return result;
  }

  list(session: string): { id: string; added: number; current: boolean }[] {
    const device = this.device(session);
    if (!device) return [];
    return this.db.prepare("SELECT label, added FROM devices WHERE profile = ? ORDER BY added")
      .all(device.profile).map((row) => ({ id: String(row.label), added: Number(row.added), current: row.label === device.label }));
  }

  revoke(session: string, label: string): boolean {
    const device = this.device(session);
    if (!device || label === device.label) return false;
    const target = this.transaction(() => {
      const row = this.db.prepare("SELECT * FROM devices WHERE profile = ? AND label = ?").get(device.profile, label) as unknown as Device | undefined;
      if (row) this.disconnect(row);
      return row;
    });
    return Boolean(target);
  }

  async clear(session: string): Promise<void> {
    await this.legacy.clear(session);
    this.transaction(() => {
      const device = this.device(session);
      if (device) this.disconnect(device);
    });
  }

  close(): void {
    this.db.close();
  }
}
