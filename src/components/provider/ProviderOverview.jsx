import React from 'react';
import {
  Briefcase,
  Clock,
  Star,
  Wallet,
  Check,
  Ban,
  Calendar,
  MapPin,
  ArrowRight,
  ShieldCheck,
  Power,
  PhoneCall,
  ShoppingBag,
  Bell,
  Navigation
} from 'lucide-react';
import { Badge, Button, StatusPill, EmptyState } from '../../design-system';

export default function ProviderOverview({
  currentUser,
  bookings = [],
  walletBalance = 0,
  averageRating = '—',
  reviewCount = 0,
  onNavigateTab,
  onUpdateStatus,
  isAvailable = true,
  onToggleAvailability
}) {
  const safeBookings = (Array.isArray(bookings) ? bookings : []).filter(
    b => b && typeof b === 'object' && b.id !== null && b.id !== undefined && String(b.id).trim() !== ''
  );
  const pendingRequests = safeBookings.filter(b => b.status === 'requested');
  const activeJobs = safeBookings.filter(b => ['accepted', 'in_progress'].includes(b.status));
  const upcomingJobs = safeBookings
    .filter(b => ['requested', 'accepted', 'in_progress'].includes(b.status))
    .slice(0, 5);

  const normalizedWalletBalance =
    walletBalance !== null && walletBalance !== undefined && Number.isFinite(Number(walletBalance))
      ? Number(walletBalance)
      : null;

  const normalizedRating =
    averageRating !== null && averageRating !== undefined && Number.isFinite(Number(averageRating))
      ? Number(averageRating).toFixed(1)
      : '—';

  const normalizedReviewCount =
    Number.isFinite(Number(reviewCount)) && Number(reviewCount) >= 0
      ? Math.floor(Number(reviewCount))
      : 0;

  return (
    <div className="provider-overview-view" style={{ display: 'grid', gap: '16px' }}>
      {/* 1. Hero Business Card with Master Availability Toggle */}
      <section className={`provider-business-hero ${isAvailable ? 'accepting' : 'paused'}`}>
        <div className="provider-hero-top">
          <div className="provider-hero-profile">
            <div className="provider-hero-avatar">
              {currentUser?.fullName?.slice(0, 2).toUpperCase() || 'SP'}
            </div>
            <div className="provider-hero-info">
              <h1 className="provider-hero-name">{currentUser?.fullName || 'Verified Provider'}</h1>
              <div className="provider-hero-meta">
                <span className="provider-hero-category-chip">
                  {currentUser?.categoryName || 'Service Specialist'}
                </span>
                <span>·</span>
                <span>{currentUser?.location || 'Colombo'}</span>
              </div>
            </div>
          </div>

          <div className="provider-hero-status-pill">
            <span className={`provider-beacon-dot ${isAvailable ? '' : 'paused'}`} />
            <span>{isAvailable ? 'Open for Bookings' : 'Paused / Off-Duty'}</span>
          </div>
        </div>

        <button
          type="button"
          className="provider-master-toggle-btn"
          onClick={onToggleAvailability}
          aria-pressed={isAvailable}
        >
          <Power size={18} />
          <span>
            {isAvailable
              ? 'Open for Bookings · Tap to Pause'
              : 'Currently Paused · Tap to Accept Bookings'}
          </span>
        </button>
      </section>

      {/* 2. Business KPI Metrics Grid (2x2 on mobile, 4-col on tablet) */}
      <section className="provider-kpi-grid">
        <div
          className="provider-kpi-card"
          onClick={() => onNavigateTab?.('jobs')}
          role="button"
          tabIndex={0}
        >
          <div className="provider-kpi-top">
            <div className="provider-kpi-icon warning">
              <Clock size={18} />
            </div>
            {pendingRequests.length > 0 && (
              <span className="provider-kpi-badge" style={{ background: '#fef3c7', color: '#b45309' }}>
                New
              </span>
            )}
          </div>
          <div>
            <div className="provider-kpi-val">{pendingRequests.length}</div>
            <div className="provider-kpi-label">Pending Leads</div>
          </div>
        </div>

        <div
          className="provider-kpi-card"
          onClick={() => onNavigateTab?.('jobs')}
          role="button"
          tabIndex={0}
        >
          <div className="provider-kpi-top">
            <div className="provider-kpi-icon brand">
              <Briefcase size={18} />
            </div>
            {activeJobs.length > 0 && (
              <span className="provider-kpi-badge" style={{ background: '#dcfce7', color: '#166534' }}>
                In Progress
              </span>
            )}
          </div>
          <div>
            <div className="provider-kpi-val">{activeJobs.length}</div>
            <div className="provider-kpi-label">Active Jobs</div>
          </div>
        </div>

        <div
          className="provider-kpi-card"
          onClick={() => onNavigateTab?.('wallet')}
          role="button"
          tabIndex={0}
        >
          <div className="provider-kpi-top">
            <div className="provider-kpi-icon success">
              <Wallet size={18} />
            </div>
          </div>
          <div>
            <div className="provider-kpi-val">
              {normalizedWalletBalance === null
                ? '—'
                : `LKR ${normalizedWalletBalance.toLocaleString('en-LK')}`}
            </div>
            <div className="provider-kpi-label">Wallet Balance</div>
          </div>
        </div>

        <div
          className="provider-kpi-card"
          onClick={() => onNavigateTab?.('reviews')}
          role="button"
          tabIndex={0}
        >
          <div className="provider-kpi-top">
            <div className="provider-kpi-icon star">
              <Star size={18} fill="currentColor" />
            </div>
          </div>
          <div>
            <div className="provider-kpi-val">{normalizedRating} ★</div>
            <div className="provider-kpi-label">{normalizedReviewCount} Reviews</div>
          </div>
        </div>
      </section>

      {/* 3. Urgent Incoming Bookings Feed */}
      {pendingRequests.length > 0 && (
        <section className="provider-urgent-box">
          <div className="provider-urgent-header">
            <div className="provider-urgent-title-group">
              <div className="provider-urgent-icon-circle">
                <Bell size={16} />
              </div>
              <h2 className="provider-urgent-title">
                {pendingRequests.length} Urgent Booking Lead{pendingRequests.length > 1 ? 's' : ''} Awaiting Response!
              </h2>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => onNavigateTab?.('jobs')}
            >
              All in Jobs <ArrowRight size={13} />
            </Button>
          </div>

          <div style={{ display: 'grid', gap: '8px' }}>
            {pendingRequests.slice(0, 3).map(b => (
              <div key={b.id} className="provider-urgent-card">
                <div className="provider-urgent-card-top">
                  <div className="provider-urgent-cat">{b.categoryName || 'Service Request'}</div>
                  <div className="provider-urgent-fare">
                    {b.baseCharge !== null && b.baseCharge !== undefined && String(b.baseCharge).trim() !== ''
                      ? (Number.isFinite(Number(b.baseCharge)) ? `LKR ${Number(b.baseCharge).toLocaleString('en-LK')}` : b.baseCharge)
                      : 'Per-service / on site'}
                  </div>
                </div>

                <div className="provider-urgent-meta-row">
                  <span>
                    <Calendar size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                    {b.bookingDate} at {b.bookingTime}
                  </span>
                  <span>
                    <MapPin size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                    {b.serviceAddress || 'Client Location'}
                  </span>
                </div>

                <div className="provider-urgent-actions">
                  <button
                    type="button"
                    className="provider-btn-primary"
                    onClick={() => onUpdateStatus?.(b.id, 'accepted')}
                    disabled={!onUpdateStatus}
                  >
                    <Check size={14} /> 1-Tap Accept
                  </button>
                  <button
                    type="button"
                    className="provider-btn-danger"
                    onClick={() => onUpdateStatus?.(b.id, 'rejected')}
                    disabled={!onUpdateStatus}
                  >
                    <Ban size={14} /> Decline
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 4. Active & Upcoming Schedule Snapshot */}
      <section style={{
        background: 'var(--surface-primary, #ffffff)',
        border: '1px solid var(--border-subtle, #e2e8f0)',
        borderRadius: '16px',
        padding: '16px',
        boxSizing: 'border-box'
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '0.98rem', fontWeight: 800, color: 'var(--text-primary, #0f172a)' }}>
              Active & Pending Jobs Snapshot
            </h2>
            <p style={{ margin: '2px 0 0', fontSize: '0.78rem', color: 'var(--text-muted, #64748b)' }}>
              Current client orders requiring your attention
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={() => onNavigateTab?.('jobs')}>
            View All <ArrowRight size={13} />
          </Button>
        </div>

        {upcomingJobs.length > 0 ? (
          <div style={{ display: 'grid', gap: '8px' }}>
            {upcomingJobs.map(b => (
              <div
                key={b.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '12px 14px',
                  background: 'var(--surface-secondary, #f8fafc)',
                  border: '1px solid var(--border-subtle, #e2e8f0)',
                  borderRadius: '12px',
                  flexWrap: 'wrap',
                  gap: '10px'
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: 4 }}>
                    <b style={{ color: 'var(--text-primary, #0f172a)', fontSize: '0.92rem' }}>
                      {b.categoryName || 'Service Job'}
                    </b>
                    <StatusPill status={b.status} />
                  </div>
                  <div style={{ fontSize: '0.78rem', color: '#64748b', display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                    <span>
                      <Calendar size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                      {b.bookingDate} at {b.bookingTime}
                    </span>
                    <span>
                      <MapPin size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                      {b.serviceAddress || 'Client Location'}
                    </span>
                  </div>
                </div>

                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onNavigateTab?.('jobs')}
                >
                  Manage <ArrowRight size={12} />
                </Button>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState
            icon={Calendar}
            title="No upcoming jobs scheduled"
            description="When clients book your services, their jobs will appear here."
          />
        )}
      </section>

      {/* 5. 24/7 ARY Partner Dispatch Hotline */}
      <section className="provider-hotline-strip">
        <div className="provider-hotline-left">
          <div className="provider-hotline-icon">
            <PhoneCall size={16} />
          </div>
          <div>
            <div className="provider-hotline-title">24/7 ARY Partner Hotline</div>
            <div className="provider-hotline-subtitle">Emergency support & job reassignment</div>
          </div>
        </div>
        <a href="tel:0112345678" className="provider-hotline-btn">
          <PhoneCall size={12} /> 011 234 5678
        </a>
      </section>
    </div>
  );
}
