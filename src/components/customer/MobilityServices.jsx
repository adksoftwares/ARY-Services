import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Bike,
  Utensils,
  MapPin,
  ArrowLeft,
  ArrowRight,
  ArrowUpDown,
  PackageCheck,
  CarFront,
  Navigation,
  Copy,
  Check,
  ShieldCheck,
  User,
  Car,
  Ban,
  RefreshCw,
  Phone,
  Sparkles,
  Users,
  Star,
  Tag,
  Home,
  Briefcase
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { API_BASE } from '../../config';
import { subscribeToAppEvents } from '../../utils/events';
import { subscribeRealtimeEvents, subscribeToRideChannel } from '../../utils/realtimeSocket';
import { reverseGeocodeCoordsApi, SRI_LANKA_PRESET_LOCATIONS } from '../../utils/location';
import { Button, Input, Select, Badge, SegmentedControl, Stepper, ConfirmDialog, EmptyState } from '../../design-system';
import AddressAutocompleteField from '../common/AddressAutocompleteField';
import RideLiveMap from './RideLiveMap';

const SAVED_PLACES_KEY = 'ary_saved_places_v1';
function loadSavedPlaces() {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(SAVED_PLACES_KEY) : null;
    const parsed = raw ? JSON.parse(raw) : {};
    return {
      home: parsed?.home?.coords ? parsed.home : null,
      work: parsed?.work?.coords ? parsed.work : null
    };
  } catch {
    return { home: null, work: null };
  }
}

const DEFAULT_VEHICLE_TIERS = [
  { id: 'tuk', label: 'Tuk', emoji: '🛺', tagline: '3 seats · Petrol 92', capacity: 3, baseFare: 100, perKmRate: 95, minLkr: 180, parcelBaseFare: 160, parcelPerKmRate: 90, parcelMinLkr: 240, etaMinutes: 3 },
  { id: 'bike', label: 'Bike', emoji: '🛵', tagline: '1 seat · Beat traffic', capacity: 1, baseFare: 110, perKmRate: 60, minLkr: 140, parcelBaseFare: 140, parcelPerKmRate: 60, parcelMinLkr: 180, etaMinutes: 2 },
  { id: 'mini', label: 'Mini', emoji: '🚗', tagline: '4 seats · A/C', capacity: 4, baseFare: 220, perKmRate: 135, minLkr: 300, parcelBaseFare: 250, parcelPerKmRate: 130, parcelMinLkr: 340, etaMinutes: 4 },
  { id: 'car', label: 'Car', emoji: '🚘', tagline: '4 seats · Comfort', capacity: 4, baseFare: 300, perKmRate: 175, minLkr: 400, parcelBaseFare: 330, parcelPerKmRate: 165, parcelMinLkr: 430, etaMinutes: 5 },
  { id: 'van', label: 'Van', emoji: '🚐', tagline: '7 seats · Diesel Group', capacity: 7, baseFare: 450, perKmRate: 240, minLkr: 600, parcelBaseFare: 500, parcelPerKmRate: 230, parcelMinLkr: 650, etaMinutes: 7 }
];

function calcApproxRoadDistanceKm(p1, p2) {
  const lat1 = Number(p1?.lat);
  const lon1 = Number(p1?.lng);
  const lat2 = Number(p2?.lat);
  const lon2 = Number(p2?.lng);
  if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) return null;
  const toRad = deg => deg * (Math.PI / 180);
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const straightKm = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.max(0.5, Number((straightKm * 1.18).toFixed(1)));
}

function computeLocalVehicleEstimate(distanceKm, serviceType, tier) {
  const isParcel = serviceType === 'parcel_delivery';
  const baseFare = isParcel ? tier.parcelBaseFare : tier.baseFare;
  const perKmRate = isParcel ? tier.parcelPerKmRate : tier.perKmRate;
  const minimumFare = isParcel ? tier.parcelMinLkr : tier.minLkr;
  const distanceCharge = Math.ceil(distanceKm * perKmRate);
  const rawTotal = Math.max(minimumFare, Math.ceil(baseFare + distanceCharge));
  const total = Math.ceil(rawTotal / 10) * 10;
  return {
    id: tier.id,
    label: tier.label,
    tagline: tier.tagline,
    capacity: tier.capacity,
    baseFare,
    perKmRate,
    minimumFare,
    distanceCharge,
    fareLkr: total,
    etaMinutes: tier.etaMinutes,
    tripMinutes: Math.max(2, Math.round((distanceKm / 26) * 60)),
    distanceKm
  };
}

const ONGOING_JOB_STATUSES = new Set([
  'requested',
  'assigned',
  'accepted',
  'arrived',
  'arrived_pickup',
  'picked_up',
  'in_progress',
  'in_transit'
]);

export default function MobilityServices({
  onNotice,
  initialCoords = null,
  initialAddress = '',
  fullScreenRide = false,
  onBackHome = null
}) {
  const { currentUser, openAuthModal } = useAuth();
  const [searchParams] = useSearchParams();
  const initialModeParam = searchParams.get('mode');
  const [mode, setMode] = useState(['food', 'parcel', 'ride'].includes(initialModeParam) ? initialModeParam : 'ride');
  const [selectedVehicle, setSelectedVehicle] = useState('tuk');
  const [pinMode, setPinMode] = useState('dropoff');
  const [form, setForm] = useState({
    orderReference: '',
    restaurantName: '',
    pickupAddress: '',
    dropoffAddress: '',
    pickup: initialAddress || '',
    destination: searchParams.get('dest') || '',
    passengerCount: '1',
    pickupContact: '',
    recipientContact: '',
    parcelType: 'standard',
    weightKg: '1',
    notes: ''
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [copiedPin, setCopiedPin] = useState(null);
  const [gps, setGps] = useState(initialCoords);
  const [pickupCoords, setPickupCoords] = useState(initialCoords);
  const [dropoffCoords, setDropoffCoords] = useState(() => {
    const lat = Number(searchParams.get('lat'));
    const lng = Number(searchParams.get('lng'));
    return Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0 ? { lat, lng } : null;
  });
  const [gpsBusy, setGpsBusy] = useState(false);
  const [myJobs, setMyJobs] = useState([]);
  const [jobsError, setJobsError] = useState('');
  const [cancelTargetJobId, setCancelTargetJobId] = useState(null);
  const [fareEstimate, setFareEstimate] = useState(null);
  const [vehicleOptions, setVehicleOptions] = useState([]);
  const [routeGeometry, setRouteGeometry] = useState(null);
  const [estimatingFare, setEstimatingFare] = useState(false);
  const [nearbyDrivers, setNearbyDrivers] = useState([]);
  const [promoCodeInput, setPromoCodeInput] = useState('');
  const [appliedPromo, setAppliedPromo] = useState('');
  const [promoMeta, setPromoMeta] = useState(null);
  const [liveTelemetry, setLiveTelemetry] = useState(null);
  const [matchingProgress, setMatchingProgress] = useState(null);
  const [savedPlaces, setSavedPlaces] = useState(() => loadSavedPlaces());
  const [sheetSnap, setSheetSnap] = useState('default');
  const [ratingStars, setRatingStars] = useState(5);
  const [ratingComment, setRatingComment] = useState('');
  const [ratingBusy, setRatingBusy] = useState(false);

  const jobsRequestRef = useRef(0);
  const fareRequestRef = useRef(0);
  const pickupInitializedRef = useRef(false);
  const sheetTouchStartYRef = useRef(null);

  const change = (key, value) => setForm(old => ({ ...old, [key]: value }));

  const requestPickupAutoDetect = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      async position => {
        const nextCoords = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracyM: position.coords.accuracy
        };
        setGps(old => old || nextCoords);
        setPickupCoords(old => old || nextCoords);
        try {
          const rev = await reverseGeocodeCoordsApi(nextCoords.lat, nextCoords.lng);
          if (rev?.address) {
            setForm(old => ({
              ...old,
              pickup: old.pickup || rev.address,
              pickupAddress: old.pickupAddress || rev.address
            }));
          }
        } catch {
          // Keep current coordinates even if reverse geocode fails
        }
      },
      () => {},
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 }
    );
  }, []);

  useEffect(() => {
    if (!pickupInitializedRef.current && (initialAddress || initialCoords)) {
      pickupInitializedRef.current = true;
      if (initialAddress) {
        setForm(old => ({
          ...old,
          pickup: old.pickup || initialAddress,
          pickupAddress: old.pickupAddress || initialAddress
        }));
      }
      if (initialCoords) {
        setPickupCoords(old => old || initialCoords);
        setGps(old => old || initialCoords);
      }
    } else if (!pickupInitializedRef.current) {
      pickupInitializedRef.current = true;
      requestPickupAutoDetect();
    }
  }, [initialAddress, initialCoords, requestPickupAutoDetect]);

  const refreshJobs = useCallback(async () => {
    const requestId = ++jobsRequestRef.current;
    if (!currentUser?.token) {
      setMyJobs([]);
      setJobsError('');
      return;
    }
    try {
      const response = await fetch(`${API_BASE}/my-mobility-jobs`, {
        headers: { Authorization: `Bearer ${currentUser.token}` }
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not load your ride and delivery requests.');
      if (requestId !== jobsRequestRef.current) return;
      if (!Array.isArray(data.jobs)) throw new Error('The server returned an unexpected requests list. Please refresh.');
      setMyJobs(data.jobs.filter(job => job && typeof job === 'object' && job.id !== null && job.id !== undefined && String(job.id).trim() !== ''));
      setJobsError('');
    } catch (err) {
      if (requestId === jobsRequestRef.current) setJobsError(err.message || 'Could not load your requests.');
    }
  }, [currentUser?.token]);

  const refreshNearbyDrivers = useCallback(async () => {
    try {
      const center = pickupCoords || gps || initialCoords;
      const qs = center?.lat && center?.lng
        ? `?lat=${encodeURIComponent(center.lat)}&lng=${encodeURIComponent(center.lng)}`
        : '';
      const response = await fetch(`${API_BASE}/mobility/nearby-drivers${qs}`);
      if (!response.ok) return;
      const data = await response.json().catch(() => ({}));
      if (Array.isArray(data.drivers)) setNearbyDrivers(data.drivers);
    } catch {
      // Optional live preview; fail silently
    }
  }, [pickupCoords, gps, initialCoords]);

  useEffect(() => {
    refreshJobs();
    return () => { jobsRequestRef.current += 1; };
  }, [refreshJobs]);

  useEffect(() => {
    refreshNearbyDrivers();
    const timer = setInterval(refreshNearbyDrivers, 25000);
    return () => clearInterval(timer);
  }, [refreshNearbyDrivers]);

  useEffect(() => {
    if (!currentUser?.token) return undefined;
    const refresh = () => refreshJobs();
    const unsubSse = subscribeToAppEvents(currentUser?.token, {
      'driver:job_created': refresh,
      'driver:job_updated': refresh,
      'driver:presence_updated': refresh
    });
    const unsubSocket = subscribeRealtimeEvents(currentUser?.token, {
      'driver:location_updated': (payload) => {
        if (!payload?.driverLocation) return;
        setLiveTelemetry({
          jobId: payload.jobId || null,
          driverId: payload.driverId || null,
          driverLocation: payload.driverLocation,
          driverEtaMinutes: payload.driverEtaMinutes ?? null,
          driverDistanceKm: payload.driverDistanceKm ?? null
        });
      },
      'ride:matched': (payload) => {
        if (payload?.job?.id) {
          setMatchingProgress(null);
          if (payload.driverLocation) {
            setLiveTelemetry({
              jobId: payload.job.id,
              driverId: payload.job.driverId || null,
              driverLocation: payload.driverLocation,
              driverEtaMinutes: payload.job.driverEtaMinutes ?? null,
              driverDistanceKm: payload.job.driverDistanceKm ?? null
            });
          }
          onNotice?.(`Driver matched: ${payload.job.driverName || 'Assigned driver'}`);
          refresh();
        }
      },
      'ride:status_updated': () => {
        refresh();
      },
      'matching:progress': (payload) => {
        if (payload?.jobId) setMatchingProgress(payload);
      },
      'matching:exhausted': (payload) => {
        if (payload?.jobId) setMatchingProgress({ ...payload, exhausted: true });
      }
    });
    return () => {
      unsubSse?.();
      unsubSocket?.();
    };
  }, [currentUser?.token, refreshJobs, onNotice]);

  // Automatic PickMe-style route + fare calculation whenever pickup, dropoff, mode, or vehicle changes
  useEffect(() => {
    const requestId = ++fareRequestRef.current;
    const effectivePickup = pickupCoords || gps;
    if (!effectivePickup?.lat || !effectivePickup?.lng || !dropoffCoords?.lat || !dropoffCoords?.lng) {
      setFareEstimate(null);
      setVehicleOptions([]);
      setRouteGeometry(null);
      return;
    }

    const activeServiceType = mode === 'parcel' ? 'parcel_delivery' : 'ride';
    const previewDistanceKm = calcApproxRoadDistanceKm(effectivePickup, dropoffCoords);
    let previewOptions = [];
    let previewEstimate = null;
    if (previewDistanceKm) {
      previewOptions = DEFAULT_VEHICLE_TIERS.map(tier =>
        computeLocalVehicleEstimate(previewDistanceKm, activeServiceType, tier)
      );
      const selectedPreview = previewOptions.find(opt => opt.id === selectedVehicle) || previewOptions[0];
      if (selectedPreview) {
        previewEstimate = {
          currency: 'LKR',
          vehicleType: selectedPreview.id,
          vehicleLabel: selectedPreview.label,
          baseFare: selectedPreview.baseFare,
          distanceKm: selectedPreview.distanceKm,
          perKmRate: selectedPreview.perKmRate,
          minimumFare: selectedPreview.minimumFare,
          distanceCharge: selectedPreview.distanceCharge,
          total: selectedPreview.fareLkr,
          etaMinutes: selectedPreview.tripMinutes,
          pickupEtaMinutes: selectedPreview.etaMinutes,
          pricingSource: 'distance_preview'
        };
        setVehicleOptions(previewOptions);
        setFareEstimate(previewEstimate);
      }
    }

    let cancelled = false;
    setEstimatingFare(true);

    const params = new URLSearchParams({
      pickupLat: String(effectivePickup.lat),
      pickupLng: String(effectivePickup.lng),
      destinationLat: String(dropoffCoords.lat),
      destinationLng: String(dropoffCoords.lng),
      serviceType: activeServiceType,
      vehicleType: selectedVehicle
    });
    if (appliedPromo) params.set('promoCode', appliedPromo);

    fetch(`${API_BASE}/mobility/fare-estimate?${params.toString()}`)
      .then(async res => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not calculate fare.');
        return data;
      })
      .then(data => {
        if (cancelled || requestId !== fareRequestRef.current) return;
        setFareEstimate(data.estimate || previewEstimate);
        setVehicleOptions(Array.isArray(data.vehicleOptions) && data.vehicleOptions.length > 0 ? data.vehicleOptions : previewOptions);
        setRouteGeometry(Array.isArray(data.routeGeometry) ? data.routeGeometry : null);
        setPromoMeta(
          data.promo ||
          (Number(data.estimate?.discountLkr) > 0
            ? { applied: true, code: data.estimate.promoCode || appliedPromo, discountLkr: data.estimate.discountLkr }
            : null)
        );
      })
      .catch(() => {
        if (cancelled || requestId !== fareRequestRef.current) return;
        // Keep the deterministic distance-based preview rather than freezing on static defaults
        if (previewEstimate) {
          setFareEstimate(previewEstimate);
          setVehicleOptions(previewOptions);
        } else {
          setFareEstimate(null);
        }
        setPromoMeta(null);
      })
      .finally(() => {
        if (!cancelled && requestId === fareRequestRef.current) {
          setEstimatingFare(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [pickupCoords, dropoffCoords, gps, mode, selectedVehicle, appliedPromo]);

  const activeOngoingJob = useMemo(
    () => myJobs.find(job => ONGOING_JOB_STATUSES.has(job.status)) || null,
    [myJobs]
  );

  const latestUnratedCompletedJob = useMemo(
    () => myJobs.find(job => ['completed', 'delivered'].includes(job.status) && !job.customerRating) || null,
    [myJobs]
  );

  useEffect(() => {
    if (currentUser?.token && activeOngoingJob?.id) {
      subscribeToRideChannel(currentUser.token, activeOngoingJob.id);
    }
  }, [currentUser?.token, activeOngoingJob?.id]);

  const effectiveActiveDriverLocation = useMemo(() => {
    if (!activeOngoingJob) return null;
    if (liveTelemetry?.driverLocation && (!liveTelemetry.jobId || liveTelemetry.jobId === activeOngoingJob.id)) {
      return liveTelemetry.driverLocation;
    }
    return activeOngoingJob.driverLocation || null;
  }, [activeOngoingJob, liveTelemetry]);

  const selectedTierInfo = useMemo(() => {
    const liveMatch = vehicleOptions.find(opt => opt.id === selectedVehicle);
    const fallbackMatch = DEFAULT_VEHICLE_TIERS.find(t => t.id === selectedVehicle) || DEFAULT_VEHICLE_TIERS[0];
    const isParcel = mode === 'parcel';
    return {
      ...fallbackMatch,
      baseFare: liveMatch?.baseFare ?? (isParcel ? fallbackMatch.parcelBaseFare : fallbackMatch.baseFare),
      perKmRate: liveMatch?.perKmRate ?? (isParcel ? fallbackMatch.parcelPerKmRate : fallbackMatch.perKmRate),
      minLkr: liveMatch?.minimumFare ?? (isParcel ? fallbackMatch.parcelMinLkr : fallbackMatch.minLkr),
      ...(liveMatch || {}),
      fareLkr: liveMatch?.fareLkr || null
    };
  }, [vehicleOptions, selectedVehicle, mode]);

  async function cancelRequest(jobId) {
    if (!jobId || !currentUser?.token) return;
    try {
      const response = await fetch(`${API_BASE}/my-mobility-jobs/${encodeURIComponent(jobId)}/cancel`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${currentUser.token}` }
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not cancel this request.');
      await refreshJobs();
      setMessage('Request cancelled successfully.');
      onNotice?.('Mobility request cancelled.');
    } catch (err) {
      setJobsError(err.message || 'Could not cancel this request.');
    } finally {
      setCancelTargetJobId(null);
    }
  }

  function useCurrentLocation() {
    if (!navigator.geolocation) {
      setMessage('This device does not support GPS location.');
      return;
    }
    setGpsBusy(true);
    navigator.geolocation.getCurrentPosition(
      async position => {
        const nextCoords = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracyM: position.coords.accuracy
        };
        setGps(nextCoords);
        setPickupCoords(nextCoords);
        try {
          const rev = await reverseGeocodeCoordsApi(nextCoords.lat, nextCoords.lng);
          if (rev?.address) {
            setForm(old => ({
              ...old,
              pickup: rev.address,
              pickupAddress: rev.address
            }));
          }
        } catch {
          // Keep existing label if reverse geocode fails
        }
        setGpsBusy(false);
        setMessage('Current GPS location attached to Pickup.');
      },
      error => {
        setGpsBusy(false);
        setMessage(error.code === 1 ? 'Location permission was denied.' : 'Could not read GPS location.');
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 }
    );
  }

  async function handleMapPinPick({ lat, lng, target }) {
    const pickedCoords = { lat, lng };
    const fallbackLabel = `Pinned Spot (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
    let resolvedLabel = fallbackLabel;
    try {
      const res = await reverseGeocodeCoordsApi(lat, lng);
      if (res?.address) resolvedLabel = res.address;
    } catch {
      // Fallback label already prepared
    }

    if (target === 'pickup') {
      setPickupCoords(pickedCoords);
      setForm(old => ({
        ...old,
        pickup: resolvedLabel,
        pickupAddress: resolvedLabel
      }));
      setPinMode('dropoff');
      onNotice?.(`Pickup set: ${resolvedLabel}`);
    } else {
      setDropoffCoords(pickedCoords);
      setForm(old => ({
        ...old,
        destination: resolvedLabel,
        dropoffAddress: resolvedLabel
      }));
      onNotice?.(`Drop-off set: ${resolvedLabel}`);
    }
  }

  function swapLocations() {
    const prevPickupCoords = pickupCoords;
    const prevDropoffCoords = dropoffCoords;
    setPickupCoords(prevDropoffCoords);
    setDropoffCoords(prevPickupCoords);
    setForm(old => ({
      ...old,
      pickup: old.destination,
      destination: old.pickup,
      pickupAddress: old.dropoffAddress,
      dropoffAddress: old.pickupAddress
    }));
  }

  function copyPinToClipboard(pin, label) {
    navigator.clipboard?.writeText(pin);
    setCopiedPin(pin);
    onNotice?.(`Copied ${label} PIN: ${pin}`);
    setTimeout(() => setCopiedPin(null), 2500);
  }

  function savePlaceShortcut(slot, label, coords) {
    if (!coords?.lat || !coords?.lng) return;
    const next = { ...savedPlaces, [slot]: { label, coords } };
    setSavedPlaces(next);
    try {
      window.localStorage.setItem(SAVED_PLACES_KEY, JSON.stringify(next));
    } catch {}
    onNotice?.(`Saved as ${slot === 'home' ? 'Home' : 'Work'}: ${label}`);
  }

  async function submitTripRating(jobId) {
    if (!currentUser?.token || !jobId || ratingBusy) return;
    setRatingBusy(true);
    try {
      const response = await fetch(`${API_BASE}/my-mobility-jobs/${encodeURIComponent(jobId)}/rate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${currentUser.token}`
        },
        body: JSON.stringify({ rating: ratingStars, comment: ratingComment.trim() })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not submit trip rating.');
      onNotice?.(data.message || 'Thank you for rating your ride!');
      setRatingComment('');
      await refreshJobs();
    } catch (err) {
      setMessage(err.message || 'Rating failed.');
    } finally {
      setRatingBusy(false);
    }
  }

  async function submit(e) {
    e.preventDefault();
    if (!currentUser?.token) {
      openAuthModal('login');
      return;
    }
    setBusy(true);
    setMessage('');

    const endpoint = mode === 'food' ? '/food-deliveries' : mode === 'parcel' ? '/parcels' : '/ride-trips';
    const effectivePickup = pickupCoords || gps;
    const effectiveDropoff = dropoffCoords;
    const payload =
      mode === 'food'
        ? {
            orderReference: form.orderReference.trim(),
            restaurantName: form.restaurantName.trim(),
            pickupAddress: form.pickupAddress.trim(),
            dropoffAddress: form.dropoffAddress.trim(),
            pickupLat: effectivePickup?.lat,
            pickupLng: effectivePickup?.lng,
            destinationLat: effectiveDropoff?.lat,
            destinationLng: effectiveDropoff?.lng,
            notes: form.notes.trim()
          }
        : mode === 'parcel'
          ? {
              pickupAddress: form.pickup.trim(),
              destinationAddress: form.destination.trim(),
              pickupContact: form.pickupContact.trim(),
              recipientContact: form.recipientContact.trim(),
              parcelType: form.parcelType,
              vehicleType: selectedVehicle,
              weightKg: Number(form.weightKg),
              pickupLat: effectivePickup?.lat,
              pickupLng: effectivePickup?.lng,
              destinationLat: effectiveDropoff?.lat,
              destinationLng: effectiveDropoff?.lng,
              notes: form.notes.trim()
            }
          : {
              pickupAddress: form.pickup.trim(),
              destinationAddress: form.destination.trim(),
              pickupLat: effectivePickup?.lat,
              pickupLng: effectivePickup?.lng,
              destinationLat: effectiveDropoff?.lat,
              destinationLng: effectiveDropoff?.lng,
              vehicleType: selectedVehicle,
              passengerCount: Number(form.passengerCount),
              promoCode: appliedPromo || undefined,
              notes: form.notes.trim()
            };

    try {
      const res = await fetch(API_BASE + endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + currentUser.token
        },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not submit request.');
      if (!data.job || data.job.id === null || data.job.id === undefined) {
        throw new Error('The server did not confirm the request. Refresh your requests before trying again.');
      }

      setMessage(`Request created successfully (ID: #${String(data.job.id).slice(0, 8)})`);
      setForm(old => ({
        ...old,
        orderReference: '',
        restaurantName: '',
        dropoffAddress: '',
        destination: '',
        notes: ''
      }));
      setDropoffCoords(null);
      await refreshJobs();
      onNotice?.('Ride broadcasted! Tracking nearby drivers...');
    } catch (err) {
      setMessage(err.message);
    } finally {
      setBusy(false);
    }
  }

  const getJobStep = job => {
    if (['completed', 'delivered'].includes(job.status)) return 3;
    if (['picked_up', 'in_progress', 'in_transit'].includes(job.status)) return 2;
    if (job.driverId || job.driverName || ['accepted', 'arrived', 'arrived_pickup'].includes(job.status)) return 1;
    return 0;
  };

  const mapPickup = activeOngoingJob?.pickupLat
    ? { lat: activeOngoingJob.pickupLat, lng: activeOngoingJob.pickupLng }
    : pickupCoords || gps;

  const mapDropoff = activeOngoingJob?.destinationLat
    ? { lat: activeOngoingJob.destinationLat, lng: activeOngoingJob.destinationLng }
    : dropoffCoords;

  const [showHistoryDrawer, setShowHistoryDrawer] = useState(!fullScreenRide);
  const [showRideOptions, setShowRideOptions] = useState(false);
  const [editingPickup, setEditingPickup] = useState(false);
  const [routeExpanded, setRouteExpanded] = useState(() => Boolean(dropoffCoords?.lat && dropoffCoords?.lng));
  const quickDestinations = useMemo(
    () =>
      ['kollupitiya', 'kandy', 'batticaloa', 'galle', 'jaffna']
        .map(key => SRI_LANKA_PRESET_LOCATIONS.find(item => item.query === key))
        .filter(Boolean),
    []
  );
  useEffect(() => {
    if ((dropoffCoords?.lat && dropoffCoords?.lng) || activeOngoingJob || editingPickup) {
      setRouteExpanded(true);
    }
  }, [dropoffCoords?.lat, dropoffCoords?.lng, activeOngoingJob, editingPickup]);
  const isInitialWhereToStep = fullScreenRide && mode === 'ride' && !routeExpanded && !activeOngoingJob && !editingPickup;

  useEffect(() => {
    const modeParam = searchParams.get('mode');
    if (modeParam && ['food', 'parcel', 'ride'].includes(modeParam)) {
      setMode(modeParam);
    }
    const destParam = searchParams.get('dest');
    const latParam = Number(searchParams.get('lat'));
    const lngParam = Number(searchParams.get('lng'));
    if (destParam) {
      setForm(old => ({ ...old, destination: destParam, dropoffAddress: destParam }));
    }
    if (Number.isFinite(latParam) && Number.isFinite(lngParam) && latParam !== 0 && lngParam !== 0) {
      setDropoffCoords({ lat: latParam, lng: lngParam });
    }
  }, [searchParams]);

  return (
    <section
      className={`services-section customer-mobility-experience ${fullScreenRide ? 'ary-fullscreen-ride-shell' : ''}`}
      id="mobility-services"
      aria-labelledby="mobility-heading"
    >
      {fullScreenRide ? (
        <div className="ary-fullscreen-ride-nav">
          {onBackHome && (
            <button type="button" className="ary-floating-back-btn" onClick={onBackHome} aria-label="Back to Home">
              <ArrowLeft size={18} />
              <span>Home</span>
            </button>
          )}
          <div className="ary-floating-mode-bar">
            <button type="button" className={mode === 'ride' ? 'active' : ''} onClick={() => setMode('ride')}>
              🛺 Ride
            </button>
            <button type="button" className={mode === 'parcel' ? 'active' : ''} onClick={() => setMode('parcel')}>
              📦 Courier
            </button>
            <button type="button" className={mode === 'food' ? 'active' : ''} onClick={() => setMode('food')}>
              🍔 Food
            </button>
          </div>
          {currentUser?.token && (
            <button
              type="button"
              className="ary-floating-history-btn"
              onClick={() => setShowHistoryDrawer(v => !v)}
            >
              Trips ({myJobs.length})
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="section-heading">
            <div>
              <div className="eyebrow">ARY RIDE &amp; EXPRESS DISPATCH</div>
              <h2 id="mobility-heading">Rides, Tuk, Courier &amp; Live Tracking</h2>
            </div>
            <span className="section-note">
              {nearbyDrivers.length > 0 ? `${nearbyDrivers.length} drivers active nearby` : 'Instant Sri Lanka dispatch'}
            </span>
          </div>

          <div style={{ marginBottom: 'var(--space-4)' }}>
            <SegmentedControl
              options={[
                { id: 'ride', label: 'Ride (Tuk / Car)', icon: CarFront },
                { id: 'parcel', label: 'Parcel Courier', icon: PackageCheck },
                { id: 'food', label: 'Food Delivery', icon: Utensils }
              ]}
              value={mode}
              onChange={setMode}
              aria-label="Select Mobility Service Type"
            />
          </div>
        </>
      )}

      {/* PickMe / Uber Split Workspace: Full Interactive Map + Bottom-Sheet Ride Panel */}
      <div className={`ary-pickme-stage ${fullScreenRide ? 'is-fullscreen' : ''} ${isInitialWhereToStep ? 'is-step1-whereto' : ''}`}>
        <div className="ary-pickme-map-pane">
          <RideLiveMap
            pickupCoords={mapPickup}
            dropoffCoords={mapDropoff}
            driverLocation={effectiveActiveDriverLocation}
            nearbyDrivers={nearbyDrivers}
            routeGeometry={activeOngoingJob ? null : routeGeometry}
            distanceKm={activeOngoingJob?.distanceKm || fareEstimate?.distanceKm || null}
            etaMinutes={liveTelemetry?.driverEtaMinutes || activeOngoingJob?.driverEtaMinutes || fareEstimate?.etaMinutes || null}
            activeVehicle={activeOngoingJob?.vehicleType || selectedVehicle}
            pinMode={pinMode}
            searchingDriver={activeOngoingJob?.status === 'requested'}
            onChangePinMode={setPinMode}
            onMapPick={handleMapPinPick}
            onRecenterGps={useCurrentLocation}
            gpsBusy={gpsBusy}
            fullScreen={fullScreenRide}
          />
        </div>

        {/* Floating Bottom-Sheet Ride Card (Touch Draggable Snap Sheet) */}
        <form
          onSubmit={submit}
          className={`ary-pickme-sheet customer-mobility-form sheet-snap-${sheetSnap}`}
        >
          <div
            className="ary-sheet-handle"
            role="button"
            tabIndex={0}
            aria-label="Drag or tap to resize ride sheet"
            onClick={() => setSheetSnap(s => (s === 'default' ? 'expanded' : s === 'expanded' ? 'collapsed' : 'default'))}
            onTouchStart={(e) => {
              sheetTouchStartYRef.current = e.touches?.[0]?.clientY ?? null;
            }}
            onTouchEnd={(e) => {
              const startY = sheetTouchStartYRef.current;
              const endY = e.changedTouches?.[0]?.clientY ?? null;
              sheetTouchStartYRef.current = null;
              if (startY === null || endY === null) return;
              const delta = endY - startY;
              if (delta < -35) setSheetSnap(s => (s === 'collapsed' ? 'default' : 'expanded'));
              else if (delta > 35) setSheetSnap(s => (s === 'expanded' ? 'default' : 'collapsed'));
            }}
          />

          {/* Active Live Trip HUD (if customer currently has a live ride/delivery) */}
          {activeOngoingJob && (
            <div className="ary-live-trip-banner">
              <div className="ary-live-trip-head">
                <div>
                  <span className="ary-live-trip-pill">
                    {activeOngoingJob.status === 'requested' ? '● Finding Nearby Driver...' : `● ${String(activeOngoingJob.status).replaceAll('_', ' ').toUpperCase()}`}
                  </span>
                  <h4>
                    {activeOngoingJob.vehicleLabel ? `${activeOngoingJob.vehicleLabel} · ` : ''}
                    {activeOngoingJob.serviceType === 'food_delivery' ? 'Food Delivery' : activeOngoingJob.serviceType === 'parcel_delivery' ? 'Parcel Courier' : 'Live Ride'}
                  </h4>
                </div>
                {Number(activeOngoingJob.cashAmount || activeOngoingJob.estimatedFareLkr) > 0 && (
                  <div className="ary-live-fare-chip">
                    LKR {Number(activeOngoingJob.cashAmount || activeOngoingJob.estimatedFareLkr).toLocaleString()}
                  </div>
                )}
              </div>

              <div style={{ margin: '10px 0' }}>
                <Stepper
                  steps={['Finding Driver', 'Driver En Route', 'On Trip', 'Done']}
                  currentStep={getJobStep(activeOngoingJob)}
                />
              </div>

              {activeOngoingJob.driverName ? (
                <div className="ary-assigned-driver-card">
                  <div className="ary-driver-avatar-circle">
                    <User size={18} />
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <b>
                      {activeOngoingJob.driverName}
                      {activeOngoingJob.driverRating ? ` · ★ ${Number(activeOngoingJob.driverRating).toFixed(1)}` : ''}
                    </b>
                    <span>
                      {(liveTelemetry?.driverEtaMinutes ?? activeOngoingJob.driverEtaMinutes)
                        ? `~${liveTelemetry?.driverEtaMinutes ?? activeOngoingJob.driverEtaMinutes} min away (${liveTelemetry?.driverDistanceKm ?? activeOngoingJob.driverDistanceKm ?? ''} km)`
                        : 'Live driver tracking active'}
                    </span>
                  </div>
                  {activeOngoingJob.driverPhone && (
                    <a href={`tel:${activeOngoingJob.driverPhone}`} className="ary-driver-call-btn">
                      <Phone size={14} /> Call
                    </a>
                  )}
                </div>
              ) : (
                <p className="ary-searching-note">
                  {matchingProgress && matchingProgress.jobId === activeOngoingJob.id && !matchingProgress.exhausted
                    ? `Offering nearest driver (${matchingProgress.candidateNumber || 1}/${matchingProgress.totalCandidates || 1}) · 15s priority dispatch...`
                    : 'Broadcasting to online drivers nearby. You can cancel anytime before a driver accepts.'}
                </p>
              )}

              {(activeOngoingJob.startPin || activeOngoingJob.pickupPin || activeOngoingJob.deliveryPin) && (
                <div className="ary-big-pin-row">
                  {activeOngoingJob.startPin && (
                    <button
                      type="button"
                      className="ary-big-pin-chip"
                      onClick={() => copyPinToClipboard(activeOngoingJob.startPin, 'Trip Start')}
                    >
                      <small>START PIN</small>
                      <b>{activeOngoingJob.startPin}</b>
                    </button>
                  )}
                  {activeOngoingJob.pickupPin && (
                    <button
                      type="button"
                      className="ary-big-pin-chip"
                      onClick={() => copyPinToClipboard(activeOngoingJob.pickupPin, 'Pickup')}
                    >
                      <small>PICKUP PIN</small>
                      <b>{activeOngoingJob.pickupPin}</b>
                    </button>
                  )}
                  {activeOngoingJob.deliveryPin && (
                    <button
                      type="button"
                      className="ary-big-pin-chip"
                      onClick={() => copyPinToClipboard(activeOngoingJob.deliveryPin, 'Delivery')}
                    >
                      <small>COMPLETE PIN</small>
                      <b>{activeOngoingJob.deliveryPin}</b>
                    </button>
                  )}
                </div>
              )}

              {activeOngoingJob.status === 'requested' && (
                <button
                  type="button"
                  className="ary-cancel-search-btn"
                  onClick={() => setCancelTargetJobId(activeOngoingJob.id)}
                >
                  <Ban size={14} /> Cancel Ride Search
                </button>
              )}
            </div>
          )}

          {/* Route Builder Card */}
          <div className="mobility-form-header" style={{ marginBottom: 4 }}>
            <b>
              {mode === 'food' ? <Utensils size={16} /> : mode === 'parcel' ? <PackageCheck size={16} /> : <Car size={16} />}
              <span>
                {mode === 'food'
                  ? 'Shop / Restaurant Delivery'
                  : mode === 'parcel'
                    ? 'Express Parcel Courier'
                    : isInitialWhereToStep
                      ? 'Where to?'
                      : 'Confirm Your Ride'}
              </span>
            </b>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              {mode !== 'food' && (
                <>
                  <button type="button" className="ary-swap-btn" onClick={useCurrentLocation} disabled={gpsBusy}>
                    <Navigation size={12} className={gpsBusy ? 'spin' : ''} /> {gpsBusy ? '...' : 'GPS'}
                  </button>
                  {!isInitialWhereToStep && (
                    <button type="button" className="ary-swap-btn" onClick={swapLocations} title="Swap pickup and drop-off">
                      <ArrowUpDown size={12} />
                    </button>
                  )}
                </>
              )}
              {fareEstimate ? (
                <Badge variant="success" dot={false}>
                  {fareEstimate.distanceKm} km · ~{fareEstimate.etaMinutes}m
                </Badge>
              ) : estimatingFare ? (
                <Badge variant="neutral" dot={false}>Calculating...</Badge>
              ) : null}
            </div>
          </div>

          {mode === 'food' ? (
            <div className="ary-sheet-fields">
              <p className="mobility-hint-text">
                Place a grocery or food order first, then enter the order reference to dispatch a nearby courier.
              </p>
              <Input
                label="Food Shop Order Reference"
                required={true}
                value={form.orderReference}
                onChange={e => change('orderReference', e.target.value)}
                placeholder="Paste order booking ID"
              />
              <Input
                label="Restaurant / Shop Name"
                required={true}
                value={form.restaurantName}
                onChange={e => change('restaurantName', e.target.value)}
                placeholder="Shop or restaurant name"
              />
              <AddressAutocompleteField
                label="Pickup Shop"
                required={true}
                value={form.pickupAddress}
                initialCoords={pickupCoords || gps}
                onChange={val => change('pickupAddress', val)}
                onSelectLocation={({ address, coords }) => {
                  change('pickupAddress', address);
                  setPickupCoords(coords);
                }}
                placeholder="Search shop or tap map"
              />
              <AddressAutocompleteField
                label="Drop-off Address"
                required={true}
                value={form.dropoffAddress}
                initialCoords={dropoffCoords || gps}
                onChange={val => change('dropoffAddress', val)}
                onSelectLocation={({ address, coords }) => {
                  change('dropoffAddress', address);
                  setDropoffCoords(coords);
                }}
                placeholder="Search delivery location or tap map"
              />
            </div>
          ) : isInitialWhereToStep ? (
            <div className="ary-step1-sheet">
              <button
                type="button"
                className="ary-step1-pickup-pill"
                onClick={() => setEditingPickup(true)}
              >
                <span className="ary-inline-dot pickup" />
                <span className="ary-step1-pickup-text">
                  From: <b>{form.pickup || 'Tap GPS or edit pickup'}</b>
                </span>
                <small>Edit</small>
              </button>

              <div className="ary-step1-whereto-input">
                <AddressAutocompleteField
                  label=""
                  flat={true}
                  hideIcon={true}
                  enableGps={false}
                  enableMapPicker={false}
                  required={true}
                  value={form.destination}
                  initialCoords={dropoffCoords || gps}
                  onChange={val => {
                    change('destination', val);
                    if (!String(val || '').trim()) setDropoffCoords(null);
                  }}
                  onSelectLocation={({ address, coords }) => {
                    change('destination', address);
                    setDropoffCoords(coords);
                  }}
                  placeholder="🔍  Where to? Search town or street"
                />
              </div>

              {latestUnratedCompletedJob && !activeOngoingJob && (
                <div className="ary-trip-rating-card" role="region" aria-label="Rate your recent trip">
                  <div className="ary-rating-head">
                    <div>
                      <b>Rate {latestUnratedCompletedJob.driverName || 'your driver'}</b>
                      <small>{latestUnratedCompletedJob.destinationAddress || 'Recent completed trip'}</small>
                    </div>
                    <div className="ary-rating-stars">
                      {[1, 2, 3, 4, 5].map(star => (
                        <button
                          key={star}
                          type="button"
                          className={`ary-star-btn ${ratingStars >= star ? 'active' : ''}`}
                          onClick={() => setRatingStars(star)}
                          aria-label={`Rate ${star} stars`}
                        >
                          <Star size={18} fill={ratingStars >= star ? '#f59e0b' : 'none'} />
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="ary-rating-submit-row">
                    <input
                      type="text"
                      className="ary-rating-comment-input"
                      value={ratingComment}
                      onChange={e => setRatingComment(e.target.value)}
                      placeholder="Optional compliment or feedback"
                    />
                    <Button type="button" size="sm" variant="primary" loading={ratingBusy} onClick={() => submitTripRating(latestUnratedCompletedJob.id)}>
                      Submit
                    </Button>
                  </div>
                </div>
              )}

              <div className="ary-saved-places-strip" aria-label="Saved places">
                <button
                  type="button"
                  className="ary-saved-place-chip"
                  onClick={() => {
                    if (savedPlaces.home) {
                      change('destination', savedPlaces.home.label);
                      setDropoffCoords(savedPlaces.home.coords);
                    } else if (pickupCoords || gps) {
                      savePlaceShortcut('home', form.pickup || 'Saved Home', pickupCoords || gps);
                    }
                  }}
                >
                  <Home size={13} />
                  <span>{savedPlaces.home ? `Home · ${savedPlaces.home.label.split(',')[0]}` : '+ Set Home'}</span>
                </button>
                <button
                  type="button"
                  className="ary-saved-place-chip"
                  onClick={() => {
                    if (savedPlaces.work) {
                      change('destination', savedPlaces.work.label);
                      setDropoffCoords(savedPlaces.work.coords);
                    } else if (pickupCoords || gps) {
                      savePlaceShortcut('work', form.pickup || 'Saved Work', pickupCoords || gps);
                    }
                  }}
                >
                  <Briefcase size={13} />
                  <span>{savedPlaces.work ? `Work · ${savedPlaces.work.label.split(',')[0]}` : '+ Set Work'}</span>
                </button>
              </div>

              <div className="ary-step1-places-list" aria-label="Popular Sri Lanka destinations">
                {quickDestinations.slice(0, 4).map(loc => (
                  <button
                    key={loc.query}
                    type="button"
                    className="ary-place-row-btn"
                    onClick={() => {
                      change('destination', `${loc.name}, ${loc.city}`);
                      setDropoffCoords(loc.coords);
                    }}
                  >
                    <span className="ary-place-row-icon"><MapPin size={15} /></span>
                    <span className="ary-place-row-copy">
                      <b>{loc.name}</b>
                      <small>{loc.city}, Sri Lanka</small>
                    </span>
                    <ArrowRight size={15} className="ary-place-row-arrow" />
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="ary-pickme-route-stack">
              <div className="ary-route-connector-bar minimal">
                <div className="ary-route-timeline" aria-hidden="true">
                  <span className="ary-tl-dot pickup" />
                  <span className="ary-tl-line" />
                  <span className="ary-tl-dot dropoff" />
                </div>
                <div className="ary-route-inputs">
                  <AddressAutocompleteField
                    label=""
                    flat={true}
                    hideIcon={true}
                    enableGps={false}
                    enableMapPicker={false}
                    required={true}
                    value={form.pickup}
                    initialCoords={pickupCoords || gps}
                    onChange={val => {
                      change('pickup', val);
                      if (!String(val || '').trim()) setPickupCoords(null);
                    }}
                    onSelectLocation={({ address, coords }) => {
                      change('pickup', address);
                      setPickupCoords(coords);
                      setEditingPickup(false);
                    }}
                    placeholder="Pickup location"
                  />

                  <AddressAutocompleteField
                    label=""
                    flat={true}
                    hideIcon={true}
                    enableGps={false}
                    enableMapPicker={false}
                    required={true}
                    value={form.destination}
                    initialCoords={dropoffCoords || gps}
                    onChange={val => {
                      change('destination', val);
                      if (!String(val || '').trim()) setDropoffCoords(null);
                    }}
                    onSelectLocation={({ address, coords }) => {
                      change('destination', address);
                      setDropoffCoords(coords);
                    }}
                    placeholder={mode === 'parcel' ? 'Drop-off destination' : 'Where to?'}
                  />
                </div>
              </div>

              {/* PickMe-style Horizontal Vehicle Selector (Ride & Parcel Courier) */}
              {(mode === 'ride' || mode === 'parcel') && (
                <div className="ary-vehicle-tier-section">
                  <div className="ary-vehicle-tier-heading">
                    <span>{mode === 'parcel' ? 'Choose courier vehicle' : 'Choose your ride'}</span>
                    <small>
                      {fareEstimate
                        ? `${fareEstimate.distanceKm} km distance tariff`
                        : dropoffCoords && !(pickupCoords || gps)
                          ? 'Tap GPS or pickup location'
                          : 'Pick destination for live fare'}
                    </small>
                  </div>

                  <div className="ary-vehicle-tier-grid" role="radiogroup" aria-label="Select vehicle type">
                    {DEFAULT_VEHICLE_TIERS.map(tier => {
                      const liveOption = vehicleOptions.find(opt => opt.id === tier.id);
                      const isSelected = selectedVehicle === tier.id;
                      const maxSeats = tier.capacity;
                      const tierMin = mode === 'parcel' ? tier.parcelMinLkr : tier.minLkr;
                      const tierPerKm = liveOption?.perKmRate ?? (mode === 'parcel' ? tier.parcelPerKmRate : tier.perKmRate);
                      return (
                        <button
                          key={tier.id}
                          type="button"
                          role="radio"
                          aria-checked={isSelected}
                          className={`ary-vehicle-card ${isSelected ? 'selected' : ''}`}
                          onClick={() => {
                            setSelectedVehicle(tier.id);
                            if (Number(form.passengerCount) > maxSeats) {
                              change('passengerCount', String(maxSeats));
                            }
                          }}
                        >
                          <div className="ary-vehicle-top">
                            <span className="ary-vehicle-emoji" aria-hidden="true">{tier.emoji}</span>
                            <span className="ary-vehicle-eta">~{liveOption?.etaMinutes || tier.etaMinutes}m</span>
                          </div>
                          <b className="ary-vehicle-name">{tier.label}</b>
                          <span className="ary-vehicle-cap">
                            <Users size={11} /> {tier.capacity}
                          </span>
                          <div className="ary-vehicle-fare">
                            {liveOption?.fareLkr
                              ? `LKR ${Number(liveOption.fareLkr).toLocaleString()}`
                              : `From ${tierMin}`}
                          </div>
                          <small className="ary-vehicle-rate-meta">
                            {liveOption?.distanceKm
                              ? `${liveOption.distanceKm} km · ${tierPerKm}/km`
                              : `+ LKR ${tierPerKm}/km`}
                          </small>
                        </button>
                      );
                    })}
                  </div>

                  {fareEstimate && selectedTierInfo?.fareLkr && (
                    <div className="ary-fare-breakdown-strip" role="status" aria-live="polite">
                      <span>
                        <b>{fareEstimate.distanceKm} km</b> · {selectedTierInfo.label} (Base LKR {Number(selectedTierInfo.baseFare).toLocaleString()} + LKR {Number(selectedTierInfo.perKmRate).toLocaleString()}/km)
                        {promoMeta?.applied && (
                          <em className="ary-promo-badge"> · {promoMeta.code} -LKR {promoMeta.discountLkr}</em>
                        )}
                      </span>
                      <b>
                        {selectedTierInfo.originalFareLkr && selectedTierInfo.originalFareLkr > selectedTierInfo.fareLkr && (
                          <s className="ary-fare-strike">LKR {Number(selectedTierInfo.originalFareLkr).toLocaleString()}</s>
                        )}{' '}
                        LKR {Number(selectedTierInfo.fareLkr).toLocaleString()}
                      </b>
                    </div>
                  )}

                  {mode === 'ride' && (
                    <div className="ary-promo-row">
                      <Tag size={13} />
                      <input
                        type="text"
                        className="ary-promo-input"
                        value={promoCodeInput}
                        onChange={e => setPromoCodeInput(e.target.value.toUpperCase())}
                        placeholder="Promo (ARY50 / WELCOME100)"
                        aria-label="Promo code"
                      />
                      {appliedPromo ? (
                        <button
                          type="button"
                          className="ary-promo-chip-btn active"
                          onClick={() => {
                            setAppliedPromo('');
                            setPromoCodeInput('');
                            setPromoMeta(null);
                          }}
                        >
                          Remove {appliedPromo}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="ary-promo-chip-btn"
                          onClick={() => {
                            const code = promoCodeInput.trim().toUpperCase() || 'ARY50';
                            setPromoCodeInput(code);
                            setAppliedPromo(code);
                          }}
                        >
                          {promoCodeInput.trim() ? 'Apply' : 'Use ARY50'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {mode === 'parcel' && (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-3)' }}>
                    <Input
                      label="Sender Contact"
                      required={true}
                      type="tel"
                      value={form.pickupContact}
                      onChange={e => change('pickupContact', e.target.value)}
                      placeholder="07X XXX XXXX"
                    />
                    <Input
                      label="Recipient Contact"
                      required={true}
                      type="tel"
                      value={form.recipientContact}
                      onChange={e => change('recipientContact', e.target.value)}
                      placeholder="07X XXX XXXX"
                    />
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-3)' }}>
                    <Select
                      label="Parcel Type"
                      value={form.parcelType}
                      onChange={e => change('parcelType', e.target.value)}
                      options={[
                        { value: 'document', label: 'Document' },
                        { value: 'small', label: 'Small Box (< 2kg)' },
                        { value: 'standard', label: 'Standard Parcel' },
                        { value: 'fragile', label: 'Fragile Package' }
                      ]}
                    />
                    <Input
                      label="Weight (kg)"
                      type="number"
                      min="0.1"
                      max="50"
                      step="0.1"
                      value={form.weightKg}
                      onChange={e => change('weightKg', e.target.value)}
                    />
                  </div>
                </>
              )}
            </div>
          )}

          {mode === 'ride' && !isInitialWhereToStep && (
            <div className="ary-ride-meta-toggle">
              <button
                type="button"
                className="ary-swap-btn"
                onClick={() => setShowRideOptions(v => !v)}
              >
                <Users size={12} />
                <span>{form.passengerCount} {Number(form.passengerCount) === 1 ? 'Seat' : 'Seats'}{form.notes ? ' · Note' : ''} · Options</span>
              </button>
              <span className="ary-cash-micro">
                <ShieldCheck size={13} /> Cash · 6-digit PIN
              </span>
            </div>
          )}

          {mode === 'ride' && !isInitialWhereToStep && showRideOptions && (
            <div className="ary-ride-extras-row">
              <Select
                label="Passengers"
                value={form.passengerCount}
                onChange={e => change('passengerCount', e.target.value)}
                options={Array.from({ length: selectedTierInfo.capacity || 4 }, (_, idx) => ({
                  value: String(idx + 1),
                  label: `${idx + 1} ${idx === 0 ? 'Passenger' : 'Passengers'}`
                }))}
              />
              <Input
                label="Landmark Note"
                value={form.notes}
                onChange={e => change('notes', e.target.value)}
                placeholder="e.g. Near yellow gate"
              />
            </div>
          )}

          {mode !== 'ride' && (
            <>
              <Input
                label="Driver Notes (Optional)"
                value={form.notes}
                onChange={e => change('notes', e.target.value)}
                placeholder="e.g. Gate code, landmark, call on arrival"
              />
              <div className="ary-cash-strip">
                <ShieldCheck size={15} />
                <span>
                  Cash on completion · 6-digit handoff PIN protects every trip.
                </span>
              </div>
            </>
          )}

          {message && (
            <div role="status" aria-live="polite" className={`ds-toast ${message.includes('created') ? 'ds-toast-success' : 'ds-toast-info'}`} style={{ width: '100%' }}>
              <span>{message}</span>
            </div>
          )}

          {!isInitialWhereToStep && (
            <Button
              variant="primary"
              size="lg"
              type="submit"
              fullWidth={true}
              loading={busy}
              iconRight={ArrowRight}
            >
              {busy
                ? 'Finding Nearby Drivers...'
                : mode === 'food'
                  ? 'Find Delivery Driver'
                  : mode === 'parcel'
                    ? (selectedTierInfo.fareLkr
                        ? `Book ${selectedTierInfo.label} Courier · LKR ${Number(selectedTierInfo.fareLkr).toLocaleString()} (Cash)`
                        : `Dispatch ${selectedTierInfo.label} Courier`)
                    : selectedTierInfo.fareLkr
                      ? `Book ${selectedTierInfo.label} · LKR ${Number(selectedTierInfo.fareLkr).toLocaleString()} (Cash)`
                      : `Request ${selectedTierInfo.label} Now`}
            </Button>
          )}
        </form>
      </div>

      {/* Full History & Requests Feed */}
      {currentUser?.token && (!fullScreenRide || showHistoryDrawer) && (
        <section className="active-mobility-feed customer-mobility-requests" aria-labelledby="active-mobility-title">
          <div className="section-heading" style={{ marginTop: 'var(--space-8)' }}>
            <div>
              <div className="eyebrow">TRIP &amp; DELIVERY HISTORY</div>
              <h3 id="active-mobility-title">Ride &amp; Delivery Requests ({myJobs.length})</h3>
            </div>
            <Button variant="outline" size="sm" icon={RefreshCw} onClick={refreshJobs}>
              Refresh Status
            </Button>
          </div>

          {jobsError && (
            <div className="ds-toast ds-toast-error" style={{ marginBottom: 'var(--space-4)' }}>
              <span>{jobsError}</span>
            </div>
          )}

          {myJobs.length > 0 ? (
            <div className="mobility-jobs-list">
              {myJobs.map(job => {
                const isRequested = job.status === 'requested';
                const stepIndex = getJobStep(job);
                const displayFare = Number(job.cashCollectedAmount || job.cashAmount || job.estimatedFareLkr || 0);

                return (
                  <div key={job.id} className="mobility-job-card">
                    <div className="mobility-job-top">
                      <div>
                        <b className="mobility-job-title">
                          {job.vehicleLabel ? `${job.vehicleLabel} · ` : ''}
                          {job.serviceType === 'food_delivery' ? 'Food Delivery' : job.serviceType === 'parcel_delivery' ? 'Parcel Courier' : 'Ride Trip'}
                        </b>
                        <span className="mobility-job-id">
                          Ref: #{String(job.id).slice(0, 8)}
                          {job.distanceKm ? ` · ${job.distanceKm} km` : ''}
                        </span>
                      </div>
                      <Badge variant={['completed', 'delivered'].includes(job.status) ? 'success' : ['in_progress', 'in_transit'].includes(job.status) ? 'brand' : 'warning'}>
                        {String(job.status || 'requested').replaceAll('_', ' ')}
                      </Badge>
                    </div>

                    <div style={{ margin: '14px 0' }}>
                      <Stepper
                        steps={['Broadcasted', 'Driver Assigned', 'In Transit', 'Completed']}
                        currentStep={stepIndex}
                      />
                    </div>

                    <div className="mobility-route-box">
                      <div className="route-point">
                        <MapPin size={15} className="pickup-pin" />
                        <span><b>Pickup:</b> {job.pickupAddress || 'Pickup address unavailable'}</span>
                      </div>
                      <div className="route-point">
                        <MapPin size={15} className="dest-pin" />
                        <span><b>Drop-off:</b> {job.destinationAddress || 'Destination address unavailable'}</span>
                      </div>
                    </div>

                    {job.driverName && (
                      <div className="driver-assigned-strip">
                        <User size={15} />
                        <span>
                          Assigned Driver: <b>{job.driverName}</b>
                          {job.driverEtaMinutes ? ` · ~${job.driverEtaMinutes} min away` : ''}
                          {job.driverPhone ? ` (${job.driverPhone})` : ''}
                        </span>
                      </div>
                    )}

                    <div role="status" style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', flexWrap: 'wrap', margin: '10px 0', padding: '9px 11px', borderRadius: 9, background: 'var(--color-surface-subtle, #f8fafc)', border: '1px solid var(--color-border-subtle, #e2e8f0)' }}>
                      <span style={{ fontSize: '0.78rem', color: 'var(--color-neutral-700, #334155)' }}>
                        {displayFare > 0 ? `Agreed Cash Fare: LKR ${displayFare.toLocaleString('en-LK')}` : 'Cash only · Pay the driver at completion'}
                      </span>
                      <Badge variant={job.paymentStatus === 'cash_collected' ? 'success' : 'warning'} dot={false}>
                        {job.paymentStatus === 'cash_collected'
                          ? `Cash received · LKR ${Number(job.cashCollectedAmount || displayFare || 0).toLocaleString('en-LK')}`
                          : 'Cash due'}
                      </Badge>
                    </div>

                    {(job.startPin || job.pickupPin || job.deliveryPin) && !['completed', 'delivered', 'cancelled'].includes(job.status) && (
                      <div className="pin-handoff-card">
                        <div className="pin-card-header">
                          <ShieldCheck size={16} />
                          <span>Handoff Verification PINs (Share ONLY at Handover)</span>
                        </div>
                        <div className="pin-card-items">
                          {job.startPin && (
                            <div className="pin-pill-box">
                              <span className="pin-type">Trip Start PIN</span>
                              <span className="pin-code">{job.startPin}</span>
                              <button type="button" className="pin-copy-btn" onClick={() => copyPinToClipboard(job.startPin, 'Trip Start')} aria-label="Copy start PIN">
                                {copiedPin === job.startPin ? <Check size={14} /> : <Copy size={14} />}
                              </button>
                            </div>
                          )}
                          {job.pickupPin && (
                            <div className="pin-pill-box">
                              <span className="pin-type">Pickup PIN</span>
                              <span className="pin-code">{job.pickupPin}</span>
                              <button type="button" className="pin-copy-btn" onClick={() => copyPinToClipboard(job.pickupPin, 'Pickup')} aria-label="Copy pickup PIN">
                                {copiedPin === job.pickupPin ? <Check size={14} /> : <Copy size={14} />}
                              </button>
                            </div>
                          )}
                          {job.deliveryPin && (
                            <div className="pin-pill-box">
                              <span className="pin-type">Delivery Release PIN</span>
                              <span className="pin-code">{job.deliveryPin}</span>
                              <button type="button" className="pin-copy-btn" onClick={() => copyPinToClipboard(job.deliveryPin, 'Delivery')} aria-label="Copy delivery PIN">
                                {copiedPin === job.deliveryPin ? <Check size={14} /> : <Copy size={14} />}
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {isRequested && (
                      <div style={{ marginTop: 'var(--space-3)' }}>
                        <Button variant="ghost" size="sm" icon={Ban} onClick={() => setCancelTargetJobId(job.id)}>
                          Cancel Unassigned Request
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : !jobsError ? (
            <EmptyState icon={Sparkles} title="No ride or delivery requests yet" description="Book a Tuk, Bike, Mini, Car or Parcel courier above to track your trips live." />
          ) : null}
        </section>
      )}

      <ConfirmDialog
        isOpen={Boolean(cancelTargetJobId)}
        onClose={() => setCancelTargetJobId(null)}
        title="Cancel Trip / Delivery Request"
        message="Are you sure you want to cancel this request? Nearby drivers will no longer receive this dispatch."
        confirmLabel="Yes, Cancel Request"
        isDanger={true}
        onConfirm={() => {
          if (cancelTargetJobId) cancelRequest(cancelTargetJobId);
        }}
      />
    </section>
  );
}
