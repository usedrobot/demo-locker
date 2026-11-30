import { describe, it, expect } from "vitest";
import type { Track } from "./api";
import { tagsIn, filterByTag } from "./tags";

const t = (id: string, tags?: string[]) => ({ id, title: id, tags }) as unknown as Track;

describe("tagsIn", () => {
  it("dedupes and sorts across tracks, ignoring tracks with no tags", () => {
    const ts = [t("1", ["rock", "acoustic"]), t("2"), t("3", ["acoustic", "demo"]), t("4", [])];
    expect(tagsIn(ts)).toEqual(["acoustic", "demo", "rock"]);
  });
  it("is empty for no tracks", () => {
    expect(tagsIn([])).toEqual([]);
  });
});

describe("filterByTag", () => {
  const ts = [t("1", ["a"]), t("2", ["b"]), t("3", ["a", "b"]), t("4")];
  it("returns the same array instance for null", () => {
    expect(filterByTag(ts, null)).toBe(ts);
  });
  it("keeps only matching tracks, in order", () => {
    expect(filterByTag(ts, "a").map((x) => x.id)).toEqual(["1", "3"]);
    expect(filterByTag(ts, "b").map((x) => x.id)).toEqual(["2", "3"]);
  });
  it("returns nothing for an unknown tag", () => {
    expect(filterByTag(ts, "zzz")).toEqual([]);
  });
});
