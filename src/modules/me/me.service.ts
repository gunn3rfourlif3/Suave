import { Injectable } from '@nestjs/common';
import { TenantContextService } from '@common/tenancy/tenant-context.service';
import { User } from '@modules/identity/user.entity';

/**
 * Self-service reads for the signed-in staff member. RLS-scoped to the
 * caller's vendor and additionally filtered to their own userId.
 */
@Injectable()
export class MeService {
  constructor(private readonly tenant: TenantContextService) {}

  profile(userId: string): Promise<Pick<User, 'id' | 'name' | 'email' | 'phone'> | null> {
    return this.tenant.getRepository(User).findOne({
      where: { id: userId },
      select: ['id', 'name', 'email', 'phone'],
    });
  }
}
