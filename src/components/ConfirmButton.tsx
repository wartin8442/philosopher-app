"use client";

import { useEffect, useState } from "react";

/** How long the second press is waited for before the button stands down. */
const CONFIRM_MS = 4000;

interface ConfirmButtonProps {
  label: string;
  /** Shown after the first press, and says what the second one will do. */
  confirmLabel: string;
  onConfirm: () => void;
  className?: string;
}

/**
 * A button that throws something away, so it takes two presses. It asks in
 * place rather than in a dialog: the thing being given up stays in view.
 */
export default function ConfirmButton({
  label,
  confirmLabel,
  onConfirm,
  className,
}: ConfirmButtonProps) {
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    if (!asking) return;
    const timer = setTimeout(() => setAsking(false), CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [asking]);

  return (
    <button
      type="button"
      onClick={() => {
        setAsking(!asking);
        if (asking) onConfirm();
      }}
      onBlur={() => setAsking(false)}
      className={className}
    >
      <span aria-live="polite">{asking ? confirmLabel : label}</span>
    </button>
  );
}
