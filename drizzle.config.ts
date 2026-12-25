import { defineConfig } from 'drizzle-kit';
import { readEnv } from './src/server/env.ts';

export default defineConfig({
  dialect: 'sqlite',
  schema: './src/db/schema/index.ts',
  out: './drizzle',
  // The same option is set in src/db/client.ts.
  casing: 'snake_case',
  dbCredentials: { url: readEnv(process.env).databasePath },
});
