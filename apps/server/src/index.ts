import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { ZodError } from 'zod';
import { HOST, MAX_UPLOAD_BYTES, PORT, WEB_DIST } from './config.ts';
import { registerSecurityHeaders } from './headers.ts';
import { HttpError } from './errors.ts';
import { registerRoutes } from './routes.ts';
import { findDisplayProfileBySlug } from './displayService.ts';
import { DISPLAY_SHELL_HTML } from './displayShell.ts';
import { startScheduler } from './scheduler.ts';

const app = Fastify({
  logger: { level: process.env.LOG_LEVEL || 'warn' },
  disableRequestLogging: true,
  // The HTTPS reverse proxy connects over loopback. Trusting only that hop
  // makes req.ip use the proxy-appended client address instead of a
  // client-spoofable left-most X-Forwarded-For value.
  trustProxy: '127.0.0.1',
  bodyLimit: 2 * 1024 * 1024,
});

await app.register(cookie);

// Raw binary uploads for task attachments. JSON routes keep the normal parser.
app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: MAX_UPLOAD_BYTES + 1024 }, (_req, body, done) => {
  done(null, body);
});

app.setErrorHandler((err: any, req, reply) => {
  if (err instanceof HttpError) {
    return reply.code(err.status).send({ error: err.message, code: err.code, ...(err.extra || {}) });
  }
  if (err instanceof ZodError) {
    return reply.code(422).send({
      error: 'Some fields need attention.',
      code: 'VALIDATION_FAILED',
      issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  const status = Number(err?.statusCode);
  if (status === 413) {
    return reply.code(413).send({ error: 'That file is too large.', code: 'FILE_TOO_LARGE' });
  }
  if (status >= 400 && status < 500) {
    // Never echo raw parser/protocol error text to clients; log it server-side.
    req.log.warn({ err, statusCode: status }, 'client request error');
    if (status === 415) return reply.code(415).send({ error: 'Unsupported content type.', code: 'UNSUPPORTED_MEDIA_TYPE' });
    return reply.code(400).send({ error: 'Bad request.', code: 'BAD_REQUEST' });
  }
  req.log.error({ err }, 'unhandled error');
  return reply.code(500).send({ error: 'Something went wrong on the server.', code: 'SERVER_ERROR' });
});

await registerRoutes(app);

// Security headers for every response (API, static app, feeds and errors).
registerSecurityHeaders(app);

const hasWeb = fs.existsSync(path.join(WEB_DIST, 'index.html'));
if (fs.existsSync(WEB_DIST)) {
  await app.register(fastifyStatic, {
    root: WEB_DIST,
    prefix: '/',
    wildcard: false,
    index: false,
    preCompressed: false,
    cacheControl: false,
    setHeaders(res, filePath) {
      const rel = path.relative(WEB_DIST, filePath);
      if (rel.startsWith('assets/') && !rel.endsWith('.html')) {
        // Vite content-hashed assets can be cached hard.
        res.header('Cache-Control', 'public, max-age=31536000, immutable');
      } else if (rel === 'sw.js' || rel.startsWith('workbox-') || rel === 'manifest.webmanifest') {
        res.header('Cache-Control', 'no-cache');
      }
    },
  });
}

app.setNotFoundHandler((req, reply) => {
  const url = req.url || '';
  if (url.startsWith('/api/') || url.startsWith('/feeds/') || req.method !== 'GET') {
    return reply.code(404).send({ error: 'Not found.', code: 'NOT_FOUND' });
  }
  const pathname = url.split('?')[0] || '';
  const shortSlug = /^\/([a-z0-9][a-z0-9-]{0,39})\/?$/.exec(pathname);
  if (shortSlug && findDisplayProfileBySlug(shortSlug[1]!)) {
    return reply.header('Cache-Control', 'no-cache').header('Content-Type', 'text/html; charset=utf-8').send(DISPLAY_SHELL_HTML);
  }
  if (hasWeb) {
    return reply.header('Cache-Control', 'no-cache').type('text/html; charset=utf-8').send(fs.readFileSync(path.join(WEB_DIST, 'index.html')));
  }
  return reply.code(404).send({ error: 'Frontend is not built yet. Run npm run build.', code: 'NOT_FOUND' });
});

try {
  await app.listen({ host: HOST, port: PORT });
  console.log(`[oppidum] listening on http://${HOST}:${PORT}`);
  startScheduler();
} catch (err) {
  console.error(err);
  process.exit(1);
}

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.once(sig, async () => {
    try {
      await app.close();
    } finally {
      process.exit(0);
    }
  });
}
