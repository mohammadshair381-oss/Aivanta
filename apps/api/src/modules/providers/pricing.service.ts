// Settings → Pricing (P4-08): the editable table used to estimate costs. Stored as one workspace
// setting; prices are USD per million tokens and costs are computed as integer micro-USD.
import type { Repositories } from '@triggerx/db';
import { DEFAULT_PRICING } from '@triggerx/providers';
import type { PricingTable, UpdatePricingTable } from '@triggerx/shared';
import type { Request } from 'express';
import type { AuthContext } from '../../http/auth-context';
import type { AuditLog } from '../audit';

export const PRICING_KEY = 'pricing';

interface StoredPricing {
  entries: PricingTable['entries'];
  updatedAt: string;
}

export function createPricingService({
  repos,
  audit,
  now = () => new Date(),
}: {
  repos: Repositories;
  audit: AuditLog;
  now?: () => Date;
}) {
  const ctx = (auth: AuthContext) => ({ workspaceId: auth.workspaceId });

  async function get(auth: AuthContext): Promise<PricingTable> {
    const stored = await repos.settings.get<StoredPricing | null>(ctx(auth), PRICING_KEY, null);
    return stored
      ? { entries: stored.entries, updatedAt: stored.updatedAt }
      : { entries: DEFAULT_PRICING.map((entry) => ({ ...entry })), updatedAt: null };
  }

  return {
    get,
    async update(auth: AuthContext, input: UpdatePricingTable, req: Request): Promise<PricingTable> {
      const value: StoredPricing = { entries: input.entries, updatedAt: now().toISOString() };
      await repos.settings.set(ctx(auth), PRICING_KEY, value, auth.userId);
      await audit.record(auth.workspaceId, req, {
        actorUserId: auth.userId,
        action: 'pricing.update',
        outcome: 'success',
        targetType: 'setting',
        targetId: PRICING_KEY,
        metadata: { entries: input.entries.length },
      });
      return get(auth);
    },
  };
}

export type PricingService = ReturnType<typeof createPricingService>;
