"use client";

import { useEffect } from "react";
import { ACTION, StatusScreen } from "@/components/StatusScreen";

/** A page that crashed while rendering. Without this Next shows a bare line of text. */
export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <StatusScreen
      title="Something went wrong"
      body="This page could not be shown. Trying again often fixes it."
    >
      <button type="button" onClick={reset} className={ACTION}>
        Try again
      </button>
      {/* A full load, not a client navigation: the usual cause is a page file
          that failed to download, and only a fresh page asks for a new one. */}
      <button
        type="button"
        onClick={() => window.location.assign("/")}
        className={ACTION}
      >
        Home
      </button>
    </StatusScreen>
  );
}
