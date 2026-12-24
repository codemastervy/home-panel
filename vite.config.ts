/// <reference types="vitest/config" />
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { configDefaults } from 'vitest/config';
import { defineConfig, type Plugin } from 'vite';

/**
 * Content-Security-Policy for the built page (GitHub Pages can't send headers). Only the app's own files
 * run. Home Assistant can be at any address, so connections are limited by kind (WebSocket) and not by place.
 * Pictures may come from there too. Plain requests stay with the app itself, plus the sync server if one was set.
 */
function csp(): Plugin {
  let cloud = '';
  const policy = () =>
    ["default-src 'self'", "img-src 'self' data: blob: http: https:", "style-src 'self' 'unsafe-inline'", `connect-src 'self' ws: wss:${cloud}`, "object-src 'none'", "base-uri 'none'", "form-action 'none'"].join('; ');
  return {
    name: 'csp',
    apply: 'build',
    configResolved: (c) => {
      if (c.env.VITE_CLOUD_URL) cloud = ` ${new URL(c.env.VITE_CLOUD_URL).origin}`;
    },
    transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy() }, injectTo: 'head-prepend' }],
  };
}

export default defineConfig({ base: './', plugins: [react(), tailwindcss(), csp()], test: { exclude: [...configDefaults.exclude, 'worker/**'] } });
