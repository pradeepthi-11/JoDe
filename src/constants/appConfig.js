/**
 * Centralized public runtime configuration (no secrets).
 * Set EXPO_PUBLIC_JODE_WORKER_URL in `.env` when pointing a native build
 * to your Cloudflare Worker endpoint.
 */
export function getWorkerBaseUrl() {
  const raw =
    typeof process !== 'undefined' && process.env
      ? process.env.EXPO_PUBLIC_JODE_WORKER_URL
      : '';
  return String(raw || '').trim().replace(/\/+$/, '');
}

export function isWorkerPushConfigured() {
  return Boolean(getWorkerBaseUrl());
}
