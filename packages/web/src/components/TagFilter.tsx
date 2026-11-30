// A row of tag chips that filters a track list by one tag at a time. Clicking
// the active chip clears the filter. Renders nothing when no track has a tag.
type Props = {
  tags: string[];
  active: string | null;
  onChange: (tag: string | null) => void;
};

export default function TagFilter({ tags, active, onChange }: Props) {
  if (tags.length === 0) return null;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 10px", fontSize: "12px" }}>
      {tags.map((tag) => {
        const on = tag === active;
        return (
          <button
            key={tag}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? null : tag)}
            style={{
              background: "none",
              border: "none",
              padding: 0,
              font: "inherit",
              cursor: "pointer",
              color: on ? "var(--accent)" : "var(--fg-dim)",
            }}
          >
            [{tag}]
          </button>
        );
      })}
    </div>
  );
}
