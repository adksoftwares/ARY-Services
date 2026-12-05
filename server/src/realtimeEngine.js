import { Server as SocketIOServer } from 'socket.io';
import { calculateDistanceKm } from './geoService.js';
import { cleanSriLankaCoordinates, isDriverPresenceFresh } from './mobilityDispatch.js';
import { findLiveUserForToken } from './sessionIdentity.js';
import { syncDriverLocationToPostgres } from './storage.js';

const OFFER_WINDOW_MS = 15000;
const liveDrivers = new Map();
const matchStates = new Map();
let ioInstance = null;

function rideEtaFromKm(distanceKm, bufferMin = 1) {
  if (!Number.isFinite(Number(distanceKm))) return Math.max(2, bufferMin + 2);
  return Math.max(2, Math.round((Number(distanceKm) / 26) * 60) + bufferMin);
}

export function upsertDriverTelemetry(driverId, patch = {}) {
  if (!driverId) return null;
  const previous = liveDrivers.get(driverId) || {
    driverId,
    online: false,
    lat: null,
    lng: null,
    heading: 0,
    speedKmh: 0,
    accuracyM: null,
    vehicleType: 'tuk',
    services: ['ride'],
    activeJobId: null,
    updatedAt: new Date().toISOString()
  };

  const validCoords = cleanSriLankaCoordinates(patch.lat, patch.lng);
  const next = {
    ...previous,
    online: typeof patch.online === 'boolean' ? patch.online : previous.online,
    lat: validCoords ? validCoords.lat : previous.lat,
    lng: validCoords ? validCoords.lng : previous.lng,
    heading: Number.isFinite(Number(patch.heading)) ? Number(patch.heading) : previous.heading,
    speedKmh: Number.isFinite(Number(patch.speedKmh)) ? Math.max(0, Number(patch.speedKmh)) : previous.speedKmh,
    accuracyM: Number.isFinite(Number(patch.accuracyM)) ? Math.max(0, Number(patch.accuracyM)) : previous.accuracyM,
    vehicleType: ['bike', 'tuk', 'mini', 'car', 'van'].includes(patch.vehicleType) ? patch.vehicleType : previous.vehicleType,
    services: Array.isArray(patch.services) ? patch.services : previous.services,
    activeJobId: patch.activeJobId !== undefined ? patch.activeJobId : previous.activeJobId,
    updatedAt: patch.updatedAt || new Date().toISOString()
  };

  liveDrivers.set(driverId, next);
  syncDriverLocationToPostgres(next).catch(() => {});
  return next;
}

export function getLiveDriverLocation(driverId, fallbackPresence = null) {
  const mem = liveDrivers.get(driverId);
  if (mem && isDriverPresenceFresh(mem)) {
    return {
      lat: mem.lat,
      lng: mem.lng,
      heading: mem.heading || 0,
      speedKmh: mem.speedKmh || 0,
      vehicleType: mem.vehicleType || 'tuk',
      updatedAt: mem.updatedAt
    };
  }
  if (fallbackPresence && isDriverPresenceFresh(fallbackPresence)) {
    return {
      lat: Number(fallbackPresence.lat),
      lng: Number(fallbackPresence.lng),
      heading: Number(fallbackPresence.heading || 0),
      speedKmh: Number(fallbackPresence.speedKmh || 0),
      vehicleType: fallbackPresence.vehicleType || 'tuk',
      updatedAt: fallbackPresence.updatedAt
    };
  }
  return null;
}

export function getNearbyDriversSnapshot(center = null, persistedPresence = {}, activeDriverIds = new Set(), driverServicesByDriver = new Map()) {
  const seen = new Set();
  const vehicleCycle = ['tuk', 'bike', 'mini', 'car'];
  const list = [];
  let idx = 0;

  const inspectEntry = (driverId, record) => {
    if (!driverId || seen.has(driverId) || !record || !isDriverPresenceFresh(record)) return;
    seen.add(driverId);
    if (activeDriverIds.has(driverId) || record.activeJobId) return;
    const distanceKm = center ? calculateDistanceKm(center.lat, center.lng, record.lat, record.lng) : null;
    if (distanceKm !== null && distanceKm > 25) return;
    const svcList = driverServicesByDriver instanceof Map
      ? driverServicesByDriver.get(driverId)
      : driverServicesByDriver?.[driverId];
    list.push({
      key: `drv-${idx + 1}`,
      lat: Number(Number(record.lat).toFixed(4)),
      lng: Number(Number(record.lng).toFixed(4)),
      heading: Number(record.heading || 0),
      vehicleType: record.vehicleType || vehicleCycle[idx % vehicleCycle.length],
      services: svcList || record.services || ['ride'],
      distanceKm,
      etaMinutes: rideEtaFromKm(distanceKm ?? 1.2, 1)
    });
    idx += 1;
  };

  for (const [driverId, record] of liveDrivers.entries()) {
    inspectEntry(driverId, record);
  }
  for (const [driverId, record] of Object.entries(persistedPresence || {})) {
    inspectEntry(driverId, record);
  }

  list.sort((a, b) => (a.distanceKm ?? 99) - (b.distanceKm ?? 99));
  return list.slice(0, 30);
}

export function emitToUser(userId, event, data) {
  if (!ioInstance || !userId) return;
  ioInstance.to(`user:${userId}`).emit(event, data);
}

export function emitToRole(role, event, data) {
  if (!ioInstance || !role) return;
  ioInstance.to(`role:${role}`).emit(event, data);
}

export function emitToRide(jobId, event, data) {
  if (!ioInstance || !jobId) return;
  ioInstance.to(`ride:${jobId}`).emit(event, data);
}

function advanceOfferQueue(jobId) {
  const state = matchStates.get(jobId);
  if (!state) return;

  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }

  if (state.currentOffer) {
    emitToUser(state.currentOffer.driverId, 'offer:expired', { jobId });
    state.currentOffer = null;
  }

  const nextDriverId = state.candidateQueue.find(id => !state.attempted.has(id));
  if (!nextDriverId) {
    emitToUser(state.customerId, 'matching:progress', {
      jobId,
      stage: 'broadcast_pool',
      attemptedCount: state.attempted.size
    });
    matchStates.delete(jobId);
    return;
  }

  state.attempted.add(nextDriverId);
  const expiresAt = Date.now() + OFFER_WINDOW_MS;
  const offer = {
    jobId,
    driverId: nextDriverId,
    offeredAt: new Date().toISOString(),
    expiresAt,
    windowSeconds: Math.round(OFFER_WINDOW_MS / 1000),
    job: state.jobSnapshot
  };
  state.currentOffer = offer;

  emitToUser(nextDriverId, 'offer:new', offer);
  emitToUser(state.customerId, 'matching:progress', {
    jobId,
    stage: 'offering_driver',
    attempt: state.attempted.size,
    totalCandidates: state.candidateQueue.length,
    expiresAt
  });

  state.timer = setTimeout(() => {
    advanceOfferQueue(jobId);
  }, OFFER_WINDOW_MS);
}

export function startSequentialMatching(job, candidateDriverIds = [], jobSnapshot = null) {
  clearMatch(job?.id);
  if (!job?.id || !Array.isArray(candidateDriverIds) || candidateDriverIds.length === 0) {
    return null;
  }
  const uniqueCandidates = [...new Set(candidateDriverIds.filter(Boolean))];
  if (!uniqueCandidates.length) return null;

  matchStates.set(job.id, {
    jobId: job.id,
    customerId: job.customerId,
    candidateQueue: uniqueCandidates,
    attempted: new Set(),
    currentOffer: null,
    jobSnapshot: jobSnapshot || job,
    timer: null
  });

  advanceOfferQueue(job.id);
  return matchStates.get(job.id)?.currentOffer || null;
}

export function declineOffer(jobId, driverId) {
  const state = matchStates.get(jobId);
  if (!state || !state.currentOffer || state.currentOffer.driverId !== driverId) {
    return false;
  }
  advanceOfferQueue(jobId);
  return true;
}

export function clearMatch(jobId) {
  if (!jobId) return;
  const state = matchStates.get(jobId);
  if (!state) return;
  if (state.timer) clearTimeout(state.timer);
  if (state.currentOffer) {
    emitToUser(state.currentOffer.driverId, 'offer:cleared', { jobId });
  }
  matchStates.delete(jobId);
}

export function getPendingOfferForDriver(driverId) {
  if (!driverId) return null;
  const now = Date.now();
  for (const state of matchStates.values()) {
    if (state.currentOffer && state.currentOffer.driverId === driverId && state.currentOffer.expiresAt > now) {
      return state.currentOffer;
    }
  }
  return null;
}

export function initRealtimeSocket(httpServer, {
  verifyToken,
  getUsers,
  isAllowedOrigin,
  readJobsSnapshot
}) {
  if (ioInstance) return ioInstance;

  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        if (isAllowedOrigin(origin)) return callback(null, true);
        return callback(new Error('Origin is not allowed by CORS.'));
      },
      credentials: true
    },
    transports: ['websocket', 'polling']
  });

  io.use(async (socket, next) => {
    try {
      const authToken = socket.handshake.auth?.token ||
        (typeof socket.handshake.headers?.authorization === 'string' && socket.handshake.headers.authorization.startsWith('Bearer ')
          ? socket.handshake.headers.authorization.slice(7)
          : '');
      if (!authToken) return next(new Error('Authentication required.'));
      const decoded = verifyToken(authToken);
      if (!decoded) return next(new Error('Invalid session token.'));
      const users = await getUsers();
      const liveUser = findLiveUserForToken(users, decoded);
      if (!liveUser || liveUser.status === 'rejected' || liveUser.status === 'suspended') {
        return next(new Error('Account access denied.'));
      }
      socket.data.user = {
        id: liveUser.id,
        fullName: liveUser.fullName,
        accountType: decoded.accountType || liveUser.accountType
      };
      next();
    } catch (err) {
      next(err);
    }
  });

  io.on('connection', socket => {
    const user = socket.data.user;
    socket.join(`user:${user.id}`);
    socket.join(`role:${user.accountType}`);

    if (user.accountType === 'driver') {
      const pendingOffer = getPendingOfferForDriver(user.id);
      if (pendingOffer) {
        socket.emit('offer:new', pendingOffer);
      }
    }

    socket.on('ride:subscribe', async ({ jobId } = {}) => {
      if (!jobId) return;
      try {
        const snapshot = await readJobsSnapshot();
        const job = (snapshot.jobs || []).find(item => item.id === jobId);
        if (!job) return;
        if (job.customerId === user.id || job.driverId === user.id || user.accountType === 'admin') {
          socket.join(`ride:${jobId}`);
        }
      } catch {
        // Ignore transient lookup failure
      }
    });

    socket.on('driver:gps', async (payload = {}) => {
      if (user.accountType !== 'driver') return;
      const valid = cleanSriLankaCoordinates(payload.lat, payload.lng);
      if (!valid) return;

      let activeJob = null;
      let driverServices = ['ride'];
      try {
        const snapshot = await readJobsSnapshot();
        driverServices = (snapshot.applications || [])
          .filter(a => a.userId === user.id && a.status === 'approved')
          .map(a => a.driverType);
        activeJob = (snapshot.jobs || []).find(
          j => j.driverId === user.id && !['completed', 'delivered', 'cancelled', 'failed_attempt', 'returned'].includes(j.status)
        );
      } catch {}

      const telemetry = upsertDriverTelemetry(user.id, {
        online: payload.online !== false,
        lat: valid.lat,
        lng: valid.lng,
        heading: payload.heading,
        speedKmh: payload.speedKmh,
        accuracyM: payload.accuracyM,
        vehicleType: payload.vehicleType,
        services: driverServices,
        activeJobId: activeJob?.id || null
      });

      if (activeJob) {
        const targetLat = ['in_progress', 'in_transit', 'picked_up'].includes(activeJob.status)
          ? activeJob.destinationLat
          : activeJob.pickupLat;
        const targetLng = ['in_progress', 'in_transit', 'picked_up'].includes(activeJob.status)
          ? activeJob.destinationLng
          : activeJob.pickupLng;
        const distanceKm = Number.isFinite(Number(targetLat)) && Number.isFinite(Number(targetLng))
          ? calculateDistanceKm(telemetry.lat, telemetry.lng, targetLat, targetLng)
          : null;
        const locationPayload = {
          jobId: activeJob.id,
          driverLocation: {
            lat: telemetry.lat,
            lng: telemetry.lng,
            heading: telemetry.heading,
            speedKmh: telemetry.speedKmh,
            vehicleType: telemetry.vehicleType,
            updatedAt: telemetry.updatedAt
          },
          driverDistanceKm: distanceKm,
          driverEtaMinutes: distanceKm !== null ? rideEtaFromKm(distanceKm, 0) : null
        };
        emitToUser(activeJob.customerId, 'driver:location_updated', locationPayload);
        emitToRide(activeJob.id, 'driver:location_updated', locationPayload);
      }
    });

    socket.on('offer:decline', ({ jobId } = {}) => {
      if (user.accountType !== 'driver' || !jobId) return;
      declineOffer(jobId, user.id);
    });
  });

  ioInstance = io;
  return io;
}
