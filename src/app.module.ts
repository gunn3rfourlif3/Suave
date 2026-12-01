import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { ObservabilityModule } from './common/observability/observability.module';
import { throttlerStorageFromEnv } from './common/throttle/redis-throttler.storage';

// Infrastructure
import { DatabaseModule } from './common/database/database.module';
import { TenancyModule } from './common/tenancy/tenancy.module';
import { QueueModule } from './common/queue/queue.module';

// Platform core, carried over from Locare (see PLATFORM_SYNC.md)
import { AuthModule } from './modules/auth/auth.module';
import { IdentityModule } from './modules/identity/identity.module';
import { MeModule } from './modules/me/me.module';
import { BrandingModule } from './modules/branding/branding.module';
import { HostsModule } from './modules/hosts/hosts.module';
import { MediaModule } from './modules/media/media.module';
import { ApiKeysModule } from './modules/api-keys/api-keys.module';
import { PropertiesModule } from './modules/properties/properties.module';
import { RatesModule } from './modules/rates/rates.module';
import { ReservationsModule } from './modules/reservations/reservations.module';
import { GuestsModule } from './modules/guests/guests.module';
import { TodayModule } from './modules/today/today.module';
import { LedgerModule } from './modules/ledger/ledger.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { BillingModule } from './modules/billing/billing.module';
import { HousekeepingModule } from './modules/housekeeping/housekeeping.module';
import { MessagingModule } from './modules/messaging/messaging.module';
import { BookingModule } from './modules/booking/booking.module';
import { IcalModule } from './modules/ical/ical.module';
import { ReportsModule } from './modules/reports/reports.module';
import { RetentionModule } from './modules/retention/retention.module';

// Swappable integrations
import { NotificationProvidersModule } from './providers/notification/notification-providers.module';
import { StorageModule } from './providers/storage/storage.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ObservabilityModule,
    // 120 requests / minute / IP per route unless a route says otherwise.
    // Counted in Redis so every instance shares the limit (see
    // redis-throttler.storage.ts); the client IP is real only because main.ts
    // trusts the proxy hops.
    ThrottlerModule.forRootAsync({
      useFactory: () => ({ throttlers: [{ ttl: 60000, limit: 120 }], storage: throttlerStorageFromEnv() }),
    }),
    DatabaseModule,
    QueueModule,
    TenancyModule,
    AuthModule,
    NotificationProvidersModule,
    StorageModule,
    IdentityModule,
    MeModule,
    BrandingModule,
    HostsModule,
    MediaModule,
    ApiKeysModule,
    PropertiesModule,
    RatesModule,
    ReservationsModule,
    GuestsModule,
    TodayModule,
    LedgerModule,
    PaymentsModule,
    BillingModule,
    HousekeepingModule,
    MessagingModule,
    BookingModule,
    IcalModule,
    ReportsModule,
    RetentionModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
