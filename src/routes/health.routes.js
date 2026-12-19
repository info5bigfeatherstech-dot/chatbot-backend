import { Router } from 'express';
import { getDatabaseStatus } from '../config/database.js';
import { getRedisStatus } from '../config/redis.js';

const router = Router();

router.get('/', (_req, res) => {
  const db = getDatabaseStatus();
  const redis = getRedisStatus();
  const ok = db.connected;

  res.status(ok ? 200 : 503).json({
    success: ok,
    data: {
      status: ok ? 'ok' : 'degraded',
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      database: db,
      redis,
    },
  });
});

export default router;
