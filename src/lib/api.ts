import type { PromptInput, PromptRequestBody, PromptTarget, StoredConversation } from '../../shared/protocol';
import type { Identity } from './identity';

export async function sendPrompt(
  canvasId: string,
  identity: Identity,
  text: string,
  target: PromptTarget,
  id: string = crypto.randomUUID(),
): Promise<PromptInput> {
  const prompt: PromptInput = {
    id,
    text,
    target,
    user: { clientId: identity.clientId, name: identity.name },
  };
  const body: PromptRequestBody = { canvasId, prompt };
  const response = await fetch('/api/prompt', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => undefined)) as { error?: string } | undefined;
    throw new Error(detail?.error ?? `The request failed (${response.status})`);
  }
  return prompt;
}

/**
 * Loads the canvas's stored conversation from its workflow, through the API. When it cannot be
 * loaded, the app still opens: it shows no earlier turns, and receives live messages only.
 */
export async function loadConversation(canvasId: string): Promise<{ conversation: StoredConversation; error?: string }> {
  try {
    const response = await fetch(`/api/conversation?canvasId=${encodeURIComponent(canvasId)}`);
    const body = (await response.json()) as StoredConversation & { error?: string };
    if (!response.ok) throw new Error(body.error ?? `The request failed (${response.status})`);
    return { conversation: { turns: body.turns ?? [], serial: body.serial } };
  } catch (error) {
    return { conversation: { turns: [] }, error: error instanceof Error ? error.message : 'The conversation could not be loaded' };
  }
}
