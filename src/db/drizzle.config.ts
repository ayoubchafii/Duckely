import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';

dotenv.config();

const connectionUrl =
  process.env['DATABASE_URL_UNPOOLED'] || process.env['DATABASE_URL'];

const dbCredentials = connectionUrl
  ? { url: connectionUrl }
  : (() => {
      const sqlHost = process.env['SQL_HOST'];
      const sqlDbName = process.env['SQL_DB_NAME'];
      const user = process.env['SQL_ADMIN_USER'];
      const password = process.env['SQL_ADMIN_PASSWORD'];

      if (!sqlHost) throw new Error('DATABASE_URL or SQL_HOST must be set in environment variables.');
      if (!sqlDbName) throw new Error('DATABASE_URL or SQL_DB_NAME must be set in environment variables.');
      if (!user) throw new Error('DATABASE_URL or SQL_ADMIN_USER must be set in environment variables.');
      if (!password) throw new Error('DATABASE_URL or SQL_ADMIN_PASSWORD must be set in environment variables.');

      return {
        host: sqlHost,
        user,
        password,
        database: sqlDbName,
        ssl: false,
      };
    })();

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  schemaFilter: ['public'],
  dbCredentials,
  verbose: true,
});
