import {
  MAX_POLL_INTERVAL_MS,
  MIN_POLL_INTERVAL_MS,
  formatPollInterval,
  normalizePollIntervalMs,
  startWidgetPoller,
} from './widget-poll';

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

describe('normalizePollIntervalMs', () => {
  it('treats missing, non-numeric and non-positive values as off', () => {
    expect(normalizePollIntervalMs(undefined)).toBeNull();
    expect(normalizePollIntervalMs(null)).toBeNull();
    expect(normalizePollIntervalMs('5000')).toBeNull();
    expect(normalizePollIntervalMs(NaN)).toBeNull();
    expect(normalizePollIntervalMs(Infinity)).toBeNull();
    expect(normalizePollIntervalMs(0)).toBeNull();
    expect(normalizePollIntervalMs(-1000)).toBeNull();
  });

  it('keeps valid values and clamps out-of-range ones', () => {
    expect(normalizePollIntervalMs(5000)).toBe(5000);
    expect(normalizePollIntervalMs(10)).toBe(MIN_POLL_INTERVAL_MS);
    expect(normalizePollIntervalMs(MAX_POLL_INTERVAL_MS * 10)).toBe(MAX_POLL_INTERVAL_MS);
    expect(normalizePollIntervalMs(1500.4)).toBe(1500);
  });
});

describe('formatPollInterval', () => {
  it('formats seconds, minutes and hours compactly', () => {
    expect(formatPollInterval(5000)).toBe('5s');
    expect(formatPollInterval(60_000)).toBe('1m');
    expect(formatPollInterval(90_000)).toBe('1m 30s');
    expect(formatPollInterval(2 * 3600_000)).toBe('2h');
    expect(formatPollInterval(0)).toBe('0s');
  });
});

describe('startWidgetPoller', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setVisibility('visible');
  });

  afterEach(() => {
    vi.useRealTimers();
    setVisibility('visible');
  });

  it('runs on every interval and not immediately', async () => {
    const run = vi.fn().mockResolvedValue(undefined);
    const stop = startWidgetPoller({ intervalMs: 5000, run });
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).toHaveBeenCalledTimes(3);
    stop();
  });

  it('skips ticks while the previous run is still in flight', async () => {
    const pending = deferred();
    const run = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(undefined);
    const stop = startWidgetPoller({ intervalMs: 1000, run });
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(run).toHaveBeenCalledTimes(1);
    pending.resolve();
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);
    stop();
  });

  it('keeps polling after a failed run', async () => {
    const run = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined);
    const stop = startWidgetPoller({ intervalMs: 1000, run });
    await vi.advanceTimersByTimeAsync(2000);
    expect(run).toHaveBeenCalledTimes(2);
    stop();
  });

  it('skips ticks while isBusy reports true', async () => {
    let busy = true;
    const run = vi.fn().mockResolvedValue(undefined);
    const stop = startWidgetPoller({ intervalMs: 1000, run, isBusy: () => busy });
    await vi.advanceTimersByTimeAsync(3000);
    expect(run).not.toHaveBeenCalled();
    busy = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(1);
    stop();
  });

  it('pauses while the document is hidden and catches up once visible', async () => {
    const run = vi.fn().mockResolvedValue(undefined);
    const stop = startWidgetPoller({ intervalMs: 1000, run });
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).not.toHaveBeenCalled();
    setVisibility('visible');
    expect(run).toHaveBeenCalledTimes(1);
    stop();
  });

  it('does not fire on becoming visible if no tick was missed', async () => {
    const run = vi.fn().mockResolvedValue(undefined);
    const stop = startWidgetPoller({ intervalMs: 10_000, run });
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(500);
    setVisibility('visible');
    expect(run).not.toHaveBeenCalled();
    stop();
  });

  it('stops ticking and listening once stopped', async () => {
    const run = vi.fn().mockResolvedValue(undefined);
    const stop = startWidgetPoller({ intervalMs: 1000, run });
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(1000);
    stop();
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).not.toHaveBeenCalled();
  });
});
