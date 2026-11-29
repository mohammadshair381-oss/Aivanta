// Email for workflow notify nodes (P10-02) through the SMTP server an admin configured under
// Settings → Email. The password is a vault secret. The server's address passes the shared
// address classifier: link-local and cloud-metadata addresses are refused (an admin's own relay
// on a private network is allowed, since only admins can set it).
import { type ResolveHost, classifyAddress, resolveHost as systemResolve } from '@triggerx/core';
import type { Repositories } from '@triggerx/db';
import { DEFAULT_EMAIL_SETTINGS, EMAIL_SETTINGS_KEY, type EmailSettings } from '@triggerx/shared';
import nodemailer from 'nodemailer';
import { ExecutionError } from '../engine/executor';
import type { SecretLoader } from '../engine/secrets';
import type { Mailer } from './nodes';

export function createSmtpMailer(deps: {
  repos: Pick<Repositories, 'settings'>;
  secrets: SecretLoader;
  resolveHost?: ResolveHost;
}): Mailer {
  const resolve = deps.resolveHost ?? systemResolve;
  return {
    async send(ctx, message, signal) {
      const settings = await deps.repos.settings.get<EmailSettings>(
        ctx,
        EMAIL_SETTINGS_KEY,
        DEFAULT_EMAIL_SETTINGS,
      );
      if (!settings.host || !settings.from) {
        throw new ExecutionError('validation', 'Email is not configured (Settings → Email)', false);
      }
      let addresses: string[];
      try {
        addresses = await resolve(settings.host);
      } catch {
        throw new ExecutionError('network', `The mail server ${settings.host} could not be resolved`, true);
      }
      if (!addresses.length || addresses.some((address) => classifyAddress(address) === 'blocked')) {
        throw new ExecutionError('invalid_request', `The mail server ${settings.host} is not allowed`, false);
      }
      const password = settings.passwordSecret
        ? (await deps.secrets.load(ctx, [settings.passwordSecret]))[settings.passwordSecret]
        : undefined;
      // Connect to the address that was checked (a second lookup could answer differently); the
      // host name is still used to verify the server's TLS certificate.
      const transport = nodemailer.createTransport({
        host: addresses[0] as string,
        tls: { servername: settings.host },
        port: settings.port,
        secure: settings.secure,
        ...(settings.username ? { auth: { user: settings.username, pass: password ?? '' } } : {}),
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 30_000,
      });
      const abort = () => transport.close();
      signal.addEventListener('abort', abort, { once: true });
      try {
        await transport.sendMail({
          from: settings.from,
          to: message.to,
          subject: message.subject,
          text: message.text,
        });
      } catch (err) {
        if (signal.aborted) throw signal.reason ?? err;
        const responseCode = (err as { responseCode?: number }).responseCode ?? 0;
        throw new ExecutionError(
          'network',
          `Sending email failed: ${err instanceof Error ? err.message : String(err)}`,
          responseCode === 0 || (responseCode >= 400 && responseCode < 500),
        );
      } finally {
        signal.removeEventListener('abort', abort);
        transport.close();
      }
    },
  };
}
