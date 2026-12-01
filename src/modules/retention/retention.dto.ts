import { IsString, Length } from 'class-validator';

export class EraseGuestDto {
  /** Kept on the profile: who asked, how and when, in the desk's words. */
  @IsString() @Length(3, 500)
  reason!: string;
}
