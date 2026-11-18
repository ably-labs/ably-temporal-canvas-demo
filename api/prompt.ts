/**
 * Hands a prompt to an agent. The browser never talks to Temporal: this function signals the
 * agent's workflow.
 *
 * Without an `agentId`, the prompt is for the canvas's own agent: its workflow is signalled, and
 * started first if it is not running. With one, the prompt goes to that agent's child workflow.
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
import { type PromptInput, validatePrompt } from '../shared/protocol.js';
import { channelTemplate } from '../server/env.js';
import { temporalClient } from '../server/temporal-client.js';

export async function POST(request: Request): Promise<Response> {
  let canvasId: string;
  let agentId: string | undefined;
  let prompt: PromptInput;
  try {
    const body = (await request.json()) as { canvasId?: unknown; agentId?: unknown; prompt?: unknown };
    if (!isValidCanvasId(body.canvasId)) throw new Error('canvasId is invalid');
    if (body.agentId !== undefined && !isValidAgentId(body.agentId)) throw new Error('agentId is invalid');
    canvasId = body.canvasId;
    agentId = body.agentId;
    prompt = validatePrompt(body.prompt);
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'Bad request' }, { status: 400 });
  }

  try {
    const client = await temporalClient();
    if (agentId) {
      const workflowId = agentWorkflowId(canvasId, agentId);
      await client.workflow.getHandle(workflowId).signal('prompt', prompt);
      return Response.json({ workflowId, turnId: prompt.id }, { status: 202 });
    }

    const workflowId = workflowIdForCanvas(canvasId);
    const template = channelTemplate();
    await client.workflow.signalWithStart(CANVAS_WORKFLOW_TYPE, {
      workflowId,
      taskQueue: TASK_QUEUE,
      args: [{ canvasId, channelName: channelNameFor(template, workflowId), channelTemplate: template }],
      signal: 'prompt',
      signalArgs: [prompt],
    });
    return Response.json({ workflowId, turnId: prompt.id }, { status: 202 });
  } catch (error) {
    if (error instanceof WorkflowNotFoundError) {
      return Response.json({ error: 'That agent is no longer on the canvas.' }, { status: 404 });
    }
    console.error('[api/prompt] could not signal the workflow', error);
    return Response.json({ error: 'The agent is unavailable. Is the Temporal server running?' }, { status: 503 });
  }
}
