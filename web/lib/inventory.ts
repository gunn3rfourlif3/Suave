'use client';
import { claims, req } from './api';
import type { Bed } from './beds';

export const PROPERTY_TYPES = [
  { value: 'boutique_hotel', label: 'Boutique hotel' },
  { value: 'villa', label: 'Villa' },
  { value: 'guesthouse', label: 'Guesthouse' },
  { value: 'short_term_rental', label: 'Short-term rental' },
] as const;
export type PropertyType = (typeof PROPERTY_TYPES)[number]['value'];
export const propertyTypeLabel = (t: string) => PROPERTY_TYPES.find((p) => p.value === t)?.label ?? t;

export interface Address {
  line1?: string; line2?: string; suburb?: string; city?: string; province?: string; postalCode?: string; country?: string;
}

export interface PropertySummary {
  id: string; name: string; type: PropertyType; status: 'active' | 'archived'; address: Address; timezone: string;
  checkInTime: string; checkOutTime: string; roomTypeCount: number; roomCount: number; activeRoomCount: number;
}

export interface Property {
  id: string; name: string; type: PropertyType; description: string | null; address: Address; email: string | null;
  phone: string | null; timezone: string; checkInTime: string; checkOutTime: string; status: 'active' | 'archived';
  /** Basis points: 100 = 1%. */
  tourismLevyBps: number;
  /** Share of the stay asked as a deposit, basis points (5000 = 50%). */
  depositBps: number;
  /** Held on the guest's card for damage, cents. */
  damageHoldCents: number;
  /** The supplier on tax invoices. */
  legalName?: string | null;
  vatNumber?: string | null;
  registrationNumber?: string | null;
  invoicePrefix?: string | null;
}

export interface RoomType {
  id: string; propertyId: string; name: string; code: string | null; description: string | null;
  maxOccupancy: number; maxAdults: number | null; maxChildren: number | null; bedConfiguration: Bed[];
  amenities: string[]; sizeSqm: number | null; sortOrder: number; roomCount: number;
}

export interface Room {
  id: string; propertyId: string; roomTypeId: string; name: string; floor: string | null; notes: string | null;
  active: boolean; sortOrder: number; roomTypeName: string; roomTypeCode: string | null;
}

export type PropertyDetail = Property & { roomTypes: RoomType[]; rooms: Room[] };

export type PropertyInput = Partial<Omit<Property, 'id'>>;
export type RoomTypeInput = Partial<Omit<RoomType, 'id' | 'roomCount'>>;
export type RoomInput = Partial<Pick<Room, 'roomTypeId' | 'name' | 'floor' | 'notes' | 'active' | 'sortOrder'>>;

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export const inventory = {
  properties: () => req<PropertySummary[]>('/properties'),
  property: (id: string) => req<PropertyDetail>(`/properties/${id}`),
  createProperty: (body: PropertyInput) => req<Property>('/properties', json('POST', body)),
  updateProperty: (id: string, body: PropertyInput) => req<Property>(`/properties/${id}`, json('PATCH', body)),
  removeProperty: (id: string) => req(`/properties/${id}`, { method: 'DELETE' }),

  createRoomType: (body: RoomTypeInput) => req<RoomType>('/room-types', json('POST', body)),
  updateRoomType: (id: string, body: RoomTypeInput) => req<RoomType>(`/room-types/${id}`, json('PATCH', body)),
  removeRoomType: (id: string) => req(`/room-types/${id}`, { method: 'DELETE' }),

  createRoom: (body: RoomInput) => req<Room>('/rooms', json('POST', body)),
  updateRoom: (id: string, body: RoomInput) => req<Room>(`/rooms/${id}`, json('PATCH', body)),
  removeRoom: (id: string) => req(`/rooms/${id}`, { method: 'DELETE' }),
};

/**
 * Mirrors the API's WRITE roles. Display only: hiding the buttons saves the
 * front desk a 403, the API is what actually refuses.
 */
export const canEditInventory = () => {
  const roles = claims()?.roles ?? [];
  return roles.includes('vendor_owner') || roles.includes('manager');
};

export const cityLine = (a: Address | undefined) => [a?.suburb, a?.city].filter(Boolean).join(', ');
