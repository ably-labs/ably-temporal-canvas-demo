/** One Temporal client per function instance, shared by the API routes. */
import { Client, Connection } from '@temporalio/client';
import { temporalConnectionOptions, temporalEnv } from './env.js';

let clientPromise: Promise<Client> | undefined;

export function temporalClient(): Promise<Client> {
  clientPromise ??= (async () => {
    const config = temporalEnv();
    const connection = await Connection.connect(temporalConnectionOptions(config));
    return new Client({ connection, namespace: config.namespace });
  })();
  // A failed connection is not kept, so the next request tries again.
  clientPromise.catch(() => {
    clientPromise = undefined;
  });
  return clientPromise;
}
