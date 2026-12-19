import type { OrderDocument, OrderStatus } from '../orders/orders.models';

/** After completion, either side can still dispute for this long (if the creator has not been paid). */
export const COMPLETED_DISPUTE_DAYS = 7;
/** Statuses where work is under way; completed orders also qualify within the window above. */
export const DISPUTE_IN_WORK: OrderStatus[] = ['in_progress', 'draft_submitted', 'revision_requested', 'approved'];

/** Whether the brand or creator can open a dispute on the order now. */
export function canOpenDispute(order: Pick<OrderDocument, 'status' | 'completedAt' | 'payout' | 'dispute'>, now = new Date()): boolean {
  if (order.dispute?.status === 'open') return false;
  if (DISPUTE_IN_WORK.includes(order.status)) return true;
  return (
    order.status === 'completed' &&
    !order.payout?.payoutId &&
    Boolean(order.completedAt) &&
    now.getTime() - order.completedAt!.getTime() <= COMPLETED_DISPUTE_DAYS * 24 * 60 * 60 * 1000
  );
}
