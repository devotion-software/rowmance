// Per-widget "live" refresh for dashboards: interval presets/normalisation for
// the widget editor, plus a small scheduler that re-runs a widget's query.

export const MIN_POLL_INTERVAL_MS = 1000;
export const MAX_POLL_INTERVAL_MS = 24 * 60 * 60 * 1000;

export const POLL_INTERVAL_PRESETS: { ms: number; label: string }[] = [
  { ms: 5_000, label: '5 seconds' },
  { ms: 10_000, label: '10 seconds' },
  { ms: 30_000, label: '30 seconds' },
  { ms: 60_000, label: '1 minute' },
  { ms: 300_000, label: '5 minutes' },
];

/**
 * Coerces a stored/imported poll interval into a usable value: `null` means
 * "not live". Anything non-numeric or non-positive is treated as off, and
 * positive values are clamped to a sane range so a bad file can't hammer the DB.
 */
export function normalizePollIntervalMs(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return Math.min(MAX_POLL_INTERVAL_MS, Math.max(MIN_POLL_INTERVAL_MS, Math.round(value)));
}

/** Short human label, e.g. `5s`, `1m`, `1m 30s`, `2h`. */
export function formatPollInterval(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const parts: string[] = [];
  if (h) parts.push(`${h}h`);
  if (m) parts.push(`${m}m`);
  if (s || parts.length === 0) parts.push(`${s}s`);
  return parts.join(' ');
}

export interface WidgetPollerOptions {
  intervalMs: number;
  /** Re-runs the widget's query. The next tick is skipped until this settles. */
  run: () => Promise<unknown>;
  /** Extra skip condition checked on every tick (e.g. a manual refresh in flight). */
  isBusy?: () => boolean;
}

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

/**
 * Starts polling `run` every `intervalMs`. Ticks are skipped while a previous
 * run is still in flight, while `isBusy()` is true, or while the document is
 * hidden (window minimised/hidden). If a tick was skipped because the document
 * was hidden, a refresh fires as soon as it becomes visible again so the
 * widget isn't left stale for up to a full interval. Returns a stop function.
 */
export function startWidgetPoller({ intervalMs, run, isBusy }: WidgetPollerOptions): () => void {
  let inFlight = false;
  let stopped = false;
  let missedWhileHidden = false;

  function tick() {
    if (stopped) return;
    if (isDocumentHidden()) {
      missedWhileHidden = true;
      return;
    }
    if (inFlight || isBusy?.()) return;
    inFlight = true;
    run()
      .catch(() => {
        // The widget surfaces its own errors; a failed tick just waits for the next.
      })
      .finally(() => {
        inFlight = false;
      });
  }

  function onVisibilityChange() {
    if (!isDocumentHidden() && missedWhileHidden) {
      missedWhileHidden = false;
      tick();
    }
  }

  const timerId = setInterval(tick, intervalMs);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  return () => {
    stopped = true;
    clearInterval(timerId);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  };
}
