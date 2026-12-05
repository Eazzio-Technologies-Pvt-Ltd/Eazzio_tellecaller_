ALTER TABLE users
  ADD COLUMN IF NOT EXISTS salary NUMERIC(12, 2);

ALTER TABLE call_logs
  ADD COLUMN IF NOT EXISTS client_request_id VARCHAR(100);

CREATE TABLE IF NOT EXISTS salary_plans (
  id SERIAL PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  base_salary NUMERIC(12, 2) NOT NULL DEFAULT 0,
  target_calling_minutes INTEGER NOT NULL DEFAULT 0,
  target_connected_calls INTEGER NOT NULL DEFAULT 0,
  target_efficiency_pct NUMERIC(5, 2) NOT NULL DEFAULT 0,
  target_sales INTEGER NOT NULL DEFAULT 0,
  weight_calling_minutes INTEGER NOT NULL DEFAULT 25,
  weight_connected_calls INTEGER NOT NULL DEFAULT 25,
  weight_efficiency INTEGER NOT NULL DEFAULT 25,
  weight_sales INTEGER NOT NULL DEFAULT 25,
  below_target_policy VARCHAR(30) NOT NULL DEFAULT 'pro_rata',
  min_call_seconds INTEGER NOT NULL DEFAULT 1,
  max_incentive NUMERIC(12, 2),
  incentives_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE salary_plans
  ADD COLUMN IF NOT EXISTS incentives_enabled BOOLEAN NOT NULL DEFAULT TRUE;

CREATE UNIQUE INDEX IF NOT EXISTS uq_call_logs_telecaller_request
  ON call_logs (telecaller_id, client_request_id)
  WHERE client_request_id IS NOT NULL;

ALTER TABLE direct_call_logs
  ADD COLUMN IF NOT EXISTS client_request_id VARCHAR(100);

CREATE UNIQUE INDEX IF NOT EXISTS uq_direct_call_logs_telecaller_request
  ON direct_call_logs (telecaller_id, client_request_id)
  WHERE client_request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS admin_monitor_settings (
  id SERIAL PRIMARY KEY,
  admin_id INTEGER NOT NULL,
  company_reg_num VARCHAR(100) NOT NULL DEFAULT '',
  grid_size INTEGER NOT NULL DEFAULT 2,
  sort_by VARCHAR(30) NOT NULL DEFAULT 'name',
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT admin_monitor_settings_admin_company_key
    UNIQUE (admin_id, company_reg_num)
);
