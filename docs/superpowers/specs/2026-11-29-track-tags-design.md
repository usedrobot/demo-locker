# Track tags and tag filter

Date: 2026-11-29. Status: design, awaiting DL's review. Board: work.space card
`53d18bf8-b100-4798-a5c4-285d9de38337` (project Demo Locker).

## Problem

DL keeps one playlist holding several kinds of demo, for example full band
takes and acoustic takes, and wants to flip between them without losing the
playlist's single order. Separate playlists would work today (a track can sit
in several, see the 2026-09-16 spec) but mean keeping two orders in sync by
hand. Nothing in the app filters today: neither Home nor the playlist pages
have search or filter.

## Decisions taken with DL (grilled 2026-11-29)

1. A tag belongs to the track, not to its slot in one playlist. Tag once, it
   shows in every playlist and in the library.
2. Tags and the filter are visible to the owner, collaborators and share-link
   holders (the `/invite/:token` page). They are NOT exposed to the embed
   player or anything under `/public/v1`.
3. Only locker members (owner and collaborators, i.e. a session in the
   track's locker) add or remove tags. Share-link holders, listen or edit,
   can filter but not tag. The share page has the filter, never the editor.
4. One tag at a time: tap a chip to filter, tap it again to clear.
5. With a filter on, playback runs only the filtered tracks, in playlist
   order.
6. Drag-to-reorder is disabled while a filter is on.
7. Tags are free text with autocomplete from tags already used in the locker,
   normalised (trimmed, lowercased, inner whitespace collapsed).
8. Tagging is one track at a time in v1. No multi-select.
9. The same filter appears on the library (Home).
10. `[↓ all]` zips only the tracks the filter shows.

Defaulted by Otari, not asked (DL to confirm in review):

- At most 10 tags per track, each 1 to 30 characters after normalising.
- Filter state lives in component state only, not in the URL; a reload
  clears it.
- The chip row lists the tags present on the tracks in the current list, not
  every tag in the locker, sorted alphabetically.

## Schema: migration 0010

(0009 is `playlist_accent`.)

New table `track_tags`:

| column | type | notes |
|---|---|---|
| track_id | text | FK tracks.id, ON DELETE CASCADE |
| tag | text | not null, normalised |
| added_at | integer (timestamp_ms) | not null, default now |

Primary key `(track_id, tag)`. Index on `tag` is not needed at this size; the
reads are "tags for these track ids".

Pure addition: no backfill, no column drops. Deploy order still matters (the
worker must not run ahead of its migration, see the runbook gotcha), so apply
the migration before deploying the worker. Mirror the file into
`packages/cli/assets/migrations/`. Drizzle schema in
`packages/api/src/db/schema.ts` gains `trackTags`.

## API

### Reads

A helper `tagsForTracks(db, trackIds): Map<string, string[]>` in
`packages/api/src/lib/` (beside `playlistIdsForTracks`), one query per page.

Track objects gain `tags: string[]` (sorted) in:

- `GET /tracks` (library, session only)
- `GET /playlists/:id` (session or share token)
- `GET /shares/invite/:token` (share page)
- the `PATCH /tracks/:id` response, and the new tag routes below

`publicTrack()` takes `tags` through its options bag like `playlistIds` and
`plays`; absent means the key is omitted.

Not in `GET /public/v1/playlists/:id` (`routes/public.ts`). A test asserts the
public response has no `tags` key, so a later refactor of `publicTrack` can't
leak them to the embed.

`GET /tracks/tags` (session only): every distinct tag in the caller's locker,
for autocomplete.

### Writes

- `POST /tracks/:id/tags` body `{ tag }`. `requireAuth`; the track must be in
  the caller's locker (`track.ownerId === lockerIdOf(user)`), else 404, the
  same gate `PATCH /tracks/:id` uses. Normalises; 400 if empty or over 30
  chars; 400 if the track already has 10. Adding an existing tag is 200 with
  no change. Returns the updated track.
- `DELETE /tracks/:id/tags/:tag`. Same gate. Removing a tag the track lacks
  is 200. Returns the updated track.

A share token alone never passes these: `requireAuth` needs a session. Tests
cover a listen token and an edit token both getting 401 or 404.

Any collaborator may tag any track in the locker (not only their own
uploads), matching rename. Delete stays stricter, unchanged.

OpenAPI (`docs/openapi.json`) gains the three routes and the `tags` field.

## Web

`packages/web/src/`.

- `lib/api.ts`: `Track.tags?: string[]`; `tracks.addTag`, `tracks.removeTag`,
  `tracks.allTags`.
- `components/TagFilter.tsx` (new): chip row from the tags on the given
  tracks, single selection, tap again to clear. Renders nothing when no track
  has a tag. Pure; owns no data.
- `components/TrackList.tsx`: shows a track's tags small and dim on the row.
  A "tags" item in the row menu opens an inline editor (input with
  autocomplete from `allTags`, removable chips), shown only when the page says
  the viewer can tag. Takes a `reorderEnabled` prop; when false the drag
  handles are hidden and drag is inert.
- `pages/PlaylistView.tsx`, `pages/Home.tsx`: hold `activeTag`; render
  `TagFilter` above `TrackList`; pass the filtered list to `TrackList`,
  `player.setPlaylist` and `DownloadAllButton`; `reorderEnabled` false while
  `activeTag` is set; tag editor enabled only for a locker session.
- `pages/Invite.tsx` (share page): `TagFilter` and the filtered queue and zip,
  same as PlaylistView. No tag editor, whatever the share's permission.
  Reorder for edit links is off while filtered, same rule.

Queue behaviour: changing the filter while a track is playing keeps the
current track playing; next/previous then move through the filtered list. If
the playing track is filtered out, it finishes and playback stops at its end
rather than jumping. Measured in `lib/audio.ts`: `setPlaylist` sets
`currentIndex = -1` for a queue without the loaded track, and `ended` only
advances when `currentIndex >= 0`. Pressing next from that state starts the
first filtered track.

## Embed player

No change. `routes/public.ts` stays untagged; the player package needs no
release.

## Testing

API (vitest, `packages/api`):

- Member adds, re-adds (no dup), removes a tag; normalisation; 30-char and
  10-tag limits.
- Collaborator can tag another member's upload.
- Listen-token and edit-token holders cannot add or remove tags.
- Wrong-locker session gets 404.
- `tags` present on library, playlist and invite responses; absent from
  `/public/v1/playlists/:id`.
- Deleting a track drops its tags (cascade).

Web (vitest, `packages/web`):

- `TagFilter` selects, clears, hides when untagged.
- PlaylistView: filtering narrows the list, the queue and the zip input;
  reorder disabled while filtered.
- Invite: filter present, tag editor absent for listen and edit links.

## Rollout

1. Branch off `main`.
2. Export the dlisok and aseward D1s before applying 0010. Purely additive,
   so the check is that existing table row counts are unchanged.
3. CLI release (DL tags), then upgrade both lockers per the runbook.
4. Verify on dlisok: tag a track, filter in PlaylistView, Home and a share
   link; confirm the dlisok.com embed response has no `tags`.
