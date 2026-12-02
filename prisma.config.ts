import dotenv from 'dotenv';
import { defineConfig } from 'prisma/config';

dotenv.config({ quiet: true });

// Only the Prisma CLI reads the owner credentials; the API and worker never receive them.
// process.env instead of env(): generate must succeed in CI and image builds with no database,
// while migrate commands still fail fast when the URL is missing.
export default defineConfig({
    schema: 'prisma/schema.prisma',
    migrations: {
        path: 'prisma/migrations',
        // Runs as the app role (DATABASE_URL), so the seed proves the runtime grants are enough.
        seed: 'tsx prisma/seed.ts',
    },
    datasource: {
        url: process.env.MIGRATE_DATABASE_URL,
        shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL,
    },
});
