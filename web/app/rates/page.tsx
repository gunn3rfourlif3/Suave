'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Field, Notice } from '@/components/ui';
import { canEditInventory, inventory, PropertySummary } from '@/lib/inventory';
import {
  isoAdd, MEAL_PLANS, MealPlan, mealPlanLabel, parseRand, Policy, Price, QuoteResult, rand, randInput, RatePlan, rates,
  RatesBundle, Season, shortDate, Tier,
} from '@/lib/rates';

const label = 'text-[11px] font-medium uppercase tracking-[0.18em] text-muted';
const link = 'text-xs uppercase tracking-[0.16em] text-muted hover:text-ink';
const today = () => new Date().toISOString().slice(0, 10);

/**
 * Rates for one property: plans, the price grid, seasons, cancellation
 * policies, and a quote to try them. One page, because a price only makes
 * sense next to the plan and season it belongs to.
 */
export default function RatesPage() {
  const [properties, setProperties] = useState<PropertySummary[] | null>(null);
  const [propertyId, setPropertyId] = useState('');
  const [b, setB] = useState<RatesBundle | null>(null);
  const [err, setErr] = useState('');
  const [canEdit, setCanEdit] = useState(false);

  useEffect(() => {
    setCanEdit(canEditInventory());
    inventory.properties().then((list) => {
      setProperties(list);
      const first = list.find((p) => p.status === 'active') ?? list[0];
      if (first) setPropertyId(first.id);
    }).catch((e) => setErr(e.message));
  }, []);

  const load = useCallback(async () => {
    if (!propertyId) return;
    try { setB(await rates.bundle(propertyId)); setErr(''); } catch (e: any) { setErr(e.message); }
  }, [propertyId]);
  useEffect(() => { load(); }, [load]);

  /** Run a change, then reload, so every section shows what the API now holds. */
  const act = useCallback(async (fn: () => Promise<unknown>) => {
    setErr('');
    try { await fn(); } catch (e: any) { setErr(e.message); throw e; } finally { await load(); }
  }, [load]);

  return (
    <div className="max-w-6xl">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-muted">Rates</p>
          <h1 className="mt-3 font-display text-5xl font-light leading-tight">{b ? b.property.name : 'Rates'}</h1>
          {b && (
            <p className="mt-2 text-[15px] text-muted">
              Prices include VAT.{b.property.tourismLevyBps ? ` Tourism levy of ${b.property.tourismLevyBps / 100}% is added on top.` : ''}
            </p>
          )}
        </div>
        {properties && properties.length > 1 && (
          <Field label="Property" htmlFor="r-prop">
            <select id="r-prop" className="input w-64" value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>
              {properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
        )}
      </div>

      {err && <div className="mt-8"><Notice>{err}</Notice></div>}
      {properties?.length === 0 && <div className="card mt-10 p-10"><p className="font-display text-3xl font-light">Add a property and its room types first.</p></div>}
      {!b && !err && properties?.length !== 0 && <p className="mt-10 text-sm text-muted">Loading rates…</p>}

      {b && (
        <>
          <Plans b={b} canEdit={canEdit} act={act} />
          <Seasons b={b} canEdit={canEdit} act={act} />
          <Policies b={b} canEdit={canEdit} act={act} />
          <TryQuote b={b} />
        </>
      )}
    </div>
  );
}

type Act = (fn: () => Promise<unknown>) => Promise<void>;
interface SectionProps { b: RatesBundle; canEdit: boolean; act: Act }

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="mt-14">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h2 className="font-display text-4xl font-light">{title}</h2>
        {action}
      </div>
      <div className="mt-6">{children}</div>
    </section>
  );
}

// ---------------------------------------------------------------- plans + grid

type PlanDraft = Partial<RatePlan> & { name: string };

function Plans({ b, canEdit, act }: SectionProps) {
  const [draft, setDraft] = useState<PlanDraft | null>(null);
  const [selected, setSelected] = useState<string>('');
  const plan = b.plans.find((p) => p.id === selected) ?? b.plans[0];
  const policyName = (id: string | null) => b.policies.find((p) => p.id === id)?.name ?? 'No cancellation policy';

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const body: Partial<RatePlan> = {
      name: draft.name.trim(), code: draft.code?.trim() || null, mealPlan: draft.mealPlan ?? 'room_only',
      cancellationPolicyId: draft.cancellationPolicyId || null, minStay: draft.minStay ?? 1, maxStay: draft.maxStay ?? null,
      active: draft.active ?? true,
    };
    await act(() => (draft.id ? rates.updatePlan(draft.id, body) : rates.createPlan({ ...body, propertyId: b.property.id })))
      .then(() => setDraft(null)).catch(() => undefined);
  };

  return (
    <Section title="Rate plans" action={canEdit && !draft && <Button onClick={() => setDraft({ name: '', minStay: 1, mealPlan: 'bed_and_breakfast', active: true })}>Add a rate plan</Button>}>
      {draft && (
        <form onSubmit={save} className="card mb-6 grid gap-6 p-8 md:grid-cols-3">
          <Field label="Name" htmlFor="pl-name"><input id="pl-name" className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required maxLength={80} autoFocus /></Field>
          <Field label="Code" htmlFor="pl-code"><input id="pl-code" className="input uppercase" value={draft.code ?? ''} onChange={(e) => setDraft({ ...draft, code: e.target.value.replace(/[^A-Za-z0-9]/g, '').slice(0, 8) })} /></Field>
          <Field label="Meals" htmlFor="pl-meal">
            <select id="pl-meal" className="input" value={draft.mealPlan} onChange={(e) => setDraft({ ...draft, mealPlan: e.target.value as MealPlan })}>
              {MEAL_PLANS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
          </Field>
          <Field label="Cancellation policy" htmlFor="pl-pol">
            <select id="pl-pol" className="input" value={draft.cancellationPolicyId ?? ''} onChange={(e) => setDraft({ ...draft, cancellationPolicyId: e.target.value || null })}>
              <option value="">None (free cancellation)</option>
              {b.policies.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <Field label="Minimum nights" htmlFor="pl-min"><input id="pl-min" type="number" min={1} max={90} className="input" value={draft.minStay ?? 1} onChange={(e) => setDraft({ ...draft, minStay: Number(e.target.value) || 1 })} /></Field>
          <Field label="Maximum nights" htmlFor="pl-max" hint="Blank for no limit.">
            <input id="pl-max" type="number" min={1} max={365} className="input" value={draft.maxStay ?? ''} onChange={(e) => setDraft({ ...draft, maxStay: e.target.value ? Number(e.target.value) : null })} />
          </Field>
          <label className="flex items-center gap-3 text-sm md:col-span-3">
            <input type="checkbox" checked={draft.active ?? true} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} /> On sale
          </label>
          <div className="flex gap-3 md:col-span-3">
            <Button type="submit" disabled={!draft.name.trim()}>{draft.id ? 'Save plan' : 'Add plan'}</Button>
            <Button type="button" variant="quiet" onClick={() => setDraft(null)}>Cancel</Button>
          </div>
        </form>
      )}

      {b.plans.length === 0 ? (
        <div className="card p-10">
          <p className="font-display text-3xl font-light">No rate plans yet.</p>
          <p className="mt-3 max-w-lg text-[15px] leading-relaxed text-muted">A rate plan is a way of selling a room: bed and breakfast, non-refundable, a long-stay rate. Each has its own prices.</p>
        </div>
      ) : (
        <>
          <ul className="flex flex-wrap gap-0 border-b border-line" role="tablist">
            {b.plans.map((p) => (
              <li key={p.id}>
                <button type="button" role="tab" aria-selected={p.id === plan?.id} onClick={() => setSelected(p.id)}
                  className={`-mb-px border-b-2 px-5 py-3 text-[13px] uppercase tracking-[0.16em] ${p.id === plan?.id ? 'border-brass text-ink' : 'border-transparent text-muted hover:text-ink'}`}>
                  {p.name}{!p.active && ' · off sale'}
                </button>
              </li>
            ))}
          </ul>
          {plan && (
            <div className="card border-t-0 p-8">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <p className="text-sm text-muted">
                  {mealPlanLabel(plan.mealPlan)} · {policyName(plan.cancellationPolicyId)} · {plan.minStay === 1 ? 'any length' : `${plan.minStay} nights or more`}
                  {plan.maxStay ? `, at most ${plan.maxStay}` : ''}{plan.code ? ` · ${plan.code}` : ''}
                </p>
                {canEdit && (
                  <div className="flex gap-4">
                    <button type="button" className={link} onClick={() => setDraft({ ...plan })}>Edit</button>
                    <button type="button" className={link} onClick={() => act(() => rates.updatePlan(plan.id, { active: !plan.active })).catch(() => undefined)}>
                      {plan.active ? 'Take off sale' : 'Put on sale'}
                    </button>
                    <button type="button" className={link} onClick={() => act(() => rates.removePlan(plan.id)).catch(() => undefined)}>Remove</button>
                  </div>
                )}
              </div>
              <PriceGrid b={b} plan={plan} canEdit={canEdit} act={act} />
            </div>
          )}
        </>
      )}
    </Section>
  );
}

/**
 * Room types down, base and seasons across. A cell saves when it loses focus;
 * clearing a seasonal cell removes it, so that season falls back to the base
 * price. Included guests and the extra-guest charges belong to the row and are
 * applied to every cell in it.
 */
function PriceGrid({ b, plan, canEdit, act }: { b: RatesBundle; plan: RatePlan; canEdit: boolean; act: Act }) {
  const cols: { id: string | null; name: string; sub: string }[] = useMemo(() => [
    { id: null, name: 'Base', sub: 'all other nights' },
    ...b.seasons.map((s) => ({ id: s.id, name: s.name, sub: `${shortDate(s.startDate)} – ${shortDate(s.endDate)}` })),
  ], [b.seasons]);
  const cell = (roomTypeId: string, seasonId: string | null) =>
    b.prices.find((p) => p.ratePlanId === plan.id && p.roomTypeId === roomTypeId && p.seasonId === seasonId);
  const rowOf = (roomTypeId: string) => b.prices.filter((p) => p.ratePlanId === plan.id && p.roomTypeId === roomTypeId);

  if (b.roomTypes.length === 0) return <p className="mt-6 text-sm text-muted">Add room types to the property to price them.</p>;

  const saveCell = (roomTypeId: string, seasonId: string | null, raw: string) => {
    const existing = cell(roomTypeId, seasonId);
    const like = existing ?? rowOf(roomTypeId)[0];
    if (!raw.trim()) {
      if (existing) act(() => rates.removePrice(existing.id)).catch(() => undefined);
      return;
    }
    const cents = parseRand(raw);
    if (cents === null) { act(() => Promise.reject(new Error(`“${raw}” is not an amount in rand.`))).catch(() => undefined); return; }
    if (existing && existing.nightlyCents === cents) return;
    act(() => rates.putPrice({
      ratePlanId: plan.id, roomTypeId, seasonId, nightlyCents: cents,
      baseOccupancy: like?.baseOccupancy ?? Math.min(2, b.roomTypes.find((t) => t.id === roomTypeId)?.maxOccupancy ?? 2),
      extraAdultCents: like?.extraAdultCents ?? 0, extraChildCents: like?.extraChildCents ?? 0,
    })).catch(() => undefined);
  };

  const saveExtras = (roomTypeId: string, patch: Partial<Pick<Price, 'baseOccupancy' | 'extraAdultCents' | 'extraChildCents'>>) => {
    const row = rowOf(roomTypeId);
    if (!row.length) return;
    act(() => Promise.all(row.map((p) => rates.putPrice({
      ratePlanId: p.ratePlanId, roomTypeId, seasonId: p.seasonId, nightlyCents: p.nightlyCents,
      baseOccupancy: p.baseOccupancy, extraAdultCents: p.extraAdultCents, extraChildCents: p.extraChildCents, ...patch,
    })))).catch(() => undefined);
  };

  return (
    <div className="mt-6 overflow-x-auto">
      <table className="w-full min-w-[640px] border-collapse text-sm">
        <thead>
          <tr className="border-b border-line text-left align-bottom">
            <th className={`${label} py-3 pr-4`}>Room type</th>
            {cols.map((c) => (
              <th key={c.id ?? 'base'} className="px-2 py-3">
                <span className={label}>{c.name}</span>
                <span className="block text-[11px] font-normal normal-case tracking-normal text-muted">{c.sub}</span>
              </th>
            ))}
            <th className={`${label} px-2 py-3`}>Included</th>
            <th className={`${label} px-2 py-3`}>Extra adult</th>
            <th className={`${label} px-2 py-3`}>Extra child</th>
          </tr>
        </thead>
        <tbody>
          {b.roomTypes.map((t) => {
            const first = rowOf(t.id)[0];
            return (
              <tr key={`${plan.id}-${t.id}`} className="border-b border-line">
                <td className="py-3 pr-4 font-display text-lg font-light">{t.name}</td>
                {cols.map((c) => {
                  const p = cell(t.id, c.id);
                  return (
                    <td key={c.id ?? 'base'} className="px-2 py-2">
                      {canEdit ? (
                        <input aria-label={`${t.name}, ${c.name}, rand a night`} inputMode="decimal" placeholder={c.id ? 'base' : '—'}
                          key={`${p?.id ?? 'none'}-${p?.nightlyCents ?? ''}`} defaultValue={randInput(p?.nightlyCents)}
                          className="input w-28 px-3 py-2" onBlur={(e) => saveCell(t.id, c.id, e.target.value)} />
                      ) : (
                        <span className={p ? '' : 'text-muted'}>{p ? rand(p.nightlyCents) : c.id ? 'base' : '—'}</span>
                      )}
                    </td>
                  );
                })}
                {(['baseOccupancy', 'extraAdultCents', 'extraChildCents'] as const).map((k) => (
                  <td key={k} className="px-2 py-2">
                    {!first ? <span className="text-muted">—</span> : canEdit ? (
                      <input aria-label={`${t.name}, ${k}`} inputMode={k === 'baseOccupancy' ? 'numeric' : 'decimal'}
                        key={`${first.id}-${first[k]}`}
                        defaultValue={k === 'baseOccupancy' ? String(first[k]) : randInput(first[k]) || '0'}
                        className="input w-20 px-3 py-2"
                        onBlur={(e) => {
                          const v = e.target.value.trim();
                          const n = k === 'baseOccupancy' ? Math.min(t.maxOccupancy, Math.max(1, Math.trunc(Number(v)) || 1)) : v === '' || v === '0' ? 0 : parseRand(v);
                          if (n === null || n === first[k]) return;
                          saveExtras(t.id, { [k]: n });
                        }} />
                    ) : (
                      <span>{k === 'baseOccupancy' ? first[k] : rand(first[k])}</span>
                    )}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mt-3 text-xs text-muted">Rand a night for the whole room, VAT included. Included guests stay for the room price; anyone beyond pays the extra-guest charge.</p>
    </div>
  );
}

// ---------------------------------------------------------------- seasons

type SeasonDraft = Partial<Season> & { name: string; startDate: string; endDate: string };

function Seasons({ b, canEdit, act }: SectionProps) {
  const [draft, setDraft] = useState<SeasonDraft | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const body: Partial<Season> = {
      name: draft.name.trim(), startDate: draft.startDate, endDate: draft.endDate, priority: draft.priority ?? 0,
      minStay: draft.minStay ?? null, closedToArrival: !!draft.closedToArrival, closedToDeparture: !!draft.closedToDeparture,
      stopSell: !!draft.stopSell,
    };
    await act(() => (draft.id ? rates.updateSeason(draft.id, body) : rates.createSeason({ ...body, propertyId: b.property.id })))
      .then(() => setDraft(null)).catch(() => undefined);
  };
  const flags = (s: Season) => [
    s.minStay ? `${s.minStay}-night minimum` : '', s.closedToArrival ? 'no arrivals' : '', s.closedToDeparture ? 'no departures' : '',
    s.stopSell ? 'closed for sale' : '',
  ].filter(Boolean).join(' · ');

  return (
    <Section title="Seasons" action={canEdit && !draft && (
      <Button onClick={() => setDraft({ name: '', startDate: today(), endDate: isoAdd(today(), 30), priority: 1 })}>Add a season</Button>
    )}>
      {draft && (
        <form onSubmit={save} className="card mb-6 grid gap-6 p-8 md:grid-cols-4">
          <Field label="Name" htmlFor="s-name"><input id="s-name" className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required maxLength={80} autoFocus /></Field>
          <Field label="First night" htmlFor="s-start"><input id="s-start" type="date" className="input" value={draft.startDate} onChange={(e) => setDraft({ ...draft, startDate: e.target.value })} required /></Field>
          <Field label="Last night" htmlFor="s-end"><input id="s-end" type="date" className="input" value={draft.endDate} min={draft.startDate} onChange={(e) => setDraft({ ...draft, endDate: e.target.value })} required /></Field>
          <Field label="Priority" htmlFor="s-pri" hint="Higher wins where seasons overlap.">
            <input id="s-pri" type="number" min={0} max={100} className="input" value={draft.priority ?? 0} onChange={(e) => setDraft({ ...draft, priority: Number(e.target.value) || 0 })} />
          </Field>
          <Field label="Minimum nights for arrivals" htmlFor="s-min" hint="Blank keeps each plan's own.">
            <input id="s-min" type="number" min={1} max={90} className="input" value={draft.minStay ?? ''} onChange={(e) => setDraft({ ...draft, minStay: e.target.value ? Number(e.target.value) : null })} />
          </Field>
          <fieldset className="space-y-2 text-sm md:col-span-3">
            <legend className={label}>Restrictions</legend>
            {([['closedToArrival', 'Closed to arrival'], ['closedToDeparture', 'Closed to departure'], ['stopSell', 'Closed for sale (no nights sold)']] as const).map(([k, l]) => (
              <label key={k} className="flex items-center gap-3">
                <input type="checkbox" checked={!!draft[k]} onChange={(e) => setDraft({ ...draft, [k]: e.target.checked })} /> {l}
              </label>
            ))}
          </fieldset>
          <div className="flex gap-3 md:col-span-4">
            <Button type="submit" disabled={!draft.name.trim() || draft.endDate < draft.startDate}>{draft.id ? 'Save season' : 'Add season'}</Button>
            <Button type="button" variant="quiet" onClick={() => setDraft(null)}>Cancel</Button>
          </div>
        </form>
      )}
      {b.seasons.length === 0 ? (
        <p className="text-sm text-muted">No seasons: every night is sold at each plan's base price.</p>
      ) : (
        <ul className="card divide-y divide-line">
          {b.seasons.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-4 px-8 py-5">
              <div>
                <p className="font-display text-2xl font-light">{s.name}</p>
                <p className="mt-1 text-sm text-muted">
                  {shortDate(s.startDate)} – {shortDate(s.endDate)} · priority {s.priority}{flags(s) ? ` · ${flags(s)}` : ''}
                </p>
              </div>
              {canEdit && (
                <div className="flex gap-4">
                  <button type="button" className={link} onClick={() => setDraft({ ...s })}>Edit</button>
                  <button type="button" className={link} onClick={() => act(() => rates.removeSeason(s.id)).catch(() => undefined)}>Remove</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------- policies

type PolicyDraft = { id?: string; name: string; description: string; nonRefundable: boolean; tiers: Tier[]; noShowChargePercent: number };

function describePolicy(p: Pick<Policy, 'nonRefundable' | 'tiers' | 'noShowChargePercent'>): string {
  if (p.nonRefundable) return 'Non-refundable from booking.';
  if (!p.tiers.length) return 'Free cancellation up to arrival.';
  const steps = [...p.tiers].sort((a, b) => b.daysBefore - a.daysBefore)
    .map((t) => `${t.chargePercent}% from ${t.daysBefore} day${t.daysBefore === 1 ? '' : 's'} before`);
  return `${steps.join(', ')}. No-show ${p.noShowChargePercent}%.`;
}

function Policies({ b, canEdit, act }: SectionProps) {
  const [draft, setDraft] = useState<PolicyDraft | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const body = {
      name: draft.name.trim(), description: draft.description.trim() || null, nonRefundable: draft.nonRefundable,
      tiers: draft.nonRefundable ? [] : draft.tiers, noShowChargePercent: draft.noShowChargePercent,
    };
    await act(() => (draft.id ? rates.updatePolicy(draft.id, body) : rates.createPolicy({ ...body, propertyId: b.property.id })))
      .then(() => setDraft(null)).catch(() => undefined);
  };
  const setTier = (i: number, patch: Partial<Tier>) => draft && setDraft({ ...draft, tiers: draft.tiers.map((t, j) => (j === i ? { ...t, ...patch } : t)) });

  return (
    <Section title="Cancellation policies" action={canEdit && !draft && (
      <Button onClick={() => setDraft({ name: '', description: '', nonRefundable: false, tiers: [{ daysBefore: 14, chargePercent: 50 }, { daysBefore: 2, chargePercent: 100 }], noShowChargePercent: 100 })}>
        Add a policy
      </Button>
    )}>
      {draft && (
        <form onSubmit={save} className="card mb-6 space-y-6 p-8">
          <div className="grid gap-6 md:grid-cols-2">
            <Field label="Name" htmlFor="c-name"><input id="c-name" className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required maxLength={80} autoFocus /></Field>
            <Field label="Wording for guests" htmlFor="c-desc"><input id="c-desc" className="input" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} maxLength={2000} /></Field>
          </div>
          <label className="flex items-center gap-3 text-sm">
            <input type="checkbox" checked={draft.nonRefundable} onChange={(e) => setDraft({ ...draft, nonRefundable: e.target.checked })} /> Non-refundable
          </label>
          {!draft.nonRefundable && (
            <fieldset className="space-y-3">
              <legend className={label}>Charges on cancellation</legend>
              {draft.tiers.map((t, i) => (
                <div key={i} className="flex flex-wrap items-center gap-3 text-sm">
                  <input aria-label="Charge percent" type="number" min={0} max={100} className="input w-24" value={t.chargePercent} onChange={(e) => setTier(i, { chargePercent: Number(e.target.value) || 0 })} />
                  <span>% of the stay from</span>
                  <input aria-label="Days before arrival" type="number" min={0} max={365} className="input w-24" value={t.daysBefore} onChange={(e) => setTier(i, { daysBefore: Number(e.target.value) || 0 })} />
                  <span>days before arrival</span>
                  <button type="button" className={link} onClick={() => setDraft({ ...draft, tiers: draft.tiers.filter((_, j) => j !== i) })}>Remove</button>
                </div>
              ))}
              <button type="button" className={link} onClick={() => setDraft({ ...draft, tiers: [...draft.tiers, { daysBefore: 7, chargePercent: 100 }] })}>Add a step</button>
              <div className="flex items-center gap-3 text-sm">
                <span>No-show charge</span>
                <input aria-label="No-show percent" type="number" min={0} max={100} className="input w-24" value={draft.noShowChargePercent} onChange={(e) => setDraft({ ...draft, noShowChargePercent: Number(e.target.value) || 0 })} />
                <span>%</span>
              </div>
            </fieldset>
          )}
          <p className="text-sm text-muted">{describePolicy(draft)}</p>
          <div className="flex gap-3">
            <Button type="submit" disabled={!draft.name.trim()}>{draft.id ? 'Save policy' : 'Add policy'}</Button>
            <Button type="button" variant="quiet" onClick={() => setDraft(null)}>Cancel</Button>
          </div>
        </form>
      )}
      {b.policies.length === 0 ? (
        <p className="text-sm text-muted">No policies: plans without one can be cancelled free of charge.</p>
      ) : (
        <ul className="card divide-y divide-line">
          {b.policies.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-4 px-8 py-5">
              <div>
                <p className="font-display text-2xl font-light">{p.name}</p>
                <p className="mt-1 text-sm text-muted">{describePolicy(p)}</p>
              </div>
              {canEdit && (
                <div className="flex gap-4">
                  <button type="button" className={link} onClick={() => setDraft({ id: p.id, name: p.name, description: p.description ?? '', nonRefundable: p.nonRefundable, tiers: p.tiers, noShowChargePercent: p.noShowChargePercent })}>Edit</button>
                  <button type="button" className={link} onClick={() => act(() => rates.removePolicy(p.id)).catch(() => undefined)}>Remove</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------- try a quote

function TryQuote({ b }: { b: RatesBundle }) {
  const [roomTypeId, setRoomTypeId] = useState(b.roomTypes[0]?.id ?? '');
  const [checkIn, setCheckIn] = useState(isoAdd(today(), 14));
  const [checkOut, setCheckOut] = useState(isoAdd(today(), 17));
  const [adults, setAdults] = useState(2);
  const [children, setChildren] = useState(0);
  const [result, setResult] = useState<QuoteResult[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => { if (!b.roomTypes.some((t) => t.id === roomTypeId)) setRoomTypeId(b.roomTypes[0]?.id ?? ''); }, [b.roomTypes, roomTypeId]);
  if (!b.roomTypes.length) return null;

  const run = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(''); setBusy(true);
    try { setResult((await rates.quote({ roomTypeId, checkIn, checkOut, adults, children })).quotes); }
    catch (e: any) { setErr(e.message); setResult(null); } finally { setBusy(false); }
  };

  return (
    <Section title="Try a quote">
      <form onSubmit={run} className="card grid gap-6 p-8 md:grid-cols-[2fr_1fr_1fr_1fr_1fr_auto] md:items-end">
        <Field label="Room type" htmlFor="q-rt">
          <select id="q-rt" className="input" value={roomTypeId} onChange={(e) => setRoomTypeId(e.target.value)}>
            {b.roomTypes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </Field>
        <Field label="Arrive" htmlFor="q-in"><input id="q-in" type="date" className="input" value={checkIn} onChange={(e) => setCheckIn(e.target.value)} required /></Field>
        <Field label="Leave" htmlFor="q-out"><input id="q-out" type="date" className="input" value={checkOut} min={checkIn} onChange={(e) => setCheckOut(e.target.value)} required /></Field>
        <Field label="Adults" htmlFor="q-ad"><input id="q-ad" type="number" min={1} max={30} className="input" value={adults} onChange={(e) => setAdults(Number(e.target.value) || 1)} /></Field>
        <Field label="Children" htmlFor="q-ch"><input id="q-ch" type="number" min={0} max={30} className="input" value={children} onChange={(e) => setChildren(Number(e.target.value) || 0)} /></Field>
        <Button type="submit" loading={busy}>Quote</Button>
      </form>
      {err && <div className="mt-6"><Notice>{err}</Notice></div>}
      {result?.length === 0 && <p className="mt-6 text-sm text-muted">No rate plan is on sale.</p>}
      {result && result.length > 0 && (
        <div className="mt-6 grid gap-6 md:grid-cols-2">
          {result.map((q) => (
            <article key={q.ratePlanId} className={`card p-8 ${q.available ? '' : 'opacity-80'}`}>
              <p className={label}>{q.ratePlan}{q.available ? '' : ' · not available'}</p>
              <p className="mt-2 font-display text-4xl font-light">{rand(q.totalCents)}</p>
              <p className="mt-1 text-sm text-muted">
                {q.nights.length} night{q.nights.length === 1 ? '' : 's'} · incl. VAT {rand(q.vatCents)}{q.levyCents ? ` · levy ${rand(q.levyCents)}` : ''}
              </p>
              {q.problems.length > 0 && (
                <ul className="mt-4 space-y-1 text-sm text-clay">{q.problems.map((p) => <li key={p}>{p}</li>)}</ul>
              )}
              {q.nights.length > 0 && (
                <ul className="mt-4 divide-y divide-line border-t border-line text-sm">
                  {q.nights.map((n) => (
                    <li key={n.date} className="flex justify-between py-2">
                      <span>{shortDate(n.date)}{n.season ? <span className="text-muted"> · {n.season}</span> : null}</span>
                      <span>{rand(n.cents)}</span>
                    </li>
                  ))}
                </ul>
              )}
              {q.available && (
                <p className="mt-4 text-xs leading-relaxed text-muted">
                  {q.cancellation.map((c) => (c.from ? `From ${shortDate(c.from)}: ${rand(c.chargeCents)}` : c.chargePercent ? `From booking: ${rand(c.chargeCents)}` : 'Free to cancel until then')).join(' · ')}
                </p>
              )}
            </article>
          ))}
        </div>
      )}
    </Section>
  );
}
