import { Router } from 'express';

const PUBLIC_KEYS = ['restaurant_name', 'currency', 'default_language', 'demo_payment_enabled', 'enabled_payment_methods', 'receipt_footer'];

export function publicSettingsRouter({ db }) {
  const router = Router();

  router.get('/settings', (req, res) => {
    const rows = db.prepare('SELECT key, value FROM settings').all();
    const out = {};
    for (const r of rows) {
      if (PUBLIC_KEYS.includes(r.key)) out[r.key] = r.value;
    }
    if (!('restaurant_name' in out)) out.restaurant_name = 'My Restaurant';
    if (!('currency' in out)) out.currency = 'MMK';
    if (!('default_language' in out)) out.default_language = 'en';
      if (!('demo_payment_enabled' in out)) out.demo_payment_enabled = '0';
      if (!('enabled_payment_methods' in out)) out.enabled_payment_methods = 'mmqr,kpay,wavepay,ayapay,counter';
      if (!('receipt_footer' in out)) out.receipt_footer = '';
    res.json(out);
  });

  return router;
}
