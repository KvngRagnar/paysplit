import { describe, expect, it } from 'vitest';
import { startTransferRetryScheduler, TRANSFER_RETRY_JOB, PAY_CYCLE_JOB, type SchedulerErrorFields } from '../src/split/transfer-retry-job.js';
import type { SplitOrchestrator } from '../src/split/split-orchestrator.js';

describe('pending transfer retry job', () => {
  it('starts, creates the queue, registers the worker, then schedules every minute', async () => {
    const calls: Array<{ method: string; name: string; cron?: string }> = [];
    const workers: Array<() => Promise<void>> = [];
    const boss = {
      on: (event: string): void => { calls.push({ method: `on:${event}`, name: '' }); },
      start: async (): Promise<void> => { calls.push({ method: 'start', name: '' }); },
      stop: async (): Promise<void> => { calls.push({ method: 'stop', name: '' }); },
      createQueue: async (name: string): Promise<void> => { calls.push({ method: 'createQueue', name }); },
      work: async (name: string, handler: () => Promise<void>): Promise<string> => { calls.push({ method: 'work', name }); workers.push(handler); return 'worker'; },
      schedule: async (name: string, cron: string): Promise<void> => { calls.push({ method: 'schedule', name, cron }); },
    };
    const split = { retryPendingTransfers: async () => ({ checked: 0, initiated: 0, alreadyKnown: 0 }), runScheduledCycles: async () => 0 } as unknown as SplitOrchestrator;
    const errors: SchedulerErrorFields[] = [];
    await expect(startTransferRetryScheduler(boss as never, split, { error: (fields): void => { errors.push(fields); } })).resolves.toBe(true);
    expect(calls).toEqual([
      { method: 'on:error', name: '' },
      { method: 'start', name: '' },
      { method: 'createQueue', name: TRANSFER_RETRY_JOB },
      { method: 'createQueue', name: PAY_CYCLE_JOB },
      { method: 'work', name: TRANSFER_RETRY_JOB },
      { method: 'schedule', name: TRANSFER_RETRY_JOB, cron: '* * * * *' },
      { method: 'work', name: PAY_CYCLE_JOB },
      { method: 'schedule', name: PAY_CYCLE_JOB, cron: '0 0 * * *' },
    ]);
    expect(errors).toEqual([]);
    await workers[0]?.();
  });

  it('logs and swallows a failed retry run so the next scheduled tick can run', async () => {
    const workers: Array<() => Promise<void>> = [];
    const errors: SchedulerErrorFields[] = [];
    const boss = {
      on: (): void => undefined,
      start: async (): Promise<void> => undefined,
      stop: async (): Promise<void> => undefined,
      createQueue: async (): Promise<void> => undefined,
      work: async (_name: string, handler: () => Promise<void>): Promise<string> => { workers.push(handler); return 'worker'; },
      schedule: async (): Promise<void> => undefined,
    };
    const split = { retryPendingTransfers: async () => { throw new Error('retry repository failure'); }, runScheduledCycles: async () => 0 } as unknown as SplitOrchestrator;
    await startTransferRetryScheduler(boss as never, split, { error: (fields): void => { errors.push(fields); } });
    await expect(workers[0]?.()).resolves.toBeUndefined();
    expect(errors).toEqual([{ errorName: 'Error', errorMessage: 'retry repository failure' }]);
  });

  it('contains start failures and logs only safe name and message fields', async () => {
    const errors: SchedulerErrorFields[] = [];
    const boss = {
      on: (): void => undefined,
      start: async (): Promise<void> => { throw new Error('postgres://user:secret@db.invalid/app'); },
      stop: async (): Promise<void> => undefined,
      createQueue: async (): Promise<void> => undefined,
      work: async (): Promise<string> => 'worker',
      schedule: async (): Promise<void> => undefined,
    };
    const split = { retryPendingTransfers: async () => ({ checked: 0, initiated: 0, alreadyKnown: 0 }), runScheduledCycles: async () => 0 } as unknown as SplitOrchestrator;
    await expect(startTransferRetryScheduler(boss as never, split, { error: (fields): void => { errors.push(fields); } })).resolves.toBe(false);
    expect(errors).toEqual([{ errorName: 'Error', errorMessage: '[REDACTED_CONNECTION_STRING]' }]);
  });

  it('handles the pg-boss error event without throwing or logging connection strings', async () => {
    let listener: ((error: Error) => void) | undefined;
    const errors: SchedulerErrorFields[] = [];
    const boss = {
      on: (_event: string, handler: (error: Error) => void): void => { listener = handler; },
      start: async (): Promise<void> => undefined,
      stop: async (): Promise<void> => undefined,
      createQueue: async (): Promise<void> => undefined,
      work: async (): Promise<string> => 'worker',
      schedule: async (): Promise<void> => undefined,
    };
    const split = { retryPendingTransfers: async () => ({ checked: 0, initiated: 0, alreadyKnown: 0 }), runScheduledCycles: async () => 0 } as unknown as SplitOrchestrator;
    await startTransferRetryScheduler(boss as never, split, { error: (fields): void => { errors.push(fields); } });
    expect(() => listener?.(new Error('postgres://private:password@db.invalid/paysplit'))).not.toThrow();
    expect(errors).toEqual([{ errorName: 'Error', errorMessage: '[REDACTED_CONNECTION_STRING]' }]);
  });
});
