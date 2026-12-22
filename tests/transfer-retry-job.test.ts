import { describe, expect, it } from 'vitest';
import { registerTransferRetryJob, TRANSFER_RETRY_JOB } from '../src/split/transfer-retry-job.js';
import type { SplitOrchestrator } from '../src/split/split-orchestrator.js';

describe('pending transfer retry job', () => {
  it('registers a worker and schedules it every minute', async () => {
    const calls: Array<{ method: string; name: string; cron?: string }> = [];
    const boss = {
      work: async (name: string): Promise<string> => { calls.push({ method: 'work', name }); return 'worker'; },
      schedule: async (name: string, cron: string): Promise<void> => { calls.push({ method: 'schedule', name, cron }); },
    };
    const split = { retryPendingTransfers: async () => ({ checked: 0, initiated: 0, alreadyKnown: 0 }) } as unknown as SplitOrchestrator;
    await registerTransferRetryJob(boss as never, split);
    expect(calls).toEqual([
      { method: 'work', name: TRANSFER_RETRY_JOB },
      { method: 'schedule', name: TRANSFER_RETRY_JOB, cron: '* * * * *' },
    ]);
  });
});
