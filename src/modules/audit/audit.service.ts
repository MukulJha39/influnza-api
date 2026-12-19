import type { Request } from 'express';
import { AuditLogModel } from './auditLog.model';

export interface AuditEntry {
  action: string;
  actorId?: string;
  actorRole?: string;
  targetType?: string;
  targetId?: string;
  outcome?: 'success' | 'failure';
  metadata?: Record<string, unknown>;
}

/**
 * Records an audit event. Audit failures are logged but never break the
 * request that triggered them.
 */
export async function audit(entry: AuditEntry, req?: Request): Promise<void> {
  try {
    await AuditLogModel.create({
      ...entry,
      outcome: entry.outcome ?? 'success',
      ip: req?.ip,
      userAgent: req?.get('user-agent')?.slice(0, 300),
    });
  } catch (error) {
    console.error('[audit] failed to write audit log', error);
  }
}
