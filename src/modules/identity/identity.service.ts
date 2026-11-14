import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { TenantContextService } from '@common/tenancy/tenant-context.service';
import { toE164 } from '@common/phone/e164';
import { User } from './user.entity';
import { Membership, MembershipStatus, Role } from './membership.entity';

@Injectable()
export class IdentityService {
  constructor(
    private readonly tenant: TenantContextService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  ping(): string {
    return 'Identity module ready';
  }

  /**
   * Get-or-create a user by email and ensure they hold a staff membership in
   * the current property.
   *
   * users is not vendor-scoped (sign-in happens before any tenant context), so
   * it is read and written through the root DataSource; memberships IS
   * vendor-scoped, so it goes through the request/job tenant context, which
   * applies RLS and stamps the vendor.
   */
  async ensureStaffUser(
    email: string,
    role: Exclude<Role, 'platform_admin'>,
    name?: string,
    phone?: string,
    status: MembershipStatus = 'active',
  ): Promise<string> {
    const users = this.dataSource.getRepository(User);
    // E.164 so WhatsApp/SMS delivery has one canonical destination.
    const e164 = toE164(phone) ?? undefined;
    let user = await users.findOne({ where: { email } });
    if (!user) {
      user = await users.save(users.create({ email, name, phone: e164 }));
    } else if (e164 && user.phone !== e164) {
      user.phone = e164;
      await users.save(user);
    }

    const memberships = this.tenant.getRepository(Membership);
    const existing = await memberships.findOne({ where: { userId: user.id } });
    if (!existing) {
      await memberships.save(
        memberships.create({
          vendorId: this.tenant.vendorId ?? undefined,
          userId: user.id,
          role,
          status,
          scope: {},
        }),
      );
    }
    return user.id;
  }
}
