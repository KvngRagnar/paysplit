import type { PgBoss } from 'pg-boss';
import type { SplitOrchestrator } from './split-orchestrator.js';

export const TRANSFER_RETRY_JOB = 'retry-pending-transfers';
export const PAY_CYCLE_JOB = 'scheduled-pay-cycles';

export type SchedulerErrorFields = { errorName: string; errorMessage: string };
export interface SchedulerLogger { error(fields: SchedulerErrorFields, message: string): void; }
type BossRuntime = Pick<PgBoss, 'on' | 'start' | 'stop' | 'createQueue' | 'work' | 'schedule'>;

const redactConnectionStrings = (value: string): string => value
  .replace(/\b(?:postgres(?:ql)?|mysql|redis):\/\/[^\s"'<>]+/gi, '[REDACTED_CONNECTION_STRING]')
  .replace(/\bhttps?:\/\/[^/\s:@]+:[^/\s@]+@/gi, '[REDACTED_URL_CREDENTIALS]');

export const schedulerErrorFields = (error: unknown): SchedulerErrorFields => ({
  errorName: redactConnectionStrings(error instanceof Error ? error.name : typeof error),
  errorMessage: redactConnectionStrings(error instanceof Error ? error.message : 'Unknown scheduler error'),
});

export const startTransferRetryScheduler = async (
  boss: BossRuntime,
  split: SplitOrchestrator,
  logger: SchedulerLogger,
): Promise<boolean> => {
  const logError = (error: unknown): void => { logger.error(schedulerErrorFields(error), 'pg-boss error'); };
  boss.on('error', logError);
  try {
    await boss.start();
    await boss.createQueue(TRANSFER_RETRY_JOB);
    await boss.createQueue(PAY_CYCLE_JOB);
    await boss.work(TRANSFER_RETRY_JOB, async () => {
      try {
        await split.retryPendingTransfers();
      } catch (error) {
        logError(error);
      }
    });
    await boss.schedule(TRANSFER_RETRY_JOB, '* * * * *');
    await boss.work(PAY_CYCLE_JOB, async () => {
      try {
        await split.runScheduledCycles(new Date().getUTCDate(), false);
      } catch (error) {
        logError(error);
      }
    });
    await boss.schedule(PAY_CYCLE_JOB, '0 0 * * *');
    return true;
  } catch (error) {
    logError(error);
    try {
      await boss.stop();
    } catch (stopError) {
      logError(stopError);
    }
    return false;
  }
};
