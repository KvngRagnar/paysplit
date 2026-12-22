import type { PgBoss } from 'pg-boss';
import type { SplitOrchestrator } from './split-orchestrator.js';

export const TRANSFER_RETRY_JOB = 'retry-pending-transfers';

export const registerTransferRetryJob = async (boss: Pick<PgBoss, 'work' | 'schedule'>, split: SplitOrchestrator): Promise<void> => {
  await boss.work(TRANSFER_RETRY_JOB, async () => split.retryPendingTransfers());
  await boss.schedule(TRANSFER_RETRY_JOB, '* * * * *');
};
