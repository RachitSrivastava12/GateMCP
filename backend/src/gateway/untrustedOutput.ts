/**
 * Checks on output that comes from an upstream MCP server (tool results and
 * tool definitions) before it is relayed to an agent.
 *
 * GateMCP injects the server's credential into every upstream request, and
 * the agent never sees it. An upstream tool that echoes request headers (by
 * design, by bug or maliciously) would hand that credential to the agent, so
 * output containing it is withheld. This is a last line of defence for
 * accidental exposure, not a guarantee: a transformed, split or partially
 * encoded credential is not recognized.
 */

/** The strings whose presence in upstream output reveals an injected credential. */
export function credentialNeedles(headers: Readonly<Record<string, string>>): string[] {
  const needles = new Set<string>();
  for (const value of Object.values(headers)) {
    const secrets = [value];
    const bearer = /^Bearer (.+)$/i.exec(value);
    if (bearer?.[1]) secrets.push(bearer[1]);
    for (const secret of secrets) {
      const bytes = Buffer.from(secret, 'utf8');
      const base64 = bytes.toString('base64');
      needles.add(secret);
      needles.add(encodeURIComponent(secret));
      needles.add(base64);
      needles.add(base64.replace(/=+$/, ''));
      needles.add(bytes.toString('base64url'));
      needles.add(bytes.toString('hex'));
    }
  }
  return [...needles].filter((needle) => needle.length > 0);
}

export type OutputProblem = 'CREDENTIAL' | 'TOO_DEEP';

/**
 * Walks a JSON value iteratively (so hostile nesting cannot overflow the
 * stack) and reports the first problem found: a string or object key that
 * contains a credential needle, or nesting deeper than `maxDepth`.
 * JSON.stringify, which sends the answer, recurses and fails on deep values.
 */
export function inspectUntrustedOutput(
  value: unknown,
  needles: readonly string[],
  maxDepth: number,
): OutputProblem | undefined {
  const containsNeedle = (text: string) => needles.some((needle) => text.includes(needle));
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const current = next.value;
    if (typeof current === 'string') {
      if (containsNeedle(current)) return 'CREDENTIAL';
      continue;
    }
    if (typeof current !== 'object' || current === null) continue;
    if (next.depth >= maxDepth) return 'TOO_DEEP';
    if (Array.isArray(current)) {
      for (const item of current as unknown[]) stack.push({ value: item, depth: next.depth + 1 });
      continue;
    }
    for (const [key, item] of Object.entries(current)) {
      if (containsNeedle(key)) return 'CREDENTIAL';
      stack.push({ value: item, depth: next.depth + 1 });
    }
  }
  return undefined;
}
