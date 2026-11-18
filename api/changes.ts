/**
 * Reports that someone has changed the canvas, so the agents on it can decide whether to act.
 *
 * The browser calls this a moment after a person's edit. It signals the canvas's workflow, which
 * tells each of its agents. A canvas with no workflow has no agents, so there is nobody to tell.
 */
import { WorkflowNotFoundError } from '@temporalio/client';
import { isValidCanvasId, workflowIdForCanvas } from '../shared/config.js';
import type { CanvasChangeNotice } from '../shared/protocol.js';
import { temporalClient } from '../server/temporal-client.js';

export async function POST(request: Request): Promise<Response> {
  let canvasId: string;
  let by: string;
  try {
    const body = (await request.json()) as { canvasId?: unknown; by?: unknown };
    if (!isValidCanvasId(body.canvasId)) throw new Error('canvasId is invalid');
    canvasId = body.canvasId;
    by = typeof body.by === 'string' && body.by.trim() ? body.by.trim().slice(0, 40) : 'Someone';
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'Bad request' }, { status: 400 });
  }

  // A person's edit starts a new chain of reactions.
  const notice: CanvasChangeNotice = { by, hops: 0 };
  try {
    const client = await temporalClient();
    await client.workflow.getHandle(workflowIdForCanvas(canvasId)).signal('canvasChanged', notice);
    return new Response(null, { status: 202 });
  } catch (error) {
    if (error instanceof WorkflowNotFoundError) return new Response(null, { status: 204 });
    console.error('[api/changes] could not signal the canvas workflow', error);
    return Response.json({ error: 'Agents could not be told about the change.' }, { status: 503 });
  }
}
