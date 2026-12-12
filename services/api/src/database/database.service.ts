import { Inject, Injectable, OnApplicationShutdown, Optional } from '@nestjs/common';
import { Pool, PoolClient, QueryResult } from 'pg';
import { MetricsService } from '../observability/metrics.service';
import { DATABASE_POOL } from './database.constants';

@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  constructor(
    @Inject(DATABASE_POOL) private readonly pool: Pool,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  async query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values: unknown[] = [],
  ): Promise<QueryResult<T>> {
    const startedAt = Date.now();
    let outcome: 'success' | 'error' = 'success';
    try {
      return await this.pool.query<T>(text, values);
    } catch (error) {
      outcome = 'error';
      throw error;
    } finally {
      this.metrics?.recordDatabaseOperation('query', outcome, Date.now() - startedAt);
    }
  }

  async acquireAuthorizationReadLock(): Promise<{ client: PoolClient; release: () => Promise<void> }> {
    const client = await this.pool.connect();
    let acquired = false;
    let released = false;
    try {
      // Session-level shared locks stay held after the query returns. The caller
      // must release this lease when its protected stream finishes or is aborted.
      await client.query("SELECT pg_advisory_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
      acquired = true;
      return {
        client,
        release: async () => {
          if (released) return;
          released = true;
          try {
            if (acquired) {
              await client.query("SELECT pg_advisory_unlock_shared(hashtextextended('momentia.sync.authorization', 0))");
            }
          } catch (error) {
            // Never return a session with a possibly-held advisory lock to the pool.
            client.release(error as Error);
            throw error;
          }
          client.release();
        },
      };
    } catch (error) {
      client.release(error as Error);
      throw error;
    }
  }

  async transaction<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
    const startedAt = Date.now();
    let outcome: 'success' | 'error' = 'success';
    let client: PoolClient | undefined;
    let discardClient = false;
    try {
      client = await this.pool.connect();
      await client.query('BEGIN');
      const result = await operation(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      outcome = 'error';
      if (client) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // A connection that cannot roll back must not be returned to the pool.
          discardClient = true;
        }
      }
      throw error;
    } finally {
      if (client) {
        if (discardClient) client.release(new Error('PostgreSQL transaction rollback failed.'));
        else client.release();
      }
      this.metrics?.recordDatabaseOperation('transaction', outcome, Date.now() - startedAt);
    }
  }

  async ping(): Promise<void> {
    const startedAt = Date.now();
    let outcome: 'success' | 'error' = 'success';
    try {
      await this.pool.query('SELECT 1');
    } catch (error) {
      outcome = 'error';
      throw error;
    } finally {
      this.metrics?.recordDatabaseOperation('ping', outcome, Date.now() - startedAt);
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
