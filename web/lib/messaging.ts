'use client';
import { req } from './api';
import type { GuestChannel, Trigger } from './messaging-shared';
export * from './messaging-shared';

export interface Template {
  id: string; propertyId: string; name: string; trigger: Trigger; offsetDays: number; sendHour: number;
  purpose: 'service' | 'marketing'; subject: string; body: string; channels: GuestChannel[]; whatsappTemplate: string | null;
  active: boolean; updatedAt: string;
}
export type TemplateInput = Partial<Omit<Template, 'id' | 'updatedAt'>>;

export interface Attempt { channel: GuestChannel; to: string; ok: boolean; error?: string }
export interface Message {
  id: string; conversationId: string; reservationId: string | null; direction: 'out' | 'in' | 'note';
  channel: GuestChannel | 'note' | null; status: 'sending' | 'sent' | 'failed' | 'received' | 'noted';
  templateId: string | null; templateName: string | null; automation: boolean; recipient: string | null;
  subject: string | null; body: string; attempts: Attempt[]; error: string | null; authorName: string | null;
  sentAt: string | null; createdAt: string;
}
export interface ThreadSummary {
  id: string; guestId: string; guestName: string; vip: boolean; status: 'open' | 'closed'; lastMessageAt: string | null;
  lastMessagePreview: string | null; lastInboundAt: string | null; unread: boolean; failed: number;
  nextReference: string | null; nextCheckIn: string | null; nextStatus: string | null;
}
export interface Thread {
  id: string; status: 'open' | 'closed'; propertyId: string;
  guest: { id: string; name: string; email: string | null; phone: string | null; vip: boolean };
  whatsappWindowOpen: boolean; channelsConfigured: GuestChannel[]; messages: Message[];
  stays: { id: string; reference: string; status: string; checkIn: string; checkOut: string; roomName: string }[];
}

const json = (b: unknown) => ({ body: JSON.stringify(b) });

export const messaging = {
  templates: (propertyId: string) => req<Template[]>(`/message-templates?propertyId=${propertyId}`),
  createTemplate: (body: TemplateInput & { propertyId: string; name: string; trigger: Trigger; body: string }) =>
    req<Template>('/message-templates', { method: 'POST', ...json(body) }),
  updateTemplate: (id: string, body: TemplateInput) => req<Template>(`/message-templates/${id}`, { method: 'PATCH', ...json(body) }),
  preview: (id: string, reservationId?: string) =>
    req<{ subject: string; body: string; html: string }>(`/message-templates/${id}/preview`, { method: 'POST', ...json({ reservationId }) }),
  inbox: (propertyId: string, show: 'open' | 'closed' | 'unread' | 'all' = 'open', q = '') =>
    req<ThreadSummary[]>(`/conversations?propertyId=${propertyId}&show=${show}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`),
  unread: (propertyId: string) => req<{ unread: number }>(`/conversations/unread?propertyId=${propertyId}`),
  start: (body: { guestId?: string; reservationId?: string; propertyId?: string }) =>
    req<Thread>('/conversations', { method: 'POST', ...json(body) }),
  thread: (id: string) => req<Thread>(`/conversations/${id}`),
  read: (id: string) => req(`/conversations/${id}/read`, { method: 'POST' }),
  setStatus: (id: string, status: 'open' | 'closed') => req(`/conversations/${id}/status`, { method: 'POST', ...json({ status }) }),
  send: (id: string, body: { body: string; subject?: string; channel?: 'auto' | GuestChannel; templateId?: string; reservationId?: string }) =>
    req<Message>(`/conversations/${id}/messages`, { method: 'POST', ...json(body) }),
  note: (id: string, body: { body: string; reservationId?: string }) =>
    req<Message>(`/conversations/${id}/notes`, { method: 'POST', ...json(body) }),
  forReservation: (id: string) => req<{ conversationId: string | null; messages: Message[] }>(`/reservations/${id}/messages`),
};
