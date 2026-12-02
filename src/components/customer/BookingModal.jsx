import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  CheckCircle2,
  MapPin,
  ArrowRight,
  ArrowLeft,
  ShieldCheck,
  Calendar,
  Clock,
  FileText,
  Banknote,
  Check,
  AlertCircle,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { API_BASE } from '../../config';
import { Button, Input, Textarea, Stepper, Modal } from '../../design-system';
import AddressAutocompleteField from '../common/AddressAutocompleteField';

function toLocalDateInputValue(date) {
  const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return localDate.toISOString().slice(0, 10);
}

function isValidBookingDate(value) {
  if (typeof value !== 'string' || value.length !== 10 || value[4] !== '-' || value[7] !== '-') return false;
  const [year, month, day] = value.split('-').map(Number);
  if (![year, month, day].every(Number.isInteger)) return false;
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

export default function BookingModal({
  isOpen,
  onClose,
  provider,
  selectedCategory,
  initialAddress,
  onBookingSuccess
}) {
  const { currentUser, openAuthModal } = useAuth();
  const navigate = useNavigate();

  const getDefaultBookingDate = () => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    return toLocalDateInputValue(tomorrow);
  };

  const [step, setStep] = useState(1); // 1: Service/Problem -> 2: Date/Time -> 3: Address -> 4: Review -> 5: Success
  const [bookingAddress, setBookingAddress] = useState(() => initialAddress || currentUser?.location || '');
  const [bookingCoords, setBookingCoords] = useState(null);
  const [bookingDate, setBookingDate] = useState(getDefaultBookingDate);
  const [bookingTimeSlot, setBookingTimeSlot] = useState('Morning (9 AM - 12 PM)');
  const [bookingProblem, setBookingProblem] = useState('');
  const paymentMethod = 'cash';
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [createdBooking, setCreatedBooking] = useState(null);

  useEffect(() => {
    if (isOpen) {
      setStep(1);
      setError('');
      setCreatedBooking(null);
      setBookingProblem('');
      setBookingDate(getDefaultBookingDate());
      setBookingTimeSlot('Morning (9 AM - 12 PM)');
      setBookingCoords(null);
      setBookingAddress(initialAddress || currentUser?.location || '');
    }
  }, [isOpen, provider?.id, provider?.selectedService?.id]);

  if (!isOpen || !provider) return null;

  // Inline Validation for Each Step
  function canProceedNext() {
    if (step === 1) {
      return Boolean(bookingProblem.trim());
    }
    if (step === 2) {
      const today = toLocalDateInputValue(new Date());
      return isValidBookingDate(bookingDate) && bookingDate >= today && Boolean(bookingTimeSlot);
    }
    if (step === 3) {
      return Boolean(bookingAddress.trim());
    }
    return true;
  }

  function handleNextStep() {
    setError('');
    if (!canProceedNext()) {
      if (step === 1) setError('Please briefly describe the service required.');
      if (step === 2) setError('Please select a valid service date and time slot.');
      if (step === 3) setError('Please provide your service address.');
      return;
    }
    setStep(s => s + 1);
  }

  function handleClose() {
    setStep(1);
    setError('');
    setBookingProblem('');
    setBookingCoords(null);
    setCreatedBooking(null);
    if (onClose) onClose();
  }

  async function handleSubmitBooking() {
    if (isSubmitting) return;
    if (!provider?.id || !bookingProblem.trim() || !isValidBookingDate(bookingDate) || bookingDate < toLocalDateInputValue(new Date()) || !bookingTimeSlot || !bookingAddress.trim()) {
      setError('Please check the service details, valid date and time, and delivery address before confirming.');
      return;
    }
    if (!currentUser?.token) {
      if (onClose) onClose();
      if (openAuthModal) openAuthModal('login');
      return;
    }
    setIsSubmitting(true);
    setError('');

    try {
      const payload = {
        providerId: provider.id,
        categorySlug: provider.selectedService?.categorySlug || selectedCategory?.slug || provider.category || 'general',
        categoryName: provider.selectedService?.categoryName || selectedCategory?.name || provider.categoryName || 'General Service',
        serviceId: provider.selectedService?.id && provider.selectedService.id !== 'primary' ? provider.selectedService.id : undefined,
        serviceAddress: bookingAddress.trim(),
        serviceLat: bookingCoords?.lat,
        serviceLng: bookingCoords?.lng,
        bookingDate,
        bookingTime: bookingTimeSlot,
        problemDescription: bookingProblem.trim(),
        paymentMethod
      };

      const res = await fetch(`${API_BASE}/bookings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${currentUser.token}`
        },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || data.message || 'Failed to submit booking. Please try again.');
      }

      if (!data.booking || typeof data.booking !== 'object' || data.booking.id === null || data.booking.id === undefined || String(data.booking.id).trim() === '') {
        throw new Error('The server did not confirm a booking reference. Check My Bookings before submitting again.');
      }
      setCreatedBooking(data.booking);
      setBookingProblem('');
      setStep(5);
    } catch (err) {
      setError(err.message || 'Could not submit booking.');
    } finally {
      setIsSubmitting(false);
    }
  }
  const TIME_SLOTS = [
    'Morning (9 AM - 12 PM)',
    'Afternoon (1 PM - 5 PM)',
    'Evening (5 PM - 8 PM)',
    'Emergency (ASAP)'
  ];

  const STEP_TITLES = ['Describe Need', 'Date & Time', 'Address', 'Review & Pay'];

  const footerContent = step < 5 ? (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: 'var(--space-3)' }}>
      {step > 1 ? (
        <Button
          variant="secondary"
          size="md"
          icon={ArrowLeft}
          onClick={() => { setStep(s => s - 1); setError(''); }}
          disabled={isSubmitting}
        >
          Back
        </Button>
      ) : <div />}

      {step < 4 ? (
        <Button
          variant="primary"
          size="md"
          className="wizard-next-btn"
          onClick={handleNextStep}
        >
          Continue <ArrowRight size={15} />
        </Button>
      ) : (
        <Button
          variant="primary"
          size="lg"
          className="wizard-next-btn"
          loading={isSubmitting}
          onClick={handleSubmitBooking}
        >
          Confirm Booking Request
        </Button>
      )}
    </div>
  ) : null;

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title={step === 5 ? 'Booking Confirmed!' : `Book ${provider.fullName}`}
      isBottomSheet={true}
      size="md"
      footer={footerContent}
    >
      <div className="booking-wizard-content customer-booking-wizard">
        {/* Multi-step Progress Bar (Steps 1-4) */}
        {step < 5 && (
          <div className="booking-stepper-container">
            <Stepper
              steps={STEP_TITLES}
              currentStep={step - 1}
            />
          </div>
        )}

        {/* Error notification banner */}
        {error && (
          <div className="wizard-error-banner" role="alert">
            <AlertCircle size={15} />
            <span>{error}</span>
          </div>
        )}

        {/* Step 1: Service & Problem Description */}
        {step === 1 && (
          <div className="wizard-step-pane">
            <div className="provider-quick-card">
              <b>{provider.fullName}</b>
              <span>{provider.selectedService?.serviceName || selectedCategory?.name || provider.categoryName || 'Trades Specialist'} • Starting at {provider.selectedService?.baseCharge !== null && provider.selectedService?.baseCharge !== undefined && Number.isFinite(Number(provider.selectedService.baseCharge)) && Number(provider.selectedService.baseCharge) >= 0 ? `LKR ${Number(provider.selectedService.baseCharge).toLocaleString('en-LK')}` : provider.baseCharge || 'Agreed on site'}</span>
            </div>

            <label className="wizard-form-label">
              <span>What service or issue do you need help with? *</span>
              <Textarea
                rows={4}
                value={bookingProblem}
                onChange={e => { setBookingProblem(e.target.value); setError(''); }}
                placeholder="e.g. Kitchen light tripping the main breaker, need circuit inspection and new switch installed."
                required={true}
                className="wizard-textarea"
                aria-describedby="problem-hint"
              />
              <small id="problem-hint" className="wizard-input-hint">
                Provide as much detail as possible so the technician can bring the right tools and parts.
              </small>
            </label>
          </div>
        )}

        {/* Step 2: Date & Time Picker */}
        {step === 2 && (
          <div className="wizard-step-pane">
            <label className="wizard-form-label">
              <span>Preferred Service Date *</span>
              <Input
                type="date"
                value={bookingDate}
                min={toLocalDateInputValue(new Date())}
                onChange={e => { setBookingDate(e.target.value); setError(''); }}
                required={true}
              />
            </label>

            <div className="time-slots-group">
              <span className="slots-title">Select Arrival Window *</span>
              <div className="time-slots-grid">
                {TIME_SLOTS.map(slot => (
                  <button
                    key={slot}
                    type="button"
                    className={`time-slot-btn ${bookingTimeSlot === slot ? 'active' : ''}`}
                    onClick={() => { setBookingTimeSlot(slot); setError(''); }}
                  >
                    <Clock size={14} className="slot-icon" />
                    <span>{slot}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Step 3: Service Address with Map Search & Pin Picker */}
        {step === 3 && (
          <div className="wizard-step-pane">
            <AddressAutocompleteField
              label="Where should the provider visit?"
              required={true}
              multiline={true}
              rows={2}
              value={bookingAddress}
              initialCoords={bookingCoords}
              onChange={val => {
                setBookingAddress(val);
                if (!String(val || '').trim()) setBookingCoords(null);
                setError('');
              }}
              onSelectLocation={({ address, coords }) => {
                setBookingAddress(address);
                setBookingCoords(coords);
                setError('');
              }}
              placeholder="Search street, town, or pick location on map..."
              hint="Add a nearby landmark or access instructions if they will help the provider find the location."
            />
          </div>
        )}

        {/* Step 4: Review & Payment Selection */}
        {step === 4 && (
          <div className="wizard-step-pane">
            <div className="booking-summary-card">
              <div className="summary-row">
                <span className="sum-label">Provider</span>
                <b className="sum-val">{provider.fullName}</b>
              </div>
              <div className="summary-row">
                <span className="sum-label">Category</span>
                <span className="sum-val">{selectedCategory?.name || provider.categoryName || 'Service'}</span>
              </div>
              <div className="summary-row">
                <span className="sum-label">Schedule</span>
                <span className="sum-val">{bookingDate} • {bookingTimeSlot}</span>
              </div>
              <div className="summary-row">
                <span className="sum-label">Address</span>
                <span className="sum-val">{bookingAddress}</span>
              </div>
              <div className="summary-row">
                <span className="sum-label">Starting Rate</span>
                <b className="sum-val" style={{ color: 'var(--brand-primary)' }}>
                  {(() => {
                    const rate = provider.selectedService?.baseCharge ?? provider.baseCharge;
                    const amount = Number(rate);
                    if (rate !== null && rate !== undefined && rate !== '' && Number.isFinite(amount) && amount >= 0) {
                      return `LKR ${amount.toLocaleString('en-LK')}`;
                    }
                    return typeof rate === 'string' && rate.trim() ? rate.trim() : 'Agreed on site';
                  })()}
                </b>
              </div>
            </div>

            <div className="payment-method-selector">
              <span className="payment-title">Payment</span>
              <div className="payment-options-grid">
                <div className="payment-option-btn active" aria-current="true">
                  <Banknote size={18} />
                  <div>
                    <b>Cash on Completion</b>
                    <small>Pay the provider directly in cash after the service is completed. ARY currently supports cash payments only — no card or online payments.</small>
                  </div>
                </div>
              </div>
            </div>

            <div className="trust-guarantee-note">
              <ShieldCheck size={16} />
              <span>Confirm the final cash amount directly with the provider before work begins.</span>
            </div>
          </div>
        )}

        {/* Step 5: Success Screen */}
        {step === 5 && (
          <div className="wizard-success-pane">
            <div className="success-icon-badge">
              <CheckCircle2 size={44} className="success-check-icon" />
            </div>

            <h3 className="success-heading">Booking Request Sent!</h3>
            <p className="success-subtext">
              Your booking request has been submitted for <b>{provider.fullName}</b> to review.
              {createdBooking?.id && (
                <span className="booking-ref-chip">Ref #{String(createdBooking.id).slice(0, 8)}</span>
              )}
            </p>

            <div className="next-steps-card">
              <b>What happens next?</b>
              <ol className="next-steps-list">
                <li>The provider can review your requested service, date and time.</li>
                <li>Once accepted, confirm the final cash amount with the provider on arrival.</li>
                <li>Track your booking progress anytime in <b>My Bookings</b>.</li>
              </ol>
            </div>

            <div className="success-actions-row">
              <Button
                variant="primary"
                size="lg"
                fullWidth={true}
                onClick={() => {
                  if (onBookingSuccess && createdBooking) {
                    onBookingSuccess(createdBooking, provider);
                  } else {
                    if (onClose) onClose();
                    navigate('/bookings');
                  }
                }}
              >
                Go to My Bookings <ArrowRight size={16} />
              </Button>
              <Button
                variant="ghost"
                size="md"
                fullWidth={true}
                onClick={() => {
                  if (onClose) onClose();
                }}
              >
                Done / Keep Exploring
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
