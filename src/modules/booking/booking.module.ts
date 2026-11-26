import { Module } from '@nestjs/common';
import { RatesModule } from '../rates/rates.module';
import { ReservationsModule } from '../reservations/reservations.module';
import { PaymentsModule } from '../payments/payments.module';
import { GuestsModule } from '../guests/guests.module';
import { HostsModule } from '../hosts/hosts.module';
import { BookingService } from './booking.service';
import { BookingSiteController, PublicBookingController } from './booking.controller';

@Module({
  imports: [RatesModule, ReservationsModule, PaymentsModule, GuestsModule, HostsModule],
  controllers: [PublicBookingController, BookingSiteController],
  providers: [BookingService],
})
export class BookingModule {}
