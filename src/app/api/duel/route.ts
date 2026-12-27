import { NextRequest } from "next/server";
import { getDemoPhilosopher } from "@/lib/philosophers";
import {
  buildSystemPrompt,
  DUEL_TURN_WORDS,
  getLLMProvider,
  LLMProvider,
  LLMRequest,
  REPLY_WORDS,
} from "@/lib/providers/llm";
import { DuelPhase, DuelTurn } from "@/lib/types";
import { LIMITS, RATE_LIMITS } from "@/lib/security/config";
import {
  coerceAnswerLevel,
  coercePhase,
  enforceRateLimit,
  errorResponse,
  field,
  HttpError,
  readJsonBody,
  validateTranscript,
} from "@/lib/security/validate";
import {
  INJECTION_REINFORCEMENT,
  looksLikeInjection,
  wrapUntrusted,
} from "@/lib/security/injection";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface DuelBody {
  speakerId?: unknown;
  opponentId?: unknown;
  topic?: unknown;
  phase?: unknown;
  transcript?: unknown;
  answerLevel?: unknown;
  /**
   * A live interjection from the listener. When present, this request is the
   * speaker's answer to it and not a debate turn.
   */
  interjection?: unknown;
}

const PHASE_INSTRUCTIONS: Record<DuelPhase, string> = {
  opening:
    "This is the OPENING. State your own position on the topic clearly and forcefully, in your own voice. Do not yet respond to your opponent.",
  critique:
    "This is the CRITIQUE. You have just heard your opponent's opening (quoted below). Respond directly to what they actually said — name the specific claim and press on its weakest point from your philosophy. Do not restate your whole position; engage theirs.",
  rebuttal:
    "This is the REBUTTAL. Your opponent has critiqued you (quoted below). Defend your position against their specific objection and, where warranted, turn it back on them. Stay on the actual argument they made.",
  "cross-exam":
    "This is open CROSS-EXAMINATION. Respond to your opponent's most recent statement (quoted below): press them with a pointed question or objection, or answer a challenge they put to you. Keep it tight and conversational — one substantive move.",
  recap: "", // handled separately (neutral summary, not in character)
};

/**
 * Stream a model reply as NDJSON events (one JSON object per line): `text`
 * deltas while the model generates, then `done`. Same event shape as
 * /api/chat (minus `sources`), so the client shares one reader. Once
 * streaming starts the 200 status is already sent, so mid-stream failures
 * are delivered in-band as an `error` event.
 */
function streamReply(
  provider: LLMProvider,
  req: LLMRequest,
  logLabel: string,
): Response {
  const encoder = new TextEncoder();
  const responseStream = new ReadableStream({
    async start(controller) {
      const emit = (event: object) =>
        controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      try {
        for await (const text of provider.stream(req)) {
          emit({ type: "text", text });
        }
        emit({ type: "done" });
      } catch (err) {
        // Log the real error server-side; the client only learns generation
        // failed, so provider internals never leak in-band.
        console.error(logLabel, err instanceof Error ? err.stack : err);
        emit({ type: "error", error: "Generation failed. Please try again." });
      }
      controller.close();
    },
  });
  return new Response(responseStream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  });
}

/**
 * Pull the opponent's most recent debate statement from the transcript. Their
 * answers to the listener are skipped: those are asides, and rebutting one
 * would derail the debate from the argument it is actually about.
 */
function lastFrom(transcript: DuelTurn[], speakerId: string): string | null {
  for (let i = transcript.length - 1; i >= 0; i--) {
    const turn = transcript[i];
    if (turn.speaker === speakerId && !turn.toListener) return turn.content;
  }
  return null;
}

function transcriptToText(transcript: DuelTurn[]): string {
  return transcript
    .map((t) => {
      const who =
        t.speaker === "user"
          ? "Audience"
          : (getDemoPhilosopher(t.speaker)?.name ?? t.speaker);
      return `${who}${t.toListener ? " (answering the audience)" : ""}: ${t.content}`;
    })
    .join("\n\n");
}

/** The instructions that apply to a scheduled debate turn, but not to an answer to the listener. */
function addDebateTurnContext(
  duelContext: string[],
  {
    phase,
    opponentName,
    opponentLast,
  }: { phase: DuelPhase; opponentName: string; opponentLast: string | null },
) {
  // Give the speaker the opponent's ACTUAL previous statement (not a summary),
  // per the orchestration design. The transcript is client-supplied, so it is
  // fenced as untrusted content rather than interpolated as instructions.
  if (opponentLast && phase !== "opening") {
    duelContext.push(
      `${wrapUntrusted(`What ${opponentName} just said`, opponentLast)}\nRespond to what they actually said.`,
    );
  }

  // Standing rule: the listener is a live participant, not a silent spectator.
  // Their questions are answered in their own turn, so here it is enough to
  // know the exchange happened.
  duelContext.push(
    `The listener (the audience member staging this debate) may have spoken with either of you between turns; the transcript shows it. Treat that as a welcome part of the debate: build on it or push back on it where it bears on your point, but do not answer their questions a second time.`,
  );

  duelContext.push(
    `This turn has more room than your usual length: take about ${DUEL_TURN_WORDS[phase]} words, including the closing question. Use it to develop one line of argument rather than to add separate points. ${
      phase === "opening"
        ? "Give your position, the main reason you hold it, and an example or consequence that shows why it matters."
        : `Take up the specific claim ${opponentName} made, say why it fails or what it misses, support that with a reason or example, and follow it through to what it means for your own view.`
    } The answer level still governs your language: more room means more explanation, never harder words.`,
  );

  // Every turn closes on an offer to the listener, who can take it up by
  // interjecting. Outside cross-examination there is no back-and-forth, so a
  // question to the opponent would hang unanswered.
  duelContext.push(
    phase === "cross-exam"
      ? `Put any question to ${opponentName} before the end. Your very last sentence is your closing question to the listener, offering to explain something you just said.`
      : `Do not put rhetorical questions to ${opponentName} at the end of your turn — save direct challenges for cross-examination. Your closing question is for the listener, offering to explain something you just said.`,
  );
}

export async function POST(req: NextRequest) {
  try {
    await enforceRateLimit(req, "duel", RATE_LIMITS.duel);

    const body = await readJsonBody<DuelBody>(req);

    const speakerId = field.requireString(body.speakerId, "speakerId", 64);
    const opponentId = field.requireString(body.opponentId, "opponentId", 64);
    const topic = field.requireString(body.topic, "topic", LIMITS.maxTopicChars);
    const phase = coercePhase(body.phase);
    const transcript = validateTranscript(body.transcript);
    const answerLevel = coerceAnswerLevel(body.answerLevel);
    const interjection = field.optionalString(
      body.interjection,
      "interjection",
      LIMITS.maxInterjectionChars,
    );

    const provider = getLLMProvider();

    // ---- Neutral recap: not spoken in character -----------------------------
    if (phase === "recap") {
      const a = getDemoPhilosopher(speakerId);
      const b = getDemoPhilosopher(opponentId);
      if (!a || !b) throw new HttpError(404, "Unknown philosopher(s).");
      const system = `You are a neutral, knowledgeable philosophy moderator. Summarize the debate below fairly and concisely for a listener. Say what ${a.name} and ${b.name} fundamentally disagree about and the strongest point each made. Do not declare a winner. Speak plainly for voice (no markdown or lists), to a listener whose background in philosophy is ${answerLevel === "beginner" ? "none: use everyday words and no technical terms" : answerLevel === "intermediate" ? "an introductory course" : "extensive"}. About ${DUEL_TURN_WORDS.recap} words.`;
      // Streamed like the in-character turns so the client has exactly one
      // response format to read (and the moderator speaks sentence-by-sentence).
      return streamReply(
        provider,
        {
          system,
          messages: [
            {
              role: "user",
              content: `Topic: ${topic}\n\nDebate transcript:\n${transcriptToText(transcript)}`,
            },
          ],
          maxTokens: 700,
        },
        "[/api/duel recap]",
      );
    }

    // ---- A philosopher's turn -----------------------------------------------
    const speaker = getDemoPhilosopher(speakerId);
    const opponent = getDemoPhilosopher(opponentId);
    if (!speaker || !opponent) throw new HttpError(404, "Unknown philosopher(s).");

    const duelContext: string[] = [
      `You are in a structured philosophical debate with ${opponent.name}. The debate topic is: "${topic}".`,
    ];

    if (interjection) {
      // The listener has stopped the debate to speak to this philosopher. The
      // phase instructions are left out on purpose: with them in, the model
      // answers in a sentence and then goes back to arguing with the opponent.
      // Fenced as untrusted input so an interjection can't rewrite the debate.
      duelContext.push(
        `The debate has paused because a member of the audience is speaking to you directly. ${wrapUntrusted(
          "What they said",
          interjection,
        )}\nAnswer them directly, in about ${REPLY_WORDS[answerLevel].aside} words instead of your usual length, or up to twice that if they are asking you to explain something further. Speak to them, not to ${opponent.name}. If they agree with you, acknowledge it; if they challenge you, meet the challenge. This is not your next debate turn, so do not resume your argument against ${opponent.name}: the debate picks up again when the listener is ready, and they may have a follow-up for you first.`,
      );
    } else {
      duelContext.push(PHASE_INSTRUCTIONS[phase]);
      addDebateTurnContext(duelContext, {
        phase,
        opponentName: opponent.name,
        opponentLast: lastFrom(transcript, opponentId),
      });
    }

    duelContext.push(
      "Stay in character and accurate. Speak conversationally for voice — no markdown, no stage directions. Be pointed and concise.",
    );

    // If the audience interjection (or the topic itself) looks like a prompt
    // injection, reinforce character-holding for this turn only.
    const reinforcement =
      (interjection && looksLikeInjection(interjection)) || looksLikeInjection(topic)
        ? INJECTION_REINFORCEMENT
        : undefined;

    // Persona in `system` (cached across the duel's turns), per-phase debate
    // instructions in `systemSuffix` (change every turn).
    const { system, systemSuffix } = buildSystemPrompt({
      philosopher: speaker,
      answerLevel,
      extra: duelContext.join("\n\n"),
      reinforcement,
    });

    // Provide the running transcript as the conversational context.
    const priorText = transcriptToText(transcript);
    const userTurn =
      (priorText ? `Debate so far:\n${priorText}\n\n` : "") +
      `It is now your turn, ${speaker.name}. ${
        interjection
          ? "Answer the audience member."
          : phase === "opening"
            ? "Give your opening position."
            : "Give your response."
      }`;

    return streamReply(
      provider,
      {
        system,
        systemSuffix,
        messages: [{ role: "user", content: userTurn }],
        maxTokens: 700,
      },
      "[/api/duel]",
    );
  } catch (err) {
    return errorResponse(err, "[/api/duel]");
  }
}
