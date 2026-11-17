import type { PromptInput, PromptRequestBody, PromptTarget } from '../../shared/protocol';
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
