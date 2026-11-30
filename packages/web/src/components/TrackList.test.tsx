// @vitest-environment happy-dom
//
// The [x] on a track inside a playlist used to call DELETE /tracks/:id, which
// erases the lossless master and the AAC rendition from the bucket — while the
// button's tooltip, confirm text and aria-label all said "remove". Two clicks
// and an irreplaceable file was gone.
//
// These assertions are about which API call the control makes, not about
// wording, because wording is what made the old behaviour plausible.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import TrackList from "./TrackList";
import type { Track } from "../lib/api";

vi.mock("../lib/api", () => ({
  tracks: {
    delete: vi.fn(async () => ({})),
    downloadUrl: (id: string) => `/tracks/${id}/download`,
  },
  playlists: {
    removeTrack: vi.fn(async () => ({ ok: true })),
  },
}));
vi.mock("../lib/audio", () => ({
  player: {
    getState: () => ({ track: null, playlistId: null, playing: false, duration: 0, currentTime: 0 }),
    subscribe: () => () => {},
    play: vi.fn(),
    clear: vi.fn(),
  },
}));

import { tracks as tracksApi, playlists as playlistsApi } from "../lib/api";

import { player } from "../lib/audio";

const playMock = vi.mocked(player.play);
const removeMock = vi.mocked(playlistsApi.removeTrack);
const deleteMock = vi.mocked(tracksApi.delete);

const track = {
  id: "t1",
  title: "Everything Everywhere",
  duration: 254,
  hasStream: true,
} as unknown as Track;

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function render(onRemove?: (id: string) => void, list: Track[] = [track]) {
  act(() => {
    root.render(
      <TrackList tracks={list} playlistId="p1" onReorder={() => {}} onRemove={onRemove} />,
    );
  });
}

function removeButton(): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>(
    'button[aria-label*="from this playlist"]',
  );
}

describe("TrackList remove control", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  it("removes the track from this playlist instead of deleting it", () => {
    const onRemove = vi.fn();
    render(onRemove);

    const btn = removeButton();
    expect(btn).not.toBeNull();

    // First click only arms the confirm — nothing should reach the API yet.
    act(() => btn!.click());
    expect(removeMock).not.toHaveBeenCalled();
    expect(deleteMock).not.toHaveBeenCalled();

    act(() => btn!.click());

    // The assertion that matters: remove from THIS playlist, and only that.
    expect(removeMock).toHaveBeenCalledWith("p1", "t1");
    // The one that would have cost a master.
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it("never renders a destructive control when onRemove is absent", () => {
    render(undefined);
    expect(removeButton()).toBeNull();
  });
});

// Whose demo is this — on the rows inside a playlist. Same rules as Home's
// library list: the caller's own rows read "you", another member's read their
// name, and a row with nothing to attribute renders nothing at all. That last
// case is also what an anonymous share holder sees on every row, because the
// API sends them no names (packages/api/src/lib/display-name.ts).
describe("TrackList attribution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  function attributions(): string[] {
    return Array.from(container.querySelectorAll("[data-attribution]")).map(
      (el) => el.textContent ?? ""
    );
  }

  // Catches an EMPTY marker as well as a named one — see the matching helper
  // in Home.test.tsx for why the data attribute alone cannot.
  function attributionElements(): Element[] {
    return Array.from(container.querySelectorAll('[title^="Uploaded by"]'));
  }

  function rowTitles(): string[] {
    // Titles are BUTTONS, not spans: a track row has to be reachable and
    // firable by keyboard, and a plain <div onClick> is none of those things.
    // Kept as a query over both so this helper describes "the row's text"
    // rather than pinning one tag.
    return Array.from(container.querySelectorAll("span, button")).map(
      (el) => el.textContent ?? ""
    );
  }

  const withAttribution = (over: Partial<Track>): Track =>
    ({ ...track, ...over }) as Track;

  it("says \"you\" on the caller's own row and names the other member on theirs", () => {
    render(undefined, [
      withAttribution({ id: "t-mine", title: "mine", uploadedByMe: true, uploadedByName: "Nina" }),
      withAttribution({ id: "t-theirs", title: "theirs", uploadedByMe: false, uploadedByName: "Jimmy" }),
    ]);

    expect(rowTitles()).toContain("mine");
    expect(rowTitles()).toContain("theirs");
    expect(attributions()).toEqual(["you", "Jimmy"]);
  });

  it("renders no attribution when there is none — with the row still present", () => {
    render(undefined, [
      withAttribution({ id: "t-anon", title: "unattributed", uploadedByMe: false, uploadedByName: null }),
    ]);

    // Pins the row, so an empty list of names cannot be an empty list of rows.
    expect(rowTitles()).toContain("unattributed");
    expect(attributions()).toEqual([]);
    expect(attributionElements()).toHaveLength(0);
    expect(container.textContent).not.toContain("unknown");
  });
});

// A track row was a plain <div onClick> with a decorative glyph: not focusable,
// deaf to Enter and Space, and absent from the accessibility tree entirely.
// There was no way to start playback without a mouse — which also made the
// Space play/pause shortcut unreachable for exactly the people who need it.
//
// This list is what pages/Invite.tsx renders too, so the same gap applied to
// anyone following a share link.
describe("TrackList — reachable without a mouse", () => {
  beforeEach(() => {
    playMock.mockReset();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  function titleButton(): HTMLButtonElement | undefined {
    return Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent === track.title
    );
  }

  it("exposes the track title as a real button", () => {
    render();
    const btn = titleButton();
    expect(btn, "the title is not a button — a div is not keyboard reachable").toBeDefined();
    expect(btn!.tagName).toBe("BUTTON");
  });

  it("says what activating it does, not just what the track is called", () => {
    // A button labelled only with the title tells a screen-reader user nothing
    // about what pressing it will do.
    render();
    expect(titleButton()!.getAttribute("aria-label")).toBe(`Play ${track.title}`);
  });

  it("plays the track when the button is activated", () => {
    render();
    act(() => titleButton()!.click());
    expect(playMock).toHaveBeenCalledWith(track.id);
  });

  it("plays once, not twice, even though the row is clickable too", () => {
    // The row keeps its own handler for mouse users. Without stopPropagation a
    // click on the button fires both.
    render();
    act(() => titleButton()!.click());
    expect(playMock).toHaveBeenCalledTimes(1);
  });
});

// Tags on rows, and the [#] control that opens the editor.
describe("TrackList tags", () => {
  const tagged = { ...track, tags: ["acoustic", "demo"] } as unknown as Track;

  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  function renderTagged(canTag?: boolean, onSelect?: (id: string) => void) {
    act(() => {
      root.render(
        <TrackList tracks={[tagged]} playlistId="p1" canTag={canTag} onSelect={onSelect} onTrackChange={() => {}} tagSuggestions={[]} />,
      );
    });
  }
  const tagButton = () => container.querySelector<HTMLButtonElement>('button[aria-label^="Edit tags"]');

  it("shows the track's tags on its row", () => {
    renderTagged(false);
    expect(container.textContent).toContain("acoustic");
    expect(container.textContent).toContain("demo");
  });

  it("has no [#] control unless canTag", () => {
    renderTagged(false);
    expect(tagButton()).toBeNull();
    expect(container.querySelector("input")).toBeNull();
  });

  it("opens the editor from [#] without selecting or playing the row", () => {
    const onSelect = vi.fn();
    renderTagged(true, onSelect);
    expect(container.querySelector("input")).toBeNull();
    act(() => tagButton()!.click());
    expect(container.querySelector("input")).not.toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
    expect(playMock).not.toHaveBeenCalled();
  });
});
