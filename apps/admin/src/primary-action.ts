/**
 * The one action an open article's state is waiting on, which the article
 * panel puts in its footer. Every other action stays in the panel body.
 */
export type PrimaryAction = 'retry' | 'approve' | 'cancel' | 'republish';

export function primaryAction(status: string, stage: string): PrimaryAction | null {
  switch (status) {
    case 'failed':
    case 'timed_out':
    case 'cancelled':
      return 'retry';
    case 'waiting_approval':
      return 'approve';
    case 'running':
    case 'queued':
      return 'cancel';
    case 'done':
      return stage === 'done' ? 'republish' : null;
    default:
      return null;
  }
}
