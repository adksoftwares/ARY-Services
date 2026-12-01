import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bike,
  Utensils,
  MapPin,
  ArrowRight,
  PackageCheck,
  CarFront,
  Navigation,
  Copy,
  Check,
  ShieldCheck,
  AlertCircle,
  Clock,
  User,
  Car,
  Ban,
  RefreshCw,
  Info
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { API_BASE } from '../../config';
import { subscribeToAppEvents } from '../../utils/events';
import { Button, Input, Select, Badge, SegmentedControl, Card, Stepper, ConfirmDialog, EmptyState } from '../../design-system';
import AddressAutocompleteField from '../common/AddressAutocompleteField';

export default function MobilityServices({ onNotice }) {
  const { currentUser, openAuthModal } = useAuth();
  const [mode, setMode] = useState('food'); // 'food' | 'ride' | 'parcel'
  const [form, setForm] = useState({
    orderReference: '',
    restaurantName: '',
    pickupAddress: '',
    dropoffAddress: '',
    pickup: '',
    destination: '',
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
  const [gps, setGps] = useState(null);
  const [pickupCoords, setPickupCoords] = useState(null);
  const [dropoffCoords, setDropoffCoords] = useState(null);
  const [gpsBusy, setGpsBusy] = useState(false);
  const [myJobs, setMyJobs] = useState([]);
  const [jobsError, setJobsError] = useState('');
  const [cancelTargetJobId, setCancelTargetJobId] = useState(null);
  const jobsRequestRef = useRef(0);

  const change = (key, value) => setForm(old => ({ ...old, [key]: value }));

  const refreshJobs = useCallback(async () => {
    const requestId = ++jobsRequestRef.current;
    if (!currentUser?.token) { setMyJobs([]); setJobsError(''); return; }
    try {
      const response = await fetch(API_BASE + '/my-mobility-jobs', {
        headers: { Authorization: 'Bearer ' + currentUser.token }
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

  useEffect(() => {
    refreshJobs();
    return () => { jobsRequestRef.current += 1; };
  }, [refreshJobs]);

  useEffect(() => {
    if (!currentUser?.token) return undefined;
    const refresh = () => refreshJobs();
    return subscribeToAppEvents(currentUser?.token, {
      'driver:job_created': refresh,
      'driver:job_updated': refresh,
      'driver:presence_updated': refresh
    });
  }, [currentUser?.token, refreshJobs]);

  async function cancelRequest(jobId) {
    if (!jobId || !currentUser?.token) return;
    try {
      const response = await fetch(API_BASE + '/my-mobility-jobs/' + encodeURIComponent(jobId) + '/cancel', {
        method: 'PATCH',
        headers: { Authorization: 'Bearer ' + currentUser.token }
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
    navigator.geolocation.getCurrentPosition(position => {
      setGps({ lat: position.coords.latitude, lng: position.coords.longitude, accuracyM: position.coords.accuracy });
      setGpsBusy(false);
      setMessage('GPS coordinates attached.');
    }, error => {
      setGpsBusy(false);
      setMessage(error.code === 1 ? 'Location permission was denied.' : 'Could not read GPS location.');
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 });
  }

  function copyPinToClipboard(pin, label) {
    navigator.clipboard?.writeText(pin);
    setCopiedPin(pin);
    onNotice?.(`Copied ${label} PIN: ${pin}`);
    setTimeout(() => setCopiedPin(null), 2500);
  }

  async function submit(e) {
    e.preventDefault();
    if (!currentUser?.token) { openAuthModal('login'); return; }
    setBusy(true);
    setMessage('');

    const endpoint = mode === 'food' ? '/food-deliveries' : mode === 'parcel' ? '/parcels' : '/ride-trips';
    const effectivePickup = pickupCoords || gps;
    const effectiveDropoff = dropoffCoords || gps;
    const payload = mode === 'food'
      ? { orderReference: form.orderReference.trim(), restaurantName: form.restaurantName.trim(), pickupAddress: form.pickupAddress.trim(), dropoffAddress: form.dropoffAddress.trim(), pickupLat: effectivePickup?.lat, pickupLng: effectivePickup?.lng, destinationLat: effectiveDropoff?.lat, destinationLng: effectiveDropoff?.lng, notes: form.notes.trim() }
      : mode === 'parcel'
      ? { pickupAddress: form.pickup.trim(), destinationAddress: form.destination.trim(), pickupContact: form.pickupContact.trim(), recipientContact: form.recipientContact.trim(), parcelType: form.parcelType, weightKg: Number(form.weightKg), pickupLat: effectivePickup?.lat, pickupLng: effectivePickup?.lng, destinationLat: effectiveDropoff?.lat, destinationLng: effectiveDropoff?.lng, notes: form.notes.trim() }
      : { pickupAddress: form.pickup.trim(), destinationAddress: form.destination.trim(), pickupLat: effectivePickup?.lat, pickupLng: effectivePickup?.lng, destinationLat: effectiveDropoff?.lat, destinationLng: effectiveDropoff?.lng, passengerCount: Number(form.passengerCount), notes: form.notes.trim() };

    try {
      const res = await fetch(API_BASE + endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + currentUser.token },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not submit request.');
      if (!data.job || data.job.id === null || data.job.id === undefined) throw new Error('The server did not confirm the request. Refresh your requests before trying again.');

      setMessage(`Request created successfully (ID: #${String(data.job.id).slice(0, 8)})`);
      setForm(old => ({
        ...old,
        orderReference: '',
        restaurantName: '',
        pickupAddress: '',
        dropoffAddress: '',
        pickup: '',
        destination: '',
        notes: ''
      }));
      setPickupCoords(null);
      setDropoffCoords(null);
      setGps(null);
      await refreshJobs();
      onNotice?.('Your mobility request was created. Driver assignment status is shown in your requests.');
    } catch (err) {
      setMessage(err.message);
    } finally {
      setBusy(false);
    }
  }

  const getJobStep = (job) => {
    if (job.status === 'completed') return 3;
    if (job.status === 'in_progress') return 2;
    if (job.assignedDriverId || job.driverName) return 1;
    return 0; // requested
  };

  return (
    <section className="services-section customer-mobility-experience" id="mobility-services" aria-labelledby="mobility-heading">
      <div className="section-heading">
        <div>
          <div className="eyebrow">DEDICATED MOBILITY FLEETS</div>
          <h2 id="mobility-heading">Rides, Food & Parcel Delivery</h2>
        </div>
        <span className="section-note">Ride and delivery requests</span>
      </div>

      <div style={{ marginBottom: 'var(--space-6)' }}>
        <SegmentedControl
          options={[
            { id: 'food', label: 'Food Delivery', icon: Utensils },
            { id: 'ride', label: 'Ride Service', icon: CarFront },
            { id: 'parcel', label: 'Parcel Courier', icon: PackageCheck }
          ]}
          value={mode}
          onChange={setMode}
          aria-label="Select Mobility Service Type"
        />
      </div>

      <div className="mobility-grid-layout customer-mobility-layout">
        {/* Form Column */}
        <form onSubmit={submit} className="mobility-form-card customer-mobility-form">
          <div className="mobility-form-header">
            <b>
              {mode === 'food' ? <Utensils size={18} /> : mode === 'parcel' ? <PackageCheck size={18} /> : <Car size={18} />}
              <span>{mode === 'food' ? 'Food Delivery Driver Request' : mode === 'parcel' ? 'Parcel Courier Request' : 'On-Demand Ride Request'}</span>
            </b>
            <Badge variant="neutral" dot={false}>
              Fare shown after request review
            </Badge>
          </div>

          <div className="fare-estimate-notice">
            <Info size={14} />
            <span>A final fare is confirmed with the assigned driver. Pay the agreed amount in cash when the trip or delivery is complete. Card and online payments are not accepted.</span>
          </div>

          {mode === 'food' && (
            <>
              <p className="mobility-hint-text">
                Place a grocery or shop order first. Once accepted, enter the booking ID to dispatch a dedicated shop & grocery delivery driver.
              </p>
              <Input
                label="Food Shop Order Reference"
                required={true}
                value={form.orderReference}
                onChange={e => change('orderReference', e.target.value)}
                placeholder="Paste order booking ID"
              />
              <Input
                label="Restaurant / Food Shop Name"
                required={true}
                value={form.restaurantName}
                onChange={e => change('restaurantName', e.target.value)}
                placeholder="Restaurant name"
              />
              <AddressAutocompleteField
                label="Pickup Address"
                required={true}
                value={form.pickupAddress}
                initialCoords={pickupCoords || gps}
                onChange={val => change('pickupAddress', val)}
                onSelectLocation={({ address, coords }) => {
                  change('pickupAddress', address);
                  setPickupCoords(coords);
                }}
                placeholder="Search restaurant location or pick on map"
              />
              <AddressAutocompleteField
                label="Delivery Address"
                required={true}
                value={form.dropoffAddress}
                initialCoords={dropoffCoords || gps}
                onChange={val => change('dropoffAddress', val)}
                onSelectLocation={({ address, coords }) => {
                  change('dropoffAddress', address);
                  setDropoffCoords(coords);
                }}
                placeholder="Search delivery address or pick on map"
              />
            </>
          )}

          {mode === 'parcel' && (
            <>
              <AddressAutocompleteField
                label="Pickup Address"
                required={true}
                value={form.pickup}
                initialCoords={pickupCoords || gps}
                onChange={val => change('pickup', val)}
                onSelectLocation={({ address, coords }) => {
                  change('pickup', address);
                  setPickupCoords(coords);
                }}
                placeholder="Search sender pickup address or pick on map"
              />
              <AddressAutocompleteField
                label="Drop-off Address"
                required={true}
                value={form.destination}
                initialCoords={dropoffCoords || gps}
                onChange={val => change('destination', val)}
                onSelectLocation={({ address, coords }) => {
                  change('destination', address);
                  setDropoffCoords(coords);
                }}
                placeholder="Search recipient address or pick on map"
              />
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

          {mode === 'ride' && (
            <>
              <AddressAutocompleteField
                label="Pickup Location"
                required={true}
                value={form.pickup}
                initialCoords={pickupCoords || gps}
                onChange={val => change('pickup', val)}
                onSelectLocation={({ address, coords }) => {
                  change('pickup', address);
                  setPickupCoords(coords);
                }}
                placeholder="Search pickup spot or pick on map"
              />
              <AddressAutocompleteField
                label="Destination Location"
                required={true}
                value={form.destination}
                initialCoords={dropoffCoords || gps}
                onChange={val => change('destination', val)}
                onSelectLocation={({ address, coords }) => {
                  change('destination', address);
                  setDropoffCoords(coords);
                }}
                placeholder="Search destination or pick on map"
              />
              <Select
                label="Number of Passengers"
                value={form.passengerCount}
                onChange={e => change('passengerCount', e.target.value)}
                options={[
                  { value: '1', label: '1 Passenger' },
                  { value: '2', label: '2 Passengers' },
                  { value: '3', label: '3 Passengers' },
                  { value: '4', label: '4 Passengers' }
                ]}
              />
            </>
          )}

          <div className="gps-location-bar">
            <span className="gps-accuracy-label">
              {gps ? `GPS Attached (±${Math.round(gps.accuracyM || 0)} m accuracy)` : 'GPS coordinates are optional.'}
            </span>
            <Button
              variant="outline"
              size="sm"
              icon={Navigation}
              onClick={useCurrentLocation}
              loading={gpsBusy}
            >
              {gps ? 'Refresh GPS' : 'Attach GPS'}
            </Button>
          </div>

          <Input
            label="Driver Notes (Optional)"
            value={form.notes}
            onChange={e => change('notes', e.target.value)}
            placeholder="e.g. Near yellow gate, call on arrival"
          />

          {message && (
            <div role="status" aria-live="polite" className={`ds-toast ${message.includes('created') ? 'ds-toast-success' : 'ds-toast-info'}`} style={{ width: '100%' }}>
              <span>{message}</span>
            </div>
          )}

          <Button
            variant="primary"
            size="lg"
            type="submit"
            fullWidth={true}
            loading={busy}
            iconRight={ArrowRight}
          >
            {busy ? 'Broadcasting...' : mode === 'food' ? 'Find Delivery Driver' : mode === 'parcel' ? 'Dispatch Parcel Driver' : 'Request Ride Driver'}
          </Button>
        </form>

        {/* Side Info Column */}
        <div className="mobility-info-sidebar">
          <div className="mobility-info-header">
            <div className="info-icon-badge">
              {mode === 'food' ? <Utensils size={24} /> : mode === 'parcel' ? <PackageCheck size={24} /> : <CarFront size={24} />}
            </div>
            <h3>{mode === 'food' ? 'Food Delivery Network' : mode === 'parcel' ? 'Direct Courier Fleet' : 'On-Demand Rides'}</h3>
          </div>

          <p className="mobility-info-body">
            {mode === 'food'
              ? 'Submit your pickup and delivery details. Driver assignment and request progress will appear in your request list.'
              : mode === 'parcel'
              ? 'Submit sender, recipient and parcel details. Any handoff verification details will be shown when available for your request.'
              : 'Enter your pickup, destination and passenger count. Confirm the fare and driver details shown for your request before travelling.'}
          </p>

          <div className="pin-security-callout">
            <ShieldCheck size={18} className="callout-icon" />
            <div>
              <b>Handoff Verification</b>
              <p>If a verification PIN is provided for your request, share it only at the relevant pickup or handoff step.</p>
            </div>
          </div>
        </div>
      </div>

      {/* Active Requests Feed with Live Status Stepper */}
      {currentUser?.token && (
        <section className="active-mobility-feed customer-mobility-requests" aria-labelledby="active-mobility-title">
          <div className="section-heading" style={{ marginTop: 'var(--space-8)' }}>
            <div>
              <div className="eyebrow">YOUR REQUEST STATUS</div>
              <h3 id="active-mobility-title">Ride & Delivery Requests ({myJobs.length})</h3>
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
              const isAssigned = Boolean(job.driverName);
              const isRequested = job.status === 'requested';
              const stepIndex = getJobStep(job);

              return (
                <div key={job.id} className="mobility-job-card">
                  <div className="mobility-job-top">
                    <div>
                      <b className="mobility-job-title">
                        {job.serviceType === 'food_delivery' ? 'Food Delivery' : job.serviceType === 'parcel_delivery' ? 'Parcel Courier' : 'Ride Trip'}
                      </b>
                      <span className="mobility-job-id">Ref: #{String(job.id).slice(0, 8)}</span>
                    </div>
                    <Badge variant={job.status === 'completed' ? 'success' : job.status === 'in_progress' ? 'brand' : 'warning'}>
                      {String(job.status || 'requested').replace('_', ' ')}
                    </Badge>
                  </div>

                  {/* Live Status Stepper */}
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
                      <span>Assigned Driver: <b>{job.driverName}</b> {job.driverPhone ? `(${job.driverPhone})` : ''}</span>
                    </div>
                  )}

                  <div role="status" style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', flexWrap: 'wrap', margin: '10px 0', padding: '9px 11px', borderRadius: 9, background: 'var(--color-surface-subtle, #f8fafc)', border: '1px solid var(--color-border-subtle, #e2e8f0)' }}>
                    <span style={{ fontSize: '0.78rem', color: 'var(--color-neutral-700, #334155)' }}>Cash only · Pay the driver at trip/delivery completion</span>
                    <Badge variant={job.paymentStatus === 'cash_collected' ? 'success' : 'warning'} dot={false}>{job.paymentStatus === 'cash_collected' ? `Cash received · LKR ${Number(job.cashCollectedAmount || 0).toLocaleString('en-LK')}` : 'Cash due'}</Badge>
                  </div>

                  {/* Big Copyable PIN Card (Shown only when PINs exist and relevant) */}
                  {(job.startPin || job.pickupPin || job.deliveryPin) && job.status !== 'completed' && (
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
                            <button
                              type="button"
                              className="pin-copy-btn"
                              onClick={() => copyPinToClipboard(job.startPin, 'Trip Start')}
                              aria-label="Copy start PIN"
                            >
                              {copiedPin === job.startPin ? <Check size={14} /> : <Copy size={14} />}
                            </button>
                          </div>
                        )}
                        {job.pickupPin && (
                          <div className="pin-pill-box">
                            <span className="pin-type">Pickup PIN</span>
                            <span className="pin-code">{job.pickupPin}</span>
                            <button
                              type="button"
                              className="pin-copy-btn"
                              onClick={() => copyPinToClipboard(job.pickupPin, 'Pickup')}
                              aria-label="Copy pickup PIN"
                            >
                              {copiedPin === job.pickupPin ? <Check size={14} /> : <Copy size={14} />}
                            </button>
                          </div>
                        )}
                        {job.deliveryPin && (
                          <div className="pin-pill-box">
                            <span className="pin-type">Delivery Release PIN</span>
                            <span className="pin-code">{job.deliveryPin}</span>
                            <button
                              type="button"
                              className="pin-copy-btn"
                              onClick={() => copyPinToClipboard(job.deliveryPin, 'Delivery')}
                              aria-label="Copy delivery PIN"
                            >
                              {copiedPin === job.deliveryPin ? <Check size={14} /> : <Copy size={14} />}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Cancel Button while Unassigned */}
                  {isRequested && (
                    <div style={{ marginTop: 'var(--space-3)' }}>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={Ban}
                        onClick={() => setCancelTargetJobId(job.id)}
                      >
                        Cancel Unassigned Request
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          ) : !jobsError ? (
            <EmptyState icon={CarFront} title="No ride or delivery requests yet" description="Your submitted ride, food delivery and parcel requests will appear here." />
          ) : null}
        </section>
      )}

      {/* Confirmation Dialog for Mobility Job Cancellation */}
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
