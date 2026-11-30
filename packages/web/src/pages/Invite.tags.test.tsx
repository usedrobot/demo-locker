// @vitest-environment happy-dom
//
// A share link filters by tag but never edits tags, whatever its permission.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import Invite from "./Invite";
import type { Playlist, Track } from "../lib/api";

vi.mock("../lib/api", () => ({
  shares: { resolveInvite: vi.fn() },
  playlists: { reorder: vi.fn(async () => ({})) },
  tracks: {
    downloadUrl: (id: string) => `/tracks/${id}/download`,
    attach: vi.fn(async () => ({})),
  },
  setShareToken: vi.fn(),
}));

vi.mock("../lib/audio", () => ({
  player: {
    getState: () => ({ track: null, playing: false, duration: 0, currentTime: 0 }),
    subscribe: () => () => {},
    setPlaylist: vi.fn(),
    play: vi.fn(),
    seek: vi.fn(),
  },
}));

vi.mock("../lib/theme", () => ({ previewAccent: () => () => {} }));
vi.mock("../components/Comments", () => ({ default: () => <div /> }));
vi.mock("../components/AsciiText", () => ({
  default: ({ text }: { text: string }) => <div>{text}</div>,
}));

import { shares as sharesApi } from "../lib/api";
import { player } from "../lib/audio";

const resolveInviteMock = vi.mocked(sharesApi.resolveInvite);
const setPlaylistMock = vi.mocked(player.setPlaylist);

const playlist: Playlist = {
  id: "pl-shared",
  name: "shared demos",
  ownerId: "u-owner",
  artworkKey: null,
  isPublic: false,
  createdAt: "",
  updatedAt: "",
  createdByMe: false,
  createdByName: null,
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
const tracks = [mk("tr-a", "alpha take", ["acoustic"]), mk("tr-b", "bravo take", ["full band"])];

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function renderWith(permission: string) {
  resolveInviteMock.mockResolvedValue({ playlist, tracks, permission, accent: null } as never);
  act(() => {
    root.render(<Invite token="tok-abc" />);
  });
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
}

const text = () => container.textContent ?? "";
const chip = (t: string) =>
  Array.from(container.querySelectorAll("button")).find((b) => b.textContent === t);

beforeEach(() => {
  setPlaylistMock.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Invite tags", () => {
  it("shows filter chips but no tag editor for an edit share", async () => {
    await renderWith("edit");
    expect(chip("[acoustic]")).toBeDefined();
    expect(container.querySelector('[aria-label^="Edit tags for"]')).toBeNull();
    expect(chip("[#]")).toBeUndefined();
  });

  it("filters rows and queue, and turns reorder off while filtered", async () => {
    await renderWith("edit");
    expect(container.querySelectorAll(".drag-handle").length).toBe(2);

    await act(async () => {
      chip("[acoustic]")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(text()).toContain("alpha take");
    expect(text()).not.toContain("bravo take");
    const q = setPlaylistMock.mock.calls.at(-1)![0] as Track[];
    expect(q.map((t) => t.id)).toEqual(["tr-a"]);
    expect(setPlaylistMock.mock.calls.at(-1)![1]).toBe("pl-shared");
    expect(container.querySelectorAll(".drag-handle").length).toBe(0);
  });
});
