// The audit log page (P11-05): filter by actor, action, resource and date, and export as CSV.
import { redactValue } from '@triggerx/core';
import type { AuditEventDoc, AuditQuery, Repositories } from '@triggerx/db';
import type { AuditEvent, AuditQueryInput } from '@triggerx/shared';
import type { Response } from 'express';
import type { AuthContext } from '../../http/auth-context';

type Actor = NonNullable<AuditEvent['actor']>;

const CSV_COLUMNS = [
  'time',
  'actor_email',
  'actor_name',
  'action',
  'outcome',
  'resource',
  'resource_id',
  'ip',
  'details',
];

/** Quote a CSV cell; cells that a spreadsheet would run as a formula are prefixed with a quote. */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function createAuditLogService({ repos }: { repos: Repositories }) {
  const ctx = (auth: AuthContext) => ({ workspaceId: auth.workspaceId });

  const toQuery = (q: AuditQueryInput): AuditQuery => ({
    actorUserId: q.actor,
    action: q.action || undefined,
    targetType: q.resource || undefined,
    targetId: q.resourceId || undefined,
    from: q.from ? new Date(q.from) : undefined,
    to: q.to ? new Date(q.to) : undefined,
  });

  /** Names for the actors on a page: members first, then anyone who has since left. */
  async function actors(auth: AuthContext, events: AuditEventDoc[]): Promise<Map<string, Actor>> {
    const map = new Map<string, Actor>();
    for (const m of await repos.identity.listMembers(ctx(auth))) {
      map.set(m.user._id.toString(), { id: m.user._id.toString(), name: m.user.name, email: m.user.email });
    }
    const missing = [
      ...new Set(events.map((e) => e.actorUserId?.toString()).filter((id): id is string => !!id)),
    ].filter((id) => !map.has(id));
    for (const id of missing) {
      const user = await repos.identity.findUserById(id);
      if (user) map.set(id, { id, name: user.name, email: user.email });
    }
    return map;
  }

  const toEvent = (doc: AuditEventDoc, names: Map<string, Actor>): AuditEvent => {
    const actorId = doc.actorUserId?.toString();
    return {
      id: doc._id.toString(),
      at: doc.createdAt.toISOString(),
      actor: actorId ? (names.get(actorId) ?? { id: actorId, name: 'Deleted user', email: '' }) : null,
      action: doc.action,
      outcome: doc.outcome,
      resource: doc.targetType,
      resourceId: doc.targetId,
      ip: doc.ip,
      metadata: redactValue(doc.metadata ?? {}) as Record<string, unknown>,
    };
  };

  return {
    async page(auth: AuthContext, q: AuditQueryInput & { page: number; pageSize: number }) {
      const { items, total } = await repos.auditQuery.page(ctx(auth), toQuery(q), q.page, q.pageSize);
      const names = await actors(auth, items);
      return { items: items.map((e) => toEvent(e, names)), total, page: q.page, pageSize: q.pageSize };
    },

    /** Streams every matching event as CSV (oldest first). */
    async exportCsv(auth: AuthContext, q: AuditQueryInput, res: Response) {
      const names = await actors(auth, []);
      res.status(200);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="triggerx-audit-${new Date().toISOString().slice(0, 10)}.csv"`,
      );
      res.setHeader('Cache-Control', 'no-store');
      res.write(`${CSV_COLUMNS.join(',')}\r\n`);
      for await (const doc of repos.auditQuery.stream(ctx(auth), toQuery(q))) {
        const actorId = doc.actorUserId?.toString();
        const actor = actorId ? (names.get(actorId) ?? (await actors(auth, [doc])).get(actorId)) : undefined;
        if (actor && actorId) names.set(actorId, actor);
        const event = toEvent(doc, names);
        const row = [
          event.at,
          actor?.email ?? '',
          actor?.name ?? (actorId ? 'Deleted user' : ''),
          event.action,
          event.outcome,
          event.resource ?? '',
          event.resourceId ?? '',
          event.ip ?? '',
          Object.keys(event.metadata).length ? JSON.stringify(event.metadata) : '',
        ];
        res.write(`${row.map(csvCell).join(',')}\r\n`);
      }
      res.end();
    },
  };
}

export type AuditLogService = ReturnType<typeof createAuditLogService>;
