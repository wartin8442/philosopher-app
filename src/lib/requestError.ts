/** A failure that sending the same thing again cannot fix. */
export class PermanentRequestError extends Error {}

/**
 * The error for a response that came back refused. A 4xx is about what was
 * sent, so repeating it fails the same way; the exception is 429, which is
 * about when it was sent.
 */
export async function errorFromResponse(res: Response): Promise<Error> {
  const data = await res.json().catch(() => ({}));
  const message = data?.error || "Request failed";
  const permanent = res.status >= 400 && res.status < 500 && res.status !== 429;
  return permanent ? new PermanentRequestError(message) : new Error(message);
}

/**
 * What to tell the visitor. `fetch` reports every connection failure as a
 * TypeError whose text is the browser's own ("Failed to fetch"), which says
 * nothing about what to do next.
 */
export function requestErrorMessage(err: unknown): string {
  if (err instanceof TypeError) {
    return typeof navigator !== "undefined" && navigator.onLine === false
      ? "You appear to be offline. Check your connection and try again."
      : "Couldn't reach the server. Check your connection and try again.";
  }
  return err instanceof Error && err.message
    ? err.message
    : "Something went wrong.";
}
