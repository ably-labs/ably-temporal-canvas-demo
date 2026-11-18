import { useEffect, useRef, useState } from 'react';
import type { AgentSuggestion } from '../../shared/suggestions';

/** How long the canvas has to stay as it is before the suggestions are made again for it. */
const SETTLE_MS = 1200;

export interface AgentSuggestions {
  /** Undefined until the first suggestions arrive. Empty when none could be made. */
  suggestions: AgentSuggestion[] | undefined;
  /** New suggestions are on their way, for a canvas that has changed since these were made. */
  refreshing: boolean;
}

/**
 * Suggestions for an agent to add, made ahead of the form that shows them.
 *
 * While `active`, the suggestions are asked for at once, and again each time `canvasKey` changes
 * and then stays the same for a moment. The last suggestions are kept, and shown until newer ones
 * arrive, so the form has something to show the moment it opens. They are also kept while not
 * `active`: choosing the tool again on a canvas that has not changed asks for nothing.
 *
 * `canvasKey` stands for what the suggestions depend on: the canvas and the names that are taken.
 */
export function useAgentSuggestions(
  active: boolean,
  canvasKey: string,
  load: (signal: AbortSignal) => Promise<AgentSuggestion[]>,
): AgentSuggestions {
  const [result, setResult] = useState<{ key: string; suggestions: AgentSuggestion[] }>();
  // The newest `load`, so a new function on each render does not start the request again.
  const loadRef = useRef(load);
  loadRef.current = load;
  const hasResult = result !== undefined;
  const current = result?.key === canvasKey;

  useEffect(() => {
    if (!active || current) return;
    const abort = new AbortController();
    // The first suggestions are wanted now. Later ones wait for a burst of edits to end.
    const timer = setTimeout(
      () => {
        loadRef.current(abort.signal).then((found) => {
          if (abort.signal.aborted) return;
          // A request that found nothing does not take away suggestions that are only a little old.
          setResult((previous) => (found.length === 0 && previous?.suggestions.length ? { ...previous, key: canvasKey } : { key: canvasKey, suggestions: found }));
        });
      },
      hasResult ? SETTLE_MS : 0,
    );
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [active, canvasKey, current, hasResult]);

  return { suggestions: result?.suggestions, refreshing: hasResult && active && !current };
}
