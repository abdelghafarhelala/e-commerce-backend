/**
 * Building the `changes` of an audit line (Phase 8, Step 7).
 *
 * Secrets are never written, whatever the caller passes: a field below
 * becomes the word "changed". (A bcrypt hash is a secret too: with it, an
 * attacker can guess the password offline.)
 */
const SECRET_FIELDS = new Set([
  'password',
  'newPassword',
  'token',
  'refreshToken',
  'accessToken',
  'tokenHash',
]);

export type Changes = Record<string, unknown>;

/** True for {} and Object.create(null): not a Mongoose document, Date, Map... */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/**
 * Plain JSON-like data, compared the way an admin would: dates, ids, maps
 * and Mongoose (sub)documents by content. Never walks into a Mongoose
 * document's internals (they lead to the database client: an endless loop).
 */
function plain(value: unknown): unknown {
  if (value === undefined) return null;
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Map) return plain(Object.fromEntries(value));
  if (Array.isArray(value)) return value.map(plain);
  if ('toHexString' in value) {
    return (value as { toHexString(): string }).toHexString();
  }
  if (!isPlainObject(value)) {
    const toObject = (value as { toObject?: () => unknown }).toObject;
    return typeof toObject === 'function'
      ? plain(toObject.call(value))
      : // Something else (a Buffer, a class): its type, never its insides.
        Object.prototype.toString.call(value);
  }
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, plain(v)]),
  );
}

/**
 * The fields that really changed: { field: { from, to } }. Only the fields
 * listed in `after` are looked at (what the request tried to change); a value
 * sent again unchanged is not a change.
 */
export function changesBetween(before: object, after: object): Changes {
  const old = before as Record<string, unknown>;
  const changes: Changes = {};
  for (const [field, next] of Object.entries(after)) {
    if (next === undefined) continue;
    if (SECRET_FIELDS.has(field)) {
      changes[field] = 'changed';
      continue;
    }
    const from = plain(old[field]);
    const to = plain(next);
    if (JSON.stringify(from) !== JSON.stringify(to)) {
      changes[field] = { from, to };
    }
  }
  return changes;
}

/** Last wall: removes secrets from facts passed as-is (deep). */
export function withoutSecrets(value: unknown): unknown {
  const data = plain(value);
  if (Array.isArray(data)) return data.map(withoutSecrets);
  if (isPlainObject(data)) {
    return Object.fromEntries(
      Object.entries(data).map(([k, v]) => [
        k,
        SECRET_FIELDS.has(k) ? 'changed' : withoutSecrets(v),
      ]),
    );
  }
  return data;
}
