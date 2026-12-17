import { useEffect, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';

type MemoryUsage = {
  bytes: number;
  processCount: number;
};

function formatBytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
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
        setUsage(null);
        setError(err instanceof Error ? err.message : 'RAM measurement unavailable');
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
  const detail = usage
    ? `Exact sampled sum: ${usage.bytes.toLocaleString()} working-set bytes across the JACos process and ${childCount} detected descendant process${childCount === 1 ? '' : 'es'}. Windows reports each process separately, so shared pages may be counted more than once. Updated every 2.5 seconds.`
    : error
      ? `RAM measurement unavailable: ${error}`
      : 'Measuring JACos process-tree memory…';

  return (
    <span className={`runtime-memory${error ? ' is-unavailable' : ''}`} title={detail} aria-label={detail}>
      <svg viewBox="0 0 18 18" width="15" height="15" fill="none" aria-hidden="true">
        <rect x="3" y="4" width="12" height="10" rx="2" stroke="currentColor" strokeWidth="1.5" />
        <path d="M6 7h2v4H6zM10 7h2v4h-2zM1.5 7v4M16.5 7v4M6 1.8v2M9 1.8v2M12 1.8v2M6 14v2.2M9 14v2.2M12 14v2.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="runtime-memory-label">RAM</span>
      <strong className="runtime-memory-value">{usage ? formatBytes(usage.bytes) : error ? 'Unavailable' : 'Measuring…'}</strong>
    </span>
  );
}
