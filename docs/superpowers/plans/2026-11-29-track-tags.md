# Track Tags Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Locker members tag demos; everyone who can open a playlist (members and share-link holders) filters it, and the library, by one tag.

**Architecture:** A `track_tags` join table (migration 0010). Tags ride on the existing track serializer (`publicTrack` extras) for the library, playlist and share-invite responses only, never `/public/v1`. Two member-only write routes. On the web, a pure `TagFilter` chip row plus a `TagEditor`, wired into PlaylistView, Invite (filter only) and Home.

**Tech Stack:** Hono, Drizzle (D1 / better-sqlite3), vitest, React 19, happy-dom.

**Spec:** `docs/superpowers/specs/2026-11-29-track-tags-design.md`

## Global Constraints

- Tag normalisation: trim, lowercase, collapse inner whitespace to one space. Valid length after normalising: 1 to 30 characters.
- At most 10 tags per track.
- Tags NEVER appear in any `/public/v1/*` response.
- Only a session in the track's locker (`track.ownerId === lockerIdOf(user)`) may write tags. Share tokens (listen or edit) never write tags.
- One active tag at a time. While a tag is active: list, player queue and `[↓ all]` use the filtered tracks; drag-to-reorder is off.
- Migration must be applied before the worker deploys (runbook gotcha). Mirror the SQL into `packages/cli/assets/migrations/`.
- Web tests run on Node 24: `export PATH=~/.nvm/versions/node/v24.22.1/bin:$PATH`. Run `npx tsc -b` after adding any test file; vitest does not typecheck. Web tests can't use `node:fs`.

## Review Focus

1. A tag typed with mixed case or extra spaces ("  Full   Band ") must land as `full band` and not create a duplicate of an existing tag. Pinned in Task 1 (`normalizeTag`) and Task 2 (re-add returns no duplicate).
2. A share-link holder with an EDIT link (who can upload and reorder) must still be refused tag writes. Pinned in Task 2.
3. Filtering while a track plays: the playing track keeps playing; if filtered out, playback stops when it ends (measured in `lib/audio.ts`: `setPlaylist` sets `currentIndex = -1`, and `ended` only advances when `currentIndex >= 0`). `next()` from that state starts the first filtered track. Pinned in Task 6.
4. Deleting a track removes its tags, and the chip for a tag no track carries any more disappears. Pinned in Task 2 (cascade) and Task 4 (`tagsIn`).
5. The active tag no longer exists in the list (last track carrying it untagged or removed): the filter must clear itself, not show an empty list with drag disabled. Pinned in Task 6.

---

### Task 1: Schema, migration 0010, tag helpers

**Files:**
- Modify: `packages/api/src/db/schema.ts` (add `trackTags` after `playlistTracks`)
- Create: `packages/api/src/db/migrations/0010_track_tags.sql` (+ drizzle `meta/` snapshot and journal entry), copy SQL to `packages/cli/assets/migrations/0010_track_tags.sql`
- Create: `packages/api/src/lib/tags.ts`
- Test: `packages/api/src/lib/tags.test.ts`

**Interfaces:**
- Produces:
  - `trackTags` table: `trackId` (text, FK tracks.id cascade), `tag` (text not null), `addedAt` (timestamp_ms, default now), PK `(trackId, tag)`.
  - `MAX_TAGS_PER_TRACK = 10`, `MAX_TAG_LENGTH = 30`
  - `normalizeTag(raw: unknown): string | null` — null when not a string or outside 1..30 after normalising.
  - `tagsForTracks(db: Database, trackIds: string[]): Promise<Map<string, string[]>>` — each list sorted; empty input does no query.
  - `tagsInLocker(db: Database, lockerId: string): Promise<string[]>` — distinct, sorted.

- [ ] **Step 1: Write failing tests** in `tags.test.ts` (same sqlite setup as `routes/plays.test.ts`, seed with `seedTrack`):
  - `normalizeTag("  Full   Band ") === "full band"`; `normalizeTag("") === null`; `normalizeTag("x".repeat(31)) === null`; `normalizeTag("x".repeat(30))` is the 30-char string; `normalizeTag(5) === null`.
  - `tagsForTracks` returns sorted tags per track, omits untagged tracks, returns an empty map for `[]`.
  - `tagsInLocker` returns distinct sorted tags only from tracks whose `ownerId` is that locker.
  - Deleting a track row removes its `track_tags` rows.
- [ ] **Step 2: Run** `npx vitest run src/lib/tags.test.ts` in `packages/api`. Expected: FAIL (module missing).
- [ ] **Step 3: Add the table** to `schema.ts`, then generate: `cd packages/api && npx drizzle-kit generate --name track_tags`. Check the SQL is only a `CREATE TABLE track_tags` (no changes to other tables) and the file is `0010_track_tags.sql`. Copy it to `packages/cli/assets/migrations/`.
- [ ] **Step 4: Implement** `lib/tags.ts`.
- [ ] **Step 5: Run** the test file; expected PASS. Run the whole api suite (`npx vitest run`); expected all green (sqlite test DB applies the new migration).
- [ ] **Step 6: Commit** `feat(api): track_tags table and tag helpers (migration 0010)`

### Task 2: Tag write routes, tags on library and track responses

**Files:**
- Modify: `packages/api/src/lib/public-track.ts:118` (`TrackExtras` gains `tags?: string[]`; `publicTrack` passes it through only when present)
- Modify: `packages/api/src/routes/tracks.ts` (library `GET /`, `PATCH /:id` response, new routes)
- Test: `packages/api/src/routes/tags.test.ts`

**Interfaces:**
- Consumes: Task 1 helpers.
- Produces (HTTP):
  - `GET /tracks` → each track has `tags: string[]`.
  - `GET /tracks/tags` (requireAuth) → `{ tags: string[] }` for the caller's locker. Register it BEFORE any `/:id` route so `tags` isn't read as an id.
  - `POST /tracks/:id/tags` body `{ tag }` (requireAuth) → `200 { track }` with `tags`. 404 wrong locker / missing; 400 `{ error: "invalid tag" }` for a bad tag; 400 `{ error: "too many tags" }` when the track already has 10 and the tag is new. Re-adding an existing tag: 200, unchanged (use insert ... on conflict do nothing).
  - `DELETE /tracks/:id/tags/:tag` (requireAuth) → `200 { track }`. Normalise the URL param (decodeURIComponent then `normalizeTag`). Missing tag: 200.
  - Every returned track in these routes is built with `publicTrack(..., { playlistIds, plays, tags })` like `PATCH /:id`.

- [ ] **Step 1: Write failing tests** in `tags.test.ts` (setup like `plays.test.ts`: owner, a collaborator, a stranger in another locker, one playlist with a listen share and an edit share):
  - owner adds `"Acoustic"` → response track `tags` equals `["acoustic"]`; adding `" ACOUSTIC "` again → still `["acoustic"]`.
  - collaborator can tag a track the owner uploaded (200).
  - stranger session → 404; no auth → 401.
  - listen-share token and edit-share token (sent the way share tests send them) → not 200, and the track's tags are unchanged.
  - 11th distinct tag → 400 `too many tags`; 31-char tag → 400 `invalid tag`.
  - DELETE `/tracks/:id/tags/Acoustic` removes it; deleting an absent tag → 200.
  - `GET /tracks` carries `tags` on every row (`[]` for untagged).
  - `GET /tracks/tags` returns the locker's distinct tags sorted, not the stranger's.
  - after `DELETE /tracks/:id`, its tag no longer appears in `GET /tracks/tags`.
- [ ] **Step 2: Run**; expected FAIL (404s on the new routes).
- [ ] **Step 3: Implement** the extras field and routes.
- [ ] **Step 4: Run** `npx vitest run` (whole api suite) and `npx tsc --noEmit`; expected green.
- [ ] **Step 5: Commit** `feat(api): member-only tag add/remove and tags on library tracks`

### Task 3: Tags on playlist and share responses, never public; OpenAPI

**Files:**
- Modify: `packages/api/src/routes/playlists.ts:90-133` (`GET /:id`)
- Modify: `packages/api/src/routes/shares.ts:237-300` (`GET /invite/:token`)
- Modify: `docs/openapi.json` (track schema `tags`; the three routes from Task 2)
- Test: add to `packages/api/src/routes/tags.test.ts`

**Interfaces:**
- Consumes: `tagsForTracks` (Task 1), `TrackExtras.tags` (Task 2).
- Produces: `tags: string[]` on tracks from `GET /playlists/:id` (session and share token) and `GET /shares/invite/:token`. `routes/public.ts` is NOT touched.

- [ ] **Step 1: Write failing tests:**
  - owner session `GET /playlists/:id` → tagged track has `tags: ["acoustic"]`.
  - listen-share token `GET /playlists/:id` → same `tags`.
  - `GET /shares/invite/:token` → tracks carry `tags`.
  - make the playlist public; `GET /public/v1/playlists/:id` → every track object has NO `tags` key (`expect("tags" in t).toBe(false)`).
- [ ] **Step 2: Run**; expected FAIL on the first three, PASS on the public one.
- [ ] **Step 3: Implement** (one `tagsForTracks` call per response). Update `docs/openapi.json`: `tags` array of strings on the track schema used by `/tracks`, `/playlists/{id}`, `/shares/invite/{token}` (not the public one); add `GET /tracks/tags`, `POST /tracks/{id}/tags`, `DELETE /tracks/{id}/tags/{tag}` with their 200/400/401/404.
- [ ] **Step 4: Run** the api suite and `npx tsc --noEmit`; `node -e "JSON.parse(require('fs').readFileSync('docs/openapi.json','utf8'))"` from repo root. Expected green / no error.
- [ ] **Step 5: Commit** `feat(api): tags on playlist and share responses, kept off public/v1`

### Task 4: Web API client, filter helpers, TagFilter

**Files:**
- Modify: `packages/web/src/lib/api.ts` (`Track.tags?: string[]` at line ~186; client methods)
- Create: `packages/web/src/lib/tags.ts`
- Create: `packages/web/src/components/TagFilter.tsx`
- Test: `packages/web/src/lib/tags.test.ts`, `packages/web/src/components/TagFilter.test.tsx`

**Interfaces:**
- Produces:
  - `tracks.addTag(id: string, tag: string): Promise<{ track: Track }>`, `tracks.removeTag(id: string, tag: string): Promise<{ track: Track }>` (encodeURIComponent the tag), `tracks.allTags(): Promise<{ tags: string[] }>`.
  - `tagsIn(tracks: Track[]): string[]` — distinct, sorted.
  - `filterByTag(tracks: Track[], tag: string | null): Track[]` — `tag === null` returns the same array instance.
  - `<TagFilter tags: string[]; active: string | null; onChange: (tag: string | null) => void />` — renders nothing when `tags` is empty; one button per tag with `aria-pressed`; clicking the active tag calls `onChange(null)`, another tag `onChange(tag)`. Style in the existing bracket idiom (`[acoustic]`), active tag in the accent colour.

- [ ] **Step 1: Write failing tests:** `tagsIn` dedupes and sorts across tracks and ignores tracks with no `tags`; `filterByTag(ts, null) === ts`; `filterByTag` keeps order. TagFilter (PlayCount.test.tsx style): empty → `textContent === ""`; clicking `[acoustic]` calls `onChange("acoustic")`; clicking it when active calls `onChange(null)`; active button has `aria-pressed="true"`.
- [ ] **Step 2: Run** `npx vitest run src/lib/tags.test.ts src/components/TagFilter.test.tsx` in `packages/web`; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** tests and `npx tsc -b`; expected PASS.
- [ ] **Step 5: Commit** `feat(web): tag filter chips and client methods`

### Task 5: TagEditor and TrackList changes

**Files:**
- Create: `packages/web/src/components/TagEditor.tsx`
- Modify: `packages/web/src/components/TrackList.tsx:27-42` (props) and the row render
- Test: `packages/web/src/components/TagEditor.test.tsx`, extend `TrackList.test.tsx`

**Interfaces:**
- Consumes: Task 4 client methods.
- Produces:
  - `<TagEditor track: Track; suggestions: string[]; onChange: (track: Track) => void />` — removable chips (`[acoustic ×]`) calling `tracks.removeTag`; a text input with a `<datalist>` of `suggestions` that calls `tracks.addTag` on Enter and clears; on success calls `onChange(updated)`; on a refused write shows the server's error inline and keeps the input text.
  - TrackList props gain: `canTag?: boolean`, `tagSuggestions?: string[]`, `onTrackChange?: (track: Track) => void`. Rows show `track.tags` small and dim. When `canTag`, each row has a `[#]` control (beside `[x]`, `stopPropagation` like `[x]`) that toggles a `TagEditor` under the row.
  - Reorder: unchanged prop `onReorder`; callers pass `undefined` while filtered, which already hides handles (TrackList.tsx:29-31). No new prop needed.

- [ ] **Step 1: Write failing tests:** TagEditor with a mocked `tracks` client: Enter on "Acoustic" calls `addTag(id, "Acoustic")` and `onChange` with the returned track; clicking `[acoustic ×]` calls `removeTag`; a rejected `addTag` shows its message and does not call `onChange`. TrackList: tags render on the row; `[#]` absent when `canTag` is falsy; present and opens the editor when true; clicking `[#]` does not trigger `onSelect`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** web suite (`npx vitest run`) and `npx tsc -b`; expected green.
- [ ] **Step 5: Commit** `feat(web): tag editor on track rows`

### Task 6: Wire PlaylistView, Invite and Home

**Files:**
- Modify: `packages/web/src/pages/PlaylistView.tsx` (state ~25, setPlaylist 193/226/234, DownloadAllButton 417, TrackList 477)
- Modify: `packages/web/src/pages/Invite.tsx` (setPlaylist 50/75/83, DownloadAllButton 130, TrackList 141)
- Modify: `packages/web/src/pages/Home.tsx` (`playLibraryTrack` 233-241, library rows 814+)
- Test: `packages/web/src/pages/PlaylistView.tags.test.tsx`, `packages/web/src/pages/Invite.tags.test.tsx`, extend `Home.test.tsx`

**Interfaces:**
- Consumes: Tasks 4-5.
- Each page holds `const [activeTag, setActiveTag] = useState<string | null>(null)` and `const shown = filterByTag(tracks, activeTag)`.
  - `shown` goes to TrackList, DownloadAllButton and every `player.setPlaylist` call (including reorder rollback).
  - Whenever `activeTag` changes, call `player.setPlaylist(shown, <same id as today>)` so the queue follows the view (Review Focus 3).
  - When `activeTag` is set and not in `tagsIn(tracks)`, reset it to null (Review Focus 5).
  - `onReorder` is passed only when today's condition holds AND `activeTag === null`.
- PlaylistView: `canTag = canManage`; suggestions from `tracks.allTags()` loaded once when `canManage`; `onTrackChange` replaces the track in `tracks` state.
- Invite: TagFilter only. Never pass `canTag`, whatever `permission` is.
- Home: TagFilter above the library; `playLibraryTrack` queues the filtered library; each library row shows tags and a `[#]` toggling `TagEditor` (Home rows are inline, not TrackList), `stopPropagation` so it doesn't start playback.

- [ ] **Step 1: Write failing tests** (mock `api` and `player` the way `PlaylistView.owner.test.tsx` / `Home.test.tsx` do):
  - PlaylistView with tracks tagged `acoustic` and `full band`: clicking `[acoustic]` shows only acoustic rows; last `player.setPlaylist` call received only the acoustic tracks; DownloadAllButton label counts only them; drag handles absent; clearing restores all rows and handles.
  - PlaylistView: owner sees `[#]`; Invite with a `permission: "edit"` share shows `[acoustic]` chips and NO `[#]`.
  - Removing the only `acoustic` tag via `onTrackChange` while filtered resets the filter (all rows visible).
  - Home: clicking a library chip narrows the rows; playing a row calls `setPlaylist` with the filtered library.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the full web suite and `npx tsc -b`; expected green. Run the api suite once more; expected green.
- [ ] **Step 5: Commit** `feat(web): filter playlists, share pages and the library by tag`

### Task 7: Docs and whole-branch check

**Files:**
- Modify: `README.md` (one line under features: tag demos, filter playlists and the library by tag)

- [ ] **Step 1:** Add the README line.
- [ ] **Step 2: Run** from repo root: api `npx vitest run`, web `npx vitest run` (Node 24 PATH), `npx tsc -b`, and `bash packages/cli/scripts/build-assets.sh`. Expected: all green, build succeeds, `packages/cli/assets/migrations/0010_track_tags.sql` present.
- [ ] **Step 3: Commit** `docs: mention track tags`

Release and upgrades (dlisok, aseward) follow the runbook and need DL to tag the release. Not part of this plan.
