import type { DuelTurn } from "./types";
import { LIMITS } from "./security/config";

/** Part of a question-and-answer with the listener, not of the debate itself. */
function isAside(turn: DuelTurn): boolean {
  return turn.speaker === "user" || turn.toListener === true;
}

/**
 * The transcript as sent to /api/duel, which rejects one that is too long.
 *
 * The debate proper is a fixed eleven turns and always fits, but the listener
 * may question a philosopher as often as they like. Left alone, enough
 * questions would make every later request fail and strand the debate, so the
 * oldest asides are forgotten first and the debate turns are never dropped.
 */
export function fitTranscript(
  transcript: DuelTurn[],
  limits: { maxTranscriptTurns: number; maxTotalChars: number } = LIMITS,
): DuelTurn[] {
  const kept = [...transcript];
  let chars = kept.reduce((sum, t) => sum + t.content.length, 0);
  while (kept.length > limits.maxTranscriptTurns || chars > limits.maxTotalChars) {
    const oldest = kept.findIndex(isAside);
    if (oldest < 0) break;
    chars -= kept[oldest].content.length;
    kept.splice(oldest, 1);
  }
  return kept;
}

/**
 * What to keep of a turn that was cut off while still being written: up to the
 * last finished sentence, so the bubble does not stop in the middle of a word.
 */
export function trimToSentence(text: string): string {
  const finished = text.match(/^[\s\S]*[.!?]["'”’)]*(?=\s|$)/);
  return finished ? finished[0] : `${text.trimEnd()}…`;
}
