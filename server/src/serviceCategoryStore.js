import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mutatePersistentState, readPersistentState } from './storage.js';

const serverDir = path.dirname(fileURLToPath(import.meta.url));
const categoriesDataDir = process.env.DATA_DIR || (process.env.VERCEL ? path.join('/tmp', 'ary_data') : path.join(serverDir, '..', 'data'));
const categoriesFile = path.join(categoriesDataDir, 'service-categories.json');
const collection = 'ary_service_categories';

export const DEFAULT_SERVICE_CATEGORIES = Object.freeze([
  { id: 'cat-electrical', slug: 'electrical-repair', name: 'Electrical Repair', description: 'Wiring, lights, switches and electrical appliances', icon: 'Zap', color: 'yellow', isActive: true, isCustom: false },
  { id: 'cat-plumbing', slug: 'plumbing', name: 'Plumbing', description: 'Pipes, taps, bathroom fittings and leak repairs', icon: 'Wrench', color: 'blue', isActive: true, isCustom: false },
  { id: 'cat-food-shops', slug: 'food-shops', name: 'Food Shops', description: 'Fresh meals, bakery items and local kitchens', icon: 'UtensilsCrossed', color: 'peach', isActive: true, isCustom: false },
  { id: 'cat-grocery', slug: 'grocery-products', name: 'Grocery Products', description: 'Everyday grocery items and household essentials', icon: 'ShoppingBasket', color: 'green', isActive: true, isCustom: false },
  { id: 'cat-beauty', slug: 'beauty-personal-care', name: 'Beauty & Personal Care', description: 'Salon, grooming, bridal and personal care services', icon: 'Sparkles', color: 'peach', isActive: true, isCustom: false },
  { id: 'cat-online', slug: 'online-services', name: 'Online Services', description: 'Design, IT support, tutoring and digital work', icon: 'Layers', color: 'green', isActive: true, isCustom: false },
  { id: 'cat-other', slug: 'other-services', name: 'Other Services', description: 'AC servicing, carpentry, cleaning and general repairs', icon: 'Sparkles', color: 'lilac', isActive: true, isCustom: false }
]);

export function slugifyCategoryName(name = '') {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 64);
}

function normalizeCategoryRecord(raw, fallbackIdx = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const slug = slugifyCategoryName(raw.slug || raw.name || '');
  const name = String(raw.name || '').trim().slice(0, 80);
  if (!slug || !name) return null;
  return {
    id: String(raw.id || `cat-${slug}-${fallbackIdx}`),
    slug,
    name,
    description: String(raw.description || '').trim().slice(0, 300),
    icon: String(raw.icon || 'Sparkles'),
    color: String(raw.color || 'lilac'),
    isActive: raw.isActive !== false,
    isCustom: Boolean(raw.isCustom),
    createdAt: raw.createdAt || null,
    approvedBy: raw.approvedBy || null
  };
}

function mergeWithDefaults(list = []) {
  const bySlug = new Map();
  for (const def of DEFAULT_SERVICE_CATEGORIES) {
    bySlug.set(def.slug, { ...def });
  }
  for (let i = 0; i < list.length; i++) {
    const normalized = normalizeCategoryRecord(list[i], i);
    if (!normalized) continue;
    bySlug.set(normalized.slug, normalized);
  }
  return [...bySlug.values()];
}

export async function readServiceCategories({ includeInactive = false } = {}) {
  const saved = await readPersistentState(collection, categoriesFile, DEFAULT_SERVICE_CATEGORIES);
  const merged = mergeWithDefaults(Array.isArray(saved) ? saved : DEFAULT_SERVICE_CATEGORIES);
  return includeInactive ? merged : merged.filter(cat => cat.isActive !== false);
}

export async function findServiceCategory(slugOrName) {
  const raw = String(slugOrName || '').trim();
  if (!raw) return null;
  const slug = slugifyCategoryName(raw);
  const lower = raw.toLowerCase();
  const categories = await readServiceCategories({ includeInactive: true });
  return categories.find(cat => cat.slug === slug || cat.name.toLowerCase() === lower) || null;
}

export async function approveServiceCategory({ slug, name, description = '', icon = 'Sparkles', color = 'lilac', approvedBy = null }) {
  const cleanName = String(name || '').trim().slice(0, 80);
  const cleanSlug = slugifyCategoryName(slug || cleanName);
  if (!cleanSlug || !cleanName) return null;

  let savedCategory = null;
  await mutatePersistentState(collection, categoriesFile, DEFAULT_SERVICE_CATEGORIES, state => {
    const merged = mergeWithDefaults(Array.isArray(state) ? state : DEFAULT_SERVICE_CATEGORIES);
    const idx = merged.findIndex(item => item.slug === cleanSlug || item.name.toLowerCase() === cleanName.toLowerCase());
    const now = new Date().toISOString();
    if (idx >= 0) {
      merged[idx] = {
        ...merged[idx],
        isActive: true,
        description: merged[idx].description || String(description || `${cleanName} local services`).trim().slice(0, 300),
        approvedBy: approvedBy || merged[idx].approvedBy || null
      };
      savedCategory = merged[idx];
    } else {
      const created = {
        id: `cat-${crypto.randomUUID().slice(0, 8)}`,
        slug: cleanSlug,
        name: cleanName,
        description: String(description || `Verified ${cleanName} professionals near you`).trim().slice(0, 300),
        icon,
        color,
        isActive: true,
        isCustom: true,
        createdAt: now,
        approvedBy
      };
      merged.push(created);
      savedCategory = created;
    }
    state.splice(0, state.length, ...merged);
    return savedCategory;
  });
  return savedCategory;
}

export async function saveAdminServiceCategories(nextList = []) {
  const normalized = [];
  for (let i = 0; i < (Array.isArray(nextList) ? nextList.length : 0); i++) {
    const rec = normalizeCategoryRecord(nextList[i], i);
    if (rec) normalized.push(rec);
  }
  await mutatePersistentState(collection, categoriesFile, DEFAULT_SERVICE_CATEGORIES, state => {
    state.splice(0, state.length, ...normalized);
    return state;
  });
  return normalized;
}
