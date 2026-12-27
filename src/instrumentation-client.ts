// Runs in the browser once, before the app hydrates (Next.js 15.3+).
// See src/lib/analytics.ts for why PostHog is configured the way it is.
import { initAnalytics } from "@/lib/analytics";

// Waits for a quiet moment: nobody should be downloading an analytics library
// while the page they came for is still loading. Safari has no idle callback.
if (typeof window.requestIdleCallback === "function") {
  window.requestIdleCallback(() => void initAnalytics(), { timeout: 4000 });
} else {
  window.setTimeout(() => void initAnalytics(), 1500);
}
