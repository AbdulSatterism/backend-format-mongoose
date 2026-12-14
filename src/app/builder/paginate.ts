import { Model, trusted } from 'mongoose';
import { z } from 'zod';

const MAX_LIMIT = 100;

/**
 * Query-string schema for list endpoints. `sortable` is an allow-list, so
 * clients cannot sort by unindexed or private fields.
 */
export const listQuerySchema = <const T extends [string, ...string[]]>(
  sortable: T,
) =>
  z.object({
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(10),
    searchTerm: z.string().trim().max(100).optional(),
    sortBy: z.enum(sortable).default(sortable[0] as T[number]),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
  });

export type ListQuery = z.infer<ReturnType<typeof listQuerySchema>>;

const escapeRegex = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Paginated, searchable, sorted read. `select` lists the public fields. */
export const paginate = async <T>(
  model: Model<T>,
  query: ListQuery,
  options: { searchable: string[]; select: string },
) => {
  const { page, limit, searchTerm, sortBy, sortOrder } = query;
  const filter = searchTerm
    ? {
        $or: options.searchable.map(field => ({
          [field]: trusted({ $regex: escapeRegex(searchTerm), $options: 'i' }),
        })),
      }
    : {};
  const direction = sortOrder === 'asc' ? 1 : -1;

  const [data, total_data] = await Promise.all([
    model
      .find(filter)
      // _id breaks ties, so rows never repeat or vanish between pages.
      .sort({ [sortBy]: direction, _id: direction })
      .skip((page - 1) * limit)
      .limit(limit)
      .select(options.select)
      .lean()
      .maxTimeMS(5_000),
    model.countDocuments(filter).maxTimeMS(5_000),
  ]);

  return {
    data,
    meta: {
      page,
      limit,
      total_data,
      total_data_page: Math.ceil(total_data / limit),
    },
  };
};
