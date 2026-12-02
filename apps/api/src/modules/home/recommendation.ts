import { sql, type RawBuilder } from 'kysely';

export function recommendationScore(
  relevance: RawBuilder<number>,
  distance: RawBuilder<number | null>,
) {
  return sql<number>`
    (${relevance}) * coalesce(g.recommend_weight, 1)::float8 *
    (0.65 + s.rating_avg::float8 * 0.07) *
    (case when s.created_at >= now() - interval '30 days' and s.order_count < 5 then 1.20 else 1.0 end) *
    (1 / (1 + coalesce(${distance}, 0)::float8 / 8000))
  `;
}
