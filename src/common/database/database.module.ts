import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { dataSourceOptions } from './data-source';

/**
 * Global DB module.
 *
 * Runtime app connects as the LEAST-PRIVILEGED role (APP_DATABASE_URL, e.g.
 * suave_app with NOBYPASSRLS) so Postgres Row-Level Security is actually enforced.
 * Migrations + seed use the owner role (DATABASE_URL) which owns objects and can
 * run DDL. installExtensions:false because the app role may not CREATE EXTENSION
 * (migrations already installed pgcrypto/uuid-ossp).
 */
const runtimeUrl =
  process.env.APP_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://suave:suave@localhost:5434/suave';

@Global()
@Module({
  imports: [
    TypeOrmModule.forRoot({
      ...(dataSourceOptions as any),
      url: runtimeUrl,
      installExtensions: false,
      // Safety net: any entity a feature module registers via forFeature() is
      // auto-added to this connection, so a new entity can't be missing from the
      // explicit ENTITIES list and fail with "No metadata for ...".
      autoLoadEntities: true,
    } as any),
  ],
})
export class DatabaseModule {}
