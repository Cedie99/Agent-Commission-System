import { Global, Injectable, Logger, Module, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { waitUntil } from '@vercel/functions';
import { randomUUID } from 'node:crypto';
import PgBoss from 'pg-boss';

export const QUEUES = {
  IMPORT_VALIDATE: 'import-validate',
  RUN_COMPUTE: 'run-compute',
  MASTER_VALIDATE: 'master-data-validate',
} as const;
export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

type Handler<T> = (data: T) => Promise<void>;

/**
 * Inline jobs: on Vercel (no process stays up to poll a queue) a job runs in the function that sent it, after the
 * response, kept alive with waitUntil until it ends or the function's maxDuration cuts it off (see stuck-batches.ts).
 * Same contract as pg-boss here: one attempt, the handler marks its entity FAILED on error. JOBS_MODE=inline forces it.
 */
export const INLINE_JOBS = Boolean(process.env.VERCEL) || process.env.JOBS_MODE === 'inline';

/** Thin wrapper over pg-boss (same Postgres; no Redis), or inline jobs on Vercel. */
@Injectable()
export class JobsService implements OnModuleInit, OnApplicationShutdown {
  private readonly log = new Logger(JobsService.name);
  private boss?: PgBoss;
  private ready: Promise<void> = Promise.resolve();
  private readonly handlers = new Map<QueueName, Handler<never>>();

  onModuleInit() {
    if (INLINE_JOBS) {
      this.log.log('jobs run inline (waitUntil)');
      return;
    }
    // pg-boss needs a session connection (advisory locks), not Supabase's transaction pooler.
    const boss = new PgBoss({ connectionString: process.env.DIRECT_URL ?? process.env.DATABASE_URL!, schema: 'pgboss' });
    this.boss = boss;
    boss.on('error', (e) => this.log.error(e));
    this.ready = (async () => {
      await boss.start();
      for (const q of Object.values(QUEUES)) await boss.createQueue(q);
      this.log.log('pg-boss started');
    })();
    return this.ready;
  }

  async onApplicationShutdown() {
    await this.boss?.stop({ graceful: true, wait: true }).catch(() => undefined);
  }

  async send<T extends object>(queue: QueueName, data: T): Promise<string | null> {
    if (INLINE_JOBS) {
      const handler = this.handlers.get(queue) as Handler<T> | undefined;
      if (!handler) throw new Error(`No worker registered for ${queue}`);
      const id = randomUUID();
      waitUntil(
        handler(data).catch((e: unknown) => {
          this.log.error(`job ${queue} ${id} failed: ${e instanceof Error ? e.stack : String(e)}`);
        }),
      );
      return id;
    }
    await this.ready;
    return this.boss!.send(queue, data, { retryLimit: 0, expireInSeconds: 60 * 30 });
  }

  /** Register a worker. Errors are logged; the handler is responsible for marking its entity FAILED. */
  async work<T extends object>(queue: QueueName, handler: Handler<T>) {
    if (INLINE_JOBS) {
      this.handlers.set(queue, handler as Handler<never>);
      return;
    }
    await this.ready;
    await this.boss!.work<T>(queue, { pollingIntervalSeconds: 1 }, async (jobs) => {
      for (const job of jobs) {
        try {
          await handler(job.data);
        } catch (e) {
          this.log.error(`job ${queue} ${job.id} failed: ${e instanceof Error ? e.stack : String(e)}`);
          throw e;
        }
      }
    });
  }
}

@Global()
@Module({ providers: [JobsService], exports: [JobsService] })
export class JobsModule {}
