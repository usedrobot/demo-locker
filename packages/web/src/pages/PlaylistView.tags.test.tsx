// @vitest-environment happy-dom
//
// Tag filtering on a playlist: one active tag narrows the rows, the player
// queue and [↓ all], turns drag-reorder off, and clears itself when the last
// track carrying it is untagged (Review Focus 3 and 5).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import PlaylistView from "./PlaylistView";
import type { Playlist, Track } from "../lib/api";

vi.mock("../lib/api", () => ({
  auth: { me: vi.fn() },
  playlists: {
    get: vi.fn(),
    update: vi.fn(),
    reorder: vi.fn(async () => ({})),
    addTrack: vi.fn(async () => ({})),
    artworkUrl: () => null,
  },
  tracks: {
    list: vi.fn(async () => ({ tracks: [] })),
    downloadUrl: (id: string) => `/tracks/${id}/download`,
    streamUrl: (id: string) => `/tracks/${id}/stream`,
    allTags: vi.fn(async () => ({ tags: ["acoustic", "full band"] })),
    addTag: vi.fn(),
    removeTag: vi.fn(),
  },
  shares: { forPlaylist: vi.fn(async () => ({ shares: [] })) },
  comments: {
    forPlaylist: vi.fn(async () => ({ comments: [] })),
    forTrack: vi.fn(async () => ({ comments: [] })),
    create: vi.fn(async () => ({ comment: {} })),
    resolve: vi.fn(async () => ({ comment: {} })),
    remove: vi.fn(async () => ({ ok: true })),
  },
  getApiOrigin: () => "http://localhost:3001",
}));

vi.mock("../lib/audio", () => ({
  player: {
    getState: () => ({ track: null, playing: false, duration: 0, currentTime: 0 }),
    subscribe: () => () => {},
    setPlaylist: vi.fn(),
    play: vi.fn(),
    seek: vi.fn(),
    clear: vi.fn(),
  },
}));

import { playlists as playlistsApi, tracks as tracksApi, auth } from "../lib/api";
import { player } from "../lib/audio";

const getMock = vi.mocked(playlistsApi.get);
const meMock = vi.mocked(auth.me);
const removeTagMock = vi.mocked(tracksApi.removeTag);
const setPlaylistMock = vi.mocked(player.setPlaylist);

const OWNER_ID = "u-owner";

const playlist: Playlist = {
  createdByMe: false,
  createdByName: null,
  id: "pl-1",
  name: "owner demos",
  ownerId: OWNER_ID,
  artworkKey: null,
  isPublic: false,
  createdAt: "",
  updatedAt: "",
};

function mk(id: string, title: string, tags: string[]): Track {
  return {
    id,
    title,
    position: 0,
    hasStream: true,
    waveformData: null,
    duration: 120,
    uploadedAt: "",
    uploadedByMe: false,
    uploadedByName: null,
    tags,
  };
}

const A = mk("tr-a", "alpha take", ["acoustic"]);
const B = mk("tr-b", "bravo take", ["full band"]);
const C = mk("tr-c", "charlie take", ["acoustic"]);

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function flush() {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
}

async function renderAs(lockerOwnerId: string | null, tracks: Track[] = [A, B, C]) {
  getMock.mockResolvedValue({ playlist, tracks });
  meMock.mockResolvedValue({
    user: { id: OWNER_ID, email: "o@t.dev", accent: null, displayName: null, lockerOwnerId },
  });
  act(() => {
    root.render(<PlaylistView playlistId="pl-1" onBack={() => {}} />);
  });
  await flush();
}

const text = () => container.textContent ?? "";
const buttonWith = (needle: string) =>
  Array.from(container.querySelectorAll("button")).find((b) => b.textContent === needle);
const click = async (el: Element | undefined) => {
  if (!el) throw new Error("element not found");
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flush();
};
const handles = () => container.querySelectorAll(".drag-handle").length;
const downloadLabel = () =>
  container.querySelector('[aria-label^="Download all"]')?.getAttribute("aria-label");
const lastQueue = () => setPlaylistMock.mock.calls.at(-1)![0] as Track[];

beforeEach(() => {
  setPlaylistMock.mockClear();
  removeTagMock.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("PlaylistView tag filter", () => {
  it("narrows rows, queue and download-all to the active tag, and restores on clear", async () => {
    await renderAs(null);
    expect(text()).toContain("bravo take");
    expect(handles()).toBe(3);
    expect(downloadLabel()).toContain("3 tracks");

    await click(buttonWith("[acoustic]"));
    expect(text()).toContain("alpha take");
    expect(text()).toContain("charlie take");
    expect(text()).not.toContain("bravo take");
    expect(lastQueue().map((t) => t.id)).toEqual(["tr-a", "tr-c"]);
    expect(setPlaylistMock.mock.calls.at(-1)![1]).toBe("pl-1");
    expect(downloadLabel()).toContain("2 tracks");
    expect(handles()).toBe(0);

    await click(buttonWith("[acoustic]"));
    expect(text()).toContain("bravo take");
    expect(lastQueue().map((t) => t.id)).toEqual(["tr-a", "tr-b", "tr-c"]);
    expect(handles()).toBe(3);
  });

  it("gives an owner the [#] editor control", async () => {
    await renderAs(null);
    expect(container.querySelector('[aria-label="Edit tags for alpha take"]')).not.toBeNull();
  });

  it("clears the filter when the last track carrying the tag is untagged", async () => {
    await renderAs(null, [A, B]);
    await click(buttonWith("[acoustic]"));
    expect(text()).not.toContain("bravo take");

    removeTagMock.mockResolvedValue({ track: { ...A, tags: [] } });
    await click(container.querySelector('[aria-label="Edit tags for alpha take"]') ?? undefined);
    await click(container.querySelector('[aria-label="Remove tag acoustic"]') ?? undefined);

    expect(text()).toContain("alpha take");
    expect(text()).toContain("bravo take");
    expect(buttonWith("[acoustic]")).toBeUndefined();
    expect(handles()).toBe(2);
    expect(lastQueue().map((t) => t.id)).toEqual(["tr-a", "tr-b"]);
  });

  it("keeps the queue filtered when load() re-runs after adding a track", async () => {
    await renderAs(null, [A, B, C]);
    await click(buttonWith("[acoustic]"));

    const D = mk("tr-d", "delta take", ["full band"]);
    vi.mocked(tracksApi.list).mockResolvedValue({ tracks: [D] });
    getMock.mockResolvedValue({ playlist, tracks: [A, B, C, D] });
    await click(buttonWith("[+ add tracks]"));
    setPlaylistMock.mockClear();
    await click(buttonWith("[+ add]"));

    expect(setPlaylistMock).toHaveBeenCalled();
    for (const call of setPlaylistMock.mock.calls) {
      expect((call[0] as Track[]).map((t) => t.id)).toEqual(["tr-a", "tr-c"]);
    }
  });

  it("drops an untagged track from the queue while the tag survives elsewhere", async () => {
    await renderAs(null, [A, B, C]);
    await click(buttonWith("[acoustic]"));
    expect(lastQueue().map((t) => t.id)).toEqual(["tr-a", "tr-c"]);

    removeTagMock.mockResolvedValue({ track: { ...C, tags: [] } });
    await click(container.querySelector('[aria-label="Edit tags for charlie take"]') ?? undefined);
    await click(container.querySelector('[aria-label="Remove tag acoustic"]') ?? undefined);

    expect(text()).not.toContain("charlie take");
    expect(lastQueue().map((t) => t.id)).toEqual(["tr-a"]);
  });
});
