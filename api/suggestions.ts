/**
 * Suggests agents to add to a canvas, from what is on it: a few names, each with a job.
 *
 * It runs a short workflow, which reads the canvas and asks the model on the worker, and waits for
 * the result. So the model credentials stay on the worker, as they do for the agents themselves.
 * The form that adds an agent falls back to fixed suggestions when this fails.
 */
import { randomUUID } from 'node:crypto';
import { channelNameFor, isValidCanvasId, TASK_QUEUE, workflowIdForCanvas } from '../shared/config.js';
import { CANVAS_HEIGHT, CANVAS_WIDTH } from '../shared/canvas.js';
import { type AgentSuggestion, cleanTakenNames, SUGGEST_WORKFLOW_TYPE } from '../shared/suggestions.js';
import { channelTemplate } from '../server/env.js';
import { temporalClient } from '../server/temporal-client.js';

export async function POST(request: Request): Promise<Response> {
  let canvasId: string;
  let takenNames: string[];
  let point: { x: number; y: number } | undefined;
  try {
    const body = (await request.json()) as { canvasId?: unknown; takenNames?: unknown; point?: { x?: unknown; y?: unknown } };
    if (!isValidCanvasId(body.canvasId)) throw new Error('canvasId is invalid');
    canvasId = body.canvasId;
    takenNames = cleanTakenNames(body.takenNames);
    const { x, y } = body.point ?? {};
    if (typeof x === 'number' && typeof y === 'number' && x >= 0 && x <= CANVAS_WIDTH && y >= 0 && y <= CANVAS_HEIGHT) {
      point = { x: Math.round(x), y: Math.round(y) };
    }
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'Bad request' }, { status: 400 });
  }

  try {
    const client = await temporalClient();
    const canvasChannelName = channelNameFor(channelTemplate(), workflowIdForCanvas(canvasId));
    const suggestions = await client.workflow.execute<(input: unknown) => Promise<AgentSuggestion[]>>(SUGGEST_WORKFLOW_TYPE, {
      workflowId: `suggest-${canvasId}-${randomUUID().slice(0, 8)}`,
      taskQueue: TASK_QUEUE,
      args: [{ canvasChannelName, takenNames, point }],
      // The form is open and waiting, and has suggestions of its own to fall back on.
      workflowExecutionTimeout: '25 seconds',
    });
    return Response.json({ suggestions }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    console.error('[api/suggestions] could not get suggestions', error);
    return Response.json({ error: 'Suggestions are unavailable.' }, { status: 503 });
  }
}
