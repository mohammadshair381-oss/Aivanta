// Client-side session state: the CSRF token for state-changing requests and a "session expired"
// signal that the auth guard listens to.

let csrfToken = '';

export function setCsrfToken(token: string): void {
  csrfToken = token;
}

export function getCsrfToken(): string {
  return csrfToken;
}

type Listener = () => void;
const expiredListeners = new Set<Listener>();

/** Called when an authenticated request comes back 401: the server-side session is gone. */
export function notifySessionExpired(): void {
  csrfToken = '';
  for (const listener of expiredListeners) listener();
}

export function onSessionExpired(listener: Listener): () => void {
  expiredListeners.add(listener);
  return () => expiredListeners.delete(listener);
}
