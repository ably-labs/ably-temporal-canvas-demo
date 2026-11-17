import { useEffect, useMemo, useState } from 'react';
import { type ChannelOptions, createClient, type PubSubClient } from '@ably/pubsub-device';
import { LiveObjects } from '@ably/pubsub-device/liveobjects';
import { ChannelProvider, PubSubClientProvider } from '@ably/pubsub-device/react';
import { createSpacesClient, type SpacesClient } from '@ably/spaces';
import { SpaceProvider, SpacesClientProvider } from '@ably/spaces/react';
import { spaceNameFor } from '../shared/config';
import { Workspace } from './components/Workspace';
import { channelNameForCanvas, currentCanvasId } from './lib/canvas-id';
import { loadIdentity } from './lib/identity';

// Defined once: changing a channel's options after it attaches reattaches it.
const CHANNEL_OPTIONS: ChannelOptions = {
  // Messages carry the agent's stream, objects carry the canvas.
  modes: ['SUBSCRIBE', 'OBJECT_SUBSCRIBE', 'OBJECT_PUBLISH'],
  // Replay recent agent activity to a client that joins or reloads.
  params: { rewind: '100' },
};

export function App() {
  const identity = useMemo(loadIdentity, []);
  const canvasId = useMemo(currentCanvasId, []);
  const channelName = useMemo(() => channelNameForCanvas(canvasId), [canvasId]);
  const [clients, setClients] = useState<{ ably: PubSubClient; spaces: SpacesClient }>();

  useEffect(() => {
    // The browser fetches a token from the API, so it never holds the API key.
    const ably = createClient({
      authUrl: '/api/token',
      authParams: { clientId: identity.clientId },
      plugins: { LiveObjects },
    });
    setClients({ ably, spaces: createSpacesClient(ably) });
    return () => ably.close();
  }, [identity.clientId]);

  if (!clients) return null;

  return (
    <PubSubClientProvider client={clients.ably}>
      <ChannelProvider channelName={channelName} options={CHANNEL_OPTIONS}>
        <SpacesClientProvider client={clients.spaces}>
          <SpaceProvider name={spaceNameFor(channelName)}>
            <Workspace canvasId={canvasId} channelName={channelName} identity={identity} />
          </SpaceProvider>
        </SpacesClientProvider>
      </ChannelProvider>
    </PubSubClientProvider>
  );
}
