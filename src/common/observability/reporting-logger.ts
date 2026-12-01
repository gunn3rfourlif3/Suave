import { ConsoleLogger } from '@nestjs/common';
import type { ErrorReporter } from './error-reporter';

/**
 * Contexts that already report their own errors with richer detail (the
 * exception filter sends the request with it), so logging them must not send
 * a second copy.
 */
const SELF_REPORTING = new Set(['Exception', 'ErrorReporter', 'ExceptionsHandler', 'Process']);

/**
 * Every `Logger.error` in the app also goes to the error tracker. The
 * background jobs (night audit, card-hold release, message automations,
 * calendar sync, retention) catch per-item failures and log them so one bad
 * stay cannot stop the rest; without this, those failures would be visible
 * only to someone reading the container's log.
 */
export class ReportingLogger extends ConsoleLogger {
  private reporter?: ErrorReporter;

  attach(reporter: ErrorReporter) {
    this.reporter = reporter;
  }

  error(message: any, ...rest: any[]) {
    super.error(message, ...rest);
    const context = typeof rest[rest.length - 1] === 'string' ? (rest[rest.length - 1] as string) : undefined;
    if (!this.reporter || (context && SELF_REPORTING.has(context))) return;
    const stack = rest.length > 1 && typeof rest[0] === 'string' && rest[0].includes('\n    at ') ? rest[0] : undefined;
    const err = message instanceof Error ? message : Object.assign(new Error(String(message)), stack ? { stack } : {});
    if (!(message instanceof Error) && !stack) err.stack = `Error: ${String(message)}`;
    this.reporter.capture(err, { job: context });
  }
}
