/**
 * Arguments for the onboarding command, checked before anything touches the
 * database. Pure, so the refusals are tested (test/onboard-rules.spec.ts).
 */

export const VENDOR_TYPES = ['boutique_hotel', 'villa', 'guesthouse', 'short_term_rental'] as const;
export const STAFF_ROLES = ['vendor_owner', 'manager', 'front_desk', 'housekeeping', 'maintenance'] as const;
export type VendorType = (typeof VENDOR_TYPES)[number];
export type StaffRole = (typeof STAFF_ROLES)[number];

/**
 * A slug becomes <slug>.<platform domain>; these labels are the platform's
 * own hosts (src/modules/hosts/host-name.ts), plus a few that would read as
 * ours to a guest.
 */
const RESERVED = new Set(['app', 'api', 'book', 'www', 'mail', 'admin', 'suave', 'status', 'help', 'support']);

export interface OnboardArgs {
  name: string;
  slug: string;
  type: VendorType;
  owner: { email: string; name: string | null; phone: string | null };
  staff: Array<{ email: string; role: StaffRole }>;
  dryRun: boolean;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function slugProblem(slug: string): string | null {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return `--slug "${slug}" must be lower-case letters and digits joined by single hyphens`;
  if (slug.length < 3 || slug.length > 40) return '--slug must be 3 to 40 characters';
  if (RESERVED.has(slug)) return `--slug "${slug}" is reserved for the platform`;
  return null;
}

/**
 *   --name "Kloof House" --slug kloof-house --owner owner@example.co.za
 *   [--owner-name "…"] [--owner-phone 082…] [--type boutique_hotel]
 *   [--staff desk@example.co.za:front_desk]… [--dry-run]
 */
export function parseOnboardArgs(argv: string[]): { args?: OnboardArgs; problems: string[] } {
  const problems: string[] = [];
  const one = new Map<string, string>();
  const staffRaw: string[] = [];
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--dry-run') { dryRun = true; continue; }
    if (!flag.startsWith('--')) { problems.push(`Unexpected "${flag}"`); continue; }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) { problems.push(`${flag} needs a value`); continue; }
    i++;
    if (flag === '--staff') staffRaw.push(value);
    else if (['--name', '--slug', '--type', '--owner', '--owner-name', '--owner-phone'].includes(flag)) one.set(flag, value.trim());
    else problems.push(`Unknown option ${flag}`);
  }

  const name = one.get('--name') ?? '';
  if (!name) problems.push('--name is required (the property or operator as guests know it)');
  const slug = (one.get('--slug') ?? '').toLowerCase();
  if (!slug) problems.push('--slug is required');
  else { const p = slugProblem(slug); if (p) problems.push(p); }
  const type = (one.get('--type') ?? 'boutique_hotel') as VendorType;
  if (!VENDOR_TYPES.includes(type)) problems.push(`--type must be one of ${VENDOR_TYPES.join(', ')}`);
  const ownerEmail = (one.get('--owner') ?? '').toLowerCase();
  if (!EMAIL.test(ownerEmail)) problems.push('--owner must be the owner\'s email address');

  const staff: OnboardArgs['staff'] = [];
  for (const raw of staffRaw) {
    const at = raw.lastIndexOf(':');
    const email = (at > 0 ? raw.slice(0, at) : raw).trim().toLowerCase();
    const role = (at > 0 ? raw.slice(at + 1) : '').trim() as StaffRole;
    if (!EMAIL.test(email)) { problems.push(`--staff "${raw}": not an email address`); continue; }
    if (!STAFF_ROLES.includes(role)) { problems.push(`--staff "${raw}": role must be one of ${STAFF_ROLES.join(', ')}`); continue; }
    if (email === ownerEmail) { problems.push(`--staff "${raw}": that is the owner`); continue; }
    staff.push({ email, role });
  }

  if (problems.length) return { problems };
  return {
    problems,
    args: {
      name, slug, type, dryRun, staff,
      owner: { email: ownerEmail, name: one.get('--owner-name') || null, phone: one.get('--owner-phone') || null },
    },
  };
}
