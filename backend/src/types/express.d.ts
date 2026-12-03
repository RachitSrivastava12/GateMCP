import type { AuthenticatedAdmin, AuthenticatedAgent } from '../auth/types.js';

declare global {
  namespace Express {
    interface Locals {
      requestId?: string;
      /** Set only by requireAdmin. */
      admin?: AuthenticatedAdmin;
      /** Set only by requireAgent. */
      agent?: AuthenticatedAgent;
    }
  }
}

export {};
