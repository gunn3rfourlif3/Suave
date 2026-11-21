import { Global, Logger, Module } from '@nestjs/common';
import { PAYMENT_PROVIDER, PaymentProvider } from './payment-provider.interface';
import { PeachPaymentProvider } from './peach.provider';
import { DevPaymentProvider } from './dev.provider';

/**
 * Chooses the card gateway from PAYMENT_PROVIDER: `peach`, or `dev` (the
 * default outside production). Adapted from PMS0.3's module, which chose
 * among six collection rails and a payout rail; Suave has one card gateway
 * and no payouts in v1 (owner payouts are Phase 2).
 *
 * Refuses to boot on a configuration that would take money wrongly: the dev
 * provider in production, Peach without credentials, or Peach's live host
 * outside production.
 */
export function choosePaymentProvider(
  env: NodeJS.ProcessEnv, peach: PeachPaymentProvider, dev: DevPaymentProvider,
): PaymentProvider {
  const isProd = env.NODE_ENV === 'production';
  const wanted = (env.PAYMENT_PROVIDER ?? (isProd ? 'peach' : 'dev')).toLowerCase();
  if (wanted === 'dev') {
    if (isProd) throw new Error('PAYMENT_PROVIDER=dev is refused in production: it approves every card.');
    return dev;
  }
  if (wanted === 'peach') {
    const problem = peach.configProblem();
    if (problem) throw new Error(problem);
    return peach;
  }
  throw new Error(`PAYMENT_PROVIDER=${wanted} is not a card gateway Suave knows (peach, dev).`);
}

@Global()
@Module({
  providers: [
    PeachPaymentProvider,
    DevPaymentProvider,
    {
      provide: PAYMENT_PROVIDER,
      inject: [PeachPaymentProvider, DevPaymentProvider],
      useFactory: (peach: PeachPaymentProvider, dev: DevPaymentProvider): PaymentProvider => {
        const chosen = choosePaymentProvider(process.env, peach, dev);
        new Logger('Payments').log(`card gateway: ${chosen.name}`);
        return chosen;
      },
    },
  ],
  exports: [PAYMENT_PROVIDER, DevPaymentProvider],
})
export class PaymentModule {}
