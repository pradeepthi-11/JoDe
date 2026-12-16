const FIRESTORE_BASE_ORIGIN = 'https://firestore.googleapis.com/v1';

export class FirestoreRestError extends Error {
  constructor(message, code = 'firestore-error', status = 502) {
    super(message);
    this.name = 'FirestoreRestError';
    this.code = code;
    this.status = status;
  }
}

export function encodeFirestoreValue(value) {
  if (value === null || value === undefined) {
    return { nullValue: null };
  }
  if (value instanceof Date) {
    return { timestampValue: value.toISOString() };
  }
  if (typeof value === 'boolean') {
    return { booleanValue: value };
  }
  if (typeof value === 'number') {
    if (Number.isInteger(value)) {
      return { integerValue: String(value) };
    }
    return { doubleValue: value };
  }
  if (typeof value === 'string') {
    return { stringValue: value };
  }
  if (Array.isArray(value)) {
    return {
      arrayValue: {
        values: value.map((item) => encodeFirestoreValue(item)),
      },
    };
  }
  if (typeof value === 'object') {
    const fields = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        fields[k] = encodeFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  throw new FirestoreRestError(
    'Unsupported field value type for Firestore encoding.',
    'encoding-error',
    400
  );
}

export function encodeFirestoreFields(obj) {
  const fields = {};
  for (const [key, val] of Object.entries(obj || {})) {
    if (val !== undefined) {
      fields[key] = encodeFirestoreValue(val);
    }
  }
  return fields;
}

export function decodeFirestoreValue(val) {
  if (!val || typeof val !== 'object') return null;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('stringValue' in val) return val.stringValue;
  if ('arrayValue' in val) {
    const items = Array.isArray(val.arrayValue?.values)
      ? val.arrayValue.values
      : [];
    return items.map((item) => decodeFirestoreValue(item));
  }
  if ('mapValue' in val) {
    const fields = val.mapValue?.fields || {};
    const out = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return null;
}

export function decodeFirestoreDocument(docJson, databaseRootName) {
  if (!docJson || typeof docJson.name !== 'string') {
    return null;
  }
  const prefix = `${databaseRootName}/documents/`;
  const path = docJson.name.startsWith(prefix)
    ? docJson.name.slice(prefix.length)
    : docJson.name;
  const parts = path.split('/');
  const id = parts[parts.length - 1] || '';
  const data = {};
  for (const [k, v] of Object.entries(docJson.fields || {})) {
    data[k] = decodeFirestoreValue(v);
  }
  return {
    exists: true,
    id,
    path,
    data,
    createTime: docJson.createTime || null,
    updateTime: docJson.updateTime || null,
  };
}

/**
 * Lightweight Firestore REST v1 client using Cloudflare Worker fetch() + OAuth2 Bearer token.
 * Never logs Authorization headers or raw service-account credentials.
 */
export function createFirestoreRestClient({
  projectId,
  getAccessToken,
  fetchImpl = globalThis.fetch,
}) {
  if (!projectId) {
    throw new FirestoreRestError(
      'Missing Firebase project ID for Firestore client.',
      'missing-project-id',
      500
    );
  }

  const databaseRootName = `projects/${projectId}/databases/(default)`;
  const documentsBaseUrl = `${FIRESTORE_BASE_ORIGIN}/${databaseRootName}/documents`;

  function fullDocName(docPath) {
    const cleanPath = String(docPath || '').replace(/^\/+/, '');
    return `${databaseRootName}/documents/${cleanPath}`;
  }

  async function authedFetch(url, init = {}) {
    const token = await getAccessToken();
    return fetchImpl(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(init.headers || {}),
      },
    });
  }

  async function getDocument(docPath) {
    const cleanPath = String(docPath || '').replace(/^\/+/, '');
    const res = await authedFetch(`${documentsBaseUrl}/${cleanPath}`, {
      method: 'GET',
    });
    if (res.status === 404) {
      return { exists: false, id: cleanPath.split('/').pop(), path: cleanPath, data: null };
    }
    if (!res.ok) {
      throw new FirestoreRestError(
        'Failed to read Firestore document.',
        'firestore-read-failed',
        res.status === 403 ? 403 : 502
      );
    }
    const json = await res.json();
    return decodeFirestoreDocument(json, databaseRootName);
  }

  async function batchGetDocuments(docPaths = []) {
    const result = new Map();
    const cleanPaths = Array.from(
      new Set(docPaths.map((p) => String(p || '').replace(/^\/+/, '')).filter(Boolean))
    );
    if (cleanPaths.length === 0) {
      return result;
    }

    const res = await authedFetch(`${documentsBaseUrl}:batchGet`, {
      method: 'POST',
      body: JSON.stringify({
        documents: cleanPaths.map((p) => fullDocName(p)),
      }),
    });
    if (!res.ok) {
      throw new FirestoreRestError(
        'Failed to batch-read Firestore documents.',
        'firestore-batch-read-failed',
        502
      );
    }

    const rows = await res.json();
    if (!Array.isArray(rows)) {
      return result;
    }

    for (const row of rows) {
      if (row.found) {
        const decoded = decodeFirestoreDocument(row.found, databaseRootName);
        if (decoded) {
          result.set(decoded.path, decoded);
        }
      } else if (typeof row.missing === 'string') {
        const prefix = `${databaseRootName}/documents/`;
        const missingPath = row.missing.startsWith(prefix)
          ? row.missing.slice(prefix.length)
          : row.missing;
        result.set(missingPath, {
          exists: false,
          id: missingPath.split('/').pop(),
          path: missingPath,
          data: null,
        });
      }
    }

    return result;
  }

  async function listDocuments(collectionPath, pageSize = 50) {
    const cleanPath = String(collectionPath || '').replace(/^\/+/, '');
    const res = await authedFetch(
      `${documentsBaseUrl}/${cleanPath}?pageSize=${Math.min(100, Math.max(1, pageSize))}`,
      { method: 'GET' }
    );
    if (res.status === 404) {
      return [];
    }
    if (!res.ok) {
      throw new FirestoreRestError(
        'Failed to list Firestore documents.',
        'firestore-list-failed',
        502
      );
    }
    const json = await res.json();
    const docs = Array.isArray(json?.documents) ? json.documents : [];
    return docs
      .map((d) => decodeFirestoreDocument(d, databaseRootName))
      .filter(Boolean);
  }

  async function runQuery(structuredQuery, parentSubpath = '') {
    const cleanParent = String(parentSubpath || '').replace(/^\/+/, '');
    const targetUrl = cleanParent
      ? `${documentsBaseUrl}/${cleanParent}:runQuery`
      : `${documentsBaseUrl}:runQuery`;

    const res = await authedFetch(targetUrl, {
      method: 'POST',
      body: JSON.stringify({ structuredQuery }),
    });
    if (!res.ok) {
      throw new FirestoreRestError(
        'Failed to query Firestore documents.',
        'firestore-query-failed',
        502
      );
    }

    const rows = await res.json();
    if (!Array.isArray(rows)) return [];
    const docs = [];
    for (const row of rows) {
      if (row?.document) {
        const decoded = decodeFirestoreDocument(row.document, databaseRootName);
        if (decoded) docs.push(decoded);
      }
    }
    return docs;
  }

  async function commit(writes = []) {
    if (!Array.isArray(writes) || writes.length === 0) {
      return { writeResults: [] };
    }

    const res = await authedFetch(`${documentsBaseUrl}:commit`, {
      method: 'POST',
      body: JSON.stringify({ writes }),
    });
    if (res.status === 409 || res.status === 412) {
      throw new FirestoreRestError(
        'Document changed concurrently; please retry.',
        'firestore-conflict',
        409
      );
    }
    if (!res.ok) {
      throw new FirestoreRestError(
        'Failed to commit Firestore write.',
        'firestore-commit-failed',
        res.status === 403 ? 403 : 502
      );
    }
    return res.json();
  }

  function makeSetWrite(docPath, fieldsObj, serverTimeFields = [], currentDocument = undefined) {
    const write = {
      update: {
        name: fullDocName(docPath),
        fields: encodeFirestoreFields(fieldsObj),
      },
    };
    if (serverTimeFields.length > 0) {
      write.updateTransforms = serverTimeFields.map((fieldPath) => ({
        fieldPath,
        setToServerValue: 'REQUEST_TIME',
      }));
    }
    if (currentDocument) {
      write.currentDocument = currentDocument;
    }
    return write;
  }

  function makeUpdateWrite(
    docPath,
    fieldsObj,
    updateFieldPaths = [],
    serverTimeFields = [],
    currentDocument = undefined
  ) {
    const write = {
      update: {
        name: fullDocName(docPath),
        fields: encodeFirestoreFields(fieldsObj),
      },
      updateMask: {
        fieldPaths: updateFieldPaths,
      },
    };
    if (serverTimeFields.length > 0) {
      write.updateTransforms = serverTimeFields.map((fieldPath) => ({
        fieldPath,
        setToServerValue: 'REQUEST_TIME',
      }));
    }
    if (currentDocument) {
      write.currentDocument = currentDocument;
    }
    return write;
  }

  function makeDeleteWrite(docPath, currentDocument = undefined) {
    const write = {
      delete: fullDocName(docPath),
    };
    if (currentDocument) {
      write.currentDocument = currentDocument;
    }
    return write;
  }

  return {
    getDocument,
    batchGetDocuments,
    listDocuments,
    runQuery,
    commit,
    makeSetWrite,
    makeUpdateWrite,
    makeDeleteWrite,
  };
}
