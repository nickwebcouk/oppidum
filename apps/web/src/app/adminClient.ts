import { toast } from './toast';

export function getCsrf(): string {
  try {
    const m = document.cookie.match(/(?:^|;\s*)oppidum_csrf=([^;]+)/);
    return m ? decodeURIComponent(m[1]!) : '';
  } catch {
    return '';
  }
}

export async function adminApi<T = any>(
  path: string,
  opts: { method?: string; body?: any } = {},
): Promise<{ ok: boolean; status: number; data: T }> {
  const { method = 'GET', body } = opts;
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && method !== 'HEAD') headers['x-csrf-token'] = getCsrf();
  try {
    const res = await fetch(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const data = (await res.json().catch(() => ({}))) as T;
    if (res.status === 401) window.dispatchEvent(new Event('oppidum-admin-unauthorized'));
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: { error: 'Couldn’t reach Oppidum.' } as any };
  }
}

export function apiError(data: any, fallback = 'Something went wrong.'): string {
  if (!data) return fallback;
  if (data.error) return data.error;
  if (Array.isArray(data.issues) && data.issues.length) return data.issues.map((i: any) => i.message).join(' ');
  return fallback;
}

export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied to clipboard', 'success');
  } catch {
    toast('Select the field and copy it manually.', 'info');
  }
}
