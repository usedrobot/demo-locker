import { Hono, type Context } from "hono";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "../db/index.js";
import { trackTags, tracks } from "../db/schema.js";
import { requireAuth } from "../lib/session.js";
import {
  requestCanAccessTrack,
  requestCanUploadToPlaylist,
  requestSessionUserId,
} from "../lib/playlist-access.js";
import { addTrackToPlaylist, playlistIdsForTracks } from "../lib/playlist-membership.js";
import { recordPlay, playCountsForTracks } from "../lib/plays.js";
import { MAX_TAGS_PER_TRACK, normalizeTag, tagsForTracks, tagsInLocker } from "../lib/tags.js";
import { lockerIdOf, lockerIdForUserId, isLockerOwner } from "../lib/locker.js";
import { buildStreamResponse } from "../lib/stream-response.js";
import { publicTrack, type TrackRow } from "../lib/public-track.js";
import { resolveDisplayNames } from "../lib/display-name.js";
import { getLimits, isLimited } from "../lib/limits.js";
import { INERT_CONTENT_HEADERS, safeAudioType } from "../lib/media-type.js";
import type { Env } from "../types.js";

const tracksRouter = new Hono<Env>();

// Upload a track — receives the file directly, stores in R2.
// Auth: a session (library or own-playlist uploads), OR an "edit" share token
// for the target playlist (collaborator uploads — attributed to the owner).
tracksRouter.post("/upload", async (c) => {
  const formData = await c.req.formData();
  const file = formData.get("file") as File | null;
  const streamFile = formData.get("stream") as File | null;
  const playlistId = formData.get("playlistId") as string | null;
  const customTitle = formData.get("title") as string | null;
  const waveformData = formData.get("waveformData") as string | null;
  const durationRaw = formData.get("duration") as string | null;
  const duration = durationRaw ? parseFloat(durationRaw) : null;

  // playlistId is optional — without it the track lands in the user's library
  if (!file) {
    return c.json({ error: "file required" }, 400);
  }

  const db = getDb(c.env.DB);
  const bucket = c.env.DEMOS_BUCKET;
  const limits = getLimits(c.env);

  const uploadBytes = file.size + (streamFile?.size ?? 0);
  if (file.size > limits.maxUploadBytes) {
    return c.json(
      { error: `file exceeds the ${limits.maxUploadBytes} byte upload limit` },
      413
    );
  }

  // Who is acting, if anyone. Null for an anonymous edit-share holder — they
  // are not a user and have no id to record.
  const actingUserId = await requestSessionUserId(c);
  // Which locker that session belongs to — resolved once, because the library
  // branch below needs it as the ownerId and the attribution below needs it to
  // compare against whichever locker this upload actually landed in.
  const actingLockerId = actingUserId ? await lockerIdForUserId(db, actingUserId) : null;

  let ownerId: string | null = null;
  if (playlistId) {
    // owner session or collaborator session — both resolve to the locker
    // owner's id. An edit share token is NOT enough: it grants re-arranging
    // this playlist, not writing new files into the locker.
    ownerId = await requestCanUploadToPlaylist(c, playlistId);
    if (!ownerId) {
      return c.json({ error: "not found" }, 404);
    }
  } else {
    // library upload — session required. ownerId is the LOCKER, not the
    // uploader: a collaborator's library upload belongs to the owner's
    // library, exactly as a playlist upload does. actingUserId carries who.
    if (!actingUserId || !actingLockerId) {
      return c.json({ error: "unauthorized" }, 401);
    }
    ownerId = actingLockerId;
  }

  // WHO to credit — not simply "whoever is signed in".
  //
  // This is now belt to the gates' braces, and is kept deliberately. Both
  // branches above already require the caller's locker to BE `ownerId`, so
  // this ternary should always take its left side today. It exists because
  // that was not always true: the route used to admit an edit-share token, and
  // the token and the session are resolved independently, so a signed-in
  // account from ANOTHER locker could reach this insert by sending both.
  // Recording their id put an outsider's self-chosen display name (settable to
  // a bandmate's) permanently onto the band's attribution with no remedy —
  // DELETE /collab/members/:id only matches accounts inside the locker, and
  // nothing else rewrites uploaded_by.
  //
  // The gate closing is what fixed that; this line is what keeps it fixed if
  // some future caller re-opens a non-member path into this insert. Removing
  // it because "the check above already covers it" is exactly the edit that
  // would make the old bug reachable again, silently.
  const uploadedBy = actingLockerId === ownerId ? actingUserId : null;

  // Enforced here rather than trusted from config: MAX_STORAGE_BYTES was read
  // from the env and surfaced in the docs for four releases without a single
  // call site, so an operator who set it believed uploads were capped when
  // nothing was checking. Rows uploaded before size_bytes existed count as 0 —
  // the quota starts measuring from here rather than guessing at history.
  if (isLimited(limits.maxStorageBytes)) {
    const [used] = await db
      .select({ total: sql<number>`coalesce(sum(${tracks.sizeBytes}), 0)` })
      .from(tracks)
      .where(eq(tracks.ownerId, ownerId));
    if (Number(used?.total ?? 0) + uploadBytes > limits.maxStorageBytes) {
      return c.json(
        { error: "this instance's storage limit is full" },
        413
      );
    }
  }

  const key = `${playlistId ?? "library"}/${crypto.randomUUID()}/${file.name}`;

  // store original in R2
  await bucket.put(key, file.stream(), {
    httpMetadata: { contentType: file.type || "audio/mpeg" },
  });

  // A pre-encoded streaming rendition, produced in the browser at upload time.
  // Optional by design: if the browser couldn't decode or encode the file we
  // store the original alone and stream it directly, exactly as before.
  let streamKey = key;
  if (streamFile) {
    streamKey = `${key}.stream.m4a`;
    await bucket.put(streamKey, streamFile.stream(), {
      httpMetadata: { contentType: streamFile.type || "audio/mp4" },
    });
  }

  const title =
    (customTitle && customTitle.trim()) ||
    file.name.replace(/\.[^.]+$/, "");
  const [track] = await db
    .insert(tracks)
    .values({
      ownerId,
      title,
      originalKey: key,
      streamKey,
      waveformData: waveformData || null,
      duration: duration && isFinite(duration) ? duration : null,
      sizeBytes: uploadBytes,
      uploadedBy,
    })
    .returning();

  // Membership is a join row, written after the track exists.
  if (playlistId) {
    await addTrackToPlaylist(db, playlistId, track.id);
  }

  const names = await resolveDisplayNames(db, actingUserId, ownerId, [track.uploadedBy]);
  return c.json({ track: publicTrack(track, actingUserId, names) }, 201);
});

// List the locker's whole track library (every upload, in or out of
// playlists) — the owner's own uploads plus any collaborator's.
tracksRouter.get("/", requireAuth, async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get("user");
  const rows = await db
    .select()
    .from(tracks)
    .where(eq(tracks.ownerId, lockerIdOf(user)))
    .orderBy(desc(tracks.uploadedAt));
  // The reader is a locker member, but not necessarily the uploader of every
  // row here — a locker can hold several collaborators, and none of them may
  // learn each other's user id. publicTrack answers "is this mine" instead,
  // and carries a resolved NAME for whose it is — one lookup for the whole
  // page, not one per row (lib/display-name.ts).
  const names = await resolveDisplayNames(
    db,
    user.id,
    lockerIdOf(user),
    rows.map((t: TrackRow) => t.uploadedBy)
  );
  // Which playlists each track is in, so the client can filter an add picker
  // and show membership without a request per track.
  const membership = await playlistIdsForTracks(db, rows.map((t: TrackRow) => t.id));
  // Total plays per track, everywhere (lib/plays.ts).
  const playCounts = await playCountsForTracks(db, rows.map((t: TrackRow) => t.id));
  const tagMap = await tagsForTracks(db, rows.map((t: TrackRow) => t.id));
  return c.json({
    tracks: rows.map((t: TrackRow) =>
      publicTrack(t, user.id, names, {
        playlistIds: membership.get(t.id) ?? [],
        plays: playCounts.get(t.id) ?? 0,
        tags: tagMap.get(t.id) ?? [],
      })
    ),
  });
});

// Every distinct tag in the caller's locker, for the library's filter chips.
// Registered before any /:id route so "tags" is never read as a track id.
tracksRouter.get("/tags", requireAuth, async (c) => {
  const db = getDb(c.env.DB);
  return c.json({ tags: await tagsInLocker(db, lockerIdOf(c.get("user"))) });
});

// Record a play. The client posts this once when playback of a track starts;
// the stream route cannot count because <audio> issues many Range requests
// per listen. Gated exactly like /stream: a locker session or a share token
// for a playlist the track is in. Body: { playlistId?: string } — the
// playlist the queue was playing from, or absent for the library. Public
// playlists have an anonymous twin at /public/v1/tracks/:id/plays.
tracksRouter.post("/:id/plays", async (c) => {
  const trackId = c.req.param("id");
  const db = getDb(c.env.DB);

  const [track] = await db.select().from(tracks).where(eq(tracks.id, trackId)).limit(1);
  if (!track) return c.json({ error: "not found" }, 404);
  if (!(await requestCanAccessTrack(c, track))) {
    return c.json({ error: "not found" }, 404);
  }

  const body = await c.req.json().catch(() => ({}));
  const playlistId = typeof body?.playlistId === "string" ? body.playlistId : null;
  await recordPlay(db, trackId, playlistId);
  return c.json({ ok: true }, 201);
});

// Stream a track from R2 — gated by any playlist the track is in, or by a
// locker session (lib/playlist-access.ts requestCanAccessTrack). <audio> can't
// send an Authorization header, so a `?token=` query param (session OR share
// token) is also accepted. Public playlists stream anonymously via the
// separate /public/v1/tracks/:id/stream route.
tracksRouter.get("/:id/stream", async (c) => {
  const trackId = c.req.param("id");
  const db = getDb(c.env.DB);

  const [track] = await db
    .select()
    .from(tracks)
    .where(eq(tracks.id, trackId))
    .limit(1);

  if (!track || !track.streamKey) {
    return c.json({ error: "not found" }, 404);
  }

  if (!(await requestCanAccessTrack(c, track))) {
    return c.json({ error: "not found" }, 404);
  }

  return buildStreamResponse(
    c.req.header("Range"),
    c.env.DEMOS_BUCKET,
    track.streamKey,
    "private, max-age=3600"
  );
});

// Builds an RFC 6266-compliant Content-Disposition header for an arbitrary
// (user-controlled) filename. `Headers`/`Response` header values must be
// valid ByteStrings — any codepoint above 0x7E throws — so a raw filename
// with emoji, CJK, or other non-Latin1 characters (all common in uploaded
// track titles) would crash the response entirely. Control characters (e.g.
// a bare newline) would either throw or, if they didn't, inject extra header
// syntax. We therefore emit BOTH parameters: an ASCII-sanitized `filename=`
// for old clients, and an RFC 5987 percent-encoded `filename*=UTF-8''...`
// carrying the real name for everything else.
export function contentDispositionHeader(filename: string): string {
  const asciiFallback =
    filename
      // eslint-disable-next-line no-control-regex -- deliberately stripping C0/C1 control chars
      .replace(/[\x00-\x1f\x7f-\uffff]/g, "")
      .replace(/["\\]/g, "")
      .trim() || "download";
  const encoded = encodeURIComponent(filename);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

// The original upload, byte-for-byte. Gated identically to /stream: the
// streaming rendition is lossy, so this is the only way back to the master —
// and originalKey is referenced nowhere else outside the delete path.
tracksRouter.get("/:id/download", async (c) => {
  const trackId = c.req.param("id");
  const db = getDb(c.env.DB);

  const [track] = await db
    .select()
    .from(tracks)
    .where(eq(tracks.id, trackId))
    .limit(1);

  if (!track) {
    return c.json({ error: "not found" }, 404);
  }

  if (!(await requestCanAccessTrack(c, track))) {
    return c.json({ error: "not found" }, 404);
  }

  const object = await c.env.DEMOS_BUCKET.get(track.originalKey);
  if (!object) {
    return c.json({ error: "not found" }, 404);
  }

  const filename = track.originalKey.split("/").pop() ?? "download";
  return new Response(object.body, {
    headers: {
      ...INERT_CONTENT_HEADERS,
      "Content-Type": safeAudioType(object.httpMetadata?.contentType),
      "Content-Disposition": contentDispositionHeader(filename),
      "Cache-Control": "private, max-age=3600",
    },
  });
});

// Rename a track. Body: { title }. Any member of the track's locker may
// rename it, as with playlists — a title is not destructive, so the
// uploaded-by narrowing that guards DELETE does not apply.
//
// The route used to move a track between playlists, retired by the
// playlist_tracks migration: membership is added and removed per playlist via
// POST/DELETE /playlists/:id/tracks. A body that still carries playlistId gets
// 410 rather than a silent no-op, so a stale web bundle fails with a message.
tracksRouter.patch("/:id", requireAuth, async (c) => {
  const body = (await c.req.json().catch(() => null)) as { title?: unknown; playlistId?: unknown } | null;
  if (body && "playlistId" in body) {
    return c.json({ error: "moved: use POST/DELETE /playlists/:id/tracks" }, 410);
  }
  const title = typeof body?.title === "string" ? body.title.trim() : "";
  if (!title) return c.json({ error: "title required" }, 400);

  const trackId = c.req.param("id");
  const db = getDb(c.env.DB);
  const user = c.get("user");
  const lockerId = lockerIdOf(user);

  const [track] = await db
    .select()
    .from(tracks)
    .where(eq(tracks.id, trackId))
    .limit(1);
  // Wrong locker entirely — non-enumerable, same 404 a missing row gets.
  if (!track || track.ownerId !== lockerId) {
    return c.json({ error: "not found" }, 404);
  }

  const [updated] = await db
    .update(tracks)
    .set({ title })
    .where(eq(tracks.id, trackId))
    .returning();
  const names = await resolveDisplayNames(db, user.id, lockerId, [updated.uploadedBy]);
  const membership = await playlistIdsForTracks(db, [updated.id]);
  const playCounts = await playCountsForTracks(db, [updated.id]);
  const tagMap = await tagsForTracks(db, [updated.id]);
  return c.json({
    track: publicTrack(updated, user.id, names, {
      playlistIds: membership.get(updated.id) ?? [],
      plays: playCounts.get(updated.id) ?? 0,
      tags: tagMap.get(updated.id) ?? [],
    }),
  });
});

// Tags are written only by a session in the track's locker (owner or
// collaborator). requireAuth means a share token, listen or edit, is a 401
// here, and the ownerId check is the same non-enumerable 404 as PATCH /:id.
async function tagResponse(
  c: Context<Env>,
  db: ReturnType<typeof getDb>,
  track: TrackRow
) {
  const user = c.get("user");
  const names = await resolveDisplayNames(db, user.id, lockerIdOf(user), [track.uploadedBy]);
  const membership = await playlistIdsForTracks(db, [track.id]);
  const playCounts = await playCountsForTracks(db, [track.id]);
  const tagMap = await tagsForTracks(db, [track.id]);
  return c.json({
    track: publicTrack(track, user.id, names, {
      playlistIds: membership.get(track.id) ?? [],
      plays: playCounts.get(track.id) ?? 0,
      tags: tagMap.get(track.id) ?? [],
    }),
  });
}

// Add a tag. Body: { tag }. Re-adding an existing tag is a 200 no-op.
tracksRouter.post("/:id/tags", requireAuth, async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get("user");
  const [track] = await db.select().from(tracks).where(eq(tracks.id, c.req.param("id"))).limit(1);
  if (!track || track.ownerId !== lockerIdOf(user)) {
    return c.json({ error: "not found" }, 404);
  }
  const body = (await c.req.json().catch(() => null)) as { tag?: unknown } | null;
  const tag = normalizeTag(body?.tag);
  if (!tag) return c.json({ error: "invalid tag" }, 400);

  const existing = (await tagsForTracks(db, [track.id])).get(track.id) ?? [];
  if (!existing.includes(tag)) {
    if (existing.length >= MAX_TAGS_PER_TRACK) {
      return c.json({ error: "too many tags" }, 400);
    }
    await db.insert(trackTags).values({ trackId: track.id, tag }).onConflictDoNothing();
  }
  return tagResponse(c, db, track);
});

// Remove a tag. The URL segment is normalised like a body tag; an absent tag
// is a 200.
tracksRouter.delete("/:id/tags/:tag", requireAuth, async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get("user");
  const [track] = await db.select().from(tracks).where(eq(tracks.id, c.req.param("id"))).limit(1);
  if (!track || track.ownerId !== lockerIdOf(user)) {
    return c.json({ error: "not found" }, 404);
  }
  let raw = c.req.param("tag");
  try {
    raw = decodeURIComponent(raw);
  } catch {
    // malformed escape: fall through with the raw segment
  }
  const tag = normalizeTag(raw);
  if (tag) {
    await db.delete(trackTags).where(and(eq(trackTags.trackId, track.id), eq(trackTags.tag, tag)));
  }
  return tagResponse(c, db, track);
});

// Delete a track. The locker owner may delete anything in their locker; a
// collaborator may only delete their own upload.
tracksRouter.delete("/:id", requireAuth, async (c) => {
  const trackId = c.req.param("id");
  const db = getDb(c.env.DB);
  const user = c.get("user");
  const lockerId = lockerIdOf(user);

  const [track] = await db
    .select()
    .from(tracks)
    .where(eq(tracks.id, trackId))
    .limit(1);

  // Wrong locker entirely — non-enumerable, same 404 a missing row gets.
  if (!track || track.ownerId !== lockerId) {
    return c.json({ error: "not found" }, 404);
  }

  // Deleting a track erases the lossless master from the bucket with no undo,
  // so a collaborator may only ever destroy their own upload. A null
  // uploadedBy predates attribution (or its uploader has been removed, the FK
  // being ON DELETE SET NULL, or the upload came from an anonymous edit-share
  // holder) and reads as the owner's — which means a collaborator may not
  // touch it. Fail closed: this runs before any bucket delete.
  if (!isLockerOwner(user) && track.uploadedBy !== user.id) {
    return c.json({ error: "not found" }, 404);
  }

  // delete from R2
  await c.env.DEMOS_BUCKET.delete(track.originalKey);
  if (track.streamKey && track.streamKey !== track.originalKey) {
    await c.env.DEMOS_BUCKET.delete(track.streamKey);
  }

  await db.delete(tracks).where(eq(tracks.id, trackId));
  return c.json({ ok: true });
});

export default tracksRouter;
