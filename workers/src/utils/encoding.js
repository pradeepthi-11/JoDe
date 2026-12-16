const BASE64URL_REGEX = /^[A-Za-z0-9_-]+$/;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * Encodes raw bytes as unpadded Base64URL.
 */
export function bytesToBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

/**
 * Encodes a UTF-8 string as unpadded Base64URL.
 */
export function utf8ToBase64Url(text) {
  return bytesToBase64Url(textEncoder.encode(String(text)));
}

/**
 * Decodes an unpadded Base64URL segment into raw bytes, rejecting malformed encodings.
 */
export function base64UrlToBytes(segment) {
  if (typeof segment !== 'string' || !BASE64URL_REGEX.test(segment)) {
    throw new Error('Malformed Base64URL segment.');
  }
  const rem = segment.length % 4;
  if (rem === 1) {
    throw new Error('Invalid Base64URL length.');
  }
  const padded = segment
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(segment.length + (rem === 0 ? 0 : 4 - rem), '=');

  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Decodes a Base64URL-encoded JSON JWT segment safely.
 */
export function decodeBase64UrlJson(segment) {
  const bytes = base64UrlToBytes(segment);
  const jsonText = textDecoder.decode(bytes);
  const parsed = JSON.parse(jsonText);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('JWT segment did not decode to a JSON object.');
  }
  return parsed;
}
