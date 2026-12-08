import type { Migration } from './runner';

/**
 * Triggers stored "queued" as their last run's status and never updated it. From now on each
 * trigger points at its last run (`lastRunId`) and copies that run's status as it changes; this
 * fills the pointer for existing triggers from their newest run and copies its current status.
 * Triggers that already have a pointer are left alone, so running it again changes nothing.
 */
export const triggerLastRun: Migration = {
  id: '0003-trigger-last-run',
  description: "Point each trigger at its newest run and copy that run's current status",
  async up({ db }) {
    const triggers = db.connection.collection('triggers');
    const runs = db.connection.collection('runs');
    const cursor = triggers.find(
      { $or: [{ lastRunId: { $exists: false } }, { lastRunId: null }] },
      { projection: { _id: 1, workspaceId: 1 } },
    );
    for await (const trigger of cursor) {
      // Index { workspaceId, triggerId, createdAt }.
      const [newest] = await runs
        .find({ workspaceId: trigger.workspaceId, triggerId: trigger._id })
        .sort({ createdAt: -1 })
        .limit(1)
        .project<{
          _id: unknown;
          status: string;
          statusVersion?: number;
          scheduledFor?: Date | null;
          createdAt: Date;
        }>({ status: 1, statusVersion: 1, scheduledFor: 1, createdAt: 1 })
        .toArray();
      await triggers.updateOne(
        { _id: trigger._id, $or: [{ lastRunId: { $exists: false } }, { lastRunId: null }] },
        newest
          ? {
              $set: {
                lastRunId: newest._id,
                lastRunVersion: newest.statusVersion ?? 0,
                lastRunStatus: newest.status,
                lastFiredAt: newest.scheduledFor ?? newest.createdAt,
              },
            }
          : { $set: { lastRunId: null, lastRunVersion: 0 } },
      );
    }
  },
};
