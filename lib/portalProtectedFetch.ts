import { PORTAL_PROTECTED_TABLES } from './portalBusinessTables';

/** Preserve PostgREST requests while requiring the same-origin verified cookie. */
export function createPortalProtectedFetch(
  supabaseUrl: string,
  fetcher: typeof fetch = (input, init) => globalThis.fetch(input, init),
): typeof fetch {
  const origin = new URL(supabaseUrl).origin;
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const match = /^\/rest\/v1\/([a-z][a-z_]+)$/.exec(url.pathname);
    if (url.origin !== origin || !match) return fetcher(input, init);
    // A future unregistered table must not silently escape the authenticated gateway.
    if (!PORTAL_PROTECTED_TABLES.includes(match[1]))
      return new Response(JSON.stringify({ code: 'PORTAL_TABLE_UNAVAILABLE', message: '此資料來源尚未開放。' }), {
        status: 404,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      });
    const original = new Request(input, init);
    const headers = new Headers();
    for (const name of ['accept', 'content-type', 'prefer', 'range', 'range-unit']) {
      const value = original.headers.get(name);
      if (value) headers.set(name, value);
    }
    const method = original.method;
    const response = await fetcher(`/api/portal/v1/data/${match[1]}${url.search}`, {
      method,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal: original.signal,
      ...(!['GET', 'HEAD'].includes(method) ? { body: await original.text() } : {}),
    });
    if (response.status === 401 && !original.signal.aborted && typeof window !== 'undefined')
      window.dispatchEvent(new Event('icc-portal-session-expired'));
    return response;
  };
}
