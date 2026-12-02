export type Role = 'super_admin' | 'reviewer' | 'finance' | 'support';
export type Operator = { id: string; username: string; role: Role };
export type AdminRow = Record<string, unknown>;
export type AdminPage = { items: AdminRow[]; next_cursor: string | null };
export type AdminApi = <T>(path: string, body?: unknown, method?: string) => Promise<T>;

export class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function send<T>(
  path: string,
  token = '',
  body?: unknown,
  method?: string,
): Promise<T> {
  const response = await fetch(`/api/v1/admin/${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = (await response.json().catch(() => null)) as {
    data: T;
    code: number;
    message: string;
  } | null;
  if (!response.ok || result?.code !== 0) {
    throw new RequestError(response.status, result?.message ?? '暂时无法连接管理服务');
  }
  return result.data;
}
