/**
 * Environment configuration shared by the worker and the API functions.
 * Never import this from workflow code or from the browser.
 */
import { resolveModelId } from '../shared/models.js';

export interface TemporalEnv {
  address: string;
  namespace: string;
  apiKey?: string;
}

/** Local dev talks to `temporal server start-dev`. Set the variables to use Temporal Cloud. */
export function temporalEnv(env: NodeJS.ProcessEnv = process.env): TemporalEnv {
  return {
    address: env.TEMPORAL_ADDRESS?.trim() || 'localhost:7233',
    namespace: env.TEMPORAL_NAMESPACE?.trim() || 'default',
    apiKey: env.TEMPORAL_API_KEY?.trim() || undefined,
  };
}

/** Connection options for both `Connection.connect` and `NativeConnection.connect`. */
export function temporalConnectionOptions(config: TemporalEnv): { address: string; tls?: true; apiKey?: string } {
  return config.apiKey ? { address: config.address, tls: true, apiKey: config.apiKey } : { address: config.address };
}

export function requireEnv(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing environment variable ${name}. Copy .env.local.example to .env.local and fill it in.`);
  return value;
}

export function channelTemplate(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.CHANNEL_NAMESPACE?.trim() || undefined;
}

/** The model an agent uses when nobody has chosen one for it: AGENT_MODEL, if it is an Anthropic model. */
export function agentModel(env: NodeJS.ProcessEnv = process.env): string {
  return resolveModelId(undefined, env.AGENT_MODEL);
}
