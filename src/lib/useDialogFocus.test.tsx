import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import SettingsPanel from "@/components/SettingsPanel";
import { DEFAULT_SETTINGS } from "@/lib/settings";

afterEach(cleanup);

function Page() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open</button>
      {open && (
        <SettingsPanel
          settings={DEFAULT_SETTINGS}
          onChange={() => {}}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

it("holds focus while a dialog is open and gives it back on Escape", () => {
  render(<Page />);
  const opener = screen.getByRole("button", { name: "Open" });
  opener.focus();
  fireEvent.click(opener);

  const dialog = screen.getByRole("dialog");
  expect(dialog.contains(document.activeElement)).toBe(true);

  // Backwards off the first control goes to the last, and on to the first.
  const close = screen.getByRole("button", { name: "Close settings" });
  close.focus();
  fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
  const last = document.activeElement!;
  expect(last).not.toBe(close);
  expect(dialog.contains(last)).toBe(true);
  fireEvent.keyDown(last, { key: "Tab" });
  expect(document.activeElement).toBe(close);

  fireEvent.keyDown(close, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
});
