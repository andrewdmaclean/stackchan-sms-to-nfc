export class SessionExpired extends Error {}
// No mutation retries: a lost HTTP reply can still mean a successful assignment. Refresh its actual state.
export async function requestAdmin(payload, { fetcher = fetch, timeout = 15000, signal } = {}) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, timeout);
  try {
    const response = await fetcher('/admin/api', { method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-Stackchan-Admin': '1' }, body: JSON.stringify(payload), signal: controller.signal });
    if (response.status === 401) throw new SessionExpired('Your staff session expired. Sign in to continue.');
    let result;
    try { result = await response.json(); } catch { throw new Error('The server returned an unreadable reply. Refresh to check the latest state.'); }
    if (!response.ok) throw new Error(typeof result?.error === 'string' ? result.error : 'The update was not accepted. Refresh and try again.');
    if (!result || !Array.isArray(result.robots) || !Array.isArray(result.requests) || !result.settings || !Number.isFinite(result.now))
      throw new Error('The server returned incomplete status. Refresh to check the latest state.');
    return result;
  } catch (error) {
    if (error instanceof SessionExpired) throw error;
    if (error.name === 'AbortError' || error instanceof TypeError)
      throw new Error(payload.action === 'snapshot' ? 'Cannot reach booth control. Check this tablet’s connection, then refresh.' : 'The reply did not arrive. The update may have succeeded. Refresh to check before trying again.');
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
