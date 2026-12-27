interface ErrorBannerProps {
  message: string | null;
  /** Omitted when trying again could not help. */
  onRetry?: () => void;
  className?: string;
}

/** A failure, announced as it appears, with the way out of it alongside. */
export default function ErrorBanner({
  message,
  onRetry,
  className = "",
}: ErrorBannerProps) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className={`flex items-center justify-between gap-3 rounded-lg border border-red-900/50 bg-red-950/30 px-3 py-1.5 text-sm text-red-300 ${className}`}
    >
      <p>{message}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="shrink-0 rounded-full border border-red-300/40 px-3 py-1 text-parchment transition duration-150 hover:border-parchment active:scale-95"
        >
          Try again
        </button>
      )}
    </div>
  );
}
