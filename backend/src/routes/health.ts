import { Router } from 'express';

export type DatabaseCheck = () => Promise<void>;

export function createHealthRouter(checkDatabase: DatabaseCheck): Router {
  const router = Router();

  router.get('/health', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const timestamp = new Date().toISOString();
    try {
      await checkDatabase();
      res.json({ status: 'ok', timestamp, database: 'ok' });
    } catch {
      // Connection details and driver errors are deliberately not exposed.
      res.status(503).json({ status: 'unavailable', timestamp, database: 'unavailable' });
    }
  });

  return router;
}
