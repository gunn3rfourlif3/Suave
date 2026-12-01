import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Matches, Max, Min } from 'class-validator';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_MSG = { message: 'dates are written YYYY-MM-DD' };

export class ReportRangeDto {
  @IsUUID() propertyId: string;
  /** First night. */
  @Matches(DATE, DATE_MSG) from: string;
  /** The day after the last night, like a departure. */
  @Matches(DATE, DATE_MSG) to: string;
}

export class PaceDto extends ReportRangeDto {
  /** How many days before the window opens the curve starts. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(7) @Max(365) lead?: number;
}
