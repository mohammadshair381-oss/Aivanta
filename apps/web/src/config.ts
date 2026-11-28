import { parseWebEnv } from './env';

/** Runtime configuration, validated once at startup. */
export const config = parseWebEnv(import.meta.env);
