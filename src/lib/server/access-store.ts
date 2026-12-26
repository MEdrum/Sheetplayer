import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { chmodSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { parseMidiTrackAssignment, type MidiTrackAssignments } from "../midi-track-assignment";
import { defaultVoiceGroupConfig, parseVoiceGroupConfig, type VoiceGroupConfig } from "../voice-groups";
import { inviteCodePattern } from "../invite-code";

const { DatabaseSync: SqliteDatabase } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const id = () => randomBytes(16).toString("base64url");
const token = () => randomBytes(32).toString("base64url");
const adminLifetime = 8 * 60 * 60 * 1000;

export interface Group {
  id: string;
  name: string;
  createdAt: number;
}

export interface Invitation {
  id: string;
  name: string;
  groups: Group[];
  accent: string;
  secondaryAccent: string;
  createdAt: number;
  expiresAt: number | null;
  revokedAt: number | null;
  accessRevokedAt: number | null;
  sessionDays: number | null;
  uses: number;
}

export interface NewInvitation {
  name: string;
  customToken?: string;
  groupIds: string[];
  accent: string;
  secondaryAccent: string;
  expiresAt: number | null;
  sessionDays?: number | null;
}
export interface InvitationTheme { name: string; accent: string; secondaryAccent: string }

export interface Share {
  id: string;
  name: string;
  url: string;
  groups: Group[];
  createdAt: number;
}

export interface UploadRecord {
  id: string;
  profile: string;
  name: string;
  format: "musicxml" | "mscz" | "midi";
  extension: string;
  size: number;
  createdAt: number;
  groupIds: string[];
}

export class AccessStore {
  private db: DatabaseSync;
  private readonly inviteKeyPath: string;
  private inviteKey?: Buffer;

  constructor(directory = "./data", initialAdminPassword?: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.inviteKeyPath = join(directory, "invitation-link.key");
    const file = join(directory, "access.sqlite");
    this.db = new SqliteDatabase(file);
    chmodSync(file, 0o600);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS groups (
        id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS memberships (
        profile TEXT NOT NULL, group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        invitation_id TEXT NOT NULL, added_at INTEGER NOT NULL,
        PRIMARY KEY (profile, group_id)
      );
      CREATE INDEX IF NOT EXISTS memberships_by_group ON memberships(group_id);
      CREATE TABLE IF NOT EXISTS concerts (
        id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        name TEXT NOT NULL, date TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS choir_visibility (
        group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        score_id TEXT NOT NULL, recording TEXT NOT NULL, enabled INTEGER NOT NULL,
        PRIMARY KEY (group_id, score_id, recording)
      );
      CREATE TABLE IF NOT EXISTS concert_choirs (
        concert_id TEXT NOT NULL REFERENCES concerts(id) ON DELETE CASCADE,
        group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        PRIMARY KEY (concert_id, group_id)
      );
      CREATE TABLE IF NOT EXISTS concert_scores (
        concert_id TEXT NOT NULL REFERENCES concerts(id) ON DELETE CASCADE,
        score_id TEXT NOT NULL, PRIMARY KEY (concert_id, score_id)
      );
      CREATE TABLE IF NOT EXISTS personal_audio (
        profile TEXT NOT NULL, score_id TEXT NOT NULL, part INTEGER NOT NULL,
        id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, shared INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS shares (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS group_shares (
        group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        share_id TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
        PRIMARY KEY (group_id, share_id)
      );
      CREATE TABLE IF NOT EXISTS uploads (
        id TEXT PRIMARY KEY, owner_profile TEXT NOT NULL, name TEXT NOT NULL, format TEXT NOT NULL,
        extension TEXT NOT NULL, size INTEGER NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS upload_groups (
        group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        upload_id TEXT NOT NULL REFERENCES uploads(id) ON DELETE CASCADE,
        PRIMARY KEY (group_id, upload_id)
      );
      CREATE INDEX IF NOT EXISTS uploads_by_owner ON uploads(owner_profile);
      CREATE TABLE IF NOT EXISTS invitations (
        id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        group_ids TEXT NOT NULL, accent TEXT NOT NULL, secondary_accent TEXT NOT NULL,
        created_at INTEGER NOT NULL, expires_at INTEGER, revoked_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS invitation_themes (
        name TEXT PRIMARY KEY COLLATE NOCASE, accent TEXT NOT NULL, secondary_accent TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS admin_password_sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS admin_config (id INTEGER PRIMARY KEY CHECK (id = 1), password_hash TEXT);
      CREATE TABLE IF NOT EXISTS admin_devices (token_hash TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS admin_device_links (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS shared_score_timing (
        score_id TEXT NOT NULL, recording TEXT NOT NULL, advance INTEGER NOT NULL,
        PRIMARY KEY (score_id, recording)
      );
      CREATE TABLE IF NOT EXISTS pdf_page_boundaries (
        score_id TEXT NOT NULL, pdf TEXT NOT NULL, boundaries TEXT NOT NULL,
        PRIMARY KEY (score_id, pdf)
      );
      CREATE TABLE IF NOT EXISTS midi_voice_assignments (
        score_id TEXT PRIMARY KEY, track_names TEXT NOT NULL, assignments TEXT NOT NULL
      );
    `);
    const invitationColumns = this.db.prepare("PRAGMA table_info(invitations)").all();
    if (!invitationColumns.some(({ name }) => name === "uses")) {
      this.db.exec(`
        BEGIN IMMEDIATE;
        ALTER TABLE invitations ADD COLUMN uses INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE invitations ADD COLUMN session_days INTEGER;
        ALTER TABLE invitations ADD COLUMN access_revoked_at INTEGER;
        UPDATE invitations SET uses = (SELECT COUNT(DISTINCT profile) FROM memberships WHERE invitation_id = invitations.id);
        COMMIT;
      `);
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS invitation_codes (
        invitation_id TEXT PRIMARY KEY REFERENCES invitations(id) ON DELETE CASCADE,
        encrypted_code BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS invitation_grants (
        profile TEXT NOT NULL, group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        invitation_id TEXT NOT NULL, added_at INTEGER NOT NULL, expires_at INTEGER,
        PRIMARY KEY (profile, group_id, invitation_id)
      );
      INSERT OR IGNORE INTO invitation_grants(profile, group_id, invitation_id, added_at)
        SELECT profile, group_id, invitation_id, added_at FROM memberships;
      CREATE VIEW IF NOT EXISTS active_memberships AS
        SELECT DISTINCT grants.profile, grants.group_id FROM invitation_grants grants
        LEFT JOIN invitations ON invitations.id = grants.invitation_id
        WHERE invitations.access_revoked_at IS NULL
          AND (grants.expires_at IS NULL OR grants.expires_at > unixepoch('subsec') * 1000);
    `);
    if (!this.db.prepare("PRAGMA table_info(concerts)").all().some((column) => column.name === "time")) {
      this.db.exec("ALTER TABLE concerts ADD COLUMN time TEXT NOT NULL DEFAULT ''");
    }
    const audioColumns = this.db.prepare("PRAGMA table_info(personal_audio)").all();
    if (audioColumns.some(({ name, pk }) => name === "part" && pk)) {
      const shared = audioColumns.some(({ name }) => name === "shared") ? "shared" : "0";
      this.db.exec(`
        BEGIN IMMEDIATE;
        ALTER TABLE personal_audio RENAME TO previous_personal_audio;
        CREATE TABLE personal_audio (
          profile TEXT NOT NULL, score_id TEXT NOT NULL, part INTEGER NOT NULL,
          id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, shared INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO personal_audio SELECT profile, score_id, part, id, name, mime, ${shared} FROM previous_personal_audio;
        DROP TABLE previous_personal_audio;
        COMMIT;
      `);
    }
    this.db.exec("CREATE INDEX IF NOT EXISTS personal_audio_by_score ON personal_audio(score_id)");
    const adminColumns = this.db.prepare("PRAGMA table_info(admin_config)").all() as { name: string }[];
    if (!adminColumns.some(({ name }) => name === "voice_groups")) {
      this.db.exec(`ALTER TABLE admin_config ADD COLUMN voice_groups TEXT NOT NULL DEFAULT '${JSON.stringify(defaultVoiceGroupConfig)}'`);
    }
    if (!this.db.prepare("SELECT 1 FROM admin_config WHERE id = 1").get()) {
      const passwordHash = initialAdminPassword ? this.encodeAdminPassword(initialAdminPassword) : null;
      this.db.prepare("INSERT OR IGNORE INTO admin_config (id, password_hash, voice_groups) VALUES (1, ?, ?)")
        .run(passwordHash, JSON.stringify(defaultVoiceGroupConfig));
    }
  }

  getVoiceGroupConfig(): VoiceGroupConfig {
    const row = this.db.prepare("SELECT voice_groups FROM admin_config WHERE id = 1").get() as { voice_groups: string };
    try {
      return parseVoiceGroupConfig(JSON.parse(row.voice_groups));
    } catch {
      return parseVoiceGroupConfig(null);
    }
  }

  saveVoiceGroupConfig(config: unknown): VoiceGroupConfig {
    const parsed = parseVoiceGroupConfig(config);
    this.db.prepare("UPDATE admin_config SET voice_groups = ? WHERE id = 1").run(JSON.stringify(parsed));
    return parsed;
  }

  getMidiVoices(scoreId: string): { trackNames: string[]; assignments: MidiTrackAssignments } | null {
    const row = this.db.prepare("SELECT track_names, assignments FROM midi_voice_assignments WHERE score_id = ?")
      .get(scoreId) as { track_names: string; assignments: string } | undefined;
    if (!row) return null;
    const assignments = Object.fromEntries(Object.entries(JSON.parse(row.assignments)).flatMap(([index, value]) => {
      const assignment = parseMidiTrackAssignment(value);
      return assignment ? [[index, assignment]] : [];
    }));
    return { trackNames: JSON.parse(row.track_names), assignments };
  }

  saveMidiVoices(scoreId: string, trackNames: string[], assignments: MidiTrackAssignments): void {
    this.db.prepare(`
      INSERT INTO midi_voice_assignments VALUES (?, ?, ?)
      ON CONFLICT(score_id) DO UPDATE SET track_names = excluded.track_names, assignments = excluded.assignments
    `).run(scoreId, JSON.stringify(trackNames), JSON.stringify(assignments));
  }

  private adminPasswordHash(): string | null {
    const row = this.db.prepare("SELECT password_hash FROM admin_config WHERE id = 1").get() as { password_hash: string | null };
    return row.password_hash;
  }

  adminPasswordRequired(): boolean {
    return Boolean(this.adminPasswordHash());
  }

  private encodeAdminPassword(password: string): string {
    const salt = token();
    return salt + ":" + scryptSync(password, salt, 32).toString("hex");
  }

  bootstrapAdminDevice(requirePassword = false): string | null {
    const device = token();
    const result = this.db.prepare(`
      INSERT INTO admin_devices SELECT ?
      WHERE NOT EXISTS (SELECT 1 FROM admin_devices)
        AND EXISTS (SELECT 1 FROM admin_config WHERE (password_hash IS NOT NULL) = ?)
    `).run(digest(device), Number(requirePassword));
    return result.changes ? device : null;
  }

  isAdminDevice(device: string | undefined): boolean {
    return Boolean(device && this.db.prepare("SELECT 1 FROM admin_devices WHERE token_hash = ?").get(digest(device)));
  }

  createAdminSession(password: string, now = Date.now()): string | null {
    const passwordHash = this.adminPasswordHash();
    if (!passwordHash) return null;
    const [salt, expected] = passwordHash.split(":");
    if (!timingSafeEqual(scryptSync(password, salt, 32), Buffer.from(expected, "hex"))) return null;
    const session = token();
    const result = this.db.prepare(`
      INSERT INTO admin_password_sessions SELECT ?, ? FROM admin_config WHERE password_hash = ?
    `).run(digest(session), now + adminLifetime, passwordHash);
    return result.changes ? session : null;
  }

  updateAdminPassword(password: string, now = Date.now()): string | null {
    const passwordHash = password ? this.encodeAdminPassword(password) : null;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("UPDATE admin_config SET password_hash = ? WHERE id = 1").run(passwordHash);
      this.db.exec("DELETE FROM admin_password_sessions; DELETE FROM admin_device_links;");
      const session = passwordHash ? token() : null;
      if (session) this.db.prepare("INSERT INTO admin_password_sessions VALUES (?, ?)").run(digest(session), now + adminLifetime);
      this.db.exec("COMMIT");
      return session;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  issueAdminDeviceLink(now = Date.now()): string {
    const code = token();
    this.db.prepare("DELETE FROM admin_device_links WHERE expires_at <= ?").run(now);
    this.db.prepare("INSERT INTO admin_device_links VALUES (?, ?)").run(digest(code), now + 10 * 60 * 1000);
    return code;
  }

  redeemAdminDeviceLink(code: string, now = Date.now()): string | null {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = this.db.prepare("DELETE FROM admin_device_links WHERE token_hash = ? AND expires_at > ?")
        .run(digest(code), now);
      const device = result.changes ? token() : null;
      if (device) this.db.prepare("INSERT INTO admin_devices VALUES (?)").run(digest(device));
      this.db.exec("COMMIT");
      return device;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  isAdminSession(session: string | undefined, now = Date.now()): boolean {
    if (!session) return false;
    const row = this.db.prepare("SELECT expires_at FROM admin_password_sessions WHERE token_hash = ?").get(digest(session)) as { expires_at: number } | undefined;
    if (!row) return false;
    if (row.expires_at <= now) {
      this.db.prepare("DELETE FROM admin_password_sessions WHERE token_hash = ?").run(digest(session));
      return false;
    }
    return true;
  }

  revokeAdminSession(session: string | undefined): void {
    if (session) this.db.prepare("DELETE FROM admin_password_sessions WHERE token_hash = ?").run(digest(session));
  }

  createGroup(name: string, now = Date.now()): Group {
    const group = { id: id(), name: name.trim(), createdAt: now };
    this.db.prepare("INSERT INTO groups VALUES (?, ?, ?)").run(group.id, group.name, group.createdAt);
    return group;
  }

  listGroups(): Group[] {
    return this.db.prepare("SELECT id, name, created_at AS createdAt FROM groups ORDER BY name COLLATE NOCASE")
      .all().map((row) => ({ id: String(row.id), name: String(row.name), createdAt: Number(row.createdAt) }));
  }

  deleteGroup(groupId: string): boolean {
    return this.db.prepare("DELETE FROM groups WHERE id = ?").run(groupId).changes > 0;
  }

  createShare(name: string, url: string, groupIds: string[], now = Date.now()): Share {
    const groups = this.listGroups().filter((group) => groupIds.includes(group.id));
    if (!groups.length || groups.length !== groupIds.length || groupIds.length !== new Set(groupIds).size) {
      throw new Error("Choose one or more existing groups.");
    }
    const share = { id: id(), name: name.trim(), url, groups, createdAt: now };
    const addGroup = this.db.prepare("INSERT INTO group_shares VALUES (?, ?)");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("INSERT INTO shares VALUES (?, ?, ?, ?)").run(share.id, share.name, share.url, share.createdAt);
      for (const groupId of groupIds) addGroup.run(groupId, share.id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return share;
  }

  listShares(): Share[] {
    const rows = this.db.prepare("SELECT id, name, url, created_at AS createdAt FROM shares ORDER BY name COLLATE NOCASE")
      .all() as { id: string; name: string; url: string; createdAt: number }[];
    const groups = this.listGroups();
    const links = this.db.prepare("SELECT group_id AS groupId, share_id AS shareId FROM group_shares").all()
      .map((row) => ({ groupId: String(row.groupId), shareId: String(row.shareId) }));
    return rows.map((share) => ({
      ...share,
      groups: groups.filter((group) => links.some((link) => link.shareId === share.id && link.groupId === group.id))
    }));
  }

  updateShareGroups(shareId: string, groupIds: string[]): boolean {
    const groups = this.listGroups();
    if (!this.db.prepare("SELECT 1 FROM shares WHERE id = ?").get(shareId)) return false;
    if (!groupIds.length || groupIds.some((groupId) => !groups.some((group) => group.id === groupId)) ||
        groupIds.length !== new Set(groupIds).size) {
      throw new Error("Choose one or more existing groups.");
    }
    const remove = this.db.prepare("DELETE FROM group_shares WHERE share_id = ?");
    const add = this.db.prepare("INSERT INTO group_shares VALUES (?, ?)");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      remove.run(shareId);
      for (const groupId of groupIds) add.run(groupId, shareId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return true;
  }

  renameShare(shareId: string, name: string): boolean {
    return this.db.prepare("UPDATE shares SET name = ? WHERE id = ?").run(name, shareId).changes > 0;
  }

  deleteShare(shareId: string): boolean {
    return this.db.prepare("DELETE FROM shares WHERE id = ?").run(shareId).changes > 0;
  }

  createUploads(uploads: UploadRecord[]): void {
    const groups = new Set(this.listGroups().map((group) => group.id));
    const addUpload = this.db.prepare(`
      INSERT INTO uploads (id, owner_profile, name, format, extension, size, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const addGroup = this.db.prepare("INSERT INTO upload_groups VALUES (?, ?)");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const upload of uploads) {
        if (upload.groupIds.some((groupId) => !groups.has(groupId)) ||
            upload.groupIds.length !== new Set(upload.groupIds).size) {
          throw new Error("Choose groups that exist.");
        }
        addUpload.run(upload.id, upload.profile, upload.name, upload.format, upload.extension, upload.size, upload.createdAt);
        for (const groupId of upload.groupIds) addGroup.run(groupId, upload.id);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  listUploadsForProfile(profile: string): (UploadRecord & { groups: Group[] })[] {
    const rows = this.db.prepare(`
      SELECT DISTINCT uploads.id, uploads.owner_profile AS profile, uploads.name, uploads.format,
        uploads.extension, uploads.size, uploads.created_at AS createdAt
      FROM uploads
      WHERE EXISTS (
        SELECT 1 FROM upload_groups
        JOIN active_memberships AS memberships ON memberships.group_id = upload_groups.group_id
        WHERE upload_groups.upload_id = uploads.id AND memberships.profile = ?
      ) OR (uploads.owner_profile = ? AND NOT EXISTS (
        SELECT 1 FROM upload_groups WHERE upload_groups.upload_id = uploads.id
      ))
      ORDER BY uploads.created_at DESC
    `).all(profile, profile) as Omit<UploadRecord, "groupIds">[];
    const memberGroups = this.groupsForProfile(profile);
    return rows.map((row) => {
      const groupIds = this.db.prepare("SELECT group_id AS id FROM upload_groups WHERE upload_id = ?")
        .all(row.id).map((group) => String(group.id));
      return { ...row, groupIds, groups: memberGroups.filter((group) => groupIds.includes(group.id)) };
    });
  }

  getUploadForProfile(profile: string, uploadId: string): (UploadRecord & { groups: Group[] }) | null {
    return this.listUploadsForProfile(profile).find((upload) => upload.id === uploadId) ?? null;
  }

  createInvitation(input: NewInvitation, now = Date.now()): { invitation: Invitation; token: string } {
    const groups = this.listGroups().filter((group) => input.groupIds.includes(group.id));
    if (!groups.length || groups.length !== input.groupIds.length ||
        input.groupIds.length !== new Set(input.groupIds).size) {
      throw new Error("Choose one or more existing groups.");
    }
    if (input.customToken !== undefined && !inviteCodePattern.test(input.customToken)) {
      throw new Error("Use 1–128 letters, numbers, hyphens, or underscores for the invite code.");
    }
    const invitationId = id();
    const inviteToken = input.customToken ?? this.invitationToken(invitationId);
    const encryptedCode = input.customToken === undefined ? null : this.encryptInvitationCode(inviteToken);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = this.db.prepare(`
        INSERT INTO invitations (id, token_hash, name, group_ids, accent, secondary_accent, created_at, expires_at, session_days)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(token_hash) DO NOTHING
      `).run(invitationId, digest(inviteToken), input.name.trim(), JSON.stringify(input.groupIds),
        input.accent, input.secondaryAccent, now, input.expiresAt, input.sessionDays ?? null);
      if (!result.changes) throw new Error("That invite code is already in use.");
      if (encryptedCode) {
        this.db.prepare("INSERT INTO invitation_codes VALUES (?, ?)").run(invitationId, encryptedCode);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return {
      invitation: {
        id: invitationId, name: input.name.trim(), groups, accent: input.accent,
        secondaryAccent: input.secondaryAccent, createdAt: now, expiresAt: input.expiresAt, revokedAt: null, accessRevokedAt: null, sessionDays: input.sessionDays ?? null, uses: 0
      },
      token: inviteToken
    };
  }

  listInvitations(): Invitation[] {
    const rows = this.db.prepare(`
      SELECT id, name, group_ids AS groupIds, accent, secondary_accent AS secondaryAccent,
        created_at AS createdAt, expires_at AS expiresAt, revoked_at AS revokedAt, access_revoked_at AS accessRevokedAt, session_days AS sessionDays, uses
      FROM invitations ORDER BY created_at DESC
    `).all() as {
      id: string; name: string; groupIds: string; accent: string; secondaryAccent: string;
      createdAt: number; expiresAt: number | null; revokedAt: number | null; accessRevokedAt: number | null; sessionDays: number | null; uses: number;
    }[];
    const groups = this.listGroups();
    return rows.map(({ groupIds, ...invitation }) => {
      const ids: string[] = JSON.parse(groupIds);
      return { ...invitation, groups: groups.filter((group) => ids.includes(group.id)) };
    });
  }

  private invitationKey(): Buffer {
    if (!this.inviteKey) {
      try {
        this.inviteKey = readFileSync(this.inviteKeyPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        const temporary = this.inviteKeyPath + "." + id();
        try {
          writeFileSync(temporary, randomBytes(32), { flag: "wx", mode: 0o600 });
          linkSync(temporary, this.inviteKeyPath);
        } catch (cause) {
          if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
        } finally { rmSync(temporary, { force: true }); }
        this.inviteKey = readFileSync(this.inviteKeyPath);
      }
    }
    if (this.inviteKey.length !== 32) throw new Error("Invalid invitation link key.");
    return this.inviteKey;
  }

  private invitationToken(invitationId: string): string {
    return createHmac("sha256", this.invitationKey()).update("sheetplayer invitation:" + invitationId).digest("base64url");
  }

  private encryptInvitationCode(code: string): Buffer {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.invitationKey(), nonce);
    const ciphertext = Buffer.concat([cipher.update(code, "utf8"), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
  }

  invitationLink(invitationId: string): { exists: boolean; token?: string } {
    const row = this.db.prepare(`
      SELECT token_hash AS hash, encrypted_code AS encryptedCode FROM invitations
      LEFT JOIN invitation_codes ON invitation_id = id WHERE id = ?
    `).get(invitationId) as { hash: string; encryptedCode: Uint8Array | null } | undefined;
    if (!row) return { exists: false };
    let token: string;
    if (row.encryptedCode) {
      const encrypted = Buffer.from(row.encryptedCode);
      try {
        const cipher = createDecipheriv("aes-256-gcm", this.invitationKey(), encrypted.subarray(0, 12));
        cipher.setAuthTag(encrypted.subarray(12, 28));
        token = Buffer.concat([cipher.update(encrypted.subarray(28)), cipher.final()]).toString("utf8");
      } catch {
        return { exists: true };
      }
    } else {
      token = this.invitationToken(invitationId);
    }
    return { exists: true, token: row.hash === digest(token) ? token : undefined };
  }

  replaceInvitationLink(invitationId: string): string | undefined {
    const token = this.invitationToken(invitationId);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = this.db.prepare("UPDATE invitations SET token_hash = ? WHERE id = ?").run(digest(token), invitationId);
      this.db.prepare("DELETE FROM invitation_codes WHERE invitation_id = ?").run(invitationId);
      this.db.exec("COMMIT");
      return result.changes ? token : undefined;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  reactivateInvitation(invitationId: string, now = Date.now()): boolean {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare("SELECT access_revoked_at AS revoked FROM invitations WHERE id = ?").get(invitationId);
      if (row && row.revoked !== null) {
        // A reactivated link can grant fresh access without restoring previously revoked grants.
        this.db.prepare("DELETE FROM invitation_grants WHERE invitation_id = ?").run(invitationId);
        this.db.prepare("DELETE FROM memberships WHERE invitation_id = ?").run(invitationId);
      }
      const result = this.db.prepare(`UPDATE invitations SET revoked_at = NULL, access_revoked_at = NULL,
        expires_at = CASE WHEN expires_at <= ? THEN ? ELSE expires_at END
        WHERE id = ? AND (revoked_at IS NOT NULL OR expires_at <= ?)`)
        .run(now, now + 7 * 86400000, invitationId, now);
      this.db.exec("COMMIT");
      return result.changes > 0;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  invitationThemes(): InvitationTheme[] {
    return this.db.prepare("SELECT name, accent, secondary_accent AS secondaryAccent FROM invitation_themes ORDER BY name").all() as unknown as InvitationTheme[];
  }

  saveInvitationTheme({ name, accent, secondaryAccent }: InvitationTheme) {
    this.db.prepare("INSERT INTO invitation_themes VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET accent = excluded.accent, secondary_accent = excluded.secondary_accent")
      .run(name, accent, secondaryAccent);
  }

  revokeInvitation(invitationId: string, now = Date.now()): boolean {
    return this.db.prepare("UPDATE invitations SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
      .run(now, invitationId).changes > 0;
  }

  setInvitationSessionDays(invitationId: string, days: number | null): boolean {
    return this.db.prepare("UPDATE invitations SET session_days = ? WHERE id = ? AND revoked_at IS NULL")
      .run(days, invitationId).changes > 0;
  }

  revokeInvitationAccess(invitationId: string, now = Date.now()): boolean {
    return this.db.prepare(`
      UPDATE invitations SET revoked_at = COALESCE(revoked_at, ?), access_revoked_at = ?
      WHERE id = ? AND access_revoked_at IS NULL
    `).run(now, now, invitationId).changes > 0;
  }

  acceptInvitation(profile: string, inviteToken: string, now = Date.now()): { accent: string; secondaryAccent: string } | null {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const invitation = this.db.prepare(`
        SELECT id, group_ids AS groupIds, accent, secondary_accent AS secondaryAccent, expires_at AS expiresAt, revoked_at AS revokedAt, session_days AS sessionDays
        FROM invitations WHERE token_hash = ?
      `).get(digest(inviteToken)) as {
        id: string; groupIds: string; accent: string; secondaryAccent: string;
        expiresAt: number | null; revokedAt: number | null; sessionDays: number | null;
      } | undefined;
      if (!invitation || invitation.revokedAt !== null || (invitation.expiresAt !== null && invitation.expiresAt <= now)) {
        this.db.exec("COMMIT");
        return null;
      }
      const invitedGroups: string[] = JSON.parse(invitation.groupIds);
      const existingGroups = new Set(this.listGroups().map((group) => group.id));
      const groups = invitedGroups.filter((group) => existingGroups.has(group));
      if (!groups.length) {
        this.db.exec("COMMIT");
        return null;
      }
      const insert = this.db.prepare(`
        INSERT INTO invitation_grants (profile, group_id, invitation_id, added_at, expires_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(profile, group_id, invitation_id) DO UPDATE SET expires_at = excluded.expires_at
      `);
      const expiresAt = invitation.sessionDays === null ? null : now + invitation.sessionDays * 86400000;
      for (const group of groups) insert.run(profile, group, invitation.id, now, expiresAt);
      this.db.prepare("UPDATE invitations SET uses = uses + 1 WHERE id = ?").run(invitation.id);
      this.db.exec("COMMIT");
      return { accent: invitation.accent, secondaryAccent: invitation.secondaryAccent };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  leaveGroup(profile: string, groupId: string): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM memberships WHERE profile = ? AND group_id = ?").run(profile, groupId);
      this.db.prepare("DELETE FROM invitation_grants WHERE profile = ? AND group_id = ?").run(profile, groupId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  choirVisibility(profile: string) {
    return this.db.prepare(`SELECT group_id AS groupId, score_id AS scoreId, recording, enabled
      FROM choir_visibility JOIN active_memberships AS memberships USING (group_id) WHERE profile = ?`)
      .all(profile) as { groupId: string; scoreId: string; recording: string; enabled: number }[];
  }

  updateChoirVisibility(profile: string, groupIds: string[], score: string, recording: string, enabled: boolean) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const update = this.db.prepare(`INSERT INTO choir_visibility (group_id, score_id, recording, enabled)
        SELECT group_id, ?, ?, ? FROM active_memberships AS memberships WHERE profile = ? AND group_id = ?
        ON CONFLICT (group_id, score_id, recording) DO UPDATE SET enabled = excluded.enabled`);
      for (const id of groupIds) update.run(score, recording, Number(enabled), profile, id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  concertsForProfile(profile: string) {
    const concerts = this.db.prepare(`
      SELECT concerts.id, group_id AS groupId, name, date, time FROM concerts
      WHERE EXISTS (
        SELECT 1 FROM active_memberships AS memberships WHERE profile = ?
        AND (memberships.group_id = concerts.group_id OR EXISTS (
          SELECT 1 FROM concert_choirs WHERE concert_id = concerts.id AND group_id = memberships.group_id
        ))
      )
      ORDER BY date = '', date, time, name COLLATE NOCASE
    `).all(profile) as { id: string; groupId: string; name: string; date: string; time: string }[];
    const scores = this.db.prepare("SELECT score_id AS id FROM concert_scores WHERE concert_id = ? ORDER BY rowid");
    const choirs = this.db.prepare("SELECT group_id FROM concert_choirs WHERE concert_id = ? ORDER BY group_id");
    return concerts.map((concert) => ({
      ...concert, groupIds: [concert.groupId, ...choirs.all(concert.id).map(({ group_id }) => String(group_id))],
      scoreIds: scores.all(concert.id).map((score) => String(score.id))
    }));
  }

  createConcert(profile: string, groupId: string, name: string, date: string, time = "", copyFrom = "", add: string[] = [], remove: string[] = [], extraChoirs: string[] = []) {
    const concertId = id();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const inserted = this.db.prepare(`
        INSERT INTO concerts (id, group_id, name, date, time)
        SELECT ?, group_id, ?, ?, ? FROM active_memberships AS memberships WHERE profile = ? AND group_id = ?
        AND (? = '' OR EXISTS (
          SELECT 1 FROM concerts WHERE id = ? AND (concerts.group_id = memberships.group_id OR EXISTS (
            SELECT 1 FROM concert_choirs WHERE concert_id = concerts.id AND group_id = memberships.group_id
          ))
        ))
      `).run(concertId, name, date, time, profile, groupId, copyFrom, copyFrom);
      if (inserted.changes && copyFrom) {
        this.db.prepare(`INSERT INTO concert_scores (concert_id, score_id)
          SELECT ?, score_id FROM concert_scores WHERE concert_id = ? ORDER BY rowid`).run(concertId, copyFrom);
      }
      if (inserted.changes) {
        this.addConcertChoirs(profile, concertId, extraChoirs);
        this.applyConcertScores(concertId, add, remove);
      }
      this.db.exec("COMMIT");
      return inserted.changes ? concertId : false;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  editConcert(profile: string, concertId: string, name: string, date: string, time: string, add: string[] = [], remove: string[] = [], extraChoirs: string[] = []) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const updated = this.db.prepare(`UPDATE concerts SET name = ?, date = ?, time = ?
        WHERE id = ? AND EXISTS (
          SELECT 1 FROM active_memberships AS memberships WHERE profile = ? AND (memberships.group_id = concerts.group_id OR EXISTS (
            SELECT 1 FROM concert_choirs WHERE concert_id = concerts.id AND group_id = memberships.group_id
          ))
        )`)
        .run(name, date, time, concertId, profile).changes > 0;
      if (updated) {
        this.addConcertChoirs(profile, concertId, extraChoirs);
        this.applyConcertScores(concertId, add, remove);
      }
      this.db.exec("COMMIT");
      return updated;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private addConcertChoirs(profile: string, concertId: string, groupIds: string[]) {
    const insert = this.db.prepare(`INSERT OR IGNORE INTO concert_choirs (concert_id, group_id)
      SELECT ?, group_id FROM active_memberships AS memberships WHERE profile = ? AND group_id = ?
      AND group_id <> (SELECT group_id FROM concerts WHERE id = ?)`);
    for (const groupId of groupIds) insert.run(concertId, profile, groupId, concertId);
  }

  private applyConcertScores(concertId: string, add: string[], remove: string[]) {
    const insert = this.db.prepare("INSERT OR IGNORE INTO concert_scores VALUES (?, ?)");
    const deleteScore = this.db.prepare("DELETE FROM concert_scores WHERE concert_id = ? AND score_id = ?");
    for (const id of remove) deleteScore.run(concertId, id);
    for (const id of add) insert.run(concertId, id);
  }

  updateConcertScore(profile: string, concertId: string, scoreId: string, remove: boolean) {
    const concert = this.concertsForProfile(profile).find(({ id }) => id === concertId);
    if (!concert) return;
    this.db.prepare(remove
      ? "DELETE FROM concert_scores WHERE concert_id = ? AND score_id = ?"
      : "INSERT OR IGNORE INTO concert_scores VALUES (?, ?)").run(concertId, scoreId);
  }

  pdfBoundaries(scoreId: string, pdf: string): Record<number, number> | null {
    const row = this.db.prepare("SELECT boundaries FROM pdf_page_boundaries WHERE score_id = ? AND pdf = ?")
      .get(scoreId, pdf) as { boundaries: string } | undefined;
    return row ? JSON.parse(row.boundaries) : null;
  }

  updatePdfBoundaries(
    scoreId: string, pdf: string, edit: { page: number; measure: number | null } | { initial: Record<number, number> }
  ) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const current = this.pdfBoundaries(scoreId, pdf);
      const boundaries = current ?? ("initial" in edit ? edit.initial : {});
      if ("page" in edit) {
        for (const [page, measure] of Object.entries(boundaries)) {
          if (measure === edit.measure) delete boundaries[Number(page)];
        }
        if (edit.measure === null) delete boundaries[edit.page];
        else boundaries[edit.page] = edit.measure;
      }
      this.db.prepare(`
        INSERT INTO pdf_page_boundaries VALUES (?, ?, ?)
        ON CONFLICT(score_id, pdf) DO UPDATE SET boundaries = excluded.boundaries
      `).run(scoreId, pdf, JSON.stringify(boundaries));
      this.db.exec("COMMIT");
      return boundaries;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  sharedTiming(scoreId: string): { recording: string; advance: number }[] {
    return this.db.prepare("SELECT recording, advance FROM shared_score_timing WHERE score_id = ?")
      .all(scoreId) as { recording: string; advance: number }[];
  }

  clearSharedTiming(scoreId: string, recording: string) {
    this.db.prepare("DELETE FROM shared_score_timing WHERE score_id=? AND recording=?").run(scoreId, recording);
  }

  saveSharedTiming(scoreId: string, recording: string, advance: number, automatic = false) {
    if (automatic) {
      // The estimator reports the total offset. Store the recording's part after the shared score advance.
      this.db.prepare(`
        INSERT OR IGNORE INTO shared_score_timing VALUES (?, ?, MAX(-10000, MIN(10000, ? - COALESCE(
          (SELECT advance FROM shared_score_timing WHERE score_id = ? AND recording = ''), 0
        ))))
      `).run(scoreId, recording, advance, scoreId);
    } else {
      this.db.prepare(`
        INSERT INTO shared_score_timing VALUES (?, ?, ?)
        ON CONFLICT(score_id, recording) DO UPDATE SET advance = excluded.advance
      `).run(scoreId, recording, advance);
    }
    const row = this.db.prepare("SELECT advance FROM shared_score_timing WHERE score_id = ? AND recording = ?")
      .get(scoreId, recording) as { advance: number };
    return row.advance;
  }

  personalAudio(profile: string, scoreId: string) {
    return this.db.prepare("SELECT part, id, name, mime FROM personal_audio WHERE profile = ? AND score_id = ? ORDER BY part, rowid")
      .all(profile, scoreId) as { part: number; id: string; name: string; mime: string }[];
  }

  accessibleAudio(profile: string, scoreId: string) {
    return this.db.prepare(`
      SELECT part, id, name, mime, shared, profile = ? AS owned FROM personal_audio
      WHERE score_id = ? AND (profile = ? OR shared = 1) ORDER BY owned DESC, name COLLATE NOCASE
    `).all(profile, scoreId, profile) as { part: number; id: string; name: string; mime: string; shared: number; owned: number }[];
  }

  savePersonalAudio(profile: string, scoreId: string, part: number, audio: { id: string; name: string; mime: string; shared?: boolean }, append = false) {
    const previous = append ? undefined : this.personalAudio(profile, scoreId).find((track) => track.part === part);
    this.db.prepare("INSERT INTO personal_audio (profile, score_id, part, id, name, mime, shared) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(profile, scoreId, part, audio.id, audio.name, audio.mime, audio.shared ? 1 : 0);
    if (previous) this.removePersonalAudio(profile, scoreId, previous.id);
    return previous?.id;
  }

  removePersonalAudio(profile: string, scoreId: string, id: string) {
    const removed = this.db.prepare("DELETE FROM personal_audio WHERE profile = ? AND score_id = ? AND id = ?")
      .run(profile, scoreId, id).changes > 0;
    if (removed) this.db.prepare("DELETE FROM shared_score_timing WHERE score_id = ? AND recording = ?")
      .run(scoreId, "/api/scores/" + scoreId + "/recordings?audio=" + id);
    return removed;
  }

  groupsForProfile(profile: string): Group[] {
    return this.db.prepare(`
      SELECT groups.id, groups.name, groups.created_at AS createdAt
      FROM groups JOIN active_memberships AS memberships ON memberships.group_id = groups.id
      WHERE memberships.profile = ? ORDER BY groups.name COLLATE NOCASE
    `).all(profile).map((row) => ({ id: String(row.id), name: String(row.name), createdAt: Number(row.createdAt) }));
  }

  close(): void {
    this.db.close();
  }
}
