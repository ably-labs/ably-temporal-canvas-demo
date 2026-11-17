import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { config as loadDotenv } from 'dotenv';

loadDotenv({ path: path.resolve(import.meta.dirname, '../../.env.local'), quiet: true });

export const ablyApiKey = process.env.ABLY_API_KEY ?? '';
export const liveModel = process.env.LIVE_MODEL === '1';

/** An installed Temporal CLI, so the test server does not have to be downloaded. */
export function temporalCliPath(): string | undefined {
  if (process.env.TEMPORAL_CLI_PATH) return process.env.TEMPORAL_CLI_PATH;
  try {
    return execFileSync('which', ['temporal'], { encoding: 'utf8' }).trim() || undefined;
  } catch {
    return undefined;
  }
}
