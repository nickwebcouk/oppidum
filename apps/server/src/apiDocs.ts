import type { FastifyInstance, FastifyReply } from 'fastify';
import fastifySwagger from '@fastify/swagger';
import fastifySwaggerUi from '@fastify/swagger-ui';
import { APP_URL } from './config.ts';
import { getSetting, qGet, setSetting } from './db.ts';
import { buildOpenApiDocument } from './openapi.ts';

const API_DOCS_SETTING = 'api_docs_enabled';

/** Active API keys that can actually authenticate (owner is an active adult; admin keys need an admin). */
export function activeApiKeyCount(): number {
  const now = new Date().toISOString();
  return Number(
    qGet<any>(
      `SELECT COUNT(*) AS c
       FROM api_keys k
       JOIN members m ON m.id = k.member_id
       WHERE k.revoked_at IS NULL
         AND (k.expires_at IS NULL OR k.expires_at > ?)
         AND m.deleted_at IS NULL
         AND m.active = 1
         AND m.kind = 'adult'
         AND (k.scope != 'admin' OR m.role = 'admin')`,
      now,
    )?.c || 0,
  );
}

export function isApiDocsEnabled(): boolean {
  return !!getSetting<boolean>(API_DOCS_SETTING, false) && activeApiKeyCount() > 0;
}

export interface ApiDocsStatus {
  enabled: boolean;
  active_api_keys: number;
  url: string;
  spec_url: string;
}

export function apiDocsStatus(): ApiDocsStatus {
  const active = activeApiKeyCount();
  const enabled = !!getSetting<boolean>(API_DOCS_SETTING, false) && active > 0;
  return {
    enabled,
    active_api_keys: active,
    url: `${APP_URL}/api/docs/`,
    spec_url: `${APP_URL}/api/docs/json`,
  };
}

export function setApiDocsEnabled(enabled: boolean): void {
  setSetting(API_DOCS_SETTING, enabled);
}

/**
 * If the last usable API key has gone, switch the docs off so that creating a
 * new key later doesn't silently re-expose them.
 */
export function disableApiDocsIfNoKeys(): void {
  if (activeApiKeyCount() === 0 && getSetting<boolean>(API_DOCS_SETTING, false)) {
    setSetting(API_DOCS_SETTING, false);
  }
}

function notFound(reply: FastifyReply) {
  return reply.code(404).send({ error: 'Not found.', code: 'NOT_FOUND' });
}

/**
 * Serve the Swagger UI and OpenAPI document at /api/docs while an admin has
 * enabled them and at least one active API key exists. Every docs route
 * (including static assets) is gated at request time, so turning the switch
 * off hides them immediately without a restart.
 */
export async function registerApiDocs(app: FastifyInstance): Promise<void> {
  await app.register(fastifySwagger, {
    mode: 'static',
    specification: { document: buildOpenApiDocument() as any },
  });

  await app.register(fastifySwaggerUi, {
    routePrefix: '/api/docs',
    uiConfig: {
      docExpansion: 'list',
      deepLinking: true,
      persistAuthorization: true,
      tryItOutEnabled: true,
      filter: true,
      displayRequestDuration: true,
      // BaseLayout keeps the admin's interactive Swagger docs in the light
      // theme (the standalone preset auto-switches to dark with the OS).
      layout: 'BaseLayout',
    },
    uiHooks: {
      onRequest: async (_req, reply) => {
        if (!isApiDocsEnabled()) return notFound(reply);
      },
    },
    theme: { title: 'Oppidum API docs' },
  });
}
