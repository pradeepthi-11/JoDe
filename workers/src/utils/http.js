const SECURITY_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

/**
 * Returns a JSON HTTP response with strict non-cacheable security headers.
 */
export function jsonResponse(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

/**
 * Reads an optional JSON request body safely without failing on empty bodies.
 */
export async function readOptionalJsonBody(request, maxBytes = 16384) {
  const rawText = await request.text();
  if (!rawText || !rawText.trim()) {
    return { ok: true, data: {} };
  }
  if (rawText.length > maxBytes) {
    return { ok: false, error: 'Request body exceeds allowed size.' };
  }
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'Request body must be a JSON object.' };
    }
    return { ok: true, data: parsed };
  } catch {
    return { ok: false, error: 'Malformed JSON request body.' };
  }
}
