// Track tags: normalisation and the two read shapes. Writes live in the route.
import { asc, eq, inArray } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { trackTags, tracks } from "../db/schema.js";

export const MAX_TAGS_PER_TRACK = 10;
export const MAX_TAG_LENGTH = 30;

// trim, lowercase, collapse inner whitespace. Null when not a string or the
// result is outside 1..MAX_TAG_LENGTH characters.
export function normalizeTag(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const tag = raw.trim().toLowerCase().replace(/\s+/g, " ");
  if (tag.length < 1 || tag.length > MAX_TAG_LENGTH) return null;
  return tag;
}

// Tags for a set of tracks in one query. Each list is sorted; untagged tracks
// are absent from the map.
export async function tagsForTracks(db: Database, trackIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (trackIds.length === 0) return out;
  const rows = await db
    .select({ trackId: trackTags.trackId, tag: trackTags.tag })
    .from(trackTags)
    .where(inArray(trackTags.trackId, trackIds))
    .orderBy(asc(trackTags.tag));
  for (const r of rows as { trackId: string; tag: string }[]) {
    const list = out.get(r.trackId);
    if (list) list.push(r.tag);
    else out.set(r.trackId, [r.tag]);
  }
  return out;
}

// Every distinct tag on a locker's tracks, sorted.
export async function tagsInLocker(db: Database, lockerId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ tag: trackTags.tag })
    .from(trackTags)
    .innerJoin(tracks, eq(trackTags.trackId, tracks.id))
    .where(eq(tracks.ownerId, lockerId))
    .orderBy(asc(trackTags.tag));
  return rows.map((r: { tag: string }) => r.tag);
}
