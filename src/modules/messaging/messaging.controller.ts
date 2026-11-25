import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '@modules/auth/jwt-auth.guard';
import { RolesGuard } from '@modules/auth/roles.guard';
import { Roles } from '@modules/auth/roles.decorator';
import { DESK, EDITORS, MessagingService } from './messaging.service';
import {
  ConversationStatusDto, CreateTemplateDto, InboxQuery, NoteDto, PreviewDto, PropertyQuery, SendMessageDto,
  StartConversationDto, UpdateTemplateDto,
} from './messaging.dto';

const uuid = new ParseUUIDPipe({ version: '4' });

/**
 * The guest inbox is the desk's: owners, managers and front desk. Housekeeping
 * and maintenance never see guest correspondence. Templates (and so what the
 * automations say) are changed by owners and managers only.
 */
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller()
export class MessagingController {
  constructor(private readonly service: MessagingService) {}

  @Get('message-templates') @Roles(...DESK)
  templates(@Query() q: PropertyQuery) {
    return this.service.templates(q.propertyId);
  }

  @Post('message-templates') @Roles(...EDITORS)
  createTemplate(@Body() body: CreateTemplateDto) {
    return this.service.createTemplate(body);
  }

  @Patch('message-templates/:id') @Roles(...EDITORS)
  updateTemplate(@Param('id', uuid) id: string, @Body() body: UpdateTemplateDto) {
    return this.service.updateTemplate(id, body);
  }

  @Post('message-templates/:id/preview') @Roles(...DESK)
  preview(@Param('id', uuid) id: string, @Body() body: PreviewDto) {
    return this.service.previewTemplate(id, body.reservationId);
  }

  @Get('conversations') @Roles(...DESK)
  inbox(@Query() q: InboxQuery) {
    return this.service.inbox(q);
  }

  @Get('conversations/unread') @Roles(...DESK)
  unread(@Query() q: PropertyQuery) {
    return this.service.unreadCount(q.propertyId);
  }

  @Post('conversations') @Roles(...DESK)
  start(@Body() body: StartConversationDto) {
    return this.service.start(body);
  }

  @Get('conversations/:id') @Roles(...DESK)
  conversation(@Param('id', uuid) id: string) {
    return this.service.conversation(id);
  }

  @Post('conversations/:id/read') @Roles(...DESK)
  read(@Param('id', uuid) id: string) {
    return this.service.markRead(id);
  }

  @Post('conversations/:id/status') @Roles(...DESK)
  status(@Param('id', uuid) id: string, @Body() body: ConversationStatusDto) {
    return this.service.setStatus(id, body);
  }

  @Post('conversations/:id/messages') @Roles(...DESK)
  send(@Param('id', uuid) id: string, @Body() body: SendMessageDto) {
    return this.service.send(id, body);
  }

  @Post('conversations/:id/notes') @Roles(...DESK)
  note(@Param('id', uuid) id: string, @Body() body: NoteDto) {
    return this.service.note(id, body);
  }

  @Get('reservations/:id/messages') @Roles(...DESK)
  reservationMessages(@Param('id', uuid) id: string) {
    return this.service.reservationMessages(id);
  }
}
