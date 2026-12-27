import { describe, expect, it } from "vitest";
import { buildSystemPrompt, REPLY_WORDS } from "./llm";
import { DEMO_PHILOSOPHERS } from "../philosophers";
import { ANSWER_LEVELS } from "../types";

const [philosopher] = DEMO_PHILOSOPHERS;

describe("answer levels", () => {
  it.each(ANSWER_LEVELS.map((l) => l.id))("gives %s its own reply length", (answerLevel) => {
    const { system } = buildSystemPrompt({ philosopher, answerLevel });
    expect(system).toContain(`about ${REPLY_WORDS[answerLevel].reply} words`);
    // The level has to come after the persona it takes precedence over.
    expect(system.indexOf("Answer level:")).toBeGreaterThan(
      system.indexOf(philosopher.systemPrompt),
    );
  });

  it("grows from beginner to advanced, with shorter answers to an interruption", () => {
    const { beginner, intermediate, advanced } = REPLY_WORDS;
    expect(beginner.reply).toBeLessThan(intermediate.reply);
    expect(intermediate.reply).toBeLessThan(advanced.reply);
    for (const { reply, aside } of Object.values(REPLY_WORDS)) {
      expect(aside).toBeLessThan(reply);
    }
  });
});
