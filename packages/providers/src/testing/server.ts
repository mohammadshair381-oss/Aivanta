import { setupServer } from 'msw/node';

/** Shared msw server; tests add per-case handlers with `server.use(...)`. */
export const server = setupServer();
