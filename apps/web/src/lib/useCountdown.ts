import { useEffect, useRef, useState } from 'react';

/**
 * Milliseconds left until `deadline` (ISO string), ticking every second. `onExpire` runs once
 * when the countdown reaches zero (or at once if the deadline is already past). Cosmetic: the
 * server decides expiry; the callback is only a cue to refetch.
 */
export function useCountdown(
  deadline: string | null,
  onExpire?: () => void,
  tickMs = 1_000,
): number | null {
  const target = deadline ? new Date(deadline).getTime() : null;
  const [now, setNow] = useState(() => Date.now());
  const onExpireRef = useRef(onExpire);
  useEffect(() => {
    onExpireRef.current = onExpire;
  }, [onExpire]);

  useEffect(() => {
    if (target === null) return;
    let fired = false;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      if (!fired && current >= target) {
        fired = true;
        onExpireRef.current?.();
      }
    };
    const timeout = setTimeout(tick, 0);
    const id = setInterval(tick, tickMs);
    return () => {
      clearTimeout(timeout);
      clearInterval(id);
    };
  }, [target, tickMs]);

  return target === null ? null : Math.max(0, target - now);
}
