import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, loadEnv } from 'vite';
import { vercelApi } from './dev/api-plugin';

export default defineConfig(({ mode }) => {
  // Server-side variables: put them in process.env for the API functions in dev.
  const env = loadEnv(mode, process.cwd(), '');
  for (const [key, value] of Object.entries(env)) process.env[key] ??= value;

  return {
    plugins: [react(), tailwindcss(), vercelApi()],
    define: {
      // The channel name template is not a secret, and the browser needs it to name its channel.
      __CHANNEL_TEMPLATE__: JSON.stringify(process.env.CHANNEL_NAMESPACE ?? ''),
      // The canvas to open when the URL has no `?canvas=` parameter.
      __DEFAULT_CANVAS__: JSON.stringify(process.env.CANVAS_NAME ?? ''),
      // The model an agent uses until someone picks another, shown as selected in the pickers.
      __DEFAULT_MODEL__: JSON.stringify(process.env.AGENT_MODEL ?? ''),
    },
    ssr: {
      // Loaded from node_modules by the dev API middleware, not bundled.
      external: ['@temporalio/client', '@ably/pubsub-server'],
    },
    server: { port: Number(process.env.PORT) || 5173 },
  };
});
