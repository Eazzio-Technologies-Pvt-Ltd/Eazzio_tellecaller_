-- Additive-only migration for Salary, Target & Incentive feature
-- Safe to run on existing company_<reg_num> tenant schemas: never drops or resets existing data.

-- 1. Add approval status columns to existing sales table (if missing)
ALTER TABLE sales ADD COLUMN IF NOT EXISTS status VARCHAR(20) DEFAULT 'pending';
ALTER TABLE sales ADD COLUMN IF NOT EXISTS reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMP DEFAULT NULL;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS rejection_reason TEXT DEFAULT NULL;
CREATE INDEX IF NOT EXISTS idx_sales_status_date ON sales(telecaller_id, status, date);

-- 2. Salary Plans
CREATE TABLE IF NOT EXISTS salary_plans (
  id SERIAL PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  base_salary NUMERIC(12,2) NOT NULL DEFAULT 0,
  target_calling_minutes INTEGER NOT NULL DEFAULT 0,
  target_connected_calls INTEGER NOT NULL DEFAULT 0,
  target_efficiency_pct NUMERIC(5,2) NOT NULL DEFAULT 0,
  target_sales INTEGER NOT NULL DEFAULT 0,
  weight_calling_minutes INTEGER NOT NULL DEFAULT 25,
  weight_connected_calls INTEGER NOT NULL DEFAULT 25,
  weight_efficiency INTEGER NOT NULL DEFAULT 25,
  weight_sales INTEGER NOT NULL DEFAULT 25,
  below_target_policy VARCHAR(30) NOT NULL DEFAULT 'pro_rata', -- pro_rata | full_base | hold_for_review
  min_call_seconds INTEGER NOT NULL DEFAULT 1,
  max_incentive NUMERIC(12,2) DEFAULT NULL,
  incentives_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE salary_plans ADD COLUMN IF NOT EXISTS incentives_enabled BOOLEAN NOT NULL DEFAULT TRUE;

-- 3. Incentive Rules attached to a Salary Plan
CREATE TABLE IF NOT EXISTS incentive_rules (
  id SERIAL PRIMARY KEY,
  plan_id INTEGER NOT NULL REFERENCES salary_plans(id) ON DELETE CASCADE,
  rule_type VARCHAR(40) NOT NULL, -- per_extra_sale | per_extra_connected_call | per_extra_calling_minute | efficiency_slab
  amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  min_value NUMERIC(8,2) DEFAULT NULL,
  max_value NUMERIC(8,2) DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_incentive_rules_plan ON incentive_rules(plan_id);

-- 4. Salary Plan Assignments (per telecaller with effective dates)
CREATE TABLE IF NOT EXISTS salary_plan_assignments (
  id SERIAL PRIMARY KEY,
  telecaller_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_id INTEGER NOT NULL REFERENCES salary_plans(id) ON DELETE RESTRICT,
  effective_from DATE NOT NULL,
  effective_to DATE DEFAULT NULL,
  approved_leave_days INTEGER NOT NULL DEFAULT 0,
  assigned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_salary_assign_user_dates ON salary_plan_assignments(telecaller_id, effective_from, effective_to);

-- 5. Monthly Salary Calculations
CREATE TABLE IF NOT EXISTS salary_calculations (
  id SERIAL PRIMARY KEY,
  telecaller_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  month VARCHAR(7) NOT NULL, -- YYYY-MM in Asia/Kolkata
  plan_id INTEGER REFERENCES salary_plans(id) ON DELETE SET NULL,
  plan_snapshot JSONB DEFAULT NULL,
  actual_working_minutes INTEGER NOT NULL DEFAULT 0,
  actual_calling_minutes INTEGER NOT NULL DEFAULT 0,
  actual_total_calls INTEGER NOT NULL DEFAULT 0,
  actual_connected_calls INTEGER NOT NULL DEFAULT 0,
  actual_efficiency_pct NUMERIC(6,2) NOT NULL DEFAULT 0,
  actual_sales INTEGER NOT NULL DEFAULT 0,
  achievement_pct NUMERIC(6,2) NOT NULL DEFAULT 0,
  target_met BOOLEAN NOT NULL DEFAULT FALSE,
  pro_rata_factor NUMERIC(6,4) NOT NULL DEFAULT 1.0000,
  base_payable NUMERIC(12,2) NOT NULL DEFAULT 0,
  incentive_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  adjustment_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  total_payable NUMERIC(12,2) NOT NULL DEFAULT 0,
  status VARCHAR(30) NOT NULL DEFAULT 'estimated', -- estimated | under_review | approved | paid
  breakdown_json JSONB DEFAULT NULL,
  fair_use_flags JSONB DEFAULT '[]'::jsonb,
  data_incomplete BOOLEAN NOT NULL DEFAULT FALSE,
  last_synced_at TIMESTAMP DEFAULT NULL,
  approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approved_at TIMESTAMP DEFAULT NULL,
  paid_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  paid_at TIMESTAMP DEFAULT NULL,
  payment_reference VARCHAR(150) DEFAULT NULL,
  calculated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (telecaller_id, month)
);
CREATE INDEX IF NOT EXISTS idx_salary_calc_month ON salary_calculations(month, status);

-- 6. Salary Adjustments (manual admin +/- with mandatory reason)
CREATE TABLE IF NOT EXISTS salary_adjustments (
  id SERIAL PRIMARY KEY,
  calculation_id INTEGER NOT NULL REFERENCES salary_calculations(id) ON DELETE CASCADE,
  telecaller_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  month VARCHAR(7) NOT NULL,
  amount NUMERIC(12,2) NOT NULL,
  reason TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_salary_adj_calc ON salary_adjustments(calculation_id);

-- 7. Salary Audit Logs
CREATE TABLE IF NOT EXISTS salary_audit_logs (
  id SERIAL PRIMARY KEY,
  entity_type VARCHAR(50) NOT NULL, -- salary_plan | assignment | calculation | adjustment | sale_approval
  entity_id INTEGER DEFAULT NULL,
  telecaller_id INTEGER DEFAULT NULL,
  action VARCHAR(50) NOT NULL,
  actor_id INTEGER DEFAULT NULL,
  actor_role VARCHAR(30) DEFAULT NULL,
  details JSONB DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_salary_audit_created ON salary_audit_logs(created_at DESC);
