import type { Types } from 'mongoose';
import type { Database } from '../connection';
import type { CachedModel, ProviderConnectionDoc, ProviderDefaultParams, ProviderTypeName } from '../models';
import { type WorkspaceContext, toObjectId } from './ids';

export class DuplicateProviderNameError extends Error {
  constructor() {
    super('A provider connection with this name already exists');
    this.name = 'DuplicateProviderNameError';
  }
}

/**
 * Additional authenticated data for a connection's encrypted key: a ciphertext copied into another
 * record (or workspace) fails to decrypt.
 */
export const providerKeyAad = (workspaceId: string | Types.ObjectId, connectionId: string | Types.ObjectId) =>
  `providerConnections:${String(workspaceId)}:${String(connectionId)}`;

const isDuplicateKey = (err: unknown) => (err as { code?: number }).code === 11000;

export interface NewProviderConnection {
  /** Pre-generated so the encrypted key can be bound to the record ID. */
  id: Types.ObjectId;
  name: string;
  type: ProviderTypeName;
  baseUrl: string | null;
  encryptedApiKey: string | null;
  keyPreview: string | null;
  defaultModel: string | null;
  defaultParams: ProviderDefaultParams;
  limits?: ProviderConnectionDoc['limits'];
  enabled: boolean;
  createdBy: string | null;
}

export type ProviderConnectionPatch = Partial<
  Pick<
    ProviderConnectionDoc,
    | 'name'
    | 'baseUrl'
    | 'encryptedApiKey'
    | 'keyPreview'
    | 'defaultModel'
    | 'defaultParams'
    | 'limits'
    | 'enabled'
    | 'status'
    | 'lastError'
    | 'lastTestedAt'
    | 'modelsCache'
  >
>;

export function createProviderRepository(db: Database) {
  const { ProviderConnection } = db.models;
  const scope = (ctx: WorkspaceContext) => ({ workspaceId: toObjectId(ctx.workspaceId) });

  return {
    list: (ctx: WorkspaceContext) =>
      ProviderConnection.find(scope(ctx)).sort({ nameKey: 1 }).lean<ProviderConnectionDoc[]>(),

    get: (ctx: WorkspaceContext, id: string) =>
      ProviderConnection.findOne({ ...scope(ctx), _id: toObjectId(id) }).lean<ProviderConnectionDoc>(),

    /** Includes the encrypted key; only for code that is about to call the provider. */
    getWithSecret: (ctx: WorkspaceContext, id: string) =>
      ProviderConnection.findOne({ ...scope(ctx), _id: toObjectId(id) })
        .select('+encryptedApiKey')
        .lean<ProviderConnectionDoc>(),

    async create(ctx: WorkspaceContext, input: NewProviderConnection): Promise<ProviderConnectionDoc> {
      try {
        const doc = await ProviderConnection.create({
          _id: input.id,
          workspaceId: toObjectId(ctx.workspaceId),
          name: input.name,
          nameKey: input.name.trim().toLowerCase(),
          type: input.type,
          baseUrl: input.baseUrl,
          encryptedApiKey: input.encryptedApiKey,
          keyPreview: input.keyPreview,
          defaultModel: input.defaultModel,
          defaultParams: input.defaultParams,
          ...(input.limits ? { limits: input.limits } : {}),
          enabled: input.enabled,
          createdBy: input.createdBy ? toObjectId(input.createdBy) : null,
        });
        const { encryptedApiKey: _omit, ...rest } = doc.toObject();
        return { ...rest, encryptedApiKey: null };
      } catch (err) {
        if (isDuplicateKey(err)) throw new DuplicateProviderNameError();
        throw err;
      }
    },

    async update(
      ctx: WorkspaceContext,
      id: string,
      patch: ProviderConnectionPatch,
    ): Promise<ProviderConnectionDoc | null> {
      const set: Record<string, unknown> = { ...patch };
      if (patch.name !== undefined) set.nameKey = patch.name.trim().toLowerCase();
      try {
        return await ProviderConnection.findOneAndUpdate(
          { ...scope(ctx), _id: toObjectId(id) },
          { $set: set },
          { returnDocument: 'after', runValidators: true },
        ).lean<ProviderConnectionDoc>();
      } catch (err) {
        if (isDuplicateKey(err)) throw new DuplicateProviderNameError();
        throw err;
      }
    },

    async remove(ctx: WorkspaceContext, id: string): Promise<boolean> {
      const result = await ProviderConnection.deleteOne({ ...scope(ctx), _id: toObjectId(id) });
      return result.deletedCount === 1;
    },

    setModelsCache: (ctx: WorkspaceContext, id: string, models: CachedModel[], fetchedAt: Date) =>
      ProviderConnection.updateOne(
        { ...scope(ctx), _id: toObjectId(id) },
        { $set: { modelsCache: { models, fetchedAt } } },
      ),

    /**
     * Key rotation: iterate every connection with a stored key, across all workspaces. This is the
     * only deliberate cross-workspace query; it is used by the `secrets:rotate` command.
     */
    allWithSecrets: () =>
      // Code-authored operator, marked trusted so sanitizeFilter keeps it.
      ProviderConnection.find({ encryptedApiKey: db.mongoose.trusted({ $type: 'string' }) })
        .setOptions({ crossWorkspace: true })
        .select('+encryptedApiKey _id workspaceId')
        .lean<Array<Pick<ProviderConnectionDoc, '_id' | 'workspaceId' | 'encryptedApiKey'>>>()
        .cursor(),

    /** Compare-and-set so a concurrent key change is never overwritten by a rotation. */
    async replaceEncryptedKey(
      ctx: WorkspaceContext,
      id: Types.ObjectId,
      expected: string,
      next: string,
    ): Promise<boolean> {
      const result = await ProviderConnection.updateOne(
        { ...scope(ctx), _id: id, encryptedApiKey: expected },
        { $set: { encryptedApiKey: next } },
      );
      return result.modifiedCount === 1;
    },
  };
}

export type ProviderRepository = ReturnType<typeof createProviderRepository>;
