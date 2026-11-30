import { useEffect, useRef, useState } from "react";
import {
  shares as sharesApi,
  playlists as playlistsApi,
  setShareToken,
  type Playlist,
  type Track,
} from "../lib/api";
import { player } from "../lib/audio";
import { previewAccent } from "../lib/theme";
import TrackList from "../components/TrackList";
import TagFilter from "../components/TagFilter";
import { tagsIn, filterByTag } from "../lib/tags";
import DownloadAllButton from "../components/DownloadAllButton";
import Comments from "../components/Comments";
function PoweredBy() {
  return (
    <div style={{ color: "var(--fg-dim)", fontSize: "11px", letterSpacing: "0.08em" }}>
      ♪ powered by Demo Locker
    </div>
  );
}
import AsciiText from "../components/AsciiText";

type Props = {
  token: string;
};

export default function Invite({ token }: Props) {
  const [playlist, setPlaylist] = useState<Playlist | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [permission, setPermission] = useState<string>("listen");
  const [error, setError] = useState("");
  const [reorderError, setReorderError] = useState("");
  const [playerState, setPlayerState] = useState(player.getState());
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);

  useEffect(() => {
    // Carry the invite/share token on every subsequent request and media URL
    // (stream/artwork/comments) so the now-gated legacy endpoints authorize it.
    setShareToken(token);
    // Set by the response below; restoring on unmount keeps a listener who also
    // owns a locker from inheriting whatever colour the last invite used.
    let restoreAccent: (() => void) | null = null;
    sharesApi
      .resolveInvite(token)
      .then((r) => {
        setPlaylist(r.playlist);
        setTracks(r.tracks);
        setPermission(r.permission);
        restoreAccent = previewAccent(r.accent);
        player.setPlaylist(r.tracks, r.playlist.id);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "invalid invite");
      });
    return () => {
      setShareToken(null);
      restoreAccent?.();
    };
  }, [token]);

  useEffect(() => player.subscribe(setPlayerState), []);

  const availableTags = tagsIn(tracks);
  if (activeTag !== null && !availableTags.includes(activeTag)) {
    setActiveTag(null);
  }
  const shown = filterByTag(tracks, activeTag);

  // The queue follows the view: re-queue whenever WHICH tracks are shown
  // changes, never on a pure reorder (which queues its own order). The first
  // run only records.
  const activeTagRef = useRef(activeTag);
  activeTagRef.current = activeTag;
  const shownKey = shown.map((t) => t.id).sort().join("\u0000");
  const lastShownKeyRef = useRef<string | null>(null);
  const playlistId = playlist?.id ?? null;
  useEffect(() => {
    const first = lastShownKeyRef.current === null;
    if (lastShownKeyRef.current === shownKey) return;
    lastShownKeyRef.current = shownKey;
    if (first || !playlistId) return;
    player.setPlaylist(shown, playlistId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownKey, playlistId]);

  // "edit" is the stored permission value; re-arranging is all it grants. A
  // share link cannot upload — that is owner/collaborator only (see
  // lib/playlist-access.ts, requestCanUploadToPlaylist).
  const canReorder = permission === "edit";

  async function handleReorder(trackIds: string[]) {
    if (!playlist) return;
    const reordered = trackIds
      .map((id) => tracks.find((t) => t.id === id)!)
      .filter(Boolean);
    const before = tracks;
    setTracks(reordered);
    player.setPlaylist(reordered, playlist.id);
    try {
      await playlistsApi.reorder(playlist.id, trackIds);
      setReorderError("");
    } catch (err) {
      // Put it back, as PlaylistView does. This used to be an unhandled
      // rejection that left the page showing an order the server never took.
      setTracks(before);
      player.setPlaylist(filterByTag(before, activeTagRef.current), playlist.id);
      setReorderError(err instanceof Error ? err.message : "couldn't reorder those tracks");
    }
  }

  // adjust state during render to mirror the currently-playing track
  const playingTrackId = playerState.track?.id ?? null;
  const [lastPlayingTrackId, setLastPlayingTrackId] = useState<string | null>(playingTrackId);
  if (playingTrackId !== lastPlayingTrackId) {
    setLastPlayingTrackId(playingTrackId);
    if (playingTrackId && playingTrackId !== selectedTrackId) {
      setSelectedTrackId(playingTrackId);
    }
  }

  if (error) {
    return (
      <div style={{ padding: "2rem" }}>
        <PoweredBy />
        <p style={{ color: "#f44", marginTop: "1rem" }}>{error}</p>
      </div>
    );
  }

  if (!playlist) {
    return <div style={{ padding: "2rem", color: "var(--fg-dim)" }}>loading...</div>;
  }

  const selectedTrack = tracks.find((t) => t.id === selectedTrackId);

  return (
    <div style={{ padding: "2rem", paddingBottom: "5rem" }}>
      <div style={{ marginBottom: "1.25rem" }}>
        <PoweredBy />
      </div>

      {/* .playlist-header, not a bespoke flex row: AsciiText is a size container
          and cannot size itself from its own content, so its column needs a
          definite width (flex:1) — minWidth:0 alone leaves it content-sized and
          the art clips. The shared class also stacks this under 560px. */}
      <div className="playlist-header">
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="box-header">
            shared playlist · {canReorder ? "listen + re-arrange" : "listen"}
          </div>
          <AsciiText text={playlist.name} />
          <div style={{ display: "flex", flexWrap: "wrap", gap: "0.25rem 0.75rem", marginTop: "0.4rem" }}>
            <DownloadAllButton tracks={shown} playlistName={playlist.name} />
          </div>
        </div>
      </div>

      <div style={{ borderTop: "1px solid var(--border)" }}>
        {reorderError && (
          <div role="alert" style={{ color: "#f44", fontSize: "12px", padding: "0.5rem 0" }}>
            {reorderError}
          </div>
        )}
        <div style={{ padding: availableTags.length > 0 ? "0.5rem 0" : 0 }}>
          <TagFilter tags={availableTags} active={activeTag} onChange={setActiveTag} />
        </div>
        <TrackList
          tracks={shown}
          onReorder={canReorder && activeTag === null ? handleReorder : undefined}
          selectedId={selectedTrackId}
          onSelect={setSelectedTrackId}
        />
      </div>

      {selectedTrack && (
        <div style={{ marginTop: "1.5rem" }}>
          <div className="box-header">{selectedTrack.title}</div>
          <Comments
            trackId={selectedTrack.id}
            currentTime={
              playerState.track?.id === selectedTrack.id
                ? playerState.currentTime
                : 0
            }
            onSeek={(time) => {
              if (playerState.track?.id !== selectedTrack.id) {
                player.play(selectedTrack.id);
              }
              player.seek(time);
            }}
          />
        </div>
      )}

      <div style={{ marginTop: "2rem" }}>
        <Comments playlistId={playlist.id} />
      </div>
    </div>
  );
}
