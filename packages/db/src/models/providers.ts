// AI provider connections (Phase 4). The API key is stored only as an AES-256-GCM payload produced
// by `Keyring` in @triggerx/core; it is excluded from queries unless explicitly selected.
import { Schema, type Types } from 'mongoose';
import { workspaceScoped } from './workspace-scope';

export const PROVIDER_TYPES = [
  'openai',
  'anthropic',
  'gemini',
  'openrouter',
  'openai_compatible',
  'mock',
] as const;
export type ProviderTypeName = (typeof PROVIDER_TYPES)[number];

export const PROVIDER_STATUSES = ['ok', 'error', 'untested'] as const;

export interface ProviderDefaultParams {
  temperature: number | null;
  maxTokens: number | null;
  topP: number | null;
}

export interface CachedModel {
  id: string;
  name: string;
}

export interface ProviderConnectionDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  name: string;
  /** Lower-cased name; uniqueness is case-insensitive per workspace. */
  nameKey: string;
  type: ProviderTypeName;
  baseUrl: string | null;
  /** `v1.<keyId>.<iv>.<tag>.<ciphertext>`; never selected by default. */
  encryptedApiKey: string | null;
  keyPreview: string | null;
  defaultModel: string | null;
  defaultParams: ProviderDefaultParams;
  /** Shared limits across workers (Phase 8); null = unlimited. */
  limits: { maxConcurrent: number | null; requestsPerMinute: number | null };
  enabled: boolean;
  status: (typeof PROVIDER_STATUSES)[number];
  lastTestedAt: Date | null;
  lastError: string | null;
  modelsCache: { models: CachedModel[]; fetchedAt: Date } | null;
  createdBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const defaultParamsSchema = new Schema<ProviderDefaultParams>(
  {
    temperature: { type: Number, default: null, min: 0, max: 2 },
    maxTokens: { type: Number, default: null, min: 1, max: 1_000_000 },
    topP: { type: Number, default: null, min: 0, max: 1 },
  },
  { _id: false },
);

const modelsCacheSchema = new Schema(
  {
    models: {
      type: [
        new Schema<CachedModel>(
          {
            id: { type: String, required: true, maxlength: 200 },
            name: { type: String, required: true, maxlength: 200 },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    fetchedAt: { type: Date, required: true },
  },
  { _id: false },
);

export const providerConnectionSchema = new Schema<ProviderConnectionDoc>(
  {
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 80 },
    nameKey: { type: String, required: true, maxlength: 80 },
    type: { type: String, enum: PROVIDER_TYPES, required: true, immutable: true },
    baseUrl: { type: String, default: null, maxlength: 500 },
    encryptedApiKey: { type: String, default: null, select: false, maxlength: 2_000 },
    keyPreview: { type: String, default: null, maxlength: 20 },
    defaultModel: { type: String, default: null, maxlength: 200 },
    defaultParams: { type: defaultParamsSchema, default: () => ({}) },
    limits: {
      type: new Schema(
        {
          maxConcurrent: { type: Number, default: null, min: 1, max: 1_000 },
          requestsPerMinute: { type: Number, default: null, min: 1, max: 100_000 },
        },
        { _id: false },
      ),
      default: () => ({ maxConcurrent: null, requestsPerMinute: null }),
    },
    enabled: { type: Boolean, required: true, default: true },
    status: { type: String, enum: PROVIDER_STATUSES, required: true, default: 'untested' },
    lastTestedAt: { type: Date, default: null },
    lastError: { type: String, default: null, maxlength: 500 },
    modelsCache: { type: modelsCacheSchema, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { collection: 'providerConnections', timestamps: true, minimize: false },
);
providerConnectionSchema.plugin(workspaceScoped);
providerConnectionSchema.index({ workspaceId: 1, nameKey: 1 }, { unique: true });
providerConnectionSchema.index({ workspaceId: 1, createdAt: -1 });
