// @triggerx/queue: the backend-agnostic JobQueue interface (P8-17) and its MongoDB implementation
// (P8-01, P8-07). Only this package may access the `jobs` collection (CLAUDE.md §2.3 rule 8,
// enforced by the boundary check). The contract suite is exported from `@triggerx/queue/contract`.
export * from './types';
export {
  JOBS_COLLECTION,
  createMongoJobQueue,
  ensureQueueIndexes,
  type MongoJobQueueOptions,
} from './mongo-queue';
