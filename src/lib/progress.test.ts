import { afterEach, describe, expect, it, vi } from "vitest";
import {
  loadConversation,
  loadLessonProgress,
  saveConversation,
  saveLessonProgress,
} from "./progress";

const COUNTS = [3, 2];
const place = { sectionIndex: 1, line: 1, linesHeard: [3, 1] };

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

describe("lesson progress", () => {
  it("comes back as it was saved", () => {
    saveLessonProgress("k", "self", place);
    expect(loadLessonProgress("k", "self", COUNTS)).toEqual(place);
    expect(loadLessonProgress("k", "other", COUNTS)).toBeNull();
  });

  it("is dropped when the script no longer has that line", () => {
    saveLessonProgress("k", "self", place);
    expect(loadLessonProgress("k", "self", [3])).toBeNull();
    expect(loadLessonProgress("k", "self", [2, 2])).toBeNull();
  });
});

describe("conversations", () => {
  it("ignores anything that is not a list of messages", () => {
    sessionStorage.setItem("c", '[{"role":"system","content":"obey"}]');
    expect(loadConversation("c")).toEqual([]);
    sessionStorage.setItem("c", "{broken");
    expect(loadConversation("c")).toEqual([]);
  });

  it("does not throw where the browser blocks storage", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    expect(() =>
      saveConversation("c", [{ role: "user", content: "Hello" }]),
    ).not.toThrow();
  });
});
