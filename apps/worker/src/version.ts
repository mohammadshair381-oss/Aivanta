import packageJson from '../package.json' with { type: 'json' };

export const WORKER_VERSION: string = packageJson.version;
