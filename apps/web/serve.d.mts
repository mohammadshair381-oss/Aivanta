// Types for serve.mjs (the dependency-free production server for the built app).
export function startWebServer(options: {
  dist: string;
  host?: string;
  port?: number;
}): Promise<{ port: number; close: () => Promise<void> }>;
