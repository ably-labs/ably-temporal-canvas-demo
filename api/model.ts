/**
 * Sets the model an agent uses: the agent on the canvas with `agentId`, or the canvas's own agent.
 * It signals the agent's workflow, which uses the model from its next model call on.
 * Only the Anthropic models on the list in `shared/models.ts` are accepted.
 */
import { WorkflowNotFoundError } from '@temporalio/client';
import {
  agentWorkflowId,
  CANVAS_WORKFLOW_TYPE,
  channelNameFor,
  isValidAgentId,
  isValidCanvasId,
  TASK_QUEUE,
  workflowIdForCanvas,
} from '../shared/config.js';
import { isAgentModel } from '../shared/models.js';
import { channelTemplate } from '../server/env.js';
import { temporalClient } from '../server/temporal-client.js';

export async function POST(request: Request): Promise<Response> {
  let canvasId: string;
  let agentId: string | undefined;
  let model: string;
  try {
    const body = (await request.json()) as { canvasId?: unknown; agentId?: unknown; model?: unknown };
    if (!isValidCanvasId(body.canvasId)) throw new Error('canvasId is invalid');
    if (body.agentId !== undefined && !isValidAgentId(body.agentId)) throw new Error('agentId is invalid');
    if (!isAgentModel(body.model)) throw new Error('model is not one an agent can use');
    canvasId = body.canvasId;
    agentId = body.agentId;
    model = body.model;
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'Bad request' }, { status: 400 });
  }

  try {
    const client = await temporalClient();
    if (agentId) {
      await client.workflow.getHandle(agentWorkflowId(canvasId, agentId)).signal('setModel', model);
    } else {
      // The canvas's own agent may not have been used yet: start its workflow with the model chosen.
      const workflowId = workflowIdForCanvas(canvasId);
      const template = channelTemplate();
      await client.workflow.signalWithStart(CANVAS_WORKFLOW_TYPE, {
        workflowId,
        taskQueue: TASK_QUEUE,
        args: [{ canvasId, channelName: channelNameFor(template, workflowId), channelTemplate: template }],
        signal: 'setModel',
        signalArgs: [model],
      });
    }
    return new Response(null, { status: 202 });
  } catch (error) {
    if (error instanceof WorkflowNotFoundError) {
      return Response.json({ error: 'That agent is no longer on the canvas.' }, { status: 404 });
    }
    console.error('[api/model] could not signal the workflow', error);
    return Response.json({ error: 'The model could not be changed. Is the Temporal server running?' }, { status: 503 });
  }
}
