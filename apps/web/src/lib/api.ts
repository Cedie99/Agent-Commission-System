import { getSession, setSession } from './auth';

export const API_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://localhost:3000';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body: unknown,
  ) {
    super(message);
  }
}

function messageOf(body: unknown, fallback: string): string {
  if (body && typeof body === 'object') {
    const b = body as { message?: unknown; issues?: { path: string; message: string }[] };
    if (b.issues?.length) return b.issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; ');
    if (typeof b.message === 'string') return b.message;
    if (Array.isArray(b.message)) return b.message.join('; ');
  }
  return fallback;
}

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const s = getSession();
  if (s) headers.set('authorization', `Bearer ${s.token}`);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(init.json);
  }
  const res = await fetch(`${API_URL}${path}`, { ...init, headers, body });
  if (res.status === 401 && !path.startsWith('/auth/login')) {
    setSession(null);
    window.location.href = '/login';
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) throw new ApiError(res.status, messageOf(data, `${res.status} ${res.statusText}`), data);
  return data as T;
}

/** Download an authenticated file (e.g. an error report). */
export async function download(path: string, fallbackName: string) {
  const s = getSession();
  const res = await fetch(`${API_URL}${path}`, { headers: s ? { authorization: `Bearer ${s.token}` } : {} });
  if (!res.ok) throw new ApiError(res.status, `Download failed (${res.status})`, null);
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

type UploadTarget = { mode: 'disk' } | { mode: 'storage'; key: string; uploadUrl: string };

/**
 * Uploads a file to an API endpoint that reads it (imports, master data). Where the API keeps files in Supabase Storage
 * (always on Vercel, which refuses requests over 4.5 MB), the file goes straight to the bucket and the endpoint gets its
 * key; otherwise it is posted to the endpoint as multipart form data, as before.
 */
export async function uploadFile<T>(path: string, file: File, fields: Record<string, string | undefined> = {}): Promise<T> {
  const target = await api<UploadTarget>(`/files/upload-target?fileName=${encodeURIComponent(file.name)}`);
  if (target.mode === 'disk') {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) fd.append(k, v);
    fd.append('file', file);
    return api<T>(path, { method: 'POST', body: fd });
  }
  const put = await fetch(target.uploadUrl, { method: 'PUT', headers: { 'content-type': file.type || 'application/octet-stream' }, body: file });
  if (!put.ok) {
    const text = await put.text().catch(() => '');
    const tooBig = put.status === 413 || /maximum allowed size|too large/i.test(text);
    throw new ApiError(put.status, tooBig ? 'The file is too large to upload (the limit is 50 MB).' : `Upload failed (${put.status})`, text);
  }
  return api<T>(path, { method: 'POST', json: { ...fields, uploadKey: target.key, fileName: file.name } });
}
