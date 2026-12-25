import { defineConfig } from 'drizzle-kit';
import { readEnv } from './src/server/env.ts';

export default defineConfig({
  dialect: 'sqlite',
  schema: './src/db/schema/*.ts',
  out: './drizzle',
  dbCredentials: { url: readEnv(process.env).databasePath },
});
