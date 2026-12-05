import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mutatePersistentState, readPersistentState } from './storage.js';

const directory = path.dirname(fileURLToPath(import.meta.url));
const fallbackFile = path.join(process.env.DATA_DIR || path.join(directory, '..', 'data'), 'commission-policy.json');
const collection = 'ary_commission_policy';

export const COMMISSION_RATES = Object.freeze({
  home_services: Object.freeze({ label: 'Home Services', standardRate: 10, launchRate: 8 }),
  beauty_personal_care: Object.freeze({ label: 'Beauty & Personal Care', standardRate: 12, launchRate: 10 }),
  grocery: Object.freeze({ label: 'Grocery / Shop Orders', standardRate: 8, launchRate: 5 }),
  food_delivery: Object.freeze({ label: 'Food Delivery', standardRate: 10, launchRate: 8 }),
  ride: Object.freeze({ label: 'Ride Service', standardRate: 10, launchRate: 8 }),
  online_services: Object.freeze({ label: 'Online Services', standardRate: 12, launchRate: 10 }),
  parcel_delivery: Object.freeze({ label: 'Parcel Delivery', standardRate: 10, launchRate: 8 })
});

function addCalendarMonths(value, months) {
  const result = new Date(value);
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}

export function resolveCommissionCategory({ categorySlug = '', serviceType = '', source = '' } = {}) {
  const slug = String(categorySlug).toLowerCase();
  const type = String(serviceType).toLowerCase();
  const origin = String(source).toLowerCase();
  if (origin === 'grocery' || slug.includes('grocery')) return 'grocery';
  if (type === 'ride' || slug.includes('ride')) return 'ride';
  if (type === 'parcel_delivery' || slug.includes('parcel')) return 'parcel_delivery';
  if (type === 'food_delivery' || slug.includes('food') || slug.includes('restaurant') || slug === 'food-shops') return 'food_delivery';
  if (slug.includes('shop')) return 'grocery';
  if (slug.includes('beauty') || slug.includes('salon') || slug.includes('spa') || slug.includes('personal-care')) return 'beauty_personal_care';
  if (slug.includes('online') || slug.includes('digital') || slug.includes('web') || slug.includes('virtual')) return 'online_services';
  return 'home_services';
}

export async function getCommissionCampaign(now = new Date()) {
  const campaign = await mutatePersistentState(collection, fallbackFile, {}, state => {
    if (!state.startedAt) {
      state.startedAt = now.toISOString();
      state.endsAt = addCalendarMonths(now, 3).toISOString();
      state.durationMonths = 3;
    }
    return { startedAt: state.startedAt, endsAt: state.endsAt, durationMonths: state.durationMonths || 3 };
  });
  const active = Number.isFinite(Date.parse(campaign.endsAt)) && now.getTime() < Date.parse(campaign.endsAt);
  return { ...campaign, active };
}

export async function calculateCommission({ amount, categorySlug = '', serviceType = '', source = '', now = new Date() }) {
  const value = Number(amount);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Commission amount must be a non-negative whole-number LKR amount.');
  const category = resolveCommissionCategory({ categorySlug, serviceType, source });
  const rates = COMMISSION_RATES[category] || COMMISSION_RATES.home_services;
  const campaign = await getCommissionCampaign(now);
  const rate = campaign.active ? rates.launchRate : rates.standardRate;
  const fee = Math.round(value * rate / 100);
  return {
    category,
    categoryLabel: rates.label,
    rate,
    standardRate: rates.standardRate,
    launchRate: rates.launchRate,
    fee,
    providerNet: Math.max(0, value - fee),
    campaign: { startedAt: campaign.startedAt, endsAt: campaign.endsAt, active: campaign.active, durationMonths: campaign.durationMonths },
    currency: 'LKR'
  };
}

export async function getCommissionPolicy(now = new Date()) {
  const saved = await readPersistentState(collection, fallbackFile, {});
  const startedAt = saved?.startedAt || null;
  const endsAt = saved?.endsAt || null;
  const pendingStart = !startedAt;
  const active = Boolean(endsAt && Number.isFinite(Date.parse(endsAt)) && now.getTime() < Date.parse(endsAt));
  const campaign = { startedAt, endsAt, durationMonths: 3, active, pendingStart };
  return {
    currency: 'LKR',
    payer: 'service_partner',
    customerPlatformFee: 0,
    campaign,
    rates: Object.entries(COMMISSION_RATES).map(([category, item]) => ({
      category,
      label: item.label,
      launchRate: item.launchRate,
      standardRate: item.standardRate,
      activeRate: pendingStart || active ? item.launchRate : item.standardRate
    }))
  };
}
