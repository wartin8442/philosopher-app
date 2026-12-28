import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const provider = vi.hoisted(() => ({
  stream: vi.fn(),
}));

vi.mock("@/lib/providers/llm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/providers/llm")>();
  return {
    ...actual,
    getLLMProvider: () => ({
      name: "test",
      complete: vi.fn(),
      stream: provider.stream,
    }),
  };
});

// Retrieval is kept as documentation only. If something reconnects it to chat,
// this source reaches the reply's prompt and events, and the tests below fail.
const retrieval = vi.hoisted(() => ({
  retrieveSources: vi.fn(async () => [
    { label: "Retrieved label", text: "Retrieved text", score: 1 },
  ]),
}));

vi.mock("@/lib/retrieval", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/retrieval")>();
  return { ...actual, retrieveSources: retrieval.retrieveSources };
});

import { POST } from "./route";


// Fixtures here use held-back philosophers; test them as if released.
vi.mock("@/lib/demoRoster", (importOriginal) =>
  import("@/test/fullRoster").then((m) => m.fullRoster(importOriginal)),
);

describe("POST /api/chat", () => {
  beforeEach(() => {
    provider.stream.mockReset();
    provider.stream.mockImplementation(async function* () {
      yield "Mimetic ";
      yield "desire.";
    });
  });

  it("generates a streamed response with Girard's persona", async () => {
    const request = new NextRequest("http://localhost/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        philosopherId: "girard",
        answerLevel: "beginner",
        messages: [{ role: "user", content: "What is mimetic desire?" }],
      }),
    });

    const response = await POST(request);
    const events = (await response.text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));

    expect(response.status).toBe(200);
    expect(events).toEqual([
      expect.objectContaining({ type: "sources", sources: [] }),
      { type: "text", text: "Mimetic " },
      { type: "text", text: "desire." },
      { type: "done" },
    ]);
    expect(provider.stream).toHaveBeenCalledOnce();
    expect(provider.stream.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        system: expect.stringContaining("You are René Girard"),
        messages: [
          { role: "user", content: "What is mimetic desire?" },
        ],
      }),
    );
  });

  it("answers without looking up or adding any retrieved sources", async () => {
    const response = await POST(
      new NextRequest("http://localhost/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          philosopherId: "kierkegaard",
          messages: [{ role: "user", content: "What is the leap of faith?" }],
        }),
      }),
    );
    await response.text();

    expect(retrieval.retrieveSources).not.toHaveBeenCalled();
    const { system, systemSuffix } = provider.stream.mock.calls[0][0];
    expect(`${system}${systemSuffix ?? ""}`).not.toContain("Retrieved");
  });

  it("refuses the evaluation condition that depends on retrieval", async () => {
    const response = await POST(
      new NextRequest("http://localhost/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          philosopherId: "kierkegaard",
          condition: "B",
          messages: [{ role: "user", content: "What is the leap of faith?" }],
        }),
      }),
    );

    expect(response.status).toBe(400);
    expect(provider.stream).not.toHaveBeenCalled();
  });
});
