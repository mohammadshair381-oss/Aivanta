import type { Database } from './connection';

export interface IndexReport {
  model: string;
  collection: string;
  /** Indexes declared in a schema but missing in the database before this run. */
  created: string[];
  /** Indexes present in the database but no longer declared (only dropped with `prune`). */
  extraneous: string[];
  dropped: string[];
}

const describeIndex = (spec: unknown): string => (typeof spec === 'string' ? spec : JSON.stringify(spec));

/**
 * Create every declared index (idempotent). Extraneous indexes are reported and only dropped
 * when `prune` is true — dropping indexes on Atlas requires explicit user approval.
 */
export async function ensureIndexes(db: Database, options: { prune?: boolean } = {}): Promise<IndexReport[]> {
  const reports: IndexReport[] = [];
  for (const model of Object.values(db.connection.models)) {
    await model.createCollection().catch((err: unknown) => {
      // 48 = NamespaceExists: the collection is already there.
      if ((err as { code?: number }).code !== 48) throw err;
    });
    const before = await model.diffIndexes();
    await model.createIndexes();
    let dropped: string[] = [];
    if (options.prune && before.toDrop.length > 0) {
      dropped = (await model.syncIndexes()).map(describeIndex);
    }
    reports.push({
      model: model.modelName,
      collection: model.collection.collectionName,
      created: before.toCreate.map(describeIndex),
      extraneous: options.prune ? [] : before.toDrop.map(describeIndex),
      dropped,
    });
  }
  return reports;
}

/** True when every declared index exists and nothing extraneous is present. */
export async function indexesInSync(db: Database): Promise<boolean> {
  for (const model of Object.values(db.connection.models)) {
    const diff = await model.diffIndexes();
    if (diff.toCreate.length > 0 || diff.toDrop.length > 0) return false;
  }
  return true;
}
