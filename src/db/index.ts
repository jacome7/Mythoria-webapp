import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { createLogger, format, transports } from 'winston';
import { Pool } from 'pg';
import * as schema from './schema';
import { getPoolConfig } from '@/lib/database-config';

// Check if we're in build time
const isBuildTime =
  process.env.NEXT_PHASE === 'phase-production-build' || process.env.NODE_ENV === 'test';

let pool: Pool | null = null;
let dbInstance: ReturnType<typeof drizzle> | null = null;

function initializeDatabase() {
  if (isBuildTime) {
    // During build time, return a mock database instance
    console.log('Build time detected - skipping database initialization');
    return null;
  }

  if (pool) {
    return dbInstance;
  }
  // Create pool with centralized configuration
  pool = new Pool(getPoolConfig());

  // Add connection error handling and monitoring
  pool.on('error', (err) => {
    poolLogger.warn('Idle database connection failed', {
      code: (err as { code?: string }).code?.match(/^[A-Z0-9_]{3,24}$/)?.[0] ?? 'unknown',
      ...poolStats(),
    });
  });
  pool.on('connect', () => {});
  pool.on('acquire', () => {
    // Pool client acquired
  });
  pool.on('remove', () => {
    // Pool client removed
  });

  dbInstance = drizzle(pool, { schema });
  return dbInstance;
}

// Create a proxy that initializes the database lazily
export const db = new Proxy({} as ReturnType<typeof drizzle>, {
  get(target, prop) {
    if (isBuildTime) {
      // During build time, return empty functions to prevent execution
      return () => Promise.resolve([]);
    }

    const instance = initializeDatabase();
    if (!instance) {
      throw new Error('Database not available during build time');
    }

    return instance[prop as keyof typeof instance];
  },
});

const poolLogger = createLogger({ format: format.json(), transports: [new transports.Console()] });
export function poolStats() {
  return {
    total: pool?.totalCount ?? 0,
    idle: pool?.idleCount ?? 0,
    waiting: pool?.waitingCount ?? 0,
  };
}

// Never hold a connection during calls to external services.
export async function withMeasuredConnection<T>(
  query: (connection: NodePgDatabase<Record<string, unknown>>) => Promise<T>,
): Promise<T> {
  initializeDatabase();
  if (!pool) throw new Error('Database unavailable');
  const started = performance.now();
  const client = await pool.connect();
  try {
    const acquisitionMs = Math.round(performance.now() - started);
    if (acquisitionMs >= 500)
      poolLogger.warn('Slow database acquisition', { acquisitionMs, ...poolStats() });
    return await query(drizzle(client));
  } finally {
    client.release();
  }
}
