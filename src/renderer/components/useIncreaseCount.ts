import { useLayoutEffect, useRef, useState } from 'react';

/**
 * Counts how many times `value` has gone up since mount. Used as the `key` of a badge with `animate-pop` (applied once
 * the count is above 0), it pops on each increase but not when a virtualized row remounts.
 */
export function useIncreaseCount(value: number): number {
  const previous = useRef(value);
  const [count, setCount] = useState(0);
  // Before paint, so the badge never shows at full size for a frame before popping.
  useLayoutEffect(() => {
    if (value > previous.current) setCount((current) => current + 1);
    previous.current = value;
  }, [value]);
  return count;
}
