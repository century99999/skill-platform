import { sql } from 'kysely';
import { ApiError } from '../../common/http';

export type Coordinates = { lat: number; lng: number };

export function readCoordinates(input: { lat?: number; lng?: number }): Coordinates | undefined {
  if (input.lat == null && input.lng == null) return undefined;
  if (input.lat == null || input.lng == null) throw new ApiError(40001, '需同时提供经纬度');
  return { lat: input.lat, lng: input.lng };
}

export function point({ lat, lng }: Coordinates) {
  return sql<string>`ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography`;
}

export function drivingMeters(from: Coordinates, to: Coordinates) {
  const rad = Math.PI / 180;
  const a =
    Math.sin(((to.lat - from.lat) * rad) / 2) ** 2 +
    Math.cos(from.lat * rad) *
      Math.cos(to.lat * rad) *
      Math.sin(((to.lng - from.lng) * rad) / 2) ** 2;
  return Math.round(6371008.8 * 2 * Math.asin(Math.sqrt(Math.min(1, a))) * 1.3);
}
