import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const int = (v, d) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d);

export function loadConfig(overrides = {}) {
  const cfg = {
    root,
    env: env.NODE_ENV || 'development',
    port: int(env.PORT, 3000),
    publicUrl: (env.PUBLIC_URL || `http://localhost:${int(env.PORT, 3000)}`).replace(/\/$/, ''),
    dataDir: path.resolve(env.DATA_DIR || path.join(root, 'data')),
    adminEmail: env.ADMIN_EMAIL || '',
    adminPassword: env.ADMIN_PASSWORD || '',
    currency: (env.CURRENCY || 'eur').toLowerCase(),
    subscription: {
      name: env.SUBSCRIPTION_NAME || 'Gold',
      priceCents: int(env.SUBSCRIPTION_PRICE_CENTS, 1500),
      periodDays: int(env.SUBSCRIPTION_PERIOD_DAYS, 30),
    },
    download: {
      ttlSeconds: int(env.DOWNLOAD_TTL_SECONDS, 600),
      maxUses: int(env.DOWNLOAD_MAX_USES, 3),
    },
    maxUploadBytes: int(env.MAX_UPLOAD_MB, 100) * 1024 * 1024,
    payment: {
      provider: env.PAYMENT_PROVIDER || 'mock',
      stripeSecretKey: env.STRIPE_SECRET_KEY || '',
      stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET || '',
    },
    sessionDays: 30,
    registerPerHour: int(env.REGISTER_PER_HOUR, 10),
    ...overrides,
  };
  cfg.isProd = cfg.env === 'production';
  if (cfg.isProd && cfg.payment.provider === 'mock') {
    throw new Error('PAYMENT_PROVIDER=mock est interdit en production.');
  }
  if (cfg.payment.provider === 'stripe' && (!cfg.payment.stripeSecretKey || !cfg.payment.stripeWebhookSecret)) {
    throw new Error('STRIPE_SECRET_KEY et STRIPE_WEBHOOK_SECRET sont requis avec PAYMENT_PROVIDER=stripe.');
  }
  return cfg;
}
