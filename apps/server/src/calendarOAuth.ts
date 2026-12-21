import crypto from 'node:crypto';
import { newId } from '@oppidum/shared';
import { APP_URL } from './config.ts';
import { getSetting, qGet, qRun, setSetting } from './db.ts';
import { HttpError, badRequest } from './errors.ts';
import { decryptSecret, encryptSecret, hashToken, nowIso, randomToken } from './util.ts';

export const OAUTH_PROVIDERS = ['google', 'microsoft'] as const;
export type OAuthProvider = (typeof OAUTH_PROVIDERS)[number];

export function isOAuthProvider(value: unknown): value is OAuthProvider {
  return value === 'google' || value === 'microsoft';
}

export function oauthProviderName(provider: OAuthProvider): string {
  return provider === 'google' ? 'Google Calendar' : 'Microsoft 365';
}

interface ProviderMeta {
  name: string;
  authBase: string;
  tokenUrl: (tenant: string) => string;
  scopes: string[];
}

const META: Record<OAuthProvider, ProviderMeta> = {
  google: {
    name: 'Google Calendar',
    authBase: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: () => 'https://oauth2.googleapis.com/token',
    scopes: ['https://www.googleapis.com/auth/calendar'],
  },
  microsoft: {
    name: 'Microsoft 365 / Outlook',
    authBase: 'https://login.microsoftonline.com',
    tokenUrl: (tenant) => `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
    scopes: ['offline_access', 'User.Read', 'Calendars.ReadWrite'],
  },
};

function envCredentials(provider: OAuthProvider): { clientId: string; clientSecret: string; tenant?: string } | null {
  if (provider === 'google') {
    const clientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
    const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
    return clientId && clientSecret ? { clientId, clientSecret } : null;
  }
  const clientId = (process.env.MICROSOFT_CLIENT_ID || '').trim();
  const clientSecret = (process.env.MICROSOFT_CLIENT_SECRET || '').trim();
  const tenant = (process.env.MICROSOFT_TENANT || '').trim() || 'common';
  return clientId && clientSecret ? { clientId, clientSecret, tenant } : null;
}

export interface OAuthProviderConfig {
  provider: OAuthProvider;
  name: string;
  configured: boolean;
  source: 'env' | 'settings' | null;
  client_id: string;
  client_secret: string;
  tenant: string | null;
  redirect_uri: string;
  scopes: string[];
  auth_base: string;
}

function loadOAuthRaw(provider: OAuthProvider): { clientId: string; clientSecret: string; tenant: string | null; source: 'env' | 'settings' | null } {
  const env = envCredentials(provider);
  if (env) {
    return { clientId: env.clientId, clientSecret: env.clientSecret, tenant: env.tenant ?? null, source: 'env' };
  }
  const clientId = getSetting<string>(`oauth_${provider}_client_id`, '') || '';
  const secretEnc = getSetting<string>(`oauth_${provider}_client_secret_enc`, '') || '';
  let clientSecret = '';
  if (secretEnc) {
    try {
      clientSecret = decryptSecret(secretEnc);
    } catch {
      clientSecret = '';
    }
  }
  const tenant =
    provider === 'microsoft' ? (getSetting<string>('oauth_microsoft_tenant', 'common') || 'common') : null;
  return { clientId, clientSecret, tenant, source: clientId && clientSecret ? 'settings' : null };
}

export function getOAuthConfig(provider: OAuthProvider): OAuthProviderConfig {
  const raw = loadOAuthRaw(provider);
  return {
    provider,
    name: META[provider].name,
    configured: !!(raw.clientId && raw.clientSecret),
    source: raw.source,
    client_id: raw.clientId,
    client_secret: raw.clientSecret,
    tenant: raw.tenant,
    redirect_uri: `${APP_URL}/api/oauth/${provider}/callback`,
    scopes: META[provider].scopes,
    auth_base: META[provider].authBase,
  };
}

export function oauthProviderInfo(provider: OAuthProvider) {
  const cfg = getOAuthConfig(provider);
  return {
    provider,
    name: cfg.name,
    configured: cfg.configured,
    source: cfg.source,
    client_id: cfg.client_id,
    has_secret: !!cfg.client_secret,
    tenant: cfg.tenant,
    redirect_uri: cfg.redirect_uri,
    scopes: cfg.scopes,
  };
}

export function listOAuthProviders() {
  return OAUTH_PROVIDERS.map((p) => oauthProviderInfo(p));
}

export function saveOAuthProviderConfig(
  provider: OAuthProvider,
  input: { client_id: string; client_secret?: string; tenant?: string },
): ReturnType<typeof oauthProviderInfo> {
  if (envCredentials(provider)) {
    throw badRequest('This provider is configured through environment variables on the server.', 'OAUTH_CONFIG_ENV');
  }
  const clientId = String(input.client_id || '').trim();
  if (!clientId || clientId.length > 300) throw badRequest('Enter a valid client ID.');
  const existing = loadOAuthRaw(provider);
  const secret = input.client_secret ? String(input.client_secret).trim() : '';
  if (!secret && !existing.clientSecret) throw badRequest('Enter the client secret.');
  if (secret.length > 500) throw badRequest('That client secret is too long.');
  setSetting(`oauth_${provider}_client_id`, clientId);
  if (secret) setSetting(`oauth_${provider}_client_secret_enc`, encryptSecret(secret));
  if (provider === 'microsoft') {
    const tenant = String(input.tenant || existing.tenant || 'common').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9.-]{0,120}$/.test(tenant)) {
      throw badRequest('Use a tenant ID, domain name, “common” or “organizations”.');
    }
    setSetting('oauth_microsoft_tenant', tenant);
  }
  return oauthProviderInfo(provider);
}

function base64url(buf: Buffer): string {
  return buf.toString('base64url');
}

function pkceChallenge(verifier: string): string {
  return base64url(crypto.createHash('sha256').update(verifier).digest());
}

function cleanExpiredFlows(): void {
  qRun('DELETE FROM oauth_flows WHERE expires_at <= ?', nowIso());
}

export function startOAuthFlow(provider: OAuthProvider, memberId: string): { url: string; redirect_uri: string } {
  const cfg = getOAuthConfig(provider);
  if (!cfg.configured) throw badRequest(`${cfg.name} isn’t configured yet. Add a client ID and secret first.`, 'OAUTH_NOT_CONFIGURED');
  cleanExpiredFlows();
  const state = randomToken(24);
  const verifier = randomToken(48);
  const redirectUri = cfg.redirect_uri;
  const ts = nowIso();
  const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
  qRun(
    `INSERT INTO oauth_flows (state_hash, provider, member_id, code_verifier_enc, redirect_uri, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    hashToken(state),
    provider,
    memberId,
    encryptSecret(verifier),
    redirectUri,
    ts,
    expiresAt,
  );
  const params = new URLSearchParams({
    client_id: cfg.client_id,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: cfg.scopes.join(' '),
    state,
    code_challenge: pkceChallenge(verifier),
    code_challenge_method: 'S256',
  });
  if (provider === 'google') {
    params.set('access_type', 'offline');
    params.set('prompt', 'consent');
    params.set('include_granted_scopes', 'true');
  } else {
    params.set('response_mode', 'query');
  }
  const base = provider === 'microsoft' ? `${cfg.auth_base}/${encodeURIComponent(cfg.tenant || 'common')}/oauth2/v2.0/authorize` : cfg.auth_base;
  return { url: `${base}?${params.toString()}`, redirect_uri: redirectUri };
}

export interface OAuthFlowRow {
  state_hash: string;
  provider: string;
  member_id: string;
  code_verifier_enc: string;
  redirect_uri: string;
  created_at: string;
  expires_at: string;
}

export function consumeOAuthFlow(provider: OAuthProvider, state: string): { flow: OAuthFlowRow; verifier: string } | null {
  if (!state) return null;
  const row = qGet<OAuthFlowRow>('SELECT * FROM oauth_flows WHERE state_hash = ?', hashToken(state));
  if (!row) return null;
  qRun('DELETE FROM oauth_flows WHERE state_hash = ?', row.state_hash);
  if (row.provider !== provider) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;
  return { flow: row, verifier: decryptSecret(row.code_verifier_enc) };
}

async function tokenRequest(provider: OAuthProvider, form: URLSearchParams): Promise<any> {
  const cfg = getOAuthConfig(provider);
  const res = await fetch(META[provider].tokenUrl(cfg.tenant || 'common'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: form.toString(),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    console.warn(`[oauth] ${provider} token endpoint returned HTTP ${res.status}`);
    throw new HttpError(502, 'OAUTH_TOKEN_FAILED', `Could not complete sign-in with ${cfg.name}. Try connecting again.`);
  }
  const json: any = await res.json().catch(() => null);
  if (!json || typeof json.access_token !== 'string' || !json.access_token) {
    throw new HttpError(502, 'OAUTH_TOKEN_FAILED', `Could not complete sign-in with ${cfg.name}. Try connecting again.`);
  }
  return json;
}

function tokenExpiry(expiresIn: unknown): string {
  const seconds = Number(expiresIn);
  const ms = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 3_600_000;
  return new Date(Date.now() + ms).toISOString();
}

async function fetchIdentity(provider: OAuthProvider, accessToken: string): Promise<{ id: string | null; email: string | null }> {
  try {
    if (provider === 'google') {
      const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) return { id: null, email: null };
      const j: any = await res.json().catch(() => ({}));
      return { id: typeof j.sub === 'string' ? j.sub : null, email: typeof j.email === 'string' ? j.email : null };
    }
    const res = await fetch('https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return { id: null, email: null };
    const j: any = await res.json().catch(() => ({}));
    return { id: typeof j.id === 'string' ? j.id : null, email: typeof (j.mail || j.userPrincipalName) === 'string' ? (j.mail || j.userPrincipalName) : null };
  } catch {
    return { id: null, email: null };
  }
}

export interface OAuthConnectionRow {
  id: string;
  name: string;
  provider: string;
  account_email: string | null;
  external_account_id: string | null;
  access_token_enc: string | null;
  refresh_token_enc: string | null;
  token_expires_at: string | null;
  scope: string | null;
  last_sync_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  version: number;
}

export async function createOAuthConnection(
  provider: OAuthProvider,
  flow: OAuthFlowRow,
  verifier: string,
  code: string,
): Promise<{ connectionId: string; email: string | null }> {
  const cfg = getOAuthConfig(provider);
  const form = new URLSearchParams({
    client_id: cfg.client_id,
    client_secret: cfg.client_secret,
    code,
    grant_type: 'authorization_code',
    redirect_uri: flow.redirect_uri,
    code_verifier: verifier,
  });
  const token = await tokenRequest(provider, form);
  const identity = await fetchIdentity(provider, token.access_token);
  const ts = nowIso();
  const connectionId = newId();
  const accountEmail = identity.email;
  const name = `${oauthProviderName(provider)}${accountEmail ? ` · ${accountEmail}` : ''}`.slice(0, 120);
  qRun(
    `INSERT INTO caldav_connections
      (id, name, url, username, password_enc, provider, account_email, external_account_id,
       access_token_enc, refresh_token_enc, token_expires_at, scope, last_sync_at, last_error, created_at, updated_at, version)
     VALUES (?, ?, '', ?, '', ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, 1)`,
    connectionId,
    name,
    accountEmail || '',
    provider,
    accountEmail,
    identity.id,
    encryptSecret(token.access_token),
    token.refresh_token ? encryptSecret(String(token.refresh_token)) : null,
    tokenExpiry(token.expires_in),
    typeof token.scope === 'string' ? token.scope : cfg.scopes.join(' '),
    ts,
    ts,
  );
  return { connectionId, email: accountEmail };
}

export async function getValidAccessToken(conn: OAuthConnectionRow): Promise<string> {
  const provider = conn.provider;
  if (!isOAuthProvider(provider)) throw badRequest('This connection does not use OAuth sign-in.');
  const cfg = getOAuthConfig(provider);
  const expires = conn.token_expires_at ? new Date(conn.token_expires_at).getTime() : 0;
  if (conn.access_token_enc && expires > Date.now() + 60_000) {
    return decryptSecret(conn.access_token_enc);
  }
  if (!conn.refresh_token_enc) {
    throw new HttpError(409, 'OAUTH_REAUTH_REQUIRED', `${cfg.name} authorization has expired. Reconnect it in Admin → Calendars.`);
  }
  const form = new URLSearchParams({
    client_id: cfg.client_id,
    client_secret: cfg.client_secret,
    refresh_token: decryptSecret(conn.refresh_token_enc),
    grant_type: 'refresh_token',
  });
  if (provider === 'microsoft') form.set('scope', cfg.scopes.join(' '));
  let token: any;
  try {
    token = await tokenRequest(provider, form);
  } catch (err) {
    console.warn(`[oauth] ${provider} token refresh failed:`, err instanceof Error ? err.message : err);
    throw new HttpError(409, 'OAUTH_REAUTH_REQUIRED', `${cfg.name} authorization expired. Reconnect it in Admin → Calendars.`);
  }
  const ts = nowIso();
  const accessEnc = encryptSecret(String(token.access_token));
  const refreshEnc = token.refresh_token ? encryptSecret(String(token.refresh_token)) : conn.refresh_token_enc;
  const expiresAt = tokenExpiry(token.expires_in);
  qRun(
    `UPDATE caldav_connections
     SET access_token_enc = ?, refresh_token_enc = ?, token_expires_at = ?, scope = COALESCE(?, scope), updated_at = ?, version = version + 1
     WHERE id = ?`,
    accessEnc,
    refreshEnc,
    expiresAt,
    typeof token.scope === 'string' ? token.scope : null,
    ts,
    conn.id,
  );
  // Keep the in-memory row fresh for the rest of this request.
  conn.access_token_enc = accessEnc;
  conn.refresh_token_enc = refreshEnc;
  conn.token_expires_at = expiresAt;
  return String(token.access_token);
}

function validHexColor(value: unknown, fallback = '#0E8F8B'): string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.trim()) ? value.trim() : fallback;
}

export interface RemoteCalendarOption {
  id: string;
  name: string;
  color: string;
  primary: boolean;
  timezone: string | null;
}

function assertAllowedPagingUrl(url: string, prefix: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new HttpError(502, 'OAUTH_LIST_FAILED', 'The calendar provider returned an invalid page link.');
  }
  if (parsed.protocol !== 'https:' || !url.startsWith(prefix)) {
    throw new HttpError(502, 'OAUTH_LIST_FAILED', 'The calendar provider returned an unexpected page link.');
  }
  return url;
}

export async function listRemoteCalendars(conn: OAuthConnectionRow): Promise<RemoteCalendarOption[]> {
  if (!isOAuthProvider(conn.provider)) throw badRequest('This connection does not use OAuth sign-in.');
  const provider = conn.provider;
  const token = await getValidAccessToken(conn);
  const out: RemoteCalendarOption[] = [];
  if (provider === 'google') {
    let pageToken = '';
    for (let page = 0; page < 20; page++) {
      const params = new URLSearchParams({ maxResults: '250', minAccessRole: 'reader' });
      if (pageToken) params.set('pageToken', pageToken);
      const res = await fetch(`https://www.googleapis.com/calendar/v3/users/me/calendarList?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new HttpError(502, 'OAUTH_LIST_FAILED', `Google Calendar returned HTTP ${res.status}. Check the connection and try again.`);
      const json: any = await res.json().catch(() => ({}));
      for (const item of json.items || []) {
        if (!item || typeof item.id !== 'string') continue;
        out.push({
          id: item.id,
          name: String(item.summaryOverride || item.summary || item.id).slice(0, 120),
          color: validHexColor(item.backgroundColor),
          primary: !!item.primary,
          timezone: typeof item.timeZone === 'string' ? item.timeZone : null,
        });
      }
      pageToken = typeof json.nextPageToken === 'string' ? json.nextPageToken : '';
      if (!pageToken) break;
    }
    return out;
  }
  let next: string | null = 'https://graph.microsoft.com/v1.0/me/calendars?$top=100';
  for (let page = 0; page < 20 && next; page++) {
    const res = await fetch(next, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new HttpError(502, 'OAUTH_LIST_FAILED', `Microsoft 365 returned HTTP ${res.status}. Check the connection and try again.`);
    const json: any = await res.json().catch(() => ({}));
    for (const item of json.value || []) {
      if (!item || typeof item.id !== 'string') continue;
      out.push({
        id: item.id,
        name: String(item.name || 'Calendar').slice(0, 120),
        color: validHexColor(item.hexColor),
        primary: !!item.isDefaultCalendar,
        timezone: null,
      });
    }
    next = typeof json['@odata.nextLink'] === 'string' ? assertAllowedPagingUrl(json['@odata.nextLink'], 'https://graph.microsoft.com/') : null;
  }
  return out;
}
