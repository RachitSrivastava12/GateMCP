import type { AuthenticatedAdmin, AuthenticatedAgent } from '../auth/types.js';

declare global {
  namespace Express {
    interface Locals {
      requestId?: string;
      /** Set only by requireAdmin. */
      admin?: AuthenticatedAdmin;
      /** Set only by requireAgent. */
      agent?: AuthenticatedAgent;
      /**
       * Set only by requireAgent: the hash of the presented API key, so the
       * gateway can confirm the same key is still valid right before
       * forwarding a call. Never sent to clients or logged.
       */
      agentKeyHash?: string;
    }
  }
}

export {};
