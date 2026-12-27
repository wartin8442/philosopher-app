"use client";

import {
  ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import AiDisclaimer from "@/components/AiDisclaimer";
import ConfirmButton from "@/components/ConfirmButton";
import ErrorBanner from "@/components/ErrorBanner";
import Portrait from "@/components/Portrait";
import MicButton from "@/components/MicButton";
import LevelSelectOverlay from "@/components/LevelSelectOverlay";
import ListeningOverlay from "@/components/ListeningOverlay";
import SettingsPanel from "@/components/SettingsPanel";
import DuelStage, { type PortraitRects } from "./DuelStage";
import type { PhilosopherDisplay } from "@/lib/philosopherDisplay";
import { getDuelTopics } from "@/lib/starters";
import { fitTranscript, trimToSentence } from "@/lib/duelTranscript";
import { errorFromResponse, requestErrorMessage } from "@/lib/requestError";
import { useSettings } from "@/lib/settings";
import { SpeechStream, useSpeech } from "@/lib/useSpeech";
import { useSpeechRecognition } from "@/lib/useSpeechRecognition";
import { useStickToBottom } from "@/lib/useStickToBottom";
import { useWakeLock } from "@/lib/useWakeLock";
import { AnswerLevel, DuelPhase, DuelTurn, DUEL_PHASES } from "@/lib/types";
import { track } from "@/lib/analytics";

interface Step {
  speaker: string; // philosopher id, or "moderator" for recap
  phase: DuelPhase;
}

/** What the screen needs to know about the turn underway. */
interface TurnUnderway {
  speaker: string;
  phase: DuelPhase;
  /** Its place in the step list; null for an answer to the listener. */
  step: number | null;
  /** The listener's question, when this turn is the answer to one. */
  question?: string;
}

/** The turn being generated or spoken right now. */
interface ActiveTurn {
  speaker: string;
  phase: DuelPhase;
  /**
   * Whether moving on has anything to skip. A debate turn that has not been
   * heard yet does not: it is what the last press asked for, so a double press
   * must not throw it away.
   */
  canSkip: () => boolean;
  /**
   * Stop here and hand the floor back at once. What the turn has already said
   * stays in the transcript; nothing it produces afterwards can touch it.
   */
  interrupt: () => void;
}

/** Build the fixed debate structure for the chosen pair. */
function buildSteps(a: string, b: string): Step[] {
  return [
    { speaker: a, phase: "opening" },
    { speaker: b, phase: "opening" },
    { speaker: a, phase: "critique" },
    { speaker: b, phase: "critique" },
    { speaker: a, phase: "rebuttal" },
    { speaker: b, phase: "rebuttal" },
    { speaker: a, phase: "cross-exam" },
    { speaker: b, phase: "cross-exam" },
    { speaker: a, phase: "cross-exam" },
    { speaker: b, phase: "cross-exam" },
    { speaker: "moderator", phase: "recap" },
  ];
}

// Latency numbers go to the browser console in dev builds only. Next.js
// inlines NODE_ENV at build time, so in production this whole flag is `false`
// and the logging code is dead.
const DEV = process.env.NODE_ENV === "development";

/**
 * POST one duel turn and deliver the LLM text chunks as they stream.
 * Throws on HTTP failure or an in-stream error event.
 */
async function streamDuelTurn(
  body: Record<string, unknown>,
  onText: (text: string) => void,
  signal?: AbortSignal,
) {
  const res = await fetch("/api/duel", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) throw await errorFromResponse(res);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;
  let heard = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const event = JSON.parse(line) as {
        type: string;
        text?: string;
        error?: string;
      };
      if (event.type === "text") {
        heard ||= !!event.text?.trim();
        onText(event.text ?? "");
      } else if (event.type === "done") finished = true;
      else if (event.type === "error")
        throw new Error(event.error || "The reply was interrupted.");
    }
  }
  // A dropped connection can end the stream without an error, so the closing
  // event is the only proof that this is the whole turn.
  if (!finished) throw new Error("The reply was cut off. Use the button below to try again.");
  if (!heard) throw new Error("No reply came back. Use the button below to try again.");
}

/**
 * A pre-started opening turn. The fetch begins the moment the user leaves
 * the setup screen and buffers LLM text here until Begin is pressed, so the
 * pause before Begin doubles as the first philosopher's thinking time.
 */
interface PrefetchedTurn {
  /** Guards against consuming a prefetch whose inputs no longer match. */
  key: string;
  chunks: string[];
  done: boolean;
  error: string | null;
  /** Wakes the consumer when a chunk lands or the stream settles. */
  notify: (() => void) | null;
  controller: AbortController;
}

function openingKey(
  aId: string,
  bId: string,
  topic: string,
  answerLevel: string,
) {
  return `${aId}|${bId}|${answerLevel}|${topic}`;
}

function prefetchOpening(
  aId: string,
  bId: string,
  topic: string,
  answerLevel: string,
): PrefetchedTurn {
  const state: PrefetchedTurn = {
    key: openingKey(aId, bId, topic, answerLevel),
    chunks: [],
    done: false,
    error: null,
    notify: null,
    controller: new AbortController(),
  };
  (async () => {
    try {
      await streamDuelTurn(
        {
          speakerId: aId,
          opponentId: bId,
          topic,
          phase: "opening",
          transcript: [],
          answerLevel,
        },
        (text) => {
          state.chunks.push(text);
          state.notify?.();
        },
        state.controller.signal,
      );
    } catch (err) {
      state.error = requestErrorMessage(err);
    } finally {
      state.done = true;
      state.notify?.();
    }
  })();
  return state;
}

const PHASE_LABEL: Record<string, string> = Object.fromEntries(
  DUEL_PHASES.map((p) => [p.id, p.label]),
);

/** The house gold, for what belongs to neither philosopher. */
const NEUTRAL_ACCENT = "#c9a24b";

/** A philosopher as the duel shows them: `shortName` is for tight places. */
export type DuelPhilosopher = PhilosopherDisplay & { shortName?: string };

export interface DuelProps {
  /**
   * The demo roster as display-only records. Resolved by the server component
   * so `lib/philosophers.ts` — ~96KB, nearly all of it system prompts and
   * grounding excerpts the browser must never receive — stays server-side.
   */
  philosophers: DuelPhilosopher[];
  /**
   * A pair to open on, from `/duel?a=…&b=…`. The diagnostic's results screen
   * proposes specific matchups (D10) and this is how it hands one over.
   * Resolved and validated by the server component; the picker is still shown,
   * so this only changes which two faces it starts on.
   *
   * Deliberately just the two ids. The proposed *question* is not carried in
   * the URL — it is re-derived from the pair below, so a hand-edited link
   * cannot push an arbitrary string into the debate topic, which is sent to
   * the model.
   */
  initialPair?: { aId: string; bId: string };
}

export default function Duel({ philosophers, initialPair }: DuelProps) {
  // Replaces the old `getDemoPhilosopher` lookups, which are what dragged the
  // persona module into this bundle.
  const byId = useMemo(
    () => new Map(philosophers.map((p) => [p.id, p])),
    [philosophers],
  );
  const { settings, update, loaded } = useSettings();
  /** Muted, there is no voice to watch: the transcript is the screen. */
  const textMode = !settings.voiceEnabled;
  const {
    stop: stopSpeaking,
    hold: holdSpeech,
    release: releaseSpeech,
    speaking,
    startSpeechStream,
    analyserRef,
  } = useSpeech();

  const [aId, setAId] = useState<string>(
    initialPair?.aId ?? philosophers[0]?.id ?? "",
  );
  const [bId, setBId] = useState<string>(
    initialPair?.bId ?? philosophers[1]?.id ?? "",
  );
  /**
   * Arriving from a proposed matchup pre-fills the question that was proposed.
   *
   * Derived from the pair rather than passed in the URL: it is the same
   * `getDuelTopics(a, b)[0]` the diagnostic's results card displayed, so the
   * two cannot drift, and no arbitrary string can be pushed into the debate
   * topic — which reaches the model — by editing a link. The user can still
   * rewrite it, and the matching curated chip lights up because the chip
   * styling already compares against `topic`.
   */
  const [topic, setTopic] = useState(() =>
    initialPair ? (getDuelTopics(initialPair.aId, initialPair.bId)[0] ?? "") : "",
  );
  const [started, setStarted] = useState(false);
  // Asked fresh for every duel (unlike conversations, where the choice is
  // remembered per philosopher): each debate names its own audience level.
  const [levelChosen, setLevelChosen] = useState(false);

  const [transcript, setTranscript] = useState<DuelTurn[]>([]);
  const [stepIndex, setStepIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  // The turn underway, from the request until the voice falls silent. Not
  // nextStep: answers to the listener are not steps, and the step index
  // advances before the audio tail finishes.
  const [underway, setUnderway] = useState<TurnUnderway | null>(null);
  const turnSpeaker = underway?.speaker ?? null;
  // True once the current turn's text has started arriving (hides "thinking…").
  const [streamingTurn, setStreamingTurn] = useState(false);
  // Which philosopher is actually being heard (words showing / audio playing).
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);

  // Subtitles: the one sentence being spoken right now.
  const [caption, setCaption] = useState("");
  // The voice is frozen rather than abandoned; `speaking` stays true.
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  // Whether the voiced question box is open, under the row of controls.
  const [askOpen, setAskOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  // Whether the voiced screen is on the stage or up in the transcript.
  const [atBottom, setAtBottom] = useState(true);
  const atBottomRef = useRef(true);

  // Where the portraits stand before the debate, for the stage to bring them
  // in from.
  const introRefs = useRef<Record<"a" | "b", HTMLDivElement | null>>({
    a: null,
    b: null,
  });
  const enterFromRef = useRef<PortraitRects | null>(null);

  const [interject, setInterject] = useState("");
  const activeTurn = useRef<ActiveTurn | null>(null);
  // Mirrors `stepIndex`, for the same reason as `transcriptRef` below: skipping
  // a turn moves the debate on and starts the next step in one go.
  const stepIndexRef = useRef(0);
  const moveToStep = useCallback((index: number) => {
    stepIndexRef.current = index;
    setStepIndex(index);
  }, []);
  // Mirrors `transcript`. An interjection settles the turn it interrupts,
  // appends the question and requests the answer in one go, so each needs the
  // transcript as the last one left it rather than as of the last render.
  const transcriptRef = useRef<DuelTurn[]>([]);
  const updateTranscript = useCallback(
    (change: (prev: DuelTurn[]) => DuelTurn[]) => {
      transcriptRef.current = change(transcriptRef.current);
      setTranscript(transcriptRef.current);
    },
    [],
  );
  // Opening turn started at "Begin the debate" and consumed at "Begin".
  const openingPrefetch = useRef<PrefetchedTurn | null>(null);

  // Follow the growing transcript only while the user is already at the
  // bottom; scrolling up to reread detaches the auto-scroll.
  const {
    scrollRef,
    onScroll: followNewContent,
    pin: pinTranscript,
  } = useStickToBottom<HTMLDivElement>([transcript, busy]);
  const noteAtBottom = useCallback((value: boolean) => {
    atBottomRef.current = value;
    setAtBottom(value);
  }, []);
  const onTranscriptScroll = useCallback(() => {
    followNewContent();
    const el = scrollRef.current;
    if (el) noteAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 60);
  }, [followNewContent, scrollRef, noteAtBottom]);
  /** Down to the newest thing: the stage when voiced, the last turn muted. */
  const followTranscript = useCallback(() => {
    pinTranscript();
    noteAtBottom(true);
  }, [pinTranscript, noteAtBottom]);
  const onStageResize = useCallback(() => {
    if (atBottomRef.current) pinTranscript();
  }, [pinTranscript]);

  // Nothing said and nothing on its way: the "press Begin" screen.
  const live = transcript.length > 0 || busy;
  // Each layout scrolls an element of its own, so a fresh one has to be put
  // at the newest thing rather than the top.
  useEffect(() => followTranscript(), [live, textMode, followTranscript]);

  const a = byId.get(aId)!;
  const b = byId.get(bId)!;
  const steps = useMemo(() => buildSteps(aId, bId), [aId, bId]);
  const done = stepIndex >= steps.length;
  const nextStep = done ? null : steps[stepIndex];

  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  /**
   * Let a held voice go. Everything that ends the voice while it is paused
   * needs this, or the audio clock stays suspended under whatever comes next.
   */
  const clearPause = useCallback(() => {
    if (!pausedRef.current) return;
    pausedRef.current = false;
    setPaused(false);
    releaseSpeech();
  }, [releaseSpeech]);

  const togglePause = () => {
    if (paused) {
      clearPause();
    } else {
      pausedRef.current = true;
      setPaused(true);
      holdSpeech();
    }
  };

  /** Drop the rest of the voice. The words still arrive in the transcript. */
  const endSpeaking = useCallback(() => {
    stopSpeaking();
    setCaption("");
    clearPause();
  }, [stopSpeaking, clearPause]);

  const toggleMute = () => {
    const muting = settings.voiceEnabled;
    if (muting) endSpeaking();
    update({ voiceEnabled: !muting });
  };

  /**
   * Generate, show and speak one turn: either the debate's next step, or, when
   * `question` is given, a philosopher's answer to the listener. Answers leave
   * the step index alone, so the debate resumes exactly where it stopped.
   */
  const performTurn = useCallback(
    async (step: Step, context: DuelTurn[], question?: string) => {
      const isAnswer = question !== undefined;
      const startedAt = stepIndexRef.current;
      setError(null);
      setBusy(true);
      setStreamingTurn(false);
      setSpeakingId(null);
      setCaption("");
      clearPause();
      setUnderway({
        speaker: step.speaker,
        phase: step.phase,
        step: isAnswer ? null : startedAt,
        question,
      });
      // Measured now, while the pre-debate screen is still the one showing.
      const { a: introA, b: introB } = introRefs.current;
      enterFromRef.current =
        introA && introB
          ? { a: introA.getBoundingClientRect(), b: introB.getBoundingClientRect() }
          : null;
      // Moving on or asking something signals the user wants to see the new
      // turn.
      followTranscript();

      const speakerId = step.speaker === "moderator" ? aId : step.speaker;
      const opponentId = speakerId === aId ? bId : aId;

      // Started before the fetch (inside the user-gesture call stack) so the
      // browser lets the AudioContext play. Sentences are spoken as they
      // complete instead of waiting for the full turn.
      let voice: SpeechStream | null = null;
      const controller = new AbortController();
      const tStart = performance.now();

      // The opening was prefetched while the user sat on the pre-debate
      // screen; drain that instead of refetching. A prefetch that already
      // errored, was made under different settings, or predates a question
      // asked before the debate began is discarded for a fresh request.
      let prefetch: PrefetchedTurn | null = null;
      if (!isAnswer) {
        const candidate = openingPrefetch.current;
        openingPrefetch.current = null;
        if (
          candidate &&
          startedAt === 0 &&
          context.length === 0 &&
          !candidate.error &&
          candidate.key ===
            openingKey(aId, bId, topic, settingsRef.current.answerLevel)
        ) {
          prefetch = candidate;
        } else {
          candidate?.controller.abort();
        }
      }

      // The turn accumulates here as LLM tokens land. With voice on, the bubble
      // reveals in step with the audio (each sentence appears when it starts
      // being spoken); muted, it grows as fast as tokens arrive.
      let fullReply = "";
      let revealedChars = 0;
      let received = false;
      // This turn's own bubble. Never "the last one in the transcript": the
      // listener's question can land after it while it is still being spoken.
      let bubble = -1;
      let interrupted = false;

      const showTurn = (content: string) => {
        if (interrupted) return;
        if (bubble < 0) {
          bubble = transcriptRef.current.length;
          setStreamingTurn(true);
          if (step.speaker !== "moderator") setSpeakingId(step.speaker);
          updateTranscript((prev) => [
            ...prev,
            {
              speaker: step.speaker,
              phase: step.phase,
              content,
              ...(isAnswer && { toListener: true }),
            },
          ]);
        } else {
          updateTranscript((prev) =>
            prev.map((t, i) => (i === bubble ? { ...t, content } : t)),
          );
        }
      };

      const self: ActiveTurn = {
        speaker: step.speaker,
        phase: step.phase,
        canSkip: () => isAnswer || bubble >= 0,
        interrupt: () => {
          // A recap is only worth having whole, and should take in the
          // question that just interrupted it, so it is given again from the
          // start. So is any turn of which nothing has been heard yet.
          const keep = bubble >= 0 && step.speaker !== "moderator";
          if (keep) {
            showTurn(received ? fullReply : trimToSentence(fullReply));
          } else if (bubble >= 0) {
            updateTranscript((prev) => prev.filter((_, i) => i !== bubble));
          }
          if (!isAnswer) moveToStep(keep ? startedAt + 1 : startedAt);
          interrupted = true;
          controller.abort();
          prefetch?.controller.abort();
          voice?.cancel();
        },
      };
      activeTurn.current = self;

      try {
        if (settingsRef.current.voiceEnabled) {
          voice = startSpeechStream(speakerId, {
            onFirstAudio: () => {
              if (DEV)
                console.log(
                  `[latency] duel ${isAnswer ? "answer" : step.phase}: first audio ${Math.round(performance.now() - tStart)}ms`,
                );
            },
            // The LLM streams far ahead of the speech, so the transcript is
            // paced by playback instead: sentences are trimmed raw slices of
            // the turn, so locate this one past the reveal point and show
            // everything up to its end.
            onSentenceStart: (sentence) => {
              const idx = fullReply.indexOf(sentence, revealedChars);
              revealedChars =
                idx >= 0
                  ? idx + sentence.length
                  : Math.min(fullReply.length, revealedChars + sentence.length);
              showTurn(fullReply.slice(0, revealedChars));
              if (!interrupted) setCaption(sentence);
            },
          });
        }
        // The turn streams in as text chunks. Collect them and feed the TTS;
        // the bubble is painted by showTurn — paced by playback when voice is
        // on, immediately otherwise.
        let firstToken = true;
        const onText = (text: string) => {
          if (interrupted) return;
          if (firstToken) {
            firstToken = false;
            if (DEV)
              console.log(
                `[latency] duel ${isAnswer ? "answer" : step.phase}: first token ${Math.round(performance.now() - tStart)}ms${prefetch ? " (prefetched)" : ""}`,
              );
          }
          fullReply += text;
          voice?.push(text);
          // Muted, or the voice was stopped mid-turn: there is no audio to
          // pace against, so show text as it streams.
          if (!voice || voice.cancelled) {
            revealedChars = fullReply.length;
            showTurn(fullReply);
          }
        };

        if (prefetch) {
          let consumed = 0;
          while (true) {
            while (consumed < prefetch.chunks.length)
              onText(prefetch.chunks[consumed++]);
            if (prefetch.done) break;
            await new Promise<void>((resolve) => {
              prefetch.notify = resolve;
            });
            prefetch.notify = null;
          }
          // The stream died partway through; surface it like a live failure.
          if (prefetch.error) throw new Error(prefetch.error);
        } else {
          await streamDuelTurn(
            {
              speakerId,
              opponentId,
              topic,
              phase: step.phase,
              transcript: fitTranscript(context),
              answerLevel: settingsRef.current.answerLevel,
              interjection: question,
            },
            onText,
            controller.signal,
          );
        }
        if (interrupted) return;

        received = true;
        if (!isAnswer) moveToStep(startedAt + 1);
        if (voice) {
          // Most audio has already played by now; this waits out the tail.
          await voice.end();
          // Playback finished (or was stopped): settle the bubble on the
          // exact full turn in case the paced reveal fell short.
          if (fullReply) showTurn(fullReply);
        }
      } catch (err) {
        // An interrupted turn fails by design: its request was aborted.
        if (interrupted) return;
        voice?.cancel();
        setCaption("");
        // The transcript doubles as the API's debate context and this turn will
        // be retried, so a half-finished one must not stay in it. A question
        // that got no answer goes back in the box, ready to be asked again.
        updateTranscript(() => context);
        if (isAnswer) {
          setInterject((typed) => typed || question);
          setAskOpen(true);
        }
        setError(requestErrorMessage(err));
      } finally {
        // If this turn was interrupted, the one that replaced it owns these now.
        if (activeTurn.current === self) {
          activeTurn.current = null;
          setUnderway(null);
          setSpeakingId(null);
          setStreamingTurn(false);
          setBusy(false);
        }
      }
    },
    [
      aId,
      bId,
      topic,
      startSpeechStream,
      followTranscript,
      updateTranscript,
      moveToStep,
      clearPause,
    ],
  );

  /**
   * On to the debate's next step, skipping whatever is left of the turn
   * underway. The skipped part stays in the transcript to be read.
   */
  const continueDebate = useCallback(() => {
    const turn = activeTurn.current;
    // Nothing comes after the recap; its voice has a stop button of its own.
    if (turn?.speaker === "moderator") return;
    if (turn) {
      if (!turn.canSkip()) return;
      turn.interrupt();
    }
    const step = steps[stepIndexRef.current];
    if (step) void performTurn(step, transcriptRef.current);
  }, [steps, performTurn]);

  /**
   * Who an interjection goes to: the philosopher whose turn is underway, or
   * the last one heard. They keep the floor through any number of questions,
   * because only the Move button starts another philosopher's turn.
   */
  const lastHeard = transcript.findLast((t) => byId.has(t.speaker));
  const floorId =
    turnSpeaker && turnSpeaker !== "moderator"
      ? turnSpeaker
      : (lastHeard?.speaker ?? aId);

  const submitInterjection = useCallback((text: string) => {
    const question = text.trim();
    if (!question) return;
    // Settles the interrupted turn first, so the question lands beneath it.
    activeTurn.current?.interrupt();
    const context = transcriptRef.current;
    const phase =
      context.findLast((t) => t.speaker === floorId)?.phase ?? "opening";
    updateTranscript((prev) => [
      ...prev,
      { speaker: "user", phase, content: question },
    ]);
    setInterject("");
    void performTurn({ speaker: floorId, phase }, context, question);
  }, [floorId, performTurn, updateTranscript]);

  const {
    listening,
    preparing,
    interim,
    supported,
    micError,
    start,
    stop,
    cancel,
    prewarm,
  } = useSpeechRecognition((t) => {
    const question = interject ? `${interject} ${t}` : t;
    // Once the debate is on, a spoken question goes straight to whoever has
    // the floor, as it does one-on-one: the box it would otherwise wait in is
    // put away. Before that the box is on screen, so it waits there.
    if (live) submitInterjection(question);
    else setInterject(question);
  });

  // A debate is watched, not touched — the phone would dim partway through a
  // turn. Held from the moment a turn is requested until its voice is done.
  useWakeLock(listening || preparing || busy || streamingTurn || speaking);

  function begin() {
    if (aId === bId) {
      setError("Choose two different philosophers.");
      return;
    }
    if (!topic.trim()) {
      setError("Enter a debate topic.");
      return;
    }
    setError(null);
    updateTranscript(() => []);
    moveToStep(0);
    setStarted(true);
    // The topic is the user's own words, so it is deliberately not sent.
    track("duel_started", { philosopher_a: aId, philosopher_b: bId });
    setLevelChosen(false);
    // The opening prefetch waits for the level overlay: starting it now
    // would key it to a level the user is about to change, wasting the call.
    openingPrefetch.current?.controller.abort();
    openingPrefetch.current = null;
  }

  // Level chosen on the overlay: remember it, then spend the pause before
  // the user presses Begin generating A's opening, so the first turn starts
  // instantly instead of "thinking".
  function chooseLevel(level: AnswerLevel) {
    update({ answerLevel: level });
    setLevelChosen(true);
    openingPrefetch.current?.controller.abort();
    openingPrefetch.current = prefetchOpening(aId, bId, topic, level);
  }

  function reset() {
    activeTurn.current?.interrupt();
    endSpeaking();
    setAskOpen(false);
    setStarted(false);
    updateTranscript(() => []);
    moveToStep(0);
    openingPrefetch.current?.controller.abort();
    openingPrefetch.current = null;
  }

  // ---- Setup screen ---------------------------------------------------------
  if (!started) {
    return (
      <main className="mx-auto max-w-3xl px-6 py-12">
        <div className="mb-8 flex items-center gap-3">
          <Link href="/" className="text-muted hover:text-parchment">
            ←
          </Link>
          <h1 className="font-serif text-3xl text-parchment">Stage a Duel</h1>
        </div>

        <div className="grid gap-6 sm:grid-cols-2">
          <PickerColumn
            title="First philosopher"
            philosophers={philosophers}
            selected={aId}
            onSelect={setAId}
            disabled={bId}
          />
          <PickerColumn
            title="Second philosopher"
            philosophers={philosophers}
            selected={bId}
            onSelect={setBId}
            disabled={aId}
          />
        </div>

        <div className="mt-8">
          <label htmlFor="duel-topic" className="mb-2 block text-sm text-muted">
            Debate topic
          </label>
          <input
            id="duel-topic"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            placeholder="e.g. Does morality require God? / Is life absurd?"
            className="w-full rounded-xl border border-ink-700 bg-ink-900 px-4 py-3 text-parchment placeholder:text-muted focus:border-ink-600 focus:outline-none"
          />
          {/* Curated topics for this exact matchup; tapping fills the field
              so the user can tweak before beginning. */}
          {aId !== bId && (
            <div className="mt-3">
              <p className="mb-2 text-xs uppercase tracking-wider text-muted">
                Where {a.name} and {b.name} collide
              </p>
              <div className="flex flex-wrap gap-2">
                {getDuelTopics(aId, bId).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTopic(t)}
                    aria-pressed={topic === t}
                    className="rounded-full border px-3 py-1.5 text-left text-xs text-parchment/90 transition duration-150 hover:text-parchment hover:brightness-125 active:scale-95"
                    style={{
                      borderColor: topic === t ? "#c9a24b" : "#33333d",
                      background: topic === t ? "#c9a24b18" : "transparent",
                    }}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <ErrorBanner message={error} className="mt-4" />

        <button
          onClick={begin}
          className="mt-8 w-full rounded-full border border-ink-600 bg-ink-800 py-4 text-lg text-parchment transition duration-150 hover:border-parchment hover:bg-ink-700 active:scale-[0.98]"
        >
          Begin the debate →
        </button>

        <AiDisclaimer />
      </main>
    );
  }

  // ---- Debate screen --------------------------------------------------------
  const shortNames = {
    a: a.shortName ?? a.name,
    b: b.shortName ?? b.name,
  };
  const shortNameOf = (id: string) => (id === aId ? shortNames.a : shortNames.b);

  // Who the screen is about: whoever's turn is underway, and in the pause
  // after it, still them. They keep the stage until the listener moves on.
  const lastTurn = transcript.findLast((t) => t.speaker !== "user");
  const centerId = turnSpeaker ?? lastTurn?.speaker ?? aId;
  const centerPhilosopher = byId.get(centerId);
  const centerAccent = centerPhilosopher?.accent ?? NEUTRAL_ACCENT;
  const answering = underway
    ? underway.step === null
    : Boolean(lastTurn?.toListener);
  const centerPhase = underway?.phase ?? lastTurn?.phase ?? "opening";
  const thinking = busy && !streamingTurn;

  // What the main button starts. While a debate turn is underway that is the
  // step after it, whether or not the step index has caught up yet.
  const upNext =
    steps[typeof underway?.step === "number" ? underway.step + 1 : stepIndex];
  const upNextLabel = !upNext
    ? "Recap in progress…"
    : upNext.speaker === "moderator"
      ? "Move to the recap"
      : `Move to ${shortNameOf(upNext.speaker)}'s ${PHASE_LABEL[upNext.phase].toLowerCase()}`;
  const upNextAccent = byId.get(upNext?.speaker ?? "")?.accent ?? NEUTRAL_ACCENT;
  // A turn nobody has heard yet cannot be skipped; see `canSkip`.
  const canMoveOn = Boolean(upNext) && (!thinking || underway?.step === null);

  // With the box closed nobody can see what is typed in it, so it must not
  // change what the main button does.
  const typed =
    interject.trim() !== "" && (!live || textMode || askOpen) && !done;

  const micButton = (size?: number) =>
    supported && (
      <MicButton
        listening={listening}
        preparing={preparing}
        accent={live ? centerAccent : NEUTRAL_ACCENT}
        size={size}
        onStart={() => {
          endSpeaking();
          start();
        }}
        onStop={stop}
        onPrewarm={prewarm}
      />
    );

  const questionInput = (
    <input
      ref={inputRef}
      value={interject}
      onChange={(e) => setInterject(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing)
          submitInterjection(interject);
      }}
      placeholder={`Ask or challenge ${byId.get(floorId)?.name}…`}
      className="min-w-0 flex-1 rounded-full border border-ink-700 bg-ink-900 px-4 py-2.5 text-sm text-parchment placeholder:text-muted focus:border-ink-600 focus:outline-none"
    />
  );

  const errorBanner = (
    // No button of its own: a turn that failed is still the next one, so the
    // main button already tries it again.
    <ErrorBanner message={error ?? micError} className="mb-2" />
  );

  const settingsButton = (
    <button
      onClick={() => setShowSettings(true)}
      className="text-muted hover:text-parchment"
      aria-label="Settings"
    >
      ⚙
    </button>
  );

  // ── Before the first word: the two of them, face to face ───────────────────
  const introLayout = (
    <>
      {/* Full-bleed header: the border spans the page; content stays centered. */}
      <header className="border-b border-ink-800 px-4 pb-3 pt-4 sm:px-6">
        <div className="mx-auto max-w-3xl">
          <div className="flex items-center justify-between">
            <button onClick={reset} className="text-muted hover:text-parchment">
              ← New duel
            </button>
            <span className="text-xs uppercase tracking-widest text-muted">
              Up next: {PHASE_LABEL[nextStep?.phase ?? "opening"]}
            </span>
            {settingsButton}
          </div>

          <div className="flex items-center justify-center gap-2 sm:gap-4">
            <Contender
              p={a}
              portraitRef={(el) => {
                introRefs.current.a = el;
              }}
            />
            <span className="font-serif text-2xl text-muted">vs</span>
            <Contender
              p={b}
              portraitRef={(el) => {
                introRefs.current.b = el;
              }}
            />
          </div>
          <p className="mt-1 text-center text-sm text-parchment/80">“{topic}”</p>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-4 py-5 sm:px-6">
          <p className="mt-8 text-center text-muted">
            Press <span className="text-parchment">Begin</span> to hear the
            opening statements.
          </p>
        </div>
      </div>

      <div className="px-4 sm:px-6">
        <div className="mx-auto max-w-3xl">{errorBanner}</div>
      </div>

      <div className="border-t border-ink-800 px-4 pb-4 pt-3 sm:px-6">
        <div className="mx-auto max-w-3xl">
          <div className="flex items-center gap-2">
            {micButton()}
            {questionInput}
          </div>
          <div className="mt-3 flex items-center gap-3">
            <button
              onClick={typed ? () => submitInterjection(interject) : continueDebate}
              className="flex-1 rounded-full border border-ink-600 bg-ink-800 py-3 text-parchment transition duration-150 hover:border-parchment hover:bg-ink-700 active:scale-95"
            >
              {typed ? "Interject" : "Begin ▶"}
            </button>
          </div>
        </div>
      </div>
    </>
  );

  // ── Once it is under way ───────────────────────────────────────────────────
  const liveHeader = (
    <header className="border-b border-ink-800 px-4 pb-3 pt-3 sm:px-6">
      <div className="mx-auto grid max-w-3xl grid-cols-[1fr_auto_1fr] items-center gap-3">
        <ConfirmButton
          label="← New duel"
          confirmLabel="Discard this debate?"
          onConfirm={reset}
          className="justify-self-start text-left text-sm text-muted hover:text-parchment"
        />
        <div className="text-center">
          <h1 className="font-serif text-lg leading-tight text-parchment">
            {centerPhilosopher?.name ?? "Recap"}
          </h1>
          <p className="text-xs" style={{ color: centerAccent }}>
            {!centerPhilosopher
              ? "A neutral summary"
              : answering
                ? "Answering you"
                : PHASE_LABEL[centerPhase]}
          </p>
        </div>
        <span className="justify-self-end">{settingsButton}</span>
      </div>
    </header>
  );

  const lastSpokenIndex = transcript.findLastIndex((t) => t.speaker !== "user");
  const turnBubbles = transcript.map((t, i) => (
    <div
      key={i}
      data-latest-turn={i === lastSpokenIndex ? "" : undefined}
      className="scroll-mt-4"
    >
      <TurnBubble turn={t} aId={aId} byId={byId} />
    </div>
  ));

  /** Up into the transcript, to the start of the turn just heard. */
  const scrollToTranscript = () =>
    scrollRef.current
      ?.querySelector("[data-latest-turn]")
      ?.scrollIntoView({ block: "start", behavior: "smooth" });

  const muteButton = (
    <RoundButton
      label={textMode ? "Unmute voice" : "Mute voice"}
      onClick={toggleMute}
      pressed={textMode}
      litAccent={textMode ? centerAccent : undefined}
    >
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      {textMode ? (
        <path d="M23 9l-6 6M17 9l6 6" />
      ) : (
        <path d="M15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14" />
      )}
    </RoundButton>
  );

  // One button: it sends what is typed, and otherwise moves the debate on. It
  // lights up in the next philosopher's color once this one has finished.
  const mainButton = done ? (
    <button
      onClick={reset}
      className="w-full rounded-full border border-ink-600 bg-ink-800 px-4 py-3 text-parchment transition duration-150 hover:border-parchment hover:bg-ink-700 active:scale-95"
    >
      Stage another duel
    </button>
  ) : (
    <button
      onClick={typed ? () => submitInterjection(interject) : continueDebate}
      // Not `disabled`, which would drop keyboard focus on every press: the
      // same button is live again as soon as the turn is heard.
      aria-disabled={!typed && !canMoveOn}
      className={`w-full rounded-full border px-4 py-3 text-parchment transition duration-300 ${
        typed || canMoveOn
          ? "hover:brightness-125 active:scale-95"
          : "cursor-default opacity-50"
      } ${!typed && !busy ? "" : "border-ink-600 bg-ink-800"}`}
      style={
        !typed && !busy
          ? { borderColor: upNextAccent, background: `${upNextAccent}33` }
          : undefined
      }
    >
      {typed ? "Interject" : upNextLabel}
    </button>
  );

  const disclaimer = (
    <AiDisclaimer
      variant="inline"
      detail={`AI simulations of ${a.name} and ${b.name} — not the real philosophers, and they can be wrong.`}
      className="pt-2"
    />
  );

  const pillClass =
    "absolute left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-full border bg-ink-950/85 px-4 py-1.5 text-xs text-parchment backdrop-blur transition duration-150 hover:bg-ink-900 active:scale-95";

  const eyebrow = paused
    ? "Paused"
    : underway?.question
      ? `You asked: ${underway.question}`
      : !busy && answering
        ? `Ask ${shortNameOf(centerId)} more, or move on`
        : null;

  // ── Voiced: the one-on-one screen, with the other philosopher waiting ──────
  //
  // The transcript is above the stage, a scroll away; one sentence at a time
  // is under it; the question box opens under the controls when asked for.
  // Nothing here changes height by itself mid-sentence, because the portraits
  // are sized to what is left over.
  const voiceLayout = (
    <>
      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          onScroll={onTranscriptScroll}
          className="h-full overflow-y-auto overflow-x-hidden overscroll-contain"
        >
          {transcript.length > 0 && (
            <div className="mx-auto max-w-3xl px-4 pb-4 pt-8 sm:px-6">
              <h2 className="text-center text-xs uppercase tracking-[0.3em] text-muted">
                Transcript
              </h2>
              <p className="mt-2 text-center text-sm text-parchment/80">“{topic}”</p>
              <div className="mt-6 space-y-4">{turnBubbles}</div>
              <p className="mt-10 text-center text-[11px] uppercase tracking-[0.25em] text-muted">
                You are here ↓
              </p>
            </div>
          )}
          <DuelStage
            a={a}
            b={b}
            shortNames={shortNames}
            centerId={centerId}
            voiceId={speaking && !paused ? speakingId : null}
            analyserRef={analyserRef}
            enterFromRef={enterFromRef}
            onResize={onStageResize}
          />
        </div>

        {/* Offered only in the gaps, as one-on-one: over a line being spoken
            it is a distraction. */}
        {transcript.length > 0 && atBottom && !speaking && !thinking && (
          <button
            type="button"
            onClick={scrollToTranscript}
            className={`${pillClass} top-2`}
            style={{ borderColor: `${centerAccent}66` }}
          >
            ↑ Scroll up for the transcript
          </button>
        )}
        {!atBottom && (
          <button
            type="button"
            onClick={followTranscript}
            className={`${pillClass} bottom-3`}
            style={{ borderColor: `${centerAccent}66` }}
          >
            ↓ Back to {centerPhilosopher ? shortNameOf(centerId) : "the recap"}
          </button>
        )}
      </div>

      <section className="border-t border-ink-800 px-4 pb-2 pt-3 sm:px-6">
        <div className="mx-auto max-w-3xl">
          {/* A fixed height: a longer sentence must not resize the stage. */}
          <div className="flex h-[8.25rem] flex-col items-center justify-center pb-3 [@media(max-height:480px)]:h-16">
            {eyebrow && (
              <p
                className="mb-1.5 max-w-full truncate text-[11px] uppercase tracking-[0.2em]"
                style={{ color: centerAccent }}
              >
                {eyebrow}
              </p>
            )}
            {thinking ? (
              <span className="text-lg text-muted">
                <span className="sr-only">
                  {centerPhilosopher
                    ? `${centerPhilosopher.name} is thinking…`
                    : "The moderator is summing up…"}
                </span>
                {TYPING_DOTS}
              </span>
            ) : caption ? (
              <p
                aria-live="polite"
                className="max-h-24 overflow-y-auto text-center font-serif text-lg leading-snug text-white sm:text-xl"
                style={{ textShadow: "0 2px 12px rgba(0,0,0,0.85)" }}
              >
                {caption}
              </p>
            ) : (
              <p className="text-center text-sm italic text-muted">
                {listening || preparing
                  ? ""
                  : "The full text is in the transcript above."}
              </p>
            )}
          </div>

          {errorBanner}

          {/* Disabled rather than removed, so the row keeps its shape. */}
          <div className="flex items-center gap-2">
            {!done && micButton(44)}
            {muteButton}
            <RoundButton
              label={paused ? "Resume speaking" : "Pause speaking"}
              onClick={togglePause}
              disabled={!speaking}
              litAccent={paused ? centerAccent : undefined}
            >
              {paused ? (
                <path d="M8 5v14l11-7z" fill="currentColor" stroke="none" />
              ) : (
                <path d="M6 5h4v14H6zM14 5h4v14h-4z" fill="currentColor" stroke="none" />
              )}
            </RoundButton>
            <RoundButton
              label="Stop speaking"
              onClick={endSpeaking}
              disabled={!speaking}
            >
              <path d="M5 5l14 14M19 5L5 19" />
            </RoundButton>
            {!done && (
              <button
                type="button"
                onClick={() => {
                  setAskOpen(!askOpen);
                  // Once it is open, or the scroll that focusing causes fights
                  // the animation.
                  if (!askOpen) setTimeout(() => inputRef.current?.focus(), 260);
                }}
                aria-expanded={askOpen}
                aria-label={askOpen ? "Hide the question box" : "Type a question"}
                className="ml-auto flex h-11 shrink-0 items-center gap-2 rounded-full border border-ink-700 bg-ink-900 px-4 text-sm text-parchment transition duration-150 hover:border-parchment active:scale-95"
              >
                <span className="sm:hidden">{askOpen ? "Hide" : "Type"}</span>
                <span className="hidden sm:inline">
                  {askOpen ? "Hide the question box" : "Type a question"}
                </span>
                <svg
                  aria-hidden
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className={`shrink-0 transition-transform duration-300 ${askOpen ? "rotate-180" : ""}`}
                >
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </button>
            )}
          </div>

          {/* Opens between the controls and the main button, right above the
              "Interject" it turns that button into. */}
          {!done && (
            <div
              inert={!askOpen}
              className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out motion-reduce:transition-none ${
                askOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
              }`}
            >
              <div className="min-h-0 overflow-hidden">
                <div className="flex pt-3">{questionInput}</div>
              </div>
            </div>
          )}

          <div className="mt-3">{mainButton}</div>
          {disclaimer}
        </div>
      </section>
    </>
  );

  // ── Muted: the transcript is the screen ────────────────────────────────────
  //
  // Each philosopher stands on the corner of their own side of it, and the one
  // with the floor is the larger and brighter.
  const cornerPortrait = (side: "a" | "b") => {
    const p = side === "a" ? a : b;
    const central = centerId === p.id;
    return (
      <div
        className={`absolute -top-6 rounded-full transition-[transform,opacity,filter] duration-500 motion-reduce:transition-none ${
          side === "a" ? "-left-2 sm:-left-6" : "-right-2 sm:-right-6"
        }`}
        style={{
          transform: `scale(${central ? 1 : 0.7})`,
          opacity: central ? 1 : 0.6,
          filter: central ? "none" : "saturate(.5) brightness(1.35)",
          boxShadow: central
            ? `0 0 0 1px ${p.accent}66, 0 0 28px ${p.accent}55`
            : undefined,
        }}
      >
        <Portrait
          initials={p.initials}
          accent={p.accent}
          imageSrc={p.image}
          crop={p.imageCrop}
          size={60}
          priority
        />
      </div>
    );
  };

  const textLayout = (
    <section className="flex min-h-0 flex-1 flex-col px-4 sm:px-6">
      <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col pb-2 pt-3">
        <div
          className="relative mb-3 mt-6 flex min-h-0 flex-1 flex-col rounded-2xl border bg-ink-900/40 sm:mx-6"
          style={{ borderColor: `${centerAccent}44` }}
        >
          {cornerPortrait("a")}
          {cornerPortrait("b")}
          {/* A band the portraits sit in, so scrolled text never slides under
              them. */}
          <p className="flex h-10 shrink-0 items-center justify-center px-14 text-center text-[11px] uppercase tracking-[0.2em] text-muted">
            <span>
              Voice off<span className="hidden sm:inline"> · replies in text</span>
            </span>
          </p>
          <div
            ref={scrollRef}
            onScroll={onTranscriptScroll}
            className="flex-1 space-y-4 overflow-y-auto px-2 pb-3 pt-1 sm:px-5"
          >
            <p className="text-center text-sm text-parchment/80">“{topic}”</p>
            {turnBubbles}
            {thinking && (
              <p className="text-center text-sm text-muted">
                {centerPhilosopher
                  ? `${centerPhilosopher.name} is thinking…`
                  : "The moderator is summing up…"}
              </p>
            )}
          </div>
        </div>

        {errorBanner}

        <div className="flex items-center gap-2">
          {!done && micButton(44)}
          {muteButton}
          {!done && questionInput}
        </div>
        <div className="mt-3">{mainButton}</div>
        {disclaimer}
      </div>
    </section>
  );

  return (
    // Exactly the viewport: scrolling here means the transcript.
    <main className="flex h-dvh flex-col overflow-hidden overscroll-none">
      {live ? (
        <>
          {liveHeader}
          {textMode ? textLayout : voiceLayout}
        </>
      ) : (
        introLayout
      )}

      <ListeningOverlay
        active={listening || preparing}
        preparing={preparing}
        transcript={interim}
        accent={NEUTRAL_ACCENT}
        speakerLabel="Interjecting in the debate"
        onDone={stop}
        onCancel={cancel}
      />

      {!levelChosen && (
        <LevelSelectOverlay
          title={`At what level should ${a.name} and ${b.name} debate?`}
          advancedPossessive="their"
          accent="#c9a24b"
          onSelect={chooseLevel}
          onBack={reset}
          backLabel="Back to duel setup"
        />
      )}

      {showSettings && loaded && (
        <SettingsPanel
          settings={settings}
          onChange={update}
          onClose={() => setShowSettings(false)}
        />
      )}
    </main>
  );
}

function PickerColumn({
  title,
  philosophers,
  selected,
  onSelect,
  disabled,
}: {
  title: string;
  philosophers: PhilosopherDisplay[];
  selected: string;
  onSelect: (id: string) => void;
  disabled: string;
}) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const listId = useId();
  const chosen = philosophers.find((p) => p.id === selected);
  return (
    <div>
      <p id={titleId} className="mb-2 text-sm text-muted">{title}</p>
      {/* Only the choice is shown until it is being changed. Both full lists
          stood open here, and at 23 names each they pushed the topic and the
          Begin button off the bottom of every screen. */}
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={listId}
        aria-describedby={titleId}
        className="flex w-full items-center gap-3 rounded-xl border px-3 py-2 text-left transition duration-150 active:scale-[0.98]"
        style={
          chosen && {
            borderColor: chosen.accent,
            background: `${chosen.accent}18`,
          }
        }
      >
        {chosen && (
          <Portrait initials={chosen.initials} accent={chosen.accent} imageSrc={chosen.image} crop={chosen.imageCrop} size={56} />
        )}
        <span className="min-w-0 flex-1 font-serif text-lg text-parchment">
          {chosen?.name}
        </span>
        <span className="text-sm text-muted">{open ? "Close" : "Change"}</span>
      </button>
      <div id={listId} role="group" aria-labelledby={titleId} className="mt-2 space-y-2">
        {open && philosophers.map((p) => {
          const isSelected = selected === p.id;
          const isDisabled = disabled === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                onSelect(p.id);
                setOpen(false);
              }}
              disabled={isDisabled}
              aria-pressed={isSelected}
              className="flex w-full items-center gap-3 rounded-xl border px-3 py-2 text-left transition duration-150 active:scale-[0.98] disabled:opacity-30 disabled:active:scale-100"
              style={{
                borderColor: isSelected ? p.accent : "#26262e",
                background: isSelected ? `${p.accent}18` : "transparent",
              }}
            >
              <Portrait initials={p.initials} accent={p.accent} imageSrc={p.image} crop={p.imageCrop} size={40} />
              <span className="text-parchment">{p.name}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** The space the pre-debate screen keeps around each portrait. */
const CONTENDER_BOX = 116;

/** One of the pair facing each other before the debate begins. */
function Contender({
  p,
  portraitRef,
}: {
  p: PhilosopherDisplay;
  portraitRef: (el: HTMLDivElement | null) => void;
}) {
  return (
    <div className="flex flex-col items-center">
      <div
        className="flex items-center justify-center"
        style={{ width: CONTENDER_BOX, height: CONTENDER_BOX }}
      >
        <div ref={portraitRef}>
          <Portrait
            initials={p.initials}
            accent={p.accent}
            imageSrc={p.image}
            crop={p.imageCrop}
            size={56}
          />
        </div>
      </div>
      <span className="text-center text-sm text-parchment">{p.name}</span>
    </div>
  );
}

const TYPING_DOTS = (
  <span aria-hidden className="inline-flex gap-1">
    <span className="typing-dot inline-block">•</span>
    <span className="typing-dot inline-block [animation-delay:160ms]">•</span>
    <span className="typing-dot inline-block [animation-delay:320ms]">•</span>
  </span>
);

/** One of the round voice controls: drawn like the one-on-one ones. */
function RoundButton({
  label,
  onClick,
  disabled,
  litAccent,
  pressed,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** Set while this control is holding something back, to show that it is. */
  litAccent?: string;
  pressed?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={pressed}
      aria-label={label}
      title={label}
      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-ink-700 bg-ink-900 text-parchment transition duration-150 hover:border-parchment active:scale-90 disabled:cursor-not-allowed disabled:opacity-35 disabled:active:scale-100"
      style={
        litAccent
          ? { borderColor: litAccent, background: `${litAccent}22`, color: litAccent }
          : undefined
      }
    >
      <svg
        aria-hidden
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {children}
      </svg>
    </button>
  );
}

function TurnBubble({
  turn,
  aId,
  byId,
}: {
  turn: DuelTurn;
  aId: string;
  byId: Map<string, PhilosopherDisplay>;
}) {
  if (turn.speaker === "user") {
    return (
      <div className="flex justify-center">
        <div className="max-w-[85%] rounded-xl border border-ink-700 bg-ink-800/60 px-4 py-2 text-center text-sm text-parchment/90">
          <span className="mr-2 text-xs uppercase tracking-wider text-muted">You</span>
          {turn.content}
        </div>
      </div>
    );
  }
  if (turn.speaker === "moderator") {
    return (
      <div className="mx-auto max-w-[90%] rounded-xl border border-ink-700 bg-ink-900/60 px-4 py-3 text-center">
        <p className="mb-1 text-xs uppercase tracking-widest text-muted">
          Neutral recap
        </p>
        <p className="text-sm leading-relaxed text-parchment/90">{turn.content}</p>
      </div>
    );
  }

  const p = byId.get(turn.speaker);
  const isA = turn.speaker === aId;
  if (!p) return null;
  return (
    <div className={isA ? "flex justify-start" : "flex justify-end"}>
      <div className="max-w-[85%]">
        <div
          className={`mb-1 flex items-center gap-2 text-xs ${isA ? "" : "flex-row-reverse"}`}
          style={{ color: p.accent }}
        >
          <span>{p.name}</span>
          <span className="text-muted">· {turn.toListener ? "Answering you" : (PHASE_LABEL[turn.phase] ?? turn.phase)}</span>
        </div>
        <div
          className="rounded-2xl px-4 py-3 text-[15px] leading-relaxed text-parchment"
          style={{ background: "#131317", border: `1px solid ${p.accent}44` }}
        >
          <p className="whitespace-pre-wrap">{turn.content}</p>
        </div>
      </div>
    </div>
  );
}
