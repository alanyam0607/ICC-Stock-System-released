/** Small test-only evaluator for PostgREST filters emitted by the real SDK. */
export function splitPostgrestLogic(value: string): string[] {
  const parts: string[] = [];
  let depth = 0,
    quoted = false,
    escaped = false,
    start = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') quoted = false;
      continue;
    }
    if (c === '"') quoted = true;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === ',' && depth === 0) {
      parts.push(value.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(value.slice(start));
  return parts;
}
export function matchesPostgrestTerm(row: Record<string, any>, term: string): boolean {
  if (term.startsWith('and('))
    return splitPostgrestLogic(term.slice(4, -1)).every((x) => matchesPostgrestTerm(row, x));
  if (term.startsWith('or('))
    return splitPostgrestLogic(term.slice(3, -1)).some((x) => matchesPostgrestTerm(row, x));
  const dot = term.indexOf('.'),
    field = term.slice(0, dot),
    rest = term.slice(dot + 1),
    opEnd = rest.indexOf('.'),
    op = rest.slice(0, opEnd);
  const raw = rest.slice(opEnd + 1),
    value = raw.startsWith('"') ? JSON.parse(raw) : raw,
    actual = row[field];
  if (op === 'eq') return String(actual) === value;
  if (op === 'in')
    return splitPostgrestLogic(raw.slice(1, -1))
      .map((x) => (x.startsWith('"') ? JSON.parse(x) : x))
      .includes(String(actual));
  if (op === 'gte') return actual >= value;
  if (op === 'lte') return actual <= value;
  if (op === 'lt') return actual < value;
  if (op === 'like') {
    const pattern = String(value)
      .split(/[%*]/)
      .map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*');
    return typeof actual === 'string' && new RegExp(`^${pattern}$`).test(actual);
  }
  throw new Error(`Unsupported test predicate ${term}`);
}
