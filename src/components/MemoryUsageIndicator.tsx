import { useEffect, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';

type MemoryUsage = {
  bytes: number;
  processCount: number;
  omittedProcessCount: number;
  processTreeAvailable: boolean;
};

function formatBytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error) || String(error);
  } catch {
    return String(error);
  }
}

/** Live working-set total for the Windows desktop app and its WebView2 children. */
export default function MemoryUsageIndicator() {
  const desktop = isTauri();
  const [usage, setUsage] = useState<MemoryUsage | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    let timer = 0;

    const sample = async () => {
      try {
        const next = await invoke<MemoryUsage>('get_memory_usage');
        if (!alive) return;
        setUsage(next);
        setError(null);
      } catch (err) {
        if (!alive) return;
        // Keep the last real reading visible if a single refresh fails; the
        // tooltip will say it is stale until the next successful sample.
        setError(errorMessage(err));
      }
    };

    void sample();
    timer = window.setInterval(() => void sample(), 2500);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  if (!desktop) return null;

  const childCount = usage ? Math.max(0, usage.processCount - 1) : 0;
  const partial = !!usage && (!usage.processTreeAvailable || usage.omittedProcessCount > 0);
  const unavailable = !usage && !!error;
  const detail = usage
    ? [
        `${partial ? 'At least ' : ''}${usage.bytes.toLocaleString()} working-set bytes sampled across the JACos process and ${childCount} detected descendant process${childCount === 1 ? '' : 'es'}.`,
        !usage.processTreeAvailable
          ? 'Windows could not enumerate the process tree, so this reading covers the JACos shell process only.'
          : usage.omittedProcessCount > 0
            ? `${usage.omittedProcessCount} descendant process${usage.omittedProcessCount === 1 ? '' : 'es'} could not be read; the displayed total is a lower bound.`
            : '',
        'Windows reports each process separately, so shared pages may be counted more than once.',
        error ? `The latest refresh failed; showing the last successful reading. ${error}` : '',
        'Updated every 2.5 seconds.',
      ].filter(Boolean).join(' ')
    : error
      ? `RAM measurement unavailable: ${error}`
      : 'Measuring JACos process-tree memory…';

  return (
    <span className={`runtime-memory${unavailable ? ' is-unavailable' : ''}`} title={detail} aria-label={detail}>
      <svg viewBox="0 0 18 18" width="15" height="15" fill="none" aria-hidden="true">
        <rect x="3" y="4" width="12" height="10" rx="2" stroke="currentColor" strokeWidth="1.5" />
        <path d="M6 7h2v4H6zM10 7h2v4h-2zM1.5 7v4M16.5 7v4M6 1.8v2M9 1.8v2M12 1.8v2M6 14v2.2M9 14v2.2M12 14v2.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="runtime-memory-label">RAM</span>
      <strong className="runtime-memory-value">{usage ? `${partial ? '≥ ' : ''}${formatBytes(usage.bytes)}` : error ? 'Unavailable' : 'Measuring…'}</strong>
    </span>
  );
}
