import { Types } from 'mongoose';

export class InvalidIdError extends Error {
  constructor(value: string) {
    super(`Invalid id: ${value.slice(0, 40)}`);
    this.name = 'InvalidIdError';
  }
}

/** Parse a 24-hex-character id coming from a URL or request body. */
export function toObjectId(value: string | Types.ObjectId): Types.ObjectId {
  if (value instanceof Types.ObjectId) return value;
  if (!/^[a-f0-9]{24}$/i.test(value)) throw new InvalidIdError(value);
  return new Types.ObjectId(value);
}

export function isObjectId(value: string): boolean {
  return /^[a-f0-9]{24}$/i.test(value);
}

/** Context required by every workspace-owned repository operation. */
export interface WorkspaceContext {
  workspaceId: string;
}
