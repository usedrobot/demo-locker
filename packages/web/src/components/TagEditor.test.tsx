// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import TagEditor from "./TagEditor";
import type { Track } from "../lib/api";

vi.mock("../lib/api", () => ({
  tracks: {
    addTag: vi.fn(),
    removeTag: vi.fn(),
  },
}));

import { tracks as tracksApi } from "../lib/api";

const addMock = vi.mocked(tracksApi.addTag);
const removeMock = vi.mocked(tracksApi.removeTag);

const track = { id: "t1", title: "Song", tags: ["acoustic"] } as unknown as Track;

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function render(onChange: (t: Track) => void) {
  act(() => {
    root.render(<TagEditor track={track} suggestions={["acoustic", "demo"]} onChange={onChange} />);
  });
}

// React tracks input values itself, so set through the native setter.
function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function pressEnter(input: HTMLInputElement) {
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

describe("TagEditor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  it("adds the typed tag on Enter, reports the updated track and clears the input", async () => {
    const updated = { ...track, tags: ["acoustic", "acoustic2"] } as Track;
    addMock.mockResolvedValueOnce({ track: updated });
    const onChange = vi.fn();
    render(onChange);
    const input = container.querySelector("input")!;
    type(input, "Acoustic");
    await pressEnter(input);
    expect(addMock).toHaveBeenCalledWith("t1", "Acoustic");
    expect(onChange).toHaveBeenCalledWith(updated);
    expect(input.value).toBe("");
  });

  it("removes a tag when its chip is clicked", async () => {
    const updated = { ...track, tags: [] } as unknown as Track;
    removeMock.mockResolvedValueOnce({ track: updated });
    const onChange = vi.fn();
    render(onChange);
    const chip = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("acoustic"),
    )!;
    await act(async () => chip.click());
    expect(removeMock).toHaveBeenCalledWith("t1", "acoustic");
    expect(onChange).toHaveBeenCalledWith(updated);
  });

  it("shows a refused write's message inline, keeps the text and does not report a change", async () => {
    addMock.mockRejectedValueOnce(new Error("too many tags"));
    const onChange = vi.fn();
    render(onChange);
    const input = container.querySelector("input")!;
    type(input, "extra");
    await pressEnter(input);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("too many tags");
    expect(input.value).toBe("extra");
    expect(onChange).not.toHaveBeenCalled();
  });
});
