import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary, SaveWarning } from './components/Safety';
import { enableOffline } from './lib/offline';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <SaveWarning />
      <App />
    </ErrorBoundary>
  </StrictMode>,
);

// Cloud sync is off unless the app is built with VITE_CLOUD_URL (docs/CLOUD.md). When off, its code isn't even downloaded.
if (import.meta.env.VITE_CLOUD_URL) void import('./cloud/CloudAccount').then((m) => m.mount());

if (import.meta.env.PROD) void enableOffline();
