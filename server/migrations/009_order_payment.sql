-- 009_order_payment.sql
-- Optional pay-first demo payment tracking per order.
-- Controlled by setting key `demo_payment_enabled` ('1' = pay before kitchen/admin alert, '0' = immediate).

ALTER TABLE orders ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'paid'
  CHECK (payment_status IN ('pending_payment', 'paid'));
ALTER TABLE orders ADD COLUMN payment_method TEXT;
ALTER TABLE orders ADD COLUMN payment_ref TEXT;
ALTER TABLE orders ADD COLUMN paid_at TEXT;

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('demo_payment_enabled', '0'),
  ('default_language', 'en');
