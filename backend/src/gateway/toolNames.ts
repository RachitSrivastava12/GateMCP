import { TOOL_NAME_PATTERN } from '../policy/authorize.js';

/**
 * Separator between a server's namespace and an upstream tool name in the
 * gateway's tool names, e.g. "crm__get_customer". Namespaces may not contain
 * it (enforced by validation and by a database CHECK constraint).
 */
export const NAMESPACE_SEPARATOR = '__';

/** Mirrors the McpServer namespace constraint. */
const NAMESPACE_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;

/** Longest gateway tool name considered: a 32-character namespace, "__" and a 128-character tool. */
const MAX_GATEWAY_TOOL_NAME = 32 + NAMESPACE_SEPARATOR.length + 128;

export function gatewayToolName(namespace: string, toolName: string): string {
  return `${namespace}${NAMESPACE_SEPARATOR}${toolName}`;
}

export interface ToolNameCandidate {
  namespace: string;
  toolName: string;
}

/**
 * Every way of reading `name` as namespace + "__" + upstream tool name where
 * both parts are well formed. Usually there is one; a namespace ending in
 * "_" can make several readings possible (server "crm" with tool "_x" and
 * server "crm_" with tool "x" are both "crm___x"). The caller must refuse a
 * name that matches more than one registered server, never pick one.
 */
export function toolNameCandidates(name: string): ToolNameCandidate[] {
  if (name.length > MAX_GATEWAY_TOOL_NAME) return [];
  const candidates: ToolNameCandidate[] = [];
  let index = name.indexOf(NAMESPACE_SEPARATOR);
  while (index !== -1) {
    const namespace = name.slice(0, index);
    const toolName = name.slice(index + NAMESPACE_SEPARATOR.length);
    if (
      NAMESPACE_PATTERN.test(namespace) &&
      !namespace.includes(NAMESPACE_SEPARATOR) &&
      TOOL_NAME_PATTERN.test(toolName)
    ) {
      candidates.push({ namespace, toolName });
    }
    index = name.indexOf(NAMESPACE_SEPARATOR, index + 1);
  }
  return candidates;
}
