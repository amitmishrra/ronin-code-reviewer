/**
 * Storage for hosted mode: per-installation settings (model + encrypted API key) and a short review
 * history for the dashboard.
 *
 * - MongoStore: production. Set MONGODB_URI.
 * - FileStore: one JSON file, for local runs without a database.
 * - MemoryStore: tests.
 *
 * API keys are encrypted by Ronin (Secrets.encrypt) before they reach any store, so the database never
 * holds a usable key: reading one also needs RONIN_ENCRYPTION_KEY.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Collection, MongoClient } from "mongodb";

export interface InstallationSettings {
  installationId: number;
  account: string; // login of the user or org that installed the app
  provider: string;
  model: string;
  apiKeySealed: string; // encrypted with Secrets.encrypt; never stored or logged in plain text
  apiKeyHint: string; // last 4 characters, to show on the setup page
  instructions: string; // extra review rules for this installation
  updatedBy: string;
  updatedAt: string; // ISO time
}

export type ReviewOutcome = "completed" | "failed" | "needs_setup";

export interface ReviewEvent {
  installationId: number;
  repo: string;
  number: number;
  sha: string;
  outcome: ReviewOutcome;
  model?: string;
  durationMs: number;
  comments: number;
  critical: number;
  filesReviewed: number;
  reviewUrl?: string;
  at: string; // ISO time it finished
}

export interface InstallationStats {
  reviews: number; // completed, last 30 days
  failed: number; // last 30 days
  avgDurationMs: number | null;
  issues: number; // inline comments posted, last 30 days
  lastReviewAt: string | null;
}

export interface SettingsStore {
  get(installationId: number): Promise<InstallationSettings | undefined>;
  put(s: InstallationSettings): Promise<void>;
  delete(installationId: number): Promise<boolean>;
  recordReview(e: ReviewEvent): Promise<void>;
  recentReviews(installationId: number, limit?: number): Promise<ReviewEvent[]>;
  stats(installationId: number): Promise<InstallationStats>;
  close?(): Promise<void>;
}

const DAY = 86_400_000;
const HISTORY_PER_INSTALLATION = 200; // file/memory stores keep this many events per installation

export function computeStats(events: ReviewEvent[], now = Date.now()): InstallationStats {
  const recent = events.filter((e) => now - Date.parse(e.at) < 30 * DAY);
  const done = recent.filter((e) => e.outcome === "completed");
  return {
    reviews: done.length,
    failed: recent.filter((e) => e.outcome === "failed").length,
    avgDurationMs: done.length ? Math.round(done.reduce((n, e) => n + e.durationMs, 0) / done.length) : null,
    issues: done.reduce((n, e) => n + e.comments, 0),
    lastReviewAt: events.find((e) => e.outcome !== "needs_setup")?.at ?? null,
  };
}

// ---------------------------------------------------------------------------------------------
// Memory and file
// ---------------------------------------------------------------------------------------------

export class MemoryStore implements SettingsStore {
  protected settings = new Map<number, InstallationSettings>();
  protected events = new Map<number, ReviewEvent[]>(); // newest first

  async get(id: number) {
    return this.settings.get(id);
  }
  async put(s: InstallationSettings) {
    this.settings.set(s.installationId, s);
  }
  async delete(id: number) {
    this.events.delete(id);
    return this.settings.delete(id);
  }
  async recordReview(e: ReviewEvent) {
    const list = this.events.get(e.installationId) ?? [];
    list.unshift(e);
    this.events.set(e.installationId, list.slice(0, HISTORY_PER_INSTALLATION));
  }
  async recentReviews(id: number, limit = 20) {
    return (this.events.get(id) ?? []).slice(0, limit);
  }
  async stats(id: number) {
    return computeStats(this.events.get(id) ?? []);
  }
}

/** Settings and history in one JSON file, written atomically (temp file + rename). */
export class FileStore extends MemoryStore {
  private file: string;
  private writing: Promise<void> = Promise.resolve();

  constructor(dir: string) {
    super();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = join(dir, "installations.json");
    if (existsSync(this.file)) {
      const raw = JSON.parse(readFileSync(this.file, "utf8"));
      // Older files were a plain { id: settings } map.
      const settings: Record<string, InstallationSettings> = raw.settings ?? raw;
      for (const s of Object.values(settings)) if (s && typeof s === "object" && "installationId" in s) this.settings.set(s.installationId, s);
      for (const [id, list] of Object.entries((raw.events ?? {}) as Record<string, ReviewEvent[]>)) this.events.set(Number(id), list);
    }
  }

  /** Everything in the file, for importing into another store. */
  all(): InstallationSettings[] {
    return [...this.settings.values()];
  }

  override async put(s: InstallationSettings) {
    await super.put(s);
    await this.flush();
  }
  override async delete(id: number) {
    const had = await super.delete(id);
    await this.flush();
    return had;
  }
  override async recordReview(e: ReviewEvent) {
    await super.recordReview(e);
    await this.flush();
  }

  private flush(): Promise<void> {
    this.writing = this.writing.then(() => {
      const tmp = `${this.file}.tmp`;
      const data = { settings: Object.fromEntries(this.settings), events: Object.fromEntries(this.events) };
      writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
      renameSync(tmp, this.file);
    });
    return this.writing;
  }
}

// ---------------------------------------------------------------------------------------------
// MongoDB
// ---------------------------------------------------------------------------------------------

interface SettingsDoc extends Omit<InstallationSettings, "installationId" | "updatedAt"> {
  _id: number;
  updatedAt: Date;
  createdAt: Date;
}

interface EventDoc extends Omit<ReviewEvent, "at"> {
  at: Date;
}

export class MongoStore implements SettingsStore {
  private constructor(
    private client: MongoClient,
    private installations: Collection<SettingsDoc>,
    private reviews: Collection<EventDoc>,
  ) {}

  /**
   * Connect, check the server answers, and create indexes. Review history expires after
   * `historyDays` (a TTL index), so the collection doesn't grow forever.
   */
  static async connect(uri: string, opts: { database?: string; historyDays?: number } = {}): Promise<MongoStore> {
    const { MongoClient } = await import("mongodb");
    const client = new MongoClient(uri, { appName: "ronin", serverSelectionTimeoutMS: 10_000 });
    await client.connect();
    const db = client.db(opts.database || undefined); // undefined → the database named in the URI, else "test"
    await db.command({ ping: 1 });
    const installations = db.collection<SettingsDoc>("installations");
    const reviews = db.collection<EventDoc>("reviews");
    await reviews.createIndex({ installationId: 1, at: -1 });
    await reviews.createIndex({ at: 1 }, { expireAfterSeconds: (opts.historyDays ?? 90) * 86_400 });
    return new MongoStore(client, installations, reviews);
  }

  private static toSettings(d: SettingsDoc): InstallationSettings {
    const { _id, updatedAt, createdAt: _created, ...rest } = d;
    return { ...rest, installationId: _id, updatedAt: updatedAt.toISOString() };
  }

  private static toEvent(d: EventDoc & { _id?: unknown }): ReviewEvent {
    const { _id, at, ...rest } = d;
    return { ...rest, at: at.toISOString() };
  }

  async get(id: number) {
    const d = await this.installations.findOne({ _id: id });
    return d ? MongoStore.toSettings(d) : undefined;
  }

  async put(s: InstallationSettings) {
    const { installationId, updatedAt, ...rest } = s;
    await this.installations.updateOne(
      { _id: installationId },
      { $set: { ...rest, updatedAt: new Date(updatedAt) }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true },
    );
  }

  async delete(id: number) {
    const r = await this.installations.deleteOne({ _id: id });
    await this.reviews.deleteMany({ installationId: id });
    return r.deletedCount > 0;
  }

  async recordReview(e: ReviewEvent) {
    await this.reviews.insertOne({ ...e, at: new Date(e.at) });
  }

  async recentReviews(id: number, limit = 20) {
    const docs = await this.reviews.find({ installationId: id }).sort({ at: -1 }).limit(limit).toArray();
    return docs.map((d) => MongoStore.toEvent(d));
  }

  async stats(id: number): Promise<InstallationStats> {
    const since = new Date(Date.now() - 30 * DAY);
    const [agg] = await this.reviews
      .aggregate<{ reviews: number; failed: number; avgDurationMs: number | null; issues: number }>([
        { $match: { installationId: id, at: { $gte: since } } },
        {
          $group: {
            _id: null,
            reviews: { $sum: { $cond: [{ $eq: ["$outcome", "completed"] }, 1, 0] } },
            failed: { $sum: { $cond: [{ $eq: ["$outcome", "failed"] }, 1, 0] } },
            avgDurationMs: { $avg: { $cond: [{ $eq: ["$outcome", "completed"] }, "$durationMs", null] } },
            issues: { $sum: { $cond: [{ $eq: ["$outcome", "completed"] }, "$comments", 0] } },
          },
        },
      ])
      .toArray();
    const last = await this.reviews.findOne({ installationId: id, outcome: { $ne: "needs_setup" } }, { sort: { at: -1 } });
    return {
      reviews: agg?.reviews ?? 0,
      failed: agg?.failed ?? 0,
      avgDurationMs: agg?.avgDurationMs != null ? Math.round(agg.avgDurationMs) : null,
      issues: agg?.issues ?? 0,
      lastReviewAt: last ? last.at.toISOString() : null,
    };
  }

  async close() {
    await this.client.close();
  }
}

/** Copy settings from a local file into the database the first time Ronin starts with MongoDB. */
export async function importFromFile(dir: string, into: SettingsStore): Promise<number> {
  if (!existsSync(join(dir, "installations.json"))) return 0;
  let n = 0;
  for (const s of new FileStore(dir).all()) {
    if (!(await into.get(s.installationId))) {
      await into.put(s);
      n++;
    }
  }
  return n;
}
