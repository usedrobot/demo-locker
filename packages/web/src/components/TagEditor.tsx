import { useState } from "react";
import type { Track } from "../lib/api";
import { tracks as tracksApi } from "../lib/api";

// Removable tag chips plus an input that adds a tag on Enter. The server
// normalises and validates; a refused write shows its message inline and keeps
// what was typed so it can be corrected.
type Props = {
  track: Track;
  suggestions: string[];
  onChange: (track: Track) => void;
};

export default function TagEditor({ track, suggestions, onChange }: Props) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const listId = `tag-suggestions-${track.id}`;

  async function run(write: () => Promise<{ track: Track }>, clearInput: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      const { track: updated } = await write();
      setError("");
      if (clearInput) setText("");
      onChange(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "couldn't save that tag");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px 10px", fontSize: "12px" }}>
      {(track.tags ?? []).map((tag) => (
        <button
          key={tag}
          type="button"
          aria-label={`Remove tag ${tag}`}
          onClick={() => run(() => tracksApi.removeTag(track.id, tag), false)}
          style={{
            background: "none",
            border: "none",
            padding: 0,
            font: "inherit",
            cursor: "pointer",
            color: "var(--fg-dim)",
          }}
        >
          [{tag} ×]
        </button>
      ))}
      <input
        type="text"
        value={text}
        list={listId}
        placeholder="add tag"
        aria-label={`Add tag to ${track.title}`}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          if (!text.trim()) return;
          run(() => tracksApi.addTag(track.id, text), true);
        }}
        style={{
          background: "none",
          border: "none",
          borderBottom: "1px solid var(--border)",
          color: "var(--fg)",
          font: "inherit",
          outline: "none",
          width: "12ch",
        }}
      />
      <datalist id={listId}>
        {suggestions.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
      {error && (
        <span role="alert" style={{ color: "#f44" }}>
          {error}
        </span>
      )}
    </div>
  );
}
