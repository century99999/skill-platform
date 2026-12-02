ALTER TABLE demands ADD COLUMN city_code text REFERENCES cities(code);
ALTER TABLE orders ADD COLUMN buyer_anonymous boolean NOT NULL DEFAULT false;

UPDATE orders o SET buyer_anonymous = true FROM demands d
WHERE o.source = 'demand' AND o.demand_id = d.id AND d.is_anonymous;

CREATE UNIQUE INDEX uq_orders_demand ON orders (demand_id) WHERE source = 'demand';
CREATE UNIQUE INDEX uq_demand_chosen_application ON demand_applications (demand_id) WHERE status = 'chosen';
CREATE INDEX idx_demands_pending ON demands (created_at) WHERE status = 'pending_payment';
CREATE INDEX idx_demands_open_expiry ON demands (expires_at) WHERE status = 'open';
CREATE INDEX idx_demands_city_open ON demands (city_code, id DESC) WHERE status = 'open';
CREATE INDEX idx_demands_owner ON demands (publisher_id, id DESC);
