import { parseOnboardArgs, slugProblem } from '../src/cli/onboard.rules';

const base = ['--name', 'Kloof House', '--slug', 'kloof-house', '--owner', 'Owner@Example.co.za'];

describe('onboarding arguments', () => {
  it('takes the minimum and fills the defaults', () => {
    const { args, problems } = parseOnboardArgs(base);
    expect(problems).toEqual([]);
    expect(args).toEqual({
      name: 'Kloof House', slug: 'kloof-house', type: 'boutique_hotel', dryRun: false, staff: [],
      owner: { email: 'owner@example.co.za', name: null, phone: null },
    });
  });

  it('takes staff with roles, the owner\'s details and a dry run', () => {
    const { args } = parseOnboardArgs([...base, '--owner-name', 'Anna', '--owner-phone', '0821234567', '--type', 'villa',
      '--staff', 'desk@example.co.za:front_desk', '--staff', 'HK@example.co.za:housekeeping', '--dry-run']);
    expect(args?.staff).toEqual([{ email: 'desk@example.co.za', role: 'front_desk' }, { email: 'hk@example.co.za', role: 'housekeeping' }]);
    expect(args?.owner).toEqual({ email: 'owner@example.co.za', name: 'Anna', phone: '0821234567' });
    expect(args?.type).toBe('villa');
    expect(args?.dryRun).toBe(true);
  });

  it('refuses what would go wrong later, all at once', () => {
    const { args, problems } = parseOnboardArgs(['--slug', 'App', '--owner', 'nope', '--type', 'castle', '--staff', 'x@y.co:platform_admin', '--colour', 'red']);
    expect(args).toBeUndefined();
    expect(problems.join('\n')).toMatch(/--name is required/);
    expect(problems.join('\n')).toMatch(/reserved/);
    expect(problems.join('\n')).toMatch(/--owner must be/);
    expect(problems.join('\n')).toMatch(/--type must be/);
    expect(problems.join('\n')).toMatch(/role must be one of/);
    expect(problems.join('\n')).toMatch(/Unknown option --colour/);
  });

  it('does not let the owner be listed again as staff, or a flag go without a value', () => {
    expect(parseOnboardArgs([...base, '--staff', 'owner@example.co.za:manager']).problems[0]).toMatch(/that is the owner/);
    expect(parseOnboardArgs([...base, '--staff']).problems[0]).toMatch(/needs a value/);
  });

  it('keeps slugs to what a host name can carry', () => {
    expect(slugProblem('kloof-house')).toBeNull();
    for (const bad of ['Kloof', 'kloof--house', '-kloof', 'ab', 'www', 'book', 'kloof_house']) expect(slugProblem(bad)).not.toBeNull();
  });
});
