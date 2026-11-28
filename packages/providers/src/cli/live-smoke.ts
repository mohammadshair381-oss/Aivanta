// `pnpm providers:live-smoke -- --i-understand-this-calls-real-providers`
// Opt-in check against real providers (P4-12). It is never part of any automated test run and
// must only be started by the user, with their own keys, because it costs money. For each configured
// provider it lists models and makes one tiny generation (max 16 output tokens).
import { ProviderError } from '../errors';
import { createProvider } from '../factory';
import { planLiveSmoke } from './live-smoke-plan';

const plan = planLiveSmoke(process.argv.slice(2), process.env);
let failures = 0;
if (!plan.ok) {
  // exitCode (not process.exit) so the message is flushed when stderr is a pipe.
  console.error(plan.reason);
  failures = 1;
}

for (const target of plan.ok ? plan.targets : []) {
  const adapter = createProvider({
    type: target.type,
    apiKey: target.apiKey,
    baseUrl: target.baseUrl,
    timeoutMs: 30_000,
  });
  try {
    const test = await adapter.testConnection();
    const result = await adapter.generate({
      model: target.model,
      messages: [{ role: 'user', content: 'Reply with the single word: pong' }],
      maxTokens: 16,
      temperature: 0,
    });
    console.log(
      `✔ ${target.label}: ${test.modelCount ?? '?'} models; ${target.model} replied "${result.text.trim().slice(0, 40)}" ` +
        `in ${result.latencyMs} ms (${result.usage.inputTokens ?? '?'} in / ${result.usage.outputTokens ?? '?'} out tokens)`,
    );
  } catch (error) {
    failures += 1;
    const detail = error instanceof ProviderError ? `${error.category}: ${error.message}` : String(error);
    console.error(`✖ ${target.label}: ${detail}`);
  }
}
process.exitCode = failures > 0 ? 1 : 0;
