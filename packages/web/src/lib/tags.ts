import type { Track } from "./api";

// Distinct tags across a list, sorted. Derived from the tracks in hand, so a
// tag no track carries any more simply stops being offered.
export function tagsIn(tracks: Track[]): string[] {
  const set = new Set<string>();
  for (const t of tracks) for (const tag of t.tags ?? []) set.add(tag);
  return [...set].sort();
}

// null means no filter and hands back the same array, so callers can keep
// reference equality (memo deps, "is a filter on" checks).
export function filterByTag(tracks: Track[], tag: string | null): Track[] {
  if (tag === null) return tracks;
  return tracks.filter((t) => t.tags?.includes(tag));
}
