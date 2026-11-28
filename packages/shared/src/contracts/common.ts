import { z } from 'zod';

export const idSchema = z.string().min(1).max(64);
export const isoDateTimeSchema = z.iso.datetime();
export const tagsSchema = z.array(z.string().trim().min(1).max(40)).max(20);

/** Standard list query parameters. */
export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
  search: z.string().trim().max(200).optional(),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

/** Standard paginated list envelope. */
export function paginatedSchema<TItem extends z.ZodType>(item: TItem) {
  return z.object({
    items: z.array(item),
    total: z.number().int().nonnegative(),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
  });
}

export interface Paginated<TItem> {
  items: TItem[];
  total: number;
  page: number;
  pageSize: number;
}

/** Reference to another entity, with a display name. */
export const entityRefSchema = z.object({ id: idSchema, name: z.string() });
export type EntityRef = z.infer<typeof entityRefSchema>;
