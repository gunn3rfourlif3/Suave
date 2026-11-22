import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '@modules/auth/jwt-auth.guard';
import { RolesGuard } from '@modules/auth/roles.guard';
import { Roles } from '@modules/auth/roles.decorator';
import { HousekeepingService } from './housekeeping.service';
import {
  BoardQuery, CreateTaskDto, CreateTicketDto, RoomStatusDto, TicketsQuery, UpdateTaskDto, UpdateTicketDto,
} from './housekeeping.dto';

/**
 * The board carries no guest names, so every staff role may read it.
 * Room status changes are open to every role here and decided per transition
 * by housekeeping.rules.ts (a housekeeper cleans, a manager inspects,
 * maintenance takes rooms out of order and back).
 */
const STAFF = ['vendor_owner', 'manager', 'front_desk', 'housekeeping', 'maintenance'] as const;
const TASKS = ['vendor_owner', 'manager', 'front_desk', 'housekeeping'] as const;
const FIXERS = ['vendor_owner', 'manager', 'maintenance'] as const;

const uuid = new ParseUUIDPipe({ version: '4' });

@UseGuards(JwtAuthGuard, RolesGuard)
@Controller()
export class HousekeepingController {
  constructor(private readonly service: HousekeepingService) {}

  @Get('housekeeping/board') @Roles(...STAFF)
  board(@Query() q: BoardQuery) {
    return this.service.board(q);
  }

  @Get('housekeeping/staff') @Roles(...STAFF)
  staff() {
    return this.service.staff();
  }

  @Post('rooms/:id/status') @Roles(...STAFF)
  setRoomStatus(@Param('id', uuid) id: string, @Body() body: RoomStatusDto) {
    return this.service.setRoomStatus(id, body);
  }

  @Get('rooms/:id/status-history') @Roles(...STAFF)
  roomHistory(@Param('id', uuid) id: string) {
    return this.service.roomHistory(id);
  }

  @Post('rooms/:id/serviced') @Roles(...TASKS)
  serviced(@Param('id', uuid) id: string) {
    return this.service.serviced(id);
  }

  @Post('housekeeping/tasks') @Roles(...TASKS)
  createTask(@Body() body: CreateTaskDto) {
    return this.service.createTask(body);
  }

  @Patch('housekeeping/tasks/:id') @Roles(...TASKS)
  updateTask(@Param('id', uuid) id: string, @Body() body: UpdateTaskDto) {
    return this.service.updateTask(id, body);
  }

  @Get('maintenance/tickets') @Roles(...STAFF)
  listTickets(@Query() q: TicketsQuery) {
    return this.service.listTickets(q);
  }

  /** Anyone may report a fault; only owners, managers and maintenance take a room out of order with it. */
  @Post('maintenance/tickets') @Roles(...STAFF)
  createTicket(@Body() body: CreateTicketDto) {
    return this.service.createTicket(body);
  }

  @Get('maintenance/tickets/:id') @Roles(...STAFF)
  ticket(@Param('id', uuid) id: string) {
    return this.service.ticket(id);
  }

  @Patch('maintenance/tickets/:id') @Roles(...FIXERS)
  updateTicket(@Param('id', uuid) id: string, @Body() body: UpdateTicketDto) {
    return this.service.updateTicket(id, body);
  }
}
