import type {
  AddAgentBody,
  NewAgent,
  PromptInput,
  PromptRequestBody,
  SetModelBody,
  StoredConversation,
} from '../../shared/protocol';
import type { AgentSuggestion } from '../../shared/suggestions';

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

/**
 * Asks for agents that would suit the canvas as it is now. Resolves with none when the suggestions
 * cannot be had: the form then offers its fixed ones.
 */
export async function suggestAgents(
  canvasId: string,
  takenNames: string[],
  point: { x: number; y: number },
  signal?: AbortSignal,
): Promise<AgentSuggestion[]> {
  try {
    const response = await fetch('/api/suggestions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ canvasId, takenNames, point }),
      signal,
    });
    if (!response.ok) return [];
    const body = (await response.json()) as { suggestions?: AgentSuggestion[] };
    return Array.isArray(body.suggestions) ? body.suggestions : [];
  } catch {
    return [];
  }
}
