import { APP_URL, VERSION } from './config.ts';

type Schema = Record<string, any>;
type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });

const jsonBody = (schema: Schema, example?: unknown): Schema => ({
  required: true,
  content: {
    'application/json': {
      schema,
      ...(example !== undefined ? { example } : {}),
    },
  },
});

const pathParam = (name: string, description: string): Schema => ({
  name,
  in: 'path',
  required: true,
  description,
  schema: { type: 'string' },
});

const queryParam = (name: string, description: string, schema: Schema = { type: 'string' }): Schema => ({
  name,
  in: 'query',
  required: false,
  description,
  schema,
});

const jsonResponse = (description: string, schema?: Schema, example?: unknown): Schema => ({
  description,
  ...(schema || example !== undefined
    ? {
        content: {
          'application/json': {
            ...(schema ? { schema } : {}),
            ...(example !== undefined ? { example } : {}),
          },
        },
      }
    : {}),
});

const COMMON_ERRORS: Schema = {
  400: jsonResponse('Bad request — validation failed or a rule was broken', ref('Error'), {
    error: 'A task needs a title.',
    code: 'BAD_REQUEST',
  }),
  401: jsonResponse('Unauthenticated — missing, expired or invalid credentials', ref('Error'), {
    error: 'This API key is invalid or was revoked.',
    code: 'API_KEY_INVALID',
  }),
  403: jsonResponse('Forbidden — authenticated but not allowed', ref('Error'), {
    error: 'An admin API key is required for this action.',
    code: 'ADMIN_KEY_REQUIRED',
  }),
  404: jsonResponse('Not found — the item does not exist or is not visible to you', ref('Error'), {
    error: 'Task not found.',
    code: 'NOT_FOUND',
  }),
  409: jsonResponse('Conflict — an item already exists, changed elsewhere, or a limit was reached', ref('Error'), {
    error: 'That item already exists.',
    code: 'ID_IN_USE',
  }),
  422: jsonResponse('Validation failed — one or more fields need attention', ref('Error'), {
    error: 'Some fields need attention.',
    code: 'VALIDATION_FAILED',
    issues: [{ path: 'name', message: 'Too small: expected string to have >=1 characters' }],
  }),
  429: jsonResponse('Rate limited — wait and retry', ref('Error'), {
    error: 'Too many attempts. Please wait a few minutes and try again.',
    code: 'RATE_LIMITED',
  }),
};

/**
 * Hand-written OpenAPI contract for Oppidum's HTTP API.
 *
 * The Fastify routes validate with Zod rather than JSON Schema, so this
 * document is curated to describe the public/sync API and the admin API in a
 * way API developers can read and try from Swagger UI.
 */
export function buildOpenApiDocument(opts: { publicDocs?: boolean } = {}): Schema {
  const paths: Record<string, Schema> = {};

  function add(
    method: Method,
    routePath: string,
    tag: string,
    summary: string,
    opts: {
      description?: string;
      parameters?: Schema[];
      body?: Schema;
      response?: Schema;
      security?: Schema[];
      operationId?: string;
      responses?: Schema;
    } = {},
  ): void {
    const operation: Schema = {
      tags: [tag],
      summary,
      ...(opts.operationId ? { operationId: opts.operationId } : {}),
      ...(opts.description ? { description: opts.description } : {}),
      ...(opts.security !== undefined ? { security: opts.security } : {}),
      ...(opts.parameters?.length ? { parameters: opts.parameters } : {}),
      ...(opts.body ? { requestBody: opts.body } : {}),
      responses: {
        200: opts.response || jsonResponse('OK'),
        ...(opts.responses || {}),
        ...COMMON_ERRORS,
      },
    };
    paths[routePath] ||= {};
    paths[routePath][method] = operation;
  }

  const publicAccess: Schema[] = [];

  const schemas: Record<string, Schema> = {
    Error: {
      type: 'object',
      properties: {
        error: { type: 'string', description: 'Human-readable error message' },
        code: { type: 'string', description: 'Stable machine-readable error code' },
        issues: { type: 'array', items: { type: 'object' } },
      },
      required: ['error'],
    },
    SyncOp: {
      type: 'object',
      required: ['op_id', 'entity', 'action', 'entity_id'],
      properties: {
        op_id: { type: 'string', description: 'Unique client-generated operation id' },
        entity: {
          type: 'string',
          enum: ['task', 'comment', 'list', 'list_item', 'category', 'label', 'event', 'rsvp'],
        },
        action: { type: 'string', enum: ['create', 'update', 'delete'] },
        entity_id: { type: 'string', description: 'Id of the item being created/updated/deleted' },
        data: { type: 'object', additionalProperties: true, description: 'Entity fields (see endpoint description)' },
        base_version: { type: 'integer', nullable: true, description: 'Optimistic-concurrency version for updates' },
        created_at: { type: 'string', format: 'date-time' },
      },
      example: {
        op_id: 'op-0001',
        entity: 'task',
        action: 'create',
        entity_id: 'tsk_example_0001',
        data: {
          title: 'Put the bins out',
          status_id: 'status_id_here',
          priority: 'medium',
          due_at: '2026-12-24T18:00:00.000Z',
          all_day: false,
          assignees: ['member_id_here'],
          labels: [],
        },
      },
    },
    SyncPushRequest: {
      type: 'object',
      required: ['ops'],
      properties: {
        ops: { type: 'array', maxItems: 500, items: ref('SyncOp') },
      },
    },
    SyncOpResult: {
      type: 'object',
      properties: {
        op_id: { type: 'string' },
        ok: { type: 'boolean' },
        code: { type: 'string' },
        error: { type: 'string' },
        entity: {
          type: 'object',
          properties: { entity: { type: 'string' }, record: { type: 'object', additionalProperties: true } },
        },
      },
    },
    SyncPushResponse: {
      type: 'object',
      properties: {
        results: { type: 'array', items: ref('SyncOpResult') },
        cursor: { type: 'integer', description: 'New change cursor to pass to the next pull' },
        server_time: { type: 'string', format: 'date-time' },
      },
    },
    SyncPullResponse: {
      type: 'object',
      properties: {
        cursor: { type: 'integer', description: 'Latest change sequence cursor' },
        server_time: { type: 'string', format: 'date-time' },
        entities: {
          type: 'object',
          description: 'Changed entities grouped by plural name (members, statuses, labels, categories, tasks, comments, attachments, lists, list_items, calendars, events, rsvps). Only what the caller may see is included.',
          additionalProperties: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
        removed: {
          type: 'array',
          description: 'Entities deleted or no longer visible to the caller; drop any local copies.',
          items: { type: 'object', properties: { entity: { type: 'string' }, id: { type: 'string' } } },
        },
      },
    },
    ApiKey: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        member_id: { type: 'string' },
        name: { type: 'string' },
        scope: { type: 'string', enum: ['user', 'admin'] },
        token_prefix: { type: 'string', description: 'First 12 characters of the key (safe to display)' },
        created_at: { type: 'string', format: 'date-time' },
        last_used_at: { type: 'string', format: 'date-time', nullable: true },
        expires_at: { type: 'string', format: 'date-time', nullable: true },
        revoked_at: { type: 'string', format: 'date-time', nullable: true },
      },
    },
    Member: {
      type: 'object',
      additionalProperties: true,
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        slug: { type: 'string' },
        kind: { type: 'string', enum: ['adult', 'child'] },
        role: { type: 'string', enum: ['admin', 'member'] },
        emoji: { type: 'string' },
        color: { type: 'string' },
        active: { type: 'boolean' },
      },
    },
    Task: {
      type: 'object',
      additionalProperties: true,
      properties: {
        id: { type: 'string' },
        title: { type: 'string' },
        notes: { type: 'string' },
        status_id: { type: 'string' },
        category_id: { type: 'string', nullable: true },
        priority: { type: 'string', enum: ['none', 'low', 'medium', 'high', 'urgent'] },
        assignees: { type: 'array', items: { type: 'string' } },
        labels: { type: 'array', items: { type: 'string' } },
        owner_id: { type: 'string', nullable: true },
        visibility: { type: 'string', enum: ['all', 'selected'] },
        visible_member_ids: { type: 'array', items: { type: 'string' } },
        due_at: { type: 'string', format: 'date-time', nullable: true },
        all_day: { type: 'boolean' },
        recurrence_rule: { type: 'string', nullable: true },
        archived: { type: 'boolean' },
        version: { type: 'integer' },
        updated_at: { type: 'string', format: 'date-time' },
      },
    },
    Event: {
      type: 'object',
      additionalProperties: true,
      properties: {
        id: { type: 'string' },
        calendar_id: { type: 'string' },
        title: { type: 'string' },
        description: { type: 'string' },
        location: { type: 'string' },
        start_at: { type: 'string', format: 'date-time' },
        end_at: { type: 'string', format: 'date-time' },
        all_day: { type: 'boolean' },
        rrule: { type: 'string', nullable: true },
        reminder_minutes: { type: 'integer', nullable: true },
        owner_id: { type: 'string', nullable: true },
        visibility: { type: 'string', enum: ['all', 'selected'] },
        visible_member_ids: { type: 'array', items: { type: 'string' } },
        tags: { type: 'array', items: { type: 'string' } },
        version: { type: 'integer' },
      },
    },
    List: {
      type: 'object',
      additionalProperties: true,
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        icon: { type: 'string' },
        color: { type: 'string' },
        sort: { type: 'number' },
      },
    },
    ListItem: {
      type: 'object',
      additionalProperties: true,
      properties: {
        id: { type: 'string' },
        list_id: { type: 'string' },
        text: { type: 'string' },
        qty: { type: 'string' },
        note: { type: 'string' },
        category_id: { type: 'string', nullable: true },
        checked: { type: 'boolean' },
        promoted_task_id: { type: 'string', nullable: true },
      },
    },
    Category: {
      type: 'object',
      additionalProperties: true,
      properties: { id: { type: 'string' }, name: { type: 'string' }, icon: { type: 'string' }, color: { type: 'string' } },
    },
    Label: {
      type: 'object',
      additionalProperties: true,
      properties: { id: { type: 'string' }, name: { type: 'string' }, color: { type: 'string' } },
    },
    Status: {
      type: 'object',
      additionalProperties: true,
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        color: { type: 'string' },
        category: { type: 'string', enum: ['open', 'in_progress', 'blocked', 'done'] },
      },
    },
    Display: {
      type: 'object',
      additionalProperties: true,
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        slug: { type: 'string' },
        view_member_id: { type: 'string', nullable: true },
        board_name: { type: 'string' },
      },
    },
  };

  // -------------------------------------------------------------------------
  // General & authentication
  // -------------------------------------------------------------------------

  add('get', '/api/version', 'General', 'Deployed version', {
    description: 'Returns the deployed commit, branch and build time. Public.',
    security: publicAccess,
    response: jsonResponse('Version info', {
      type: 'object',
      properties: { commit: { type: 'string' }, branch: { type: 'string' }, builtAt: { type: 'string' } },
    }),
  });

  add('get', '/api/bootstrap', 'General', 'Authenticated bootstrap information', {
    description: 'Household name/time zone, version, demo flags, Web Push public key and external-sharing flag. Requires a signed-in device, an API key or an admin console session. First-run setup happens in the web interface; there is no setup API endpoint.',
  });

  add('post', '/api/auth/register', 'Auth', 'Register with an invite code', {
    description: 'Creates an adult member account and signs in on a new device. Public, but requires a valid invite code.',
    security: publicAccess,
    body: jsonBody(
      {
        type: 'object',
        required: ['code', 'name', 'email', 'password'],
        properties: {
          code: { type: 'string' },
          name: { type: 'string' },
          email: { type: 'string', format: 'email' },
          password: { type: 'string', minLength: 10 },
          deviceName: { type: 'string' },
          platform: { type: 'string' },
        },
      },
    ),
    response: jsonResponse('Session token and device info', {
      type: 'object',
      properties: { token: { type: 'string' }, device: { type: 'object' }, member: ref('Member') },
    }),
  });

  add('post', '/api/auth/login', 'Auth', 'Sign in on a device', {
    description: 'Email + password login. If authenticator 2FA is enabled, returns `{ mfa_required: true, mfaToken }`; complete with `/api/auth/login/totp`.',
    security: publicAccess,
    body: jsonBody(
      {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string', format: 'email' },
          password: { type: 'string' },
          deviceName: { type: 'string', example: 'Kitchen tablet' },
          platform: { type: 'string' },
        },
      },
    ),
  });

  add('post', '/api/auth/login/totp', 'Auth', 'Complete a 2FA sign-in', {
    security: publicAccess,
    body: jsonBody({
      type: 'object',
      required: ['mfaToken', 'code'],
      properties: { mfaToken: { type: 'string' }, code: { type: 'string', description: '6-digit code or recovery code' } },
    }),
  });

  add('post', '/api/auth/logout', 'Auth', 'Sign out this device', {
    description: 'Revokes the signed-in device session.',
  });

  // -------------------------------------------------------------------------
  // Me, profile & taxonomy
  // -------------------------------------------------------------------------

  add('get', '/api/me', 'Me', 'Current member, household and device', {
    description: 'Returns only the caller’s own device, member record, email, household context and effective settings. Other members are not included — use GET /api/members.',
  });

  add('get', '/api/members', 'Me', 'List household members', {
    description: 'Returns the shared household member directory (adults and child profiles) using public member fields only — never emails, passwords, 2FA secrets or personal locations.',
    response: jsonResponse('Members', { type: 'object', properties: { members: { type: 'array', items: ref('Member') } } }),
  });

  add('put', '/api/me/profile', 'Me', 'Update avatar emoji or colour', {
    body: jsonBody({
      type: 'object',
      properties: { emoji: { type: 'string', description: 'One emoji or character' }, color: { type: 'string', example: '#234A78' } },
    }),
  });

  add('put', '/api/me/colour-theme', 'Me', 'Update colour theme', {
    body: jsonBody({
      type: 'object',
      required: ['colour_theme'],
      properties: { colour_theme: { type: 'string', enum: ['sunny', 'coast', 'harbour', 'garden', 'berry', 'ember'] } },
    }),
  });

  add('put', '/api/me/weatherlocation', 'Me', 'Set personal weather location', {
    description: 'Geocodes a town/city and stores it as the caller’s personal weather location (overrides the household default for weather and Big Screen day/night).',
    body: jsonBody({ type: 'object', required: ['query'], properties: { query: { type: 'string', example: 'Bristol' } } }),
  });

  add('delete', '/api/me/weatherlocation', 'Me', 'Clear personal weather location');

  add('post', '/api/me/password', 'Me', 'Change password', {
    description: 'Requires the signed-in device session and the current password. Existing API keys keep working.',
    body: jsonBody({
      type: 'object',
      required: ['current', 'new'],
      properties: { current: { type: 'string' }, new: { type: 'string', minLength: 10 } },
    }),
  });

  add('get', '/api/me/security', 'Me', 'Passkey and 2FA status', { description: 'Lists passkeys and how many recovery codes remain.' });

  add('get', '/api/me/api-keys', 'API keys', 'List your API keys', {
    description: 'Returns metadata for your keys (never the secret). Requires a signed-in device session, not an API key.',
    response: jsonResponse('Keys', { type: 'object', properties: { keys: { type: 'array', items: ref('ApiKey') } } }),
  });

  add('post', '/api/me/api-keys', 'API keys', 'Create an API key', {
    description: 'Creates a key and returns the secret once. Admins may create `admin`-scope keys; other members get `user` keys. Requires a signed-in device session.',
    body: jsonBody(
      {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string', maxLength: 80 },
          scope: { type: 'string', enum: ['user', 'admin'], default: 'user' },
          expires_in_days: { type: 'integer', minimum: 1, maximum: 3650, nullable: true },
        },
      },
      { name: 'Home Assistant', scope: 'user' },
    ),
    response: jsonResponse('New key — copy the token now', {
      type: 'object',
      properties: { api_key: ref('ApiKey'), token: { type: 'string', example: 'opp_…' } },
    }),
  });

  add('delete', '/api/me/api-keys/{id}', 'API keys', 'Revoke one of your API keys', {
    parameters: [pathParam('id', 'API key id')],
  });

  add('get', '/api/weather', 'Me', 'Current weather for your location', {
    description: 'Uses the member’s personal location or the household weather location. Cached by the server.',
  });

  add('get', '/api/categories', 'Taxonomy', 'List categories', {
    description: 'No query parameters. Requires a signed-in device token (`x-device-token`) or an API key.',
    response: jsonResponse('Categories', { type: 'object', properties: { categories: { type: 'array', items: ref('Category') } } }),
  });

  add('post', '/api/categories', 'Taxonomy', 'Create a category', {
    body: jsonBody(
      { type: 'object', required: ['name'], properties: { name: { type: 'string' }, color: { type: 'string' }, icon: { type: 'string' } } },
      { name: 'Kitchen', icon: '🍳', color: '#0E8F8B' },
    ),
    response: jsonResponse('Created category', { type: 'object', properties: { category: ref('Category') } }),
  });

  add('get', '/api/labels', 'Taxonomy', 'List labels', {
    description: 'No query parameters. Requires a signed-in device token (`x-device-token`) or an API key.',
    response: jsonResponse('Labels', { type: 'object', properties: { labels: { type: 'array', items: ref('Label') } } }),
  });

  add('post', '/api/labels', 'Taxonomy', 'Create a label', {
    body: jsonBody(
      { type: 'object', required: ['name'], properties: { name: { type: 'string' }, color: { type: 'string' } } },
      { name: 'urgent', color: '#E5523A' },
    ),
    response: jsonResponse('Created label', { type: 'object', properties: { label: ref('Label') } }),
  });

  // -------------------------------------------------------------------------
  // Sync & real-time
  // -------------------------------------------------------------------------

  add(
    'get',
    '/api/sync/pull',
    'Sync',
    'Pull changes since a cursor',
    {
      description:
        'Returns entities changed after `since` that the caller is allowed to see, plus `removed` ids to drop locally. Start with `since=0` for a full snapshot. Use the returned `cursor` on the next call. Works with a user API key, an admin API key or a device session.',
      parameters: [queryParam('since', 'Last cursor you received (integer, default 0)', { type: 'integer', default: 0 })],
      response: jsonResponse('Changes since the cursor', ref('SyncPullResponse')),
    },
  );

  add('post', '/api/sync/push', 'Sync', 'Apply a batch of create/update/delete operations', {
    description:
      'Apply up to 500 operations in order. Each op carries an `entity`, `action`, `entity_id` and `data`. Returns one result per op; a failed op does not stop later ops. Supported entities: `task`, `comment`, `list`, `list_item`, `category`, `label`, `event`, `rsvp`.\n\n' +
      'Common `data` fields:\n' +
      '- **task**: title, notes, status_id, category_id, priority, assignees[], labels[], owner_id, visibility, visible_member_ids[], due_at, all_day, start_at, recurrence_rule, reminder_minutes, export_calendar_id, archived.\n' +
      '- **list**: name, color, icon, sort. **list_item**: list_id, text, qty, note, category_id, checked, sort.\n' +
      '- **event**: calendar_id, title, description, location, start_at, end_at, all_day, rrule, reminder_minutes, owner_id, visibility, visible_member_ids[], tags[] (creator defaults to the key owner).\n' +
      '- **rsvp**: event_id, response (yes/maybe/no), message.\n' +
      '- **comment**: task_id, body. **category**: name, color, icon. **label**: name, color.\n\n' +
      'Updates accept `base_version` to detect conflicts; a conflict returns `code: "VERSION_CONFLICT"` with the newer record. Deleting an op entity is a soft delete. Each op should use a fresh client-generated `op_id`.',
    body: jsonBody(ref('SyncPushRequest'), {
      ops: [
        {
          op_id: 'op-1',
          entity: 'list_item',
          action: 'create',
          entity_id: 'li_example_1',
          data: { list_id: 'list_id_here', text: 'Sellotape', qty: '1', checked: false },
        },
      ],
    }),
    response: jsonResponse('Per-operation results', ref('SyncPushResponse')),
  });

  add('post', '/api/events/ticket', 'Sync', 'Exchange a device session for a short-lived SSE ticket', {
    description: 'The browser uses a one-time ticket (valid 60 seconds) with `/api/events?ticket=…` because EventSource cannot set headers. Requires a device session.',
  });

  add('get', '/api/events', 'Sync', 'Live change stream (Server-Sent Events)', {
    description: 'Opens a `text/event-stream` that emits change notifications after data changes. Authenticate with a one-time `ticket` from `/api/events/ticket` or a device session header. API keys are not accepted for this endpoint.',
    parameters: [queryParam('ticket', 'One-time ticket from /api/events/ticket')],
    response: {
      description: 'Server-Sent Events stream',
      content: {
        'text/event-stream': {
          schema: { type: 'string' },
          example: 'event: hello\ndata: {"cursor":42}\n\nevent: change\ndata: {"cursor":43}\n\n',
        },
      },
    },
  });

  add('get', '/api/notifications', 'Notifications', 'List notifications and unread count', {
    parameters: [queryParam('limit', 'Max items (1–100, default 50)', { type: 'integer', default: 50 })],
  });

  add('post', '/api/notifications/{id}/read', 'Notifications', 'Mark one notification read', {
    parameters: [pathParam('id', 'Notification id')],
  });

  add('post', '/api/notifications/read-all', 'Notifications', 'Mark all notifications read');

  add('post', '/api/push/subscribe', 'Notifications', 'Subscribe this device to Web Push', {
    body: jsonBody({
      type: 'object',
      required: ['endpoint', 'keys'],
      properties: {
        endpoint: { type: 'string', format: 'uri' },
        keys: { type: 'object', required: ['p256dh', 'auth'], properties: { p256dh: { type: 'string' }, auth: { type: 'string' } } },
      },
    }),
  });

  add('post', '/api/push/unsubscribe', 'Notifications', 'Unsubscribe this device from Web Push', {
    body: jsonBody({ type: 'object', required: ['endpoint'], properties: { endpoint: { type: 'string', format: 'uri' } } }),
  });

  // -------------------------------------------------------------------------
  // Attachments, sharing, public endpoints
  // -------------------------------------------------------------------------

  add('post', '/api/attachments', 'Attachments', 'Upload a file attached to a task', {
    description:
      'Send the file as the request body with `Content-Type: application/octet-stream` and headers `x-task-id`, `x-filename`, optional `x-comment-id`, `x-mime` and `x-size`. Returns the attachment record.',
    parameters: [
      { name: 'x-task-id', in: 'header', required: true, schema: { type: 'string' } },
      { name: 'x-filename', in: 'header', required: false, schema: { type: 'string' } },
    ],
    body: {
      required: true,
      content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } },
    },
  });

  add('get', '/api/attachments/{id}', 'Attachments', 'Download an attachment', {
    description: 'Returns the raw file with a sandbox CSP and Content-Disposition: attachment. Safe raster images keep their image/jpeg, image/png, image/gif or image/webp type; everything else is sent as application/octet-stream.',
    parameters: [pathParam('id', 'Attachment id')],
    response: {
      description: 'The attachment file (binary body — this example is a JPEG image)',
      content: {
        'image/jpeg': { schema: { type: 'string', format: 'binary' }, example: '(binary JPEG bytes for boiler.jpg)' },
        'application/octet-stream': { schema: { type: 'string', format: 'binary' }, example: '(binary attachment bytes)' },
      },
    },
  });

  add('get', '/api/events/{id}/share-links', 'Sharing', 'List share links for an event', {
    parameters: [pathParam('id', 'Event id')],
  });

  add('post', '/api/events/{id}/share-links', 'Sharing', 'Create a share link for an event', {
    description: 'Only works when external sharing is enabled in Admin → Sharing. The link URL is returned once.',
    parameters: [pathParam('id', 'Event id')],
    body: jsonBody({ type: 'object', properties: { expires_in_days: { type: 'integer', minimum: 0, maximum: 365, nullable: true, default: 30 } } }, { expires_in_days: 30 }),
  });

  add('delete', '/api/share-links/{id}', 'Sharing', 'Revoke a share link', {
    parameters: [pathParam('id', 'Share link id')],
  });

  add('get', '/api/public/share/{token}', 'Sharing', 'Public event invitation', {
    description: 'Public read-only view of one shared event. Pass `x-rsvp-edit-token` to see your own earlier reply. Does not expose other guests.',
    security: publicAccess,
    parameters: [pathParam('token', 'Secret share token'), { name: 'x-rsvp-edit-token', in: 'header', required: false, schema: { type: 'string' } }],
  });

  add('get', '/api/public/share/{token}/ics', 'Sharing', 'Download a shared event as ICS', {
    security: publicAccess,
    parameters: [pathParam('token', 'Secret share token')],
    response: {
      description: 'iCalendar file',
      content: {
        'text/calendar': {
          schema: { type: 'string' },
          example: 'BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Oppidum//Family Hub//EN\nCALSCALE:GREGORIAN\nBEGIN:VEVENT\nUID:oppidum-evt-swim@oppidum\nDTSTART:20261224T170000Z\nDTEND:20261224T180000Z\nSUMMARY:Swimming club\nDESCRIPTION:Bring kit.\nLOCATION:Leisure centre\nEND:VEVENT\nEND:VCALENDAR\n',
        },
      },
    },
  });

  add('post', '/api/public/share/{token}/rsvp', 'Sharing', 'RSVP to a shared event as a guest', {
    security: publicAccess,
    parameters: [pathParam('token', 'Secret share token')],
    body: jsonBody(
      {
        type: 'object',
        required: ['name', 'response'],
        properties: {
          name: { type: 'string' },
          response: { type: 'string', enum: ['yes', 'maybe', 'no'] },
          message: { type: 'string' },
          edit_token: { type: 'string', description: 'Present when updating an existing reply' },
        },
      },
      { name: 'Sam', response: 'yes', message: 'Coming with pie' },
    ),
  });

  add('get', '/feeds/{token}', 'Sharing', 'Secret read-only calendar feed (ICS)', {
    description: 'Created in Admin → Calendars → ICS feeds. Returns only events visible to the chosen member. The URL token is the secret.',
    security: publicAccess,
    parameters: [pathParam('token', 'Feed token')],
    response: {
      description: 'iCalendar feed',
      content: {
        'text/calendar': {
          schema: { type: 'string' },
          example: 'BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Oppidum//Family Hub//EN\nCALSCALE:GREGORIAN\nBEGIN:VEVENT\nUID:oppidum-evt-swim@oppidum\nDTSTART:20261224T170000Z\nDTEND:20261224T180000Z\nSUMMARY:Swimming club\nDESCRIPTION:Bring kit.\nLOCATION:Leisure centre\nEND:VEVENT\nEND:VCALENDAR\n',
        },
      },
    },
  });

  // -------------------------------------------------------------------------
  // Admin console / admin API
  // -------------------------------------------------------------------------

  const adminDescription =
    'Admin only. Authenticate with an admin-scope API key (`Authorization: Bearer opp_…` or `X-API-Key`) or an admin console session cookie (mutating cookie calls also need `x-csrf-token`).';

  add('post', '/api/admin/login', 'Admin', 'Sign in to the admin console', {
    description: 'Creates an admin session cookie and returns a CSRF token. If 2FA is enabled, complete with `/api/admin/login/totp`.',
    security: publicAccess,
    body: jsonBody({ type: 'object', required: ['email', 'password'], properties: { email: { type: 'string' }, password: { type: 'string' } } }),
  });

  add('post', '/api/admin/login/totp', 'Admin', 'Complete admin 2FA sign-in', {
    security: publicAccess,
    body: jsonBody({
      type: 'object',
      required: ['mfaToken', 'code'],
      properties: { mfaToken: { type: 'string' }, code: { type: 'string' } },
    }),
  });

  add('post', '/api/admin/logout', 'Admin', 'Sign out of the admin console', { description: adminDescription });

  add('get', '/api/admin/session', 'Admin', 'Current admin console session', { security: publicAccess });

  add('get', '/api/admin/overview', 'Admin', 'Household overview and counts', { description: adminDescription });

  add('get', '/api/admin/members', 'Admin', 'List members', { description: adminDescription });

  add('post', '/api/admin/members', 'Admin', 'Add a member or child profile', {
    description: adminDescription,
    body: jsonBody({
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string' },
        slug: { type: 'string' },
        kind: { type: 'string', enum: ['adult', 'child'], default: 'adult' },
        role: { type: 'string', enum: ['admin', 'member'], default: 'member' },
        email: { type: 'string', format: 'email' },
        password: { type: 'string', minLength: 10 },
        color: { type: 'string' },
        emoji: { type: 'string' },
      },
    }),
  });

  add('patch', '/api/admin/members/{id}', 'Admin', 'Update a member', {
    description: adminDescription,
    parameters: [pathParam('id', 'Member id')],
    body: jsonBody({ type: 'object', additionalProperties: true }),
  });

  add('delete', '/api/admin/members/{id}', 'Admin', 'Remove a member', {
    description: adminDescription,
    parameters: [pathParam('id', 'Member id')],
  });

  add('post', '/api/admin/members/{id}/reset-security', 'Admin', 'Reset a member’s 2FA and passkeys', {
    description: adminDescription,
    parameters: [pathParam('id', 'Member id')],
  });

  add('post', '/api/admin/me/password', 'Admin', 'Change the signed-in admin password', {
    description: adminDescription,
    body: jsonBody({ type: 'object', required: ['current', 'new'], properties: { current: { type: 'string' }, new: { type: 'string', minLength: 10 } } }),
  });

  add('get', '/api/admin/invites', 'Admin', 'List invites', { description: adminDescription });

  add('post', '/api/admin/invites', 'Admin', 'Create an invite code', {
    description: adminDescription,
    body: jsonBody(
      {
        type: 'object',
        properties: {
          label: { type: 'string', maxLength: 80 },
          max_uses: { type: 'integer', minimum: 1, maximum: 100, default: 1 },
          expires_in_days: { type: 'integer', minimum: 1, maximum: 365, nullable: true, default: 7 },
        },
      },
      { label: 'For Sam', max_uses: 1, expires_in_days: 7 },
    ),
  });

  add('post', '/api/admin/invites/{id}/revoke', 'Admin', 'Revoke an invite', {
    description: adminDescription,
    parameters: [pathParam('id', 'Invite id')],
  });

  add('get', '/api/admin/devices', 'Admin', 'List signed-in devices', { description: adminDescription });

  add('post', '/api/admin/devices/{id}/revoke', 'Admin', 'Revoke a signed-in device', {
    description: adminDescription,
    parameters: [pathParam('id', 'Device id')],
  });

  add('patch', '/api/admin/devices/{id}', 'Admin', 'Rename a signed-in device', {
    description: adminDescription,
    parameters: [pathParam('id', 'Device id')],
    body: jsonBody({ type: 'object', required: ['name'], properties: { name: { type: 'string' } } }),
  });

  add('get', '/api/admin/api-keys', 'Admin', 'List all API keys', { description: adminDescription });

  add('post', '/api/admin/api-keys/{id}/revoke', 'Admin', 'Revoke any API key', {
    description: adminDescription,
    parameters: [pathParam('id', 'API key id')],
  });

  add('get', '/api/admin/api-docs', 'Admin', 'Check Swagger API docs availability', {
    description:
      adminDescription +
      '\n\nAPI docs are an opt-in developer aid: they can only be enabled while at least one active API key exists, and are turned off automatically if the last active key is revoked. When enabled they are readable without signing in; calling data endpoints still requires a valid API key.',
  });

  add('put', '/api/admin/api-docs', 'Admin', 'Turn Swagger API docs on or off', {
    description: adminDescription + '\n\nEnabling fails with `API_KEY_REQUIRED` (409) when there are no active API keys.',
    body: jsonBody({ type: 'object', required: ['enabled'], properties: { enabled: { type: 'boolean' } } }, { enabled: true }),
  });

  add('get', '/api/admin/statuses', 'Admin', 'List task statuses', { description: adminDescription });

  add('post', '/api/admin/statuses', 'Admin', 'Add a task status', {
    description: adminDescription,
    body: jsonBody({
      type: 'object',
      required: ['name', 'color', 'category'],
      properties: {
        name: { type: 'string', maxLength: 40 },
        color: { type: 'string', example: '#0E8F8B' },
        category: { type: 'string', enum: ['open', 'in_progress', 'blocked', 'done'] },
      },
    }),
  });

  add('patch', '/api/admin/statuses/{id}', 'Admin', 'Update a task status', {
    description: adminDescription,
    parameters: [pathParam('id', 'Status id')],
    body: jsonBody({ type: 'object', additionalProperties: true }),
  });

  add('delete', '/api/admin/statuses/{id}', 'Admin', 'Delete a task status', {
    description: adminDescription + ' Tasks in the deleted status are moved to another status.',
    parameters: [pathParam('id', 'Status id')],
  });

  add('get', '/api/admin/labels', 'Admin', 'List labels', { description: adminDescription });

  add('post', '/api/admin/labels', 'Admin', 'Add a label', {
    description: adminDescription,
    body: jsonBody({ type: 'object', required: ['name', 'color'], properties: { name: { type: 'string' }, color: { type: 'string' } } }),
  });

  add('patch', '/api/admin/labels/{id}', 'Admin', 'Update a label', {
    description: adminDescription,
    parameters: [pathParam('id', 'Label id')],
    body: jsonBody({ type: 'object', properties: { name: { type: 'string' }, color: { type: 'string' } } }),
  });

  add('post', '/api/admin/labels/{id}/merge', 'Admin', 'Merge a label into another', {
    description: adminDescription,
    parameters: [pathParam('id', 'Source label id')],
    body: jsonBody({ type: 'object', required: ['target_id'], properties: { target_id: { type: 'string' } } }),
  });

  add('delete', '/api/admin/labels/{id}', 'Admin', 'Delete a label', {
    description: adminDescription,
    parameters: [pathParam('id', 'Label id')],
  });

  add('get', '/api/admin/categories', 'Admin', 'List categories', { description: adminDescription });

  add('post', '/api/admin/categories', 'Admin', 'Add a category', {
    description: adminDescription,
    body: jsonBody({ type: 'object', required: ['name'], properties: { name: { type: 'string' }, icon: { type: 'string' }, color: { type: 'string' } } }),
  });

  add('patch', '/api/admin/categories/{id}', 'Admin', 'Update a category', {
    description: adminDescription,
    parameters: [pathParam('id', 'Category id')],
    body: jsonBody({ type: 'object', properties: { name: { type: 'string' }, icon: { type: 'string' }, color: { type: 'string' }, sort: { type: 'number' } } }),
  });

  add('post', '/api/admin/categories/{id}/merge', 'Admin', 'Merge a category into another', {
    description: adminDescription,
    parameters: [pathParam('id', 'Source category id')],
    body: jsonBody({ type: 'object', required: ['target_id'], properties: { target_id: { type: 'string' } } }),
  });

  add('delete', '/api/admin/categories/{id}', 'Admin', 'Delete a category', {
    description: adminDescription,
    parameters: [pathParam('id', 'Category id')],
  });

  add('get', '/api/admin/calendars', 'Admin', 'List calendars and default', { description: adminDescription });

  add('post', '/api/admin/calendars', 'Admin', 'Add a native calendar', {
    description: adminDescription,
    body: jsonBody({ type: 'object', required: ['name'], properties: { name: { type: 'string' }, color: { type: 'string' }, make_default: { type: 'boolean' } } }),
  });

  add('patch', '/api/admin/calendars/{id}', 'Admin', 'Update or set default native calendar', {
    description: adminDescription,
    parameters: [pathParam('id', 'Calendar id')],
    body: jsonBody({ type: 'object', additionalProperties: true }),
  });

  add('delete', '/api/admin/calendars/{id}', 'Admin', 'Delete a native calendar and its events', {
    description: adminDescription,
    parameters: [pathParam('id', 'Calendar id')],
  });

  add('post', '/api/admin/calendars/{id}/sync', 'Admin', 'Trigger a sync for a linked calendar', {
    description: adminDescription,
    parameters: [pathParam('id', 'Calendar id')],
  });

  add('post', '/api/admin/calendars/{id}/merge-native', 'Admin', 'Make a linked calendar primary and move native events into it', {
    description: adminDescription,
    parameters: [pathParam('id', 'Calendar id')],
  });

  add('post', '/api/admin/calendars/{id}/move-to-native', 'Admin', 'Move linked events into a native calendar and disconnect', {
    description: adminDescription,
    parameters: [pathParam('id', 'Linked calendar id')],
    body: jsonBody({ type: 'object', required: ['calendar_id'], properties: { calendar_id: { type: 'string' } } }),
  });

  add('get', '/api/admin/caldav', 'Admin', 'List CalDAV/OAuth connections', { description: adminDescription });

  add('post', '/api/admin/caldav', 'Admin', 'Connect a CalDAV calendar', {
    description: adminDescription,
    body: jsonBody({
      type: 'object',
      required: ['name', 'url', 'username', 'password'],
      properties: {
        name: { type: 'string' },
        calendar_name: { type: 'string' },
        color: { type: 'string' },
        url: { type: 'string', format: 'uri' },
        username: { type: 'string' },
        password: { type: 'string' },
        make_primary: { type: 'boolean' },
      },
    }),
  });

  add('patch', '/api/admin/caldav/{id}', 'Admin', 'Update a calendar connection', {
    description: adminDescription,
    parameters: [pathParam('id', 'Connection id')],
    body: jsonBody({ type: 'object', additionalProperties: true }),
  });

  add('post', '/api/admin/caldav/{id}/sync', 'Admin', 'Sync a calendar connection now', {
    description: adminDescription,
    parameters: [pathParam('id', 'Connection id')],
  });

  add('delete', '/api/admin/caldav/{id}', 'Admin', 'Remove a calendar connection', {
    description: adminDescription,
    parameters: [pathParam('id', 'Connection id')],
  });

  add('delete', '/api/admin/linked-calendars/{id}', 'Admin', 'Remove one linked calendar', {
    description: adminDescription,
    parameters: [pathParam('id', 'Linked calendar id')],
  });

  add('get', '/api/admin/calendar-oauth', 'Admin', 'Google/Microsoft OAuth provider configuration', { description: adminDescription });

  add('put', '/api/admin/calendar-oauth/{provider}', 'Admin', 'Save OAuth app credentials', {
    description: adminDescription,
    parameters: [pathParam('provider', 'google or microsoft')],
    body: jsonBody({
      type: 'object',
      required: ['client_id'],
      properties: { client_id: { type: 'string' }, client_secret: { type: 'string' }, tenant: { type: 'string' } },
    }),
  });

  add('post', '/api/admin/calendar-oauth/{provider}/start', 'Admin', 'Start OAuth account connection', {
    description: adminDescription + ' Returns a provider authorization URL to redirect to.',
    parameters: [pathParam('provider', 'google or microsoft')],
  });

  add('get', '/api/admin/calendar-oauth/connections/{id}/calendars', 'Admin', 'List remote calendars for an OAuth connection', {
    description: adminDescription,
    parameters: [pathParam('id', 'Connection id')],
  });

  add('post', '/api/admin/calendar-oauth/connections/{id}/link', 'Admin', 'Link remote calendars from an OAuth connection', {
    description: adminDescription,
    parameters: [pathParam('id', 'Connection id')],
    body: jsonBody({ type: 'object', properties: { calendars: { type: 'array', items: { type: 'object' } } } }),
  });

  add('get', '/api/admin/import-queue', 'Admin', 'Events waiting for a visibility block', { description: adminDescription });

  add('post', '/api/admin/import-queue/{id}/import', 'Admin', 'Bring a pending event into Oppidum', {
    description: adminDescription,
    parameters: [pathParam('id', 'Pending event id')],
    body: jsonBody({
      type: 'object',
      properties: {
        owner_id: { type: 'string', nullable: true },
        visibility: { type: 'string', enum: ['all', 'selected'] },
        visible_member_ids: { type: 'array', items: { type: 'string' } },
        tags: { type: 'array', items: { type: 'string' } },
      },
    }),
  });

  add('post', '/api/admin/import-queue/{id}/hide', 'Admin', 'Hide one pending event', {
    description: adminDescription,
    parameters: [pathParam('id', 'Pending event id')],
  });

  add('post', '/api/admin/import-queue/hide-all', 'Admin', 'Hide all remaining pending events', {
    description: adminDescription + ' The optional body can limit hiding to one calendar.',
    body: {
      required: false,
      content: {
        'application/json': {
          schema: { type: 'object', properties: { calendar_id: { type: 'string', description: 'Only hide pending events from this calendar' } } },
          example: { calendar_id: 'cal_family' },
        },
      },
    },
  });

  add('get', '/api/admin/feeds', 'Admin', 'List secret calendar ICS feeds', { description: adminDescription });

  add('post', '/api/admin/feeds', 'Admin', 'Create a secret calendar ICS feed', {
    description: adminDescription,
    body: jsonBody({
      type: 'object',
      required: ['calendar_id', 'member_id'],
      properties: {
        calendar_id: { type: 'string', description: 'Native calendar id, or "all" for all calendars' },
        member_id: { type: 'string', description: 'Whose view the feed should expose' },
      },
    }),
  });

  add('delete', '/api/admin/feeds/{id}', 'Admin', 'Revoke an ICS feed', {
    description: adminDescription,
    parameters: [pathParam('id', 'Feed id')],
  });

  add('get', '/api/admin/photo-sources', 'Admin', 'List connected photo sources', { description: adminDescription });

  add('post', '/api/admin/photo-sources', 'Admin', 'Connect an Immich photo source', {
    description: adminDescription,
    body: jsonBody({
      type: 'object',
      required: ['base_url', 'api_key'],
      properties: { provider: { type: 'string', enum: ['immich'], default: 'immich' }, name: { type: 'string' }, base_url: { type: 'string', format: 'uri' }, api_key: { type: 'string' } },
    }),
  });

  add('get', '/api/admin/photo-sources/{id}/albums', 'Admin', 'List albums for a photo source', {
    description: adminDescription,
    parameters: [pathParam('id', 'Photo source id')],
  });

  add('delete', '/api/admin/photo-sources/{id}', 'Admin', 'Remove a photo source', {
    description: adminDescription,
    parameters: [pathParam('id', 'Photo source id')],
  });

  add('get', '/api/admin/display-pairings', 'Big Screen', 'List waiting Big Screen pairing requests', { description: adminDescription });

  add('post', '/api/admin/display-pairings/{id}/approve', 'Big Screen', 'Approve a pairing request', {
    description: adminDescription,
    parameters: [pathParam('id', 'Pairing id')],
    body: jsonBody({
      type: 'object',
      properties: {
        name: { type: 'string' },
        view_member_id: { type: 'string', nullable: true },
        profile_id: { type: 'string', nullable: true, description: 'Attach the screen to an existing display' },
      },
    }),
  });

  add('post', '/api/admin/display-pairings/{id}/deny', 'Big Screen', 'Dismiss a pairing request', {
    description: adminDescription,
    parameters: [pathParam('id', 'Pairing id')],
  });

  add('get', '/api/admin/displays', 'Big Screen', 'List displays and their screens', { description: adminDescription });

  add('patch', '/api/admin/displays/{id}', 'Big Screen', 'Rename a display or change its slug', {
    description: adminDescription,
    parameters: [pathParam('id', 'Display id')],
    body: jsonBody({ type: 'object', properties: { name: { type: 'string' }, slug: { type: 'string' } } }),
  });

  add('delete', '/api/admin/displays/{id}', 'Big Screen', 'Revoke all screens on a display', {
    description: adminDescription,
    parameters: [pathParam('id', 'Display id')],
  });

  add('delete', '/api/admin/displays/{id}/devices/{deviceId}', 'Big Screen', 'Revoke a single screen', {
    description: adminDescription,
    parameters: [pathParam('id', 'Display id'), pathParam('deviceId', 'Screen token id')],
  });

  add('post', '/api/admin/displays/{id}/devices/{deviceId}/move', 'Big Screen', 'Move a screen to another display', {
    description: adminDescription,
    parameters: [pathParam('id', 'Display id'), pathParam('deviceId', 'Screen token id')],
    body: jsonBody({ type: 'object', required: ['profile_id'], properties: { profile_id: { type: 'string' } } }),
  });

  add('get', '/api/admin/displays/{id}/board', 'Big Screen', 'Get a display’s board configuration', {
    description: adminDescription,
    parameters: [pathParam('id', 'Display id')],
  });

  add('put', '/api/admin/displays/{id}/board', 'Big Screen', 'Save a display’s board configuration', {
    description: adminDescription,
    parameters: [pathParam('id', 'Display id')],
    body: jsonBody({ type: 'object', required: ['board'], properties: { board: { type: 'object', additionalProperties: true } } }),
  });

  add('put', '/api/admin/displays/{id}/boards', 'Big Screen', 'Save a display’s full board library', {
    description: adminDescription,
    parameters: [pathParam('id', 'Display id')],
    body: jsonBody({ type: 'object', required: ['boards'], properties: { boards: { type: 'array', items: { type: 'object', additionalProperties: true } } } }),
  });

  add('post', '/api/admin/displays/{id}/preview', 'Big Screen', 'Render a live board preview', {
    description: adminDescription,
    parameters: [pathParam('id', 'Display id')],
    body: jsonBody({ type: 'object', additionalProperties: true }),
  });

  add('patch', '/api/admin/settings', 'Admin', 'Update household settings', {
    description: adminDescription,
    body: jsonBody({
      type: 'object',
      properties: {
        household_name: { type: 'string' },
        timezone: { type: 'string' },
        default_event_reminder: { type: 'integer', minimum: 0, maximum: 10080 },
        default_task_reminder: { type: 'integer', minimum: 0, maximum: 10080 },
        external_sharing_enabled: { type: 'boolean' },
        weather_location: { type: 'string', nullable: true },
      },
    }),
  });

  add('get', '/api/admin/backups', 'Admin', 'List database backups', { description: adminDescription });

  add('post', '/api/admin/backups', 'Admin', 'Create a database backup now', { description: adminDescription });

  add('get', '/api/admin/backups/{name}/download', 'Admin', 'Download a database backup', {
    description: adminDescription,
    parameters: [pathParam('name', 'Backup filename ending in .sqlite')],
    response: {
      description: 'SQLite database backup file (binary body)',
      content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' }, example: '(binary SQLite database backup file)' } },
    },
  });

  // -------------------------------------------------------------------------
  // Request / response examples
  // -------------------------------------------------------------------------

  const memberExample = {
    id: 'mem_admin',
    name: 'Alex',
    slug: 'alex',
    kind: 'adult',
    role: 'admin',
    color: '#234A78',
    emoji: '🙂',
    active: true,
  };
  const deviceExample = {
    id: 'dev_phone1',
    name: 'Alex phone',
    platform: 'ios',
    member_id: 'mem_admin',
    created_at: '2026-12-23T09:00:00.000Z',
    last_seen_at: '2026-12-23T09:30:00.000Z',
  };
  const apiKeyExample = {
    id: 'key_homeassistant',
    member_id: 'mem_admin',
    name: 'Home Assistant',
    scope: 'user',
    token_prefix: 'opp_abc12345',
    created_at: '2026-12-23T09:00:00.000Z',
    last_used_at: '2026-12-23T09:15:00.000Z',
    expires_at: null,
    revoked_at: null,
  };
  const categoryExample = { id: 'cat_kitchen', name: 'Kitchen', icon: '🍳', color: '#0E8F8B', sort: 1 };
  const labelExample = { id: 'lbl_urgent', name: 'urgent', color: '#E5523A' };
  const statusExample = { id: 'st_todo', name: 'To do', color: '#5A6684', category: 'open', sort: 1 };
  const taskExample = {
    id: 'tsk_bins',
    title: 'Put the bins out',
    notes: '',
    status_id: 'st_todo',
    category_id: 'cat_kitchen',
    priority: 'medium',
    assignees: ['mem_alex'],
    labels: ['lbl_urgent'],
    owner_id: 'mem_alex',
    visibility: 'all',
    visible_member_ids: [],
    due_at: '2026-12-24T18:00:00.000Z',
    all_day: false,
    recurrence_rule: 'FREQ=WEEKLY;BYDAY=WE',
    archived: false,
    version: 1,
    created_at: '2026-12-23T09:00:00.000Z',
    updated_at: '2026-12-23T09:00:00.000Z',
  };
  const listExample = { id: 'lst_shopping', name: 'Shopping', icon: '🛒', color: '#0E8F8B', sort: 1 };
  const listItemExample = {
    id: 'li_tape',
    list_id: 'lst_shopping',
    text: 'Sellotape',
    qty: '1',
    note: '',
    category_id: 'cat_kitchen',
    checked: false,
    sort: 1,
  };
  const eventExample = {
    id: 'evt_swim',
    calendar_id: 'cal_family',
    title: 'Swimming club',
    description: 'Bring kit.',
    location: 'Leisure centre',
    start_at: '2026-12-24T17:00:00.000Z',
    end_at: '2026-12-24T18:00:00.000Z',
    all_day: false,
    rrule: 'FREQ=WEEKLY;BYDAY=TH',
    reminder_minutes: 30,
    owner_id: 'mem_sam',
    visibility: 'selected',
    visible_member_ids: ['mem_alex', 'mem_sam'],
    tags: ['school', 'sport'],
    version: 1,
  };
  const savedExample = { ok: true };
  const deletedExample = { ok: true };
  const backupExample = { name: 'oppidum-2026-12-23-030000-daily.sqlite', size: 128000, created_at: '2026-12-23T03:00:00.000Z' };
  const feedExample = {
    id: 'feed_1',
    calendar_id: 'cal_family',
    all_calendars: false,
    calendar_name: 'Family',
    calendar_color: '#E8AE1F',
    member_id: 'mem_admin',
    member_name: 'Alex',
    token: 'secret-feed-token',
    url: 'https://oppidum.example.com/feeds/secret-feed-token.ics',
    created_at: '2026-12-23T09:00:00.000Z',
    revoked_at: null,
  };
  const displayExample = {
    id: 'prof_hallway',
    name: 'Hallway TV',
    slug: 'hallway-tv',
    url: '/display/hallway-tv',
    view_member_id: null,
    view_member_name: null,
    board_name: 'Family board',
    board_customized: true,
    devices: [
      {
        id: 'dev_display1',
        name: 'Hallway TV',
        token_prefix: 'disp_abc123',
        revoked_at: null,
        last_seen_at: '2026-12-23T09:30:00.000Z',
      },
    ],
  };

  const responseExamples: Record<string, unknown> = {
    'GET /api/version': { commit: '00dfcc3', branch: 'main', builtAt: '2026-12-23T22:53:13Z' },
    'GET /api/bootstrap': {
      configured: true,
      household: { name: 'The Smiths', timezone: 'Europe/London' },
      version: { commit: '00dfcc3', branch: 'main', builtAt: '2026-12-23T22:53:13Z' },
      vapidPublicKey: 'BExampleVapidPublicKey…',
      external_sharing_enabled: false,
      demo: { enabled: false, reset_minutes: 10, users: [] },
    },
    'POST /api/auth/register': { token: 'device-session-token', device: deviceExample, member: memberExample },
    'POST /api/auth/login': { token: 'device-session-token', device: deviceExample, member: memberExample },
    'POST /api/auth/login/totp': { token: 'device-session-token', device: deviceExample, member: memberExample },
    'POST /api/auth/logout': savedExample,
    'GET /api/me': {
      device: deviceExample,
      member: { ...memberExample, location_name: 'Bristol', latitude: 51.45, longitude: -2.59 },
      email: 'alex@example.com',
      household: { name: 'The Smiths', timezone: 'Europe/London' },
      default_calendar_id: 'cal_family',
      household_weather_location: 'Bristol',
      settings: { external_sharing_enabled: false, default_event_reminder: 30, default_task_reminder: 60 },
    },
    'GET /api/members': { members: [memberExample, { ...memberExample, id: 'mem_sam', name: 'Sam', slug: 'sam', role: 'member' }, { ...memberExample, id: 'mem_theo', name: 'Theo', slug: 'theo', kind: 'child', role: 'member', active: true }] },
    'PUT /api/me/profile': { ok: true, member: memberExample },
    'PUT /api/me/colour-theme': { ok: true, member: { ...memberExample, colour_theme: 'sunny' } },
    'PUT /api/me/weatherlocation': { ok: true, member: { ...memberExample, location_name: 'Bristol', latitude: 51.45, longitude: -2.59 } },
    'DELETE /api/me/weatherlocation': { ok: true, member: memberExample },
    'POST /api/me/password': savedExample,
    'GET /api/me/security': {
      totp_enabled: true,
      recovery_codes_remaining: 8,
      passkeys: [{ id: 'pk_1', name: 'iPhone', created_at: '2026-12-23T09:00:00.000Z', last_used_at: '2026-12-23T09:10:00.000Z' }],
    },
    'GET /api/me/api-keys': { keys: [apiKeyExample] },
    'POST /api/me/api-keys': { api_key: apiKeyExample, token: 'opp_full_secret_show_once' },
    'DELETE /api/me/api-keys/{id}': deletedExample,
    'GET /api/weather': {
      weather: { location: 'Bristol', temperature_c: 11, feels_like_c: 9, label: 'Partly cloudy', emoji: '⛅', updated_at: '2026-12-23T09:00:00.000Z' },
    },
    'GET /api/categories': { categories: [categoryExample] },
    'POST /api/categories': { category: categoryExample },
    'GET /api/labels': { labels: [labelExample] },
    'POST /api/labels': { label: labelExample },
    'GET /api/sync/pull': {
      cursor: 42,
      server_time: '2026-12-23T09:30:00.000Z',
      entities: {
        members: [memberExample],
        statuses: [statusExample],
        categories: [categoryExample],
        labels: [labelExample],
        tasks: [taskExample],
        lists: [listExample],
        list_items: [listItemExample],
        events: [eventExample],
      },
      removed: [{ entity: 'task', id: 'tsk_old' }],
    },
    'POST /api/sync/push': {
      results: [
        {
          op_id: 'op-1',
          ok: true,
          entity: { entity: 'list_item', record: listItemExample },
        },
        {
          op_id: 'op-2',
          ok: false,
          code: 'VERSION_CONFLICT',
          error: 'This item changed somewhere else. The newer version has been loaded.',
          entity: { entity: 'task', record: { ...taskExample, version: 3 } },
        },
      ],
      cursor: 43,
      server_time: '2026-12-23T09:31:00.000Z',
    },
    'POST /api/events/ticket': { ticket: 'one-time-sse-ticket', expires_in: 60 },
    'GET /api/notifications': {
      unread: 1,
      items: [
        {
          id: 'ntf_1',
          member_id: 'mem_admin',
          kind: 'task_assigned',
          title: 'Task assigned: Put the bins out',
          body: 'Tap to open it.',
          url: '/tasks?task=tsk_bins',
          read_at: null,
          created_at: '2026-12-23T09:00:00.000Z',
        },
      ],
    },
    'POST /api/notifications/{id}/read': savedExample,
    'POST /api/notifications/read-all': savedExample,
    'POST /api/push/subscribe': savedExample,
    'POST /api/push/unsubscribe': savedExample,
    'POST /api/attachments': {
      attachment: { id: 'att_1', task_id: 'tsk_bins', filename: 'boiler.jpg', mime_type: 'image/jpeg', size: 123456, created_at: '2026-12-23T09:00:00.000Z' },
    },
    'GET /api/events/{id}/share-links': {
      enabled: true,
      links: [
        { id: 'lnk_1', event_id: 'evt_swim', expires_at: '2027-01-22T09:00:00.000Z', revoked_at: null, created_at: '2026-12-23T09:00:00.000Z', created_by: 'mem_admin', rsvp_count: 2 },
      ],
    },
    'POST /api/events/{id}/share-links': {
      link: { id: 'lnk_1', event_id: 'evt_swim', url: 'https://oppidum.example.com/share/secret-token', expires_at: '2027-01-22T09:00:00.000Z', created_at: '2026-12-23T09:00:00.000Z' },
    },
    'DELETE /api/share-links/{id}': deletedExample,
    'GET /api/public/share/{token}': {
      token: 'secret-token',
      event: { title: 'Swimming club', description: 'Bring kit.', location: 'Leisure centre', start_at: '2026-12-24T17:00:00.000Z', end_at: '2026-12-24T18:00:00.000Z', all_day: false, timezone: 'Europe/London', rrule: null, ics_url: 'https://oppidum.example.com/api/public/share/secret-token/ics' },
      my_response: null,
      expires_at: '2027-01-22T09:00:00.000Z',
      revoked: false,
    },
    'POST /api/public/share/{token}/rsvp': {
      ok: true,
      edit_token: 'guest-edit-token',
      response: { id: 'rsvp_1', guest_name: 'Sam', response: 'yes', message: 'Coming with pie' },
    },
    'POST /api/admin/login': { ok: true, csrfToken: 'csrf_example', member: { ...memberExample, email: 'alex@example.com', has_password: true, has_totp: true } },
    'POST /api/admin/login/totp': { ok: true, csrfToken: 'csrf_example', member: { ...memberExample, email: 'alex@example.com', has_password: true, has_totp: true } },
    'POST /api/admin/logout': savedExample,
    'GET /api/admin/session': { authenticated: true, member: { ...memberExample, email: 'alex@example.com', has_password: true, has_totp: true }, csrfToken: 'csrf_example' },
    'GET /api/admin/overview': {
      counts: { members: 2, children: 1, devices: 2, tasks: 4, lists: 1, calendars: 2, pending_events: 0, hidden_events: 2 },
      caldav: [{ id: 'conn_1', name: 'Radicale', provider: 'caldav', provider_label: 'CalDAV', url: 'https://calendar.example.com/radicale/user/family/', calendar_id: 'cal_family', calendar_name: 'Family', last_sync_at: '2026-12-23T09:00:00.000Z', last_error: null }],
      backups: [backupExample],
      version: { commit: '00dfcc3', branch: 'main', builtAt: '2026-12-23T22:53:13Z' },
      app_url: 'https://oppidum.example.com',
      household: { name: 'The Smiths', timezone: 'Europe/London', weather_location: { name: 'Bristol', latitude: 51.45, longitude: -2.59 } },
      settings: { external_sharing_enabled: false, default_event_reminder: 30, default_task_reminder: 60, api_docs_enabled: false },
    },
    'GET /api/admin/members': { members: [{ ...memberExample, email: 'alex@example.com', has_password: true, has_totp: false, passkey_count: 1 }] },
    'POST /api/admin/members': { member: { ...memberExample, id: 'mem_sam', name: 'Sam', slug: 'sam', role: 'member', email: 'sam@example.com', has_password: true, has_totp: false } },
    'PATCH /api/admin/members/{id}': { member: { ...memberExample, id: 'mem_sam', name: 'Sam', slug: 'sam', role: 'member', email: 'sam@example.com', has_password: true, has_totp: false } },
    'DELETE /api/admin/members/{id}': deletedExample,
    'POST /api/admin/members/{id}/reset-security': savedExample,
    'POST /api/admin/me/password': savedExample,
    'GET /api/admin/invites': {
      invites: [{ id: 'inv_1', code: 'ABCDEFGH', display_code: 'ABCD-EFGH', label: 'For Sam', registered_names: [], expires_at: '2026-12-30T09:00:00.000Z', max_uses: 1, uses: 0, revoked_at: null, created_at: '2026-12-23T09:00:00.000Z', join_url: 'https://oppidum.example.com/register?code=ABCD-EFGH' }],
    },
    'POST /api/admin/invites': {
      invite: { id: 'inv_1', code: 'ABCDEFGH', display_code: 'ABCD-EFGH', label: 'For Sam', registered_names: [], expires_at: '2026-12-30T09:00:00.000Z', max_uses: 1, uses: 0, revoked_at: null, created_at: '2026-12-23T09:00:00.000Z', join_url: 'https://oppidum.example.com/register?code=ABCD-EFGH' },
    },
    'POST /api/admin/invites/{id}/revoke': savedExample,
    'GET /api/admin/devices': { devices: [{ id: 'dev_phone1', name: 'Alex phone', platform: 'ios', member_id: 'mem_admin', member_name: 'Alex', created_at: '2026-12-23T09:00:00.000Z', last_seen_at: '2026-12-23T09:30:00.000Z', revoked_at: null }] },
    'POST /api/admin/devices/{id}/revoke': savedExample,
    'PATCH /api/admin/devices/{id}': savedExample,
    'GET /api/admin/api-keys': { keys: [{ ...apiKeyExample, member_name: 'Alex' }] },
    'POST /api/admin/api-keys/{id}/revoke': savedExample,
    'GET /api/admin/api-docs': { enabled: true, active_api_keys: 1, url: 'https://oppidum.example.com/api/docs/', spec_url: 'https://oppidum.example.com/api/docs/json' },
    'PUT /api/admin/api-docs': { enabled: true, active_api_keys: 1, url: 'https://oppidum.example.com/api/docs/', spec_url: 'https://oppidum.example.com/api/docs/json' },
    'GET /api/admin/statuses': { statuses: [statusExample] },
    'POST /api/admin/statuses': { status: statusExample },
    'PATCH /api/admin/statuses/{id}': { status: statusExample },
    'DELETE /api/admin/statuses/{id}': { ok: true, moved_to: 'st_done' },
    'GET /api/admin/labels': { labels: [{ ...labelExample, created_by: 'mem_admin', created_by_name: 'Alex', created_by_role: 'admin' }] },
    'POST /api/admin/labels': { label: labelExample },
    'PATCH /api/admin/labels/{id}': { label: labelExample },
    'DELETE /api/admin/labels/{id}': deletedExample,
    'POST /api/admin/labels/{id}/merge': { ok: true, tasks_moved: 2 },
    'GET /api/admin/categories': { categories: [categoryExample] },
    'POST /api/admin/categories': { category: categoryExample },
    'PATCH /api/admin/categories/{id}': { category: categoryExample },
    'DELETE /api/admin/categories/{id}': deletedExample,
    'POST /api/admin/categories/{id}/merge': { ok: true, tasks_moved: 1, list_items_moved: 3 },
    'GET /api/admin/calendars': { calendars: [{ id: 'cal_family', name: 'Family', color: '#E8AE1F', kind: 'native', sort: 1 }], default_calendar_id: 'cal_family' },
    'POST /api/admin/calendars': { calendar: { id: 'cal_family', name: 'Family', color: '#E8AE1F', kind: 'native', sort: 1 }, default_calendar_id: 'cal_family' },
    'PATCH /api/admin/calendars/{id}': { calendar: { id: 'cal_family', name: 'Family', color: '#E8AE1F', kind: 'native', sort: 1 }, default_calendar_id: 'cal_family' },
    'DELETE /api/admin/calendars/{id}': deletedExample,
    'POST /api/admin/calendars/{id}/sync': { ok: true, synced: 1, last_sync_at: '2026-12-23T09:31:00.000Z', last_error: null },
    'POST /api/admin/calendars/{id}/merge-native': { ok: true, moved: 3, archived_calendars: 1, failed: [] },
    'POST /api/admin/calendars/{id}/move-to-native': { ok: true, moved: 3, target_calendar_name: 'Family' },
    'GET /api/admin/caldav': {
      connections: [{ id: 'conn_1', name: 'Radicale', url: 'https://calendar.example.com/radicale/user/family/', username: 'family', provider: 'caldav', provider_label: 'CalDAV', last_sync_at: '2026-12-23T09:00:00.000Z', last_error: null, sync_interval_seconds: 60, next_sync_at: '2026-12-23T09:31:00.000Z', calendars: [{ id: 'cal_family', name: 'Family', color: '#E8AE1F', event_count: 12 }] }],
    },
    'POST /api/admin/caldav': { ok: true, connection_id: 'conn_1', calendar_id: 'cal_family', merged: { moved: 3, archived_calendars: 1, failed: [] }, merge_error: null },
    'PATCH /api/admin/caldav/{id}': savedExample,
    'DELETE /api/admin/caldav/{id}': deletedExample,
    'POST /api/admin/caldav/{id}/sync': { ok: true, last_sync_at: '2026-12-23T09:31:00.000Z', last_error: null },
    'DELETE /api/admin/linked-calendars/{id}': deletedExample,
    'GET /api/admin/calendar-oauth': {
      providers: [{ provider: 'google', name: 'Google Calendar', configured: false, has_secret: false, redirect_uri: 'https://oppidum.example.com/api/oauth/google/callback', source: 'db' }],
    },
    'PUT /api/admin/calendar-oauth/{provider}': { provider: { provider: 'google', name: 'Google Calendar', configured: true, has_secret: true, redirect_uri: 'https://oppidum.example.com/api/oauth/google/callback', source: 'db' } },
    'POST /api/admin/calendar-oauth/{provider}/start': { url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=…&redirect_uri=…&state=…' },
    'GET /api/admin/calendar-oauth/connections/{id}/calendars': { calendars: [{ id: 'primary', name: 'alex@example.com', primary: true }], linked: [] },
    'POST /api/admin/calendar-oauth/connections/{id}/link': { ok: true, calendars: [], skipped: 0, merged: null, merge_error: null },
    'GET /api/admin/import-queue': {
      pending: [{ id: 'evt_ext_1', title: 'Dentist', start_at: '2026-12-24T10:00:00.000Z', end_at: '2026-12-24T10:30:00.000Z', all_day: false, description: 'Check-up', calendar_id: 'cal_family', calendar_name: 'Family', calendar_color: '#E8AE1F' }],
      per_calendar: [],
      hidden_count: 2,
    },
    'POST /api/admin/import-queue/{id}/import': { ok: true, event: { ...eventExample, id: 'evt_ext_1', title: 'Dentist' } },
    'POST /api/admin/import-queue/{id}/hide': savedExample,
    'POST /api/admin/import-queue/hide-all': { ok: true, hidden: 4 },
    'GET /api/admin/feeds': { feeds: [feedExample] },
    'POST /api/admin/feeds': { feed: feedExample },
    'DELETE /api/admin/feeds/{id}': deletedExample,
    'GET /api/admin/photo-sources': { sources: [{ id: 'ps_1', provider: 'immich', name: 'Home photos', base_url: 'https://photos.example.com', created_at: '2026-12-23T09:00:00.000Z' }] },
    'POST /api/admin/photo-sources': { source: { id: 'ps_1', provider: 'immich', name: 'Home photos', base_url: 'https://photos.example.com', created_at: '2026-12-23T09:00:00.000Z' } },
    'GET /api/admin/photo-sources/{id}/albums': { albums: [{ id: 'album_1', name: 'Family', asset_count: 42 }] },
    'DELETE /api/admin/photo-sources/{id}': deletedExample,
    'GET /api/admin/display-pairings': { pairings: [{ id: 'pair_1', code: 'ABCD12', name: 'Hallway TV', expires_at: '2026-12-23T09:10:00.000Z', target_profile_id: null, target_name: null, target_slug: null }] },
    'POST /api/admin/display-pairings/{id}/approve': { ok: true, display: { id: 'prof_hallway', name: 'Hallway TV', slug: 'hallway-tv', url: '/display/hallway-tv' }, device: { id: 'dev_display1', name: 'Hallway TV' } },
    'POST /api/admin/display-pairings/{id}/deny': savedExample,
    'GET /api/admin/displays': { displays: [displayExample] },
    'PATCH /api/admin/displays/{id}': { ok: true, display: { id: 'prof_hallway', name: 'Hallway TV', slug: 'hallway-tv', url: '/display/hallway-tv' } },
    'DELETE /api/admin/displays/{id}': savedExample,
    'DELETE /api/admin/displays/{id}/devices/{deviceId}': savedExample,
    'POST /api/admin/displays/{id}/devices/{deviceId}/move': { ok: true, display: { id: 'prof_hallway', name: 'Hallway TV', slug: 'hallway-tv', url: '/display/hallway-tv' } },
    'GET /api/admin/displays/{id}/board': { board: { name: 'Family board', widgets: [] }, board_customized: true, boards: [{ id: 'board_1', name: 'Family board', config: { name: 'Family board', widgets: [] } }], rotation: { enabled: false, interval_seconds: 60, board_ids: ['board_1'] }, orientation: 'landscape' },
    'PUT /api/admin/displays/{id}/board': { ok: true, board: { name: 'Family board', widgets: [] }, board_customized: true },
    'PUT /api/admin/displays/{id}/boards': { ok: true, boards: [{ id: 'board_1', name: 'Family board' }] },
    'POST /api/admin/displays/{id}/preview': { snapshot: { display: { name: 'Hallway TV', slug: 'hallway-tv' }, board: { name: 'Family board' }, now: '2026-12-23T09:30:00.000Z' } },
    'PATCH /api/admin/settings': { ok: true, weather_location: { name: 'Bristol', latitude: 51.45, longitude: -2.59 } },
    'GET /api/admin/backups': { backups: [backupExample] },
    'POST /api/admin/backups': { ok: true, backup: backupExample },
  };

  const requestExamples: Record<string, unknown> = {
    'POST /api/auth/login': { email: 'alex@example.com', password: 'a-long-password', deviceName: 'Kitchen tablet', platform: 'android' },
    'PUT /api/me/profile': { emoji: '🦊', color: '#0E8F8B' },
    'PUT /api/me/weatherlocation': { query: 'Bristol' },
    'POST /api/auth/register': { code: 'ABCD-EFGH', name: 'Sam', email: 'sam@example.com', password: 'a-long-password', deviceName: 'Sam phone', platform: 'ios' },
    'POST /api/auth/login/totp': { mfaToken: 'mfa-challenge-token', code: '123456' },
    'PUT /api/me/colour-theme': { colour_theme: 'coast' },
    'POST /api/me/password': { current: 'old-password-123', new: 'new-long-password-456' },
    'POST /api/push/subscribe': { endpoint: 'https://push.example.com/subscription-id', keys: { p256dh: 'base64-public-key', auth: 'base64-auth-secret' } },
    'POST /api/push/unsubscribe': { endpoint: 'https://push.example.com/subscription-id' },
    'POST /api/attachments': 'Binary file body with Content-Type: application/octet-stream and x-task-id header',
    'POST /api/admin/login': { email: 'alex@example.com', password: 'a-long-password' },
    'POST /api/admin/login/totp': { mfaToken: 'mfa-challenge-token', code: '123456' },
    'POST /api/admin/members': { name: 'Sam', kind: 'adult', role: 'member', email: 'sam@example.com', password: 'a-long-password', emoji: '🦊', color: '#0E8F8B' },
    'PATCH /api/admin/members/{id}': { name: 'Sam', slug: 'sam', role: 'member', active: true },
    'POST /api/admin/me/password': { current: 'old-password-123', new: 'new-long-password-456' },
    'PATCH /api/admin/devices/{id}': { name: 'Sam’s phone' },
    'POST /api/admin/statuses': { name: 'Waiting', color: '#7A4A8C', category: 'blocked' },
    'PATCH /api/admin/statuses/{id}': { name: 'Waiting', color: '#7A4A8C', category: 'blocked' },
    'POST /api/admin/labels': { name: 'weekend', color: '#3C8C5A' },
    'PATCH /api/admin/labels/{id}': { name: 'weekend', color: '#3C8C5A' },
    'POST /api/admin/labels/{id}/merge': { target_id: 'lbl_urgent' },
    'POST /api/admin/categories': { name: 'Garden', icon: '🌱', color: '#6B7F3A' },
    'PATCH /api/admin/categories/{id}': { name: 'Garden', icon: '🌱', color: '#6B7F3A' },
    'POST /api/admin/categories/{id}/merge': { target_id: 'cat_kitchen' },
    'POST /api/admin/calendars': { name: 'Birthdays', color: '#B03A6A', make_default: false },
    'PATCH /api/admin/calendars/{id}': { name: 'Birthdays', color: '#B03A6A', make_default: true },
    'POST /api/admin/calendars/{id}/move-to-native': { calendar_id: 'cal_family' },
    'POST /api/admin/caldav': { name: 'Radicale', calendar_name: 'Family', color: '#E8AE1F', url: 'https://calendar.example.com/radicale/user/family/', username: 'family', password: 'app-password', make_primary: true },
    'PATCH /api/admin/caldav/{id}': { name: 'Family calendar', calendar_name: 'Family', color: '#E8AE1F' },
    'PUT /api/admin/calendar-oauth/{provider}': { client_id: 'your-client-id.apps.googleusercontent.com', client_secret: 'your-client-secret', tenant: 'common' },
    'POST /api/admin/calendar-oauth/connections/{id}/link': { calendars: [{ id: 'primary', name: 'Family', color: '#E8AE1F', make_primary: true }] },
    'POST /api/admin/import-queue/{id}/import': { owner_id: 'mem_sam', visibility: 'all', visible_member_ids: [], tags: ['medical'] },
    'POST /api/admin/feeds': { calendar_id: 'all', member_id: 'mem_sam' },
    'POST /api/admin/photo-sources': { provider: 'immich', name: 'Home photos', base_url: 'https://photos.example.com', api_key: 'immich-api-key' },
    'POST /api/admin/display-pairings/{id}/approve': { name: 'Hallway TV', view_member_id: null },
    'PATCH /api/admin/displays/{id}': { name: 'Hallway TV', slug: 'hallway-tv' },
    'POST /api/admin/displays/{id}/devices/{deviceId}/move': { profile_id: 'prof_kitchen' },
    'PUT /api/admin/displays/{id}/board': { board: { name: 'Family board', widgets: [] } },
    'PUT /api/admin/displays/{id}/boards': { boards: [{ id: 'board_1', name: 'Family board', config: { name: 'Family board', widgets: [] } }] },
    'POST /api/admin/displays/{id}/preview': { board: { name: 'Family board', widgets: [] }, orientation: 'portrait' },
    'PATCH /api/admin/settings': { household_name: 'The Smiths', timezone: 'Europe/London', default_event_reminder: 30, default_task_reminder: 60, external_sharing_enabled: false, weather_location: 'Bristol' },
  };

  for (const [key, example] of Object.entries(responseExamples)) {
    const space = key.indexOf(' ');
    const method = key.slice(0, space).toLowerCase();
    const routePath = key.slice(space + 1);
    const operation = paths[routePath]?.[method];
    if (!operation) continue;
    const success = operation.responses?.['200'];
    if (!success) continue;
    if (success.content && !success.content['application/json']) continue;
    success.content ||= {};
    success.content['application/json'] ||= {};
    success.content['application/json'].example = example;
  }
  for (const [key, example] of Object.entries(requestExamples)) {
    const space = key.indexOf(' ');
    const method = key.slice(0, space).toLowerCase();
    const routePath = key.slice(space + 1);
    const operation = paths[routePath]?.[method];
    const media = operation?.requestBody?.content?.['application/json'];
    if (media && media.example === undefined && media.schema?.type !== 'string') media.example = example;
  }

  function parameterExample(method: string, routePath: string, name: string): unknown {
    if (name === 'id') {
      if (routePath.includes('/api/events/')) return 'evt_swim';
      if (routePath.includes('/api/share-links/')) return 'lnk_1';
      if (routePath.includes('/api/attachments/')) return 'att_1';
      if (routePath.includes('/api/me/api-keys/')) return 'key_homeassistant';
      if (routePath.includes('/api/admin/members/')) return 'mem_sam';
      if (routePath.includes('/api/admin/invites/')) return 'inv_1';
      if (routePath.includes('/api/admin/devices/')) return 'dev_phone1';
      if (routePath.includes('/api/admin/api-keys/')) return 'key_homeassistant';
      if (routePath.includes('/api/admin/statuses/')) return 'st_todo';
      if (routePath.includes('/api/admin/labels/')) return 'lbl_urgent';
      if (routePath.includes('/api/admin/categories/')) return 'cat_kitchen';
      if (routePath.includes('/api/admin/calendars/')) return 'cal_family';
      if (routePath.includes('/api/admin/caldav/')) return 'conn_1';
      if (routePath.includes('/api/admin/calendar-oauth/connections/')) return 'conn_1';
      if (routePath.includes('/api/admin/import-queue/')) return 'evt_ext_1';
      if (routePath.includes('/api/admin/feeds/')) return 'feed_1';
      if (routePath.includes('/api/admin/photo-sources/')) return 'ps_1';
      if (routePath.includes('/api/admin/display-pairings/')) return 'pair_1';
      if (routePath.includes('/api/admin/displays/')) return 'prof_hallway';
      return 'id_123';
    }
    if (name === 'deviceId') return 'dev_display1';
    if (name === 'name') return 'oppidum-2026-12-23-030000-daily.sqlite';
    if (name === 'token') return 'secret-token';
    if (name === 'provider') return 'google';
    if (name === 'code') return 'ABCD-EFGH';
    if (name === 'ticket') return 'one-time-sse-ticket';
    if (name === 'since') return 0;
    if (name === 'limit') return 50;
    if (name === 'x-task-id') return 'tsk_bins';
    if (name === 'x-filename') return 'boiler.jpg';
    if (name === 'x-rsvp-edit-token') return 'guest-edit-token';
    return undefined;
  }

  for (const [routePath, methods] of Object.entries(paths)) {
    for (const [method, operation] of Object.entries<Schema>(methods)) {
      for (const p of (operation.parameters || []) as Schema[]) {
        if (p.example === undefined && p.schema?.example === undefined) {
          const example = parameterExample(method, routePath, String(p.name || ''));
          if (example !== undefined) {
            p.example = example;
            if (p.schema) p.schema.example = example;
          }
        }
      }
    }
  }

  const infoDescription = opts.publicDocs
    ? 'A static reference for the Oppidum HTTP API.\n\n' +
      'This page describes the endpoints, expected requests and example success and error replies for Oppidum, the self-hosted family hub. It is a reference only — there is no live Oppidum instance behind this page, so requests are not sent from here. To call the API, run your own Oppidum instance, create an API key in **Settings → API keys**, and send it as `Authorization: Bearer opp_…` or `X-API-Key: opp_…`.\n\n' +
      '## Authentication\n' +
      'Most endpoints accept an API key. A **user key** acts as that member with their normal visibility; an **admin key** sees all household data and can call `/api/admin/…` endpoints. Device-session endpoints also accept a signed-in device token (`x-device-token: …` or `Authorization: Device …`); admin console endpoints accept the admin session cookie. Keys are stored hashed; revoke any key from Settings at any time. Requests are rate limited (baseline 600 per minute per address). First-run setup is done in the web interface, not the API.\n\n' +
      '## Reading the examples\n' +
      'Each endpoint shows its expected parameters/body and an example positive (`200`) reply plus example negative error replies (`400`, `401`, `403`, `404`, `409`, `422`, `429`). `POST /api/sync/push` always returns `200` with a per-operation result: check `results[].ok` — a failed operation includes `code` and `error` (for example `VERSION_CONFLICT`) without stopping the rest of the batch.\n\n' +
      '## Sync model\n' +
      'For scripts and integrations, pull with `GET /api/sync/pull?since=0`, keep the returned `cursor`, and push changes with `POST /api/sync/push`. Entities use an `owner_id` / `visibility` / `visible_member_ids` privacy model — admins see everything, other members see shared items plus items assigned/owned or explicitly shared with them.'
    : 'HTTP API for Oppidum, the self-hosted family hub.\n\n' +
      '## Authentication\n' +
      'Most endpoints accept an API key from **Settings → API keys** or **Admin → API & docs**: send it as `Authorization: Bearer opp_…` or `X-API-Key: opp_…`. Use the **Authorize** button below to paste a key once and try endpoints from this page. If you are signed in on this browser, Try it out automatically attaches your device token (`x-device-token`) to same-origin requests when no API key is set.\n\n' +
      '- **User key** — acts as that member with their normal visibility (no admin access).\n' +
      '- **Admin key** — available to admins; sees all household data and can call `/api/admin/…` endpoints.\n' +
      '- Browser/session endpoints (device tokens, admin console cookies) are also supported as documented per operation.\n\n' +
      'Keys are stored hashed; revoke any key from Settings at any time. Requests are rate limited (baseline 600 per minute per address).\n\n' +
      '## Sync model\n' +
      'For scripts and integrations, pull with `GET /api/sync/pull?since=0`, keep the returned `cursor`, and push changes with `POST /api/sync/push`. Entities use an `owner_id` / `visibility` / `visible_member_ids` privacy model — admins see everything, other members see shared items plus items assigned/owned or explicitly shared with them.\n\n' +
      '## API docs access\n' +
      'This Swagger UI is an admin opt-in switch in **Admin → API & docs** and is only available while at least one active API key exists. When enabled the reference is readable by anyone who can reach this address, but every data endpoint still requires authentication.';

  return {
    openapi: '3.0.3',
    info: {
      title: 'Oppidum API',
      version: VERSION.commit || 'dev',
      description: infoDescription,
    },
    servers: [{ url: opts.publicDocs ? 'https://your-oppidum.example.com' : APP_URL }],
    security: [{ bearerAuth: [] }, { apiKeyAuth: [] }, { deviceAuth: [] }],
    tags: [
      { name: 'General', description: 'Version and authenticated bootstrap endpoints' },
      { name: 'Auth', description: 'Sign-in and invite-based registration' },
      { name: 'Me', description: 'Current member, profile, preferences and weather' },
      { name: 'API keys', description: 'Create and revoke personal/admin API keys' },
      { name: 'Sync', description: 'Pull/push data and live change stream' },
      { name: 'Taxonomy', description: 'Shared categories and labels' },
      { name: 'Notifications', description: 'Inbox and Web Push subscriptions' },
      { name: 'Attachments', description: 'Task file attachments' },
      { name: 'Sharing', description: 'Event share links, guest RSVP and ICS feeds' },
      { name: 'Admin', description: 'Household administration (admin key or admin session)' },
      { name: 'Big Screen', description: 'Display pairing and board management' },
    ],
    paths,
    components: {
      schemas,
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'opp_…',
          description: 'API key from Settings → API keys, sent as Authorization: Bearer <key>',
        },
        apiKeyAuth: {
          type: 'apiKey',
          in: 'header',
          name: 'X-API-Key',
          description: 'The same API key, sent in the X-API-Key header',
        },
        deviceAuth: {
          type: 'apiKey',
          in: 'header',
          name: 'x-device-token',
          description: 'Signed-in device token from the web app (device endpoints only). Live docs attach this automatically when you are signed in on this browser.',
        },
      },
    },
  };
}
