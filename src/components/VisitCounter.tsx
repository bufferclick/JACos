import { useEffect, useRef, useState } from 'react';
import { cachedVisitCount, fetchVisitCount, registerVisit } from '../lib/visits';
import { onAccountChange } from '../lib/account';

/**
 * "12,345 visitors" in the main menu.
 *
 * The number is animated: it rolls from the previous value to the new one over
 * about 600ms, so a visit arriving while you look at it reads as movement
 * rather than a jump. It starts from the cached value (instant, offline-safe),
 * registers this browser's visit once, then polls quietly every 30 seconds.
 */
function useAnimatedNumber(target: number | null): number {
  const [shown, setShown] = useState(target ?? 0);
  const fromRef = useRef(target ?? 0);
  const rafRef = useRef(0);

  useEffect(() => {
    if (target === null) return;
    const from = fromRef.current;
    if (from === target) return;
    const started = performance.now();
    const duration = 650;
    const step = (now: number) => {
      const t = Math.min(1, (now - started) / duration);
      // ease-out so it settles instead of stopping dead
      const eased = 1 - Math.pow(1 - t, 3);
      const value = Math.round(from + (target - from) * eased);
      setShown(value);
      if (t < 1) rafRef.current = requestAnimationFrame(step);
      else fromRef.current = target;
    };
    rafRef.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafRef.current);
  }, [target]);

  return shown;
}

export default function VisitCounter({ compact = false }: { compact?: boolean }) {
  const [total, setTotal] = useState<number | null>(() => cachedVisitCount());
  const animated = useAnimatedNumber(total);

  useEffect(() => {
    let alive = true;
    void registerVisit().then((v) => alive && v !== null && setTotal(v));

    const poll = window.setInterval(() => {
      void fetchVisitCount().then((v) => alive && v !== null && setTotal(v));
    }, 30_000);

    // a new account is a new visit
    const offAccount = onAccountChange(() => {
      void registerVisit(true).then((v) => alive && v !== null && setTotal(v));
    });

    return () => {
      alive = false;
      window.clearInterval(poll);
      offAccount();
    };
  }, []);

  if (total === null) return null;

  return (
    <div className={compact ? 'visit-counter is-compact' : 'visit-counter'} title="Visits to JACo's — counted once per visitor every 6 hours">
      <span className="visit-dot" aria-hidden="true" />
      <span className="visit-number" aria-live="polite">
        {animated.toLocaleString('en-US')}
      </span>
      <span className="visit-label">visit{animated === 1 ? '' : 's'}</span>
    </div>
  );
}
