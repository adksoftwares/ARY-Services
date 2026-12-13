import 'dotenv/config';
import http from 'node:http';
import express from 'express';
import cors from 'cors';
import pg from 'pg';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import rateLimit from 'express-rate-limit';
import { findLiveUserForToken } from './sessionIdentity.js';
import { summarizeProviderTrust } from './providerTrust.js';
import { summarizeMarketplaceOperations } from './marketplaceOperations.js';
import { calculateCommission, getCommissionPolicy } from './commissionPolicy.js';

import {
  getUsers,
  getUserById,
  saveUsers,
  addUser,
  readPersistentState,
  mutatePersistentState,
  updateUser,
  deleteUser,
  getBookings,
  addBooking,
  updateBooking,
  getReviews,
  addReview,
  getReviewsByProvider,
  getReviewByBooking,
  recordEscrowRelease,
  recordDisputeRefund,
  recordDisputeSplit,
  recordCallOutFeeCompensation,
  recordPayoutSettlement,
  getLedgerEntries,
  getLedgerByBooking,
  getWalletBalance,
  recordAdminAuditEvent,
  listAdminAuditEvents,
  initStorage,
  initPostgresTables,
  setActivePostgresPool,
  verifyPassword,
  hashPassword
} from './storage.js';

import { sendOtp, verifyOtp, normalizePhone, setOtpStoragePool } from './otpService.js';
import { subscribeToEvents, broadcastEvent } from './eventHub.js';
import { calculateDistanceKm, estimateEtaMinutes, resolveCoordinatesFromLocation, searchSriLankaLocations, reverseGeocodeLocation } from './geoService.js';
import { issueSecurityChallenge, verifySecurityChallenge, setSecurityChallengeStoragePool } from './securityShield.js';
import { registerGroceryRoutes } from './groceryRoutes.js';
import { registerRoleAccessRoutes } from './roleAccessRoutes.js';
import { registerDedicatedAccountRoutes } from './dedicatedAccountRoutes.js';
import { listNotifications, markNotificationRead, markAllNotificationsRead, persistEventNotifications } from './notificationService.js';
import {
  approveServiceCategory,
  findServiceCategory,
  readServiceCategories,
  saveAdminServiceCategories,
  slugifyCategoryName
} from './serviceCategoryStore.js';

const PROVIDER_SERVICE_CATEGORIES = new Map([
  ['food-shops', 'Food Shops'],
  ['electrical-repair', 'Electrical Repair'],
  ['plumbing', 'Plumbing'],
  ['grocery-products', 'Grocery Products'],
  ['other-services', 'Other Services'],
  ['beauty-personal-care', 'Beauty & Personal Care'],
  ['online-services', 'Online Services']
]);

const serverDirectory = path.dirname(fileURLToPath(import.meta.url));
const commissionSettlementDataDir = process.env.DATA_DIR || (process.env.VERCEL ? path.join('/tmp', 'ary_data') : path.join(serverDirectory, '..', 'data'));
const commissionSettlementFile = path.join(commissionSettlementDataDir, 'commission-settlements.json');
const emptyCommissionSettlementState = { requests: [] };
const kycDocumentsFile = path.join(commissionSettlementDataDir, 'kyc-documents.json');
const KYC_DOCUMENTS_COLLECTION = 'kyc_documents';
const KYC_MAX_BYTES = 2 * 1024 * 1024; // 2 MB max per decoded KYC file

export function sanitizeUser(user) {
  if (!user || typeof user !== 'object') return null;
  const {
    passwordHash: _passwordHash,
    nicDocument: _nicDocument,
    tradeCertificate: _tradeCertificate,
    bankAccount: _bankAccount,
    tokenVersion: _tokenVersion,
    passwordChangedAt: _passwordChangedAt,
    otpSecret: _otpSecret,
    ...safe
  } = user;
  if (user.roleApplications && typeof user.roleApplications === 'object') {
    const safeApps = {};
    for (const [role, appData] of Object.entries(user.roleApplications)) {
      if (!appData || typeof appData !== 'object') {
        safeApps[role] = appData;
        continue;
      }
      const details = appData.details && typeof appData.details === 'object'
        ? (() => {
            const { nicDocument: _nd, tradeCertificate: _tc, ...restDetails } = appData.details;
            return restDetails;
          })()
        : appData.details;
      safeApps[role] = { ...appData, details };
    }
    safe.roleApplications = safeApps;
  }
  return safe;
}

function validateKycDocument(rawValue, label = 'KYC document') {
  if (rawValue === undefined || rawValue === null || rawValue === '') return null;
  if (typeof rawValue !== 'string') {
    const err = new Error(`${label} must be uploaded as a valid JPEG, PNG, or PDF file.`);
    err.status = 400;
    throw err;
  }
  const trimmed = rawValue.trim();
  const match = /^data:(image\/jpeg|image\/png|application\/pdf);base64,([A-Za-z0-9+/=]+)$/.exec(trimmed);
  if (!match) {
    const err = new Error(`${label} format is invalid. Only JPEG, PNG, or PDF base64 uploads are allowed.`);
    err.status = 400;
    throw err;
  }
  const mime = match[1];
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length || buffer.length > KYC_MAX_BYTES) {
    const err = new Error(`${label} must be between 1 byte and 2 MB.`);
    err.status = 400;
    throw err;
  }
  const isJpeg = mime === 'image/jpeg' && buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isPng = mime === 'image/png' && buffer.length >= 4 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  const isPdf = mime === 'application/pdf' && buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === '%PDF';
  if (!isJpeg && !isPng && !isPdf) {
    const err = new Error(`${label} file contents do not match the declared ${mime} type.`);
    err.status = 400;
    throw err;
  }
  return trimmed;
}

async function saveUserKycDocuments(userId, { nicDocument = null, tradeCertificate = null }) {
  if (!userId || (!nicDocument && !tradeCertificate)) return;
  await mutatePersistentState(KYC_DOCUMENTS_COLLECTION, kycDocumentsFile, {}, state => {
    state[userId] = {
      nicDocument: nicDocument || null,
      tradeCertificate: tradeCertificate || null,
      updatedAt: new Date().toISOString()
    };
    return state[userId];
  });
}

async function readUserKycDocuments(userId) {
  if (!userId) return { nicDocument: null, tradeCertificate: null };
  const store = await readPersistentState(KYC_DOCUMENTS_COLLECTION, kycDocumentsFile, {});
  const entry = store && typeof store === 'object' ? store[userId] : null;
  return {
    nicDocument: entry?.nicDocument || null,
    tradeCertificate: entry?.tradeCertificate || null
  };
}

const app = express();
app.set('trust proxy', 1);
const port = Number(process.env.PORT || 4000);

// Structured Request Correlation & Observability Middleware
app.use((req, res, next) => {
  const suppliedRequestId = typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'].trim() : '';
  req.id = /^[a-zA-Z0-9._-]{8,80}$/.test(suppliedRequestId) ? suppliedRequestId : crypto.randomUUID();
  res.setHeader('x-request-id', req.id);
  const startTime = Date.now();
  res.on('finish', () => {
    const durationMs = Date.now() - startTime;
    if (process.env.NODE_ENV !== 'test') {
      console.log(JSON.stringify({
        level: 'info',
        time: new Date().toISOString(),
        reqId: req.id,
        method: req.method,
        path: req.path,
        statusCode: res.statusCode,
        durationMs
      }));
    }
  });
  next();
});

const developmentOrigins = process.env.NODE_ENV === 'production' ? [] : [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5174'
];
const allowedOrigins = [
  ...developmentOrigins,
  ...(process.env.CLIENT_ORIGIN || '').split(',').map(value => value.trim()).filter(Boolean)
];

// Strict CORS: only explicitly configured production origins and local development origins.
const nativeOrigins = ['capacitor://localhost', 'ionic://localhost'];
function isAllowedOrigin(origin) {
  if (!origin) return true;
  if (origin === 'null') return false;
  const isLocalDevelopmentOrigin = process.env.NODE_ENV !== 'production' &&
    /^https?:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2|192\.168\.\d+\.\d+)(:\d+)?$/.test(origin);
  return nativeOrigins.includes(origin) || allowedOrigins.includes(origin) || isLocalDevelopmentOrigin;
}
app.use(cors({
  origin: (origin, callback) => {
    // Native clients commonly omit Origin. Sandboxed "null" origins are not trusted.
    if (isAllowedOrigin(origin)) {
      return callback(null, true);
    }
    return callback(new Error('Origin is not allowed by CORS.'));
  },
  credentials: true
}));
app.use(express.json({ limit: '4mb' }));

// Path normalizer: ensures Express routes with /api prefix match even if Vercel Services rewrite strips /api
app.use((req, _res, next) => {
  if (req.url && !req.url.startsWith('/api') && !req.url.startsWith('/healthz') && !req.url.startsWith('/socket.io')) {
    req.url = '/api' + (req.url.startsWith('/') ? req.url : '/' + req.url);
  }
  next();
});

// Rate limiters for authentication endpoints to prevent brute-force attacks
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // Limit each IP to 100 requests per 15 minutes
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Please try again after 15 minutes.' }
});

const otpLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, // 10 minutes
  max: 30, // Limit each IP to 30 OTP requests per 10 minutes
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many OTP requests from this network. Please try again later.' }
});

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || Buffer.byteLength(JWT_SECRET) < 32) {
  throw new Error('JWT_SECRET must be configured with at least 32 characters.');
}

const SESSION_TTL_DAYS = Number(process.env.SESSION_TTL_DAYS || 30);
if (!Number.isInteger(SESSION_TTL_DAYS) || SESSION_TTL_DAYS < 1 || SESSION_TTL_DAYS > 30) {
  throw new Error('SESSION_TTL_DAYS must be a whole number between 1 and 30.');
}

let pool;
if (process.env.NODE_ENV === 'production' && !process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required in production; file storage is not durable.');
}

if (process.env.DATABASE_URL) {
  pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    max: Number(process.env.PG_POOL_MAX || 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ...(process.env.PGSSL === 'true' ? { ssl: { rejectUnauthorized: true } } : {})
  });
  setActivePostgresPool(pool);
  setOtpStoragePool(pool);
  setSecurityChallengeStoragePool(pool);
  // Schema must exist before storage initialization performs any database reads.
  await initPostgresTables(pool);
}

// Token generation & verification using native Node.js crypto (HS256)
export function generateToken(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const bodyPayload = {
    ...payload,
    tokenVersion: Number.isFinite(Number(payload?.tokenVersion)) ? Number(payload.tokenVersion) : 0,
    iat: payload?.iat || Date.now(),
    exp: payload.exp || Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000
  };
  const body = Buffer.from(JSON.stringify(bodyPayload)).toString('base64url');
  const signature = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

export function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, signature] = parts;
  const expectedSig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest();
  let suppliedSig;
  try { suppliedSig = Buffer.from(signature, 'base64url'); } catch { return null; }
  if (suppliedSig.length !== expectedSig.length || !crypto.timingSafeEqual(suppliedSig, expectedSig)) return null;
  try {
    const decodedHeader = JSON.parse(Buffer.from(header, 'base64url').toString('utf-8'));
    if (decodedHeader.alg !== 'HS256' || decodedHeader.typ !== 'JWT') return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8'));
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    if (!Number.isFinite(payload.exp) || payload.exp <= Date.now()) return null;
    const isRegistrationToken = payload.purpose === 'customer_registration';
    if (isRegistrationToken) {
      if (typeof payload.phone !== 'string' || !payload.phone.trim()) return null;
    } else if (typeof payload.id !== 'string' || !payload.id.trim()) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

// Authentication Middlewares with Real-Time Session Status Enforcement
async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Authentication required. Please sign in.' });
    }
    const token = authHeader.slice(7);
    const decoded = verifyToken(token);
    if (!decoded) {
      return res.status(401).json({ error: 'Invalid or expired session. Please sign in again.' });
    }

    // Real-time account active check (instant revocation on admin reject/suspend)
    // Fetch only the caller's record so auth middleware stays O(1) without downloading all users.
    const candidateUser = typeof decoded.id === 'string' && decoded.id.trim()
      ? await getUserById(decoded.id)
      : null;
    // The immutable account ID is the only identity key accepted from a signed token.
    // Falling back to phone/email can silently attach an old session to a different
    // account after a contact detail is changed or recycled.
    const liveUser = findLiveUserForToken(candidateUser ? [candidateUser] : [], decoded);

    if (!liveUser) {
      return res.status(401).json({ error: 'User account no longer exists.' });
    }

    if (liveUser.status === 'rejected' || liveUser.status === 'suspended') {
      return res.status(403).json({ error: 'This account has been deactivated or rejected by the administration.' });
    }

    const expectedTokenVersion = Number(liveUser.tokenVersion ?? 0);
    const suppliedTokenVersion = Number(decoded.tokenVersion ?? 0);
    if (suppliedTokenVersion !== expectedTokenVersion) {
      return res.status(401).json({ error: 'Session revoked after a security update. Please sign in again.' });
    }
    if (liveUser.passwordChangedAt && decoded.iat && Number(decoded.iat) < Date.parse(liveUser.passwordChangedAt)) {
      return res.status(401).json({ error: 'Session expired because your password was changed. Please sign in again.' });
    }

    const availableRoles = [...new Set([...(liveUser.accountType === 'admin' ? [] : ['customer']), ...(Array.isArray(liveUser.roles) ? liveUser.roles : []), liveUser.accountType].filter(Boolean))];
    const activeRole = decoded.accountType || liveUser.accountType;
    if (!availableRoles.includes(activeRole)) {
      return res.status(403).json({ error: 'This role is not approved for your account.' });
    }

    req.user = {
      ...decoded,
      id: liveUser.id,
      phone: liveUser.phone || decoded.phone,
      email: liveUser.email || decoded.email,
      status: liveUser.status,
      accountType: decoded.accountType || liveUser.accountType,
      roles: [...new Set([...(liveUser.accountType === 'admin' ? [] : ['customer']), ...(Array.isArray(liveUser.roles) ? liveUser.roles : []), liveUser.accountType].filter(Boolean))],
      tokenVersion: expectedTokenVersion,
      category: liveUser.category || null,
      categoryName: liveUser.categoryName || null,
      providerStatus: liveUser.providerStatus || null,
      approvedServices: Array.isArray(liveUser.approvedServices) ? liveUser.approvedServices : [],
      serviceRequests: Array.isArray(liveUser.serviceRequests) ? liveUser.serviceRequests : [],
      fullName: liveUser.fullName || decoded.fullName
    };
    next();
  } catch (err) {
    console.error('requireAuth error:', err);
    res.status(500).json({ error: 'Authentication check failed.' });
  }
}

function isDesignatedSuperAdmin(user) {
  if (!user || user.accountType !== 'admin') return false;
  const configuredSuperAdminId = String(process.env.SUPER_ADMIN_USER_ID || '').trim();
  const configuredSuperAdminEmail = String(process.env.SUPER_ADMIN_EMAIL || (process.env.NODE_ENV === 'production' ? process.env.ADMIN_EMAIL : '') || '').trim().toLowerCase();
  if (configuredSuperAdminId) return user.id === configuredSuperAdminId;
  if (configuredSuperAdminEmail) return String(user.email || '').toLowerCase() === configuredSuperAdminEmail;
  return process.env.NODE_ENV !== 'production';
}

async function requireAdmin(req, res, next) {
  await requireAuth(req, res, () => {
    const configuredSuperAdminId = String(process.env.SUPER_ADMIN_USER_ID || '').trim();
    const configuredSuperAdminEmail = String(process.env.SUPER_ADMIN_EMAIL || (process.env.NODE_ENV === 'production' ? process.env.ADMIN_EMAIL : '') || '').trim().toLowerCase();
    if (process.env.NODE_ENV === 'production' && !configuredSuperAdminId && !configuredSuperAdminEmail) {
      return res.status(503).json({ error: 'Super Admin is not configured. Set SUPER_ADMIN_USER_ID or SUPER_ADMIN_EMAIL (or the bootstrap ADMIN_EMAIL) before enabling Admin access.' });
    }
    if (!isDesignatedSuperAdmin(req.user)) {
      return res.status(403).json({ error: 'Access denied. Super Admin privileges required.' });
    }
    next();
  });
}

async function publishEvent(eventType, payload = {}) {
  broadcastEvent(eventType, payload);
  persistEventNotifications(eventType, payload).catch(error => {
    console.error('Notification persistence failed:', error);
  });
}

async function recordAdminAudit(req, action, targetType, targetId, details = {}) {
  try {
    await recordAdminAuditEvent({
      actorId: req.user?.id,
      actorRole: req.user?.accountType,
      action,
      targetType,
      targetId,
      requestId: req.id,
      details
    });
  } catch (error) {
    console.error('Admin audit event persistence failed:', error.message);
  }
}

app.get('/api/admin/commission-policy', requireAdmin, async (_req, res) => {
  try {
    return res.json(await getCommissionPolicy());
  } catch (error) {
    console.error('Commission policy read failed:', error);
    return res.status(500).json({ error: 'Could not load commission policy.' });
  }
});


async function getCommissionDueForPartner(partnerId, accountType) {
  const [bookings, groceryOrders] = await Promise.all([
    getBookings(),
    readPersistentState('grocery_orders', path.join(commissionSettlementDataDir, 'grocery-orders.json'), [])
  ]);
  const items = [];
  if (accountType === 'provider') {
    for (const booking of Array.isArray(bookings) ? bookings : []) {
      if (booking.providerId !== partnerId || booking.paymentStatus !== 'cash_collected') continue;
      const fee = Number(booking.platformFeeDue ?? booking.platformFee ?? 0);
      if (Number.isSafeInteger(fee) && fee > 0) items.push({ id: booking.id, source: 'service_booking', label: booking.serviceName || booking.categoryName || 'Service booking', amount: fee, collectedAt: booking.cashCollectedAt || booking.completedAt || booking.createdAt });
    }
    for (const order of Array.isArray(groceryOrders) ? groceryOrders : []) {
      if (order.providerId !== partnerId || order.paymentStatus !== 'cash_collected') continue;
      const fee = Number(order.platformFeeDue ?? order.platformFee ?? 0);
      if (Number.isSafeInteger(fee) && fee > 0) items.push({ id: order.id, source: 'grocery_order', label: 'Grocery / shop order', amount: fee, collectedAt: order.cashCollectedAt || order.updatedAt || order.createdAt });
    }
  }
  return items;
}

function getAryCommissionBankDetails() {
  return {
    bankName: process.env.ARY_COMMISSION_BANK_NAME || '',
    accountName: process.env.ARY_COMMISSION_ACCOUNT_NAME || '',
    accountNumber: process.env.ARY_COMMISSION_ACCOUNT_NUMBER || '',
    branch: process.env.ARY_COMMISSION_BANK_BRANCH || '',
    instructionsConfigured: Boolean(process.env.ARY_COMMISSION_BANK_NAME && process.env.ARY_COMMISSION_ACCOUNT_NAME && process.env.ARY_COMMISSION_ACCOUNT_NUMBER)
  };
}

app.get('/api/partner/commission-account', requireAuth, async (req, res) => {
  try {
    if (req.user.accountType !== 'provider') return res.status(403).json({ error: 'Service Provider account required.' });
    const [items, state] = await Promise.all([
      getCommissionDueForPartner(req.user.id, req.user.accountType),
      readPersistentState('ary_commission_settlements', commissionSettlementFile, emptyCommissionSettlementState)
    ]);
    const requests = (Array.isArray(state?.requests) ? state.requests : []).filter(item => item.partnerId === req.user.id);
    const due = items.reduce((sum, item) => sum + item.amount, 0);
    const paid = requests.filter(item => item.status === 'paid').reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const pending = requests.filter(item => item.status === 'pending').reduce((sum, item) => sum + Number(item.amount || 0), 0);
    return res.json({
      currency: 'LKR', due, paid, pending, availableToSubmit: Math.max(0, due - paid - pending),
      transactions: items, requests, bankDetails: getAryCommissionBankDetails()
    });
  } catch (error) {
    console.error('Partner commission account error:', error);
    return res.status(500).json({ error: 'Could not load commission account.' });
  }
});

app.post('/api/partner/commission-settlements', requireAuth, async (req, res) => {
  try {
    if (req.user.accountType !== 'provider') return res.status(403).json({ error: 'Service Provider account required.' });
    if (!getAryCommissionBankDetails().instructionsConfigured) return res.status(503).json({ error: 'ARY commission bank details are not configured yet. Contact ARY Admin before making a transfer.' });
    const amount = Number(req.body?.amount);
    const bankReference = String(req.body?.bankReference || '').trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80);
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 100000000 || bankReference.length < 3) {
      return res.status(400).json({ error: 'Enter a valid whole-number LKR amount and a bank transfer reference.' });
    }
    const items = await getCommissionDueForPartner(req.user.id, req.user.accountType);
    const due = items.reduce((sum, item) => sum + item.amount, 0);
    const request = await mutatePersistentState('ary_commission_settlements', commissionSettlementFile, emptyCommissionSettlementState, state => {
      state.requests = Array.isArray(state.requests) ? state.requests : [];
      const duplicateReference = state.requests.some(item => String(item.bankReference || '').toLowerCase() === bankReference.toLowerCase() && ['pending', 'paid'].includes(item.status));
      if (duplicateReference) {
        const error = new Error('This bank transfer reference has already been submitted. Check your receipt or contact ARY Admin.');
        error.status = 409;
        throw error;
      }
      const paid = state.requests.filter(item => item.partnerId === req.user.id && item.status === 'paid').reduce((sum, item) => sum + Number(item.amount || 0), 0);
      const pending = state.requests.filter(item => item.partnerId === req.user.id && item.status === 'pending').reduce((sum, item) => sum + Number(item.amount || 0), 0);
      const available = Math.max(0, due - paid - pending);
      if (amount > available) {
        const error = new Error('The submitted amount exceeds your currently available ARY commission balance.');
        error.status = 409;
        throw error;
      }
      const record = {
        id: 'cms-' + crypto.randomUUID(), partnerId: req.user.id,
        partnerName: req.user.fullName || 'Service partner', partnerType: req.user.accountType,
        amount, currency: 'LKR', bankReference,
        status: 'pending', submittedAt: new Date().toISOString()
      };
      state.requests.unshift(record);
      return record;
    });
    await recordAdminAudit(req, 'commission.remittance_submitted', 'commission_settlement', request.id, { amount, bankReference });
    return res.status(201).json({ request, message: 'Transfer reference submitted. ARY Admin will verify the bank credit before marking it paid.' });
  } catch (error) {
    if (error.status === 409) return res.status(409).json({ error: error.message });
    console.error('Submit commission remittance error:', error);
    return res.status(500).json({ error: 'Could not submit commission transfer reference.' });
  }
});

app.get('/api/admin/commission-settlements', requireAdmin, async (_req, res) => {
  try {
    const [state, users] = await Promise.all([
      readPersistentState('ary_commission_settlements', commissionSettlementFile, emptyCommissionSettlementState),
      getUsers()
    ]);
    const names = new Map(users.map(user => [user.id, user.fullName || user.name || 'Service partner']));
    const requests = (Array.isArray(state?.requests) ? state.requests : []).map(item => ({
      ...item, partnerName: names.get(item.partnerId) || item.partnerName || 'Service partner'
    }));
    return res.json({ requests, summary: {
      pendingCount: requests.filter(item => item.status === 'pending').length,
      pendingAmount: requests.filter(item => item.status === 'pending').reduce((sum, item) => sum + Number(item.amount || 0), 0),
      paidAmount: requests.filter(item => item.status === 'paid').reduce((sum, item) => sum + Number(item.amount || 0), 0)
    }});
  } catch (error) {
    console.error('Admin commission settlement list error:', error);
    return res.status(500).json({ error: 'Could not load commission transfer requests.' });
  }
});

app.patch('/api/admin/commission-settlements/:id', requireAdmin, async (req, res) => {
  try {
    const decision = String(req.body?.decision || '');
    const reviewNote = String(req.body?.reviewNote || '').trim().slice(0, 300);
    if (!['approve', 'reject'].includes(decision)) return res.status(400).json({ error: 'Choose approve or reject.' });
    const state = await readPersistentState('ary_commission_settlements', commissionSettlementFile, emptyCommissionSettlementState);
    const existing = (Array.isArray(state?.requests) ? state.requests : []).find(item => item.id === req.params.id);
    if (!existing) return res.status(404).json({ error: 'Commission transfer request not found.' });
    if (existing.status !== 'pending') return res.status(409).json({ error: 'This commission transfer request has already been reviewed.' });
    const dueItems = await getCommissionDueForPartner(existing.partnerId, existing.partnerType);
    const due = dueItems.reduce((sum, item) => sum + item.amount, 0);
    const updated = await mutatePersistentState('ary_commission_settlements', commissionSettlementFile, emptyCommissionSettlementState, current => {
      current.requests = Array.isArray(current.requests) ? current.requests : [];
      const record = current.requests.find(item => item.id === req.params.id);
      if (!record || record.status !== 'pending') {
        const error = new Error('This commission transfer request has already been reviewed.');
        error.status = 409;
        throw error;
      }
      if (decision === 'approve') {
        const alreadyPaid = current.requests.filter(item => item.partnerId === record.partnerId && item.status === 'paid').reduce((sum, item) => sum + Number(item.amount || 0), 0);
        if (alreadyPaid + Number(record.amount) > due) {
          const error = new Error('The recorded commission due is lower than this payment. Reconcile the account before approval.');
          error.status = 409;
          throw error;
        }
        record.status = 'paid';
        record.verifiedAt = new Date().toISOString();
        record.verifiedBy = req.user.id;
      } else {
        record.status = 'rejected';
        record.rejectedAt = new Date().toISOString();
        record.rejectedBy = req.user.id;
      }
      record.reviewNote = reviewNote;
      return record;
    });
    await recordAdminAudit(req, decision === 'approve' ? 'commission.remittance_verified' : 'commission.remittance_rejected', 'commission_settlement', updated.id, { amount: updated.amount, partnerId: updated.partnerId, reviewNote });
    return res.json({ request: updated, message: decision === 'approve' ? 'Bank credit verified and commission marked as paid.' : 'Commission transfer request rejected.' });
  } catch (error) {
    if (error.status === 409) return res.status(409).json({ error: error.message });
    console.error('Review commission transfer error:', error);
    return res.status(500).json({ error: 'Could not review commission transfer.' });
  }
});

app.get('/api/admin/audit-log', requireAdmin, async (req, res) => {
  try {
    const limit = Number.parseInt(req.query.limit, 10) || 100;
    const events = await listAdminAuditEvents(limit);
    return res.json({ events, total: events.length });
  } catch (error) {
    console.error('Admin audit log read failed:', error.message);
    return res.status(500).json({ error: 'Could not load the persistent Admin audit log.' });
  }
});

app.get('/api/notifications', requireAuth, async (req, res) => {
  try {
    if (req.user.accountType === 'admin' && !isDesignatedSuperAdmin(req.user)) return res.status(403).json({ error: 'Super Admin privileges required.' });
    const notifications = await listNotifications(req.user, req.query.limit);
    return res.json({ notifications, unreadCount: notifications.filter(item => !item.readAt).length });
  } catch {
    return res.status(500).json({ error: 'Could not load notifications.' });
  }
});

app.patch('/api/notifications/read-all', requireAuth, async (req, res) => {
  try {
    if (req.user.accountType === 'admin' && !isDesignatedSuperAdmin(req.user)) return res.status(403).json({ error: 'Super Admin privileges required.' });
    return res.json(await markAllNotificationsRead(req.user));
  }
  catch { return res.status(500).json({ error: 'Could not update notifications.' }); }
});

app.patch('/api/notifications/:id/read', requireAuth, async (req, res) => {
  try {
    if (req.user.accountType === 'admin' && !isDesignatedSuperAdmin(req.user)) return res.status(403).json({ error: 'Super Admin privileges required.' });
    const notification = await markNotificationRead(req.user, req.params.id);
    if (!notification) return res.status(404).json({ error: 'Notification not found.' });
    return res.json({ notification });
  } catch {
    return res.status(500).json({ error: 'Could not update notification.' });
  }
});

let activeProvidersCache = null;
let activeProvidersCacheExpiresAt = 0;

async function activateApprovedProviderCategories(user, adminId = null) {
  if (!user || user.accountType !== 'provider') return null;
  let activatedAny = null;
  if (user.category && user.categoryName) {
    activatedAny = await approveServiceCategory({
      slug: user.category,
      name: user.categoryName,
      description: user.proposedNewService?.description || `${user.categoryName} professionals near you`,
      approvedBy: adminId
    });
  }
  if (user.proposedNewService?.name) {
    activatedAny = await approveServiceCategory({
      slug: user.proposedNewService.slug || user.proposedNewService.name,
      name: user.proposedNewService.name,
      description: user.proposedNewService.description || `${user.proposedNewService.name} services by ${user.fullName}`,
      approvedBy: adminId
    });
  }
  activeProvidersCache = null;
  activeProvidersCacheExpiresAt = 0;
  if (activatedAny) {
    publishEvent('service_categories:updated', { category: activatedAny, providerId: user.id });
  }
  return activatedAny;
}

registerRoleAccessRoutes(app, {
  requireAuth,
  requireAdmin,
  getUsers,
  updateUser,
  generateToken,
  broadcastEvent: publishEvent,
  recordAdminAudit,
  onProviderApproved: activateApprovedProviderCategories
});
registerGroceryRoutes(app, { requireAuth, broadcastEvent: publishEvent, isAdminAuthorized: isDesignatedSuperAdmin });
registerDedicatedAccountRoutes(app, {
  requireAuth,
  requireAdmin,
  isDesignatedSuperAdmin,
  sanitizeUser,
  getUsers,
  updateUser,
  getBookings,
  addBooking,
  updateBooking,
  getReviews,
  addReview,
  getLedgerEntries,
  recordEscrowRelease,
  broadcastEvent: publishEvent,
  recordAdminAudit
});

// Initialize local file storage on boot when Postgres is not configured
if (!pool) {
  await initStorage();
}

// Real-time Server-Sent Events (SSE) Dispatch Hub
app.post('/api/events-ticket', requireAuth, (req, res) => {
  if (req.user.accountType === 'admin' && !isDesignatedSuperAdmin(req.user)) return res.status(403).json({ error: 'Super Admin privileges required.' });
  const ticket = generateToken({ id: req.user.id, accountType: req.user.accountType, tokenVersion: Number(req.user.tokenVersion || 0), purpose: 'sse', exp: Date.now() + 5 * 60 * 1000 });
  res.setHeader('Cache-Control', 'no-store');
  return res.json({ ticket, expiresInSeconds: 300 });
});

app.get('/api/events', (req, res) => {
  const identity = verifyToken(String(req.query.ticket || ''));
  if (!identity || identity.purpose !== 'sse') return res.status(401).end();
  subscribeToEvents(req, res, { id: identity.id, role: identity.accountType, exp: identity.exp });
});

// Public launch configuration keeps city rollout settings out of hard-coded UI logic.
app.get('/api/platform/config', (_req, res) => {
  const launchCities = String(process.env.ARY_LAUNCH_CITIES || process.env.ARY_LAUNCH_CITY || 'Colombo')
    .split(',').map(city => city.trim()).filter(Boolean);
  const radius = Number(process.env.ARY_SERVICE_RADIUS_KM || 25);
  res.setHeader('Cache-Control', 'public, max-age=300');
  return res.json({
    platformName: 'ARY Services',
    currency: process.env.ARY_CURRENCY || 'LKR',
    country: 'Sri Lanka',
    timezone: process.env.ARY_TIMEZONE || 'Asia/Colombo',
    launchCities,
    primaryLaunchCity: launchCities[0] || 'Colombo',
    serviceRadiusKm: Number.isFinite(radius) && radius > 0 ? Math.min(radius, 500) : 25,
    rolloutMode: launchCities.length > 1 ? 'multi-city' : 'single-city'
  });
});

// Comprehensive Health & Kubernetes Readiness Probes
app.get('/api/health', async (_req, res) => {
  let database = 'not-configured';
  if (pool) {
    try {
      await pool.query('SELECT 1');
      database = 'connected';
    } catch {
      database = 'unavailable';
    }
  }
  res.json({
    status: 'ok',
    app: 'ARY Services API',
    database,
    storage: 'async-atomic-file-mutex',
    authSecurity: 'JWT-HS256',
    ledgerEngine: 'double-entry-journal'
  });
});

app.get('/api/healthz/liveness', (_req, res) => {
  res.json({ status: 'ok', uptime: process.uptime(), timestamp: Date.now() });
});

app.get('/api/healthz/readiness', async (_req, res) => {
  try {
    if (pool) await pool.query('SELECT 1');
    await initStorage();
    res.json({
      status: 'ready',
      storage: pool ? 'postgresql' : 'local-file-fallback',
      database: pool ? 'connected' : 'not-configured'
    });
  } catch {
    res.status(503).json({ status: 'not_ready', error: 'Storage health check failed.' });
  }
});

// Anti-Fraud Shield: Issue proof-of-work challenge token
app.get('/api/auth/shield/challenge', (_req, res) => {
  res.json(issueSecurityChallenge());
});

// OTP Auth: Send 6-digit OTP code to phone (protected by anti-fraud shield)
app.post('/api/auth/otp/send', otpLimiter, async (req, res) => {
  try {
    const { phone, shieldToken } = req.body || {};
    if (typeof phone !== 'string' || !phone.trim()) {
      return res.status(400).json({ error: 'Mobile phone number is required.' });
    }

    // Every OTP request must present a valid, single-use anti-abuse challenge.
    if (!shieldToken || !(await verifySecurityChallenge(shieldToken))) {
      return res.status(400).json({ error: 'Security verification failed. Please refresh the verification challenge and try again.' });
    }

    const result = await sendOtp(phone);
    if (!result.success) {
      return res.status(result.unavailable ? 503 : 429).json({ error: result.error, waitSeconds: result.waitSeconds });
    }

    res.json({
      status: 'ok',
      message: result.message,
      phone: result.phone,
      expiresInSeconds: result.expiresInSeconds,
      devCode: result.devCode
    });
  } catch (err) {
    console.error('Send OTP error:', err);
    res.status(500).json({ error: 'Could not send verification code. Please try again.' });
  }
});

// OTP Auth: Verify code and login / auto-register customer
app.post('/api/auth/otp/verify', authLimiter, async (req, res) => {
  try {
    const { phone, otp, registrationToken, fullName, location } = req.body || {};
    const cleanPhoneInput = typeof phone === 'string' ? phone.trim() : '';
    const cleanOtpInput = typeof otp === 'string' || typeof otp === 'number' ? String(otp).trim() : '';
    const cleanFullName = typeof fullName === 'string' ? fullName.trim() : '';

    let cleanPhone = null;

    if (registrationToken) {
      const decoded = verifyToken(registrationToken);
      if (!decoded || decoded.purpose !== 'customer_registration' || !decoded.phone) {
        return res.status(400).json({ error: 'Registration session expired or invalid. Please request a new verification code.' });
      }
      cleanPhone = decoded.phone;
    } else {
      if (!cleanPhoneInput || !cleanOtpInput) {
        return res.status(400).json({ error: 'Mobile phone number and 6-digit verification code are required.' });
      }

      const verification = await verifyOtp(cleanPhoneInput, cleanOtpInput);
      if (!verification.valid) {
        return res.status(verification.unavailable ? 503 : 400).json({ error: verification.error });
      }

      cleanPhone = verification.phone;
    }

    const users = await getUsers();
    const existingUser = users.find(
      u => u.phone && normalizePhone(u.phone) === cleanPhone
    );

    if (existingUser) {
      if (existingUser.status === 'pending') {
        return res.status(403).json({
          error: 'Your service provider account is pending Admin approval. You will receive access once approved by the Super Admin.',
          accountStatus: 'pending'
        });
      }
      if (existingUser.status === 'rejected' || existingUser.status === 'suspended') {
        return res.status(403).json({
          error: 'This account has been rejected or placed on the block list by administration.',
          accountStatus: 'rejected'
        });
      }

      const token = generateToken({
        id: existingUser.id,
        fullName: existingUser.fullName,
        phone: existingUser.phone,
        email: existingUser.email,
        accountType: existingUser.accountType,
        tokenVersion: Number(existingUser.tokenVersion || 0)
      });

      return res.json({
        status: 'ok',
        message: 'Phone verified successfully.',
        token,
        isNewUser: false,
        user: {
          id: existingUser.id,
          fullName: existingUser.fullName,
          phone: existingUser.phone,
          email: existingUser.email,
          location: existingUser.location || '',
          accountType: existingUser.accountType,
          roles: [...new Set([...(existingUser.accountType === 'admin' ? [] : ['customer']), ...(Array.isArray(existingUser.roles) ? existingUser.roles : []), existingUser.accountType].filter(Boolean))],
          roleApplications: existingUser.roleApplications || {},
          status: existingUser.status,
          category: existingUser.category || null,
          categoryName: existingUser.categoryName || null,
          baseCharge: existingUser.baseCharge || null,
          token
        }
      });
    }

    // If customer is not yet registered:
    if (!cleanFullName) {
      const regToken = generateToken({
        phone: cleanPhone,
        purpose: 'customer_registration',
        exp: Date.now() + 5 * 60 * 1000
      });
      return res.json({
        status: 'ok',
        verified: true,
        needsRegistration: true,
        phone: cleanPhone,
        registrationToken: regToken,
        message: 'Phone verified. Please provide your full name to complete registration.'
      });
    }

    // Auto-create customer account
    const newCustomer = {
      id: 'user-' + Date.now(),
      fullName: cleanFullName,
      phone: cleanPhoneInput || cleanPhone,
      email: null,
      location: String(location || '').trim() || null,
      passwordHash: hashPassword(crypto.randomBytes(16).toString('hex')),
      accountType: 'customer',
      status: 'active',
      category: null,
      categoryName: null,
      baseCharge: null,
      rating: null,
      reviewCount: null,
      experienceYears: null,
      createdAt: new Date().toISOString()
    };

    await addUser(newCustomer);

    const token = generateToken({
      id: newCustomer.id,
      fullName: newCustomer.fullName,
      phone: newCustomer.phone,
      email: newCustomer.email,
      accountType: newCustomer.accountType,
      tokenVersion: 0
    });

    return res.json({
      status: 'ok',
      message: 'Account created and verified successfully.',
      token,
      isNewUser: true,
      user: {
        id: newCustomer.id,
        fullName: newCustomer.fullName,
        phone: newCustomer.phone,
        email: newCustomer.email,
        location: newCustomer.location,
        accountType: newCustomer.accountType,
        status: newCustomer.status,
        token
      }
    });
  } catch (err) {
    console.error('Verify OTP error:', err);
    res.status(500).json({ error: 'Verification failed. Please try again.' });
  }
});

// Authentication: Register
app.post('/api/auth/register', authLimiter, async (req, res) => {
  try {
    const {
      fullName,
      phone,
      email,
      password,
      accountType = 'customer',
      location = '',
      category = 'other-services',
      categoryName = 'General Services',
      baseCharge = '',
      nicNumber,
      nsnNumber,
      operatingMode,
      nicDocument,
      tradeCertificate,
      shieldToken,
      registrationToken,
      otp,
      proposedServiceName,
      newServiceName,
      proposedServiceDescription,
      newServiceDescription
    } = req.body || {};

    let verifiedByOtpOrRegToken = false;
    if (shieldToken) {
      const challengeValid = await verifySecurityChallenge(shieldToken);
      if (!challengeValid) {
        return res.status(400).json({ error: 'Security challenge expired or invalid. Please refresh and try again.' });
      }
    } else if (registrationToken) {
      const regDecoded = verifyToken(registrationToken);
      if (!regDecoded || regDecoded.purpose !== 'customer_registration' || normalizePhone(regDecoded.phone) !== normalizePhone(String(phone || ''))) {
        return res.status(400).json({ error: 'Invalid or expired registration verification token.' });
      }
      verifiedByOtpOrRegToken = true;
    } else {
      return res.status(400).json({ error: 'Security verification challenge is required to register an account.' });
    }

    if (String(accountType).toLowerCase() === 'admin') {
      return res.status(403).json({ error: 'Admin accounts can only be provisioned by an existing authorized administrator.' });
    }
    if (!['customer', 'provider'].includes(String(accountType || 'customer').toLowerCase())) {
      return res.status(400).json({ error: 'Registration supports Customer or Service Provider accounts only.' });
    }
    const role = accountType === 'provider' ? 'provider' : 'customer';
    const cleanFullName = typeof fullName === 'string' ? fullName.trim() : '';
    const rawProposedName = String(proposedServiceName || newServiceName || '').trim().slice(0, 80);
    const rawProposedDesc = String(proposedServiceDescription || newServiceDescription || '').trim().slice(0, 400);
    const requestedCategoryRaw = role === 'provider' ? String(category || 'other-services').trim() : null;

    let cleanProviderCategory = null;
    let cleanProviderCategoryName = null;
    let proposedNewService = null;

    if (role === 'provider') {
      if (requestedCategoryRaw === '__new__') {
        const proposedSlug = slugifyCategoryName(rawProposedName);
        if (!rawProposedName || rawProposedName.length < 2 || proposedSlug.length < 2) {
          return res.status(400).json({ error: 'Enter the new service name (at least 2 letters or numbers).' });
        }
        const matchedExisting = await findServiceCategory(rawProposedName);
        cleanProviderCategory = matchedExisting ? matchedExisting.slug : proposedSlug;
        cleanProviderCategoryName = matchedExisting ? matchedExisting.name : rawProposedName;
        proposedNewService = {
          id: `svc-${crypto.randomUUID().slice(0, 8)}`,
          slug: cleanProviderCategory,
          name: cleanProviderCategoryName,
          description: rawProposedDesc || `${cleanProviderCategoryName} local services`,
          isNewCategory: !matchedExisting,
          status: 'pending'
        };
      } else {
        const existingCat = await findServiceCategory(requestedCategoryRaw);
        if (!existingCat && !PROVIDER_SERVICE_CATEGORIES.has(requestedCategoryRaw)) {
          return res.status(400).json({ error: 'Choose a supported service category or propose a new service.' });
        }
        cleanProviderCategory = existingCat ? existingCat.slug : requestedCategoryRaw;
        cleanProviderCategoryName = existingCat ? existingCat.name : PROVIDER_SERVICE_CATEGORIES.get(requestedCategoryRaw);
        if (rawProposedName.length >= 2) {
          const extraMatched = await findServiceCategory(rawProposedName);
          const extraSlug = extraMatched ? extraMatched.slug : slugifyCategoryName(rawProposedName);
          if (extraSlug.length >= 2) {
            proposedNewService = {
              id: `svc-${crypto.randomUUID().slice(0, 8)}`,
              slug: extraSlug,
              name: extraMatched ? extraMatched.name : rawProposedName,
              description: rawProposedDesc || `${rawProposedName} local services`,
              isNewCategory: !extraMatched,
              status: 'pending'
            };
          }
        }
      }
    }
    const cleanEmail = typeof email === 'string' && email.trim() ? email.trim().toLowerCase() : null;
    const cleanPhone = typeof phone === 'string' && phone.trim() ? phone.trim() : (cleanEmail ? cleanEmail.split('@')[0] : '');
    const cleanLocation = typeof location === 'string' ? location.trim() : '';
    const effectivePassword = password ? String(password) : null;

    if (!cleanFullName || (role === 'customer' && !cleanPhone) || !effectivePassword || effectivePassword.length < 8) {
      return res.status(400).json({
        error: role === 'customer'
          ? 'Name, mobile number and a password of at least 8 characters are required.'
          : 'Full name, email/phone and a password of at least 8 characters are required.'
      });
    }

    const validatedNicDocument = role === 'provider' ? validateKycDocument(nicDocument, 'NIC document') : null;
    const validatedTradeCertificate = role === 'provider' ? validateKycDocument(tradeCertificate, 'Trade certificate') : null;

    // Provider onboarding captures operating model and optional BRN / NSN
    // before the application enters the Admin approval queue.
    const cleanNsn = role === 'provider' && String(nsnNumber || '').trim() ? String(nsnNumber).trim() : null;
    const cleanOperatingMode = role === 'provider' && ['shop', 'online', 'mobile'].includes(operatingMode) ? operatingMode : null;
    const cleanBaseChargeDigits = role === 'provider' ? String(baseCharge || '').replace(/[^0-9]/g, '') : '';
    const cleanBaseChargeAmount = cleanBaseChargeDigits ? Number.parseInt(cleanBaseChargeDigits, 10) : null;
    if (role === 'provider' && !cleanLocation) {
      return res.status(400).json({ error: 'Provider registration requires a service or operating address.' });
    }
    if (role === 'provider' && (!cleanOperatingMode || (cleanNsn && cleanNsn.length > 60))) {
      return res.status(400).json({ error: 'Provider registration requires a business/service address and operating mode (NSN/BRN max 60 chars if supplied).' });
    }
    if (role === 'provider' && String(baseCharge || '').trim() && (!Number.isSafeInteger(cleanBaseChargeAmount) || cleanBaseChargeAmount < 1 || cleanBaseChargeAmount > 10000000)) {
      return res.status(400).json({ error: 'Enter a valid starting charge or leave it blank to receive quote requests.' });
    }
    if (role === 'provider' && !String(nicNumber || '').trim()) {
      return res.status(400).json({ error: 'A National Identity Card number is required for Provider registration.' });
    }

    // Sri Lankan NIC format: legacy 9 digits + V/X, or new 12-digit format.
    let cleanNic = null;
    if (role === 'provider' && nicNumber) {
      const trimmedNic = String(nicNumber).replace(/[\s-]/g, '').trim().toUpperCase();
      const isLegacyNic = /^\d{9}[VX]$/.test(trimmedNic);
      const isNewNic = /^\d{12}$/.test(trimmedNic);
      if (!isLegacyNic && !isNewNic) {
        return res.status(400).json({ error: 'Please enter a valid Sri Lankan National Identity Card (NIC) number (9 digits plus V/X, or 12 digits).' });
      }
      cleanNic = trimmedNic;
    }

    const cleanPhoneDigits = normalizePhone(cleanPhone);
    const users = await getUsers();

    if (cleanPhoneDigits) {
      const existingPhoneUser = users.find(
        u => u.phone && normalizePhone(u.phone) === cleanPhoneDigits
      );
      if (existingPhoneUser) {
        return res.status(409).json({
          error: 'This mobile number is already registered. Only 1 account is allowed per phone number.'
        });
      }
    }

    if (cleanEmail) {
      const existingEmailUser = users.find(
        u => u.email && u.email.toLowerCase() === cleanEmail
      );
      if (existingEmailUser) {
        return res.status(409).json({
          error: 'An account with this email address already exists.'
        });
      }
    }

    let phoneVerifiedByOtp = verifiedByOtpOrRegToken;
    if (!phoneVerifiedByOtp && otp && cleanPhoneDigits) {
      const otpCheck = await verifyOtp(cleanPhoneDigits, String(otp).trim());
      if (!otpCheck?.valid) {
        return res.status(400).json({ error: otpCheck?.error || 'Invalid OTP code.' });
      }
      phoneVerifiedByOtp = true;
    }

    // Provider accounts require Admin approval before activation
    const initialStatus = role === 'provider' ? 'pending' : 'active';

    const initialRoleApps = {};
    const initialServiceRequests = [];
    if (role === 'provider') {
      const requestedAt = new Date().toISOString();
      const formattedBaseCharge = cleanBaseChargeAmount ? 'LKR ' + cleanBaseChargeAmount.toLocaleString('en-LK') : null;
      initialRoleApps.provider = {
        status: 'pending',
        requestedAt,
        details: {
          category: cleanProviderCategory,
          categoryName: cleanProviderCategoryName,
          proposedServiceName: proposedNewService?.name || null,
          proposedServiceDescription: proposedNewService?.description || null,
          isNewCategory: Boolean(proposedNewService?.isNewCategory),
          location: cleanLocation,
          baseCharge: formattedBaseCharge,
          nicNumber: cleanNic,
          nsnNumber: cleanNsn,
          operatingMode: cleanOperatingMode,
          hasNicDocument: Boolean(validatedNicDocument),
          hasTradeCertificate: Boolean(validatedTradeCertificate)
        }
      };
      if (proposedNewService) {
        initialServiceRequests.push({
          id: proposedNewService.id,
          categorySlug: proposedNewService.slug,
          categoryName: proposedNewService.name,
          serviceName: proposedNewService.name,
          description: proposedNewService.description,
          baseCharge: cleanBaseChargeAmount || null,
          isNewCategory: Boolean(proposedNewService.isNewCategory),
          status: 'pending',
          requestedAt
        });
      }
    }

    const newUser = {
      id: 'user-' + Date.now(),
      fullName: cleanFullName,
      phone: cleanPhone,
      phoneVerified: phoneVerifiedByOtp,
      email: cleanEmail,
      location: cleanLocation || null,
      passwordHash: hashPassword(effectivePassword),
      tokenVersion: 0,
      accountType: role,
      status: initialStatus,
      category: cleanProviderCategory,
      categoryName: cleanProviderCategoryName,
      proposedNewService,
      serviceRequests: initialServiceRequests,
      approvedServices: [],
      baseCharge: role === 'provider' && cleanBaseChargeAmount ? 'LKR ' + cleanBaseChargeAmount.toLocaleString('en-LK') : null,
      rating: null,
      reviewCount: 0,
      experienceYears: null,
      nicNumber: cleanNic,
      nsnNumber: cleanNsn,
      operatingMode: cleanOperatingMode,
      hasNicDocument: Boolean(validatedNicDocument),
      hasTradeCertificate: Boolean(validatedTradeCertificate),
      kycStatus: role === 'provider' ? (cleanNic ? 'pending' : 'unverified') : 'verified',
      roleApplications: initialRoleApps,
      createdAt: new Date().toISOString()
    };

    await addUser(newUser);
    if (validatedNicDocument || validatedTradeCertificate) {
      await saveUserKycDocuments(newUser.id, {
        nicDocument: validatedNicDocument,
        tradeCertificate: validatedTradeCertificate
      });
    }

    publishEvent('user:registered', {
      user: {
        id: newUser.id,
        fullName: newUser.fullName,
        accountType: newUser.accountType,
        roles: [...new Set([...(newUser.accountType === 'admin' ? [] : ['customer']), newUser.accountType])],
        roleApplications: initialRoleApps,
        status: newUser.status,
        nicNumber: cleanNic
      }
    });

    if (role === 'provider' && initialRoleApps.provider) {
      publishEvent('user:role_application_created', {
        userId: newUser.id,
        role: 'provider',
        application: initialRoleApps.provider
      });
    }

    const token = generateToken({
      id: newUser.id,
      fullName: newUser.fullName,
      phone: newUser.phone,
      email: newUser.email,
      accountType: newUser.accountType,
      tokenVersion: 0
    });

    return res.json({
      status: 'ok',
      token,
      message: role === 'provider'
        ? 'Provider application submitted! Admin approval is required before your account becomes active.'
        : 'Account created successfully.',
      user: {
        id: newUser.id,
        fullName: newUser.fullName,
        phone: newUser.phone,
        email: newUser.email,
        location: newUser.location,
        accountType: newUser.accountType,
        roles: [newUser.accountType],
        roleApplications: initialRoleApps,
        status: newUser.status,
        category: newUser.category,
        categoryName: newUser.categoryName,
        baseCharge: newUser.baseCharge,
        token
      }
    });
  } catch (err) {
    if (err?.status === 400) {
      return res.status(400).json({ error: err.message });
    }
    console.error('Registration error:', err);
    res.status(500).json({ error: 'Registration failed. Please try again.' });
  }
});

// Authentication: Login
app.post('/api/auth/login', authLimiter, async (req, res) => {
  try {
    const { identifier, password } = req.body || {};

    if (typeof identifier !== 'string' || !identifier.trim()) {
      return res.status(400).json({ error: 'Mobile number or email is required.' });
    }

    const cleanIdent = identifier.trim().toLowerCase();
    const cleanIdentDigits = normalizePhone(cleanIdent);

    const users = await getUsers();
    const user = users.find(
      u => (u.email && u.email.toLowerCase() === cleanIdent) || 
           (u.phone && normalizePhone(u.phone) === cleanIdentDigits)
    );

    if (user) {
      const isPassCorrect = Boolean(password && verifyPassword(password, user.passwordHash));
      // All account types must authenticate against the stored password hash.
      const isValid = isPassCorrect;

      if (isValid) {
        if (user.status === 'pending') {
          return res.status(403).json({
            error: 'Your service provider account is pending Super Admin approval. You will receive access once approved.',
            accountStatus: 'pending'
          });
        }
        if (user.status === 'rejected' || user.status === 'suspended') {
          return res.status(403).json({
            error: 'This account has been rejected or placed on the block list by administration.',
            accountStatus: 'rejected'
          });
        }

        const token = generateToken({
          id: user.id,
          fullName: user.fullName,
          phone: user.phone,
          email: user.email,
          accountType: user.accountType,
          tokenVersion: Number(user.tokenVersion || 0)
        });

        return res.json({
          status: 'ok',
          message: 'Login successful.',
          token,
          user: {
            id: user.id,
            fullName: user.fullName,
            phone: user.phone,
            email: user.email,
            location: user.location || '',
            accountType: user.accountType,
            roles: [...new Set([...(user.accountType === 'admin' ? [] : ['customer']), ...(Array.isArray(user.roles) ? user.roles : []), user.accountType].filter(Boolean))],
            roleApplications: user.roleApplications || {},
            status: user.status,
            category: user.category || null,
            categoryName: user.categoryName || null,
            baseCharge: user.baseCharge || null,
            token
          }
        });
      }
    }

    return res.status(401).json({ error: 'Invalid mobile number, email or password. Please check your credentials.' });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Login failed. Please try again.' });
  }
});

// Service categories endpoint
app.get('/api/service-categories', async (_req, res) => {
  try {
    const [categories, users] = await Promise.all([
      readServiceCategories({ includeInactive: false }),
      getUsers()
    ]);
    const activeProviders = (users || []).filter(u =>
      (u.accountType === 'provider' || (Array.isArray(u.roles) && u.roles.includes('provider'))) &&
      (u.accountType === 'provider' ? u.status === 'active' : u.providerStatus === 'active')
    );
    const items = categories.map(cat => {
      const providerCount = activeProviders.filter(p =>
        p.category === cat.slug ||
        (Array.isArray(p.approvedServices) && p.approvedServices.some(svc => svc.categorySlug === cat.slug))
      ).length;
      return { ...cat, providerCount };
    });
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ items, source: 'active' });
  } catch (err) {
    console.error('Fetch service categories error:', err);
    return res.status(500).json({ error: 'Could not load service categories.' });
  }
});

app.get('/api/admin/service-categories', requireAdmin, async (_req, res) => {
  const items = await readServiceCategories({ includeInactive: true });
  return res.json({ items });
});

app.put('/api/admin/service-categories', requireAdmin, async (req, res) => {
  try {
    const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
    const saved = await saveAdminServiceCategories(rawItems);
    activeProvidersCache = null;
    activeProvidersCacheExpiresAt = 0;
    publishEvent('service_categories:updated', { count: saved.length });
    return res.json({ items: saved });
  } catch (err) {
    console.error('Save admin service categories error:', err);
    return res.status(500).json({ error: 'Could not save service categories.' });
  }
});

// Public / Customer: Get active verified service providers by category / location with Haversine Distance Sorting & Geofencing

app.get('/api/providers', async (req, res) => {
  try {
    const { category, query, location, lat, lng, radiusKm } = req.query;
    const categoryText = typeof category === 'string' ? category.trim() : '';
    const queryText = typeof query === 'string' ? query.trim() : '';
    const locationText = typeof location === 'string' ? location.trim() : '';
    let baseProviders;
    if (process.env.NODE_ENV !== 'test' && activeProvidersCache && activeProvidersCacheExpiresAt > Date.now()) {
      baseProviders = activeProvidersCache;
    } else {
      const users = await getUsers();
      baseProviders = users.filter(u => (u.accountType === 'provider' || (Array.isArray(u.roles) && u.roles.includes('provider'))) && (u.accountType === 'provider' ? u.status === 'active' : u.providerStatus === 'active'));
      if (process.env.NODE_ENV !== 'test') {
        activeProvidersCache = baseProviders;
        activeProvidersCacheExpiresAt = Date.now() + 5000;
      }
    }

    let providers = baseProviders;

    if (categoryText && categoryText !== 'all') {
      const catLower = categoryText.toLowerCase();
      providers = providers.filter(p => p.category === categoryText || (p.categoryName && p.categoryName.toLowerCase().includes(catLower)) || (Array.isArray(p.approvedServices) && p.approvedServices.some(service => service.categorySlug === categoryText)));
    }

    if (queryText) {
      const q = queryText.toLowerCase();
      const querySlugHints = new Set();
      if (/electric|wiring|fan|ac\b|air\s*con|appliance|light/.test(q)) querySlugHints.add('electrical-repair');
      if (/plumb|pipe|tap|leak|sink|drain|water/.test(q)) querySlugHints.add('plumbing');
      if (/clean|carpent|paint|mason|repair|other|handyman/.test(q)) querySlugHints.add('other-services');
      if (/grocer|mart|fruit|veg|provision/.test(q)) querySlugHints.add('grocery-products');
      if (/food|meal|cater|bak|restaurant|shop/.test(q)) querySlugHints.add('food-shops');

      providers = providers.filter(p =>
        (p.fullName && p.fullName.toLowerCase().includes(q)) ||
        (p.location && p.location.toLowerCase().includes(q)) ||
        (p.category && p.category.toLowerCase().includes(q)) ||
        (p.category && querySlugHints.has(p.category)) ||
        (p.categoryName && p.categoryName.toLowerCase().includes(q)) ||
        (Array.isArray(p.approvedServices) && p.approvedServices.some(service =>
          (service.serviceName || '').toLowerCase().includes(q) ||
          (service.description || '').toLowerCase().includes(q) ||
          (service.categorySlug && querySlugHints.has(service.categorySlug))
        ))
      );
    }

    if (locationText) {
      const loc = locationText.toLowerCase();
      providers = providers.filter(p => p.location && p.location.toLowerCase().includes(loc));
    }

    const customerLat = lat ? Number(lat) : null;
    const customerLng = lng ? Number(lng) : null;

    const sanitized = providers.map(p => {
      let pLat = p.lat;
      let pLng = p.lng;
      if (!pLat || !pLng) {
        const resolved = resolveCoordinatesFromLocation(p.location);
        pLat = resolved.lat;
        pLng = resolved.lng;
      }

      let distanceKm = null;
      let etaMinutes = null;
      if (customerLat !== null && customerLng !== null && !isNaN(customerLat) && !isNaN(customerLng)) {
        distanceKm = calculateDistanceKm(customerLat, customerLng, pLat, pLng);
        etaMinutes = estimateEtaMinutes(distanceKm);
      }

      return {
        id: p.id,
        fullName: p.fullName,
        location: p.location || 'Local Area',
        lat: pLat,
        lng: pLng,
        distanceKm,
        etaMinutes,
        category: p.category || 'general',
        categoryName: p.categoryName || 'General Services',
        operatingMode: p.operatingMode || null,
        approvedServices: (Array.isArray(p.approvedServices) ? p.approvedServices : []).map(service => ({ id: service.id, categorySlug: service.categorySlug, categoryName: service.categoryName, serviceName: service.serviceName, description: service.description, baseCharge: service.baseCharge })),
        baseCharge: p.baseCharge || null,
        rating: p.rating !== undefined && p.rating !== null ? Number(p.rating) : null,
        reviewCount: p.reviewCount !== undefined && p.reviewCount !== null ? Number(p.reviewCount) : 0,
        experienceYears: p.experienceYears !== undefined && p.experienceYears !== null ? Number(p.experienceYears) : null
      };
    });

    // If customer coordinates are available, sort by distance and enforce the configured service radius by default.
    let result = sanitized;
    const hasCustomerCoordinates = customerLat !== null && customerLng !== null && !isNaN(customerLat) && !isNaN(customerLng);
    const bypassRadius = String(radiusKm || '').toLowerCase() === 'all';
    const configuredRadius = Number(process.env.ARY_SERVICE_RADIUS_KM || 25);
    const requestedRadius = radiusKm && !bypassRadius ? Number(radiusKm) : configuredRadius;
    const effectiveRadius = Number.isFinite(requestedRadius) && requestedRadius > 0
      ? Math.min(requestedRadius, 500)
      : 25;
    if (hasCustomerCoordinates) {
      result.sort((a, b) => (a.distanceKm ?? 999) - (b.distanceKm ?? 999));
      if (!bypassRadius) {
        const localMatches = result.filter(provider => provider.distanceKm !== null && provider.distanceKm <= effectiveRadius);
        if (localMatches.length > 0) {
          result = localMatches;
        } else {
          // Fallback gracefully to nearest verified island-wide providers so user is never stranded
          result = result.map(p => ({ ...p, isIslandWideFallback: true }));
        }
      }
    } else {
      // Show newest verified providers before older seed/fallback entries
      result.reverse();
    }

    res.setHeader('Cache-Control', 'public, max-age=2, stale-while-revalidate=10');
    res.json({
      status: 'ok',
      total: result.length,
      serviceRadiusKm: hasCustomerCoordinates && !bypassRadius ? effectiveRadius : null,
      providers: result
    });
  } catch (err) {
    console.error('Fetch providers error:', err);
    res.status(500).json({ error: 'Could not load service providers.' });
  }
});

// User: Update active location (Customer / Provider)

// Geocoding & Sri Lanka Location Search APIs
app.get('/api/geo/search', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    const bias = Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
    const results = await searchSriLankaLocations(q, 10, bias);
    res.json({ results });
  } catch (err) {
    console.error('Geo search error:', err);
    res.status(500).json({ error: 'Search failed', results: [] });
  }
});

app.get('/api/geo/reverse', async (req, res) => {
  try {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    const result = await reverseGeocodeLocation(lat, lng);
    res.json(result);
  } catch (err) {
    console.error('Reverse geo error:', err);
    res.status(500).json({ error: 'Reverse geocode failed' });
  }
});

app.patch('/api/users/location', requireAuth, async (req, res) => {
  try {
    const { location, lat, lng } = req.body || {};
    const cleanLocation = String(location || '').trim().slice(0, 500);
    if (!cleanLocation) {
      return res.status(400).json({ error: 'Location name is required.' });
    }
    const updated = await updateUser(req.user.id, user => {
      user.location = cleanLocation;
      if (Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) {
        user.coords = { lat: Number(lat), lng: Number(lng) };
      }
      return user;
    });
    return res.json({ status: 'ok', location: cleanLocation, user: sanitizeUser(updated) });
  } catch (err) {
    console.error('Update user location error:', err);
    return res.status(500).json({ error: 'Could not update user location.' });
  }
});

// Provider: Update own business profile
app.get('/api/providers/profile/bank-details', requireAuth, async (req, res) => {
  try {
    const provider = req.user;
    if (provider.accountType !== 'provider' || (provider.status !== 'active' && provider.providerStatus !== 'active')) {
      return res.status(403).json({ error: 'An active provider account is required.' });
    }
    const stored = (await getUsers()).find(user => user.id === provider.id);
    if (!stored) return res.status(404).json({ error: 'Provider account not found.' });
    const account = String(stored.bankAccount || '');
    return res.json({
      status: 'ok',
      bankName: stored.bankName || '',
      bankAccountName: stored.bankAccountName || '',
      bankBranch: stored.bankBranch || '',
      hasBankAccount: Boolean(account),
      accountLast4: account ? account.slice(-4) : ''
    });
  } catch (err) {
    console.error('Fetch provider bank details error:', err);
    return res.status(500).json({ error: 'Could not load bank details.' });
  }
});

app.patch('/api/providers/profile', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    if (req.user.accountType !== 'provider' || (req.user.status !== 'active' && req.user.providerStatus !== 'active')) {
      return res.status(403).json({ error: 'An active provider account is required.' });
    }
    const { baseCharge, location, experienceYears, bankName, bankAccount, bankAccountName, bankBranch } = req.body || {};
    const cleanBankName = bankName === undefined ? undefined : String(bankName).trim().slice(0, 80);
    const cleanBankAccountName = bankAccountName === undefined ? undefined : String(bankAccountName).trim().slice(0, 100);
    const cleanBankBranch = bankBranch === undefined ? undefined : String(bankBranch).trim().slice(0, 100);
    const cleanBankAccount = bankAccount === undefined ? undefined : String(bankAccount).replace(/[\s-]/g, '').trim();
    const cleanLocation = location === undefined ? undefined : String(location).trim().slice(0, 500);
    const years = experienceYears === undefined ? undefined : Number(experienceYears);
    const chargeText = baseCharge === undefined ? undefined : String(baseCharge).replace(/[^0-9.]/g, '');
    const charge = chargeText === undefined ? undefined : Number(chargeText);
    if (years !== undefined && (!Number.isInteger(years) || years < 0 || years > 60)) {
      return res.status(400).json({ error: 'Experience years must be a whole number between 0 and 60.' });
    }
    if (charge !== undefined && (!Number.isFinite(charge) || charge < 0 || charge > 10000000)) {
      return res.status(400).json({ error: 'Enter a valid service base charge.' });
    }
    if (cleanBankName !== undefined && (cleanBankName.length < 2 || !/^[a-zA-Z0-9 .&'()-]+$/.test(cleanBankName))) {
      return res.status(400).json({ error: 'Enter a valid bank name.' });
    }
    if (cleanBankAccountName !== undefined && cleanBankAccountName.length < 2) return res.status(400).json({ error: 'Enter the bank account holder name.' });
    if (cleanBankBranch !== undefined && cleanBankBranch.length < 2) return res.status(400).json({ error: 'Enter the bank branch name or code.' });
    if (cleanBankAccount !== undefined && cleanBankAccount !== '' && !/^[a-zA-Z0-9]{6,34}$/.test(cleanBankAccount)) {
      return res.status(400).json({ error: 'Bank account number must contain 6–34 letters or numbers.' });
    }
    if (cleanBankAccount && !cleanBankName && !req.user.bankName) {
      return res.status(400).json({ error: 'Select a bank name before saving the account number.' });
    }
    const updated = await updateUser(userId, provider => {
      if (!provider || (provider.accountType !== 'provider' && !provider.roles?.includes('provider'))) return provider;
      if (baseCharge !== undefined) provider.baseCharge = 'LKR ' + charge.toLocaleString('en-LK');
      if (cleanLocation !== undefined) provider.location = cleanLocation;
      if (years !== undefined) provider.experienceYears = years;
      if (cleanBankName !== undefined) provider.bankName = cleanBankName;
      if (cleanBankAccountName !== undefined) provider.bankAccountName = cleanBankAccountName;
      if (cleanBankBranch !== undefined) provider.bankBranch = cleanBankBranch;
      if (cleanBankAccount !== undefined && cleanBankAccount !== '') provider.bankAccount = cleanBankAccount;
      return provider;
    });

    if (!updated || (updated.accountType !== 'provider' && !updated.roles?.includes('provider'))) {
      return res.status(404).json({ error: 'Provider account not found.' });
    }

    res.json({
      status: 'ok',
      message: 'Provider profile updated successfully.',
      provider: {
        id: updated.id,
        fullName: updated.fullName,
        category: updated.category,
        categoryName: updated.categoryName,
        baseCharge: updated.baseCharge,
        location: updated.location,
        bankName: updated.bankName || '',
        bankAccountName: updated.bankAccountName || '',
        bankBranch: updated.bankBranch || '',
        bankAccountLast4: updated.bankAccount ? String(updated.bankAccount).slice(-4) : ''
      }
    });
  } catch (err) {
    console.error('Update profile error:', err);
    res.status(500).json({ error: 'Could not update profile.' });
  }
});

// Provider requests approval before listing an additional service or proposing a new category.
app.post('/api/providers/services', requireAuth, async (req, res) => {
  try {
    if (req.user.accountType !== 'provider' || req.user.status !== 'active') return res.status(403).json({ error: 'An active provider account is required.' });
    const rawSlug = String(req.body?.categorySlug || '').trim();
    const rawNewCategoryName = String(req.body?.newCategoryName || '').trim().slice(0, 80);
    const serviceName = String(req.body?.serviceName || rawNewCategoryName || '').trim().slice(0, 120);
    const description = String(req.body?.description || '').trim().slice(0, 1000);
    const amount = Number(req.body?.baseCharge);

    let resolvedCategorySlug = '';
    let resolvedCategoryName = '';
    let isNewCategory = false;
    if (rawSlug === '__new__' || (!rawSlug && rawNewCategoryName)) {
      const targetName = rawNewCategoryName || serviceName;
      const existing = await findServiceCategory(targetName);
      resolvedCategorySlug = existing ? existing.slug : slugifyCategoryName(targetName);
      resolvedCategoryName = existing ? existing.name : targetName;
      isNewCategory = !existing;
    } else {
      const existing = await findServiceCategory(rawSlug);
      resolvedCategorySlug = existing ? existing.slug : (PROVIDER_SERVICE_CATEGORIES.has(rawSlug) ? rawSlug : '');
      resolvedCategoryName = existing ? existing.name : (PROVIDER_SERVICE_CATEGORIES.get(rawSlug) || '');
    }

    if (!resolvedCategorySlug || resolvedCategorySlug.length < 2 || !serviceName || serviceName.length < 2 || description.length < 10 ||
      !Number.isSafeInteger(amount) || amount < 1 || amount > 10000000) {
      return res.status(400).json({ error: 'Choose a valid category (or new service name) and provide a service name, at least 10 characters of description and a whole-number LKR price.' });
    }
    const requestId = crypto.randomUUID();
    const updated = await updateUser(req.user.id, user => {
      user.serviceRequests = Array.isArray(user.serviceRequests) ? user.serviceRequests : [];
      const duplicate = user.serviceRequests.some(item => item.categorySlug === resolvedCategorySlug && item.serviceName.toLowerCase() === serviceName.toLowerCase() && ['pending', 'approved'].includes(item.status));
      if (duplicate) return user;
      user.serviceRequests.unshift({
        id: requestId, categorySlug: resolvedCategorySlug, categoryName: resolvedCategoryName,
        serviceName, description, baseCharge: amount, isNewCategory, status: 'pending',
        requestedAt: new Date().toISOString()
      });
      return user;
    });
    const request = (updated?.serviceRequests || []).find(item => item.id === requestId);
    if (!request) return res.status(409).json({ error: 'A matching service request is already pending or approved.' });
    publishEvent('provider:service_request_created', { providerId: req.user.id, requestId: request.id });
    return res.status(201).json({ request, message: 'Additional service request sent to Admin for approval.' });
  } catch (error) {
    console.error('Provider service request error:', error);
    return res.status(500).json({ error: 'Could not submit additional service request.' });
  }
});

app.get('/api/providers/services/mine', requireAuth, async (req, res) => {
  if (req.user.accountType !== 'provider') return res.status(403).json({ error: 'Provider account required.' });
  const users = await getUsers();
  const provider = users.find(user => user.id === req.user.id);
  if (!provider) return res.status(404).json({ error: 'Provider account not found.' });
  return res.json({
    primaryCategory: { categorySlug: provider.category, categoryName: provider.categoryName },
    approvedServices: Array.isArray(provider.approvedServices) ? provider.approvedServices : [],
    requests: Array.isArray(provider.serviceRequests) ? provider.serviceRequests : []
  });
});

// Admin provider trust overview: evidence-based quality signals, never automatic penalties.
// Admin-only aggregate operations dashboard; no customer contact or address data is returned.
app.get('/api/admin/operations/summary', requireAdmin, async (_req, res) => {
  try {
    const bookings = await getBookings();
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      summary: summarizeMarketplaceOperations(bookings),
      generatedAt: new Date().toISOString()
    });
  } catch (error) {
    console.error('Marketplace operations summary failed:', error);
    return res.status(500).json({ error: 'Could not generate operations summary.' });
  }
});

app.get('/api/admin/provider-trust', requireAdmin, async (_req, res) => {
  try {
    const [users, bookings, reviews] = await Promise.all([getUsers(), getBookings(), getReviews()]);
    const providers = users.filter(user => user.accountType === 'provider' || (Array.isArray(user.roles) && user.roles.includes('provider')));
    const trust = providers.map(provider => ({
      providerId: provider.id,
      providerName: provider.fullName || 'Provider',
      status: provider.status || 'unknown',
      category: provider.categoryName || provider.category || null,
      ...summarizeProviderTrust(provider.id, bookings, reviews)
    }));
    trust.sort((a, b) => (b.trustScore ?? -1) - (a.trustScore ?? -1));
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ providers: trust, generatedAt: new Date().toISOString() });
  } catch (error) {
    console.error('Provider trust report failed:', error);
    return res.status(500).json({ error: 'Could not generate provider trust report.' });
  }
});

app.get('/api/admin/provider-service-requests', requireAdmin, async (_req, res) => {
  const users = await getUsers();
  const requests = users.flatMap(user => (Array.isArray(user.serviceRequests) ? user.serviceRequests : [])
    .filter(request => request.status === 'pending')
    .map(request => ({ ...request, providerId: user.id, providerName: user.fullName, providerLocation: user.location })));
  return res.json({ requests });
});

app.patch('/api/admin/provider-service-requests/:userId/:requestId', requireAdmin, async (req, res) => {
  const decision = String(req.body?.status || '');
  if (!['approved', 'rejected'].includes(decision)) return res.status(400).json({ error: 'Choose approved or rejected.' });
  const users = await getUsers();
  const target = users.find(user => user.id === req.params.userId);
  const request = target?.serviceRequests?.find(item => item.id === req.params.requestId);
  if (!target || !request || request.status !== 'pending') return res.status(404).json({ error: 'Pending service request not found.' });
  const updated = await updateUser(target.id, user => {
    const current = (user.serviceRequests || []).find(item => item.id === req.params.requestId);
    if (!current || current.status !== 'pending') return user;
    current.status = decision;
    current.reviewedAt = new Date().toISOString();
    current.reviewedBy = req.user.id;
    if (decision === 'approved') {
      user.approvedServices = Array.isArray(user.approvedServices) ? user.approvedServices : [];
      const exists = user.approvedServices.some(item => item.categorySlug === current.categorySlug && item.serviceName.toLowerCase() === current.serviceName.toLowerCase());
      if (!exists) user.approvedServices.push({
        id: current.id, categorySlug: current.categorySlug, categoryName: current.categoryName,
        serviceName: current.serviceName, description: current.description, baseCharge: current.baseCharge,
        approvedAt: current.reviewedAt
      });
    }
    return user;
  });
  const reviewed = updated?.serviceRequests?.find(item => item.id === req.params.requestId);
  if (decision === 'approved' && reviewed) {
    const activatedCat = await approveServiceCategory({
      slug: reviewed.categorySlug,
      name: reviewed.categoryName || reviewed.serviceName,
      description: reviewed.description || `${reviewed.serviceName} local services`,
      approvedBy: req.user.id
    });
    activeProvidersCache = null;
    activeProvidersCacheExpiresAt = 0;
    if (activatedCat) {
      publishEvent('service_categories:updated', { category: activatedCat, providerId: target.id });
    }
  }
  publishEvent('provider:service_request_reviewed', { providerId: target.id, status: decision, requestId: req.params.requestId });
  return res.json({ request: reviewed, approvedServices: updated?.approvedServices || [] });
});

// Bookings: List bookings for current user (Customer, Provider, or Admin)
app.get('/api/bookings', requireAuth, async (req, res) => {
  try {
    const { id: userId, accountType } = req.user;
    const allBookings = await getBookings();

    let userBookings = [];
    if (isDesignatedSuperAdmin(req.user)) {
      userBookings = allBookings;
    } else if (accountType === 'provider') {
      // Only immutable account IDs grant access to assigned or broadcast jobs.
      const approvedCategories = new Set([req.user.category, ...(Array.isArray(req.user.approvedServices) ? req.user.approvedServices.map(service => service.categorySlug) : [])]);
      userBookings = allBookings.filter(b =>
        b.providerId === userId ||
        (b.status === 'broadcast_pool' && approvedCategories.has(b.categorySlug) && (!b.declinedBy || !b.declinedBy.includes(userId)))
      );
    } else {
      userBookings = allBookings.filter(b => b.customerId === userId);
    }

    // Sort newest first
    userBookings.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    // Enrich with review data if available
    const reviews = await getReviews();
    const reviewsByBooking = new Map(reviews.map(r => [r.bookingId, r]));
    const enrichedBookings = userBookings.map(raw => {
      const booking = accountType === 'customer' ? (({ deliveryPickupPin, ...rest }) => rest)(raw) : raw;
      return {
        ...booking,
        review: reviewsByBooking.get(raw.id) || null
      };
    });

    res.json({
      status: 'ok',
      total: enrichedBookings.length,
      bookings: enrichedBookings
    });
  } catch (err) {
    console.error('Fetch bookings error:', err);
    res.status(500).json({ error: 'Could not load bookings.' });
  }
});

// Bookings: Customer creates a new booking
app.post('/api/bookings', requireAuth, async (req, res) => {
  try {
    const customer = req.user;
    if (!['customer', 'provider', 'admin'].includes(customer.accountType)) return res.status(403).json({ error: 'An active account is required to create a service booking.' });
    const {
      providerId, categorySlug, serviceId, serviceAddress, bookingDate, bookingTime, problemDescription
    } = req.body || {};
    const cleanAddress = String(serviceAddress || '').trim().slice(0, 500);
    const cleanProblem = String(problemDescription || '').trim().slice(0, 2000);
    const allowedTimes = ['Morning (9 AM - 12 PM)', 'Afternoon (1 PM - 5 PM)', 'Evening (5 PM - 8 PM)', 'Emergency (ASAP)'];
    const chosenDate = String(bookingDate || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(new Date()));
    const parsedDate = new Date(chosenDate + 'T00:00:00Z');
    const localToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(new Date());
    if (!providerId || !cleanAddress || cleanProblem.length < 5 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(chosenDate) || Number.isNaN(parsedDate.getTime()) ||
      parsedDate.toISOString().slice(0, 10) !== chosenDate || chosenDate < localToday ||
      !allowedTimes.includes(bookingTime || 'Morning (9 AM - 12 PM)')) {
      return res.status(400).json({ error: 'Enter a valid service address, a clear description, a future booking date and an available time slot.' });
    }

    const candidateProvider = await getUserById(String(providerId));
    const provider = candidateProvider &&
      (candidateProvider.accountType === 'provider' || (Array.isArray(candidateProvider.roles) && candidateProvider.roles.includes('provider'))) &&
      (candidateProvider.accountType === 'provider' ? candidateProvider.status === 'active' : candidateProvider.providerStatus === 'active')
      ? candidateProvider
      : null;
    if (!provider) return res.status(404).json({ error: 'Selected approved service provider was not found.' });
    const selectedService = serviceId
      ? (provider.approvedServices || []).find(service => service.id === serviceId)
      : null;
    if (serviceId && !selectedService) {
      return res.status(404).json({ error: 'The selected service offering is not approved or is no longer available.' });
    }
    const resolvedCategorySlug = selectedService?.categorySlug || categorySlug || provider.category || 'general';
    const selectedCharge = selectedService ? selectedService.baseCharge : provider.baseCharge;

    // Use a quote-required booking when the provider has not published a starting charge.
    const rawDigits = String(selectedCharge ?? '').replace(/[^0-9]/g, '');
    const baseAmount = Number.parseInt(rawDigits, 10) || 0;
    const commission = baseAmount > 0 ? await calculateCommission({ amount: baseAmount, categorySlug: resolvedCategorySlug }) : null;
    const platformFee = commission?.fee || 0;
    const providerPayout = commission?.providerNet || 0;
    const requestedPaymentMethod = String(req.body?.paymentMethod || 'cash').trim().toLowerCase();
    if (!['cash', 'cash_on_completion'].includes(requestedPaymentMethod)) {
      return res.status(400).json({ error: 'ARY Services currently accepts cash payments only. Please choose cash on completion.' });
    }
    const paymentMethod = 'cash';
    const paymentStatus = baseAmount > 0 ? 'pending_cash' : 'pending_quote';

    const newBooking = {
      id: 'book-' + crypto.randomUUID(),
      customerId: customer.id,
      customerName: customer.fullName || 'Customer',
      customerPhone: customer.phone,
      providerId: provider.id,
      providerName: provider.fullName,
      providerPhone: provider.phone,
      categorySlug: resolvedCategorySlug,
      categoryName: selectedService?.categoryName || (provider.category === resolvedCategorySlug ? provider.categoryName : (await findServiceCategory(resolvedCategorySlug))?.name || PROVIDER_SERVICE_CATEGORIES.get(resolvedCategorySlug)) || 'General Services',
      serviceId: selectedService?.id || null,
      serviceName: selectedService?.serviceName || provider.categoryName || 'General Service',
      serviceAddress: cleanAddress,
      bookingDate: chosenDate,
      bookingTime: bookingTime || 'Morning (9 AM - 12 PM)',
      problemDescription: cleanProblem,
      baseCharge: baseAmount > 0 ? 'LKR ' + baseAmount.toLocaleString('en-LK') : 'Quote required',
      quoteRequired: baseAmount <= 0,
      baseAmount,
      platformFee,
      providerPayout,
      commissionRate: commission?.rate || 0,
      commissionCategory: commission?.category || null,
      commissionCampaign: commission?.campaign || null,
      commissionPayer: 'provider',
      paymentMethod,
      paymentStatus,
      cashCollectionStatus: baseAmount > 0 ? 'pending' : 'awaiting_quote',
      workmanshipGuarantee: true,
      status: 'requested', // 'requested' | 'accepted' | 'in_progress' | 'completed' | 'cancelled' | 'rejected'
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lifecycleHistory: [{ event: 'booking_created', from: null, to: 'requested', actorId: customer.id, actorRole: customer.accountType, at: new Date().toISOString() }]
    };

    await addBooking(newBooking);

    // Escrow ledger entries are written only after a verified payment-provider callback.

    // Instant Real-Time SSE Dispatch to Provider & Admins
    publishEvent('booking:created', {
      booking: newBooking,
      providerId: newBooking.providerId,
      providerPhone: newBooking.providerPhone,
      customerId: newBooking.customerId
    });

    res.json({
      status: 'ok',
      message: 'Booking request sent successfully! The service provider will review and contact you.',
      booking: newBooking
    });
  } catch (err) {
    console.error('Create booking error:', err);
    res.status(500).json({ error: 'Could not create booking.' });
  }
});

// Bookings: Update booking status (Accept / Reject / Complete / Cancel)
app.patch('/api/bookings/:id/status', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body || {}; // 'accepted' | 'rejected' | 'in_progress' | 'completed' | 'cancelled'
    const { id: userId, accountType } = req.user;

    const validStatuses = ['accepted', 'rejected', 'in_progress', 'completed'];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ error: 'Invalid booking status.' });
    }

    const bookings = await getBookings();
    const booking = bookings.find(b => b.id === id);

    if (!booking) {
      return res.status(404).json({ error: 'Booking not found.' });
    }

    // Role-based authorization for booking changes
    const isProviderMatch = booking.providerId === userId;
    const isAdmin = isDesignatedSuperAdmin(req.user);
    if (!isAdmin && (accountType !== 'provider' || !isProviderMatch)) {
      return res.status(403).json({ error: 'Only the assigned provider or Admin can update service booking progress.' });
    }
    const allowedTransitions = {
      requested: ['accepted', 'rejected'],
      broadcast_pool: ['accepted', 'rejected'],
      accepted: ['in_progress', 'rejected'],
      in_progress: ['completed']
    };
    if (!isAdmin && !allowedTransitions[booking.status]?.includes(status)) {
      return res.status(409).json({ error: `Cannot move a ${booking.status} booking to ${status}.` });
    }

    if (status === 'completed' && booking.paymentStatus === 'escrow_held' && (!Number.isSafeInteger(Number(booking.baseAmount)) || Number(booking.baseAmount) <= 0)) {
      return res.status(409).json({ error: 'Cannot release escrow because the booking has no valid recorded payment amount.' });
    }

    const previousProviderId = booking.providerId;
    const previousStatus = booking.status;
    let releasedTx = null;
    const updated = await updateBooking(id, b => {
      // Re-check the state and actor against the locked current record. The earlier
      // snapshot is only for fast feedback; it must not authorize a stale transition.
      if (b.status !== previousStatus) {
        const error = new Error('This booking changed while your request was being processed. Refresh and try again.');
        error.status = 409;
        throw error;
      }
      if (!isAdmin && accountType === 'provider' && b.providerId !== userId) {
        const error = new Error('Only the currently assigned provider can update this booking.');
        error.status = 403;
        throw error;
      }
      if (!isAdmin && !allowedTransitions[b.status]?.includes(status)) {
        const error = new Error(`Cannot move a ${b.status} booking to ${status}.`);
        error.status = 409;
        throw error;
      }
      if (status === 'completed' && b.paymentStatus === 'escrow_held' &&
        (!Number.isSafeInteger(Number(b.baseAmount)) || Number(b.baseAmount) <= 0)) {
        const error = new Error('Cannot release escrow because the booking has no valid recorded payment amount.');
        error.status = 409;
        throw error;
      }
      b.lifecycleHistory = Array.isArray(b.lifecycleHistory) ? b.lifecycleHistory : [];
      // Cascading Dispatch: If contractor declines, cascade to broadcast pool so another contractor can claim it
      if (status === 'rejected') {
        b.status = 'broadcast_pool';
        if (b.providerId && !b.declinedBy?.includes(b.providerId)) b.declinedBy = [...(b.declinedBy || []), b.providerId];
        b.providerId = null;
        b.providerName = null;
        b.providerPhone = null;
        b.broadcastAt = new Date().toISOString();
      } else {
        b.status = status;
      }

      b.updatedAt = new Date().toISOString();
      b.lifecycleHistory.push({ event: status === 'rejected' ? 'provider_declined_rebroadcast' : 'status_changed', from: previousStatus, to: b.status, requestedStatus: status, actorId: userId, actorRole: accountType, at: b.updatedAt });
      if (status === 'completed') b.completedAt = b.updatedAt;

      // If service is marked completed and payment was held in escrow, automatically release payout
      if (status === 'completed' && b.paymentStatus === 'escrow_held') {
        b.paymentStatus = 'released_to_provider';
        releasedTx = {
          bookingId: id,
          providerId: b.providerId,
          amount: Number(b.baseAmount),
          platformFee: Number(b.platformFee ?? Math.round(Number(b.baseAmount) * 0.10)),
          providerPayout: Number(b.providerPayout ?? (Number(b.baseAmount) - Math.round(Number(b.baseAmount) * 0.10)))
        };
      }
      return b;
    });

    if (releasedTx) {
      await recordEscrowRelease(releasedTx);
    }

    await recordAdminAudit(req, 'booking.status_changed', 'booking', id, { from: previousStatus, to: updated.status, requestedStatus: status });

    // Real-Time SSE Dispatch
    publishEvent('booking:status_updated', {
      bookingId: id,
      status: updated.status,
      booking: updated,
      customerId: updated.customerId,
      providerId: previousProviderId
    });

    res.json({
      status: 'ok',
      message: status === 'rejected'
        ? 'Job declined and cascaded to the broadcast pool for nearby contractors.'
        : `Booking status updated to ${status}.`,
      booking: updated
    });
  } catch (err) {
    if ([403, 409].includes(err.status)) return res.status(err.status).json({ error: err.message });
    console.error('Update booking status error:', err);
    res.status(500).json({ error: 'Could not update booking status.' });
  }
});

// Cash-only settlement: the assigned provider records receipt after the service is completed.
app.post('/api/bookings/:id/cash-payment', requireAuth, async (req, res) => {
  try {
    const bookings = await getBookings();
    const booking = bookings.find(item => item.id === req.params.id);
    if (!booking) return res.status(404).json({ error: 'Booking not found.' });
    const isProvider = req.user.accountType === 'provider' && booking.providerId === req.user.id;
    const isAdmin = isDesignatedSuperAdmin(req.user);
    if (!isProvider && !isAdmin) return res.status(403).json({ error: 'Only the assigned provider or Admin can record cash received.' });
    if (booking.status !== 'completed') return res.status(409).json({ error: 'Complete the service before recording cash received.' });
    const expectedAmount = Number(booking.baseAmount || 0);
    const receivedAmount = Number(req.body?.amount);
    if (expectedAmount > 0) {
      if (!Number.isSafeInteger(expectedAmount) || receivedAmount !== expectedAmount) {
        return res.status(400).json({ error: 'Enter the exact agreed booking amount in LKR before confirming cash received.' });
      }
    } else if (!Number.isSafeInteger(receivedAmount) || receivedAmount <= 0 || receivedAmount > 10000000) {
      return res.status(400).json({ error: 'Enter a valid cash amount in LKR (1 - 10,000,000) before confirming cash received.' });
    }
    if (booking.paymentStatus === 'cash_collected') {
      return res.json({ booking, message: 'Cash payment was already recorded for this booking.' });
    }
    const updated = await updateBooking(booking.id, current => {
      // Re-check all financial preconditions against the row locked by the storage layer.
      // This prevents a stale preflight read from collecting cash after cancellation,
      // provider reassignment, or a concurrent quote/amount change.
      if (current.status !== 'completed') {
        const error = new Error('Complete the service before recording cash received.');
        error.status = 409;
        throw error;
      }
      if (!isAdmin && (current.providerId !== req.user.id || current.providerId !== booking.providerId)) {
        const error = new Error('Only the currently assigned provider can record cash received.');
        error.status = 403;
        throw error;
      }
      const currentExpected = Number(current.baseAmount || 0);
      if (currentExpected !== expectedAmount || (currentExpected > 0 && currentExpected !== receivedAmount)) {
        const error = new Error('The agreed booking amount changed. Refresh the booking before recording cash.');
        error.status = 409;
        throw error;
      }
      if (current.paymentStatus === 'cash_collected') return current;
      if (currentExpected <= 0) {
        current.baseAmount = receivedAmount;
        current.baseCharge = `LKR ${receivedAmount.toLocaleString('en-LK')}`;
        current.platformFee = Math.round(receivedAmount * 0.10);
        current.providerPayout = receivedAmount - current.platformFee;
      }
      current.paymentMethod = 'cash';
      current.paymentStatus = 'cash_collected';
      current.cashCollectionStatus = 'collected';
      current.cashCollectedAmount = receivedAmount;
      current.cashCollectedAt = new Date().toISOString();
      current.cashCollectedBy = req.user.id;
      current.cashCollectedByRole = req.user.accountType;
      current.platformFeeDue = Number(current.platformFee || 0);
      current.providerNetCash = Math.max(0, receivedAmount - Number(current.platformFee || 0));
      current.updatedAt = current.cashCollectedAt;
      current.lifecycleHistory = Array.isArray(current.lifecycleHistory) ? current.lifecycleHistory : [];
      current.lifecycleHistory.push({ event: 'cash_payment_collected', amount: receivedAmount, currency: 'LKR', actorId: req.user.id, actorRole: req.user.accountType, at: current.cashCollectedAt });
      return current;
    });
    if (!updated) return res.status(404).json({ error: 'Booking not found.' });
    await recordAdminAudit(req, 'cash.collection_confirmed', 'booking', booking.id, { amount: receivedAmount, currency: 'LKR', collectorRole: req.user.accountType });
    publishEvent('booking:cash_collected', { bookingId: booking.id, customerId: booking.customerId, providerId: booking.providerId, booking: updated });
    return res.json({ booking: updated, message: updated.paymentStatus === 'cash_collected' ? 'Cash payment recorded or already confirmed.' : 'Cash payment status updated.' });
  } catch (error) {
    if ([400, 403, 409].includes(error.status)) return res.status(error.status).json({ error: error.message });
    console.error('Record booking cash payment error:', error);
    return res.status(500).json({ error: 'Could not record cash payment.' });
  }
});

// Provider sends a service quote; the customer explicitly accepts or declines it.
app.post('/api/bookings/:id/quote', requireAuth, async (req, res) => {
  try {
    const amount = Number(req.body?.amount);
    const description = String(req.body?.description || '').trim().slice(0, 1000);
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 10000000 || description.length < 5) {
      return res.status(400).json({ error: 'Enter a whole-number quote between LKR 1 and LKR 10,000,000 and a short description.' });
    }
    const bookings = await getBookings();
    const booking = bookings.find(item => item.id === req.params.id);
    if (!booking) return res.status(404).json({ error: 'Booking not found.' });
    if (req.user.accountType !== 'provider' || booking.providerId !== req.user.id) {
      return res.status(403).json({ error: 'Only the assigned provider can send a service quote.' });
    }
    if (!['requested', 'accepted'].includes(booking.status)) return res.status(409).json({ error: 'Quotes can only be sent for pending or accepted bookings.' });
    if (booking.quote?.status === 'accepted') return res.status(409).json({ error: 'The customer has already accepted this quote.' });
    const updated = await updateBooking(booking.id, current => {
      current.quote = {
        amount, currency: 'LKR', description, status: 'pending',
        quotedBy: req.user.id, quotedAt: new Date().toISOString(),
        validUntil: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
      };
      current.updatedAt = new Date().toISOString();
      return current;
    });
    publishEvent('booking:quote_sent', { bookingId: booking.id, customerId: booking.customerId, providerId: booking.providerId, status: 'pending' });
    return res.json({ booking: updated, message: 'Service quote sent to the customer.' });
  } catch (error) {
    console.error('Create service quote error:', error);
    return res.status(500).json({ error: 'Could not send service quote.' });
  }
});

app.patch('/api/bookings/:id/quote', requireAuth, async (req, res) => {
  try {
    const decision = String(req.body?.decision || '');
    if (!['accept', 'reject'].includes(decision)) return res.status(400).json({ error: 'Choose accept or reject.' });
    const bookings = await getBookings();
    const booking = bookings.find(item => item.id === req.params.id);
    if (!booking) return res.status(404).json({ error: 'Booking not found.' });
    if (req.user.accountType !== 'customer' || booking.customerId !== req.user.id) {
      return res.status(403).json({ error: 'Only the booking customer can decide this quote.' });
    }
    if (!['requested', 'accepted'].includes(booking.status)) return res.status(409).json({ error: 'This booking is no longer eligible for quote acceptance.' });
    if (booking.quote?.status !== 'pending') return res.status(409).json({ error: 'There is no pending quote to decide.' });
    if (Date.parse(booking.quote.validUntil || '') <= Date.now()) return res.status(409).json({ error: 'This quote has expired. Ask the provider for a new quote.' });
    const acceptedCommission = decision === 'accept'
      ? await calculateCommission({ amount: Number(booking.quote.amount), categorySlug: booking.categorySlug || '' })
      : null;
    const updated = await updateBooking(booking.id, current => {
      current.quote.status = decision === 'accept' ? 'accepted' : 'rejected';
      current.quote.decidedAt = new Date().toISOString();
      current.quote.decidedBy = req.user.id;
      if (decision === 'accept') {
        current.baseAmount = current.quote.amount;
        current.baseCharge = 'LKR ' + current.quote.amount.toLocaleString('en-LK');
        current.quoteRequired = false;
        current.platformFee = acceptedCommission.fee;
        current.providerPayout = acceptedCommission.providerNet;
        current.commissionRate = acceptedCommission.rate;
        current.commissionCategory = acceptedCommission.category;
        current.commissionCampaign = acceptedCommission.campaign;
        current.commissionPayer = 'provider';
        current.paymentMethod = 'cash';
        current.paymentStatus = 'pending_cash';
        current.cashCollectionStatus = 'pending';
      }
      current.updatedAt = new Date().toISOString();
      return current;
    });
    publishEvent('booking:quote_decided', { bookingId: booking.id, customerId: booking.customerId, providerId: booking.providerId, status: updated.quote.status });
    return res.json({ booking: updated, message: decision === 'accept' ? 'Quote accepted. The agreed service amount is now recorded for cash settlement.' : 'Quote declined. You can ask the provider to revise it.' });
  } catch (error) {
    console.error('Quote decision error:', error);
    return res.status(500).json({ error: 'Could not update service quote.' });
  }
});

// Customer proposes a new booking date/time; provider or Admin confirms it.
app.post('/api/bookings/:id/reschedule', requireAuth, async (req, res) => {
  try {
    if (req.user.accountType !== 'customer') return res.status(403).json({ error: 'Customer account required.' });
    const { date, time, reason } = req.body || {};
    const allowedTimes = ['Morning (9 AM - 12 PM)', 'Afternoon (1 PM - 5 PM)', 'Evening (5 PM - 8 PM)', 'Emergency (ASAP)'];
    const parsed = new Date(String(date || '') + 'T00:00:00Z');
    const localToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(new Date());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) || Number.isNaN(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== date || date < localToday || !allowedTimes.includes(time)) {
      return res.status(400).json({ error: 'Choose a valid future date and an available time slot.' });
    }
    const bookings = await getBookings();
    const booking = bookings.find(item => item.id === req.params.id);
    if (!booking) return res.status(404).json({ error: 'Booking not found.' });
    if (booking.customerId !== req.user.id) return res.status(403).json({ error: 'You can only reschedule your own booking.' });
    if (!['requested', 'accepted'].includes(booking.status)) return res.status(409).json({ error: 'Only pending or accepted bookings can be rescheduled.' });
    if (booking.rescheduleRequest?.status === 'pending') return res.status(409).json({ error: 'A reschedule request is already awaiting provider response.' });
    const updated = await updateBooking(booking.id, current => {
      current.rescheduleRequest = {
        date, time, reason: String(reason || '').trim().slice(0, 300),
        status: 'pending', requestedAt: new Date().toISOString()
      };
      current.updatedAt = new Date().toISOString();
      return current;
    });
    publishEvent('booking:reschedule_requested', { bookingId: booking.id, customerId: booking.customerId, providerId: booking.providerId, status: 'pending' });
    return res.json({ booking: updated, message: 'Reschedule request sent to the service provider.' });
  } catch (error) {
    console.error('Reschedule request error:', error);
    return res.status(500).json({ error: 'Could not submit reschedule request.' });
  }
});

app.patch('/api/bookings/:id/reschedule', requireAuth, async (req, res) => {
  try {
    const decision = String(req.body?.decision || '');
    if (!['accept', 'reject'].includes(decision)) return res.status(400).json({ error: 'Choose accept or reject.' });
    const bookings = await getBookings();
    const booking = bookings.find(item => item.id === req.params.id);
    if (!booking) return res.status(404).json({ error: 'Booking not found.' });
    const isAdmin = isDesignatedSuperAdmin(req.user);
    if (!isAdmin && (req.user.accountType !== 'provider' || booking.providerId !== req.user.id)) {
      return res.status(403).json({ error: 'Only the assigned provider or Admin can decide this request.' });
    }
    if (!['requested', 'accepted'].includes(booking.status)) return res.status(409).json({ error: 'This booking is no longer eligible for rescheduling.' });
    if (booking.rescheduleRequest?.status !== 'pending') return res.status(409).json({ error: 'No pending reschedule request exists.' });
    const updated = await updateBooking(booking.id, current => {
      const request = current.rescheduleRequest;
      if (decision === 'accept') {
        current.bookingDate = request.date;
        current.bookingTime = request.time;
      }
      current.rescheduleRequest = { ...request, status: decision === 'accept' ? 'accepted' : 'rejected', decidedAt: new Date().toISOString(), decidedBy: req.user.id };
      current.updatedAt = new Date().toISOString();
      return current;
    });
    publishEvent('booking:reschedule_decided', { bookingId: booking.id, customerId: booking.customerId, providerId: booking.providerId, status: updated.rescheduleRequest.status });
    return res.json({ booking: updated, message: decision === 'accept' ? 'New booking time confirmed.' : 'Reschedule request declined.' });
  } catch (error) {
    console.error('Reschedule decision error:', error);
    return res.status(500).json({ error: 'Could not update reschedule request.' });
  }
});

// Customer / Provider / Admin cancels a booking with technician call-out compensation rules
app.patch('/api/bookings/:id/cancel', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const { id: userId, accountType } = req.user;
    const { reason } = req.body || {};

    const bookings = await getBookings();
    const booking = bookings.find(b => b.id === id);

    if (!booking) {
      return res.status(404).json({ error: 'Booking not found.' });
    }

    // Role-based authorization
    const isProviderMatch = booking.providerId === userId;
    const isCustomerMatch = booking.customerId === userId;

    const isAdmin = isDesignatedSuperAdmin(req.user);
    if (!isAdmin && !isCustomerMatch && !isProviderMatch) {
      return res.status(403).json({ error: 'You are not authorized to cancel this booking.' });
    }

    if (['completed', 'cancelled', 'refunded', 'disputed', 'settled_split'].includes(booking.status)) {
      return res.status(400).json({ error: `Cannot cancel a booking that is already ${booking.status}.` });
    }

    if (booking.paymentStatus === 'escrow_held' && (!Number.isSafeInteger(Number(booking.baseAmount)) || Number(booking.baseAmount) <= 0)) {
      return res.status(409).json({ error: 'Cannot settle or refund escrow because the booking has no valid recorded payment amount.' });
    }

    let cancelMessage = 'Booking successfully cancelled.';
    let newPaymentStatus = 'cancelled';

    // If technician was already in progress (en route / on site) and payment was held in escrow:
    // Deduct LKR 500 technician call-out travel compensation fee and refund remainder to customer
    if (booking.status === 'in_progress' && booking.paymentStatus === 'escrow_held') {
      const totalAmount = Number(booking.baseAmount);
      const callOutFee = Math.min(500, totalAmount);
      const customerRefund = totalAmount - callOutFee;

      await recordCallOutFeeCompensation({
        bookingId: id,
        customerId: booking.customerId,
        providerId: booking.providerId,
        totalAmount,
        callOutFee,
        customerRefund
      });

      newPaymentStatus = 'cancelled_callout_fee_paid';
      cancelMessage = `Booking cancelled. LKR ${callOutFee} call-out fee credited to provider for travel, LKR ${customerRefund} refunded to customer.`;
    } else if (booking.paymentStatus === 'escrow_held') {
      // 100% full refund if cancelled before technician started work
      const totalAmount = Number(booking.baseAmount);
      await recordDisputeRefund({
        bookingId: id,
        customerId: booking.customerId,
        amount: totalAmount,
        reason: reason || 'Booking cancelled prior to service commencement'
      });
      newPaymentStatus = 'refunded_to_customer';
      cancelMessage = 'Booking cancelled. 100% full refund processed to customer.';
    }

    const previousStatus = booking.status;
    const updated = await updateBooking(id, b => {
      // Revalidate ownership and lifecycle state against the transaction's current row.
      // This prevents a stale cancellation request from overwriting a concurrent completion.
      if (b.status !== previousStatus || b.paymentStatus !== booking.paymentStatus) {
        const error = new Error('This booking changed while cancellation was being processed. Refresh and try again.');
        error.status = 409;
        throw error;
      }
      if (!isAdmin && b.customerId !== userId && b.providerId !== userId) {
        const error = new Error('You are no longer authorized to cancel this booking.');
        error.status = 403;
        throw error;
      }
      b.lifecycleHistory = Array.isArray(b.lifecycleHistory) ? b.lifecycleHistory : [];
      b.status = 'cancelled';
      b.lifecycleHistory.push({ event: 'booking_cancelled', from: previousStatus, to: 'cancelled', actorId: userId, actorRole: accountType, reason: String(reason || '').slice(0, 300), at: new Date().toISOString() });
      b.paymentStatus = newPaymentStatus;
      b.cancelReason = reason || 'Cancelled by user';
      b.cancelledBy = userId;
      b.cancelledAt = new Date().toISOString();
      b.updatedAt = new Date().toISOString();
      return b;
    });

    publishEvent('booking:status_updated', {
      bookingId: id,
      status: 'cancelled',
      booking: updated
    });

    res.json({
      status: 'ok',
      message: cancelMessage,
      booking: updated
    });
  } catch (err) {
    if ([403, 409].includes(err.status)) return res.status(err.status).json({ error: err.message });
    console.error('Cancel booking error:', err);
    res.status(500).json({ error: 'Could not cancel booking.' });
  }
});

// Customer: Submit a dispute within 14-day warranty / guarantee
app.post('/api/bookings/:id/dispute', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const { id: userId, accountType } = req.user;
    const reasonText = String(req.body?.reason || '').trim().slice(0, 1000);
    const evidenceText = String(req.body?.evidence || '').trim().slice(0, 4000);

    if (!reasonText) {
      return res.status(400).json({ error: 'A valid reason for the dispute is required.' });
    }

    const bookings = await getBookings();
    const booking = bookings.find(b => b.id === id);

    if (!booking) {
      return res.status(404).json({ error: 'Booking not found.' });
    }

    const isCustomerMatch = booking.customerId === userId;

    const isAdmin = isDesignatedSuperAdmin(req.user);
    if (!isAdmin && !isCustomerMatch) {
      return res.status(403).json({ error: 'You are only authorized to dispute bookings under your own account.' });
    }

    if (booking.status !== 'completed') {
      return res.status(409).json({ error: 'A workmanship dispute can only be opened after the service is completed.' });
    }
    const completedAt = Date.parse(booking.completedAt || booking.updatedAt || booking.createdAt);
    if (!Number.isFinite(completedAt) || Date.now() - completedAt > 14 * 24 * 60 * 60 * 1000) {
      return res.status(409).json({ error: 'The 14-day workmanship dispute window has expired.' });
    }
    if (booking.status === 'disputed') return res.status(409).json({ error: 'A dispute is already open for this booking.' });

    const updated = await updateBooking(id, b => {
      b.status = 'disputed';
      b.paymentStatus = b.paymentStatus === 'escrow_held' ? 'disputed_frozen' : b.paymentStatus;
      b.disputeReason = reasonText;
      b.disputeEvidence = evidenceText;
      b.disputedAt = new Date().toISOString();
      b.updatedAt = new Date().toISOString();
      return b;
    });

    publishEvent('booking:status_updated', {
      bookingId: id,
      status: 'disputed',
      booking: updated
    });

    res.json({
      status: 'ok',
      message: updated.paymentStatus === 'disputed_frozen'
        ? 'Dispute submitted successfully. Confirmed escrow funds have been frozen pending administrative review.'
        : 'Dispute submitted successfully. This booking has no confirmed escrow funds; an administrator will coordinate an offline resolution.',
      booking: updated
    });
  } catch (err) {
    console.error('Submit dispute error:', err);
    res.status(500).json({ error: 'Could not submit dispute.' });
  }
});

// Admin: Arbitrate a disputed booking (refund customer, release to provider, or 50/50 split)
app.post('/api/admin/bookings/:id/arbitrate', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { action, notes } = req.body || {}; // 'refund_customer' | 'release_provider' | 'split_50_50'

    if (!['refund_customer', 'release_provider', 'split_50_50'].includes(action)) {
      return res.status(400).json({ error: "Invalid action. Must be 'refund_customer', 'release_provider', or 'split_50_50'." });
    }

    const bookings = await getBookings();
    const booking = bookings.find(b => b.id === id);

    if (!booking) {
      return res.status(404).json({ error: 'Booking not found.' });
    }

    if (booking.paymentStatus !== 'escrow_held') {
      return res.status(409).json({ error: 'Financial arbitration is available only for bookings with confirmed escrow funds. Cash-settled bookings require an offline resolution record.' });
    }
    if (!Number.isSafeInteger(Number(booking.baseAmount)) || Number(booking.baseAmount) <= 0) {
      return res.status(409).json({ error: 'Cannot arbitrate escrow without a valid recorded payment amount.' });
    }
    const totalAmount = Number(booking.baseAmount);
    let newStatus = 'completed';
    let newPaymentStatus = 'released_to_provider';

    if (action === 'refund_customer') {
      newStatus = 'refunded';
      newPaymentStatus = 'refunded_to_customer';
      await recordDisputeRefund({
        bookingId: id,
        customerId: booking.customerId,
        amount: totalAmount,
        reason: notes || 'Admin arbitration decision: Full refund to customer'
      });
    } else if (action === 'release_provider') {
      newStatus = 'completed';
      newPaymentStatus = 'released_to_provider';
      await recordEscrowRelease({
        bookingId: id,
        providerId: booking.providerId,
        amount: totalAmount,
        platformFee: Number(booking.platformFee ?? Math.round(totalAmount * 0.10)),
        providerPayout: Number(booking.providerPayout ?? (totalAmount - Math.round(totalAmount * 0.10)))
      });
    } else if (action === 'split_50_50') {
      newStatus = 'settled_split';
      newPaymentStatus = 'partial_refund_split';
      const customerRefund = Math.round(totalAmount * 0.5);
      const providerPayout = Math.round(totalAmount * 0.4);
      const platformFee = totalAmount - customerRefund - providerPayout;
      await recordDisputeSplit({
        bookingId: id,
        customerId: booking.customerId,
        providerId: booking.providerId,
        totalAmount,
        customerRefund,
        providerPayout,
        platformFee
      });
    }

    const updated = await updateBooking(id, b => {
      b.status = newStatus;
      b.paymentStatus = newPaymentStatus;
      b.arbitrationNotes = notes || `Arbitrated decision: ${action}`;
      b.arbitratedAt = new Date().toISOString();
      b.arbitratedBy = req.user.id;
      b.updatedAt = new Date().toISOString();
      return b;
    });

    await recordAdminAudit(req, 'dispute.arbitrated', 'booking', id, { decision: action, from: booking.status, to: newStatus, paymentStatus: newPaymentStatus });

    publishEvent('booking:status_updated', {
      bookingId: id,
      status: newStatus,
      booking: updated
    });

    res.json({
      status: 'ok',
      message: `Dispute arbitrated: ${action}`,
      action,
      booking: updated
    });
  } catch (err) {
    console.error('Arbitrate dispute error:', err);
    res.status(500).json({ error: 'Could not arbitrate dispute.' });
  }
});

// Admin: preview real provider wallet balances for manual bank-transfer preparation.
app.get('/api/admin/payouts/preview', requireAdmin, async (_req, res) => {
  try {
    const minThreshold = 1000;
    const users = await getUsers();
    const providers = users.filter(u =>
      ((u.accountType === 'provider' && u.status === 'active') ||
      (Array.isArray(u.roles) && u.roles.includes('provider') && u.providerStatus === 'active' && !['rejected', 'suspended'].includes(u.status)))
    );
    const candidates = [];
    for (const provider of providers) {
      const balance = await getWalletBalance(`provider:${provider.id}:wallet`);
      if (balance <= 0) continue;
      candidates.push({
        providerId: provider.id,
        fullName: provider.fullName,
        phone: provider.phone,
        bankName: provider.bankName || '',
        accountHolderName: provider.bankAccountName || '',
        bankBranch: provider.bankBranch || '',
        accountNumber: provider.bankAccount || '',
        balance,
        status: balance >= minThreshold ? 'ready' : 'below_threshold',
        bankDetailsComplete: Boolean(provider.bankName && provider.bankAccountName && provider.bankBranch && provider.bankAccount)
      });
    }
    return res.json({
      status: 'ok',
      minThreshold,
      candidates,
      eligibleCount: candidates.filter(item => item.balance >= minThreshold && item.bankDetailsComplete).length,
      missingBankDetailsCount: candidates.filter(item => item.balance >= minThreshold && !item.bankDetailsComplete).length
    });
  } catch (err) {
    console.error('Payout preview error:', err);
    return res.status(500).json({ error: 'Could not prepare wallet payout preview.' });
  }
});

// Admin: prepare a CEFT-compatible CSV manifest. This does NOT transfer money or debit wallets.
app.post('/api/admin/payouts/settle', requireAdmin, async (req, res) => {
  try {
    const minThreshold = Math.max(0, Number(req.body.minThreshold) || 1000);
    const users = await getUsers();
    const providers = users.filter(u =>
      ((u.accountType === 'provider' && u.status === 'active') ||
      (Array.isArray(u.roles) && u.roles.includes('provider') && u.providerStatus === 'active' && !['rejected', 'suspended'].includes(u.status)))
    );
    const disbursements = [];
    const missingBankDetails = [];
    for (const provider of providers) {
      const balance = await getWalletBalance(`provider:${provider.id}:wallet`);
      if (balance < minThreshold) continue;
      if (!provider.bankName || !provider.bankAccountName || !provider.bankBranch || !provider.bankAccount) {
        missingBankDetails.push({ providerId: provider.id, fullName: provider.fullName, balance });
        continue;
      }
      disbursements.push({
        providerId: provider.id,
        fullName: provider.fullName,
        phone: provider.phone,
        accountNumber: provider.bankAccount,
        bankName: provider.bankName,
        accountHolderName: provider.bankAccountName,
        bankBranch: provider.bankBranch,
        amount: balance,
        currency: 'LKR',
        status: 'awaiting_manual_transfer'
      });
    }
    const batchId = `ary-transfer-instructions-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const totalPayoutAmount = disbursements.reduce((sum, item) => sum + item.amount, 0);
    const checksum = crypto.createHash('sha256').update(batchId + JSON.stringify(disbursements)).digest('hex');
    return res.json({
      status: 'ok',
      message: 'Transfer instructions prepared. No bank transfer has been executed and no wallet has been debited.',
      batchId,
      checksum,
      providerCount: disbursements.length,
      totalPayoutAmount,
      disbursements,
      missingBankDetails
    });
  } catch (err) {
    console.error('Prepare payout instructions error:', err);
    return res.status(500).json({ error: 'Could not prepare bank transfer instructions.' });
  }
});

// Admin: record a provider payout only after an external bank transfer is confirmed.
app.post('/api/admin/payouts/confirm', requireAdmin, async (req, res) => {
  try {
    const providerId = String(req.body.providerId || '').trim();
    const batchId = String(req.body.batchId || '').trim();
    const bankReference = String(req.body.bankReference || '').trim();
    const amount = Number(req.body.amount);
    if (!providerId || !/^ary-transfer-instructions-[a-zA-Z0-9-]+$/.test(batchId) || bankReference.length < 4 || bankReference.length > 100 || !Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ error: 'Provider, valid transfer batch, and bank transfer reference are required.' });
    }
    const provider = (await getUsers()).find(user => user.id === providerId);
    if (!provider || provider.status !== 'active' || !provider.bankName || !provider.bankAccountName || !provider.bankBranch || !provider.bankAccount) {
      return res.status(400).json({ error: 'Provider must be active and have registered bank name and account number.' });
    }
    const account = `provider:${providerId}:wallet`;
    const ledger = await getLedgerEntries();
    if (ledger.some(entry => entry.account === account && String(entry.description || '').includes(`Bank reference ${bankReference}`))) {
      return res.status(409).json({ error: 'This bank transfer reference has already been recorded.' });
    }
    const balance = await getWalletBalance(account);
    if (amount > balance) return res.status(409).json({ error: 'The confirmed transfer amount exceeds the current available wallet balance.' });
    await recordPayoutSettlement({ batchId, providerId, amount, bankReference });
    await recordAdminAudit(req, 'provider.payout_confirmed', 'provider', providerId, { batchId, amount, currency: 'LKR' });
    return res.json({ status: 'ok', providerId, amount, bankReference, message: 'External bank transfer recorded in the wallet ledger.' });
  } catch (err) {
    console.error('Confirm payout error:', err);
    return res.status(500).json({ error: 'Could not record the confirmed payout.' });
  }
});

// Cascading Dispatch: Verified provider claims a broadcast job
app.post('/api/bookings/:id/claim', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const provider = req.user;

    if (provider.accountType !== 'provider' || provider.status !== 'active') {
      return res.status(403).json({ error: 'Only verified service providers can claim broadcast jobs.' });
    }

    const bookings = await getBookings();
    const booking = bookings.find(b => b.id === id);

    if (!booking) {
      return res.status(404).json({ error: 'Booking request not found.' });
    }

    if (booking.status !== 'broadcast_pool' || booking.providerId) {
      return res.status(400).json({ error: 'This job is not currently open for broadcast claiming.' });
    }

    const approvedCategories = new Set([provider.category, ...(Array.isArray(provider.approvedServices) ? provider.approvedServices.map(service => service.categorySlug) : [])]);
    if (booking.categorySlug && !approvedCategories.has(booking.categorySlug)) {
      return res.status(403).json({ error: 'This broadcast job is outside your approved provider category.' });
    }
    if (Array.isArray(booking.declinedBy) && booking.declinedBy.includes(provider.id)) {
      return res.status(409).json({ error: 'You previously declined this broadcast job.' });
    }
    let claimed = false;
    const updated = await updateBooking(id, b => {
      if (b.status !== 'broadcast_pool' || b.providerId || (Array.isArray(b.declinedBy) && b.declinedBy.includes(provider.id))) return b;
      claimed = true;
      b.providerId = provider.id;
      b.providerName = provider.fullName;
      b.providerPhone = provider.phone;
      b.status = 'accepted';
      b.claimedAt = new Date().toISOString();
      b.updatedAt = new Date().toISOString();
      return b;
    });

    if (!claimed) return res.status(409).json({ error: 'This broadcast job has already been claimed or is no longer available.' });

    // Real-Time SSE Dispatch to customer and other contractors
    publishEvent('booking:status_updated', {
      bookingId: id,
      status: 'accepted',
      booking: updated
    });

    res.json({
      status: 'ok',
      message: 'You have successfully claimed this job! Customer has been notified.',
      booking: updated
    });
  } catch (err) {
    console.error('Claim broadcast job error:', err);
    res.status(500).json({ error: 'Could not claim job.' });
  }
});

// Reviews: Customer submits a review for a completed booking
app.post('/api/reviews', requireAuth, async (req, res) => {
  try {
    const { bookingId, rating, comment } = req.body || {};
    const customer = req.user;
    const parsedRating = Number(rating);
    const cleanComment = String(comment || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1000);

    if (customer.accountType !== 'customer') return res.status(403).json({ error: 'Customer account required to submit a review.' });
    if (!bookingId || !Number.isInteger(parsedRating) || parsedRating < 1 || parsedRating > 5) {
      return res.status(400).json({ error: 'Valid booking ID and rating between 1 and 5 stars are required.' });
    }

    const bookings = await getBookings();
    const booking = bookings.find(b => b.id === bookingId);

    if (!booking) {
      return res.status(404).json({ error: 'Booking not found.' });
    }

    // Verify customer ownership
    if (booking.customerId !== customer.id) {
      return res.status(403).json({ error: 'You can only review services booked under your account.' });
    }

    // Verify completed status
    if (booking.status !== 'completed') {
      return res.status(400).json({ error: 'Reviews can only be submitted after the service has been completed.' });
    }

    // Verify not already reviewed
    const existingReview = await getReviewByBooking(bookingId);
    if (existingReview) {
      return res.status(400).json({ error: 'A review has already been submitted for this booking.' });
    }

    const newReview = {
      id: 'rev-' + crypto.randomUUID(),
      bookingId,
      providerId: booking.providerId,
      providerName: booking.providerName,
      customerId: customer.id,
      customerName: customer.fullName || 'Verified Customer',
      rating: Math.round(parsedRating),
      comment: cleanComment,
      verifiedBooking: true,
      serviceName: booking.serviceName || booking.categoryName || 'Service',
      categorySlug: booking.categorySlug || null,
      completedAt: booking.completedAt || booking.updatedAt || booking.createdAt,
      createdAt: new Date().toISOString()
    };

    await addReview(newReview);

    // Broadcast review event in real time
    publishEvent('review:submitted', {
      review: newReview,
      providerId: newReview.providerId
    });

    // Fetch refreshed provider to get updated aggregate rating
    const users = await getUsers();
    const updatedProvider = users.find(u => u.id === booking.providerId);

    res.status(201).json({
      status: 'ok',
      message: 'Thank you! Your verified rating and review have been published.',
      review: newReview,
      providerStats: {
        rating: updatedProvider?.rating || newReview.rating,
        reviewCount: updatedProvider?.reviewCount || 1
      }
    });
  } catch (err) {
    console.error('Submit review error:', err);
    res.status(500).json({ error: 'Could not submit review.' });
  }
});

// Reviews: Get all reviews for a specific provider
app.get('/api/reviews/provider/:providerId', async (req, res) => {
  try {
    const { providerId } = req.params;
    const reviews = await getReviewsByProvider(providerId);
    reviews.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    res.json({
      status: 'ok',
      total: reviews.length,
      reviews
    });
  } catch (err) {
    console.error('Fetch provider reviews error:', err);
    res.status(500).json({ error: 'Could not fetch provider reviews.' });
  }
});

// Reviews: Get review by booking ID
app.get('/api/reviews/booking/:bookingId', requireAuth, async (req, res) => {
  try {
    const { bookingId } = req.params;
    const booking = (await getBookings()).find(item => item.id === bookingId);
    if (!booking) return res.status(404).json({ error: 'Booking not found.' });
    if (!isDesignatedSuperAdmin(req.user) && booking.customerId !== req.user.id && booking.providerId !== req.user.id) {
      return res.status(403).json({ error: 'You are not allowed to view this booking review.' });
    }
    const review = await getReviewByBooking(bookingId);
    if (!review) {
      return res.status(404).json({ error: 'No review found for this booking.' });
    }
    res.json({ status: 'ok', review });
  } catch (err) {
    res.status(500).json({ error: 'Could not fetch booking review.' });
  }
});

// Ledger & Wallet: Get current user wallet balance and immutable journal entries
app.get('/api/ledger/wallet', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const providerAccount = `provider:${userId}:wallet`;
    const walletBalance = await getWalletBalance(providerAccount);
    const allEntries = await getLedgerEntries();
    const myEntries = allEntries.filter(e => e.account.includes(userId) || isDesignatedSuperAdmin(req.user));

    res.json({
      status: 'ok',
      walletBalance: Math.max(0, walletBalance),
      account: providerAccount,
      entries: myEntries
    });
  } catch (err) {
    console.error('Fetch wallet ledger error:', err);
    res.status(500).json({ error: 'Could not fetch ledger wallet.' });
  }
});

// Ledger: Get financial audit trail for a specific booking
app.get('/api/ledger/booking/:bookingId', requireAuth, async (req, res) => {
  try {
    const { bookingId } = req.params;
    const booking = (await getBookings()).find(item => item.id === bookingId);
    if (!booking) return res.status(404).json({ error: 'Booking not found.' });
    if (!isDesignatedSuperAdmin(req.user) && booking.customerId !== req.user.id && booking.providerId !== req.user.id) {
      return res.status(403).json({ error: 'You are not allowed to view this booking ledger.' });
    }
    const entries = await getLedgerByBooking(bookingId);
    res.json({
      status: 'ok',
      bookingId,
      totalEntries: entries.length,
      entries
    });
  } catch (err) {
    res.status(500).json({ error: 'Could not fetch booking ledger.' });
  }
});

// Return sensitive KYC files only when an authorized Admin opens one applicant's review.
// The account directory and application queue deliberately omit document payloads.
app.get('/api/admin/users/:id/kyc-documents', requireAdmin, async (req, res) => {
  try {
    const user = (await getUsers()).find(item => item.id === req.params.id && (item.accountType === 'provider' || item.roleApplications?.provider));
    if (!user) return res.status(404).json({ error: 'Provider account not found.' });
    const storedDocs = await readUserKycDocuments(user.id);
    const nicDoc = storedDocs.nicDocument || user.nicDocument || null;
    const tradeCert = storedDocs.tradeCertificate || user.tradeCertificate || null;
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    await recordAdminAudit(req, 'kyc.documents_viewed', 'user', user.id, { accountType: user.accountType, documentTypes: [nicDoc ? 'nic' : null, tradeCert ? 'trade_certificate' : null].filter(Boolean) });
    return res.json({
      userId: user.id,
      nicDocument: nicDoc,
      tradeCertificate: tradeCert
    });
  } catch (error) {
    console.error('Fetch KYC documents error:', error);
    return res.status(500).json({ error: 'Could not fetch applicant documents.' });
  }
});

function sanitizeAdminAccount(u) {
  const safeBase = sanitizeUser(u) || {};
  return {
    id: u.id,
    fullName: u.fullName,
    phone: u.phone,
    email: u.email,
    location: u.location || 'Not specified',
    accountType: u.accountType,
    roles: [...new Set([...(Array.isArray(u.roles) ? u.roles : []), u.accountType].filter(Boolean))],
    roleApplications: safeBase.roleApplications || {},
    providerStatus: u.providerStatus || (u.accountType === 'provider' ? u.status : null),
    status: u.status || 'active',
    category: u.category || null,
    categoryName: u.categoryName || null,
    baseCharge: u.baseCharge || null,
    nicNumber: u.nicNumber || null,
    nsnNumber: u.nsnNumber || null,
    operatingMode: u.operatingMode || null,
    hasNicDocument: Boolean(u.hasNicDocument || u.nicDocument),
    hasTradeCertificate: Boolean(u.hasTradeCertificate || u.tradeCertificate),
    kycStatus: u.kycStatus || (u.accountType === 'provider' ? 'unverified' : 'verified'),
    createdAt: u.createdAt || new Date().toISOString()
  };
}

// Admin: Get all registered user accounts (PROTECTED BY REQUIRE_ADMIN)
app.get('/api/admin/users', requireAdmin, async (_req, res) => {
  try {
    const users = await getUsers();
    const sanitized = users.map(sanitizeAdminAccount);

    res.json({
      status: 'ok',
      total: sanitized.length,
      users: sanitized
    });
  } catch (err) {
    console.error('Fetch users error:', err);
    res.status(500).json({ error: 'Could not fetch accounts.' });
  }
});

// Admin: Single-roundtrip verification queue combining users, role apps, and service requests
app.get('/api/admin/verification-queue', requireAdmin, async (_req, res) => {
  try {
    const users = await getUsers();
    const sanitizedUsers = users.map(sanitizeAdminAccount);
    const roleApps = [];
    const seen = new Set();
    const serviceRequests = [];

    for (const user of users) {
      if (user.accountType === 'provider' && ['pending', 'active', 'rejected'].includes(user.status)) {
        const key = `${user.id}:${user.accountType}`;
        seen.add(key);
        const existingApp = user.roleApplications?.[user.accountType];
        const mappedStatus = existingApp?.status || (user.status === 'active' ? 'approved' : user.status);
        const effectiveApp = existingApp || {
          status: mappedStatus,
          requestedAt: user.createdAt || new Date().toISOString(),
          details: {
            category: user.category,
            categoryName: user.categoryName || user.category,
            location: user.location,
            nicNumber: user.nicNumber,
            nsnNumber: user.nsnNumber,
            operatingMode: user.operatingMode,
            baseCharge: user.baseCharge
          }
        };
        roleApps.push({
          userId: user.id,
          fullName: user.fullName,
          phone: user.phone,
          email: user.email,
          role: user.accountType,
          status: mappedStatus,
          requestedAt: effectiveApp.requestedAt || user.createdAt || new Date().toISOString(),
          application: { ...effectiveApp, status: mappedStatus }
        });
      }

      for (const [role, application] of Object.entries(user.roleApplications || {})) {
        const key = `${user.id}:${role}`;
        if (!seen.has(key) && ['pending', 'approved', 'rejected'].includes(application?.status)) {
          seen.add(key);
          roleApps.push({
            userId: user.id,
            fullName: user.fullName,
            phone: user.phone,
            email: user.email,
            role,
            status: application.status || 'pending',
            requestedAt: application.requestedAt || application.submittedAt || user.createdAt || new Date().toISOString(),
            application
          });
        }
      }

      for (const reqItem of user.serviceRequests || []) {
        serviceRequests.push({
          ...reqItem,
          providerId: user.id,
          providerName: user.fullName
        });
      }
    }

    res.json({
      users: sanitizedUsers,
      roleApps,
      serviceRequests
    });
  } catch (err) {
    console.error('Fetch verification queue error:', err);
    res.status(500).json({ error: 'Could not load verification queue.' });
  }
});

// Admin: Update user status (approve / reject / activate) (PROTECTED BY REQUIRE_ADMIN)
app.patch('/api/admin/users/:id/status', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { status, reason } = req.body || {}; // 'active' | 'pending' | 'rejected'

    if (!['active', 'pending', 'rejected'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status value. Must be active, pending, or rejected.' });
    }

    const updated = await updateUser(id, u => {
      u.status = status;
      const now = new Date().toISOString();
      if (status === 'active' && u.accountType === 'provider') {
        u.kycStatus = 'verified';
        u.providerStatus = 'active';
        if (u.roleApplications?.[u.accountType]) {
          u.roleApplications[u.accountType].status = 'approved';
          u.roleApplications[u.accountType].reviewedAt = now;
        }
        if (u.proposedNewService?.name) {
          u.proposedNewService.status = 'approved';
          u.proposedNewService.approvedAt = now;
          u.approvedServices = Array.isArray(u.approvedServices) ? u.approvedServices : [];
          const pSlug = u.proposedNewService.slug || slugifyCategoryName(u.proposedNewService.name);
          if (!u.approvedServices.some(s => s.categorySlug === pSlug && String(s.serviceName || '').toLowerCase() === u.proposedNewService.name.toLowerCase())) {
            u.approvedServices.push({
              id: u.proposedNewService.id || `svc-${Date.now()}`,
              categorySlug: pSlug,
              categoryName: u.proposedNewService.name,
              serviceName: u.proposedNewService.name,
              description: u.proposedNewService.description || `${u.proposedNewService.name} service by ${u.fullName}`,
              baseCharge: u.baseCharge || null,
              approvedAt: now
            });
          }
          if (Array.isArray(u.serviceRequests)) {
            u.serviceRequests = u.serviceRequests.map(reqItem =>
              reqItem && reqItem.status === 'pending' && String(reqItem.serviceName || '').toLowerCase() === u.proposedNewService.name.toLowerCase()
                ? { ...reqItem, status: 'approved', reviewedAt: now, reviewedBy: req.user.id }
                : reqItem
            );
          }
        }
        delete u.rejectionReason;
      } else if (status === 'rejected' && u.accountType === 'provider') {
        u.providerStatus = 'rejected';
        if (u.roleApplications?.[u.accountType]) {
          u.roleApplications[u.accountType].status = 'rejected';
          u.roleApplications[u.accountType].reviewedAt = now;
          if (typeof reason === 'string' && reason.trim()) {
            u.roleApplications[u.accountType].reason = reason.trim().slice(0, 400);
          }
        }
        if (typeof reason === 'string' && reason.trim()) {
          u.rejectionReason = reason.trim().slice(0, 400);
        }
      }
      return u;
    });

    if (!updated) {
      return res.status(404).json({ error: 'User not found.' });
    }

    if (status === 'active' && updated.accountType === 'provider') {
      await activateApprovedProviderCategories(updated, req.user.id);
    }

    await recordAdminAudit(req, 'account.status_changed', 'user', id, { accountType: updated.accountType, to: status });

    // Broadcast user status change so client sessions update/revoke immediately
    publishEvent('user:status_changed', {
      userId: id,
      status
    });

    res.json({
      status: 'ok',
      message: status === 'active'
        ? 'Account approved and activated successfully.'
        : (status === 'rejected' ? 'Account rejected and moved to the Block List.' : 'Account status updated to pending.'),
      id,
      user: {
        id: updated.id,
        fullName: updated.fullName,
        email: updated.email,
        phone: updated.phone,
        accountType: updated.accountType,
        status: updated.status,
        kycStatus: updated.kycStatus
      },
      newStatus: status
    });
  } catch (err) {
    console.error('Status update error:', err);
    res.status(500).json({ error: 'Could not update user status.' });
  }
});

// Admin: Purge all non-admin (demo/customer/provider) accounts cleanly
app.post('/api/admin/users/purge-non-admin', requireAdmin, async (req, res) => {
  try {
    const users = await getUsers();
    const adminsOnly = users.filter(u =>
      u && (u.accountType === 'admin' || isDesignatedSuperAdmin(u) || u.id === 'ary-bootstrap-admin')
    );
    const removedUsers = users.filter(u => !adminsOnly.includes(u));
    await saveUsers(adminsOnly);
    await recordAdminAudit(req, 'account.purge_non_admin', 'system', 'users', { removedCount: removedUsers.length });
    publishEvent('user:status_changed', { purgedCount: removedUsers.length });
    res.json({
      status: 'ok',
      removedCount: removedUsers.length,
      remainingUsers: adminsOnly.length,
      message: `Removed ${removedUsers.length} non-admin account(s).`
    });
  } catch (err) {
    console.error('Purge non-admin accounts error:', err);
    res.status(500).json({ error: 'Could not purge non-admin accounts.' });
  }
});

// Admin: Delete user (PROTECTED BY REQUIRE_ADMIN)
app.delete('/api/admin/users/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const users = await getUsers();
    const target = users.find(u => u.id === id);

    if (!target) {
      return res.status(404).json({ error: 'User not found.' });
    }

    if (isDesignatedSuperAdmin(target) || target.accountType === 'admin') {
      return res.status(403).json({ error: 'Super Admin account cannot be deleted.' });
    }

    await deleteUser(id);
    await recordAdminAudit(req, 'account.deleted', 'user', id, { accountType: target.accountType });
    publishEvent('user:status_changed', { userId: id, status: 'deleted' });

    res.json({ status: 'ok', message: 'Account removed successfully.' });
  } catch (err) {
    res.status(500).json({ error: 'Could not remove account.' });
  }
});

// Admin: Reset user password (PROTECTED BY REQUIRE_ADMIN)
app.post('/api/admin/users/:id/reset-password', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { newPassword, password } = req.body || {};
    const effectiveNewPassword = typeof newPassword === 'string' && newPassword.trim() ? newPassword : password;

    if (!effectiveNewPassword || typeof effectiveNewPassword !== 'string' || effectiveNewPassword.trim().length < 8) {
      return res.status(400).json({ error: 'New password must be at least 8 characters long.' });
    }

    const trimmedPassword = effectiveNewPassword.trim();
    const newPasswordHash = hashPassword(trimmedPassword);

    const users = await getUsers();
    const target = users.find(u => u.id === id);

    if (!target) {
      return res.status(404).json({ error: 'User account not found.' });
    }

    const changedAt = new Date().toISOString();
    await updateUser(id, u => {
      u.passwordHash = newPasswordHash;
      u.tokenVersion = Number(u.tokenVersion || 0) + 1;
      u.passwordChangedAt = changedAt;
      u.updatedAt = changedAt;
      return u;
    });

    if (pool) {
      await pool.query(
        'UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2',
        [newPasswordHash, id]
      ).catch(err => console.warn('Postgres password update warning:', err.message));
    }

    await recordAdminAudit(req, 'account.password_reset', 'user', id, {
      targetAccountType: target.accountType
    });

    res.json({
      status: 'ok',
      message: `Password successfully updated for ${target.fullName}.`,
      userId: target.id,
      fullName: target.fullName,
      phone: target.phone,
      email: target.email,
      accountType: target.accountType
    });
  } catch (err) {
    console.error('Admin reset password error:', err);
    res.status(500).json({ error: 'Failed to reset user password.' });
  }
});

app.use((err, _req, res, _next) => {
  if (!err) return res.status(500).json({ error: 'Internal server error.' });
  const status = Number(err.status || err.statusCode);
  if (err.type === 'entity.too.large' || status === 413) {
    return res.status(413).json({ error: 'Uploaded verification document is too large. Please upload a smaller image or PDF.' });
  }
  if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && status === 400)) {
    return res.status(400).json({ error: 'Invalid JSON request body.' });
  }
  if (err.message === 'Origin is not allowed by CORS.') {
    return res.status(403).json({ error: 'Origin is not allowed by CORS.' });
  }
  if (Number.isInteger(status) && status >= 400 && status < 500) {
    return res.status(status).json({ error: err.message || 'Bad request.' });
  }
  console.error(err);
  res.status(500).json({ error: 'Internal server error.' });
});

// Listen when executed standalone, via npm start, or in Vercel Services mode where PORT is defined
const isDirectServerRun = Boolean(process.argv[1] && process.argv[1].includes('server.js'));
if (isDirectServerRun || (process.env.NODE_ENV !== 'test' && (process.env.PORT || !process.env.VERCEL))) {
  const httpServer = http.createServer(app);
  httpServer.listen(port, () => {
    console.log(`ARY Services API listening on port ${port}`);
  });
}

export default app;
export { app };
