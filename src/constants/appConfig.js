/**
 * Centralized public runtime configuration (no secrets).
 * Defaults to the deployed JoDe Render backend URL; override via
 * EXPO_PUBLIC_JODE_WORKER_URL in `.env.local` if pointing elsewhere.
 */
export const DEFAULT_BACKEND_URL = 'https://jode-d9sq.onrender.com';

export function getWorkerBaseUrl() {
  const raw =
    typeof process !== 'undefined' &&
    process.env &&
    process.env.EXPO_PUBLIC_JODE_WORKER_URL
      ? process.env.EXPO_PUBLIC_JODE_WORKER_URL
      : DEFAULT_BACKEND_URL;
  return String(raw || '').trim().replace(/\/+$/, '');
}

export function isWorkerPushConfigured() {
  return Boolean(getWorkerBaseUrl());
}
