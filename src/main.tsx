import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Cloud sync is off unless the app is built with VITE_CLOUD_URL (docs/CLOUD.md). When off, its code isn't even downloaded.
if (import.meta.env.VITE_CLOUD_URL) void import('./cloud/CloudAccount').then((m) => m.mount());
