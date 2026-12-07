import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPersistentState, mutatePersistentState, mutatePersistentStates, syncMobilityRideToPostgres, getUserById } from './storage.js';
import { cleanSriLankaCoordinates, isDriverPresenceFresh, rankJobsForDriver, buildAdminDispatchSnapshot, summarizeDriverReliability, isDriverEligibleForRequeuedJob } from './mobilityDispatch.js';
import { MOBILITY_PIN_TTL_MS, isMobilityPinExpired } from './mobilityPinSecurity.js';
import { calculateCommission, getCommissionPolicy, resolveCommissionCategory, COMMISSION_RATES } from './commissionPolicy.js';
import { calculateDistanceKm, estimateEtaMinutes, getRoadRoute } from './geoService.js';
import {
  upsertDriverTelemetry,
  getLiveDriverLocation,
  getNearbyDriversSnapshot,
  startSequentialMatching,
  declineOffer,
  clearMatch,
  getPendingOfferForDriver,
  emitToUser,
  emitToRide
} from './realtimeEngine.js';

const baseDataDir = process.env.DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const dataFile = path.join(baseDataDir, 'driver-services.json');
const emptyDriverState = { applications: [], jobs: [], presence: {} };
async function mutateJobs(mutator) {
  return mutatePersistentState('driver-services', dataFile, emptyDriverState, state => {
    // Backward-compatible migration for existing persisted records created
    // before driver presence tracking was introduced.
    state.applications = Array.isArray(state.applications) ? state.applications : [];
    state.jobs = Array.isArray(state.jobs) ? state.jobs : [];
    state.presence = state.presence && typeof state.presence === 'object' ? state.presence : {};
    return mutator(state);
  });
}
async function readJobs() {
  const state = await readPersistentState('driver-services', dataFile, emptyDriverState);
  return { applications: state.applications || [], jobs: state.jobs || [], presence: state.presence || {} };
}

export async function readJobsSnapshot() {
  return readJobs();
}

const PROMO_CODES = {
  ARY50: { code: 'ARY50', discountLkr: 50, label: 'LKR 50 Off Ride' },
  WELCOME100: { code: 'WELCOME100', discountLkr: 100, label: 'LKR 100 Welcome Off' },
  PICKME50: { code: 'PICKME50', discountLkr: 50, label: 'LKR 50 Quick Discount' }
};

function applyPromoDiscount(rawFareLkr, promoCode = '') {
  const cleanCode = String(promoCode || '').trim().toUpperCase();
  const promo = PROMO_CODES[cleanCode];
  if (!promo || !Number.isFinite(Number(rawFareLkr)) || Number(rawFareLkr) <= 0) {
    return { total: rawFareLkr, discountLkr: 0, promoCode: null };
  }
  const maxDiscount = Math.floor(Number(rawFareLkr) * 0.4);
  const appliedDiscount = Math.min(promo.discountLkr, maxDiscount);
  const finalTotal = Math.max(100, Math.ceil((Number(rawFareLkr) - appliedDiscount) / 10) * 10);
  return {
    total: finalTotal,
    discountLkr: Math.max(0, Number(rawFareLkr) - finalTotal),
    promoCode: promo.code
  };
}

const groceryOrdersFile = path.join(baseDataDir, 'grocery-orders.json');
async function isGroceryOrderReadyForDriver(orderReference) {
  if (!String(orderReference || '').startsWith('gord-')) return true;
  const orders = await readPersistentState('grocery_orders', groceryOrdersFile, []);
  return orders.some(order => order.id === orderReference && order.status === 'ready_for_pickup');
}

const id=prefix=>prefix+'_'+crypto.randomUUID().replaceAll('-','').slice(0,12);
const types=['food_delivery','ride','parcel_delivery'];
const DELIVERY_PIN_TTL_MS = 4 * 60 * 60 * 1000;
const SUPER_ADMIN_COMMISSION_RATE = 0.10;
export function computeFoodDeliveryFee(pickupCoords = null, destinationCoords = null) {
  const defaultFee = Math.max(180, Math.round(Number(process.env.FOOD_DELIVERY_FEE_LKR || 200)));
  if (pickupCoords && destinationCoords) {
    const straightKm = calculateDistanceKm(pickupCoords.lat, pickupCoords.lng, destinationCoords.lat, destinationCoords.lng);
    const distKm = Math.max(0.8, Number((straightKm * 1.2).toFixed(1)));
    const fare = configuredFare(distKm, 'food_delivery', 'bike');
    if (fare?.total) return { deliveryFee: fare.total, distanceKm: distKm, method: 'distance' };
  }
  return { deliveryFee: defaultFee, distanceKm: null, method: 'flat' };
}
function computeCommissionSplit(amount) {
  const gross = Number(amount);
  if (!Number.isFinite(gross) || gross <= 0) return { gross: 0, superAdminCommission: 0, netShare: 0 };
  const superAdminCommission = Math.round(gross * SUPER_ADMIN_COMMISSION_RATE);
  const netShare = Math.max(0, Number((gross - superAdminCommission).toFixed(2)));
  return { gross: Number(gross.toFixed(2)), superAdminCommission, netShare };
}
const cleanCoordinates = cleanSriLankaCoordinates;
const makePin = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
const pinDigest = pin => crypto.scryptSync(String(pin), process.env.OTP_SHIELD_SECRET, 32).toString('hex');
const pinMatches = (pin, digest) => {
  if (!/^\d{6}$/.test(String(pin || '')) || !digest) return false;
  const actual = Buffer.from(pinDigest(pin), 'hex'), expected = Buffer.from(digest, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
};


async function updateGroceryDeliveryStatus(job, deliveryStatus, broadcastEvent) {
  if (job.serviceType !== 'food_delivery' || !String(job.orderReference || '').startsWith('gord-')) return;
  const ordersFile = groceryOrdersFile;
  const order = await mutatePersistentState('grocery_orders', ordersFile, [], stored => {
    const current = stored.find(item => item.id === job.orderReference);
    if (!current) return null;
    current.deliveryStatus = deliveryStatus;
    if (job.driverName) {
      current.deliveryDriverName = job.driverName;
    } else if (deliveryStatus === 'driver_requested') {
      delete current.deliveryDriverName;
    }
    if (deliveryStatus === 'delivered') {
      const grossAmount = Number(job.cashCollectedAmount || current.total || 0);
      const split = computeCommissionSplit(grossAmount);
      current.status = 'delivered';
      current.paymentMethod = 'cash_on_delivery';
      current.paymentStatus = 'cash_collected';
      current.cashCollectionStatus = 'collected';
      current.cashCollectedAmount = split.gross;
      current.platformFeeRate = SUPER_ADMIN_COMMISSION_RATE;
      current.platformFee = split.superAdminCommission;
      current.platformFeeDue = split.superAdminCommission;
      current.providerPayout = split.netShare;
      current.providerNetCash = split.netShare;
      current.cashCollectedAt = job.cashCollectedAt || new Date().toISOString();
      current.cashCollectedBy = job.driverId;
    }
    current.updatedAt = new Date().toISOString();
    current.statusHistory = Array.isArray(current.statusHistory) ? current.statusHistory : [];
    current.statusHistory.push({ status: deliveryStatus === 'delivered' ? 'delivered' : current.status, deliveryStatus, paymentStatus: current.paymentStatus || 'unpaid', at: current.updatedAt, by: job.driverId });
    return current;
  });
  if (order) broadcastEvent?.('grocery:order_updated', {
    orderId: order.id, providerId: order.providerId, customerId: order.customerId,
    status: order.status, deliveryStatus
  });
}

export async function createGroceryOrderDeliveryJob(order, provider) {
  const pickupAddress = String(provider?.address || provider?.location || provider?.shopAddress || '').trim();
  if (!pickupAddress) return { available: false, reason: 'provider_address_missing' };
  const pickupPin = makePin(), deliveryPin = makePin();
  const deliveryFee = Math.max(0, Number(order.deliveryFee || 0));
  const foodSubtotal = Math.max(0, Number(order.subtotal ?? order.total ?? 0));
  const riderCommission = deliveryFee > 0
    ? await calculateCommission({ amount: Math.round(deliveryFee), serviceType: 'food_delivery' })
    : null;
  const shopCoords = cleanCoordinates(provider?.lat, provider?.lng);
  const destCoords = cleanCoordinates(order.destinationLat, order.destinationLng);
  const job = {
    id: id('food'), serviceType: 'food_delivery', customerId: order.customerId,
    customerName: order.customerName, customerPhone: order.customerPhone,
    orderReference: order.id, restaurantName: provider.fullName || order.providerName || 'Grocery Shop',
    pickupAddress: pickupAddress.slice(0, 500), destinationAddress: order.deliveryAddress,
    pickupLat: shopCoords?.lat ?? null, pickupLng: shopCoords?.lng ?? null,
    destinationLat: destCoords?.lat ?? null, destinationLng: destCoords?.lng ?? null,
    notes: 'Grocery order delivery. ' + String(order.notes || '').slice(0, 350),
    paymentMethod: 'cash_on_delivery', paymentStatus: 'unpaid',
    foodSubtotal, deliveryFee, cashAmount: Number(order.total || (foodSubtotal + deliveryFee)),
    platformFeeRate: riderCommission ? Number((riderCommission.rate / 100).toFixed(4)) : 0,
    commissionRate: riderCommission?.rate || 0,
    commissionCategory: riderCommission?.category || 'food_delivery',
    commissionCampaign: riderCommission?.campaign || null,
    commissionPayer: 'driver',
    platformFee: riderCommission?.fee || 0,
    platformFeeDue: riderCommission?.fee || 0,
    driverPayout: riderCommission ? riderCommission.providerNet : deliveryFee,
    driverNetCash: riderCommission ? riderCommission.providerNet : deliveryFee,
    driverId: null, status: 'requested',
    pickupPinHash: pinDigest(pickupPin), deliveryPinHash: pinDigest(deliveryPin),
    pickupPinForCustomer: pickupPin, deliveryPinForCustomer: deliveryPin,
    pinExpiresAt: new Date(Date.now() + DELIVERY_PIN_TTL_MS).toISOString(), pinAttempts: 0, deliveryPinAttempts: 0, createdAt: new Date().toISOString()
  };
  const state = await mutateJobs(s => { s.jobs.unshift(job); return s; });
  const activeDriverIds = new Set((state?.jobs || []).filter(j => j.driverId && !['completed', 'delivered', 'cancelled', 'failed_attempt', 'returned'].includes(j.status)).map(j => j.driverId));
  const approvedFoodDrivers = new Set((state?.applications || []).filter(a => a.driverType === 'food_delivery' && a.status === 'approved').map(a => a.userId));
  const candidates = [...approvedFoodDrivers]
    .filter(drvId => !activeDriverIds.has(drvId) && isDriverPresenceFresh(state?.presence?.[drvId]))
    .map(drvId => {
      const loc = getLiveDriverLocation(drvId, state?.presence?.[drvId]);
      const dist = shopCoords && loc ? calculateDistanceKm(shopCoords.lat, shopCoords.lng, loc.lat, loc.lng) : 99;
      return { drvId, dist };
    })
    .sort((a, b) => a.dist - b.dist)
    .map(item => item.drvId);
  if (candidates.length > 0) {
    startSequentialMatching(job, candidates, safeMobilityJob(job));
  }
  return { available: true, job, pickupPin, deliveryPin };
}

export async function cancelGroceryOrderDeliveryJob(jobId) {
  if (!jobId) return true;
  return mutateJobs(state => {
    const job = state.jobs.find(item => item.id === jobId);
    if (!job) return true;
    if (job.driverId || job.status !== 'requested') return false;
    job.status = 'cancelled';
    job.cancelledAt = new Date().toISOString();
    job.cancellationReason = 'grocery_order_cancelled';
    return true;
  });
}

// Ceylon Petroleum Corporation (CEYPETCO) official Sri Lanka retail fuel benchmark (LKR/L, Dec 2026)
const FUEL_BENCHMARK_SL = {
  petrol92Lkr: 394,
  autoDieselLkr: 397,
  petrol95Lkr: 490,
  superDieselLkr: 543,
  effectiveDate: '2026-12-01',
  source: 'CEYPETCO Sri Lanka'
};

const VEHICLE_TIERS = {
  bike: { id: 'bike', label: 'Bike', tagline: 'Fast through traffic · 1 seat', capacity: 1, fuelType: 'petrol92', fuelPriceLkrPerLitre: 394, efficiencyKmPerL: 48, baseFare: 110, perKmRate: 60, minimumFare: 140, parcelBaseFare: 140, parcelPerKmRate: 60, parcelMinimumFare: 180, etaBaseMin: 2, scale: 0.65 },
  tuk: { id: 'tuk', label: 'Tuk', tagline: 'Everyday 3-wheeler · 3 seats', capacity: 3, fuelType: 'petrol92', fuelPriceLkrPerLitre: 394, efficiencyKmPerL: 26, baseFare: 100, perKmRate: 95, minimumFare: 180, parcelBaseFare: 160, parcelPerKmRate: 90, parcelMinimumFare: 240, etaBaseMin: 3, scale: 1.0 },
  mini: { id: 'mini', label: 'Mini', tagline: 'Compact A/C · 4 seats', capacity: 4, fuelType: 'petrol92', fuelPriceLkrPerLitre: 394, efficiencyKmPerL: 15, baseFare: 220, perKmRate: 135, minimumFare: 300, parcelBaseFare: 250, parcelPerKmRate: 130, parcelMinimumFare: 340, etaBaseMin: 4, scale: 1.45 },
  car: { id: 'car', label: 'Car', tagline: 'Comfort Sedan · 4 seats', capacity: 4, fuelType: 'petrol92_95', fuelPriceLkrPerLitre: 442, efficiencyKmPerL: 12.5, baseFare: 300, perKmRate: 175, minimumFare: 400, parcelBaseFare: 330, parcelPerKmRate: 165, parcelMinimumFare: 430, etaBaseMin: 5, scale: 1.85 },
  van: { id: 'van', label: 'Van', tagline: 'Family / Group · 7 seats', capacity: 7, fuelType: 'auto_diesel', fuelPriceLkrPerLitre: 397, efficiencyKmPerL: 10, baseFare: 450, perKmRate: 240, minimumFare: 600, parcelBaseFare: 500, parcelPerKmRate: 230, parcelMinimumFare: 650, etaBaseMin: 7, scale: 2.55 }
};

function buildSmoothArcPoints(pickup, destination, steps = 20) {
  const lat1 = Number(pickup.lat);
  const lng1 = Number(pickup.lng);
  const lat2 = Number(destination.lat);
  const lng2 = Number(destination.lng);
  const midLat = (lat1 + lat2) / 2;
  const midLng = (lng1 + lng2) / 2;
  const dLat = lat2 - lat1;
  const dLng = lng2 - lng1;
  const ctrlLat = midLat - dLng * 0.14;
  const ctrlLng = midLng + dLat * 0.14;
  const pts = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const inv = 1 - t;
    pts.push([
      Number((inv * inv * lat1 + 2 * inv * t * ctrlLat + t * t * lat2).toFixed(6)),
      Number((inv * inv * lng1 + 2 * inv * t * ctrlLng + t * t * lng2).toFixed(6))
    ]);
  }
  return pts;
}

function rideEtaMinutes(distanceKm, offsetMinutes = 0) {
  if (distanceKm === null || distanceKm === undefined || !Number.isFinite(Number(distanceKm))) return Math.max(3, offsetMinutes + 3);
  const travelMinutes = Math.round((Number(distanceKm) / 26) * 60);
  return Math.max(2, travelMinutes + offsetMinutes);
}

async function computeMobilityRouteMetrics(pickup, destination) {
  const road = await getRoadRoute(pickup, destination).catch(() => ({ available: false }));
  const straightKm = calculateDistanceKm(pickup.lat, pickup.lng, destination.lat, destination.lng);
  const distanceKm = road?.available && Number.isFinite(road.distanceKm)
    ? Math.max(0.5, Number(road.distanceKm))
    : Math.max(0.5, Number((straightKm * 1.18).toFixed(1)));
  const durationMinutes = road?.available && Number.isFinite(road.durationMinutes)
    ? road.durationMinutes
    : rideEtaMinutes(distanceKm, 0);
  const routeGeometry = road?.available && Array.isArray(road.geometry) && road.geometry.length >= 2
    ? road.geometry
    : buildSmoothArcPoints(pickup, destination);
  return {
    distanceKm,
    durationMinutes,
    routeGeometry,
    roadRouted: Boolean(road?.available)
  };
}

function configuredFare(distanceKm, serviceType = 'ride', vehicleType = 'tuk') {
  const tier = VEHICLE_TIERS[vehicleType] || VEHICLE_TIERS.tuk;
  const prefix = serviceType === 'ride' ? 'RIDE' : 'DELIVERY';
  const keys = [prefix + '_BASE_FARE_LKR', prefix + '_PER_KM_FARE_LKR', prefix + '_MIN_FARE_LKR'];
  const hasEnvRates = keys.every(key => String(process.env[key] ?? '').trim());
  let baseFare;
  let perKmRate;
  let minimumFare;
  let pricingSource;

  if (hasEnvRates) {
    const [envBase, envPerKm, envMin] = keys.map(key => Number(process.env[key]));
    if (![envBase, envPerKm, envMin].every(Number.isFinite) || [envBase, envPerKm, envMin].some(value => value < 0)) {
      return null;
    }
    const scale = tier.scale;
    baseFare = Math.round(envBase * scale);
    perKmRate = Math.round(envPerKm * scale);
    minimumFare = Math.round(envMin * scale);
    pricingSource = 'configured';
  } else if (serviceType === 'parcel_delivery') {
    baseFare = tier.parcelBaseFare;
    perKmRate = tier.parcelPerKmRate;
    minimumFare = tier.parcelMinimumFare;
    pricingSource = 'standard_sl_tariff';
  } else {
    baseFare = tier.baseFare;
    perKmRate = tier.perKmRate;
    minimumFare = tier.minimumFare;
    pricingSource = 'standard_sl_tariff';
  }

  const distanceCharge = Math.ceil(distanceKm * perKmRate);
  const rawTotal = Math.max(minimumFare, Math.ceil(baseFare + distanceCharge));
  const total = Math.ceil(rawTotal / 10) * 10;
  return {
    currency: 'LKR',
    vehicleType: tier.id,
    vehicleLabel: tier.label,
    baseFare,
    distanceKm,
    perKmRate,
    minimumFare,
    distanceCharge,
    total,
    pricingSource,
    pricingVersion: process.env[prefix + '_PRICING_VERSION'] || '1'
  };
}

function safeMobilityJob(job, viewerId = null) {
  const { startPinHash, pickupPinHash, deliveryPinHash, pinAttempts, deliveryPinAttempts, startPinForCustomer, pickupPinForCustomer, deliveryPinForCustomer, ...safe } = job;
  const isTerminalJob = ['completed', 'delivered', 'cancelled', 'failed_attempt', 'returned'].includes(job.status);
  if (viewerId && job.customerId === viewerId && !isTerminalJob) {
    if (startPinForCustomer) safe.startPin = startPinForCustomer;
    if (pickupPinForCustomer && job.serviceType !== 'food_delivery') safe.pickupPin = pickupPinForCustomer;
    if (deliveryPinForCustomer) safe.deliveryPin = deliveryPinForCustomer;
  }
  if (!viewerId || (viewerId !== job.customerId && viewerId !== job.driverId)) { delete safe.customerId; delete safe.customerName; delete safe.customerPhone; delete safe.pickupContact; delete safe.recipientContact; delete safe.notes; }
  return safe;
}
export async function syncDriverApplicationsForUser(user, decision, reviewedBy = 'admin') {
  if (!user || !user.id || !['approved', 'rejected', 'pending'].includes(decision)) return [];
  const requestedServices = Array.isArray(user.driverServices) && user.driverServices.length
    ? user.driverServices.filter(t => types.includes(t))
    : [];
  const now = new Date().toISOString();
  return mutateJobs(data => {
    const existingForUser = data.applications.filter(a => a.userId === user.id);
    const serviceList = requestedServices.length
      ? requestedServices
      : existingForUser.map(a => a.driverType).filter(Boolean);

    for (const driverType of serviceList) {
      const match = data.applications.find(a => a.userId === user.id && a.driverType === driverType);
      if (match) {
        match.status = decision;
        match.reviewedAt = now;
        match.reviewedBy = reviewedBy;
      } else if (decision !== 'pending') {
        data.applications.push({
          id: id('drvapp'),
          userId: user.id,
          driverName: user.fullName || 'Driver',
          driverType,
          status: decision,
          createdAt: user.createdAt || now,
          reviewedAt: now,
          reviewedBy
        });
      }
    }

    for (const appItem of data.applications) {
      if (appItem.userId === user.id && appItem.status !== decision && decision === 'rejected') {
        appItem.status = 'rejected';
        appItem.reviewedAt = now;
        appItem.reviewedBy = reviewedBy;
      }
    }

    return data.applications.filter(a => a.userId === user.id);
  });
}

export async function removeDriverRecordsForUser(userId) {
  if (!userId) return;
  await mutateJobs(data => {
    data.applications = data.applications.filter(a => a.userId !== userId);
    if (data.presence && data.presence[userId]) {
      delete data.presence[userId];
    }
    return true;
  });
}

export function registerDriverServiceRoutes(app,{requireAuth,requireAdmin,broadcastEvent,getBookings,updateBooking,getUsers,updateUser,recordAdminAudit}){
  app.post('/api/driver-applications',requireAuth,async(req,res)=>{
    if(req.user.accountType!=='driver')return res.status(403).json({error:'Only registered Driver accounts can apply to driver networks.'});
    const requested=Array.isArray(req.body?.driverTypes)?req.body.driverTypes:[req.body?.driverType];
    const driverTypes=[...new Set(requested.map(String).filter(type=>types.includes(type)))];
    if(!driverTypes.length)return res.status(400).json({error:'Choose Passenger Ride, Shop & Grocery Delivery, Parcel Delivery, or any combination.'});
    const applications=await mutateJobs(data=>{
      const submitted=[];
      for(const driverType of driverTypes){
        let existing=data.applications.find(a=>a.userId===req.user.id&&a.driverType===driverType&&['pending','approved'].includes(a.status));
        if(!existing){existing={id:id('drvapp'),userId:req.user.id,driverName:req.user.fullName,driverType,status:'pending',createdAt:new Date().toISOString()};data.applications.push(existing);}
        submitted.push(existing);
      }
      return submitted;
    });
    broadcastEvent?.('driver:application_created',{userId:req.user.id,applications});res.status(201).json({applications});
  });
  app.get('/api/admin/driver-applications',requireAdmin,async(_req,res)=>{const d=await readJobs();res.json({applications:d.applications});});
  app.patch('/api/admin/driver-applications/:id',requireAdmin,async(req,res)=>{
    const status=String(req.body?.status||'');
    if(!['approved','rejected'].includes(status))return res.status(400).json({error:'Status must be approved or rejected.'});
    const a=await mutateJobs(d=>{const item=d.applications.find(x=>x.id===req.params.id);if(!item)return null;item.status=status;item.reviewedAt=new Date().toISOString();item.reviewedBy=req.user.id;return item;});
    if(!a)return res.status(404).json({error:'Application not found.'});
    // Driver account activation is tied to Super Admin's service approval,
    // not merely to self-registration. Keep account pending until one network is approved.
    const users=await getUsers();
    const driver=users.find(user=>user.id===a.userId);
    let updatedDriverStatus = null;
    if(driver){
      const state=await readJobs();
      const applications=state.applications.filter(item=>item.userId===a.userId);
      const hasApproved=applications.some(item=>item.status==='approved');
      const hasPending=applications.some(item=>item.status==='pending');
      updatedDriverStatus=hasApproved?'active':(hasPending?'pending':'rejected');
      await updateUser(driver.id,user=>{
        user.status=updatedDriverStatus;
        user.driverApprovedServices=applications.filter(item=>item.status==='approved').map(item=>item.driverType);
        user.driverApplicationStatus=hasApproved?'approved':(hasPending?'pending':'rejected');
        user.driverReviewedAt=new Date().toISOString();
        return user;
      });
    }
    await recordAdminAudit?.(req, 'driver.application_reviewed', 'driver_application', a.id, { userId: a.userId, serviceType: a.driverType, decision: status, accountStatus: updatedDriverStatus });
    broadcastEvent?.('driver:application_reviewed',{userId:a.userId,application:a});
    res.json({application:a,accountStatus:updatedDriverStatus});
  });
  app.post('/api/food-deliveries',requireAuth,async(req,res)=>{
    if(req.user.accountType!=='customer')return res.status(403).json({error:'Customer account required.'});
    const {orderReference,restaurantName,pickupAddress,dropoffAddress,notes=''}=req.body||{};
    if(!orderReference||!pickupAddress||!dropoffAddress)return res.status(400).json({error:'A valid food order reference, pickup and delivery addresses are required.'});
    const orders=await getBookings();const order=orders.find(b=>b.id===String(orderReference)&&b.customerId===req.user.id&&String(b.categorySlug||'').toLowerCase().includes('food'));
    if(!order)return res.status(404).json({error:'Food order not found for this customer. Place a food shop order first.'});
    if(!['accepted','preparing','ready'].includes(order.status))return res.status(409).json({error:'The restaurant must accept or prepare the food order before delivery can be requested.'});
    const restaurant=await getUserById(order.providerId);
    const destination=cleanCoordinates(req.body?.destinationLat,req.body?.destinationLng);
    const shopCoords=cleanCoordinates(restaurant?.lat,restaurant?.lng);
    const quote=computeFoodDeliveryFee(shopCoords,destination);
    const foodSubtotal=Math.max(0,Number(order.baseAmount||0));
    const deliveryFee=quote.deliveryFee;
    const totalPayable=Number((foodSubtotal+deliveryFee).toFixed(2));
    const riderCommission=deliveryFee>0?await calculateCommission({amount:Math.round(deliveryFee),serviceType:'food_delivery'}):null;
    const pickupPin=makePin(),deliveryPin=makePin();
    const job={
      id:id('food'),serviceType:'food_delivery',customerId:req.user.id,customerName:req.user.fullName,
      orderReference:order.id,restaurantName:String(restaurantName||order.providerName||'Food Shop').slice(0,160),
      pickupAddress:String(pickupAddress||restaurant?.location||'').slice(0,500),destinationAddress:String(dropoffAddress).slice(0,500),
      pickupLat:shopCoords?.lat??null,pickupLng:shopCoords?.lng??null,destinationLat:destination?.lat??null,destinationLng:destination?.lng??null,
      distanceKm:quote.distanceKm,foodSubtotal,deliveryFee,cashAmount:totalPayable,
      platformFeeRate:riderCommission?Number((riderCommission.rate/100).toFixed(4)):0,
      commissionRate:riderCommission?.rate||0,commissionCategory:'food_delivery',commissionPayer:'driver',
      platformFee:riderCommission?.fee||0,platformFeeDue:riderCommission?.fee||0,
      driverPayout:riderCommission?riderCommission.providerNet:deliveryFee,
      driverNetCash:riderCommission?riderCommission.providerNet:deliveryFee,
      notes:String(notes).slice(0,500),paymentMethod:'cash',paymentStatus:'pending_cash',driverId:null,status:'requested',
      pickupPinHash:pinDigest(pickupPin),deliveryPinHash:pinDigest(deliveryPin),
      pickupPinForCustomer:pickupPin,deliveryPinForCustomer:deliveryPin,
      pinExpiresAt:new Date(Date.now()+DELIVERY_PIN_TTL_MS).toISOString(),pinAttempts:0,deliveryPinAttempts:0,createdAt:new Date().toISOString()
    };
    await mutateJobs(d=>{d.jobs.unshift(job);});
    if(typeof updateBooking==='function'){
      await updateBooking(order.id,b=>({...b,deliveryJobId:job.id,deliveryPickupPin:pickupPin,deliveryFee,totalWithDelivery:totalPayable})).catch(()=>{});
    }
    syncMobilityRideToPostgres(job).catch(()=>{});
    broadcastEvent?.('driver:job_created',{job:safeMobilityJob(job),customerId:job.customerId,driverId:job.driverId});res.status(201).json({job:safeMobilityJob(job,req.user.id)});
  });
  app.get('/api/mobility/route',requireAuth,async(req,res)=>{
    const origin=cleanCoordinates(req.query.originLat,req.query.originLng);
    const destination=cleanCoordinates(req.query.destinationLat,req.query.destinationLng);
    if(!origin||!destination)return res.status(400).json({error:'Valid Sri Lankan origin and destination coordinates are required.'});
    const route=await getRoadRoute(origin,destination);
    if(!route.available)return res.status(503).json({error:'Road routing is not currently available.',reason:route.reason});
    return res.json({route});
  });

  app.get('/api/mobility/nearby-drivers',async(req,res)=>{
    const center=cleanCoordinates(req.query.lat,req.query.lng);
    const d=await readJobs();
    const activeDriverIds=new Set(
      (d.jobs||[])
        .filter(j=>j.driverId&&!['completed','delivered','cancelled','failed_attempt','returned'].includes(j.status))
        .map(j=>j.driverId)
    );
    const servicesByDriver=new Map();
    for(const appItem of d.applications||[]){
      if(appItem.status!=='approved')continue;
      const existing=servicesByDriver.get(appItem.userId)||[];
      existing.push(appItem.driverType);
      servicesByDriver.set(appItem.userId,existing);
    }
    const drivers=getNearbyDriversSnapshot(center,d.presence,activeDriverIds,servicesByDriver);
    return res.json({drivers,count:drivers.length});
  });

  app.get('/api/mobility/fare-estimate',async(req,res)=>{
    const pickup=cleanCoordinates(req.query.pickupLat,req.query.pickupLng);
    const destination=cleanCoordinates(req.query.destinationLat,req.query.destinationLng);
    if(!pickup||!destination)return res.status(400).json({error:'Select valid pickup and destination GPS coordinates to calculate an indicative fare.'});
    const serviceType=req.query.serviceType==='parcel_delivery'?'parcel_delivery':'ride';
    const vehicleType=VEHICLE_TIERS[req.query.vehicleType]?req.query.vehicleType:'tuk';
    const promoCode=req.query.promoCode||'';
    const metrics=await computeMobilityRouteMetrics(pickup,destination);
    const fare=configuredFare(metrics.distanceKm,serviceType,vehicleType);
    if(!fare)return res.status(503).json({error:'Fare pricing is not configured. ARY cannot show an estimate yet.'});
    const promoResult=applyPromoDiscount(fare.total,promoCode);
    const vehicleOptions=Object.values(VEHICLE_TIERS).map(tier=>{
      const tierFare=configuredFare(metrics.distanceKm,serviceType,tier.id);
      const tierPromo=applyPromoDiscount(tierFare?.total??(serviceType==='parcel_delivery'?tier.parcelMinimumFare:tier.minimumFare),promoCode);
      return {
        id:tier.id,
        label:tier.label,
        tagline:tier.tagline,
        capacity:tier.capacity,
        baseFare:tierFare?.baseFare??(serviceType==='parcel_delivery'?tier.parcelBaseFare:tier.baseFare),
        perKmRate:tierFare?.perKmRate??(serviceType==='parcel_delivery'?tier.parcelPerKmRate:tier.perKmRate),
        minimumFare:tierFare?.minimumFare??(serviceType==='parcel_delivery'?tier.parcelMinimumFare:tier.minimumFare),
        distanceCharge:tierFare?.distanceCharge??0,
        originalFareLkr:tierFare?.total??(serviceType==='parcel_delivery'?tier.parcelMinimumFare:tier.minimumFare),
        discountLkr:tierPromo.discountLkr,
        fareLkr:tierPromo.total,
        fuelType:tier.fuelType,
        fuelPriceLkrPerLitre:tier.fuelPriceLkrPerLitre,
        estimatedFuelCostLkr:Math.round((metrics.distanceKm/tier.efficiencyKmPerL)*tier.fuelPriceLkrPerLitre),
        etaMinutes:tier.etaBaseMin,
        tripMinutes:metrics.durationMinutes,
        distanceKm:metrics.distanceKm
      };
    });
    return res.json({
      estimate:{
        ...fare,
        originalTotal:fare.total,
        total:promoResult.total,
        discountLkr:promoResult.discountLkr,
        promoCode:promoResult.promoCode,
        etaMinutes:metrics.durationMinutes,
        pickupEtaMinutes:VEHICLE_TIERS[vehicleType]?.etaBaseMin||3,
        roadRouted:metrics.roadRouted,
        fuelBenchmark:FUEL_BENCHMARK_SL,
        disclaimer:'Indicative fare calibrated to CEYPETCO Sri Lanka fuel prices (LKR). Pay cash on trip completion.'
      },
      promo:promoResult.promoCode?{applied:true,code:promoResult.promoCode,discountLkr:promoResult.discountLkr}:null,
      vehicleOptions,
      routeGeometry:metrics.routeGeometry
    });
  });

  app.post('/api/ride-trips',requireAuth,async(req,res)=>{
    if(req.user.accountType!=='customer')return res.status(403).json({error:'Customer account required.'});
    const {pickupAddress,destinationAddress,passengerCount=1,notes='',vehicleType='tuk',promoCode=''}=req.body||{};
    const count=Number(passengerCount);
    const tier=VEHICLE_TIERS[vehicleType]||VEHICLE_TIERS.tuk;
    if(!pickupAddress||!destinationAddress||!Number.isInteger(count)||count<1||count>7)return res.status(400).json({error:'Valid pickup, destination and passenger count (1-7) are required.'});
    const pickup=cleanCoordinates(req.body?.pickupLat,req.body?.pickupLng);
    const destination=cleanCoordinates(req.body?.destinationLat,req.body?.destinationLng);
    let distanceKm=null;
    let estimatedFare=null;
    let promoApplied={total:null,discountLkr:0,promoCode:null};
    if(pickup&&destination){
      const metrics=await computeMobilityRouteMetrics(pickup,destination);
      distanceKm=metrics.distanceKm;
      estimatedFare=configuredFare(distanceKm,'ride',tier.id);
      if(estimatedFare?.total){
        promoApplied=applyPromoDiscount(estimatedFare.total,promoCode);
      }
    }
    const finalFare=promoApplied.total??estimatedFare?.total??null;
    const startPin=makePin(),deliveryPin=makePin();
    const job={
      id:id('ride'),
      serviceType:'ride',
      vehicleType:tier.id,
      vehicleLabel:tier.label,
      customerId:req.user.id,
      customerName:req.user.fullName,
      pickupAddress:String(pickupAddress).slice(0,500),
      destinationAddress:String(destinationAddress).slice(0,500),
      pickupLat:pickup?.lat??null,
      pickupLng:pickup?.lng??null,
      destinationLat:destination?.lat??null,
      destinationLng:destination?.lng??null,
      distanceKm,
      estimatedFareLkr:finalFare,
      promoCode:promoApplied.promoCode,
      discountLkr:promoApplied.discountLkr,
      cashAmount:finalFare,
      platformFeeRate:SUPER_ADMIN_COMMISSION_RATE,
      platformFee:finalFare?computeCommissionSplit(finalFare).superAdminCommission:null,
      driverPayout:finalFare?computeCommissionSplit(finalFare).netShare:null,
      passengerCount:count,
      notes:String(notes).slice(0,500),
      paymentMethod:'cash',
      paymentStatus:'pending_cash',
      driverId:null,
      status:'requested',
      startPinHash:pinDigest(startPin),
      startPinForCustomer:startPin,
      deliveryPinHash:pinDigest(deliveryPin),
      deliveryPinForCustomer:deliveryPin,
      pinExpiresAt:new Date(Date.now()+MOBILITY_PIN_TTL_MS).toISOString(),
      pinAttempts:0,
      deliveryPinAttempts:0,
      createdAt:new Date().toISOString()
    };
    const state=await mutateJobs(d=>{
      d.jobs.unshift(job);
      return d;
    });
    syncMobilityRideToPostgres(job).catch(()=>{});
    const safeForBroadcast=safeMobilityJob(job);
    const activeDriverIds=new Set((state?.jobs||[]).filter(j=>j.driverId&&!['completed','delivered','cancelled','failed_attempt','returned'].includes(j.status)).map(j=>j.driverId));
    const approvedRideDrivers=new Set((state?.applications||[]).filter(a=>a.driverType==='ride'&&a.status==='approved').map(a=>a.userId));
    const candidates=[...approvedRideDrivers]
      .filter(drvId=>!activeDriverIds.has(drvId)&&isDriverPresenceFresh(state?.presence?.[drvId]))
      .map(drvId=>{
        const loc=getLiveDriverLocation(drvId,state?.presence?.[drvId]);
        const dist=pickup&&loc?calculateDistanceKm(pickup.lat,pickup.lng,loc.lat,loc.lng):99;
        return {drvId,dist};
      })
      .sort((a,b)=>a.dist-b.dist)
      .map(item=>item.drvId);
    if(candidates.length>0){
      startSequentialMatching(job,candidates,safeForBroadcast);
    }
    broadcastEvent?.('driver:job_created',{job:safeForBroadcast,customerId:job.customerId,driverId:job.driverId});
    res.status(201).json({job:safeMobilityJob(job,req.user.id),matchingDriversCount:candidates.length});
  });
  app.post('/api/parcels',requireAuth,async(req,res)=>{
    if(req.user.accountType!=='customer')return res.status(403).json({error:'Customer account required.'});
    const pickupAddress=String(req.body?.pickupAddress||'').trim(),destinationAddress=String(req.body?.destinationAddress||'').trim();
    const pickupContact=String(req.body?.pickupContact||req.user.phone||'').trim().slice(0,120),recipientContact=String(req.body?.recipientContact||'').trim().slice(0,120);
    const weightKg=Number(req.body?.weightKg);
    const rawItemAmount=Number(req.body?.itemAmount??0);
    const itemAmount=Number.isFinite(rawItemAmount)&&rawItemAmount>=0&&rawItemAmount<=1000000?Math.round(rawItemAmount):0;
    const tier=VEHICLE_TIERS[req.body?.vehicleType]||VEHICLE_TIERS.bike;
    if(!pickupAddress||!destinationAddress||!pickupContact||!recipientContact||!Number.isFinite(weightKg)||weightKg<=0||weightKg>100)return res.status(400).json({error:'Enter pickup/drop-off addresses, contact numbers and parcel weight (0-100 kg).'});
    const pickup=cleanCoordinates(req.body?.pickupLat,req.body?.pickupLng),destination=cleanCoordinates(req.body?.destinationLat,req.body?.destinationLng);
    let distanceKm=null;
    let estimatedFare=null;
    if(pickup&&destination){
      const metrics=await computeMobilityRouteMetrics(pickup,destination);
      distanceKm=metrics.distanceKm;
      estimatedFare=configuredFare(distanceKm,'parcel_delivery',tier.id);
    }
    const deliveryFee=estimatedFare?.total??tier.parcelMinimumFare;
    const totalPayable=deliveryFee+itemAmount;
    const parcelCommission=await calculateCommission({amount:Math.round(deliveryFee),serviceType:'parcel_delivery'});
    const pickupPin=makePin(),deliveryPin=makePin();
    const job={
      id:id('parcel'),serviceType:'parcel_delivery',vehicleType:tier.id,vehicleLabel:tier.label,
      customerId:req.user.id,customerName:req.user.fullName,
      pickupAddress:pickupAddress.slice(0,500),destinationAddress:destinationAddress.slice(0,500),
      pickupContact,recipientContact,parcelType:String(req.body?.parcelType||'standard').slice(0,60),weightKg,
      notes:String(req.body?.notes||'').slice(0,500),paymentMethod:'cash',paymentStatus:'pending_cash',
      pickupLat:pickup?.lat??null,pickupLng:pickup?.lng??null,destinationLat:destination?.lat??null,destinationLng:destination?.lng??null,
      distanceKm,deliveryFee,itemAmount,estimatedFareLkr:deliveryFee,cashAmount:totalPayable,
      platformFeeRate:Number((parcelCommission.rate/100).toFixed(4)),
      commissionRate:parcelCommission.rate,commissionCategory:parcelCommission.category,commissionCampaign:parcelCommission.campaign,commissionPayer:'driver',
      platformFee:parcelCommission.fee,platformFeeDue:parcelCommission.fee,
      driverPayout:parcelCommission.providerNet,driverNetCash:parcelCommission.providerNet,
      driverId:null,status:'requested',pickupPinHash:pinDigest(pickupPin),deliveryPinHash:pinDigest(deliveryPin),
      pickupPinForCustomer:pickupPin,deliveryPinForCustomer:deliveryPin,
      pinExpiresAt:new Date(Date.now()+DELIVERY_PIN_TTL_MS).toISOString(),pinAttempts:0,deliveryPinAttempts:0,createdAt:new Date().toISOString()
    };
    const state=await mutateJobs(s=>{s.jobs.unshift(job);return s;});
    syncMobilityRideToPostgres(job).catch(()=>{});
    const safeForBroadcast=safeMobilityJob(job);
    const activeDriverIds=new Set((state?.jobs||[]).filter(j=>j.driverId&&!['completed','delivered','cancelled','failed_attempt','returned'].includes(j.status)).map(j=>j.driverId));
    const approvedParcelDrivers=new Set((state?.applications||[]).filter(a=>a.driverType==='parcel_delivery'&&a.status==='approved').map(a=>a.userId));
    const candidates=[...approvedParcelDrivers]
      .filter(drvId=>!activeDriverIds.has(drvId)&&isDriverPresenceFresh(state?.presence?.[drvId]))
      .map(drvId=>{
        const loc=getLiveDriverLocation(drvId,state?.presence?.[drvId]);
        const dist=pickup&&loc?calculateDistanceKm(pickup.lat,pickup.lng,loc.lat,loc.lng):99;
        return {drvId,dist};
      })
      .sort((a,b)=>a.dist-b.dist)
      .map(item=>item.drvId);
    if(candidates.length>0){
      startSequentialMatching(job,candidates,safeForBroadcast);
    }
    broadcastEvent?.('driver:job_created',{job:safeForBroadcast,customerId:job.customerId,driverId:job.driverId});
    return res.status(201).json({job:safeMobilityJob(job,req.user.id),matchingDriversCount:candidates.length});
  });

  // Driver presence is opt-in and only available after the relevant network is approved.
  app.patch('/api/driver-presence',requireAuth,async(req,res)=>{
    if(req.user.accountType!=='driver')return res.status(403).json({error:'Driver account required.'});
    const online=req.body?.online===true;
    const lat=req.body?.lat, lng=req.body?.lng;
    if(online&&!cleanCoordinates(lat,lng))return res.status(400).json({error:'A valid Sri Lankan GPS location is required before going online.'});
    const result=await mutateJobs(d=>{
      const approved=d.applications.filter(a=>a.userId===req.user.id&&a.status==='approved').map(a=>a.driverType);
      if(online&&!approved.length)return {error:'Admin approval is required before going online.',status:403};
      const previous=d.presence[req.user.id]||{};
      const next=online?{
        online:true,
        lat:Number(lat),
        lng:Number(lng),
        heading:Number.isFinite(Number(req.body?.heading))?Number(req.body.heading):(previous.heading||0),
        speedKmh:Number.isFinite(Number(req.body?.speedKmh))?Math.max(0,Number(req.body.speedKmh)):0,
        vehicleType:['bike','tuk','mini','car','van'].includes(req.body?.vehicleType)?req.body.vehicleType:(previous.vehicleType||'tuk'),
        accuracyM:Number.isFinite(Number(req.body?.accuracyM))?Math.max(0,Number(req.body.accuracyM)):null,
        updatedAt:new Date().toISOString()
      }:{...previous,online:false,updatedAt:new Date().toISOString()};
      d.presence[req.user.id]=next;
      const activeJob=d.jobs.find(j=>j.driverId===req.user.id&&!['completed','delivered','cancelled','failed_attempt','returned'].includes(j.status));
      return {presence:next,activeJob,approved};
    });
    if(result.error)return res.status(result.status).json({error:result.error});
    upsertDriverTelemetry(req.user.id,{...result.presence,services:result.approved,activeJobId:result.activeJob?.id||null});
    if(result.activeJob){
      emitToUser(result.activeJob.customerId,'driver:location_updated',{jobId:result.activeJob.id,driverLocation:getLiveDriverLocation(req.user.id,result.presence)});
      emitToRide(result.activeJob.id,'driver:location_updated',{jobId:result.activeJob.id,driverLocation:getLiveDriverLocation(req.user.id,result.presence)});
    }
    broadcastEvent?.('driver:presence_updated',{driverId:req.user.id,customerId:result.activeJob?.customerId||null,online:result.presence.online});
    return res.json({presence:result.presence});
  });
  app.get('/api/driver-presence',requireAuth,async(req,res)=>{
    if(req.user.accountType!=='driver')return res.status(403).json({error:'Driver account required.'});
    const d=await readJobs();
    return res.json({presence:d.presence[req.user.id]||{online:false}});
  });
  app.patch('/api/my-mobility-jobs/:id/cancel',requireAuth,async(req,res)=>{
    const reason=String(req.body?.reason||'').trim().slice(0,240);
    const result=await mutateJobs(d=>{
      const job=d.jobs.find(item=>item.id===req.params.id);
      if(!job)return {status:404,error:'Ride or delivery request not found.'};
      if(job.customerId!==req.user.id)return {status:403,error:'You can only cancel your own request.'};
      const cancellable=['requested','broadcasted','assigned','accepted','arrived','arrived_pickup'];
      if(!cancellable.includes(job.status))return {status:409,error:'Trip cannot be cancelled after pickup has started.'};
      const previousDriverId=job.driverId||null;
      const nowIso=new Date().toISOString();
      job.status='cancelled';
      job.cancelledAt=nowIso;
      job.updatedAt=nowIso;
      job.cancelledBy='customer';
      job.cancelledByUserId=req.user.id;
      job.cancellationReason=reason||'Cancelled by customer';
      return {status:200,job,previousDriverId};
    });
    if(result.error)return res.status(result.status).json({error:result.error});
    clearMatch(result.job.id);
    if(result.previousDriverId){
      upsertDriverTelemetry(result.previousDriverId,{activeJobId:null});
      emitToUser(result.previousDriverId,'ride:status_updated',{job:safeMobilityJob(result.job)});
    }
    syncMobilityRideToPostgres(result.job).catch(()=>{});
    emitToRide(result.job.id,'ride:status_updated',{job:safeMobilityJob(result.job)});
    broadcastEvent?.('driver:job_updated',{job:safeMobilityJob(result.job),customerId:result.job.customerId,driverId:result.previousDriverId});
    return res.json({job:safeMobilityJob(result.job,req.user.id)});
  });
  app.get('/api/my-mobility-jobs',requireAuth,async(req,res)=>{
    const d=await readJobs();
    const myJobs=d.jobs.filter(job=>job.customerId===req.user.id);
    const driverIds=[...new Set(myJobs.map(job=>job.driverId).filter(Boolean))];
    const driverUsers=driverIds.length
      ? await Promise.all(driverIds.map(driverId=>getUserById(driverId).catch(()=>null)))
      : [];
    const usersById=new Map(driverUsers.filter(Boolean).map(u=>[u.id,u]));
    const jobs=myJobs.map(job=>{
      const assigned=job.driverId?d.presence[job.driverId]:null;
      const driverUser=job.driverId?usersById.get(job.driverId):null;
      const freshLoc=job.driverId?getLiveDriverLocation(job.driverId,assigned):null;
      const activeTargetLat=['in_progress','in_transit','picked_up'].includes(job.status)?job.destinationLat:job.pickupLat;
      const activeTargetLng=['in_progress','in_transit','picked_up'].includes(job.status)?job.destinationLng:job.pickupLng;
      const driverDistanceKm=freshLoc&&Number.isFinite(Number(activeTargetLat))&&Number.isFinite(Number(activeTargetLng))
        ?calculateDistanceKm(freshLoc.lat,freshLoc.lng,activeTargetLat,activeTargetLng)
        :null;
      const isOngoing=!['completed','delivered','cancelled','failed_attempt','returned'].includes(job.status);
      return {
        ...safeMobilityJob(job,req.user.id),
        driverPhone:isOngoing&&driverUser?.phone?driverUser.phone:null,
        driverRating:driverUser?.rating??null,
        driverReviewCount:driverUser?.reviewCount??0,
        driverLocation:freshLoc,
        driverDistanceKm,
        driverEtaMinutes:driverDistanceKm!==null?rideEtaMinutes(driverDistanceKm,0):null
      };
    });
    return res.json({jobs});
  });
  app.post('/api/my-mobility-jobs/:id/rate',requireAuth,async(req,res)=>{
    const rating=Number(req.body?.rating);
    const comment=String(req.body?.comment||'').trim().slice(0,500);
    if(!Number.isInteger(rating)||rating<1||rating>5)return res.status(400).json({error:'Select a rating between 1 and 5 stars.'});
    const result=await mutateJobs(d=>{
      const job=d.jobs.find(item=>item.id===req.params.id);
      if(!job)return {status:404,error:'Ride not found.'};
      if(job.customerId!==req.user.id)return {status:403,error:'Only the customer who booked this trip can rate it.'};
      if(!['completed','delivered'].includes(job.status))return {status:409,error:'Ratings are enabled after the trip finishes.'};
      if(job.customerRating)return {status:409,error:'You have already rated this trip.'};
      job.customerRating=rating;
      job.customerReview=comment||null;
      job.ratedAt=new Date().toISOString();
      return {status:200,job};
    });
    if(result.error)return res.status(result.status).json({error:result.error});
    if(result.job.driverId){
      await updateUser(result.job.driverId,driver=>{
        const prevCount=Number(driver.reviewCount||0);
        const prevRating=Number(driver.rating||5);
        const nextCount=prevCount+1;
        const nextAvg=prevCount>0?Number(((prevRating*prevCount+rating)/nextCount).toFixed(1)):rating;
        driver.reviewCount=nextCount;
        driver.rating=nextAvg;
        return driver;
      }).catch(()=>{});
    }
    return res.json({job:safeMobilityJob(result.job,req.user.id),message:'Thank you for rating your ride!'});
  });
  app.get('/api/driver-jobs',requireAuth,async(req,res)=>{
    if(req.user.accountType!=='driver')return res.status(403).json({error:'Driver account required.'});
    const d=await readJobs();const approved=d.applications.filter(a=>a.userId===req.user.id&&a.status==='approved').map(a=>a.driverType);
    const presence=d.presence[req.user.id]||{online:false};
    const liveLoc=getLiveDriverLocation(req.user.id,presence);
    const mergedPresence=liveLoc?{...presence,...liveLoc,online:true}:presence;
    const freshPresence=isDriverPresenceFresh(mergedPresence);
    const hasLinkedGrocery = d.jobs.some(j => String(j.orderReference || '').startsWith('gord-'));
    const groceryOrders = hasLinkedGrocery ? await readPersistentState('grocery_orders', groceryOrdersFile, []) : [];
    const readyOrderIds = new Set(groceryOrders.filter(o => o.status === 'ready_for_pickup').map(o => o.id));
    const jobs=rankJobsForDriver(
      d.jobs.filter(j=>
        (!String(j.orderReference||'').startsWith('gord-') || readyOrderIds.has(j.orderReference)) &&
        !['cancelled','failed_attempt','returned'].includes(j.status) &&
        approved.includes(j.serviceType) &&
        (
          j.driverId===req.user.id ||
          (
            j.status==='requested' &&
            freshPresence &&
            isDriverEligibleForRequeuedJob(j,req.user.id) &&
            !(Array.isArray(j.declinedBy)&&j.declinedBy.includes(req.user.id))
          )
        )
      ),
      mergedPresence
    );
    const activeOffer=getPendingOfferForDriver(req.user.id);
    res.json({jobs:jobs.map(job=>safeMobilityJob(job,req.user.id)),approvedDriverTypes:approved,presence:{...mergedPresence,online:freshPresence},activeOffer});
  });
  app.post('/api/driver-jobs/:id/decline',requireAuth,async(req,res)=>{
    if(req.user.accountType!=='driver')return res.status(403).json({error:'Driver account required.'});
    const cascaded=declineOffer(req.params.id,req.user.id);
    await mutateJobs(d=>{
      const job=d.jobs.find(item=>item.id===req.params.id);
      if(!job)return {noChange:true};
      job.declinedBy=Array.isArray(job.declinedBy)?job.declinedBy:[];
      if(!job.declinedBy.includes(req.user.id)){
        job.declinedBy.push(req.user.id);
      }
      return {status:'ok'};
    }).catch(()=>{});
    return res.json({status:'ok',cascaded});
  });
  app.post('/api/driver-jobs/:id/claim',requireAuth,async(req,res)=>{
    if(req.user.accountType!=='driver')return res.status(403).json({error:'Driver account required.'});
    try{
      const existingState=await readJobs();
      const candidate=existingState.jobs.find(job=>job.id===req.params.id);
      if(candidate && !(await isGroceryOrderReadyForDriver(candidate.orderReference)))return res.status(409).json({error:'This grocery order is not ready for pickup yet.'});
      const result=await mutateJobs(d=>{
        const job=d.jobs.find(j=>j.id===req.params.id);if(!job)return {status:404,error:'Job not found.'};
        const approved=d.applications.some(a=>a.userId===req.user.id&&a.driverType===job.serviceType&&a.status==='approved');
        if(!approved)return {status:403,error:'You are not approved for this driver network.'};
        const presence=d.presence[req.user.id];
        if(!isDriverPresenceFresh(presence))return {status:409,error:'Your GPS location is stale. Refresh your location and go online before accepting a new job.'};
        if(job.status!=='requested'||job.driverId)return {status:409,error:'This job has already been accepted by another driver.'};
        if(!isDriverEligibleForRequeuedJob(job,req.user.id))return {status:409,error:'You cannot reclaim a job you previously released. It has been reassigned to the dispatch pool.'};
        if(d.jobs.some(j=>j.driverId===req.user.id&&!['completed','delivered','cancelled','failed_attempt','returned'].includes(j.status)))return {status:409,error:'Complete or release your current active job before accepting another.'};
        job.driverId=req.user.id;job.driverName=req.user.fullName;job.status='accepted';job.acceptedAt=new Date().toISOString();return {status:200,job};
      });
      if(result.error)return res.status(result.status).json({error:result.error});
      clearMatch(result.job.id);
      await updateGroceryDeliveryStatus(result.job,'driver_assigned',broadcastEvent);
      upsertDriverTelemetry(req.user.id,{activeJobId:result.job.id});
      syncMobilityRideToPostgres(result.job).catch(()=>{});
      const matchedPayload=safeMobilityJob(result.job);
      emitToUser(result.job.customerId,'ride:matched',{job:matchedPayload,driverLocation:getLiveDriverLocation(req.user.id,existingState.presence?.[req.user.id])});
      emitToRide(result.job.id,'ride:status_updated',{job:matchedPayload});
      broadcastEvent?.('driver:job_updated',{job:matchedPayload,customerId:result.job.customerId,driverId:result.job.driverId});
      return res.json({job:safeMobilityJob(result.job,req.user.id)});
    }catch(error){return res.status(500).json({error:'Could not claim driver job.'});}
  });
  app.patch('/api/driver-jobs/:id/status',requireAuth,async(req,res)=>{
    if(req.user.accountType!=='driver')return res.status(403).json({error:'Driver account required.'});
    const status=String(req.body?.status||'');if(!['arrived','arrived_pickup','in_transit'].includes(status))return res.status(400).json({error:'Use the arrival or delivery workflow for this job status.'});
    const result=await mutateJobs(d=>{
      const job=d.jobs.find(j=>j.id===req.params.id);if(!job)return {status:404,error:'Job not found.'};
      if(job.driverId!==req.user.id)return {status:403,error:'Only the assigned driver can update this job.'};
      const allowed=(job.status==='accepted'&&((job.serviceType==='ride'&&status==='arrived')||(job.serviceType!=='ride'&&status==='arrived_pickup')))||(job.status==='picked_up'&&status==='in_transit');
      if(!allowed)return {status:409,error:'Invalid job status transition.'};
      job.status=status;job.updatedAt=new Date().toISOString();return {status:200,job};
    });
    if(result.error)return res.status(result.status).json({error:result.error});
    await updateGroceryDeliveryStatus(result.job,status,broadcastEvent);
    syncMobilityRideToPostgres(result.job).catch(()=>{});
    emitToRide(result.job.id,'ride:status_updated',{job:safeMobilityJob(result.job)});
    broadcastEvent?.('driver:job_updated',{job:safeMobilityJob(result.job),customerId:result.job.customerId,driverId:result.job.driverId});res.json({job:safeMobilityJob(result.job,req.user.id)});
  });
  app.post('/api/driver-jobs/:id/verify-pickup',requireAuth,async(req,res)=>{
    if(req.user.accountType!=='driver')return res.status(403).json({error:'Driver account required.'});
    const result=await mutateJobs(state=>{const job=state.jobs.find(item=>item.id===req.params.id);if(!job)return {status:404,error:'Job not found.'};if(job.driverId!==req.user.id)return {status:403,error:'Only the assigned driver can verify pickup.'};const expected=job.serviceType==='ride'?'arrived':'arrived_pickup';if(job.status!==expected)return {status:409,error:'Driver must mark arrival before pickup verification.'};if(isMobilityPinExpired(job))return {status:410,error:'Pickup PIN expired. Contact ARY support before continuing.'};if((job.pinAttempts||0)>=5)return {status:429,error:'Pickup PIN attempts exceeded. Contact ARY support.'};const hash=job.serviceType==='ride'?job.startPinHash:job.pickupPinHash;if(!pinMatches(req.body?.pin,hash)){job.pinAttempts=(job.pinAttempts||0)+1;return {status:400,error:'Incorrect pickup PIN.'};}job.status=job.serviceType==='ride'?'in_progress':'picked_up';job.pickupVerifiedAt=new Date().toISOString();job.pinAttempts=0;return {status:200,job};});
    if(result.error)return res.status(result.status).json({error:result.error});
    await updateGroceryDeliveryStatus(result.job,'picked_up',broadcastEvent);
    syncMobilityRideToPostgres(result.job).catch(()=>{});
    emitToRide(result.job.id,'ride:status_updated',{job:safeMobilityJob(result.job)});
    broadcastEvent?.('driver:job_updated',{job:safeMobilityJob(result.job),customerId:result.job.customerId,driverId:result.job.driverId});return res.json({job:safeMobilityJob(result.job,req.user.id)});
  });
  app.post('/api/driver-jobs/:id/verify-delivery',requireAuth,async(req,res)=>{
    if(req.user.accountType!=='driver')return res.status(403).json({error:'Driver account required.'});
    if(req.body?.cashReceived !== true)return res.status(400).json({error:'Confirm that the customer handed over the cash payment before completing delivery.'});
    const cashAmount=Number(req.body?.cashAmount);
    if(!Number.isFinite(cashAmount)||cashAmount<=0||cashAmount>10000000)return res.status(400).json({error:'Enter the cash amount received in LKR.'});
    const snapshot=await readJobs();
    const candidate=snapshot.jobs.find(item=>item.id===req.params.id);
    if(!candidate)return res.status(404).json({error:'Job not found.'});
    if(candidate.driverId!==req.user.id)return res.status(403).json({error:'Only the assigned driver can verify delivery.'});
    let expectedCashAmount=null;
    if(candidate.serviceType==='food_delivery'&&String(candidate.orderReference||'').startsWith('gord-')){
      const orders=await readPersistentState('grocery_orders',groceryOrdersFile,[]);
      const order=orders.find(item=>item.id===candidate.orderReference);
      if(!order)return res.status(404).json({error:'The linked grocery order could not be found.'});
      expectedCashAmount=Number(order.total);
    }else if(Number.isFinite(Number(candidate.cashAmount))&&Number(candidate.cashAmount)>0){
      expectedCashAmount=Number(candidate.cashAmount);
    }
    if(expectedCashAmount!==null&&Number(cashAmount.toFixed(2))!==Number(expectedCashAmount.toFixed(2)))return res.status(400).json({error:`The cash amount must match the agreed fare/order total of LKR ${expectedCashAmount.toLocaleString('en-LK')}.`});
    const isLinkedGroceryOrder = candidate.serviceType === 'food_delivery' && String(candidate.orderReference || '').startsWith('gord-');
    const riderDeliveryFee = Number(candidate.deliveryFee || 0);
    const commissionBaseAmount = ['ride', 'parcel_delivery'].includes(candidate.serviceType)
      ? Math.round(Number(candidate.deliveryFee ?? cashAmount))
      : Math.round(riderDeliveryFee);
    const mobilityCommission = commissionBaseAmount > 0
      ? await calculateCommission({ amount: commissionBaseAmount, serviceType: candidate.serviceType })
      : null;
    let result = null;
    let completedOrder = null;
    const completeJob = state => {
      const job = state.jobs.find(item => item.id === req.params.id);
      if (!job) return { status: 404, error: 'Job not found.' };
      if (job.driverId !== req.user.id) return { status: 403, error: 'Only the assigned driver can verify delivery.' };
      const allowed = job.serviceType === 'ride' ? job.status === 'in_progress' : ['picked_up', 'in_transit'].includes(job.status);
      if (!allowed) return { status: 409, error: 'Pickup must be verified before completing this job.' };
      if (isMobilityPinExpired(job)) return { status: 410, error: 'Delivery PIN expired. Contact ARY support before continuing.' };
      if ((job.deliveryPinAttempts || 0) >= 5) return { status: 429, error: 'Delivery PIN attempts exceeded. Contact ARY support.' };
      if (!pinMatches(req.body?.pin, job.deliveryPinHash)) {
        job.deliveryPinAttempts = (job.deliveryPinAttempts || 0) + 1;
        return { status: 400, error: 'Incorrect delivery PIN.' };
      }
      const split = computeCommissionSplit(cashAmount);
      job.status = job.serviceType === 'ride' ? 'completed' : 'delivered';
      job.completedAt = new Date().toISOString();
      job.deliveryVerifiedAt = job.completedAt;
      job.deliveryPinAttempts = 0;
      job.paymentMethod = job.serviceType === 'food_delivery' ? 'cash_on_delivery' : 'cash';
      job.paymentStatus = 'cash_collected';
      job.cashCollectedAmount = split.gross;
      if (!isLinkedGroceryOrder) {
        job.platformFeeRate = SUPER_ADMIN_COMMISSION_RATE;
        job.platformFee = split.superAdminCommission;
        job.platformFeeDue = split.superAdminCommission;
        job.driverPayout = split.netShare;
        job.driverNetCash = split.netShare;
      }
      job.cashCollectedAt = job.completedAt;
      job.cashCollectedBy = req.user.id;
      if (mobilityCommission) {
        job.commissionRate = mobilityCommission.rate;
        job.platformFeeRate = Number((mobilityCommission.rate / 100).toFixed(4));
        job.commissionCategory = mobilityCommission.category;
        job.commissionCampaign = mobilityCommission.campaign;
        job.commissionPayer = 'driver';
        job.platformFee = mobilityCommission.fee;
        job.platformFeeDue = mobilityCommission.fee;
        job.driverPayout = mobilityCommission.providerNet;
        job.driverNetCash = mobilityCommission.providerNet;
      }
      return { status: 200, job };
    };

    if (isLinkedGroceryOrder) {
      try {
        await mutatePersistentStates([
          {
            collection: 'driver-services', fallbackFile: dataFile, fallbackValue: emptyDriverState,
            mutator: state => {
              state.applications = Array.isArray(state.applications) ? state.applications : [];
              state.jobs = Array.isArray(state.jobs) ? state.jobs : [];
              state.presence = state.presence && typeof state.presence === 'object' ? state.presence : {};
              result = completeJob(state);
              return result;
            }
          },
          {
            collection: 'grocery_orders', fallbackFile: groceryOrdersFile, fallbackValue: [],
            mutator: orders => {
              if (result?.status !== 200) return true;
              const order = orders.find(item => item.id === candidate.orderReference);
              if (!order) {
                const error = new Error('The linked grocery order could not be found.');
                error.status = 404;
                throw error;
              }
              if (order.status !== 'ready_for_pickup') {
                const error = new Error('The linked grocery order is no longer ready for delivery.');
                error.status = 409;
                throw error;
              }
              const expected = Number(order.total);
              if (!Number.isFinite(expected) || Number(cashAmount.toFixed(2)) !== Number(expected.toFixed(2))) {
                const error = new Error('Cash amount must match the current grocery order total.');
                error.status = 409;
                throw error;
              }
              const now = result.job.completedAt;
              const orderSubtotal = Number.isFinite(Number(order.subtotal)) && Number(order.subtotal) > 0
                ? Number(order.subtotal)
                : Math.max(0, Number(order.total || 0) - Number(order.deliveryFee || 0));
              const orderSplit = computeCommissionSplit(orderSubtotal);
              order.status = 'delivered';
              order.deliveryStatus = 'delivered';
              order.paymentMethod = 'cash_on_delivery';
              order.paymentStatus = 'cash_collected';
              order.cashCollectionStatus = 'collected';
              order.cashCollectedAmount = cashAmount;
              const hasPresetCommission = Number.isFinite(Number(order.platformFee)) && Number(order.platformFee) > 0;
              const fee = hasPresetCommission ? Number(order.platformFee) : orderSplit.superAdminCommission;
              order.platformFeeRate = hasPresetCommission && Number(order.commissionRate) > 0 ? Number((Number(order.commissionRate) / 100).toFixed(4)) : SUPER_ADMIN_COMMISSION_RATE;
              order.platformFee = fee;
              order.platformFeeDue = fee;
              order.providerPayout = Math.max(0, orderSubtotal - fee);
              order.providerNetCash = order.providerPayout;
              order.cashCollectedAt = now;
              order.cashCollectedBy = req.user.id;
              order.updatedAt = now;
              order.statusHistory = Array.isArray(order.statusHistory) ? order.statusHistory : [];
              order.statusHistory.push({ status: 'delivered', deliveryStatus: 'delivered', paymentStatus: 'cash_collected', at: now, by: req.user.id });
              completedOrder = order;
              return true;
            }
          }
        ]);
      } catch (error) {
        if ([404, 409].includes(error.status)) return res.status(error.status).json({ error: error.message });
        throw error;
      }
    } else {
      result = await mutateJobs(state => completeJob(state));
    }
    if (result?.error) return res.status(result.status).json({ error: result.error });
    if (isLinkedGroceryOrder && completedOrder) {
      broadcastEvent?.('grocery:order_updated', { orderId: completedOrder.id, providerId: completedOrder.providerId, customerId: completedOrder.customerId, status: completedOrder.status, deliveryStatus: completedOrder.deliveryStatus });
    } else {
      await updateGroceryDeliveryStatus(result.job, 'delivered', broadcastEvent);
    }
    clearMatch(result.job.id);
    upsertDriverTelemetry(req.user.id, { activeJobId: null });
    syncMobilityRideToPostgres(result.job).catch(() => {});
    emitToRide(result.job.id, 'ride:status_updated', { job: safeMobilityJob(result.job) });
    broadcastEvent?.('driver:job_updated', { job: safeMobilityJob(result.job), customerId: result.job.customerId, driverId: result.job.driverId });
    return res.json({ job: safeMobilityJob(result.job, req.user.id), message: 'Cash received and delivery completion recorded.' });
  });

  // Admin-only unified cash collection ledger across service bookings, grocery orders and driver jobs,
  // including per-provider & per-driver service-wise ARY Super Admin commission receivables.
  app.get('/api/admin/cash-payments',requireAdmin,async(_req,res)=>{
    try{
      const settlementFile=path.join(baseDataDir,'commission-settlements.json');
      const [bookings,users,driverState,groceryOrders,settlementState,policy]=await Promise.all([
        getBookings(),
        getUsers(),
        readJobs(),
        readPersistentState('grocery_orders',groceryOrdersFile,[]),
        readPersistentState('ary_commission_settlements',settlementFile,{requests:[]}),
        getCommissionPolicy()
      ]);
      const usersById=new Map((users||[]).map(user=>[user.id,user]));
      const userNames=new Map((users||[]).map(user=>[user.id,user.fullName||user.name||'Platform user']));
      const rateByCategory=new Map((policy?.rates||[]).map(item=>[item.category,Number(item.activeRate)]));
      const getEffectiveRate=({categorySlug='',serviceType='',source='',storedRate=0})=>{
        const explicitRate=Number(storedRate);
        if(Number.isFinite(explicitRate)&&explicitRate>0)return explicitRate;
        const resolvedCat=resolveCommissionCategory({categorySlug,serviceType,source});
        const policyRate=rateByCategory.get(resolvedCat);
        if(Number.isFinite(policyRate)&&policyRate>0)return policyRate;
        return COMMISSION_RATES[resolvedCat]?.launchRate??10;
      };
      const buildCommissionFields=(amountValue,storedFee,storedRate,meta={})=>{
        const ratePercent=getEffectiveRate({...meta,storedRate});
        if(!Number.isFinite(amountValue)||amountValue<=0){
          return {amount:null,superAdminCommission:null,partnerNetAmount:null,commissionRatePercent:ratePercent};
        }
        const feeNum=Number(storedFee);
        const commission=Number.isFinite(feeNum)&&feeNum>0?feeNum:Math.round(amountValue*ratePercent/100);
        const partnerNetAmount=Math.max(0,Number((amountValue-commission).toFixed(2)));
        return {amount:amountValue,superAdminCommission:commission,partnerNetAmount,commissionRatePercent:ratePercent};
      };

      const records=[];
      for(const booking of bookings||[]){
        const amount=Number(booking.baseAmount);
        const cancelled=['cancelled','rejected','refunded'].includes(booking.status);
        const categorySlug=booking.categorySlug||booking.category||'';
        const serviceLabel=booking.serviceName||booking.categoryName||'Service booking';
        const commissionMeta=buildCommissionFields(amount,booking.platformFeeDue??booking.platformFee,booking.commissionRate,{
          categorySlug,serviceType:serviceLabel,source:'service_booking'
        });
        records.push({
          id:booking.id,reference:booking.id,source:'service_booking',serviceType:serviceLabel,
          customerName:booking.customerName||'Customer',collectorName:userNames.get(booking.cashCollectedBy)||null,
          partnerId:booking.providerId||null,partnerType:'provider',
          providerName:booking.providerName||userNames.get(booking.providerId)||'Provider',
          ...commissionMeta,currency:'LKR',
          commissionRate:commissionMeta.commissionRatePercent,
          commissionDue:Number(booking.platformFeeDue??booking.platformFee??commissionMeta.superAdminCommission??0),
          commissionCategory:booking.commissionCategory||resolveCommissionCategory({categorySlug,serviceType:serviceLabel,source:'service_booking'}),
          commissionPayer:'provider',
          paymentMethod:'cash',paymentStatus:booking.paymentStatus||(amount>0?'pending_cash':'pending_quote'),
          status:booking.status||'unknown',createdAt:booking.createdAt||booking.bookingDate||null,
          collectedAt:booking.cashCollectedAt||null,collectorRole:booking.cashCollectedByRole||null
        });
        if(cancelled&&records[records.length-1].paymentStatus!=='cash_collected'){records[records.length-1].paymentStatus='not_due';records[records.length-1].superAdminCommission=0;records[records.length-1].partnerNetAmount=0;records[records.length-1].commissionDue=0;}
      }
      for(const order of groceryOrders||[]){
        const cancelled=order.status==='cancelled';
        const orderAmount=Number(order.subtotal??order.total);
        const commissionMeta=buildCommissionFields(orderAmount,order.platformFeeDue??order.platformFee,order.commissionRate,{
          categorySlug:'grocery-products',serviceType:'Grocery order',source:'grocery'
        });
        records.push({
          id:order.id,reference:order.id,source:'grocery_order',serviceType:'Grocery order',
          customerName:order.customerName||'Customer',collectorName:userNames.get(order.cashCollectedBy)||null,
          partnerId:order.providerId||null,partnerType:'provider',
          providerName:order.providerName||userNames.get(order.providerId)||'Grocery provider',
          ...commissionMeta,currency:order.currency||'LKR',
          commissionRate:commissionMeta.commissionRatePercent,
          commissionDue:Number(order.platformFeeDue??order.platformFee??commissionMeta.superAdminCommission??0),
          commissionCategory:order.commissionCategory||'grocery',commissionPayer:'provider',
          paymentMethod:'cash_on_delivery',paymentStatus:order.paymentStatus||'unpaid',status:order.status||'unknown',
          createdAt:order.createdAt||null,collectedAt:order.cashCollectedAt||null,collectorRole:order.cashCollectedBy?'provider_or_driver':null
        });
        if(cancelled&&records[records.length-1].paymentStatus!=='cash_collected'){records[records.length-1].paymentStatus='not_due';records[records.length-1].superAdminCommission=0;records[records.length-1].partnerNetAmount=0;records[records.length-1].commissionDue=0;}
      }
      for(const job of driverState.jobs||[]){
        const isLinkedOrder=String(job.orderReference||'').startsWith('gord-');
        if(isLinkedOrder&&!(Number(job.deliveryFee)>0))continue;
        const cancelled=['cancelled','failed_attempt','returned'].includes(job.status);
        const amount=isLinkedOrder
          ? Number(job.deliveryFee)
          : (job.serviceType==='parcel_delivery'&&Number(job.deliveryFee)>0
              ? Number(job.deliveryFee)
              : Number(job.cashCollectedAmount??job.cashAmount??job.estimatedFareLkr));
        const serviceLabel=job.serviceType==='ride'?'Passenger ride':job.serviceType==='parcel_delivery'?'Parcel delivery':'Food delivery';
        const commissionMeta=buildCommissionFields(amount,job.platformFeeDue??job.platformFee,job.commissionRate,{
          serviceType:job.serviceType||'ride',source:'driver_job'
        });
        const driverDisplayName=job.driverName||userNames.get(job.driverId)||'Unassigned driver';
        records.push({
          id:job.id,reference:job.id,source:'driver_job',serviceType:serviceLabel,
          customerName:job.customerName||'Customer',collectorName:job.driverName||userNames.get(job.cashCollectedBy)||userNames.get(job.driverId)||null,
          partnerId:job.driverId||null,partnerType:'driver',
          providerName:driverDisplayName,...commissionMeta,currency:'LKR',
          commissionRate:commissionMeta.commissionRatePercent,
          commissionDue:Number(job.platformFeeDue??job.platformFee??commissionMeta.superAdminCommission??0),
          commissionCategory:job.commissionCategory||resolveCommissionCategory({serviceType:job.serviceType||'ride',source:'driver_job'}),
          commissionPayer:job.commissionPayer||'driver',
          paymentMethod:job.paymentMethod||'cash',paymentStatus:job.paymentStatus||'pending_cash',status:job.status||'unknown',
          createdAt:job.createdAt||null,collectedAt:job.cashCollectedAt||null,collectorRole:'driver'
        });
        if(cancelled&&records[records.length-1].paymentStatus!=='cash_collected'){records[records.length-1].paymentStatus='not_due';records[records.length-1].superAdminCommission=0;records[records.length-1].partnerNetAmount=0;records[records.length-1].commissionDue=0;}
      }

      // Group receivables by each provider & driver + breakdown by each service they operate
      const settlementRequests=Array.isArray(settlementState?.requests)?settlementState.requests:[];
      const partnerMap=new Map();
      const ensurePartnerEntry=(partnerId,partnerType,fallbackName='')=>{
        const key=`${partnerType}:${partnerId}`;
        if(partnerMap.has(key))return partnerMap.get(key);
        const u=usersById.get(partnerId);
        const driverTypes=Array.isArray(u?.driverServices)&&u.driverServices.length
          ? u.driverServices.map(t=>t==='ride'?'Passenger Ride':t==='parcel_delivery'?'Parcel Delivery':'Food Delivery').join(', ')
          : '';
        const primaryServiceLabel=partnerType==='driver'
          ?(driverTypes||'Mobility Driver')
          :(u?.categoryName||u?.category||'Service Provider');
        const defaultCat=partnerType==='driver'
          ?resolveCommissionCategory({serviceType:(u?.driverServices?.[0]||'ride'),source:'driver_job'})
          :resolveCommissionCategory({categorySlug:(u?.category||''),source:'service_booking'});
        const defaultRate=getEffectiveRate({categorySlug:u?.category||'',serviceType:u?.driverServices?.[0]||''});
        const entry={
          partnerId,
          partnerName:u?.fullName||fallbackName||'Partner',
          partnerType,
          partnerPhone:u?.phone||'',
          partnerLocation:u?.location||'',
          status:u?.status||'active',
          primaryServiceLabel,
          defaultCategory:defaultCat,
          defaultRatePercent:defaultRate,
          grossCollected:0,
          grossPending:0,
          commissionEarnedByAdmin:0,
          upcomingCommission:0,
          remittedPaid:0,
          remittedPendingReview:0,
          outstandingCommissionDue:0,
          remainingToSubmit:0,
          collectedCount:0,
          pendingCount:0,
          _services:new Map()
        };
        partnerMap.set(key,entry);
        return entry;
      };

      // Seed active approved providers and drivers so Admin sees every partner's rate & due amount
      for(const u of users||[]){
        if(u.status!=='active')continue;
        if(u.accountType==='provider'||(Array.isArray(u.roles)&&u.roles.includes('provider')&&u.providerStatus==='active')){
          ensurePartnerEntry(u.id,'provider',u.fullName);
        }
        if(u.accountType==='driver'||(Array.isArray(u.roles)&&u.roles.includes('driver')&&u.driverStatus==='active')){
          ensurePartnerEntry(u.id,'driver',u.fullName);
        }
      }

      for(const item of records){
        if(!item.partnerId)continue;
        if(item.paymentStatus==='not_due')continue;
        const pType=item.partnerType==='driver'?'driver':'provider';
        const partner=ensurePartnerEntry(item.partnerId,pType,item.providerName);
        const svcName=item.serviceType||'Service';
        const svcRate=Number(item.commissionRatePercent||partner.defaultRatePercent||10);
        const svcKey=`${svcName}:${svcRate}`;
        if(!partner._services.has(svcKey)){
          partner._services.set(svcKey,{
            serviceName:svcName,
            category:item.commissionCategory||partner.defaultCategory,
            ratePercent:svcRate,
            collectedCount:0,
            collectedGross:0,
            commissionCollected:0,
            pendingCount:0,
            pendingGross:0,
            commissionPending:0
          });
        }
        const svcRow=partner._services.get(svcKey);
        const gross=Number(item.amount||0);
        const comm=Number(item.superAdminCommission||0);
        if(item.paymentStatus==='cash_collected'){
          partner.grossCollected+=gross;
          partner.commissionEarnedByAdmin+=comm;
          partner.collectedCount+=1;
          svcRow.collectedCount+=1;
          svcRow.collectedGross+=gross;
          svcRow.commissionCollected+=comm;
        }else if(['pending_cash','unpaid'].includes(item.paymentStatus)&&gross>0){
          partner.grossPending+=gross;
          partner.upcomingCommission+=comm;
          partner.pendingCount+=1;
          svcRow.pendingCount+=1;
          svcRow.pendingGross+=gross;
          svcRow.commissionPending+=comm;
        }
      }

      for(const reqItem of settlementRequests){
        if(!reqItem?.partnerId)continue;
        const pType=reqItem.partnerType==='driver'?'driver':'provider';
        const partner=ensurePartnerEntry(reqItem.partnerId,pType,reqItem.partnerName);
        const amt=Number(reqItem.amount||0);
        if(reqItem.status==='paid'){
          partner.remittedPaid+=amt;
        }else if(reqItem.status==='pending'){
          partner.remittedPendingReview+=amt;
        }
      }

      const partnerReceivables=[...partnerMap.values()].map(p=>{
        const serviceBreakdown=[...p._services.values()].sort((a,b)=>(b.commissionCollected+b.commissionPending)-(a.commissionCollected+a.commissionPending));
        const outstandingCommissionDue=Math.max(0,p.commissionEarnedByAdmin-p.remittedPaid);
        const remainingToSubmit=Math.max(0,p.commissionEarnedByAdmin-p.remittedPaid-p.remittedPendingReview);
        const {_services,...rest}=p;
        return {...rest,outstandingCommissionDue,remainingToSubmit,serviceBreakdown};
      }).sort((a,b)=>
        (b.outstandingCommissionDue-a.outstandingCommissionDue)||
        (b.upcomingCommission-a.upcomingCommission)||
        (b.grossCollected-a.grossCollected)||
        String(a.partnerName).localeCompare(String(b.partnerName))
      );

      const visibleRecords=records.filter(item=>item.paymentStatus!=='not_due'&&!['cancelled','rejected','failed_attempt','returned'].includes(item.status));
      visibleRecords.sort((a,b)=>Date.parse(b.createdAt||'')-Date.parse(a.createdAt||''));
      const collected=visibleRecords.filter(item=>item.paymentStatus==='cash_collected');
      const pending=visibleRecords.filter(item=>['pending_cash','unpaid'].includes(item.paymentStatus)&&Number(item.amount)>0);
      const totalCommissionCollected=collected.reduce((sum,item)=>sum+Number(item.superAdminCommission||0),0);
      const totalCommissionRemitted=partnerReceivables.reduce((sum,p)=>sum+Number(p.remittedPaid||0),0);
      const totalCommissionPendingReview=partnerReceivables.reduce((sum,p)=>sum+Number(p.remittedPendingReview||0),0);
      const totalCommissionOutstanding=partnerReceivables.reduce((sum,p)=>sum+Number(p.outstandingCommissionDue||0),0);

      return res.json({
        policy:'cash_only',
        commissionPolicy:policy,
        currency:'LKR',
        commissionRatePercent:10,
        records:visibleRecords,
        partnerReceivables,
        summary:{
          commissionRatePercent:10,
          totalCollected:collected.reduce((sum,item)=>sum+Number(item.amount||0),0),
          totalPending:pending.reduce((sum,item)=>sum+Number(item.amount||0),0),
          superAdminCommissionCollected:totalCommissionCollected,
          superAdminCommissionPending:pending.reduce((sum,item)=>sum+Number(item.superAdminCommission||0),0),
          totalCommissionRemitted,
          totalCommissionPendingReview,
          totalCommissionOutstanding,
          partnerCountDue:partnerReceivables.filter(p=>p.outstandingCommissionDue>0).length,
          partnerNetCollected:collected.reduce((sum,item)=>sum+Number(item.partnerNetAmount||0),0),
          collectedCount:collected.length,pendingCount:pending.length,
          totalRecords:visibleRecords.length,
          totalCommissionDue:totalCommissionOutstanding
        }
      });
    }catch(error){
      console.error('Admin cash payment report error:',error);
      return res.status(500).json({error:'Could not load cash collection records.'});
    }
  });

  // Admin-only reliability summaries aggregate completed jobs and pre-pickup driver releases.
  app.get('/api/admin/driver-reliability',requireAdmin,async(_req,res)=>{
    const d=await readJobs();
    const drivers=[...new Map(d.applications.filter(a=>a.userId).map(a=>[a.userId,{driverId:a.userId,driverName:a.driverName||'Driver'}])).values()];
    const summaries=drivers.map(driver=>({...driver,...summarizeDriverReliability(d.jobs,driver.driverId)}));
    return res.json({drivers:summaries});
  });
  // Admin-only operational view: expose dispatch health without account/KYC/payment data.
  app.get('/api/admin/driver-dispatch',requireAdmin,async(_req,res)=>{
    const d=await readJobs();
    return res.json(buildAdminDispatchSnapshot(d.jobs,d.applications,d.presence));
  });
  // A driver may release only before pickup. The request returns to the shared dispatch pool,
  // preserving the customer request and recording the releasing driver's reliability history.
  app.patch('/api/driver-jobs/:id/cancel',requireAuth,async(req,res)=>{
    if(req.user.accountType!=='driver')return res.status(403).json({error:'Driver account required.'});
    const reason=String(req.body?.reason||'').trim().slice(0,240);
    const result=await mutateJobs(d=>{
      const job=d.jobs.find(item=>item.id===req.params.id);
      if(!job)return {status:404,error:'Job not found.'};
      if(job.driverId!==req.user.id)return {status:403,error:'Only the assigned driver can release this job.'};
      if(!['assigned','accepted','arrived','arrived_pickup'].includes(job.status))return {status:409,error:'A driver can cancel or release a trip only before pickup.'};
      const releasedAt=new Date().toISOString();
      job.driverReleaseHistory=Array.isArray(job.driverReleaseHistory)?job.driverReleaseHistory:[];
      job.driverReleaseHistory.push({driverId:req.user.id,driverName:req.user.fullName||job.driverName||'Driver',at:releasedAt,reason:reason||'Driver released before pickup'});
      job.driverReleaseCount=job.driverReleaseHistory.length;
      job.lastDriverReleaseAt=releasedAt;
      job.lastDriverReleaseReason=reason||'Driver released before pickup';
      job.status='requested';job.requeuedAt=releasedAt;job.updatedAt=releasedAt;job.driverId=null;job.driverName=null;
      delete job.acceptedAt;
      return {status:200,job,previousDriverId:req.user.id};
    });
    if(result.error)return res.status(result.status).json({error:result.error});
    await updateGroceryDeliveryStatus(result.job,'driver_requested',broadcastEvent);
    upsertDriverTelemetry(req.user.id,{activeJobId:null});
    syncMobilityRideToPostgres(result.job).catch(()=>{});
    emitToUser(result.job.customerId,'ride:status_updated',{job:safeMobilityJob(result.job)});
    emitToRide(result.job.id,'ride:status_updated',{job:safeMobilityJob(result.job)});
    if(result.job.serviceType==='ride'){
      const dAfter=await readJobs();
      const activeIds=new Set((dAfter.jobs||[]).filter(j=>j.driverId&&!['completed','delivered','cancelled','failed_attempt','returned'].includes(j.status)).map(j=>j.driverId));
      const approvedIds=new Set((dAfter.applications||[]).filter(a=>a.driverType==='ride'&&a.status==='approved').map(a=>a.userId));
      const candidates=[...approvedIds].filter(drvId=>drvId!==result.previousDriverId&&!activeIds.has(drvId)&&isDriverPresenceFresh(dAfter.presence?.[drvId]));
      if(candidates.length>0)startSequentialMatching(result.job,candidates,safeMobilityJob(result.job));
    }
    broadcastEvent?.('driver:job_requeued',{job:safeMobilityJob(result.job),customerId:result.job.customerId,previousDriverId:result.previousDriverId});
    broadcastEvent?.('driver:job_updated',{job:safeMobilityJob(result.job),customerId:result.job.customerId,driverId:null});
    return res.json({job:safeMobilityJob(result.job,req.user.id),requeued:true,previousDriverId:result.previousDriverId});
  });
}
