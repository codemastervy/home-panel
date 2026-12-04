/// <reference types="vitest/config" />
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { configDefaults } from 'vitest/config';
import { defineConfig } from 'vite';

export default defineConfig({ base: './', plugins: [react(), tailwindcss()], test: { exclude: [...configDefaults.exclude, 'worker/**'] } });
