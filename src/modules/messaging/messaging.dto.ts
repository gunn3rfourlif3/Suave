import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min,
} from 'class-validator';
import { GUEST_CHANNELS, GuestChannel, PURPOSES, Purpose, TRIGGERS, Trigger } from './messaging.rules';

export class PropertyQuery {
  @IsUUID() propertyId: string;
}

export class InboxQuery {
  @IsUUID() propertyId: string;
  /** 'open' (the default), 'closed', 'unread' or 'all'. */
  @IsOptional() @IsIn(['open', 'closed', 'unread', 'all']) show?: 'open' | 'closed' | 'unread' | 'all';
  /** Guest name, email or phone digits. */
  @IsOptional() @IsString() @MaxLength(100) q?: string;
}

export class CreateTemplateDto {
  @IsUUID() propertyId: string;
  @IsString() @MaxLength(80) name: string;
  @IsIn(TRIGGERS) trigger: Trigger;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(60) offsetDays?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(23) sendHour?: number;
  @IsOptional() @IsIn(PURPOSES) purpose?: Purpose;
  @IsOptional() @IsString() @MaxLength(200) subject?: string;
  @IsString() @MaxLength(4000) body: string;
  @IsOptional() @IsArray() @ArrayMaxSize(3) @IsIn(GUEST_CHANNELS, { each: true }) channels?: GuestChannel[];
  /** The name of a Meta-approved WhatsApp template, so the message may open a conversation. */
  @IsOptional() @IsString() @MaxLength(120) whatsappTemplate?: string | null;
  @IsOptional() @IsBoolean() active?: boolean;
}

export class UpdateTemplateDto {
  @IsOptional() @IsString() @MaxLength(80) name?: string;
  @IsOptional() @IsIn(TRIGGERS) trigger?: Trigger;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(60) offsetDays?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(23) sendHour?: number;
  @IsOptional() @IsIn(PURPOSES) purpose?: Purpose;
  @IsOptional() @IsString() @MaxLength(200) subject?: string;
  @IsOptional() @IsString() @MaxLength(4000) body?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(3) @IsIn(GUEST_CHANNELS, { each: true }) channels?: GuestChannel[];
  @IsOptional() @IsString() @MaxLength(120) whatsappTemplate?: string | null;
  @IsOptional() @IsBoolean() active?: boolean;
}

export class PreviewDto {
  /** Fill the template from this booking; without one, from a made-up stay. */
  @IsOptional() @IsUUID() reservationId?: string;
}

export class StartConversationDto {
  @IsOptional() @IsUUID() guestId?: string;
  /** Starts (or finds) the thread with this booking's guest, at its property. */
  @IsOptional() @IsUUID() reservationId?: string;
  @IsOptional() @IsUUID() propertyId?: string;
}

export class SendMessageDto {
  @IsString() @MaxLength(4000) body: string;
  @IsOptional() @IsString() @MaxLength(200) subject?: string;
  /** 'auto' tries the guest's channels in the cascade's order. */
  @IsOptional() @IsIn(['auto', ...GUEST_CHANNELS]) channel?: 'auto' | GuestChannel;
  /** Which template the words came from, if any: placeholders in body and subject are filled in. */
  @IsOptional() @IsUUID() templateId?: string;
  /** The stay the message is about; defaults to the guest's current or next stay. */
  @IsOptional() @IsUUID() reservationId?: string;
}

export class NoteDto {
  @IsString() @MaxLength(4000) body: string;
  @IsOptional() @IsUUID() reservationId?: string;
}

export class ConversationStatusDto {
  @IsIn(['open', 'closed']) status: 'open' | 'closed';
}
