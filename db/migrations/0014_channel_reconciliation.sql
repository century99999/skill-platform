CREATE TABLE channel_reconciliation_runs (
  report_day date NOT NULL,
  channel text NOT NULL CHECK (channel IN ('wechat', 'alipay', 'apple')),
  status text NOT NULL CHECK (status IN ('checked', 'error')),
  report_rows integer NOT NULL DEFAULT 0,
  differences integer NOT NULL DEFAULT 0,
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (report_day, channel)
);

CREATE TABLE channel_reconciliation_differences (
  report_day date NOT NULL,
  channel text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('payment', 'refund', 'split', 'platform_fee', 'iap', 'report')),
  reference text NOT NULL,
  reason text NOT NULL CHECK (reason IN ('missing_locally', 'missing_on_statement', 'mismatch', 'statement_unavailable')),
  local_value bigint,
  provider_value bigint,
  PRIMARY KEY (report_day, channel, kind, reference),
  FOREIGN KEY (report_day, channel) REFERENCES channel_reconciliation_runs(report_day, channel) ON DELETE CASCADE
);
