import { RefObject, useEffect, useRef } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * What `aria-modal` promises and does not itself provide. While the dialog is
 * up: focus moves into it, Tab stays inside it, and Escape leaves it. On the
 * way out, focus goes back to whatever opened it.
 *
 * The ref goes on an element with `tabIndex={-1}`. That element takes the
 * focus rather than its first button, so a screen reader starts from the
 * dialog's name and nothing looks pre-selected.
 */
export function useDialogFocus(
  ref: RefObject<HTMLElement | null>,
  onEscape?: () => void,
) {
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onEscapeRef.current?.();
        return;
      }
      const dialog = ref.current;
      if (e.key !== "Tab" || !dialog) return;
      const stops = dialog.querySelectorAll<HTMLElement>(FOCUSABLE);
      if (!stops.length) return;
      const first = stops[0];
      const last = stops[stops.length - 1];
      const at = document.activeElement;
      const outside = !dialog.contains(at);
      if (e.shiftKey && (outside || at === first || at === dialog)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (outside || at === last)) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (opener?.isConnected) opener.focus();
    };
  }, [ref]);
}
