import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import {
  ROOM_STATUSES, RoomStatus, TASK_KINDS, TASK_STATUSES, TaskKind, TaskStatus, TICKET_PRIORITIES, TICKET_STATUSES,
  TicketPriority, TicketStatus,
} from './housekeeping.rules';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_MSG = { message: 'dates are written YYYY-MM-DD' };

export class BoardQuery {
  @IsUUID() propertyId: string;
  /** Defaults to today in the property's timezone. */
  @IsOptional() @Matches(DATE, DATE_MSG) date?: string;
}

export class PropertyQuery {
  @IsUUID() propertyId: string;
}

export class TicketsQuery {
  @IsUUID() propertyId: string;
  /** 'open' (the default) is open, in progress and waiting; 'all' adds the closed ones. */
  @IsOptional() @IsIn(['open', 'all']) show?: 'open' | 'all';
  @IsOptional() @IsUUID() roomId?: string;
}

export class RoomStatusDto {
  @IsIn(ROOM_STATUSES) to: RoomStatus;
  @IsOptional() @IsString() @MaxLength(500) reason?: string | null;
  /** Out of order only: the first night back in service. */
  @IsOptional() @Matches(DATE, DATE_MSG) until?: string | null;
}

export class CreateTaskDto {
  @IsUUID() roomId: string;
  @IsIn(TASK_KINDS) kind: TaskKind;
  @IsOptional() @Matches(DATE, DATE_MSG) dueDate?: string;
  @IsOptional() @IsIn(['normal', 'high']) priority?: 'normal' | 'high';
  @IsOptional() @IsUUID() assignedUserId?: string | null;
  @IsOptional() @IsString() @MaxLength(1000) note?: string | null;
}

export class UpdateTaskDto {
  @IsOptional() @IsIn(TASK_STATUSES) status?: TaskStatus;
  @IsOptional() @IsIn(['normal', 'high']) priority?: 'normal' | 'high';
  /** null unassigns. */
  @IsOptional() @IsUUID() assignedUserId?: string | null;
  @IsOptional() @IsString() @MaxLength(1000) note?: string | null;
}

export class CreateTicketDto {
  @IsUUID() propertyId: string;
  @IsOptional() @IsUUID() roomId?: string | null;
  @IsString() @MaxLength(160) title: string;
  @IsOptional() @IsString() @MaxLength(4000) description?: string | null;
  @IsOptional() @IsIn(TICKET_PRIORITIES) priority?: TicketPriority;
  @IsOptional() @IsUUID() assignedUserId?: string | null;
  /** Take the room out of order until the ticket is resolved. */
  @IsOptional() @Type(() => Boolean) @IsBoolean() outOfOrder?: boolean;
  @IsOptional() @Matches(DATE, DATE_MSG) outOfOrderUntil?: string | null;
}

export class UpdateTicketDto {
  @IsOptional() @IsIn(TICKET_STATUSES) status?: TicketStatus;
  @IsOptional() @IsIn(TICKET_PRIORITIES) priority?: TicketPriority;
  @IsOptional() @IsUUID() assignedUserId?: string | null;
  @IsOptional() @IsString() @MaxLength(160) title?: string;
  @IsOptional() @IsString() @MaxLength(4000) description?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) resolutionNote?: string | null;
}
