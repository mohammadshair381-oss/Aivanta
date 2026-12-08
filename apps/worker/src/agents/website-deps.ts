// What website tasks need from the running worker (ADR-046): the launcher and Chromium on this PC,
// saved sign-ins (decrypted only for a run), the admin's private-host allowance, and the artifact
// store for screenshots.
import path from 'node:path';
import type { ArtifactStore, Keyring } from '@aivanta/core';
import { type Repositories, browserSessionAad } from '@aivanta/db';
import { BROWSER_NETWORK_SETTING } from '@aivanta/shared';
import { Types } from 'mongoose';
import { chromium } from 'playwright';
import { createSecretLoader } from '../engine/secrets';
import type { AgentExecutorDeps } from './agent-executor';

export function createWebsiteDeps(deps: {
  repos: Repositories;
  keyring: Keyring | null;
  store: ArtifactStore;
  projectRoot: string;
  runsDir: string;
  retentionDays: number;
  headless?: boolean;
}): NonNullable<AgentExecutorDeps['website']> {
  const { repos } = deps;
  const { decrypt } = createSecretLoader({ repos, keyring: deps.keyring });
  return {
    nodePath: process.execPath,
    launcherPath: path.join(deps.projectRoot, 'apps', 'worker', 'src', 'agents', 'mcp-launcher.mjs'),
    chromiumPath: chromium.executablePath(),
    runsDir: deps.runsDir,
    headless: deps.headless ?? true,
    async signIn(workspaceId, sessionId) {
      const ctx = { workspaceId };
      const session = await repos.browserSessions.getWithState(ctx, sessionId);
      if (!session) return null;
      return {
        state: decrypt(session.encryptedState, browserSessionAad(workspaceId, session._id), 'saved sign-in'),
        domains: session.domains,
      };
    },
    async allowedPrivateHosts(workspaceId) {
      const network = await repos.settings.get({ workspaceId }, BROWSER_NETWORK_SETTING, {
        allowedPrivateHosts: [] as string[],
      });
      return network.allowedPrivateHosts;
    },
    async saveScreenshot(run, attempt, shot) {
      const ctx = { workspaceId: run.workspaceId.toString() };
      const id = new Types.ObjectId();
      const ext = shot.type === 'image/png' ? 'png' : 'jpg';
      const storageKey = `${ctx.workspaceId}/${run._id.toString()}/${id.toString()}.${ext}`;
      const { sizeBytes } = await deps.store.put(storageKey, shot.data);
      await repos.artifacts.create(ctx, {
        _id: id,
        runId: run._id,
        attempt,
        kind: 'screenshot',
        name: `Website: ${shot.name}`.slice(0, 200),
        contentType: shot.type,
        sizeBytes,
        storageKey,
        stepIndex: null,
        expiresAt: new Date(Date.now() + deps.retentionDays * 86_400_000),
      });
    },
  };
}
