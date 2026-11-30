// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import TagFilter from "./TagFilter";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function render(tags: string[], active: string | null, onChange: (t: string | null) => void) {
  act(() => {
    root.render(<TagFilter tags={tags} active={active} onChange={onChange} />);
  });
}
const btn = (text: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === text)!;

describe("TagFilter", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  it("renders nothing when there are no tags", () => {
    render([], null, () => {});
    expect(container.textContent).toBe("");
  });

  it("selects a tag on click", () => {
    const onChange = vi.fn();
    render(["acoustic", "demo"], null, onChange);
    act(() => btn("[acoustic]").click());
    expect(onChange).toHaveBeenCalledWith("acoustic");
  });

  it("clears when the active tag is clicked", () => {
    const onChange = vi.fn();
    render(["acoustic", "demo"], "acoustic", onChange);
    act(() => btn("[acoustic]").click());
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("switches directly to another tag", () => {
    const onChange = vi.fn();
    render(["acoustic", "demo"], "acoustic", onChange);
    act(() => btn("[demo]").click());
    expect(onChange).toHaveBeenCalledWith("demo");
  });

  it("marks only the active button aria-pressed", () => {
    render(["acoustic", "demo"], "acoustic", () => {});
    expect(btn("[acoustic]").getAttribute("aria-pressed")).toBe("true");
    expect(btn("[demo]").getAttribute("aria-pressed")).toBe("false");
  });
});
