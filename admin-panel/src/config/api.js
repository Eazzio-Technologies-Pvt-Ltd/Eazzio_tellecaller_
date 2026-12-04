// API Base URL configuration
// In development, Vite proxy handles /api/* -> localhost:5000
// In production, we use the Render backend URL as fallback
const API_BASE_URL = import.meta.env.VITE_API_URL || '';

let refreshPromise = null;
let interceptorInstalled = false;

export async function refreshAccessToken() {
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    try {
      const origFetch = window.__eazzioOrigFetch || window.fetch.bind(window);
      const res = await origFetch(`${API_BASE_URL}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ clientType: 'web' }),
      });

      if (res.ok) {
        const data = await res.json();
        if (data.token) {
          localStorage.setItem('token', data.token);
          window.dispatchEvent(new CustomEvent('eazzio-token-refreshed', { detail: { token: data.token, user: data.user } }));
          return data.token;
        }
      }

      if (res.status === 401) {
        localStorage.removeItem('token');
        window.dispatchEvent(new CustomEvent('eazzio-auth-logout'));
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
    let res = await origFetch(input, nextInit);

    if (res.status === 401 && !isAuthBypass) {
      const newToken = await refreshAccessToken();
      if (newToken) {
        const headers = new Headers(nextInit.headers || (input instanceof Request ? input.headers : undefined));
        headers.set('Authorization', `Bearer ${newToken}`);
        res = await origFetch(input, { ...nextInit, headers });
      }
    }

    return res;
  };
}

installFetchInterceptor();

export default API_BASE_URL;
