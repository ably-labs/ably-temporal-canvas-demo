/**
 * Returns a canvas's stored conversation: the turns so far, and the channel serial of the last
 * message they account for. The canvas's workflow is the store, so this is a Temporal query.
 *
 * The browser shows the turns, then rewinds the channel to the serial to receive everything newer.
 */
import { WorkflowNotFoundError } from '@temporalio/client';
import { isValidCanvasId, workflowIdForCanvas } from '../shared/config.js';
import { EMPTY_CONVERSATION } from '../shared/conversation.js';
import type { StoredConversation } from '../shared/protocol.js';
import { temporalClient } from '../server/temporal-client.js';

const headers = { 'cache-control': 'no-store' };

export async function GET(request: Request): Promise<Response> {
  const canvasId = new URL(request.url).searchParams.get('canvasId');
  if (!isValidCanvasId(canvasId)) return Response.json({ error: 'canvasId is invalid' }, { status: 400 });

  try {
    const client = await temporalClient();
    const handle = client.workflow.getHandle(workflowIdForCanvas(canvasId));
    const conversation = await handle.query<StoredConversation>('conversation');
    return Response.json(conversation, { headers });
  } catch (error) {
    // Nobody has asked the agent anything on this canvas yet, so there is no workflow.
    if (error instanceof WorkflowNotFoundError) return Response.json(EMPTY_CONVERSATION, { headers });
    console.error('[api/conversation] could not query the workflow', error);
    return Response.json({ error: 'The conversation is unavailable. Is the Temporal worker running?' }, { status: 503 });
  }
}
