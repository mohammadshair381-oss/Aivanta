// Email from notify nodes (P10-02) through a local SMTP server (never a real mail service).
import type { RunDoc } from '@triggerx/db';
import { DEFAULT_EMAIL_SETTINGS, type EmailSettings } from '@triggerx/shared';
import { Types } from 'mongoose';
import { SMTPServer } from 'smtp-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SecretLoader } from '../engine/secrets';
import { createSmtpMailer } from './mailer';
import { createNodeHandlers } from './nodes';

const received: Array<{ from: string; to: string[]; data: string; user: string | null }> = [];
let server: SMTPServer;
let port = 0;

beforeAll(async () => {
  server = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS'],
    onAuth(auth, _session, callback) {
      if (auth.username === 'bot' && auth.password === 'smtp-pass-123') callback(null, { user: 'bot' });
      else callback(new Error('Invalid username or password'));
    },
    onData(stream, session, callback) {
      let data = '';
      stream.on('data', (chunk: Buffer) => (data += chunk.toString()));
      stream.on('end', () => {
        received.push({
          from: session.envelope.mailFrom ? session.envelope.mailFrom.address : '',
          to: session.envelope.rcptTo.map((r) => r.address),
          data,
          user: (session.user as string | undefined) ?? null,
        });
        callback();
      });
    },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.server.address() as { port: number }).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function mailerWith(settings: EmailSettings, resolve = async () => ['127.0.0.1']) {
  const secrets = {
    load: async (_ctx: unknown, names: Iterable<string>) =>
      Object.fromEntries([...names].map((n) => [n, n === 'SMTP_PASSWORD' ? 'smtp-pass-123' : 'wrong'])),
  } as unknown as SecretLoader;
  const repos = { settings: { get: async () => settings } } as never;
  return createSmtpMailer({ repos, secrets, resolveHost: resolve });
}

const ctx = { workspaceId: new Types.ObjectId().toString() };
const configured: EmailSettings = {
  host: 'mail.internal',
  port: 0,
  secure: false,
  username: 'bot',
  passwordSecret: 'SMTP_PASSWORD',
  from: 'TriggerX <bot@example.com>',
};

describe('SMTP mailer (P10-02)', () => {
  it('sends through the configured server, signing in with the stored secret', async () => {
    const mailer = mailerWith({ ...configured, port });
    await mailer.send(
      ctx,
      { to: ['ops@example.com'], subject: 'Hello', text: 'All good' },
      new AbortController().signal,
    );
    expect(received.at(-1)).toMatchObject({ from: 'bot@example.com', to: ['ops@example.com'], user: 'bot' });
    expect(received.at(-1)?.data).toContain('Subject: Hello');
  });

  it('fails clearly when email is not set up, and refuses metadata addresses', async () => {
    const signal = new AbortController().signal;
    await expect(
      mailerWith(DEFAULT_EMAIL_SETTINGS).send(ctx, { to: ['a@b.co'], subject: 's', text: 't' }, signal),
    ).rejects.toMatchObject({
      category: 'validation',
      message: 'Email is not configured (Settings → Email)',
    });
    const metadata = mailerWith({ ...configured, port }, async () => ['169.254.169.254']);
    await expect(
      metadata.send(ctx, { to: ['a@b.co'], subject: 's', text: 't' }, signal),
    ).rejects.toMatchObject({
      category: 'invalid_request',
    });
    const wrong = mailerWith({ ...configured, port, passwordSecret: 'OTHER' });
    await expect(wrong.send(ctx, { to: ['a@b.co'], subject: 's', text: 't' }, signal)).rejects.toMatchObject({
      category: 'network',
    });
  });

  it('a notify node sends the rendered email to every recipient', async () => {
    const handlers = createNodeHandlers({
      executors: {},
      latestVersion: async () => null,
      allowPrivate: async () => false,
      mailer: mailerWith({ ...configured, port }),
    });
    const result = await handlers.notify({
      run: {
        _id: new Types.ObjectId(),
        workspaceId: new Types.ObjectId(ctx.workspaceId),
      } as unknown as RunDoc,
      node: {
        id: 'mail',
        type: 'notify',
        label: 'Mail',
        config: {
          channel: 'email',
          to: 'a@example.com, b@example.com',
          subject: 'Run {{ input.n }}',
          body: 'Total {{ input.n }}',
        },
        retries: 0,
        timeoutSeconds: null,
        continueOnError: false,
        position: { x: 0, y: 0 },
      },
      key: 'mail',
      scope: { input: { n: 3 } },
      signal: new AbortController().signal,
      log: () => undefined,
      leaseToken: 'lease',
      budgetMs: 30_000,
      mask: (v) => v,
    });
    expect(result).toMatchObject({
      output: { sent: 2 },
      exit: 'next',
      input: { channel: 'email', subject: 'Run 3' },
    });
    expect(received.at(-1)?.to).toEqual(['a@example.com', 'b@example.com']);
    expect(received.at(-1)?.data).toContain('Total 3');
  });
});
