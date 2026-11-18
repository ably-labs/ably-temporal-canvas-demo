/**
 * Hands a prompt to the canvas's agent. The browser never talks to Temporal: this function
 * signals the canvas's workflow, and starts it first if it is not running.
 */
import { CANVAS_WORKFLOW_TYPE, channelNameFor, isValidCanvasId, TASK_QUEUE, workflowIdForCanvas } from '../shared/config.js';
import { type PromptInput, validatePrompt } from '../shared/protocol.js';
import { channelTemplate } from '../server/env.js';
import { temporalClient } from '../server/temporal-client.js';

export async function POST(request: Request): Promise<Response> {
  let canvasId: unknown;
  let prompt: PromptInput;
  try {
    const body = (await request.json()) as { canvasId?: unknown; prompt?: unknown };
    canvasId = body.canvasId;
    if (!isValidCanvasId(canvasId)) throw new Error('canvasId is invalid');
    prompt = validatePrompt(body.prompt);
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'Bad request' }, { status: 400 });
  }

  const workflowId = workflowIdForCanvas(canvasId);
  const channelName = channelNameFor(channelTemplate(), workflowId);

  try {
    const client = await temporalClient();
    await client.workflow.signalWithStart(CANVAS_WORKFLOW_TYPE, {
      workflowId,
      taskQueue: TASK_QUEUE,
      args: [{ canvasId, channelName }],
      signal: 'prompt',
      signalArgs: [prompt],
    });
  } catch (error) {
    console.error('[api/prompt] could not signal the workflow', error);
    return Response.json({ error: 'The agent is unavailable. Is the Temporal server running?' }, { status: 503 });
  }
  return Response.json({ workflowId, turnId: prompt.id }, { status: 202 });
}
