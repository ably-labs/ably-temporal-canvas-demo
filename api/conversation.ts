/**
 * Returns an agent's stored conversation: the turns so far, and the channel serial of the last
 * message they account for. The agent's workflow is the store, so this is a Temporal query.
 *
 * Without an `agentId` it is the conversation with the canvas's own agent, from the canvas's
 * workflow. With one, it is the conversation with that agent on the canvas, from its workflow.
 *
 * The browser shows the turns, then rewinds the channel to the serial to receive everything newer.
 */
import { WorkflowNotFoundError } from '@temporalio/client';
import { agentWorkflowId, isValidAgentId, isValidCanvasId, workflowIdForCanvas } from '../shared/config.js';
import { EMPTY_CONVERSATION } from '../shared/conversation.js';
import type { StoredConversation } from '../shared/protocol.js';
import { temporalClient } from '../server/temporal-client.js';

const headers = { 'cache-control': 'no-store' };

export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const canvasId = params.get('canvasId');
  const agentId = params.get('agentId');
  if (!isValidCanvasId(canvasId)) return Response.json({ error: 'canvasId is invalid' }, { status: 400 });
  if (agentId !== null && !isValidAgentId(agentId)) return Response.json({ error: 'agentId is invalid' }, { status: 400 });
  const workflowId = agentId ? agentWorkflowId(canvasId, agentId) : workflowIdForCanvas(canvasId);

  try {
    const client = await temporalClient();
    const handle = client.workflow.getHandle(workflowId);
    const conversation = await handle.query<StoredConversation>('conversation');
    return Response.json(conversation, { headers });
  } catch (error) {
    // Nobody has asked this agent anything yet, or its workflow has not started, so there is none.
    if (error instanceof WorkflowNotFoundError) return Response.json(EMPTY_CONVERSATION, { headers });
    console.error('[api/conversation] could not query the workflow', error);
    return Response.json({ error: 'The conversation is unavailable. Is the Temporal worker running?' }, { status: 503 });
  }
}
