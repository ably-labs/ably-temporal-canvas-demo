/**
 * Adds an agent to a canvas, or removes one.
 *
 * Both signal the canvas's workflow, which is the parent of the canvas's agents: it starts a child
 * workflow for a new agent, with the agent's job as its first prompt, and cancels the child of an
 * agent that is removed. The browser creates the agent's sprite in LiveObjects itself.
 */
import { CANVAS_WORKFLOW_TYPE, channelNameFor, isValidAgentId, isValidCanvasId, TASK_QUEUE, workflowIdForCanvas } from '../shared/config.js';
import { type NewAgent, type PromptInput, validateNewAgent, validatePrompt } from '../shared/protocol.js';
import { channelTemplate } from '../server/env.js';
import { temporalClient } from '../server/temporal-client.js';

async function signalCanvas(canvasId: string, signal: 'addAgent' | 'removeAgent', arg: unknown): Promise<void> {
  const client = await temporalClient();
  const workflowId = workflowIdForCanvas(canvasId);
  const template = channelTemplate();
  await client.workflow.signalWithStart(CANVAS_WORKFLOW_TYPE, {
    workflowId,
    taskQueue: TASK_QUEUE,
    args: [{ canvasId, channelName: channelNameFor(template, workflowId), channelTemplate: template }],
    signal,
    signalArgs: [arg],
  });
}

const unavailable = (error: unknown) => {
  console.error('[api/agents] could not signal the canvas workflow', error);
  return Response.json({ error: 'Agents are unavailable. Is the Temporal server running?' }, { status: 503 });
};

export async function POST(request: Request): Promise<Response> {
  let canvasId: string;
  let agent: NewAgent;
  let job: PromptInput;
  try {
    const body = (await request.json()) as { canvasId?: unknown; agent?: unknown; job?: unknown };
    if (!isValidCanvasId(body.canvasId)) throw new Error('canvasId is invalid');
    canvasId = body.canvasId;
    agent = validateNewAgent(body.agent);
    job = validatePrompt(body.job);
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'Bad request' }, { status: 400 });
  }

  try {
    await signalCanvas(canvasId, 'addAgent', { agent, job });
    return Response.json({ agentId: agent.id, turnId: job.id }, { status: 202 });
  } catch (error) {
    return unavailable(error);
  }
}

export async function DELETE(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const canvasId = params.get('canvasId');
  const agentId = params.get('agentId');
  if (!isValidCanvasId(canvasId) || !isValidAgentId(agentId)) {
    return Response.json({ error: 'canvasId or agentId is invalid' }, { status: 400 });
  }
  try {
    await signalCanvas(canvasId, 'removeAgent', agentId);
    return new Response(null, { status: 202 });
  } catch (error) {
    return unavailable(error);
  }
}
