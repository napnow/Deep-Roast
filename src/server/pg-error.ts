type PgErrorLike = {
  code?: unknown;
  message?: unknown;
  constraint?: unknown;
  detail?: unknown;
  table?: unknown;
  cause?: unknown;
};

const MAX_CAUSE_DEPTH = 8;

function collectErrorChain(err: unknown): PgErrorLike[] {
  const chain: PgErrorLike[] = [];
  const seen = new Set<unknown>();
  let current: unknown = err;

  while (
    typeof current === "object" &&
    current !== null &&
    !seen.has(current) &&
    chain.length < MAX_CAUSE_DEPTH
  ) {
    seen.add(current);
    const node = current as PgErrorLike;
    chain.push(node);
    current = node.cause;
  }

  return chain;
}

export function hasPgErrorCode(err: unknown, code: string): boolean {
  return collectErrorChain(err).some((node) => node.code === code);
}

export function isPgUniqueViolation(
  err: unknown,
  names: string[] = [],
): boolean {
  const chain = collectErrorChain(err);
  if (!chain.some((node) => node.code === "23505")) return false;
  if (names.length === 0) return true;

  const text = chain
    .flatMap((node) => [
      node.message,
      node.constraint,
      node.detail,
      node.table,
    ])
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" ");

  return names.some((name) => text.includes(name));
}

export function isPgMissingRelation(err: unknown): boolean {
  return hasPgErrorCode(err, "42P01");
}
