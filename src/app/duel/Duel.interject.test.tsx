import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Duel from "./Duel";
import { DEMO_PHILOSOPHERS } from "@/lib/philosophers";
import { toPhilosopherDisplay } from "@/lib/philosopherDisplay";
import { getProfile } from "@/lib/profiles";
import type { SpeechStreamCallbacks } from "@/lib/useSpeech";

/**
 * Interjecting in a debate: the question goes to whoever has the floor, they
 * answer it at once, and the debate waits until "Move to…" is pressed.
 */

/** A voice that says a sentence only when the test tells it to. */
const speech = vi.hoisted(() => ({
  streams: [] as {
    philosopherId: string;
    callbacks: import("@/lib/useSpeech").SpeechStreamCallbacks;
    finish: () => void;
  }[],
}));

vi.mock("@/lib/useSpeech", () => {
  const startSpeechStream = (
    philosopherId: string,
    callbacks: SpeechStreamCallbacks,
  ) => {
    let cancelled = false;
    let finish = () => {};
    const finished = new Promise<void>((resolve) => (finish = resolve));
    speech.streams.push({ philosopherId, callbacks, finish });
    return {
      push: () => {},
      end: () => finished,
      cancel: () => {
        cancelled = true;
        finish();
      },
      get cancelled() {
        return cancelled;
      },
    };
  };
  const stop = () => {};
  const hold = () => {};
  const release = () => {};
  const analyserRef = { current: null };
  return {
    useSpeech: () => ({
      stop,
      hold,
      release,
      speaking: false,
      startSpeechStream,
      analyserRef,
    }),
  };
});

interface DuelRequest {
  speakerId: string;
  phase: string;
  interjection?: string;
  transcript: { speaker: string; content: string; toListener?: boolean }[];
}

/** Every /api/duel call, with the reply left for the test to write. */
let calls: {
  body: DuelRequest;
  signal: AbortSignal;
  send: (text: string) => Promise<void>;
  close: () => Promise<void>;
  /** The connection goes away part-way through. */
  drop: () => Promise<void>;
}[] = [];

beforeEach(() => {
  calls = [];
  speech.streams.length = 0;
  Element.prototype.scrollTo = () => {};
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
    const signal = init.signal as AbortSignal;
    signal.addEventListener("abort", () =>
      controller.error(new DOMException("Aborted", "AbortError")),
    );
    calls.push({
      body: JSON.parse(init.body as string),
      signal,
      send: (text) =>
        act(async () => {
          controller.enqueue(
            new TextEncoder().encode(JSON.stringify({ type: "text", text }) + "\n"),
          );
        }),
      // The server always ends a whole reply with this event.
      close: () =>
        act(async () => {
          controller.enqueue(new TextEncoder().encode('{"type":"done"}\n'));
          controller.close();
        }),
      drop: () => act(async () => controller.close()),
    });
    return new Response(body);
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const press = (name: RegExp) =>
  act(async () => void fireEvent.click(screen.getByRole("button", { name })));

const field = () => screen.getByPlaceholderText(/Ask or challenge/) as HTMLInputElement;

async function ask(question: string) {
  await act(async () => void fireEvent.change(field(), { target: { value: question } }));
  await act(async () => void fireEvent.keyDown(field(), { key: "Enter" }));
}

/** Kierkegaard against Sartre, with Kierkegaard's opening under way. */
async function startDebate() {
  render(
    <Duel
      philosophers={DEMO_PHILOSOPHERS.map((p) => ({
        ...toPhilosopherDisplay(p),
        shortName: getProfile(p.id)?.shortName,
      }))}
      initialPair={{ aId: "kierkegaard", bId: "sartre" }}
    />,
  );
  await press(/Begin the debate/);
  await press(/^Beginner/);
  await press(/^Begin ▶/);
}

const spoken = (sentence: string, stream = speech.streams.length - 1) =>
  act(async () => speech.streams[stream].callbacks.onSentenceStart?.(sentence));

const OPENING = "Faith is a leap. Reason stops at the edge.";

describe("interjecting while a philosopher is talking", () => {
  it("shows what the listener said, not the philosopher's words", async () => {
    await startDebate();
    await calls[0].send(OPENING);
    await calls[0].close();
    await spoken("Faith is a leap.");
    await ask("What is a leap?");

    expect(screen.getByText("What is a leap?")).toBeTruthy();
    expect(screen.getAllByText(OPENING)).toHaveLength(1);
    // A sentence of the interrupted turn that was already on its way.
    await spoken("Reason stops at the edge.", 0);
    expect(screen.getByText("What is a leap?")).toBeTruthy();
  });

  it("puts the question to the philosopher talking, straight away", async () => {
    await startDebate();
    await calls[0].send(OPENING);
    await calls[0].close();
    await spoken("Faith is a leap.");
    await ask("What is a leap?");

    expect(calls).toHaveLength(2);
    expect(calls[1].body).toMatchObject({
      speakerId: "kierkegaard",
      interjection: "What is a leap?",
      transcript: [{ speaker: "kierkegaard", content: OPENING }],
    });
    expect(speech.streams[1].philosopherId).toBe("kierkegaard");
  });

  it("keeps the same philosopher through follow-ups, until told to move on", async () => {
    await startDebate();
    await calls[0].send(OPENING);
    await calls[0].close();
    await spoken("Faith is a leap.");

    for (const [i, question] of ["What is a leap?", "Why not reason?"].entries()) {
      await ask(question);
      expect(calls[i + 1].body.speakerId).toBe("kierkegaard");
      await calls[i + 1].send(`Answer ${i}.`);
      await calls[i + 1].close();
      await act(async () => speech.streams[i + 1].finish());
      expect(screen.getByText(`Answer ${i}.`)).toBeTruthy();
    }

    expect(calls).toHaveLength(3);
    await press(/^Move to/);
    expect(calls[3].body).toMatchObject({ speakerId: "sartre", phase: "opening" });
    expect(calls[3].body.interjection).toBeUndefined();
    // Sartre can tell the asides from the argument he is there to answer.
    expect(calls[3].body.transcript.map((t) => t.toListener ?? false)).toEqual([
      false, false, true, false, true,
    ]);
  });

  it("cuts off a turn still being written at its last full sentence", async () => {
    await startDebate();
    await calls[0].send("Faith is a leap. Reason sto");
    await spoken("Faith is a leap.");
    await ask("What is a leap?");

    expect(calls[0].signal.aborted).toBe(true);
    expect(screen.getByText("Faith is a leap.")).toBeTruthy();
    expect(screen.queryByText(/Reason sto/)).toBeNull();
    expect(screen.queryByText(/Aborted/)).toBeNull();
  });

  it("does not skip a turn that was interrupted before a word was heard", async () => {
    await startDebate();
    await ask("Who are you?");
    await calls[1].send("A Dane.");
    await calls[1].close();
    await act(async () => speech.streams[1].finish());

    await press(/^Move to Kierkegaard's opening$/);
    expect(calls[2].body).toMatchObject({ speakerId: "kierkegaard", phase: "opening" });
  });

  it("gives the question back if the answer fails", async () => {
    await startDebate();
    await calls[0].send(OPENING);
    await calls[0].close();
    await spoken("Faith is a leap.");
    vi.stubGlobal("fetch", async () =>
      Response.json({ error: "Generation failed." }, { status: 500 }),
    );
    await ask("What is a leap?");

    await waitFor(() => expect(screen.getByText("Generation failed.")).toBeTruthy());
    expect(field().value).toBe("What is a leap?");
    expect(screen.getByText(OPENING)).toBeTruthy();
  });
});

describe("the main button", () => {
  const mainButton = () =>
    screen.getByRole("button", { name: /^(Begin ▶|Move to .*|Interject)$/ });

  it("becomes Interject while something is typed, and sends it", async () => {
    await startDebate();
    await calls[0].send(OPENING);
    await calls[0].close();
    await spoken("Faith is a leap.");
    expect(mainButton().textContent).toBe("Move to Sartre's opening");

    await press(/^Type a question$/);
    await act(async () => void fireEvent.change(field(), { target: { value: "Why?" } }));
    expect(mainButton().textContent).toBe("Interject");
    await press(/^Interject$/);

    expect(calls[1].body).toMatchObject({ speakerId: "kierkegaard", interjection: "Why?" });
    expect(mainButton().textContent).toBe("Move to Sartre's opening");
  });

  it("skips the rest of a speech, leaving it to be read", async () => {
    await startDebate();
    await calls[0].send(OPENING);
    await calls[0].close();
    await spoken("Faith is a leap.");
    await press(/^Move to/);

    expect(screen.getByText(OPENING)).toBeTruthy();
    expect(calls[1].body).toMatchObject({ speakerId: "sartre", phase: "opening" });
  });

  it("skips a speech that is still being written", async () => {
    await startDebate();
    await calls[0].send("Faith is a leap. Reason sto");
    await spoken("Faith is a leap.");
    await press(/^Move to/);

    expect(calls[0].signal.aborted).toBe(true);
    expect(calls[1].body).toMatchObject({
      speakerId: "sartre",
      transcript: [{ speaker: "kierkegaard", content: "Faith is a leap." }],
    });
  });

  it("skips an answer to the listener and returns to the debate", async () => {
    await startDebate();
    await calls[0].send(OPENING);
    await calls[0].close();
    await spoken("Faith is a leap.");
    await ask("Why?");
    await press(/^Move to/);

    expect(calls[2].body).toMatchObject({ speakerId: "sartre", phase: "opening" });
  });

  it("does not lose a turn to a double press", async () => {
    await startDebate();
    await calls[0].send(OPENING);
    await calls[0].close();
    await spoken("Faith is a leap.");
    await press(/^Move to/);
    await press(/^Move to/);

    expect(calls).toHaveLength(2);
    expect(calls[1].signal.aborted).toBe(false);
  });
});

describe("the main button names what it starts", () => {
  const PHASES = [
    "Move to Sartre's opening",
    "Move to Kierkegaard's critique",
    "Move to Sartre's critique",
    "Move to Kierkegaard's rebuttal",
    "Move to Sartre's rebuttal",
    "Move to Kierkegaard's cross-examination",
    "Move to Sartre's cross-examination",
    "Move to Kierkegaard's cross-examination",
    "Move to Sartre's cross-examination",
    "Move to the recap",
  ];

  it("the whole way through, while they talk and once they have finished", async () => {
    await startDebate();
    for (const [i, label] of PHASES.entries()) {
      // Before a word is heard, while it is spoken, and after it is over.
      const button = () => screen.getByRole("button", { name: label });
      expect(button().getAttribute("aria-disabled")).toBe("true");
      await calls[i].send(`Turn ${i}.`);
      await spoken(`Turn ${i}.`);
      expect(button().getAttribute("aria-disabled")).toBe("false");
      await calls[i].close();
      await act(async () => speech.streams[i].finish());
      await act(async () => void fireEvent.click(button()));
    }
    expect(calls[10].body.phase).toBe("recap");
    expect(screen.getByRole("heading", { name: "Recap" })).toBeTruthy();
    await calls[10].send("They differ.");
    await calls[10].close();
    expect(screen.getByRole("button", { name: "Stage another duel" })).toBeTruthy();
  });

  it("ignores what is typed in a question box that has been put away", async () => {
    await startDebate();
    await calls[0].send(OPENING);
    await calls[0].close();
    await spoken("Faith is a leap.");
    await press(/^Type a question$/);
    await act(async () => void fireEvent.change(field(), { target: { value: "Why?" } }));
    await press(/^Hide the question box$/);
    await press(/^Move to Sartre's opening$/);
    expect(calls[1].body.interjection).toBeUndefined();
  });
});

describe("the stage", () => {
  const onStage = () => screen.getByRole("heading", { level: 1 }).textContent;
  const subtitle = () => document.querySelector("[aria-live=polite].font-serif")?.textContent;

  it("starts face to face, then gives the middle to whoever has the floor", async () => {
    await startDebate();
    expect(screen.queryByText("vs")).toBeNull();
    expect(onStage()).toBe("Søren Kierkegaard");
    await calls[0].send(OPENING);
    await calls[0].close();
    await spoken("Faith is a leap.");
    expect(subtitle()).toBe("Faith is a leap.");
    await spoken("Reason stops at the edge.");
    expect(subtitle()).toBe("Reason stops at the edge.");

    // He keeps it in the pause after his turn, until the listener moves on.
    await act(async () => speech.streams[0].finish());
    expect(onStage()).toBe("Søren Kierkegaard");
    await press(/^Move to/);
    expect(onStage()).toBe("Jean-Paul Sartre");
    expect(subtitle()).toBeUndefined();
  });

  it("gives the screen to the transcript when muted", async () => {
    await startDebate();
    await calls[0].send(OPENING);
    await calls[0].close();
    await spoken("Faith is a leap.");
    await act(async () => speech.streams[0].finish());
    await press(/^Mute voice$/);

    expect(screen.getByText(/Voice off/)).toBeTruthy();
    expect(screen.getAllByText(OPENING)).toHaveLength(1);
    await press(/^Move to Sartre's opening$/);
    await calls[1].send("Existence comes first.");
    expect(speech.streams).toHaveLength(1);
    expect(screen.getByText("Existence comes first.")).toBeTruthy();
  });
});

describe("a debate that goes wrong", () => {
  it("does not take half a turn for a whole one", async () => {
    await startDebate();
    await calls[0].send("Faith is a");
    await spoken("Faith is a");
    await calls[0].drop();

    expect(screen.getByRole("alert").textContent).toContain("cut off");
    expect(screen.queryByText("Faith is a")).toBeNull();
    // The same turn is still the next one.
    await press(/^Begin ▶/);
    expect(calls[1].body).toMatchObject({ speakerId: "kierkegaard", phase: "opening" });
  });

  it("asks before throwing a debate away", async () => {
    await startDebate();
    await calls[0].send(OPENING);
    await spoken("Faith is a leap.");

    await press(/New duel/);
    expect(screen.getAllByText(/Faith is a leap/).length).toBeGreaterThan(0);
    await press(/Discard this debate/);
    expect(screen.getByText("Stage a Duel")).toBeTruthy();
  });
});

describe("the setup screen", () => {
  it("opens one list at a time and closes it on a choice", async () => {
    render(
      <Duel
        philosophers={DEMO_PHILOSOPHERS.map(toPhilosopherDisplay)}
        initialPair={{ aId: "kierkegaard", bId: "sartre" }}
      />,
    );
    expect(screen.queryByRole("button", { name: /Immanuel Kant/ })).toBeNull();
    await press(/Kierkegaard/);
    await press(/Immanuel Kant/);
    expect(screen.getAllByRole("button", { name: /Immanuel Kant/ })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /Kierkegaard/ })).toBeNull();
  });
});
