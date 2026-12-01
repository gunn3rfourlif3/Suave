import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { FEED_SOURCES, FeedSource } from './ical.rules';

export class IcalOverviewDto {
  @IsUUID() propertyId: string;
}

export class AddFeedDto {
  @IsUUID() roomId: string;
  /** Chosen from the address when left out. */
  @IsOptional() @IsIn(FEED_SOURCES) source?: FeedSource;
  @IsString() @MaxLength(2000) url: string;
  @IsOptional() @IsString() @MaxLength(80) name?: string;
}

export class UpdateFeedDto {
  @IsOptional() @IsIn(FEED_SOURCES) source?: FeedSource;
  @IsOptional() @IsString() @MaxLength(2000) url?: string;
  @IsOptional() @IsString() @MaxLength(80) name?: string;
  @IsOptional() @IsBoolean() enabled?: boolean;
}
