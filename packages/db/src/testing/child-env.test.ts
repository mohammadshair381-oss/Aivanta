import { afterEach, describe, expect, it } from 'vitest';
import { childProcessEnv } from './child-env';

const touched = ['MONGODB_URI', 'mongodb_db_name', 'LOG_LEVEL', 'TRIGGERX_UNRELATED'];

afterEach(() => {
  for (const key of touched) delete process.env[key];
});

describe('childProcessEnv', () => {
  it('keeps the parent environment but strips TriggerX app variables in any letter case', () => {
    process.env.MONGODB_URI = 'mongodb://parent';
    process.env.mongodb_db_name = 'parent_db';
    process.env.LOG_LEVEL = 'debug';
    process.env.TRIGGERX_UNRELATED = 'kept';

    const env = childProcessEnv({ LOG_LEVEL: 'info' });
    expect(env.MONGODB_URI).toBeUndefined();
    expect(env.mongodb_db_name).toBeUndefined();
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.TRIGGERX_UNRELATED).toBe('kept');
    // System variables survive (whatever their spelling in this shell).
    expect(Object.keys(env).some((key) => key.toUpperCase() === 'PATH')).toBe(true);
  });
});
