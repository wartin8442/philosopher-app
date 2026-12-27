import type { ChatMessage } from "./types";
import { LIMITS } from "./security/config";

/**
 * How much of a conversation is sent, in characters.
 *
 * Below the server's own `maxTotalChars` because the body is also capped in
 * bytes: at three bytes a character, which Chinese or Hindi needs, 24,000
 * characters would be refused by `maxBodyBytes` first.
 */
const HISTORY_CHARS = 20_000;

/**
 * The conversation as sent to /api/chat, which rejects one that is too long.
 *
 * Only the most recent messages that fit are sent, so the philosopher forgets
 * the oldest exchanges while the reader keeps the whole transcript on screen.
 * The question just asked is always sent. What is left starts on a question,
 * because a model takes its history from the user's side first.
 */
export function fitHistory(
  messages: ChatMessage[],
  limits: { maxMessages: number; maxMessageChars: number; maxTotalChars: number } = {
    ...LIMITS,
    maxTotalChars: HISTORY_CHARS,
  },
): ChatMessage[] {
  let start = messages.length - 1;
  let chars = messages[start]?.content.length ?? 0;
  while (start > 0 && messages.length - start < limits.maxMessages) {
    const { length } = messages[start - 1].content;
    // A message refused for its own length would have everything after it
    // refused too, for as long as it was sent.
    if (length > limits.maxMessageChars) break;
    if (chars + length > limits.maxTotalChars) break;
    chars += length;
    start -= 1;
  }
  while (start < messages.length - 1 && messages[start].role !== "user") start += 1;
  return messages.slice(Math.max(0, start));
}
