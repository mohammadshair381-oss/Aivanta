// Shared fixtures for the trigger API tests.
import type { ResolveHost } from '@triggerx/core';
import { type PromptDetail, type TriggerDetail, type TriggerInput, apiRoutes } from '@triggerx/shared';
import { expect } from 'vitest';
import type { TestClient } from '../../test-helpers';

/** Public hostnames used in output-action URLs resolve here, so tests never touch real DNS. */
export const fakeDns: ResolveHost = async (host) => {
  const table: Record<string, string[]> = {
    'hooks.example.com': ['93.184.216.34'],
    'internal.example.com': ['10.0.0.5'],
  };
  const found = table[host];
  if (!found) throw new Error('ENOTFOUND');
  return found;
};

export async function createPrompt(client: TestClient, name = 'Digest'): Promise<PromptDetail> {
  const res = await client.write('post', apiRoutes.prompts, {
    name,
    description: '',
    tags: [],
    systemPrompt: '',
    template: 'Write about {{ topic }} in {{ count }} lines',
    variables: [
      { name: 'topic', type: 'string', required: true, defaultValue: null, description: '', options: [] },
      { name: 'count', type: 'number', required: false, defaultValue: '3', description: '', options: [] },
    ],
    settings: {
      connectionId: null,
      model: null,
      temperature: null,
      maxTokens: null,
      topP: null,
      outputFormat: 'text',
      jsonSchema: null,
    },
    note: '',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as PromptDetail;
}

export function triggerBody(promptId: string, overrides: Partial<TriggerInput> = {}): TriggerInput {
  return {
    name: 'Morning digest',
    type: 'manual',
    target: { type: 'prompt', id: promptId, versionPolicy: 'latest', version: null },
    inputMapping: {},
    ...overrides,
  };
}

export async function createTrigger(client: TestClient, body: TriggerInput): Promise<TriggerDetail> {
  const res = await client.write('post', apiRoutes.triggers, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as TriggerDetail;
}

export const webhookTrigger = (promptId: string, overrides: Partial<TriggerInput> = {}) =>
  triggerBody(promptId, {
    name: 'Inbox',
    type: 'webhook',
    webhook: { requireSignature: false },
    inputMapping: { topic: { source: 'template', template: '{{ payload.subject }}' } },
    ...overrides,
  });

/** The path part of a webhook URL (supertest talks to the app directly). */
export const hookPath = (url: string) => new URL(url).pathname;
