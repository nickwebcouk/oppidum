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
    theme: {
      title: 'Oppidum API docs',
      // When an admin opens the live docs while signed in to the app on this
      // browser, attach their device token to same-origin /api requests so
      // Try it out works on device endpoints (categories, labels, /api/me, …).
      js: [
        {
          filename: 'device-token.js',
          content: `(function () {
  function readToken() { try { return localStorage.getItem('oppidum_device_token'); } catch (e) { return null; } }
  function originOf(url) { try { return new URL(url, location.href); } catch (e) { return null; } }
  function withToken(headers, token) {
    var has = function (name) {
      if (!headers) return false;
      if (typeof Headers !== 'undefined' && headers instanceof Headers) return headers.has(name);
      if (Array.isArray(headers)) return headers.some(function (pair) { return String(pair[0]).toLowerCase() === name; });
      return Object.keys(headers).some(function (k) { return k.toLowerCase() === name; });
    };
    if (has('authorization') || has('x-api-key') || has('x-device-token')) return headers;
    if (typeof Headers !== 'undefined' && headers instanceof Headers) { headers.set('x-device-token', token); return headers; }
    if (Array.isArray(headers)) { headers.push(['x-device-token', token]); return headers; }
    var out = {};
    if (headers) for (var k in headers) out[k] = headers[k];
    out['x-device-token'] = token;
    return out;
  }
  if (typeof window.fetch === 'function') {
    var origFetch = window.fetch;
    window.fetch = function (input, init) {
      try {
        var token = readToken();
        var raw = typeof input === 'string' || input instanceof URL ? String(input) : (input && input.url);
        var u = raw ? originOf(raw) : null;
        if (token && u && u.origin === location.origin && /^\\/api\\//.test(u.pathname) && !/^\\/api\\/docs/.test(u.pathname)) {
          var opts = Object.assign({}, init || {});
          opts.headers = withToken(opts.headers, token);
          opts.credentials = opts.credentials || 'same-origin';
          return origFetch.call(this, input, opts);
        }
      } catch (e) {}
      return origFetch.apply(this, arguments);
    };
  }
  if (typeof XMLHttpRequest !== 'undefined') {
    var origOpen = XMLHttpRequest.prototype.open;
    var origSend = XMLHttpRequest.prototype.send;
    var origSet = XMLHttpRequest.prototype.setRequestHeader;
    XMLHttpRequest.prototype.open = function (method, url) { this.__oppidumUrl = url; this.__oppidumHeaders = {}; return origOpen.apply(this, arguments); };
    XMLHttpRequest.prototype.setRequestHeader = function (name, value) { this.__oppidumHeaders[String(name).toLowerCase()] = true; return origSet.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function () {
      try {
        var token = readToken();
        var u = this.__oppidumUrl ? originOf(this.__oppidumUrl) : null;
        var h = this.__oppidumHeaders || {};
        if (token && u && u.origin === location.origin && /^\\/api\\//.test(u.pathname) && !/^\\/api\\/docs/.test(u.pathname) && !h['authorization'] && !h['x-api-key'] && !h['x-device-token']) {
          origSet.call(this, 'x-device-token', token);
          this.withCredentials = true;
        }
      } catch (e) {}
      return origSend.apply(this, arguments);
    };
  }
})();`,
        },
      ],
    },
  });
}
