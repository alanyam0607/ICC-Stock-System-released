/** Route identity-bearing tables through the verified server session. Other reads keep their existing path. */
export function createPortalProtectedFetch(supabaseUrl: string, fetcher: typeof fetch = fetch): typeof fetch {
  const origin = new URL(supabaseUrl).origin;
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const match = /^\/rest\/v1\/(users|branches|tutor_invites)$/.exec(url.pathname);
    if (url.origin !== origin || !match) return fetcher(input, init);
    const original = new Request(input, init);
    const headers = new Headers();
    for (const name of ['accept', 'content-type', 'prefer', 'range', 'range-unit']) {
      const value = original.headers.get(name); if (value) headers.set(name, value);
    }
    const method = original.method;
    const response = await fetcher(`/api/portal/v1/data/${match[1]}${url.search}`, {
      method, headers, credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: original.signal,
      ...(!['GET', 'HEAD'].includes(method) ? { body: await original.text() } : {}),
    });
    if (response.status === 401 && !original.signal.aborted && typeof window !== 'undefined') window.dispatchEvent(new Event('icc-portal-session-expired'));
    return response;
  };
}
