"use client";

import { RefObject, useLayoutEffect, useRef, useState } from "react";
import Portrait from "@/components/Portrait";
import VoiceVisualizer from "@/components/VoiceVisualizer";
import type { PhilosopherDisplay } from "@/lib/philosopherDisplay";

/** The one-on-one stage's proportions, so a speaker looks the same in both. */
const MAX_AURA = 340;
const MIN_AURA = 128;
const PORTRAIT_RATIO = 192 / 340;

/** The portrait waiting its turn, and its distance from its own edge. */
const WAITING = 58;
const WAITING_INSET = 40;
const NARROW_WAITING = 50;
const NARROW_INSET = 12;
/** Kept clear between the speaker's ring and the waiting portrait. */
const GAP = 8;
/** Both portraits during the recap, when neither of them is talking. */
const RECAP = 92;

const MOVE_MS = 750;
const MOVE_EASING = "cubic-bezier(.22,1,.36,1)";

/** Where the two portraits stood on the pre-debate screen, in page pixels. */
export interface PortraitRects {
  a: DOMRect;
  b: DOMRect;
}

interface DuelStageProps {
  a: PhilosopherDisplay;
  b: PhilosopherDisplay;
  shortNames: { a: string; b: string };
  /** Who holds the middle of the stage; "moderator" puts both to the sides. */
  centerId: string;
  /** Whose voice is sounding, for the ring. Null while nobody's is. */
  voiceId: string | null;
  analyserRef: RefObject<AnalyserNode | null>;
  /** Taken on mount: the portraits travel here from where they last stood. */
  enterFromRef: RefObject<PortraitRects | null>;
  /** The stage changed height, so whatever is scrolled to it has moved. */
  onResize: () => void;
}

/**
 * The two philosophers of a debate: whoever has the floor large in the middle,
 * the other small and dim at the edge of their own side.
 *
 * Both portraits stay mounted at full size throughout and only their transform
 * changes, so handing over the floor is one movement rather than a swap, and
 * the ring's canvas is never rebuilt for it.
 */
export default function DuelStage({
  a,
  b,
  shortNames,
  centerId,
  voiceId,
  analyserRef,
  enterFromRef,
  onResize,
}: DuelStageProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const actorRefs = useRef<Record<"a" | "b", HTMLDivElement | null>>({
    a: null,
    b: null,
  });
  // Null until measured: drawn once at a guess, both would visibly jump.
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = el;
      setBox((prev) =>
        prev?.width === width && prev.height === height ? prev : { width, height },
      );
      onResizeRef.current();
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const width = box?.width ?? 0;
  const narrow = width < 640;
  const waiting = narrow ? NARROW_WAITING : WAITING;
  const inset = narrow ? NARROW_INSET : WAITING_INSET;
  const aura = Math.max(
    MIN_AURA,
    Math.min(
      MAX_AURA,
      Math.floor(box?.height ?? 0),
      // On a phone the width is what runs out: past this the ring would sweep
      // over the philosopher who is waiting.
      Math.floor(width - 2 * (waiting + inset + GAP)),
    ),
  );
  const portrait = Math.round(aura * PORTRAIT_RATIO);
  const waitingX = width / 2 - inset - waiting / 2;

  const place = (side: "a" | "b") => {
    const sign = side === "a" ? -1 : 1;
    if (centerId === "moderator")
      return { x: sign * RECAP * 0.72, scale: Math.min(RECAP, portrait) / portrait };
    if (centerId === (side === "a" ? a : b).id) return { x: 0, scale: 1 };
    return { x: sign * waitingX, scale: waiting / portrait };
  };

  const measured = box !== null;
  useLayoutEffect(() => {
    const from = enterFromRef.current;
    const stage = stageRef.current?.getBoundingClientRect();
    if (!measured || !from || !stage) return;
    enterFromRef.current = null;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    for (const side of ["a", "b"] as const) {
      const rect = from[side];
      const x = rect.left + rect.width / 2 - (stage.left + stage.width / 2);
      const y = rect.top + rect.height / 2 - (stage.top + stage.height / 2);
      // Only the start is given: the end is wherever the styles below put it.
      actorRefs.current[side]?.animate?.(
        [
          {
            transform: `translate(${x}px, ${y}px) scale(${rect.width / portrait})`,
            opacity: 1,
            filter: "none",
          },
          {},
        ],
        { duration: MOVE_MS, easing: MOVE_EASING },
      );
    }
    // Once, on the first render with a size to travel to.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measured]);

  return (
    <div
      ref={stageRef}
      className="relative mx-auto h-full w-full max-w-6xl overflow-hidden"
    >
      {box &&
        ([
          ["a", a],
          ["b", b],
        ] as const).map(([side, p]) => {
          const { x, scale } = place(side);
          const central = centerId === p.id;
          const atEdge = !central && centerId !== "moderator";
          return (
            <div key={side}>
              <div
                ref={(el) => {
                  actorRefs.current[side] = el;
                }}
                data-stage={central ? "speaking" : "waiting"}
                className="absolute left-1/2 top-1/2 flex items-center justify-center transition-[transform,opacity,filter] motion-reduce:transition-none"
                style={{
                  width: portrait,
                  height: portrait,
                  marginLeft: -portrait / 2,
                  marginTop: -portrait / 2,
                  transform: `translate(${x}px, 0px) scale(${scale})`,
                  transitionDuration: `${MOVE_MS}ms`,
                  transitionTimingFunction: MOVE_EASING,
                  opacity: central ? 1 : 0.6,
                  filter: central ? "none" : "saturate(.5) brightness(1.35)",
                  zIndex: central ? 2 : 1,
                }}
              >
                <VoiceVisualizer
                  size={aura}
                  innerRadius={portrait / 2 + 8}
                  accent={p.accent}
                  active={voiceId === p.id}
                  analyserRef={analyserRef}
                />
                <Portrait
                  initials={p.initials}
                  accent={p.accent}
                  imageSrc={p.image}
                  crop={p.imageCrop}
                  size={portrait}
                  priority
                />
              </div>
              {/* Apart from the portrait, or it would be scaled down with it. */}
              <span
                aria-hidden={!atEdge}
                className="absolute top-1/2 w-[4.5rem] text-center text-xs leading-tight text-muted transition-opacity duration-300 motion-reduce:transition-none"
                style={{
                  left: `calc(50% + ${side === "a" ? -waitingX : waitingX}px - 2.25rem)`,
                  marginTop: waiting / 2 + 8,
                  opacity: atEdge ? 1 : 0,
                }}
              >
                {shortNames[side]}
              </span>
            </div>
          );
        })}
    </div>
  );
}
