/**
 * Folds the AI SDK chunks that AI Transport delivers into UI messages, with the AI SDK's own
 * `readUIMessageStream`. One stream is open per response, identified by `key`.
 */
import { readUIMessageStream, type UIMessage, type UIMessageChunk } from 'ai';

export type Merge = (chunk: UIMessageChunk, key: string) => void;

export function createMerge(onMessage: (key: string, message: UIMessage) => void): Merge {
  const open = new Map<string, ReadableStreamDefaultController<UIMessageChunk>>();

  const close = (key: string) => {
    try {
      open.get(key)?.close();
    } catch {
      // Already closed.
    }
    open.delete(key);
  };

  return (chunk, key) => {
    if (chunk.type === 'start') {
      // A retried attempt starts the same response again: drop what the failed attempt left open.
      close(key);
      onMessage(key, { id: chunk.messageId ?? key, role: 'assistant', parts: [] });
      const stream = new ReadableStream<UIMessageChunk>({ start: (controller) => void open.set(key, controller) });
      (async () => {
        try {
          for await (const message of readUIMessageStream({ stream })) onMessage(key, message);
        } catch (error) {
          console.warn('[merge] could not read the response stream', error);
        }
      })();
    }
    try {
      open.get(key)?.enqueue(chunk);
    } catch {
      // The stream was closed by an abort that raced with this chunk.
    }
    if (chunk.type === 'finish' || chunk.type === 'abort') close(key);
  };
}
