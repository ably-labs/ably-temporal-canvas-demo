/** Worker entry point: `pnpm worker`. */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';
import { NativeConnection } from '@temporalio/worker';
import { gateway } from '@ai-sdk/gateway';
import { resolveModelId } from '../shared/models.js';
import { TASK_QUEUE } from '../shared/config.js';
import { agentModel, requireEnv, temporalConnectionOptions, temporalEnv } from '../server/env.js';
import { createCanvasWorker } from './create-worker.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
loadDotenv({ path: path.join(root, '.env.local'), quiet: true });
loadDotenv({ path: path.join(root, '.env'), quiet: true });

async function main() {
  const ablyApiKey = requireEnv('ABLY_API_KEY');
  requireEnv('AI_GATEWAY_API_KEY');
  const temporal = temporalEnv();
  const modelId = agentModel();

  const connection = await NativeConnection.connect(temporalConnectionOptions(temporal));
  const { worker, run } = await createCanvasWorker({
    connection,
    namespace: temporal.namespace,
    ablyApiKey,
    // Each agent can have its own model. Only Anthropic models on the list are accepted, and
    // anything else, or no choice, gets the default.
    model: (chosen) => gateway(resolveModelId(chosen, modelId)),
  });

  const shutdown = () => worker.shutdown();
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  console.log(`[worker] ${temporal.address} namespace=${temporal.namespace} taskQueue=${TASK_QUEUE} defaultModel=${modelId}`);
  try {
    await run();
  } finally {
    await connection.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
