import type { AuditEventInput, Repositories } from '@triggerx/db';
import type { Request } from 'express';

export type AuditLog = ReturnType<typeof createAuditLog>;

/** Records security-relevant actions with the caller's IP and user agent (P3-11). */
export function createAuditLog(repos: Repositories) {
  return {
    async record(
      workspaceId: string | null | undefined,
      req: Request,
      event: Omit<AuditEventInput, 'ip' | 'userAgent'>,
    ): Promise<void> {
      // Before the workspace exists (very first sign-up attempts) there is nowhere to record.
      if (!workspaceId) return;
      await repos.audit.record(
        { workspaceId },
        { ...event, ip: req.ip ?? null, userAgent: req.get('user-agent') ?? null },
      );
    },
  };
}
