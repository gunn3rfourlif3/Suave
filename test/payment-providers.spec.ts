import { createCipheriv, randomBytes } from 'node:crypto';
import { amountString, baseProblem, centsOf, classify, decryptWebhook } from '../src/providers/payment/peach-protocol';
import { PeachPaymentProvider } from '../src/providers/payment/peach.provider';
import { DevPaymentProvider } from '../src/providers/payment/dev.provider';
import { choosePaymentProvider } from '../src/providers/payment/payment.module';
import { computeSignature } from '../src/common/webhooks/signature';

/** Encrypts a notification the way Peach (ACI) does: AES-256-GCM, hex everywhere. */
function encrypt(payload: unknown, keyHex: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), iv);
  const body = Buffer.concat([c.update(JSON.stringify(payload), 'utf8'), c.final()]).toString('hex').toUpperCase();
  return { body, headers: { 'x-initialization-vector': iv.toString('hex').toUpperCase(), 'x-authentication-tag': c.getAuthTag().toString('hex').toUpperCase() } };
}

const KEY = randomBytes(32).toString('hex');
const PAYMENT_ID = '7b0c8a52-3c4e-4e1a-9a52-0d6f1e2b3c4d';

describe('Peach protocol', () => {
  it('formats cents without floating point', () => {
    expect(amountString(0)).toBe('0.00');
    expect(amountString(5)).toBe('0.05');
    expect(amountString(123_456)).toBe('1234.56');
    expect(amountString(10_000_000_000)).toBe('100000000.00');
    expect(() => amountString(1.5)).toThrow();
    expect(() => amountString(-1)).toThrow();
  });

  it('reads amounts back to cents', () => {
    expect(centsOf('92.00')).toBe(9200);
    expect(centsOf('92.5')).toBe(9250);
    expect(centsOf('92')).toBe(9200);
    expect(centsOf('0.07')).toBe(7);
    expect(centsOf('1e3')).toBeNull();
    expect(centsOf('-1.00')).toBeNull();
    expect(centsOf(undefined)).toBeNull();
  });

  it('classifies result codes by ACI group', () => {
    expect(classify('000.000.000').status).toBe('succeeded');
    expect(classify('000.100.110').status).toBe('succeeded');
    expect(classify('000.400.110').status).toBe('succeeded');
    expect(classify('000.400.000')).toMatchObject({ status: 'succeeded', review: true });
    expect(classify('000.200.000').status).toBe('pending');
    expect(classify('800.400.500').status).toBe('pending');
    expect(classify('800.100.151').status).toBe('failed');
    expect(classify('100.396.103').status).toBe('failed');
    expect(classify(undefined).status).toBe('failed');
  });

  it('refuses the live host outside production, and a sandbox host in live mode', () => {
    expect(baseProblem('https://testsecure.peachpayments.com', {})).toBeNull();
    expect(baseProblem('https://sandbox-card.peachpayments.com', {})).toBeNull();
    expect(baseProblem('https://secure.peachpayments.com', {})).toMatch(/not a Peach sandbox/);
    expect(baseProblem('https://secure.peachpayments.com', { PEACH_MODE: 'live', NODE_ENV: 'development' })).toMatch(/refused outside production/);
    expect(baseProblem('https://secure.peachpayments.com', { PEACH_MODE: 'live', NODE_ENV: 'production' })).toBeNull();
    expect(baseProblem('https://testsecure.peachpayments.com', { PEACH_MODE: 'live', NODE_ENV: 'production' })).toMatch(/sandbox host/);
    expect(baseProblem('not a url', {})).toMatch(/not a URL/);
  });

  describe('webhooks', () => {
    const payment = {
      type: 'PAYMENT',
      payload: { id: '8ac7a4a1', paymentType: 'PA', amount: '1500.00', currency: 'ZAR', merchantTransactionId: PAYMENT_ID, result: { code: '000.100.110', description: 'Request successfully processed' } },
    };

    it('decrypts and reads a payment', () => {
      const { body, headers } = encrypt(payment, KEY);
      const v = decryptWebhook(headers, body, KEY);
      expect(v).toEqual({
        ok: true,
        events: [{
          eventId: '8ac7a4a1', paymentId: PAYMENT_ID, referencedRef: null, operation: 'authorization',
          outcome: { status: 'succeeded', providerRef: '8ac7a4a1', amountCents: 150_000, code: '000.100.110', message: 'Request successfully processed', review: undefined },
        }],
      });
    });

    it('reads a refund against the original payment', () => {
      const { body, headers } = encrypt({ type: 'PAYMENT', payload: { id: 'rf1', paymentType: 'RF', amount: '10.00', referencedId: 'db1', merchantTransactionId: PAYMENT_ID, result: { code: '000.000.000' } } }, KEY);
      const v = decryptWebhook(headers, Buffer.from(body), KEY);
      expect(v.ok && v.events[0]).toMatchObject({ operation: 'refund', referencedRef: 'db1', outcome: { amountCents: 1000, status: 'succeeded' } });
    });

    it('refuses a body that was altered, a wrong key, or a forged tag', () => {
      const { body, headers } = encrypt(payment, KEY);
      const flipped = (body[0] === 'A' ? 'B' : 'A') + body.slice(1);
      expect(decryptWebhook(headers, flipped, KEY)).toEqual({ ok: false, reason: 'bad_signature' });
      expect(decryptWebhook(headers, body, randomBytes(32).toString('hex'))).toEqual({ ok: false, reason: 'bad_signature' });
      expect(decryptWebhook({ ...headers, 'x-authentication-tag': '00'.repeat(16) }, body, KEY)).toEqual({ ok: false, reason: 'bad_signature' });
    });

    it('refuses without a key or headers rather than trusting the body', () => {
      const { body, headers } = encrypt(payment, KEY);
      expect(decryptWebhook(headers, body, undefined)).toEqual({ ok: false, reason: 'missing_secret' });
      expect(decryptWebhook(headers, body, 'abcd')).toEqual({ ok: false, reason: 'missing_secret' });
      expect(decryptWebhook({}, body, KEY)).toEqual({ ok: false, reason: 'missing_headers' });
    });

    it('acknowledges notifications that carry no money', () => {
      const { body, headers } = encrypt({ type: 'REGISTRATION', payload: { id: 'x' } }, KEY);
      expect(decryptWebhook(headers, body, KEY)).toEqual({ ok: true, events: [] });
    });
  });
});

describe('Peach provider', () => {
  const env = { ...process.env };
  afterEach(() => { process.env = { ...env }; });
  beforeEach(() => {
    process.env.PEACH_BASE = 'https://testsecure.peachpayments.com';
    process.env.PEACH_ENTITY_ID = 'ent123';
    process.env.PEACH_ACCESS_TOKEN = 'tok456';
  });

  const stub = (responses: any[]) => {
    const calls: Array<{ url: string; init: any }> = [];
    const p = new PeachPaymentProvider();
    p.fetcher = (async (url: any, init: any) => {
      calls.push({ url: String(url), init });
      const body = responses.shift();
      if (body instanceof Error) throw body;
      return { status: 200, json: async () => body } as any;
    }) as any;
    return { p, calls };
  };

  it('opens a pre-authorisation checkout with our payment id as the merchant reference', async () => {
    const { p, calls } = stub([{ id: 'CHK1', result: { code: '000.200.100' }, integrity: 'sha384-abc' }]);
    const s = await p.authorize({ paymentId: PAYMENT_ID, amountCents: 250_050, currency: 'ZAR', guestEmail: 'thandi@example.com', guestName: 'Thandi van Wyk', resultUrl: 'https://app.suave.test/pay/t/done' });
    expect(calls[0].url).toBe('https://testsecure.peachpayments.com/v1/checkouts');
    expect(calls[0].init.headers.Authorization).toBe('Bearer tok456');
    const form = new URLSearchParams(calls[0].init.body);
    expect(Object.fromEntries(form)).toMatchObject({
      entityId: 'ent123', amount: '2500.50', currency: 'ZAR', paymentType: 'PA', merchantTransactionId: PAYMENT_ID,
      'customer.email': 'thandi@example.com', 'customer.givenName': 'Thandi', 'customer.surname': 'van Wyk',
    });
    expect(s).toMatchObject({ checkoutId: 'CHK1', integrity: 'sha384-abc', widgetUrl: 'https://testsecure.peachpayments.com/v1/paymentWidgets.js?checkoutId=CHK1' });
  });

  it('a sale is DB', async () => {
    const { p, calls } = stub([{ id: 'CHK2', result: { code: '000.200.100' } }]);
    await p.collect({ paymentId: PAYMENT_ID, amountCents: 100, currency: 'ZAR', resultUrl: 'x' });
    expect(new URLSearchParams(calls[0].init.body).get('paymentType')).toBe('DB');
  });

  it('refuses to hand back a dead checkout', async () => {
    const { p } = stub([{ result: { code: '800.900.300', description: 'invalid authentication information' } }]);
    await expect(p.collect({ paymentId: PAYMENT_ID, amountCents: 100, currency: 'ZAR', resultUrl: 'x' })).rejects.toThrow(/would not open/);
  });

  it('fetches only its own checkout result, whatever path the browser sends', async () => {
    const { p, calls } = stub([{ id: 'PAY9', paymentType: 'DB', amount: '100.00', result: { code: '000.100.110' } }]);
    const o = await p.result('CHK1', '/v1/payments/someone-else?x=1');
    expect(calls[0].url).toBe('https://testsecure.peachpayments.com/v1/checkouts/CHK1/payment?entityId=ent123');
    expect(o).toMatchObject({ status: 'succeeded', providerRef: 'PAY9', amountCents: 10_000, operation: 'sale' });
  });

  it('captures, voids and refunds against the original payment', async () => {
    const { p, calls } = stub([
      { id: 'CP1', paymentType: 'CP', amount: '50.00', result: { code: '000.100.110' } },
      { id: 'RV1', paymentType: 'RV', result: { code: '000.100.110' } },
      { id: 'RF1', paymentType: 'RF', amount: '20.00', result: { code: '000.100.110' } },
    ]);
    const base = { paymentId: PAYMENT_ID, providerRef: 'PA/1', currency: 'ZAR' };
    expect(await p.capture({ ...base, amountCents: 5000 })).toMatchObject({ status: 'succeeded', providerRef: 'CP1', amountCents: 5000 });
    expect(await p.void({ ...base, amountCents: 5000 })).toMatchObject({ status: 'succeeded', providerRef: 'RV1' });
    expect(await p.refund({ ...base, amountCents: 2000 })).toMatchObject({ status: 'succeeded', providerRef: 'RF1', amountCents: 2000 });
    expect(calls.map((c) => c.url)).toEqual(Array(3).fill('https://testsecure.peachpayments.com/v1/payments/PA%2F1'));
    const forms = calls.map((c) => Object.fromEntries(new URLSearchParams(c.init.body)));
    expect(forms[0]).toMatchObject({ paymentType: 'CP', amount: '50.00', currency: 'ZAR' });
    expect(forms[1]).toEqual({ entityId: 'ent123', paymentType: 'RV', merchantTransactionId: PAYMENT_ID });
    expect(forms[2]).toMatchObject({ paymentType: 'RF', amount: '20.00' });
  });

  it('a decline is an answer; a timeout is pending, never a success', async () => {
    const { p } = stub([{ id: 'CP2', result: { code: '800.100.151', description: 'transaction declined' } }, new Error('timeout')]);
    const base = { paymentId: PAYMENT_ID, providerRef: 'PA1', currency: 'ZAR', amountCents: 100 };
    expect(await p.capture(base)).toMatchObject({ status: 'failed', message: 'transaction declined' });
    expect(await p.refund(base)).toMatchObject({ status: 'pending' });
  });

  it('reports its configuration problems', () => {
    const p = new PeachPaymentProvider();
    expect(p.configProblem()).toBeNull();
    delete process.env.PEACH_ACCESS_TOKEN;
    expect(p.configProblem()).toMatch(/required/);
  });
});

describe('dev provider', () => {
  const env = { ...process.env };
  afterEach(() => { process.env = { ...env }; });

  it('approves, and declines amounts ending in 51 cents', async () => {
    const d = new DevPaymentProvider();
    const a = await d.collect({ paymentId: PAYMENT_ID, amountCents: 10_000, currency: 'ZAR', resultUrl: 'x' });
    expect(a.dev).toBe(true);
    expect(await d.result(a.checkoutId)).toMatchObject({ status: 'pending' });
    expect(d.decide(a.checkoutId, true)).toMatchObject({ status: 'succeeded', operation: 'sale' });
    expect(await d.result(a.checkoutId)).toMatchObject({ status: 'succeeded' });
    const b = await d.authorize({ paymentId: PAYMENT_ID, amountCents: 10_051, currency: 'ZAR', resultUrl: 'x' });
    expect(d.decide(b.checkoutId, true)).toMatchObject({ status: 'failed', operation: 'authorization' });
    expect(d.decide('dev_co_unknown', true).status).toBe('failed');
    expect(await d.refund({ paymentId: PAYMENT_ID, providerRef: 'r', amountCents: 551, currency: 'ZAR' })).toMatchObject({ status: 'failed' });
    expect(await d.void({ paymentId: PAYMENT_ID, providerRef: 'r', amountCents: 551, currency: 'ZAR' })).toMatchObject({ status: 'succeeded' });
  });

  it('verifies its signed webhook and refuses anything else', () => {
    process.env.DEV_PAYMENTS_WEBHOOK_SECRET = 'shh';
    const d = new DevPaymentProvider();
    const body = JSON.stringify({ eventId: 'e1', paymentId: PAYMENT_ID, operation: 'capture', status: 'succeeded', amountCents: 500 });
    const ok = d.verifyWebhook({ 'x-suave-signature': computeSignature(body, 'shh') }, body);
    expect(ok).toMatchObject({ ok: true, events: [{ eventId: 'e1', operation: 'capture', outcome: { status: 'succeeded', amountCents: 500 } }] });
    expect(d.verifyWebhook({ 'x-suave-signature': computeSignature(body, 'other') }, body)).toEqual({ ok: false, reason: 'bad_signature' });
    expect(d.verifyWebhook({}, body)).toEqual({ ok: false, reason: 'missing_headers' });
    delete process.env.DEV_PAYMENTS_WEBHOOK_SECRET;
    expect(d.verifyWebhook({ 'x-suave-signature': 'x' }, body)).toEqual({ ok: false, reason: 'missing_secret' });
  });
});

describe('choosing the gateway', () => {
  const peach = new PeachPaymentProvider();
  const dev = new DevPaymentProvider();
  const env = { ...process.env };
  afterEach(() => { process.env = { ...env }; });

  it('dev by default in development; refused in production', () => {
    expect(choosePaymentProvider({ NODE_ENV: 'development' }, peach, dev)).toBe(dev);
    expect(() => choosePaymentProvider({ NODE_ENV: 'production', PAYMENT_PROVIDER: 'dev' }, peach, dev)).toThrow(/refused in production/);
  });

  it('peach needs its credentials, and is the production default', () => {
    delete process.env.PEACH_ENTITY_ID;
    delete process.env.PEACH_ACCESS_TOKEN;
    expect(() => choosePaymentProvider({ NODE_ENV: 'production' }, peach, dev)).toThrow(/required/);
    process.env.PEACH_ENTITY_ID = 'e';
    process.env.PEACH_ACCESS_TOKEN = 't';
    process.env.PEACH_BASE = 'https://testsecure.peachpayments.com';
    expect(choosePaymentProvider({ PAYMENT_PROVIDER: 'peach' }, peach, dev)).toBe(peach);
    expect(() => choosePaymentProvider({ PAYMENT_PROVIDER: 'stripe' }, peach, dev)).toThrow(/not a card gateway/);
  });
});
