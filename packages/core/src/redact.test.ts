import { describe, expect, it } from 'vitest';
import { describeMongoHost, redactConnectionString, redactText } from './redact';

describe('redactConnectionString', () => {
  it('hides credentials in mongodb+srv URIs', () => {
    expect(redactConnectionString('mongodb+srv://admin:S3cr3t!@cluster0.abc.mongodb.net/triggerx')).toBe(
      'mongodb+srv://***:***@cluster0.abc.mongodb.net/triggerx',
    );
  });

  it('hides user-only credentials and leaves credential-free URIs alone', () => {
    expect(redactConnectionString('mongodb://user@host:27017')).toBe('mongodb://***:***@host:27017');
    expect(redactConnectionString('mongodb://127.0.0.1:27017/x')).toBe('mongodb://127.0.0.1:27017/x');
  });
});

describe('redactText', () => {
  it('redacts URIs embedded in free text and known secrets', () => {
    const text = 'connect failed for mongodb://bob:hunter22@db.example.com:27017 using key sk-ABCDEF';
    const result = redactText(text, ['sk-ABCDEF']);
    expect(result).not.toContain('hunter22');
    expect(result).not.toContain('bob');
    expect(result).not.toContain('sk-ABCDEF');
    expect(result).toContain('db.example.com');
  });
});

describe('describeMongoHost', () => {
  it('returns only the host list', () => {
    expect(describeMongoHost('mongodb+srv://u:p@cluster0.abc.mongodb.net/db?retryWrites=true')).toBe(
      'cluster0.abc.mongodb.net',
    );
    expect(describeMongoHost('mongodb://127.0.0.1:27017,127.0.0.1:27018/?replicaSet=rs')).toBe(
      '127.0.0.1:27017,127.0.0.1:27018',
    );
  });
});
