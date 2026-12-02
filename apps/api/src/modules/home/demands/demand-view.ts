import type { Selectable } from 'kysely';
import type { DemandApplications } from '../../../common/database.generated';
import { centsForResponse } from '../../../common/money';
import type { Demand } from './demand-state';

export function presentDemand(row: Demand, viewer?: string, detail = false) {
  const own = viewer === row.publisher_id;
  return {
    id: row.id,
    demand_no: row.demand_no,
    category_id: row.category_id,
    theme: row.theme,
    description: row.description,
    gender_pref: row.gender_pref,
    is_anonymous: row.is_anonymous,
    service_mode: row.service_mode,
    meeting_time: row.meeting_time,
    city_code: row.city_code,
    budget: centsForResponse(row.budget),
    status: row.status,
    close_reason: row.close_reason,
    expires_at: row.expires_at,
    like_count: row.like_count,
    apply_count: row.apply_count,
    created_at: row.created_at,
    is_mine: own,
    ...(row.is_anonymous ? {} : { publisher_id: row.publisher_id }),
    ...(detail && own ? { address: row.address } : {}),
  };
}

export function presentApplication(row: Selectable<DemandApplications>) {
  return { ...row, quote: row.quote === null ? null : centsForResponse(row.quote) };
}
