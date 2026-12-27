import type { ReactNode } from "react";

export const ACTION =
  "rounded-full border border-ink-600 bg-ink-800 px-6 py-3 text-parchment transition duration-150 hover:border-parchment hover:bg-ink-700 active:scale-95";

/** The full-page message behind the not-found and error pages. */
export function StatusScreen({
  title,
  body,
  children,
}: {
  title: string;
  body: string;
  /** What the visitor can do about it. */
  children: ReactNode;
}) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col items-center justify-center px-6 text-center">
      <h1 className="font-serif text-4xl text-parchment">{title}</h1>
      <p className="mt-4 text-muted">{body}</p>
      <div className="mt-8 flex flex-wrap justify-center gap-3">{children}</div>
    </main>
  );
}
