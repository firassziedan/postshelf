// The code PostShelf Bridge runs inside an instagram.com tab. `chrome.scripting.executeScript` sends each function to the page
// as source text and runs it there in an isolated world, so both functions are self-contained: they import nothing
// and use nothing from this module, only the page's own `location`, `document`, `sessionStorage` and `fetch`. Nothing
// stays behind in the page once they return.
//
// Both first check that the page really is www.instagram.com: the tab was found on Instagram, but it can navigate
// elsewhere (the dashboard itself, say) before the function runs in it. On any other page they read no cookie and send
// nothing.

/**
 * Runs one Instagram API read as Instagram's own web app does: a same-origin GET with the page's cookies and the
 * headers the web app sends. It hands back the answer (status, final URL, whether it was redirected, content type and
 * body, cut at 12 MiB) and the logged-in account (`ds_user_id`, or null when there is none). It never hands back a
 * cookie value other than that account id, nor any header. A request that fails before an answer comes back reads as
 * status 0. Anything that is not an `/api/v1/` path is refused without a request. On a page that is not
 * www.instagram.com it sends nothing and reads no cookie: status 0, no account, and the reason as the body (with no
 * account the server stops every request, as for a logged-out page, until the user's Resume).
 *
 * The request gives up after `REQUEST_TIMEOUT_MS` (25 s), and that too reads as status 0. It has to end first: the job
 * runner stops waiting for this function at 30 s, the server's pacer gives the request up at 30 s, and the bridge hub
 * at 45 s. Once any of them has given up the server may send the next request, and a request still hanging in the
 * page would then run alongside it, breaking "one request to Instagram at a time" (ruling P37). The limit is a
 * constant inside the function because executeScript sends only the function's own source to the page.
 * @param {string} path
 * @returns {Promise<{ response: { status: number, finalUrl: string, redirected: boolean, contentType: string, body: string }, igUserId: string | null }>}
 */
export async function igFetch(path) {
  const INSTAGRAM = 'https://www.instagram.com';
  const REQUEST_TIMEOUT_MS = 25_000;
  const MAX_BODY_CHARS = 12 * 1024 * 1024;
  const MAX_URL_CHARS = 8192;
  const MAX_TYPE_CHARS = 512;
  if (globalThis.location?.origin !== INSTAGRAM) {
    const body = 'PostShelf Bridge sent nothing: the tab is not on www.instagram.com any more.';
    return { response: { status: 0, finalUrl: '', redirected: false, contentType: '', body }, igUserId: null };
  }

  const cookie = (name) => {
    for (const part of String(document.cookie ?? '').split(';')) {
      const at = part.indexOf('=');
      if (at !== -1 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
    }
    return null;
  };

  if (typeof path !== 'string' || !path.startsWith('/api/v1/'))
    throw new Error('PostShelf Bridge only runs reads of the Instagram API.');

  const account = cookie('ds_user_id');
  const igUserId = account !== null && account.length >= 1 && account.length <= 64 ? account : null;
  const csrf = cookie('csrftoken') ?? '';
  let claim = null;
  try {
    claim = sessionStorage.getItem('www-claim-v2');
  } catch {
    claim = null;
  }

  let response;
  try {
    const res = await fetch(path, {
      method: 'GET',
      credentials: 'include',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        'X-IG-App-ID': '936619743392459',
        'X-ASBD-ID': '129477',
        'X-CSRFToken': csrf,
        'X-IG-WWW-Claim': claim ?? '0',
        'X-Requested-With': 'XMLHttpRequest',
        Accept: '*/*',
      },
    });
    const body = await res.text();
    response = {
      status: res.status,
      finalUrl: String(res.url ?? '').slice(0, MAX_URL_CHARS),
      redirected: res.redirected === true,
      contentType: String(res.headers.get('content-type') ?? '').slice(0, MAX_TYPE_CHARS),
      body: body.length > MAX_BODY_CHARS ? body.slice(0, MAX_BODY_CHARS) : body,
    };
  } catch {
    // A network failure, or the time limit: the abort ends the reading of the body too.
    response = { status: 0, finalUrl: '', redirected: false, contentType: '', body: '' };
  }
  return { response, igUserId };
}

/**
 * The logged-in Instagram account (`ds_user_id`) of the page, or null when there is none or the page is not
 * www.instagram.com. It sends no request: PostShelf Bridge uses it to say hello with the account before any job.
 * @returns {string | null}
 */
export function igUserIdOnly() {
  if (globalThis.location?.origin !== 'https://www.instagram.com') return null;
  for (const part of String(document.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at === -1 || part.slice(0, at).trim() !== 'ds_user_id') continue;
    const value = part.slice(at + 1).trim();
    return value.length >= 1 && value.length <= 64 ? value : null;
  }
  return null;
}
