/**
 * Serves the Vercel functions in `api/` from the Vite dev server, so local development needs no
 * `vercel dev`. Each file exports handlers named after HTTP methods that take a web `Request` and
 * return a `Response`, the signature Vercel's Node.js runtime runs in production.
 */
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import type { Plugin } from 'vite';

type Handler = (request: Request) => Response | Promise<Response>;

function toWebRequest(req: IncomingMessage): Request {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(', ') : value);
  }
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  return new Request(url, {
    method: req.method,
    headers,
    body: hasBody ? (req as unknown as ReadableStream) : undefined,
    // Node needs this to stream a request body.
    ...(hasBody ? { duplex: 'half' } : {}),
  } as RequestInit);
}

export function vercelApi(): Plugin {
  return {
    name: 'vercel-api-dev',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const pathname = (req.url ?? '').split('?')[0];
        if (!pathname.startsWith('/api/')) return next();
        const name = pathname.slice('/api/'.length).replace(/\/+$/, '');
        const file = path.join(server.config.root, 'api', `${name}.ts`);
        if (!/^[a-z0-9/_-]+$/i.test(name) || !fs.existsSync(file)) {
          res.statusCode = 404;
          return res.end('Not found');
        }
        try {
          const module = (await server.ssrLoadModule(file)) as Record<string, Handler | undefined>;
          const handler = module[req.method ?? 'GET'];
          if (!handler) {
            res.statusCode = 405;
            return res.end('Method not allowed');
          }
          const response = await handler(toWebRequest(req));
          res.statusCode = response.status;
          response.headers.forEach((value, key) => res.setHeader(key, value));
          res.end(Buffer.from(await response.arrayBuffer()));
        } catch (error) {
          server.ssrFixStacktrace(error as Error);
          console.error(`[api] ${pathname} failed`, error);
          res.statusCode = 500;
          res.end('Internal error');
        }
      });
    },
  };
}
