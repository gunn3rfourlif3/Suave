/**
 * Central registry of persisted entities. The TypeORM DataSource (migrations,
 * CLI) and the runtime module share exactly this list, so an entity cannot be
 * known to one and missing from the other.
 */
import { Vendor } from '@modules/identity/vendor.entity';
import { User } from '@modules/identity/user.entity';
import { Membership } from '@modules/identity/membership.entity';
import { OtpChallenge } from '@modules/identity/otp-challenge.entity';
import { ApiKey } from '@modules/api-keys/api-key.entity';
import { Account } from '@modules/ledger/account.entity';
import { LedgerEntry } from '@modules/ledger/ledger-entry.entity';
import { Property } from '@modules/properties/property.entity';
import { RoomType } from '@modules/properties/room-type.entity';
import { Room } from '@modules/properties/room.entity';

export const ENTITIES = [Vendor, User, Membership, OtpChallenge, ApiKey, Account, LedgerEntry, Property, RoomType, Room];
