import { useEffect, useMemo, useState } from 'react';
import { type ChannelOptions, createClient, type PubSubClient } from '@ably/pubsub-device';
import { LiveObjects } from '@ably/pubsub-device/liveobjects';
import { Push } from '@ably/pubsub-device/push';
import { ChannelProvider, PubSubClientProvider } from '@ably/pubsub-device/react';
import { createSpacesClient, type SpacesClient } from '@ably/spaces';
import { SpaceProvider, SpacesClientProvider } from '@ably/spaces/react';
import { spaceNameFor } from '../shared/config';
import type { StoredConversation } from '../shared/protocol';
import { Workspace } from './components/Workspace';
import { loadConversation } from './lib/api';
import { channelNameForCanvas, currentCanvasId } from './lib/canvas-id';
import { NameGate } from './components/NameGate';
import { createIdentity, type Identity, loadIdentity, suggestedName } from './lib/identity';

// Messages carry the agent's stream, objects carry the canvas.
const CHANNEL_MODES: ChannelOptions['modes'] = ['SUBSCRIBE', 'OBJECT_SUBSCRIBE', 'OBJECT_PUBLISH'];

interface Loaded {
  conversation: StoredConversation;
  error?: string;
  /** Built once per load: changing a channel's options after it attaches reattaches it. */
  channelOptions: ChannelOptions;
}

export function App() {
  const canvasId = useMemo(currentCanvasId, []);
  // A tab that is reloaded, or opened from a notification, already knows who it is. Anyone else
  // says who they are first: nothing connects until then, since the connection carries the client id.
  const [identity, setIdentity] = useState(loadIdentity);
  if (!identity) return <NameGate canvasId={canvasId} suggested={suggestedName()} onName={(name) => setIdentity(createIdentity(name))} />;
  return <CanvasApp identity={identity} canvasId={canvasId} />;
}

function CanvasApp({ identity, canvasId }: { identity: Identity; canvasId: string }) {
  const channelName = useMemo(() => channelNameForCanvas(canvasId), [canvasId]);
  const [clients, setClients] = useState<{ ably: PubSubClient; spaces: SpacesClient }>();
  const [loaded, setLoaded] = useState<Loaded>();

  useEffect(() => {
    // The browser fetches a token from the API, so it never holds the API key.
    const ably = createClient({
      authUrl: '/api/token',
      authParams: { clientId: identity.clientId },
      plugins: { LiveObjects, Push },
      // Shows the notifications agents send. It is registered when someone turns notifications on.
      pushServiceWorkerUrl: '/push-worker.js',
    });
    setClients({ ably, spaces: createSpacesClient(ably) });
    return () => ably.close();
  }, [identity.clientId]);

  // Load the stored conversation first. Its serial is where the channel rewinds to, and the
  // rewind has to be in the channel's options before the channel attaches.
  useEffect(() => {
    let cancelled = false;
    loadConversation(canvasId).then(({ conversation, error }) => {
      if (cancelled) return;
      const { serial } = conversation;
      // With no stored serial there is nothing to catch up on, so the channel delivers live messages only.
      const channelOptions: ChannelOptions = serial ? { modes: CHANNEL_MODES, params: { rewind: serial } } : { modes: CHANNEL_MODES };
      setLoaded({ conversation, error, channelOptions });
    });
    return () => {
      cancelled = true;
    };
  }, [canvasId]);

  if (!clients || !loaded) return null;

  return (
    <PubSubClientProvider client={clients.ably}>
      <ChannelProvider channelName={channelName} options={loaded.channelOptions}>
        <SpacesClientProvider client={clients.spaces}>
          <SpaceProvider name={spaceNameFor(channelName)}>
            <Workspace
              canvasId={canvasId}
              channelName={channelName}
              identity={identity}
              stored={loaded.conversation}
              loadError={loaded.error}
            />
          </SpaceProvider>
        </SpacesClientProvider>
      </ChannelProvider>
    </PubSubClientProvider>
  );
}
