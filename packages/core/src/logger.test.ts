import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger } from './logger';

function captureLogger() {
  const lines: Record<string, unknown>[] = [];
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      for (const line of String(chunk).split('\n').filter(Boolean)) lines.push(JSON.parse(line));
      callback();
    },
  });
  const logger = createLogger({ service: 'test', level: 'debug', destination });
  return { logger, lines };
}

describe('createLogger', () => {
  it('writes structured JSON with service and level labels', () => {
    const { logger, lines } = captureLogger();
    logger.info({ runId: 'r1' }, 'hello');
    expect(lines[0]).toMatchObject({ service: 'test', level: 'info', runId: 'r1', msg: 'hello' });
    expect(typeof lines[0]?.time).toBe('string');
  });

  it('redacts sensitive fields', () => {
    const { logger, lines } = captureLogger();
    logger.info(
      { password: 'p@ss', user: { apiKey: 'sk-123', token: 't' }, mongoUri: 'mongodb://a:b@h' },
      'creds',
    );
    const serialized = JSON.stringify(lines[0]);
    expect(serialized).not.toContain('p@ss');
    expect(serialized).not.toContain('sk-123');
    expect(serialized).not.toContain('mongodb://a:b@h');
    expect(serialized).toContain('[REDACTED]');
  });

  it('strips credentials from messages and error stacks', () => {
    const { logger, lines } = captureLogger();
    logger.warn('could not reach mongodb+srv://admin:topsecret@cluster0.example.net');
    logger.error(
      { err: new Error('auth failed for mongodb://admin:topsecret@db:27017') },
      'connection error',
    );
    const serialized = JSON.stringify(lines);
    expect(serialized).not.toContain('topsecret');
    expect(serialized).toContain('cluster0.example.net');
  });
});
