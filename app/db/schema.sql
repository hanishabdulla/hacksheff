CREATE TABLE IF NOT EXISTS sim_runs (
  run_id uuid PRIMARY KEY,
  device_id text NOT NULL,
  model text NOT NULL,
  gravity double precision NOT NULL,
  length_m double precision NOT NULL,
  length2_m double precision,
  mass_kg double precision NOT NULL,
  initial_angle_deg double precision,
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  is_simulated_class boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sim_samples (
  time timestamptz NOT NULL,
  run_id uuid NOT NULL,
  t_sim double precision NOT NULL,
  theta1 double precision NOT NULL,
  omega1 double precision NOT NULL,
  theta2 double precision,
  omega2 double precision,
  energy double precision
);
SELECT create_hypertable('sim_samples', by_range('time', INTERVAL '1 hour'), if_not_exists => true);
CREATE UNIQUE INDEX IF NOT EXISTS sim_samples_dedupe ON sim_samples (run_id, t_sim, time);
ALTER TABLE sim_samples SET (timescaledb.compress,
  timescaledb.compress_segmentby = 'run_id', timescaledb.compress_orderby = 'time');
SELECT add_compression_policy('sim_samples', INTERVAL '1 hour', if_not_exists => true);

CREATE TABLE IF NOT EXISTS learning_events (
  time timestamptz NOT NULL,
  device_id text NOT NULL,
  kind text NOT NULL,
  topic text,
  page text,
  latency_ms integer
);
ALTER TABLE learning_events ADD COLUMN IF NOT EXISTS event_id uuid;
SELECT create_hypertable('learning_events', by_range('time', INTERVAL '1 day'), if_not_exists => true);
CREATE UNIQUE INDEX IF NOT EXISTS learning_events_dedupe ON learning_events (event_id, time);

CREATE MATERIALIZED VIEW IF NOT EXISTS sim_samples_1s
WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
SELECT run_id, time_bucket('1 second', time) AS bucket,
       max(abs(theta1)) AS amplitude,
       avg(energy) AS energy_avg,
       max(energy) - min(energy) AS energy_spread
FROM sim_samples GROUP BY run_id, bucket WITH NO DATA;
SELECT add_continuous_aggregate_policy('sim_samples_1s',
  start_offset => INTERVAL '1 day', end_offset => INTERVAL '1 second',
  schedule_interval => INTERVAL '10 seconds', if_not_exists => true);

CREATE MATERIALIZED VIEW IF NOT EXISTS questions_5m
WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
SELECT time_bucket('5 minutes', time) AS bucket, topic, count(*) AS n
FROM learning_events WHERE kind = 'question'
GROUP BY bucket, topic WITH NO DATA;
SELECT add_continuous_aggregate_policy('questions_5m',
  start_offset => INTERVAL '1 day', end_offset => INTERVAL '1 minute',
  schedule_interval => INTERVAL '30 seconds', if_not_exists => true);

CREATE OR REPLACE VIEW run_periods AS
WITH x AS (
  SELECT run_id, t_sim, theta1,
         lag(theta1) OVER w AS prev_theta, lag(t_sim) OVER w AS prev_t
  FROM sim_samples WINDOW w AS (PARTITION BY run_id ORDER BY t_sim, time)
), c AS (
  SELECT run_id,
         prev_t + (t_sim - prev_t) * (0 - prev_theta) / NULLIF(theta1 - prev_theta, 0) AS t_cross
  FROM x WHERE prev_theta < 0 AND theta1 >= 0
)
SELECT run_id, count(*) AS crossings,
       (max(t_cross) - min(t_cross)) / NULLIF(count(*) - 1, 0) AS period_s
FROM c GROUP BY run_id;

CREATE OR REPLACE VIEW class_pendulum_law AS
SELECT count(*) AS runs,
       regr_slope(ln(p.period_s), ln(r.length_m)) AS exponent,
       regr_r2(ln(p.period_s), ln(r.length_m)) AS r2,
       avg(4 * pi()^2 * r.length_m / p.period_s^2 / r.gravity) AS g_ratio
FROM run_periods p JOIN sim_runs r USING (run_id)
WHERE r.model = 'pendulum1' AND p.crossings >= 3
  AND p.period_s > 0 AND r.length_m > 0 AND r.gravity > 0
  AND abs(coalesce(r.initial_angle_deg, 10)) <= 20;

-- Real-time multiuser notebook collaboration (Tiger Data Cloud DB)
CREATE TABLE IF NOT EXISTS collab_rooms (
  room_id text PRIMARY KEY,
  title text NOT NULL DEFAULT 'Shared notebook',
  snapshot jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS collab_ops (
  seq bigserial PRIMARY KEY,
  room_id text NOT NULL REFERENCES collab_rooms(room_id) ON DELETE CASCADE,
  peer_id text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS collab_ops_room_seq_idx ON collab_ops (room_id, seq);

CREATE TABLE IF NOT EXISTS collab_presence (
  room_id text NOT NULL REFERENCES collab_rooms(room_id) ON DELETE CASCADE,
  peer_id text NOT NULL,
  name text NOT NULL,
  color text NOT NULL,
  page_id text,
  x double precision,
  y double precision,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, peer_id)
);
