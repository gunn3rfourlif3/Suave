import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { QUEUE_LEDGER } from '@common/queue/queue.constants';
import { FolioController } from './folio.controller';
import { FolioService } from './folio.service';
import { LedgerService } from './ledger.service';
import { RevenueRecognitionProcessor } from './revenue-recognition.processor';

@Module({
  imports: [BullModule.registerQueue({ name: QUEUE_LEDGER })],
  controllers: [FolioController],
  providers: [LedgerService, FolioService, RevenueRecognitionProcessor],
  exports: [LedgerService, FolioService],
})
export class LedgerModule {}
