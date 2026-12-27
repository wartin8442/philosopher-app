import type { ChatMessage } from "./types";

/**
 * Where the visitor had got to, kept in their own browser so a reload or the
 * Back button does not throw it away. Nothing here is ever sent anywhere.
 *
 * Two lifetimes, on purpose:
 *
 *   sessionStorage   what someone said (a conversation, their quiz answers).
 *                    It is personal, so it goes when the tab closes.
 *   localStorage     how far into a lesson they are. It is only a position,
 *                    and a lesson is something people come back to tomorrow.
 *
 * Every read is validated: this is data from an older build, or from a script
 * that has since been rewritten, and a bad entry must mean "start fresh"
 * rather than a crash. `components/PrivacyNotice.tsx` describes what is kept
 * here — change the two together.
 */

type Kind = "session" | "local";

// `window.sessionStorage` itself throws where storage is blocked, so the
// lookup has to sit inside the callers' try blocks.
function store(kind: Kind): Storage {
  return kind === "session" ? window.sessionStorage : window.localStorage;
}

function read(kind: Kind, key: string): unknown {
  try {
    const raw = store(kind).getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function write(kind: Kind, key: string, value: unknown) {
  try {
    store(kind).setItem(key, JSON.stringify(value));
  } catch {
    // Unavailable or full. Losing the memory is fine; interrupting is not.
  }
}

function remove(kind: Kind, key: string) {
  try {
    store(kind).removeItem(key);
  } catch {
    // As above.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

// ---- Conversations ----------------------------------------------------------

/**
 * A conversation opened about a particular book, or from a suggested prompt,
 * is a different conversation from the general one with the same philosopher.
 */
export function conversationKey(
  philosopherId: string,
  workSlug?: string,
  promptId?: string,
): string {
  return ["conversation", philosopherId, workSlug ?? "", promptId ?? ""].join(":");
}

export function saveConversation(key: string, messages: ChatMessage[]) {
  if (!messages.length) return remove("session", key);
  write(
    "session",
    key,
    messages.map(({ role, content }) => ({ role, content })),
  );
}

export function loadConversation(key: string): ChatMessage[] {
  const saved = read("session", key);
  if (!Array.isArray(saved)) return [];
  const valid = saved.every(
    (m) =>
      isRecord(m) &&
      (m.role === "user" || m.role === "assistant") &&
      typeof m.content === "string",
  );
  return valid ? (saved as ChatMessage[]) : [];
}

// ---- Lessons ----------------------------------------------------------------

export interface LessonProgress {
  sectionIndex: number;
  /** The line he was on, which is the one to start again from. */
  line: number;
  /** The most lines ever heard in each section. */
  linesHeard: number[];
}

const lessonKey = (philosopherId: string, moduleId: string) =>
  `lesson:${philosopherId}:${moduleId}`;

export function saveLessonProgress(
  philosopherId: string,
  moduleId: string,
  progress: LessonProgress,
) {
  write("local", lessonKey(philosopherId, moduleId), progress);
}

export function clearLessonProgress(philosopherId: string, moduleId: string) {
  remove("local", lessonKey(philosopherId, moduleId));
}

/**
 * `lineCounts` is the lesson as it stands today. A script that has gained or
 * lost a line since the position was saved would resume somewhere wrong, so a
 * position that no longer fits is dropped.
 */
export function loadLessonProgress(
  philosopherId: string,
  moduleId: string,
  lineCounts: number[],
): LessonProgress | null {
  const saved = read("local", lessonKey(philosopherId, moduleId));
  if (!isRecord(saved)) return null;
  const { sectionIndex, line, linesHeard } = saved;
  if (!isCount(sectionIndex) || !isCount(line) || !Array.isArray(linesHeard)) {
    return null;
  }
  if (sectionIndex >= lineCounts.length || line > lineCounts[sectionIndex]) {
    return null;
  }
  if (
    linesHeard.length !== lineCounts.length ||
    !linesHeard.every((n, i) => isCount(n) && n <= lineCounts[i])
  ) {
    return null;
  }
  // The very first line is where "Begin" starts anyway.
  if (sectionIndex === 0 && line === 0) return null;
  return { sectionIndex, line, linesHeard };
}

// ---- The guided quiz --------------------------------------------------------

const QUIZ_KEY = "guided-quiz";

export function saveQuiz(state: object) {
  write("session", QUIZ_KEY, state);
}

export function loadQuiz(): Record<string, unknown> | null {
  const saved = read("session", QUIZ_KEY);
  return isRecord(saved) ? saved : null;
}

export function clearQuiz() {
  remove("session", QUIZ_KEY);
}
