import { useEffect, useState } from 'react';

/** The chat drawer sits beside the canvas from this width up. Below it, the drawer covers the canvas. */
export const WIDE_QUERY = '(min-width: 1024px)';
/** A window too small for a popover beside the pointer: a phone, upright or on its side. */
export const COMPACT_QUERY = '(max-width: 639px), (max-height: 519px)';
/** The main pointer is a finger, so anything to be pressed has to be bigger. */
export const TOUCH_QUERY = '(pointer: coarse)';

export function matchesQuery(query: string): boolean {
  return typeof window !== 'undefined' && window.matchMedia(query).matches;
}

/** Whether the window matches a media query, kept current as the window changes. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => matchesQuery(query));
  useEffect(() => {
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener('change', update);
    return () => list.removeEventListener('change', update);
  }, [query]);
  return matches;
}
