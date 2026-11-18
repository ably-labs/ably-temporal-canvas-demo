import type {
  AddAgentBody,
  CanvasChangedBody,
  NewAgent,
  PromptInput,
  PromptRequestBody,
  SetModelBody,
  StoredConversation,
} from '../../shared/protocol';

async function post(path: string, body: unknown): Promise<void> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => undefined)) as { error?: string } | undefined;
    throw new Error(detail?.error ?? `The request failed (${response.status})`);
  }
}

/** Asks an agent for something: the agent on the canvas with `agentId`, or the canvas's own agent. */
export async function sendPrompt(canvasId: string, prompt: PromptInput, agentId?: string): Promise<void> {
  const body: PromptRequestBody = { canvasId, prompt, ...(agentId ? { agentId } : {}) };
  await post('/api/prompt', body);
}

/** Starts an agent's workflow, with its job as the first message of its chat. */
export async function addAgent(canvasId: string, agent: NewAgent, job: PromptInput): Promise<void> {
  const body: AddAgentBody = { canvasId, agent, job };
  await post('/api/agents', body);
}

/**
 * Tells the canvas's agents that this person has changed the canvas. Best-effort: if it fails, the
 * agents hear about the next change instead.
 */
export async function reportCanvasChange(canvasId: string, by: string): Promise<void> {
  const body: CanvasChangedBody = { canvasId, by };
  await post('/api/changes', body).catch((error) => console.warn('[canvas] could not report the change', error));
}

/** Sets the model an agent uses: the agent on the canvas with `agentId`, or the canvas's own agent. */
export async function setModel(canvasId: string, model: string, agentId?: string): Promise<void> {
  const body: SetModelBody = { canvasId, model, ...(agentId ? { agentId } : {}) };
  await post('/api/model', body);
}

export async function removeAgent(canvasId: string, agentId: string): Promise<void> {
  const query = new URLSearchParams({ canvasId, agentId });
  const response = await fetch(`/api/agents?${query}`, { method: 'DELETE' });
  if (!response.ok) throw new Error(`The agent could not be removed (${response.status})`);
}

/**
 * Loads an agent's stored conversation from its workflow, through the API. When it cannot be
 * loaded, the app still opens: it shows no earlier turns, and receives live messages only.
 */
export async function loadConversation(
  canvasId: string,
  agentId?: string,
): Promise<{ conversation: StoredConversation; error?: string }> {
  try {
    const query = new URLSearchParams({ canvasId, ...(agentId ? { agentId } : {}) });
    const response = await fetch(`/api/conversation?${query}`);
    const body = (await response.json()) as StoredConversation & { error?: string };
    if (!response.ok) throw new Error(body.error ?? `The request failed (${response.status})`);
    return { conversation: { turns: body.turns ?? [], serial: body.serial } };
  } catch (error) {
    return { conversation: { turns: [] }, error: error instanceof Error ? error.message : 'The conversation could not be loaded' };
  }
}
