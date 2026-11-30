// Must run before any schema is used (see the file for why).
import './zod-config';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/app';
import { config } from './config';
import './index.css';

async function bootstrap() {
  if (config.VITE_API_MODE === 'mock') {
    // Loaded on demand: the mock API is not part of the live-mode bundle.
    const { startMockApi } = await import('./mocks/browser');
    startMockApi(config.VITE_API_URL);
  }

  const root = document.getElementById('root');
  if (!root) throw new Error('Root element #root not found');
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void bootstrap();
