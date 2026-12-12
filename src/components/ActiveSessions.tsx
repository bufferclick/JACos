import { useEffect, useRef, useState } from 'react';
import { heartbeat, leave } from '../lib/presence';

/**
 * Live "N listening now" pill in the top bar.
 *
 * The number only ever changes by the animation, never by a jump: it counts up
 * or down one step at a time, which reads as people arriving rather than as a
 * polling artefact.
 */
function useRollingNumber(target: number | null): number {
  const [shown, setShown] = useState(target ?? 0);
  useEffect(() => {
    if (target === null) return;
    setShown((prev) => (prev === target ? prev : prev + Math.sign(target - prev)));
  }, [target, shown]);
  return shown;
}

export default function ActiveSessions() {
  const [active, setActive] = useState<number | null>(null);
  const timerRef = useRef(0);

  useEffect(() => {
    let alive = true;

    const ping = () => {
      void heartbeat().then((v) => {
        if (alive && v !== null) setActive(v);
      });
    };

    ping();
    timerRef.current = window.setInterval(ping, 20_000);

    // coming back to the tab should refresh immediately, not in 20s; going
    // away should remove this tab from the count immediately, not in 45s
    const onVisible = () => {
      if (document.visibilityState === 'visible') ping();
      else leave();
    };
    // closing the tab / navigating away: the beacon outlives the page
    const onHide = () => leave();

    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pagehide', onHide);
    window.addEventListener('beforeunload', onHide);

    return () => {
      alive = false;
      window.clearInterval(timerRef.current);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('beforeunload', onHide);
      leave();
    };
  }, []);

  const shown = useRollingNumber(active);
  if (active === null) return null;

  return (
    <span className="active-sessions" title="People on JACo's right now">
      <span className="active-dot" aria-hidden="true" />
      <span className="active-count" aria-live="polite">{shown}</span>
      <span className="active-label">online</span>
    </span>
  );
}
