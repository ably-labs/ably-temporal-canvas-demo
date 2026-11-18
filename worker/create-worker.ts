/**
 * Builds the Temporal worker and the Ably clients it shares between activities. The worker entry
 * point and the integration tests both use it, the tests with a mock model and a test server.
 */
import { fileURLToPath } from 'node:url';
import { type NativeConnection, Worker } from '@temporalio/worker';
import { createHttpClient, createRealtimeChannelPool, createRealtimeClient } from '@ably/pubsub-server';
import { LiveObjects } from '@ably/pubsub-server/liveobjects';
import { AblyHttpPlugin } from '@ably/pubsub-server/temporal';
import type { LanguageModel } from 'ai';
import { TASK_QUEUE } from '../shared/config.js';
import { createActivities, type ObjectIdGenerator } from './activities.js';
import { createCanvasWatcher } from './canvas-watcher.js';

export interface CanvasWorkerOptions {
  connection: NativeConnection;
  namespace: string;
  ablyApiKey: string;
  /**
   * The model to call for an agent, given the model chosen for it, if any. A single model can be
   * passed instead, which every agent then uses: the tests pass a scripted one.
   */
  model: LanguageModel | ((modelId?: string) => LanguageModel);
  taskQueue?: string;
  poolSize?: number;
}

export interface CanvasWorker {
  worker: Worker;
  /** Runs the worker until it is shut down, then closes the Ably clients. */
  run(): Promise<void>;
}

export async function createCanvasWorker(options: CanvasWorkerOptions): Promise<CanvasWorker> {
  const { connection, namespace, ablyApiKey, model } = options;

  // The streams of every activity on this worker share these realtime connections.
  const pool = createRealtimeChannelPool({ key: ablyApiKey }, { size: options.poolSize ?? 2 });
  await pool.open();

  const httpClient = createHttpClient({ key: ablyApiKey, plugins: { LiveObjects } });
  const objectIds: ObjectIdGenerator = {
    generateMapId: (channelName, entries) =>
      httpClient.channels.get(channelName).object.generateObjectId({ mapCreate: { semantics: 'lww', entries } }),
  };

  // One more connection, for subscribing: agents watch their canvas's LiveObjects state through it.
  // The pool only publishes.
  const watchClient = createRealtimeClient({ key: ablyApiKey, plugins: { LiveObjects } });
  const watcher = createCanvasWatcher(watchClient);

  const closeAbly = async () => {
    watchClient.close();
    await pool.close();
  };

  let worker: Worker;
  try {
    worker = await Worker.create({
      connection,
      namespace,
      taskQueue: options.taskQueue ?? TASK_QUEUE,
      workflowsPath: fileURLToPath(new URL('./workflows.ts', import.meta.url)),
      activities: createActivities({
        pool,
        objectIds,
        resolveModel: typeof model === 'function' ? model : () => model,
        watcher,
      }),
      // Lets workflow code call Ably: canvas reads and writes, status messages, presence checks.
      plugins: [new AblyHttpPlugin({ clientOptions: { key: ablyApiKey, plugins: { LiveObjects } } })],
      // Send each activity heartbeat within a second, so a cancel reaches a streaming step quickly.
      maxHeartbeatThrottleInterval: '1 second',
    });
  } catch (error) {
    await closeAbly();
    throw error;
  }

  return {
    worker,
    async run() {
      try {
        await worker.run();
      } finally {
        // Temporal has waited for running activities, so every pool handle is released by now.
        await closeAbly();
      }
    },
  };
}
