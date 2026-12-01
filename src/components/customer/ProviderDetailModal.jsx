import React, { useEffect, useState } from 'react';
import {
  MapPin,
  Star,
  Calendar,
  Clock,
  Wrench,
  Navigation,
  Phone,
  Briefcase,
  Check,
  X
} from 'lucide-react';
import { Modal, Button, Badge, Avatar, RatingStars } from '../../design-system';

export default function ProviderDetailModal({
  isOpen,
  onClose,
  provider,
  selectedCategory,
  onBook
}) {
  const [selectedServiceId, setSelectedServiceId] = useState('');
  useEffect(() => { setSelectedServiceId(''); }, [provider?.id]);
  if (!isOpen || !provider) return null;

  const approvedList = Array.isArray(provider.approvedServices)
    ? provider.approvedServices.filter(service => service && typeof service === 'object' && !Array.isArray(service))
    : [];
  const hasPrimaryRate = provider.baseCharge !== null && provider.baseCharge !== undefined && String(provider.baseCharge).trim() !== '';
  const services = [
    ...(hasPrimaryRate || approvedList.length === 0 ? [{
      id: 'primary',
      categorySlug: provider.category,
      categoryName: provider.categoryName || selectedCategory?.name || 'Primary Service',
      serviceName: provider.categoryName || selectedCategory?.name || 'Primary Service',
      baseCharge: provider.baseCharge ?? null,
      description: ''
    }] : []),
    ...approvedList
  ];
  const serviceKey = (service, index) => service.id !== null && service.id !== undefined && String(service.id).trim() !== '' ? String(service.id) : `service-${index}`;
  const selectedService = services.find((service, index) => serviceKey(service, index) === selectedServiceId) || services[0];
  const selectedServiceKey = selectedService ? serviceKey(selectedService, services.indexOf(selectedService)) : '';
  const formatRate = value => {
    if (value === null || value === undefined || value === '') return null;
    const amount = Number(value);
    return Number.isFinite(amount) && amount >= 0 ? `LKR ${amount.toLocaleString('en-LK')}` : (typeof value === 'string' && value.trim() ? value.trim() : null);
  };
  const providerRate = formatRate(provider.baseCharge);
  const selectedRate = formatRate(selectedService?.baseCharge) || providerRate || 'Contact for rate';
  const reviewCountValue = Number(provider.reviewCount);
  const reviewCount = Number.isFinite(reviewCountValue) && reviewCountValue > 0 ? Math.floor(reviewCountValue) : 0;
  const ratingValue = Number(provider.rating);
  const rating = reviewCount > 0 && provider.rating != null && Number.isFinite(ratingValue) && ratingValue >= 1 && ratingValue <= 5 ? ratingValue : null;
  const experienceValue = Number(provider.experienceYears);
  const experienceYears = provider.experienceYears != null && provider.experienceYears !== '' && Number.isFinite(experienceValue) && experienceValue >= 0 ? experienceValue : null;
  const operatingMode = provider.operatingMode === 'shop' ? 'Shop-based' : provider.operatingMode === 'online' ? 'Online service' : provider.operatingMode === 'mobile' ? 'Mobile / on-location' : 'Not specified';

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Provider Details & Services"
      isBottomSheet={true}
      size="md"
    >
      <div className="provider-detail-content customer-provider-detail">
        {/* Header Profile Section */}
        <div className="provider-detail-header">
          <Avatar name={provider.fullName} size="xl" isOnline={provider.isOnline === true} />
          <div className="provider-detail-header-info">
            <div className="provider-title-row">
              <h3>{provider.fullName}</h3>
              <Badge variant="neutral" dot={false}>Listed on ARY</Badge>
            </div>
            <div className="provider-subtitle">
              <span>{provider.categoryName || selectedCategory?.name || 'Trade Specialist'}</span>
              <span>•</span>
              <span>{operatingMode}</span>
              <span>•</span>
              <span className="location-text">
                <MapPin size={13} /> {provider.location || 'Location not provided'}
              </span>
            </div>

            <div className="provider-ratings-row">
              {rating != null ? <><RatingStars rating={Math.round(rating)} readonly={true} size="sm" /><b>{rating.toFixed(1)}</b><span className="reviews-subtext">({reviewCount} reviews)</span></> : <span className="reviews-subtext">No customer reviews yet</span>}
            </div>
          </div>
        </div>

        {/* Quick Highlights Grid */}
        <div className="provider-highlights-grid">
          <div className="highlight-pill">
            <span className="highlight-label">Experience</span>
            <b>{experienceYears != null ? `${experienceYears} Years` : 'Not provided'}</b>
          </div>
          <div className="highlight-pill">
            <span className="highlight-label">Starting Rate</span>
            <b>{selectedRate}</b>
          </div>
          {provider.distanceKm !== null && provider.distanceKm !== undefined && provider.distanceKm !== '' && Number.isFinite(Number(provider.distanceKm)) && Number(provider.distanceKm) >= 0 && (
            <div className="highlight-pill">
              <span className="highlight-label">Proximity</span>
              <b>{Number(provider.distanceKm).toFixed(1)} km away</b>
            </div>
          )}
        </div>

        {/* Services & Rates */}
        <div className="detail-section">
          <h4 className="detail-section-title">
            <Wrench size={16} /> Services Offered & Base Rates
          </h4>
          <div className="detail-services-list">
            {services.map((srv, idx) => {
              const serviceKeyValue = serviceKey(srv, idx);
              const isSelected = selectedServiceKey === serviceKeyValue;
              return (
                <button
                  key={serviceKeyValue}
                  type="button"
                  className="detail-service-card"
                  style={{ border: isSelected ? '2px solid var(--color-brand-600, #174d3d)' : '1px solid var(--color-border-subtle, #e2e8f0)', background: isSelected ? 'var(--color-brand-50, #edf7f2)' : 'var(--color-surface, #fff)', cursor: 'pointer', width: '100%', textAlign: 'left', color: 'inherit', font: 'inherit' }}
                  onClick={() => setSelectedServiceId(serviceKeyValue)}
                  aria-pressed={isSelected}
                >
                  <div className="service-info-left">
                    <b className="service-item-name">{srv.serviceName || srv.categoryName || 'Additional service'}</b>
                    {typeof srv.description === 'string' && srv.description.trim() && <p className="service-item-desc">{srv.description}</p>}
                    <small style={{ color: 'var(--color-brand-700, #174d3d)', fontWeight: 700 }}>{isSelected ? 'Selected service' : 'Select this service'}</small>
                  </div>
                  <div className="service-item-price">
                    <span>Starting at</span>
                    <b>{formatRate(srv.baseCharge) || providerRate || 'Contact for rate'}</b>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Keep booking and payment terms transparent; do not imply unsupported guarantees. */}
        <div className="warranty-callout-card">
          <div>
            <b>Before confirming your booking</b>
            <p>Review the service scope, final amount, timing and cash payment arrangement with the provider before work begins.</p>
          </div>
        </div>

        {/* Reviews Summary */}
        <div className="detail-section">
          <h4 className="detail-section-title">
            <Star size={16} /> Customer Feedback Summary
          </h4>
          <div className="reviews-summary-card">
            {rating != null ? (
              <div className="score-box">
                <span className="big-score">{rating.toFixed(1)}</span>
                <RatingStars rating={Math.round(rating)} readonly={true} size="sm" />
                <span className="total-reviews">{reviewCount} customer reviews</span>
              </div>
            ) : (
              <p style={{ margin: 0, padding: 16, color: 'var(--color-neutral-600, #475569)' }}>
                This provider has not received a customer review yet. A rating will appear after completed bookings are reviewed.
              </p>
            )}
          </div>
        </div>

        {/* Sticky Mobile Book Now Bar */}
        <div className="provider-sticky-book-bar">
          <div className="book-bar-price">
            <span>Starting rate</span>
            <b>{providerRate || 'Contact for rate'}</b>
          </div>
          <Button
            variant="primary"
            size="lg"
            icon={Calendar}
            className="book-now-cta"
            disabled={typeof onBook !== 'function'}
            onClick={() => {
              onClose?.();
              if (typeof onBook === 'function') onBook(provider, selectedService);
            }}
          >
            Book Now
          </Button>
        </div>
      </div>
    </Modal>
  );
}
