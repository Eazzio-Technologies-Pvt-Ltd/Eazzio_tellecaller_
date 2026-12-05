// API Base URL configuration
// In development, Vite proxy handles /api/* -> localhost:5000
// In production, we use the Render backend URL as fallback
const API_BASE_URL = import.meta.env.VITE_API_URL || '';

let refreshPromise = null;
let interceptorInstalled = false;
const REFRESH_TOKEN_KEY = 'eazzio_refresh_token';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function refreshAccessToken() {
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    try {
      const origFetch = window.__eazzioOrigFetch || window.fetch.bind(window);
      const storedRefresh = localStorage.getItem(REFRESH_TOKEN_KEY);

      for (let attempt = 0; attempt < 3; attempt++) {
        let res;
        try {
          res = await origFetch(`${API_BASE_URL}/api/auth/refresh`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({
              clientType: 'web',
              ...(storedRefresh ? { refreshToken: storedRefresh } : {})
            }),
          });
        } catch (netErr) {
          if (attempt < 2) {
            await sleep(800 * (attempt + 1));
            continue;
          }
          // Offline / network drop: do NOT log out
          return null;
        }

        const contentType = res.headers.get('content-type') || '';
        const isJson = contentType.includes('application/json');

        if (res.ok && isJson) {
          const data = await res.json();
          if (data.token) {
            localStorage.setItem('token', data.token);
            if (data.refreshToken) {
              localStorage.setItem(REFRESH_TOKEN_KEY, data.refreshToken);
            }
            window.dispatchEvent(new CustomEvent('eazzio-token-refreshed', { detail: { token: data.token, user: data.user } }));
            return data.token;
          }
        }

        // Multi-tab race: another tab just rotated the token
        if (res.status === 409) {
          await sleep(400);
          const latestToken = localStorage.getItem('token');
          if (latestToken) {
            window.dispatchEvent(new CustomEvent('eazzio-token-refreshed', { detail: { token: latestToken } }));
            return latestToken;
          }
          continue;
        }

        // Render cold-start / proxy 5xx or HTML response: retry, never log out
        if (res.status >= 500 || !isJson) {
          if (attempt < 2) {
            await sleep(1000 * (attempt + 1));
            continue;
          }
          return null;
        }

        // Confirmed 401 from refresh endpoint -> session truly invalid/expired
        if (res.status === 401) {
          localStorage.removeItem('token');
          localStorage.removeItem(REFRESH_TOKEN_KEY);
          window.dispatchEvent(new CustomEvent('eazzio-auth-logout'));
        }
        return null;
      }

      return null;
    } catch (err) {
      // Offline / network drop: do NOT log out
      return null;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

export function installFetchInterceptor() {
  if (interceptorInstalled || typeof window === 'undefined') return;
  interceptorInstalled = true;

  const origFetch = window.fetch.bind(window);
  window.__eazzioOrigFetch = origFetch;

  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const isApiCall = url.includes('/api/');
    const isAuthBypass =
      url.includes('/api/auth/login') ||
      url.includes('/api/auth/refresh') ||
      url.includes('/api/auth/logout');

    if (!isApiCall) {
      return origFetch(input, init);
    }

    const nextInit = { ...init, credentials: 'include' };
    const method = (nextInit.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const canRetryTransient = method === 'GET' || method === 'HEAD';

    let res;
    for (let attempt = 0; attempt < (canRetryTransient ? 3 : 1); attempt++) {
      try {
        res = await origFetch(input instanceof Request ? input.clone() : input, nextInit);
        if (canRetryTransient && res.status >= 500 && attempt < 2) {
          await sleep(800 * (attempt + 1));
          continue;
        }
        break;
      } catch (err) {
        if (canRetryTransient && attempt < 2) {
          await sleep(800 * (attempt + 1));
          continue;
        }
        throw err;
      }
    }

    if (res && res.status === 401 && !isAuthBypass) {
      const newToken = await refreshAccessToken();
      if (newToken) {
        const headers = new Headers(nextInit.headers || (input instanceof Request ? input.headers : undefined));
        headers.set('Authorization', `Bearer ${newToken}`);
        res = await origFetch(input instanceof Request ? input.clone() : input, { ...nextInit, headers });
      }
    }

    return res;
  };
}

installFetchInterceptor();

export default API_BASE_URL;
