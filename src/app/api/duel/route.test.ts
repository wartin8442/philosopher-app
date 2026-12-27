import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const provider = vi.hoisted(() => ({ stream: vi.fn() }));

vi.mock("@/lib/providers/llm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/providers/llm")>()),
  getLLMProvider: () => ({ name: "test", complete: vi.fn(), stream: provider.stream }),
}));

import { POST } from "./route";

async function requestFor(body: object) {
  const response = await POST(
    new NextRequest("http://localhost/api/duel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        speakerId: "sartre",
        opponentId: "kierkegaard",
        topic: "Is faith a choice?",
        phase: "critique",
        transcript: [
          { speaker: "kierkegaard", phase: "opening", content: "Faith is a leap." },
          { speaker: "user", phase: "opening", content: "Did you ever marry?" },
          {
            speaker: "kierkegaard",
            phase: "opening",
            content: "I broke my engagement.",
            toListener: true,
          },
        ],
        ...body,
      }),
    }),
  );
  await response.text();
  expect(response.status).toBe(200);
  return provider.stream.mock.calls[0][0] as {
    systemSuffix: string;
    messages: { content: string }[];
  };
}

beforeEach(() => {
  provider.stream.mockReset();
  provider.stream.mockImplementation(async function* () {
    yield "Freedom.";
  });
});

describe("POST /api/duel", () => {
  it("has a debater reply to the argument, not to an answer given to the listener", async () => {
    const { systemSuffix, messages } = await requestFor({});
    expect(systemSuffix).toContain("This is the CRITIQUE");
    expect(systemSuffix).toContain("Faith is a leap.");
    expect(systemSuffix).not.toContain("I broke my engagement.");
    // Still part of the record, marked for what it is.
    expect(messages[0].content).toContain("(answering the audience): I broke my engagement.");
  });

  it.each([
    ["opening", 130],
    ["critique", 180],
    ["rebuttal", 180],
    ["cross-exam", 150],
  ])("gives a %s about %i words, whatever the level", async (phase, words) => {
    for (const answerLevel of ["beginner", "advanced"]) {
      provider.stream.mockClear();
      const { systemSuffix } = await requestFor({ answerLevel, phase });
      expect(systemSuffix).toContain(`take about ${words} words`);
    }
  });

  it("treats an interjection as an answer to the listener, not a debate turn", async () => {
    const { systemSuffix, messages } = await requestFor({
      speakerId: "kierkegaard",
      opponentId: "sartre",
      interjection: "Why a leap?",
      answerLevel: "beginner",
    });
    expect(systemSuffix).toContain("in about 40 words");
    expect(systemSuffix).not.toContain("more room than your usual length");
    expect(systemSuffix).toContain("Why a leap?");
    expect(systemSuffix).toContain("speaking to you directly");
    expect(systemSuffix).not.toContain("This is the CRITIQUE");
    expect(messages[0].content).toContain("Answer the audience member.");
  });
});
