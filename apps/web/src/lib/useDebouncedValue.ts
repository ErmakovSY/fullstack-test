import { useEffect, useState } from 'react';

/** The value after it has stopped changing for `delayMs`. Pass a primitive (e.g. a JSON key). */
export function useDebouncedValue<T extends string | number | boolean | null>(
  value: T,
  delayMs: number,
): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(id);
  }, [value, delayMs]);
  return debounced;
}
