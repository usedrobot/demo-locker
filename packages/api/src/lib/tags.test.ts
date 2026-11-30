import { describe, it, expect, beforeAll } from "vitest";
import { eq } from "drizzle-orm";
import { setDbFactory, type Database } from "../db/index.js";
import { createSqliteDb } from "../db/sqlite.js";
import { users, tracks, trackTags } from "../db/schema.js";
import { seedTrack } from "../test/seed.js";
import { normalizeTag, tagsForTracks, tagsInLocker, MAX_TAG_LENGTH, MAX_TAGS_PER_TRACK } from "./tags.js";

describe("normalizeTag", () => {
  it("trims, lowercases and collapses inner whitespace", () => {
    expect(normalizeTag("  Full   Band ")).toBe("full band");
  });
  it("rejects empty, too long and non-string input", () => {
    expect(normalizeTag("")).toBeNull();
    expect(normalizeTag("   ")).toBeNull();
    expect(normalizeTag("x".repeat(31))).toBeNull();
    expect(normalizeTag(5)).toBeNull();
    expect(normalizeTag(null)).toBeNull();
  });
  it("rejects path-like tags that cannot travel in a URL path", () => {
    expect(normalizeTag("..")).toBeNull();
    expect(normalizeTag(".")).toBeNull();
    expect(normalizeTag("a/b")).toBeNull();
    expect(normalizeTag("a\\b")).toBeNull();
    expect(normalizeTag("a.b")).toBe("a.b");
  });
  it("accepts exactly 30 characters", () => {
    expect(normalizeTag("x".repeat(30))).toBe("x".repeat(30));
  });
  it("exports the limits", () => {
    expect(MAX_TAG_LENGTH).toBe(30);
    expect(MAX_TAGS_PER_TRACK).toBe(10);
  });
});

describe("tag queries", () => {
  let db: Database;
  let lockerA: string;
  let lockerB: string;
  let t1: string;
  let t2: string;
  let untagged: string;
  let otherLocker: string;

  beforeAll(async () => {
    db = createSqliteDb();
    setDbFactory(() => db);
    const [a] = await db.insert(users).values({ email: "tags-a@test.dev", passwordHash: "x" }).returning();
    const [b] = await db.insert(users).values({ email: "tags-b@test.dev", passwordHash: "x" }).returning();
    lockerA = a.id;
    lockerB = b.id;
    t1 = (await seedTrack(db, { ownerId: lockerA })).id;
    t2 = (await seedTrack(db, { ownerId: lockerA })).id;
    untagged = (await seedTrack(db, { ownerId: lockerA })).id;
    otherLocker = (await seedTrack(db, { ownerId: lockerB })).id;
    await db.insert(trackTags).values([
      { trackId: t1, tag: "demo" },
      { trackId: t1, tag: "acoustic" },
      { trackId: t2, tag: "demo" },
      { trackId: otherLocker, tag: "zzz-other" },
    ]);
  });

  it("tagsForTracks returns sorted tags per track and omits untagged", async () => {
    const map = await tagsForTracks(db, [t1, t2, untagged]);
    expect(map.get(t1)).toEqual(["acoustic", "demo"]);
    expect(map.get(t2)).toEqual(["demo"]);
    expect(map.has(untagged)).toBe(false);
  });

  it("tagsForTracks returns an empty map for no ids", async () => {
    expect((await tagsForTracks(db, [])).size).toBe(0);
  });

  it("tagsInLocker is distinct, sorted and scoped to the locker", async () => {
    expect(await tagsInLocker(db, lockerA)).toEqual(["acoustic", "demo"]);
    expect(await tagsInLocker(db, lockerB)).toEqual(["zzz-other"]);
  });

  it("deleting a track removes its tags", async () => {
    await db.delete(tracks).where(eq(tracks.id, otherLocker));
    const rows = await db.select().from(trackTags).where(eq(trackTags.trackId, otherLocker));
    expect(rows).toEqual([]);
  });
});
