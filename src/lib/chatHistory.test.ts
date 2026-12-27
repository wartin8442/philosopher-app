import { describe, expect, it } from "vitest";
import { fitHistory } from "./chatHistory";
import { LIMITS } from "./security/config";
import { validateMessages } from "./security/validate";
import type { ChatMessage } from "./types";

const ask = (content: string): ChatMessage => ({ role: "user", content });
const reply = (content: string): ChatMessage => ({ role: "assistant", content });

/** `questions` asked, all but the last of them answered. */
function conversation(questions: number, replyText = "An answer."): ChatMessage[] {
  return Array.from({ length: questions * 2 - 1 }, (_, i) =>
    i % 2 ? reply(replyText) : ask(`Question ${i / 2 + 1}?`),
  );
}

const limits = { maxMessages: 4, maxMessageChars: 10, maxTotalChars: 20 };

describe("fitHistory", () => {
  it("leaves a short conversation alone", () => {
    const messages = conversation(5);
    expect(fitHistory(messages)).toEqual(messages);
  });

  it("forgets the oldest messages, and starts on a question", () => {
    const messages = [ask("q1"), reply("a1"), ask("q2"), reply("a2"), ask("q3")];
    expect(fitHistory(messages, limits)).toEqual(messages.slice(2));
  });

  it("forgets the oldest messages when there is too much text", () => {
    const messages = [ask("q1"), reply("0123456789"), ask("q2"), reply("0123456789"), ask("q3")];
    expect(fitHistory(messages, limits)).toEqual(messages.slice(2));
  });

  it("does not go on sending a message that was refused for its length", () => {
    const messages = [ask("far too long"), ask("q2")];
    expect(fitHistory(messages, limits)).toEqual([ask("q2")]);
  });

  it("always sends the question just asked, for the server to judge", () => {
    expect(fitHistory([ask("far too long")], limits)).toEqual([ask("far too long")]);
  });

  it("is accepted by the server however long the conversation runs", () => {
    // Three bytes a character: the most text the byte cap has to allow for.
    for (const text of ["Short.", "x".repeat(1_400), "\u54f2".repeat(1_400)]) {
      for (const questions of [20, 21, 22, 200]) {
        const sent = fitHistory(conversation(questions, text));
        expect(() => validateMessages(sent)).not.toThrow();
        expect(sent[0].role).toBe("user");
        expect(sent.at(-1)?.content).toBe(`Question ${questions}?`);
        expect(Buffer.byteLength(JSON.stringify(sent))).toBeLessThan(
          LIMITS.maxBodyBytes - 1_000,
        );
      }
    }
  });
});
