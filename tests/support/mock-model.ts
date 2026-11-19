/** A scripted model: each call to it plays the next step of the script. */
import { MockLanguageModelV4 } from 'ai/test';
import { simulateReadableStream } from 'ai';

export type ScriptedStep =
  | { text: string }
  /** With `thenFail`, the stream fails after the tool calls, as a model call that drops part of the way through does. */
  | { toolCalls: { toolName: string; input: unknown }[]; text?: string; thenFail?: boolean }
  /** Streams some text, then fails, as a model call that drops mid-response does. */
  | { failAfterText: string };

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 10, text: 10, reasoning: undefined },
};

function wordsOf(text: string): string[] {
  return text.match(/\S+\s*/g) ?? [];
}

export function scriptedModel(steps: ScriptedStep[], options: { chunkDelayInMs?: number } = {}) {
  let call = 0;
  const model = new MockLanguageModelV4({
    doStream: async () => {
      const index = call++;
      const step = steps[index];
      if (!step) throw new Error(`The scripted model has no step ${index}`);

      const chunks: unknown[] = [{ type: 'stream-start', warnings: [] }];
      const text = 'failAfterText' in step ? step.failAfterText : step.text;
      if (text) {
        chunks.push({ type: 'text-start', id: `text-${index}` });
        for (const delta of wordsOf(text)) chunks.push({ type: 'text-delta', id: `text-${index}`, delta });
        if (!('failAfterText' in step)) chunks.push({ type: 'text-end', id: `text-${index}` });
      }
      if ('failAfterText' in step) {
        chunks.push({ type: 'error', error: new Error('scripted model failure') });
      } else {
        const toolCalls = 'toolCalls' in step ? step.toolCalls : [];
        toolCalls.forEach((toolCall, position) =>
          chunks.push({
            type: 'tool-call',
            toolCallId: `call-${index}-${position}`,
            toolName: toolCall.toolName,
            input: JSON.stringify(toolCall.input),
          }),
        );
        if ('thenFail' in step && step.thenFail) chunks.push({ type: 'error', error: new Error('scripted model failure') });
        else chunks.push({
          type: 'finish',
          finishReason: { unified: toolCalls.length > 0 ? 'tool-calls' : 'stop', raw: undefined },
          usage,
        });
      }
      return { stream: simulateReadableStream({ chunks, chunkDelayInMs: options.chunkDelayInMs ?? 5 }) } as never;
    },
  });
  return { model, calls: () => model.doStreamCalls };
}
