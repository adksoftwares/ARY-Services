import React, { Suspense, lazy, useCallback, useEffect, useState, useMemo, useRef } from 'react';
import {
  Bike,
  PackageCheck,
  Package,
  RefreshCw,
  CheckCircle2,
  MapPin,
  ArrowUpRight,
  AlertTriangle,
  ShieldCheck,
  Navigation,
  Compass,
  Phone,
  Power,
  KeyRound,
  Clock,
  ExternalLink,
  ChevronRight,
  Radio,
  UserRound,
  LogOut,
  Headphones,
  Search,
  Volume2,
  X
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { API_BASE } from '../../config';
import { getFriendlyErrorMessage } from '../../utils/errorMessage';
import { subscribeToAppEvents } from '../../utils/events';
import { subscribeRealtimeEvents, emitDriverTelemetry, declineOfferViaSocket } from '../../utils/realtimeSocket';
import { getGpsFreshness } from '../../utils/location';
import { StatusPill, Skeleton } from '../../design-system';

// Subcomponents
import DriverPinKeypadModal from './DriverPinKeypadModal';
import DriverReleaseModal from './DriverReleaseModal';
import DriverEarningsSummary from './DriverEarningsSummary';
import DriverGpsPermissionModal from './DriverGpsPermissionModal';

const DriverDispatchMap = lazy(() => import('./DriverDispatchMap'));

function playDispatchChime() {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate([240, 110, 240]);
    }
    const AudioCtx = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = [880, 1174.66];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, ctx.currentTime + idx * 0.16);
      gain.gain.setValueAtTime(0.08, ctx.currentTime + idx * 0.16);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + idx * 0.16 + 0.15);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + idx * 0.16);
      osc.stop(ctx.currentTime + idx * 0.16 + 0.16);
    });
  } catch {
    // Ignore autoplay restrictions cleanly
  }
}

const DRIVER_OPTIONS = [
  { value: 'ride', label: 'Passenger Rides', description: 'City trips, Tuk-Tuk rides & airport transfers', icon: Bike },
  { value: 'food_delivery', label: 'Shop & Grocery Delivery', description: 'Fresh market produce, shop orders & meal deliveries', icon: PackageCheck },
  { value: 'parcel_delivery', label: 'Express Parcel Courier', description: 'Secure parcel transit with 2-point PIN handoffs', icon: Package }
];

export default function DriverWorkspace({ onNotice, activeTab = 'cockpit', onSelectTab }) {
  const { currentUser, logout } = useAuth();
  const [jobs, setJobs] = useState([]);
  const [selectedServices, setSelectedServices] = useState(
    Array.isArray(currentUser?.driverServices) && currentUser.driverServices.length
      ? currentUser.driverServices.filter(value => DRIVER_OPTIONS.some(option => option.value === value))
      : ['ride', 'food_delivery']
  );
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [presence, setPresence] = useState({ online: false });
  const [presenceBusy, setPresenceBusy] = useState(false);
  const [jobActionBusy, setJobActionBusy] = useState(false);
  const [busyJobId, setBusyJobId] = useState(null);
  const [jobFilter, setJobFilter] = useState('all');
  const [jobSearch, setJobSearch] = useState('');
  const [incomingOfferJob, setIncomingOfferJob] = useState(null);
  const [activeOffer, setActiveOffer] = useState(null);
  const [offerRemainingMs, setOfferRemainingMs] = useState(0);
  const refreshRequestRef = useRef(0);
  const seenJobIdsRef = useRef(new Set());
  const lastGpsPushRef = useRef(0);
  const lastRestPresencePushRef = useRef(0);
  const lastCoordsRef = useRef(null);

  // Modals state
  const [gpsModalOpen, setGpsModalOpen] = useState(false);
  const [pinModal, setPinModal] = useState({
    isOpen: false,
    jobId: null,
    endpoint: '',
    title: '',
    subtitle: '',
    error: '',
    isVerifying: false,
    expectedCashAmount: null
  });
  const [releaseModal, setReleaseModal] = useState({
    isOpen: false,
    jobId: null,
    isReleasing: false
  });

  // Screen WakeLock for active trips
  useEffect(() => {
    let wakeLock = null;
    const activeTrip = jobs.find(j => ['assigned', 'accepted', 'arrived', 'arrived_pickup', 'picked_up', 'in_progress', 'in_transit'].includes(j.status));
    async function requestWakeLock() {
      if (typeof navigator !== 'undefined' && 'wakeLock' in navigator && activeTrip) {
        try {
          wakeLock = await navigator.wakeLock.request('screen');
        } catch {}
      }
    }
    requestWakeLock();
    return () => {
      if (wakeLock) wakeLock.release().catch(() => {});
    };
  }, [jobs]);

  const refresh = useCallback(async () => {
    const requestId = ++refreshRequestRef.current;
    if (!currentUser?.token) {
      setJobs([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const response = await fetch(`${API_BASE}/driver-jobs`, {
        headers: { Authorization: `Bearer ${currentUser.token}` }
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not load driver jobs.');
      if (requestId !== refreshRequestRef.current) return;
      setJobs(Array.isArray(data.jobs) ? data.jobs.filter(job => job && job.id) : []);
      if (data.presence && typeof data.presence === 'object' && !Array.isArray(data.presence)) {
        setPresence(prev => ({ ...prev, ...data.presence, online: data.presence.online === true }));
      }
      if (data.activeOffer && data.activeOffer.expiresAt > Date.now()) {
        setActiveOffer(data.activeOffer);
      } else {
        setActiveOffer(null);
      }
    } catch (err) {
      if (requestId === refreshRequestRef.current) {
        setError(getFriendlyErrorMessage(err, 'Could not load driver jobs.'));
      }
    } finally {
      if (requestId === refreshRequestRef.current) setLoading(false);
    }
  }, [currentUser?.token]);

  useEffect(() => {
    refresh();
    return () => { refreshRequestRef.current += 1; };
  }, [refresh]);

  useEffect(() => {
    if (!currentUser?.token) return undefined;
    const handleEvent = () => refresh();
    const unsubSse = subscribeToAppEvents(currentUser.token, {
      'driver:job_created': handleEvent,
      'driver:job_updated': handleEvent,
      'driver:job_requeued': handleEvent,
      'driver:application_reviewed': handleEvent
    });
    const unsubSocket = subscribeRealtimeEvents(currentUser.token, {
      'offer:new': (offer) => {
        if (!offer?.jobId) return;
        setActiveOffer(offer);
        setIncomingOfferJob(offer.job || null);
        playDispatchChime();
        refresh();
      },
      'offer:expired': (payload) => {
        setActiveOffer(prev => (prev?.jobId === payload?.jobId ? null : prev));
      },
      'offer:cleared': (payload) => {
        setActiveOffer(prev => (prev?.jobId === payload?.jobId ? null : prev));
        setIncomingOfferJob(prev => (prev?.id === payload?.jobId ? null : prev));
      },
      'ride:status_updated': handleEvent
    });
    return () => {
      unsubSse?.();
      unsubSocket?.();
    };
  }, [currentUser?.token, refresh]);

  // Live 15-second SVG countdown timer for targeted dispatch offer
  useEffect(() => {
    if (!activeOffer?.expiresAt) {
      setOfferRemainingMs(0);
      return undefined;
    }
    const tick = () => {
      const remaining = Math.max(0, Number(activeOffer.expiresAt) - Date.now());
      setOfferRemainingMs(remaining);
      if (remaining <= 0) {
        setActiveOffer(null);
      }
    };
    tick();
    const interval = setInterval(tick, 200);
    return () => clearInterval(interval);
  }, [activeOffer]);

  // High-frequency Socket.IO GPS telemetry (every 3s) + REST presence sync (every 30s) while driver is Online
  useEffect(() => {
    if (!currentUser?.token || !presence.online || typeof navigator === 'undefined' || !navigator.geolocation?.watchPosition) {
      return undefined;
    }

    const computeBearing = (from, to) => {
      if (!from || !to) return 0;
      const toRad = d => (d * Math.PI) / 180;
      const dLon = toRad(to.lng - from.lng);
      const lat1 = toRad(from.lat);
      const lat2 = toRad(to.lat);
      const y = Math.sin(dLon) * Math.cos(lat2);
      const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
      const brng = (Math.atan2(y, x) * 180) / Math.PI;
      return (brng + 360) % 360;
    };

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const now = Date.now();
        if (now - lastGpsPushRef.current < 3000) return;
        lastGpsPushRef.current = now;
        const nextCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        const derivedHeading = Number.isFinite(pos.coords.heading) && pos.coords.heading >= 0
          ? pos.coords.heading
          : lastCoordsRef.current
            ? computeBearing(lastCoordsRef.current, nextCoords)
            : 0;
        lastCoordsRef.current = nextCoords;
        const speedKmh = Number.isFinite(pos.coords.speed) && pos.coords.speed >= 0
          ? Number((pos.coords.speed * 3.6).toFixed(1))
          : 0;
        const telemetryPayload = {
          lat: nextCoords.lat,
          lng: nextCoords.lng,
          heading: Number(derivedHeading.toFixed(1)),
          speedKmh,
          accuracyM: pos.coords.accuracy,
          online: true
        };

        setPresence(prev => ({ ...prev, ...telemetryPayload, updatedAt: new Date().toISOString() }));
        emitDriverTelemetry(currentUser.token, telemetryPayload);

        if (now - lastRestPresencePushRef.current >= 25000) {
          lastRestPresencePushRef.current = now;
          fetch(`${API_BASE}/driver-presence`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${currentUser.token}` },
            body: JSON.stringify(telemetryPayload)
          }).catch(() => {});
        }
      },
      () => {},
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
    );

    return () => {
      navigator.geolocation.clearWatch(watchId);
    };
  }, [currentUser?.token, presence.online]);

  async function savePresence(online, coords) {
    const response = await fetch(`${API_BASE}/driver-presence`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${currentUser.token}` },
      body: JSON.stringify({ online, ...(coords || {}) })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not update driver availability.');
    setPresence(data.presence || { online });
    return data.presence;
  }

  function handleToggleOnlineClick() {
    if (presence.online) {
      executeGoOffline();
    } else {
      setGpsModalOpen(true);
    }
  }

  async function executeGoOffline() {
    setPresenceBusy(true);
    setError('');
    try {
      await savePresence(false);
      onNotice?.('You are now Offline. Shift ended.');
    } catch (err) {
      setError(getFriendlyErrorMessage(err, 'Could not go offline.'));
    } finally {
      setPresenceBusy(false);
    }
  }

  async function executeGoOnlineWithGps() {
    setPresenceBusy(true);
    setError('');
    try {
      if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
        throw new Error('Location services are not available on this device.');
      }
      const coords = await new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(
          (pos) => resolve({
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracyM: pos.coords.accuracy
          }),
          (err) => {
            let msg = 'Could not connect GPS location.';
            if (err?.code === 1) msg = 'Location access was denied. Please allow GPS permission in your phone or browser settings.';
            else if (err?.code === 2) msg = 'GPS signal is unavailable. Check your device location settings.';
            else if (err?.code === 3) msg = 'GPS request timed out. Move to an open area and retry.';
            reject(new Error(msg));
          },
          { enableHighAccuracy: true, timeout: 10000 }
        );
      });
      setGpsModalOpen(false);
      await savePresence(true, coords);
      onNotice?.('You are now Online! Receiving nearby dispatches.');
      refresh();
    } catch (err) {
      setError(getFriendlyErrorMessage(err, 'Could not go online.'));
      setGpsModalOpen(true);
    } finally {
      setPresenceBusy(false);
    }
  }

  async function claimJob(jobId) {
    if (!currentUser?.token || jobActionBusy) return;
    setJobActionBusy(true);
    setBusyJobId(jobId);
    setError('');
    try {
      const response = await fetch(`${API_BASE}/driver-jobs/${encodeURIComponent(jobId)}/claim`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${currentUser.token}` }
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Failed to claim dispatch.');
      onNotice?.('Dispatch claimed successfully! Head to pickup location.');
      setActiveOffer(null);
      setIncomingOfferJob(null);
      await refresh();
      onSelectTab?.('cockpit');
    } catch (err) {
      setError(getFriendlyErrorMessage(err, 'Could not claim dispatch.'));
    } finally {
      setJobActionBusy(false);
      setBusyJobId(null);
    }
  }

  async function declineIncomingOffer(jobId) {
    if (!jobId) return;
    setActiveOffer(null);
    setIncomingOfferJob(null);
    if (currentUser?.token) {
      declineOfferViaSocket(currentUser.token, jobId);
      fetch(`${API_BASE}/driver-jobs/${encodeURIComponent(jobId)}/decline`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${currentUser.token}` }
      }).catch(() => {});
    }
    onNotice?.('Offer declined — passed to next nearby driver.');
  }

  async function updateStatus(jobId, status) {
    if (!currentUser?.token || jobActionBusy) return;
    setJobActionBusy(true);
    setBusyJobId(jobId);
    try {
      const response = await fetch(`${API_BASE}/driver-jobs/${encodeURIComponent(jobId)}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${currentUser.token}` },
        body: JSON.stringify({ status })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not update status.');
      onNotice?.(`Status updated: ${status.replaceAll('_', ' ')}`);
      await refresh();
    } catch (err) {
      setError(getFriendlyErrorMessage(err, 'Status update failed.'));
    } finally {
      setJobActionBusy(false);
      setBusyJobId(null);
    }
  }

  async function handleVerifyPin(pin, extra) {
    setPinModal(prev => ({ ...prev, isVerifying: true, error: '' }));
    try {
      const response = await fetch(`${API_BASE}/driver-jobs/${encodeURIComponent(pinModal.jobId)}/${pinModal.endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${currentUser.token}` },
        body: JSON.stringify({ pin, ...(extra || {}) })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Invalid PIN code. Please retry.');
      onNotice?.(data.message || 'PIN verified successfully!');
      setPinModal(prev => ({ ...prev, isOpen: false }));
      await refresh();
    } catch (err) {
      setPinModal(prev => ({ ...prev, error: getFriendlyErrorMessage(err, 'PIN verification failed.') }));
    } finally {
      setPinModal(prev => ({ ...prev, isVerifying: false }));
    }
  }

  async function handleConfirmRelease(reason) {
    setReleaseModal(prev => ({ ...prev, isReleasing: true }));
    try {
      const response = await fetch(`${API_BASE}/driver-jobs/${encodeURIComponent(releaseModal.jobId)}/cancel`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${currentUser.token}` },
        body: JSON.stringify({ reason })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not release job.');
      onNotice?.('Job released back to dispatch pool.');
      setReleaseModal({ isOpen: false, jobId: null, isReleasing: false });
      await refresh();
    } catch (err) {
      const msg = getFriendlyErrorMessage(err, 'Failed to release job.');
      setError(msg);
      setReleaseModal(prev => ({ ...prev, isReleasing: false }));
      throw new Error(msg);
    }
  }

  async function applyServices() {
    if (!currentUser?.token || selectedServices.length === 0) return;
    setSubmitting(true);
    setError('');
    try {
      const response = await fetch(`${API_BASE}/driver-applications`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${currentUser.token}` },
        body: JSON.stringify({ driverTypes: selectedServices })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not submit driver service selection.');
      onNotice?.('Driver service application submitted for Admin review.');
      await refresh();
    } catch (err) {
      setError(getFriendlyErrorMessage(err, 'Failed to update streams.'));
    } finally {
      setSubmitting(false);
    }
  }

  // Active Trip (Assigned, In-Transit, etc.)
  const activeTrip = useMemo(() => {
    return jobs.find(j => ['assigned', 'accepted', 'arrived', 'arrived_pickup', 'picked_up', 'in_progress', 'in_transit'].includes(j.status));
  }, [jobs]);

  // Available Dispatches (Nearby & Claimable)
  const availableJobs = useMemo(() => {
    return jobs.filter(j => (j.status === 'requested' || j.status === 'broadcasted') && !j.driverId);
  }, [jobs]);

  // Trigger PickMe/Uber-style ring alert + offer banner when a brand-new job arrives while Online
  useEffect(() => {
    if (!presence.online || activeTrip) {
      setIncomingOfferJob(null);
    }
    const newJob = availableJobs.find(j => !seenJobIdsRef.current.has(j.id));
    for (const j of availableJobs) seenJobIdsRef.current.add(j.id);
    if (newJob && presence.online && !activeTrip) {
      setIncomingOfferJob(newJob);
      playDispatchChime();
    } else if (incomingOfferJob && !availableJobs.some(j => j.id === incomingOfferJob.id)) {
      setIncomingOfferJob(null);
    }
  }, [availableJobs, presence.online, activeTrip, incomingOfferJob]);

  // Filtered Dispatches
  const filteredAvailableJobs = useMemo(() => {
    return availableJobs.filter(j => {
      const matchesType = jobFilter === 'all' || j.serviceType === jobFilter;
      const q = jobSearch.trim().toLowerCase();
      const matchesSearch = !q || [j.id, j.pickupAddress, j.destinationAddress, j.customerName].some(s => String(s || '').toLowerCase().includes(q));
      return matchesType && matchesSearch;
    });
  }, [availableJobs, jobFilter, jobSearch]);

  // Completed Trips
  const completedJobs = useMemo(() => {
    return jobs.filter(j => ['completed', 'delivered'].includes(j.status));
  }, [jobs]);

  const todayCompletedJobs = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    return completedJobs.filter(j => String(j.completedAt || j.updatedAt || '').startsWith(today));
  }, [completedJobs]);

  const todayEarnings = useMemo(() => {
    return todayCompletedJobs.reduce((sum, j) => {
      const amount = Number(j.cashCollectedAmount ?? j.cashAmount ?? j.estimatedFareLkr ?? j.fare ?? j.baseCharge ?? 0);
      return sum + (Number.isFinite(amount) && amount > 0 ? amount : 0);
    }, 0);
  }, [todayCompletedJobs]);

  const todaySuperAdminCommission = useMemo(() => {
    return todayCompletedJobs.reduce((sum, j) => {
      const gross = Number(j.cashCollectedAmount ?? j.cashAmount ?? j.estimatedFareLkr ?? j.fare ?? j.baseCharge ?? 0);
      const safeGross = Number.isFinite(gross) && gross > 0 ? gross : 0;
      const fee = Number.isFinite(Number(j.platformFee)) ? Number(j.platformFee) : Math.round(safeGross * 0.10);
      return sum + fee;
    }, 0);
  }, [todayCompletedJobs]);

  const todayNetEarnings = Math.max(0, todayEarnings - todaySuperAdminCommission);

  const gpsInfo = getGpsFreshness(presence.updatedAt, presence.accuracyM);

  return (
    <main className="driver-workspace-container">
      {/* Network / Error Notice */}
      {error && (
        <div style={{
          background: '#fef2f2',
          border: '1px solid #fecaca',
          borderRadius: 14,
          padding: '12px 16px',
          marginBottom: 16,
          color: '#b91c1c',
          fontSize: '0.88rem',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12
        }} role="alert">
          <span>{error}</span>
          <button
            type="button"
            onClick={refresh}
            style={{
              background: '#dc2626',
              color: '#ffffff',
              border: 'none',
              borderRadius: 8,
              padding: '6px 12px',
              fontWeight: 700,
              fontSize: '0.8rem',
              cursor: 'pointer'
            }}
          >
            Retry
          </button>
        </div>
      )}

      {/* ====================================================================
          TAB 1: COCKPIT (Radar · Shift Master · Active Trip)
          ==================================================================== */}
      {activeTab === 'cockpit' && (
        <>
          {/* 1. Shift Master Control Hero Card */}
          <section className={`driver-shift-hero ${presence.online ? 'online' : 'offline'}`}>
            <div className="driver-shift-header">
              <div className="driver-shift-status-badge">
                <span className={`driver-beacon-dot ${presence.online ? 'online' : 'offline'}`} />
                <span>{presence.online ? 'SHIFT ACTIVE · ONLINE' : 'SHIFT PAUSED · OFFLINE'}</span>
              </div>
              {presence.online && (
                <div className="driver-gps-chip">
                  <Compass size={13} />
                  <span>{gpsInfo.label || 'GPS Active'}</span>
                </div>
              )}
            </div>

            <h1 className="driver-shift-title">
              {presence.online ? 'Ready for Passenger & Delivery Dispatches' : 'You are currently Offline'}
            </h1>
            <p className="driver-shift-subtitle">
              {presence.online
                ? 'Your location is transmitting. Nearby trips will appear below with instant 1-tap accept.'
                : 'Turn on your shift to start receiving nearby rides, grocery orders, and couriers.'}
            </p>

            <button
              type="button"
              className={`driver-master-toggle-btn ${presence.online ? 'btn-go-offline' : 'btn-go-online'}`}
              onClick={handleToggleOnlineClick}
              disabled={presenceBusy || jobActionBusy}
            >
              <Power size={20} />
              <span>{presenceBusy ? 'Connecting GPS…' : presence.online ? 'Go Offline (End Shift)' : 'GO ONLINE NOW'}</span>
            </button>
          </section>

          {/* 1B. Live In-App Radar & Route Map */}
          {(presence.online || activeTrip) && (
            <Suspense fallback={<Skeleton height={220} />}>
              <DriverDispatchMap
                driverLocation={presence?.lat && presence?.lng ? { lat: presence.lat, lng: presence.lng, heading: presence.heading } : null}
                activeTrip={activeTrip}
                availableJobs={availableJobs}
              />
            </Suspense>
          )}

          {/* 1C. High-Priority Sequential 15-Second Countdown Dispatch Offer */}
          {(activeOffer?.job || incomingOfferJob) && !activeTrip && (() => {
            const offerJob = activeOffer?.job || incomingOfferJob;
            const totalDuration = activeOffer?.durationMs || 15000;
            const secLeft = activeOffer ? Math.max(1, Math.ceil(offerRemainingMs / 1000)) : null;
            const progressRatio = activeOffer ? Math.max(0, Math.min(1, offerRemainingMs / totalDuration)) : 1;
            const circumference = 2 * Math.PI * 18;
            const strokeOffset = circumference * (1 - progressRatio);
            return (
              <section className="driver-offer-alert-card" role="alert" aria-live="assertive">
                <div className="driver-offer-alert-head">
                  <div className="driver-offer-ring-badge">
                    <Volume2 size={16} />
                    <span>{secLeft ? `PRIORITY OFFER · ${secLeft}s` : 'NEW DISPATCH OFFER'}</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {secLeft !== null && (
                      <svg width="42" height="42" viewBox="0 0 42 42" className="driver-offer-countdown-svg" aria-label={`${secLeft} seconds remaining`}>
                        <circle cx="21" cy="21" r="18" stroke="rgba(255,255,255,0.22)" strokeWidth="3.5" fill="none" />
                        <circle
                          cx="21"
                          cy="21"
                          r="18"
                          stroke="#22c55e"
                          strokeWidth="3.5"
                          fill="none"
                          strokeDasharray={circumference}
                          strokeDashoffset={strokeOffset}
                          strokeLinecap="round"
                          transform="rotate(-90 21 21)"
                        />
                        <text x="21" y="25" textAnchor="middle" fill="#ffffff" fontSize="12" fontWeight="800">
                          {secLeft}
                        </text>
                      </svg>
                    )}
                    <button
                      type="button"
                      className="driver-offer-dismiss"
                      onClick={() => declineIncomingOffer(offerJob.id)}
                      aria-label="Decline offer"
                      title="Decline offer"
                    >
                      <X size={16} />
                    </button>
                  </div>
                </div>
                <div className="driver-offer-body">
                  <div>
                    <b>
                      {offerJob.vehicleLabel ? `${offerJob.vehicleLabel} · ` : ''}
                      {offerJob.serviceType === 'food_delivery'
                        ? 'Grocery Delivery'
                        : offerJob.serviceType === 'parcel_delivery'
                          ? 'Express Courier'
                          : 'Passenger Ride'}
                    </b>
                    <p>{offerJob.pickupAddress || 'Pickup nearby'} → {offerJob.destinationAddress || 'Dropoff'}</p>
                  </div>
                  <div className="driver-offer-fare">
                    {Number(offerJob.fare || offerJob.cashAmount || offerJob.estimatedFareLkr) > 0
                      ? `LKR ${Number(offerJob.fare || offerJob.cashAmount || offerJob.estimatedFareLkr).toLocaleString()}`
                      : 'Cash Fare'}
                  </div>
                </div>
                <div className="driver-offer-cta-row">
                  <button
                    type="button"
                    className="driver-offer-decline-btn"
                    onClick={() => declineIncomingOffer(offerJob.id)}
                    disabled={jobActionBusy}
                  >
                    Decline
                  </button>
                  <button
                    type="button"
                    className="driver-job-claim-btn"
                    style={{ flex: 1 }}
                    onClick={() => claimJob(offerJob.id)}
                    disabled={jobActionBusy}
                  >
                    <ArrowUpRight size={16} />
                    <span>{jobActionBusy && busyJobId === offerJob.id ? 'Claiming…' : 'ACCEPT DISPATCH'}</span>
                  </button>
                </div>
              </section>
            );
          })()}

          {/* 2. Active Trip HUD Card (High Priority Field Tracker) */}
          {activeTrip && (
            <section className="driver-active-card" aria-label="Active Dispatch in Progress">
              <div className="driver-active-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div style={{
                    width: 36,
                    height: 36,
                    borderRadius: 10,
                    background: '#dcfce7',
                    color: '#15803d',
                    display: 'grid',
                    placeItems: 'center'
                  }}>
                    {activeTrip.serviceType === 'food_delivery' ? <PackageCheck size={18} /> : activeTrip.serviceType === 'parcel_delivery' ? <Package size={18} /> : <Bike size={18} />}
                  </div>
                  <div>
                    <b style={{ fontSize: '1rem', color: 'inherit' }}>
                      ACTIVE DISPATCH #{String(activeTrip.id).slice(-6)}
                    </b>
                    <div style={{ fontSize: '0.78rem', opacity: 0.75 }}>
                      {activeTrip.serviceType === 'food_delivery' ? 'Grocery & Food Delivery' : activeTrip.serviceType === 'parcel_delivery' ? 'Express Courier' : 'Passenger Ride'}
                    </div>
                  </div>
                </div>
                <StatusPill status={activeTrip.status} />
              </div>

              {/* Step Progress Tracker */}
              <div className="driver-step-tracker">
                <div className={`driver-step-item ${['assigned', 'accepted', 'arrived', 'arrived_pickup'].includes(activeTrip.status) ? 'active' : ''}`}>
                  1. Pickup
                </div>
                <div className={`driver-step-item ${['picked_up', 'in_transit', 'in_progress'].includes(activeTrip.status) ? 'active' : ''}`}>
                  2. In Transit
                </div>
                <div className="driver-step-item">
                  3. Verify PIN
                </div>
              </div>

              {/* Route Details Box */}
              <div className="driver-route-box">
                <div className="driver-route-stop">
                  <div className="driver-stop-dot pickup" />
                  <div className="driver-stop-content">
                    <span className="driver-stop-label">Pickup Location</span>
                    <div className="driver-stop-text">{activeTrip.pickupAddress || 'Address specified in details'}</div>
                  </div>
                </div>

                <div className="driver-route-stop">
                  <div className="driver-stop-dot dropoff" />
                  <div className="driver-stop-content">
                    <span className="driver-stop-label">Dropoff Destination</span>
                    <div className="driver-stop-text">{activeTrip.destinationAddress || 'Customer Destination'}</div>
                  </div>
                </div>

                {activeTrip.cashAmount && (
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    paddingTop: 8,
                    borderTop: '1px dashed #cbd5e1',
                    fontSize: '0.85rem'
                  }}>
                    <span style={{ color: '#64748b', fontWeight: 600 }}>Cash to Collect:</span>
                    <b style={{ color: '#15803d', fontSize: '1rem' }}>LKR {Number(activeTrip.cashAmount).toLocaleString()}</b>
                  </div>
                )}
              </div>

              {/* Call & Maps Shortcuts */}
              <div className="driver-shortcuts-row">
                {activeTrip.customerPhone ? (
                  <a href={`tel:${activeTrip.customerPhone}`} className="driver-shortcut-btn call">
                    <Phone size={16} /> Call Customer
                  </a>
                ) : (
                  <span className="driver-shortcut-btn call" style={{ opacity: 0.6 }}>
                    <Phone size={16} /> Phone hidden
                  </span>
                )}

                <a
                  href={`https://maps.google.com/?q=${encodeURIComponent(['assigned', 'accepted', 'arrived', 'arrived_pickup'].includes(activeTrip.status) ? activeTrip.pickupAddress : activeTrip.destinationAddress)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="driver-shortcut-btn maps"
                >
                  <ExternalLink size={16} /> Google Maps
                </a>
              </div>

              {/* Action Buttons */}
              <div className="driver-action-grid" style={{ marginTop: 14 }}>
                {['assigned', 'accepted'].includes(activeTrip.status) && (
                  <>
                    <button
                      type="button"
                      className="driver-btn-primary"
                      onClick={() => updateStatus(activeTrip.id, activeTrip.serviceType === 'ride' ? 'arrived' : 'arrived_pickup')}
                      disabled={jobActionBusy}
                    >
                      <MapPin size={18} /> I Have Arrived at Pickup
                    </button>
                    <button
                      type="button"
                      className="driver-btn-secondary"
                      onClick={() => setReleaseModal({ isOpen: true, jobId: activeTrip.id, isReleasing: false })}
                      disabled={jobActionBusy}
                    >
                      Release Job Before Pickup
                    </button>
                  </>
                )}

                {['arrived', 'arrived_pickup'].includes(activeTrip.status) && (
                  <button
                    type="button"
                    className="driver-btn-accent"
                    onClick={() => setPinModal({
                      isOpen: true,
                      jobId: activeTrip.id,
                      endpoint: 'verify-pickup',
                      title: 'Enter Pickup Verification PIN',
                      subtitle: 'Ask the merchant or customer for the 6-digit pickup verification code.',
                      error: '',
                      isVerifying: false,
                      expectedCashAmount: null
                    })}
                  >
                    <KeyRound size={18} /> Enter Pickup PIN
                  </button>
                )}

                {activeTrip.status === 'picked_up' && (
                  <button
                    type="button"
                    className="driver-btn-primary"
                    onClick={() => updateStatus(activeTrip.id, 'in_transit')}
                    disabled={jobActionBusy}
                  >
                    <Navigation size={18} /> Start Delivery Transit
                  </button>
                )}

                {['in_progress', 'in_transit'].includes(activeTrip.status) && (
                  <button
                    type="button"
                    className="driver-btn-accent"
                    onClick={() => setPinModal({
                      isOpen: true,
                      jobId: activeTrip.id,
                      endpoint: 'verify-delivery',
                      title: 'Verify PIN & Collect Cash',
                      subtitle: 'Ask the customer for the completion code and collect the agreed fare.',
                      error: '',
                      isVerifying: false,
                      expectedCashAmount: activeTrip.cashAmount || null
                    })}
                  >
                    <KeyRound size={18} /> Enter Completion PIN & Collect Cash
                  </button>
                )}
              </div>
            </section>
          )}

          {/* 3. Today's Shift Performance At-A-Glance */}
          <div className="driver-quick-stats-grid">
            <div className="driver-stat-card">
              <span className="driver-stat-label">Today's Fares</span>
              <div className="driver-stat-value highlight-green">
                LKR {todayEarnings.toLocaleString()}
              </div>
              <small style={{ fontSize: '0.72rem', color: 'var(--color-neutral-500, #64748b)' }}>
                Net: LKR {todayNetEarnings.toLocaleString()} · ARY Commission: LKR {todaySuperAdminCommission.toLocaleString()}
              </small>
            </div>
            <div className="driver-stat-card">
              <span className="driver-stat-label">Completed</span>
              <div className="driver-stat-value">
                {todayCompletedJobs.length} Trips
              </div>
            </div>
            <div className="driver-stat-card">
              <span className="driver-stat-label">Rating</span>
              <div className="driver-stat-value">
                {currentUser?.rating != null && Number.isFinite(Number(currentUser.rating)) ? `★ ${Number(currentUser.rating).toFixed(1)}` : '—'}
              </div>
            </div>
          </div>

          {/* 4. Live Nearby Radar Dispatches Feed */}
          <section className="driver-radar-section">
            <div className="driver-radar-header">
              <div className="driver-radar-title-group">
                <Radio size={18} color="#15803d" />
                <h2 className="driver-radar-title">Nearby Dispatches ({availableJobs.length})</h2>
              </div>
              <button
                type="button"
                onClick={refresh}
                disabled={loading}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: '#15803d',
                  fontSize: '13px',
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  cursor: 'pointer'
                }}
              >
                <RefreshCw size={14} className={loading ? 'spin' : ''} />
                Refresh
              </button>
            </div>

            {/* Filter Pills */}
            <div className="driver-filter-pills">
              {[
                { value: 'all', label: `All (${availableJobs.length})` },
                { value: 'ride', label: 'Rides' },
                { value: 'food_delivery', label: 'Groceries & Food' },
                { value: 'parcel_delivery', label: 'Parcels' }
              ].map(f => (
                <button
                  key={f.value}
                  type="button"
                  className={`driver-filter-pill-btn ${jobFilter === f.value ? 'active' : ''}`}
                  onClick={() => setJobFilter(f.value)}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {/* List of Available Dispatches */}
            {loading && jobs.length === 0 ? (
              <div style={{ display: 'grid', gap: 12 }}>
                <Skeleton height={110} />
                <Skeleton height={110} />
              </div>
            ) : availableJobs.length === 0 ? (
              <div className="driver-empty-radar">
                <div className="driver-radar-pulse-ring">
                  <Compass size={32} />
                </div>
                <h3 style={{ margin: '0 0 6px', fontSize: '1.15rem', color: 'inherit' }}>
                  Scanning for nearby dispatches…
                </h3>
                <p style={{ margin: 0, fontSize: '0.88rem', color: '#64748b', lineHeight: 1.5 }}>
                  {presence.online
                    ? 'You are active! When customers request rides or deliveries nearby, they will flash here with 1-tap accept.'
                    : 'Your shift is currently offline. Tap "GO ONLINE NOW" at the top to receive nearby trips.'}
                </p>
              </div>
            ) : (
              <div>
                {filteredAvailableJobs.map(job => {
                  const Icon = job.serviceType === 'food_delivery' ? PackageCheck : job.serviceType === 'parcel_delivery' ? Package : Bike;
                  const parsedFare = Number(job.fare ?? job.cashAmount ?? job.estimatedFareLkr ?? job.baseCharge ?? 0);
                  const hasFare = Number.isFinite(parsedFare) && parsedFare > 0;

                  return (
                    <div key={job.id} className="driver-job-card">
                      <div className="driver-job-card-top">
                        <div className="driver-job-type-badge">
                          <Icon size={16} />
                          <span>
                            {job.vehicleLabel ? `${job.vehicleLabel} · ` : ''}
                            {job.serviceType === 'food_delivery' ? 'Grocery Delivery' : job.serviceType === 'parcel_delivery' ? 'Courier' : 'Passenger Ride'}
                            {job.distanceKm ? ` (${job.distanceKm} km)` : ''}
                          </span>
                        </div>
                        <div className="driver-job-fare-tag">
                          {hasFare ? `LKR ${parsedFare.toLocaleString()}` : 'Cash Fare'}
                        </div>
                      </div>

                      <div className="driver-job-route">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                          <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#15803d' }} />
                          <b>Pickup:</b> <span>{job.pickupAddress || 'Local pickup'}</span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#ea580c' }} />
                          <b>Dropoff:</b> <span>{job.destinationAddress || 'Dropoff location'}</span>
                        </div>
                      </div>

                      <button
                        type="button"
                        className="driver-job-claim-btn"
                        onClick={() => claimJob(job.id)}
                        disabled={jobActionBusy}
                      >
                        {jobActionBusy && busyJobId === job.id ? <RefreshCw size={16} className="spin" /> : <ArrowUpRight size={16} />}
                        <span>{jobActionBusy && busyJobId === job.id ? 'Claiming…' : 'Accept Dispatch (1-Tap)'}</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}

      {/* ====================================================================
          TAB 2: TRIPS (History · Earnings Journal)
          ==================================================================== */}
      {activeTab === 'trips' && (
        <section aria-label="Trip History & Earnings">
          <DriverEarningsSummary completedJobs={completedJobs} presence={presence} currentUser={currentUser} />
        </section>
      )}

      {/* ====================================================================
          TAB 3: STREAMS (Vehicle Categories & Preferences)
          ==================================================================== */}
      {activeTab === 'streams' && (
        <section aria-label="Transport Streams Selection">
          <div style={{ marginBottom: 16 }}>
            <h2 style={{ margin: '0 0 4px', fontSize: '1.25rem', color: 'inherit' }}>
              Transport Streams & Vehicles
            </h2>
            <p style={{ margin: 0, fontSize: '0.88rem', color: '#64748b' }}>
              Select the transportation categories you want to operate. Dispatches will be matched based on your active selections.
            </p>
          </div>

          <div className="driver-streams-grid">
            {DRIVER_OPTIONS.map(opt => {
              const Icon = opt.icon;
              const isSelected = selectedServices.includes(opt.value);

              return (
                <div
                  key={opt.value}
                  className={`driver-stream-card ${isSelected ? 'selected' : ''}`}
                  onClick={() => {
                    setSelectedServices(prev =>
                      prev.includes(opt.value)
                        ? prev.filter(v => v !== opt.value)
                        : [...prev, opt.value]
                    );
                  }}
                >
                  <div className="driver-stream-icon-box">
                    <Icon size={22} />
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 2 }}>
                      <b style={{ fontSize: '1rem', color: 'inherit' }}>{opt.label}</b>
                      {isSelected && <CheckCircle2 size={18} color="#15803d" />}
                    </div>
                    <p style={{ margin: 0, fontSize: '0.82rem', color: '#64748b', lineHeight: 1.4 }}>
                      {opt.description}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>

          <button
            type="button"
            className="driver-btn-primary"
            onClick={applyServices}
            disabled={submitting || selectedServices.length === 0}
          >
            {submitting ? 'Saving Settings…' : 'Save Transport Streams'}
          </button>
        </section>
      )}

      {/* ====================================================================
          TAB 4: ACCOUNT (Profile · Verification · Sign Out)
          ==================================================================== */}
      {activeTab === 'profile' && (
        <section aria-label="Driver Partner Account">
          <div className="driver-profile-card">
            <div className="driver-profile-header">
              <div className="driver-profile-avatar">
                {currentUser?.fullName ? currentUser.fullName.charAt(0).toUpperCase() : 'D'}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <h2 style={{ margin: '0 0 2px', fontSize: '1.25rem', color: 'inherit' }}>
                  {currentUser?.fullName || 'Driver Partner'}
                </h2>
                <div style={{ fontSize: '0.88rem', color: '#64748b' }}>
                  {currentUser?.phone || 'Phone verified'}
                </div>
                <div style={{ marginTop: 6, display: 'inline-flex', alignItems: 'center', gap: 4, background: '#dcfce7', color: '#15803d', padding: '2px 8px', borderRadius: 9999, fontSize: '11px', fontWeight: 800 }}>
                  <ShieldCheck size={13} />
                  <span>Approved Partner</span>
                </div>
              </div>
            </div>

            <div style={{ display: 'grid', gap: 10, paddingTop: 12, borderTop: '1px solid #e2e8f0', fontSize: '0.88rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#64748b' }}>Driver Rating:</span>
                <b>{currentUser?.rating != null && Number.isFinite(Number(currentUser.rating)) ? `★ ${Number(currentUser.rating).toFixed(1)}` : 'No reviews yet'}</b>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#64748b' }}>Operating Base:</span>
                <b>{currentUser?.location || 'Colombo & Western Province'}</b>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#64748b' }}>Cash Settlement:</span>
                <b style={{ color: '#15803d' }}>Instant Cash on Delivery</b>
              </div>
            </div>
          </div>

          {/* Quick Actions */}
          <div style={{ display: 'grid', gap: 10 }}>
            <a
              href="tel:0112345678"
              className="driver-shortcut-btn call"
              style={{ minHeight: 50, fontSize: '0.95rem' }}
            >
              <Headphones size={18} /> 24/7 Driver Support Hotline
            </a>

            <button
              type="button"
              className="driver-btn-secondary"
              style={{ minHeight: 50, color: '#dc2626', borderColor: '#fca5a5' }}
              onClick={logout}
            >
              <LogOut size={18} /> Sign Out of Driver Account
            </button>
          </div>
        </section>
      )}

      {/* GPS Permission Modal */}
      <DriverGpsPermissionModal
        isOpen={gpsModalOpen}
        onClose={() => setGpsModalOpen(false)}
        onGrant={executeGoOnlineWithGps}
        isRequesting={presenceBusy}
        error={error}
      />

      {/* Numeric Keypad Modal for PIN verification */}
      <DriverPinKeypadModal
        isOpen={pinModal.isOpen}
        onClose={() => setPinModal(prev => ({ ...prev, isOpen: false }))}
        title={pinModal.title}
        subtitle={pinModal.subtitle}
        error={pinModal.error}
        isVerifying={pinModal.isVerifying}
        requireCashReceipt={pinModal.endpoint === 'verify-delivery'}
        expectedCashAmount={pinModal.expectedCashAmount}
        onSubmit={handleVerifyPin}
      />

      {/* Release Confirmation Modal */}
      <DriverReleaseModal
        isOpen={releaseModal.isOpen}
        onClose={() => setReleaseModal({ isOpen: false, jobId: null, isReleasing: false })}
        onConfirm={handleConfirmRelease}
        isReleasing={releaseModal.isReleasing}
      />
    </main>
  );
}
