# RAG: documentation only

**RAG is not connected to the app.** Nothing is looked up before a philosopher
answers. Replies come from the philosopher's written instructions
(`src/lib/philosophers.ts`), the conversation so far, and the AI model.

Disconnected on 28 December 2026. The code, the data and the notes are kept here
so the work can be read, checked or picked up again.

## What is in this folder

| File | What it holds |
| --- | --- |
| [kierkegaard_notes.md](kierkegaard_notes.md) | 77 detailed notes on four books, sorted by book and chapter. 56 are approved. |
| [kierkegaard_test_questions.md](kierkegaard_test_questions.md) | 64 spoken-style questions, with the note each one should bring up |
| [kierkegaard_with_and_without_notes.md](kierkegaard_with_and_without_notes.md) | Both answers to every question, and what the notes changed |

## Why it is off

The 56 approved notes were tested on 64 questions, with the notes and without
any. Most answers came out much the same. The notes clearly improved 7 and made
2 worse. The search found a right note for 27 of the 38 questions that had one,
and brought up notes for 6 of the 13 questions that needed none.

This was one run per question, read by Claude, which knew which side was which.
Treat it as a first look and not as proof.

The 77 notes were never connected to the app. What was connected, for every
philosopher, was a smaller version: up to two short excerpts from the `sources`
list in `philosophers.ts`, added to the prompt when they matched the question.
The test did not measure those excerpts. They were disconnected along with
everything else.

## How it used to work

1. While the person was speaking, the browser sent the words so far to
   `/api/retrieve`, so the search could start early.
2. The server turned the question into numbers that stand for its meaning, using
   a small model that ran on the server itself.
3. It compared those numbers with the ones stored for each excerpt, and added a
   smaller score for shared words.
4. Up to two excerpts that scored high enough were added to the end of the
   prompt, after the part that Anthropic caches.
5. If the search was slow or not ready, it used shared words alone, so it never
   held up the reply.

## What is still on disk

| Path | What it is | Used by the running app |
| --- | --- | --- |
| `src/lib/retrieval.ts`, `retrieval-cache.ts` | Search, scoring and short-term memory | No |
| `src/lib/embeddings.ts` | The small model that compares meanings | No, only the build step and scripts |
| `src/data/source-embeddings.json` | Stored numbers, plus the section summaries | Only the summaries, for Show sources |
| `src/lib/philosophers.ts`, `sources` lists | Short excerpts for each philosopher | Only for Show sources |
| `scripts/retrieval-check.ts`, `rag-*.ts` | Tests and measurements | No |
| `data/rag/` | Notes, summaries and test results | No |

**Show sources is separate and still works.** When someone turns it on, a small
model picks which sources match a reply that is already finished. It never
changes what the philosopher says.

## Connecting it again

The commit "Disconnect RAG from the app" shows every line that was removed.
Reverting it brings back the old version. In short:

1. In `src/app/api/chat/route.ts`, call `retrieveSources()` on the last user
   message and pass `formatGrounding()` of the result to `buildSystemPrompt` as
   `grounding`.
2. Call `warmEmbedder()` when the server starts, in `src/instrumentation.ts`.
3. Bring back `/api/retrieve`, its rate limit, and the early search in
   `Conversation.tsx`. This step only saves time.
4. Put the wording about partial transcripts and the five-minute memory back in
   `src/components/PrivacyNotice.tsx`.
5. Change the test in `src/app/api/chat/route.test.ts` that checks nothing is
   looked up.

To use the 77 notes, the matching score also has to be set again. The old one was
tuned for four excerpts per philosopher and would let notes into nearly every
reply.

Evaluation condition B ("with retrieval") is refused by `/api/chat` while RAG is
disconnected. Conditions A and C still run.

## Sources and credit

The notes are in our own words. Credits and links are at the end of
[kierkegaard_notes.md](kierkegaard_notes.md). No qualified human has checked them
against the books.
