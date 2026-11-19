/**
 * Signs an Ably token request for the browser, so the browser never holds the API key.
 *
 * This demo has no login: the browser picks its own client id. In a real app, authenticate the
 * request here and take the client id from the session.
 */
import { createHttpClient } from '@ably/pubsub-server';
import { channelNameFor } from '../shared/config.js';
import { CLIENT_ID } from '../shared/people.js';
import { channelTemplate, requireEnv } from '../server/env.js';


export async function GET(request: Request): Promise<Response> {
  const clientId = new URL(request.url).searchParams.get('clientId') ?? '';
  if (!CLIENT_ID.test(clientId)) return Response.json({ error: 'Invalid clientId' }, { status: 400 });

  // Every canvas channel, and the Spaces channels beneath each one, share the template's prefix.
  const channels = channelNameFor(channelTemplate(), '*');
  const ably = createHttpClient({ key: requireEnv('ABLY_API_KEY') });
  const tokenRequest = await ably.auth.createTokenRequest({
    clientId,
    capability: {
      // `push-subscribe` lets the browser register itself as a device for push notifications.
      [channels]: ['subscribe', 'history', 'publish', 'presence', 'object-subscribe', 'object-publish', 'push-subscribe'],
    },
  });
  return Response.json(tokenRequest, { headers: { 'cache-control': 'no-store' } });
}
