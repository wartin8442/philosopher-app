import { describe, expect, it } from "vitest";
import { fitTranscript, trimToSentence } from "./duelTranscript";
import type { DuelTurn } from "./types";

const debate = (content: string): DuelTurn => ({ speaker: "hume", phase: "opening", content });
const question = (content: string): DuelTurn => ({ speaker: "user", phase: "opening", content });
const answer = (content: string): DuelTurn => ({ ...debate(content), toListener: true });

describe("fitTranscript", () => {
  const turns = [debate("one"), question("q1"), answer("a1"), debate("two"), question("q2")];

  it("leaves a transcript within the limits alone", () => {
    expect(fitTranscript(turns)).toEqual(turns);
  });

  it("forgets the oldest asides first when there are too many turns", () => {
    const kept = fitTranscript(turns, { maxTranscriptTurns: 3, maxTotalChars: 1000 });
    expect(kept.map((t) => t.content)).toEqual(["one", "two", "q2"]);
  });

  it("forgets asides when there is too much text", () => {
    const kept = fitTranscript(turns, { maxTranscriptTurns: 60, maxTotalChars: 8 });
    expect(kept.map((t) => t.content)).toEqual(["one", "two", "q2"]);
  });

  it("never drops a debate turn", () => {
    const kept = fitTranscript(turns, { maxTranscriptTurns: 1, maxTotalChars: 1 });
    expect(kept.map((t) => t.content)).toEqual(["one", "two"]);
  });
});

describe("trimToSentence", () => {
  it("drops an unfinished sentence", () => {
    expect(trimToSentence("I doubt. Therefore I th")).toBe("I doubt.");
  });
  it("keeps a closing quotation mark", () => {
    expect(trimToSentence('He said "I doubt." Then he')).toBe('He said "I doubt."');
  });
  it("marks a turn cut off in its first sentence", () => {
    expect(trimToSentence("I doubt ")).toBe("I doubt…");
  });
});
