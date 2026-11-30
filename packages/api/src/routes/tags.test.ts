// Track tags: member-only writes, tags on the library listing, locker tag list.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import app from "../index.js";
import { setDbFactory, type Database } from "../db/index.js";
import { createSqliteDb } from "../db/sqlite.js";
import { createFsBucket } from "../lib/storage-fs.js";
import { users, playlists, playlistTracks, sessions, shares } from "../db/schema.js";
import { seedTrack } from "../test/seed.js";

let db: Database;
let root: string;
let env: Record<string, unknown>;
let ownerToken: string;
let collabToken: string;
let strangerToken: string;
let listenToken: string;
let editToken: string;
let trackId: string;
let plId: string;
let ownerId: string;
let otherTrackId: string;
let strangerTrackId: string;

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const jsonHeaders = (t: string) => ({ ...auth(t), "Content-Type": "application/json" });

function addTag(id: string, tag: unknown, headers: Record<string, string>, query = "") {
  return app.request(
    `/tracks/${id}/tags${query}`,
    { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ tag }) },
    env
  );
}
function delTag(id: string, tag: string, headers: Record<string, string>, query = "") {
  return app.request(`/tracks/${id}/tags/${encodeURIComponent(tag)}${query}`, { method: "DELETE", headers }, env);
}
async function libraryTags(token: string): Promise<Map<string, string[]>> {
  const res = await app.request("/tracks", { headers: auth(token) }, env);
  expect(res.status).toBe(200);
  const j = (await res.json()) as { tracks: { id: string; tags: string[] }[] };
  return new Map(j.tracks.map((t) => [t.id, t.tags]));
}
async function lockerTags(token: string): Promise<string[]> {
  const res = await app.request("/tracks/tags", { headers: auth(token) }, env);
  expect(res.status).toBe(200);
  return ((await res.json()) as { tags: string[] }).tags;
}

beforeAll(async () => {
  db = createSqliteDb();
  setDbFactory(() => db);
  root = await mkdtemp(join(tmpdir(), "dl-tags-"));
  env = { DB: "sqlite", DEMOS_BUCKET: createFsBucket(root) };

  const [owner] = await db.insert(users).values({ email: "tg-owner@test.dev", passwordHash: "x" }).returning();
  const [collab] = await db
    .insert(users)
    .values({ email: "tg-collab@test.dev", passwordHash: "x", lockerOwnerId: owner.id })
    .returning();
  const [stranger] = await db.insert(users).values({ email: "tg-stranger@test.dev", passwordHash: "x" }).returning();
  const future = new Date(Date.now() + 1000 * 60 * 60);
  ownerToken = "tg-owner-token";
  collabToken = "tg-collab-token";
  strangerToken = "tg-stranger-token";
  await db.insert(sessions).values({ userId: owner.id, token: ownerToken, expiresAt: future });
  await db.insert(sessions).values({ userId: collab.id, token: collabToken, expiresAt: future });
  await db.insert(sessions).values({ userId: stranger.id, token: strangerToken, expiresAt: future });

  const [pl] = await db.insert(playlists).values({ ownerId: owner.id, name: "P" }).returning();
  listenToken = "tg-listen";
  editToken = "tg-edit";
  await db.insert(shares).values({ playlistId: pl.id, token: listenToken, permission: "listen", createdBy: owner.id });
  await db.insert(shares).values({ playlistId: pl.id, token: editToken, permission: "edit", createdBy: owner.id });

  plId = pl.id;
  ownerId = owner.id;
  trackId = (await seedTrack(db, { ownerId: owner.id, title: "t1", playlistIds: [pl.id] })).id;
  otherTrackId = (await seedTrack(db, { ownerId: owner.id, title: "t2" })).id;
  strangerTrackId = (await seedTrack(db, { ownerId: stranger.id, title: "s1" })).id;
  await addTag(strangerTrackId, "strangers-tag", jsonHeaders(strangerToken)); // must never leak
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("POST /tracks/:id/tags", () => {
  it("normalises and does not duplicate", async () => {
    const res = await addTag(trackId, "Acoustic", auth(ownerToken));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { track: { tags: string[] } }).track.tags).toEqual(["acoustic"]);
    const again = await addTag(trackId, " ACOUSTIC ", auth(ownerToken));
    expect(again.status).toBe(200);
    expect(((await again.json()) as { track: { tags: string[] } }).track.tags).toEqual(["acoustic"]);
    const messy = await addTag(trackId, "  Full   Band ", auth(ownerToken));
    expect(((await messy.json()) as { track: { tags: string[] } }).track.tags).toEqual(["acoustic", "full band"]);
    await delTag(trackId, "full band", auth(ownerToken));
  });

  it("lets a collaborator tag a track the owner uploaded", async () => {
    const res = await addTag(trackId, "demo", auth(collabToken));
    expect(res.status).toBe(200);
    await delTag(trackId, "demo", auth(collabToken));
  });

  it("404s for a stranger, 401 with no auth", async () => {
    expect((await addTag(trackId, "x", auth(strangerToken))).status).toBe(404);
    expect((await addTag(trackId, "x", {})).status).toBe(401);
    expect((await addTag("nope", "x", auth(ownerToken))).status).toBe(404);
  });

  it("refuses listen and edit share tokens, however sent", async () => {
    for (const tok of [listenToken, editToken]) {
      const asBearer = await addTag(trackId, "sneaky", auth(tok));
      expect(asBearer.status).not.toBe(200);
      const asQuery = await addTag(trackId, "sneaky", {}, `?token=${tok}`);
      expect(asQuery.status).not.toBe(200);
      const delBearer = await delTag(trackId, "acoustic", auth(tok));
      expect(delBearer.status).not.toBe(200);
      const delQuery = await delTag(trackId, "acoustic", {}, `?token=${tok}`);
      expect(delQuery.status).not.toBe(200);
    }
    expect((await libraryTags(ownerToken)).get(trackId)).toEqual(["acoustic"]);
  });

  it("rejects a path-like tag with 400", async () => {
    const res = await addTag(trackId, "..", auth(ownerToken));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/invalid tag/i);
  });
  it("rejects an 11th tag and an over-long tag", async () => {
    for (let i = 0; i < 9; i++) expect((await addTag(otherTrackId, `tag${i}`, auth(ownerToken))).status).toBe(200);
    expect((await addTag(otherTrackId, "tag9", auth(ownerToken))).status).toBe(200); // 10th
    const eleventh = await addTag(otherTrackId, "tag10", auth(ownerToken));
    expect(eleventh.status).toBe(400);
    expect(await eleventh.json()).toEqual({ error: "too many tags" });
    // re-adding an existing tag at the cap is fine
    expect((await addTag(otherTrackId, "TAG0", auth(ownerToken))).status).toBe(200);
    const long = await addTag(trackId, "x".repeat(31), auth(ownerToken));
    expect(long.status).toBe(400);
    expect(await long.json()).toEqual({ error: "invalid tag" });
    expect((await addTag(trackId, 5, auth(ownerToken))).status).toBe(400);
    for (let i = 0; i < 10; i++) await delTag(otherTrackId, `tag${i}`, auth(ownerToken));
  });
});

describe("DELETE /tracks/:id/tags/:tag", () => {
  it("removes a tag (case-insensitive) and tolerates an absent one", async () => {
    await addTag(trackId, "temp", auth(ownerToken));
    const res = await delTag(trackId, "TEMP", auth(ownerToken));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { track: { tags: string[] } }).track.tags).toEqual(["acoustic"]);
    expect((await delTag(trackId, "never-there", auth(ownerToken))).status).toBe(200);
  });

  it("removes a tag containing a percent escape, encoded as the web client does", async () => {
    const add = await addTag(trackId, "a%41", auth(ownerToken));
    expect(add.status).toBe(200);
    expect(((await add.json()) as { track: { tags: string[] } }).track.tags).toContain("a%41");
    expect(encodeURIComponent("a%41")).toBe("a%2541");
    const res = await delTag(trackId, "a%41", auth(ownerToken));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { track: { tags: string[] } }).track.tags).not.toContain("a%41");
    expect((await libraryTags(ownerToken)).get(trackId)).not.toContain("a%41");
  });
  it("404s for a stranger and leaves the tag", async () => {
    expect((await delTag(trackId, "acoustic", auth(strangerToken))).status).toBe(404);
    expect((await libraryTags(ownerToken)).get(trackId)).toEqual(["acoustic"]);
  });
});

describe("listings", () => {
  it("GET /tracks carries tags on every row", async () => {
    const tags = await libraryTags(ownerToken);
    expect(tags.get(trackId)).toEqual(["acoustic"]);
    expect(tags.get(otherTrackId)).toEqual([]);
  });

  it("GET /tracks/tags is the caller's locker only, sorted", async () => {
    await addTag(otherTrackId, "zebra", auth(ownerToken));
    await addTag(otherTrackId, "acoustic", auth(ownerToken));
    expect(await lockerTags(ownerToken)).toEqual(["acoustic", "zebra"]);
    expect(await lockerTags(collabToken)).toEqual(["acoustic", "zebra"]);
    expect(await lockerTags(strangerToken)).toEqual(["strangers-tag"]);
    const unauth = await app.request("/tracks/tags", {}, env);
    expect(unauth.status).toBe(401);
  });

  it("deleting a track drops its tags from the locker list", async () => {
    await addTag(otherTrackId, "doomed", auth(ownerToken));
    expect(await lockerTags(ownerToken)).toContain("doomed");
    const res = await app.request(`/tracks/${otherTrackId}`, { method: "DELETE", headers: auth(ownerToken) }, env);
    expect(res.status).toBe(200);
    expect(await lockerTags(ownerToken)).toEqual(["acoustic"]);
  });
});

describe("tags on playlist and share responses", () => {
  type T = { id: string; tags?: string[] };

  it("GET /playlists/:id carries tags for the owner session and a listen token", async () => {
    for (const headers of [auth(ownerToken), auth(listenToken)]) {
      const res = await app.request(`/playlists/${plId}`, { headers }, env);
      expect(res.status).toBe(200);
      const { tracks } = (await res.json()) as { tracks: T[] };
      expect(tracks.find((t) => t.id === trackId)?.tags).toEqual(["acoustic"]);
    }
  });

  it("GET /shares/invite/:token carries tags", async () => {
    const res = await app.request(`/shares/invite/${listenToken}`, {}, env);
    expect(res.status).toBe(200);
    const { tracks } = (await res.json()) as { tracks: T[] };
    expect(tracks.find((t) => t.id === trackId)?.tags).toEqual(["acoustic"]);
  });

  it("never puts tags on /public/v1", async () => {
    const [pub] = await db
      .insert(playlists)
      .values({ ownerId, name: "pub", isPublic: true })
      .returning();
    await db.insert(playlistTracks).values({ playlistId: pub.id, trackId, position: 0 });
    const res = await app.request(`/public/v1/playlists/${pub.id}`, {}, env);
    expect(res.status).toBe(200);
    const { playlist } = (await res.json()) as { playlist: { tracks: object[] } };
    const tracks = playlist.tracks;
    expect(tracks.length).toBeGreaterThan(0);
    for (const t of tracks) expect("tags" in t).toBe(false);
  });
});
