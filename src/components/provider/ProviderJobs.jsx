import React, { useState, useMemo } from 'react';
import {
  Check,
  Ban,
  Zap,
  CheckCheck,
  CheckCircle2,
  Clock,
  Phone,
  MapPin,
  Calendar,
  AlertTriangle,
  User,
  Send,
  Star,
  FileText,
  Filter,
  ExternalLink,
  Info
} from 'lucide-react';
import { Card, Badge, Button, Stepper, StatusPill, EmptyState, Skeleton, ConfirmDialog, SegmentedControl } from '../../design-system';

function getRequestAge(createdAt) {
  if (!createdAt) return null;
  const createdTime = Date.parse(createdAt);
  if (!Number.isFinite(createdTime)) return null;
  const elapsedMinutes = Math.max(0, Math.floor((Date.now() - createdTime) / 60000));
  if (elapsedMinutes < 60) return `Received ${elapsedMinutes}m ago`;
  const elapsedHours = Math.floor(elapsedMinutes / 60);
  if (elapsedHours < 24) return `Received ${elapsedHours}h ago`;
  return `Received ${Math.floor(elapsedHours / 24)}d ago`;
}

export default function ProviderJobs({
  bookings = [],
  isLoading = false,
  onUpdateStatus,
  onConfirmCashPayment,
  onDecideReschedule,
  onClaimJob,
  onSendQuote,
  claimingJobId = null
}) {
  const [filterTab, setFilterTab] = useState('all'); // 'all' | 'pending' | 'active' | 'completed' | 'broadcast'
  const [jobSearch, setJobSearch] = useState('');
  const [quoteDrafts, setQuoteDrafts] = useState({});
  const [quoteNotes, setQuoteNotes] = useState({});
  const [quoteBusy, setQuoteBusy] = useState('');
  const [quoteError, setQuoteError] = useState({});
  const [confirmDeclineId, setConfirmDeclineId] = useState(null);
  const [actionBusyId, setActionBusyId] = useState('');
  const [actionError, setActionError] = useState({});

  const safeBookings = useMemo(() => (Array.isArray(bookings) ? bookings : []).filter(booking =>
    booking && typeof booking === 'object' && booking.id !== null && booking.id !== undefined && String(booking.id).trim() !== ''
  ), [bookings]);
  const broadcastJobs = useMemo(() => safeBookings.filter(b => b.status === 'broadcast_pool'), [safeBookings]);
  const directBookings = useMemo(() => safeBookings.filter(b => b.status !== 'broadcast_pool'), [safeBookings]);

  const filteredBookings = useMemo(() => {
    let result;
    switch (filterTab) {
      case 'pending':
        result = directBookings.filter(b => b.status === 'requested');
        break;
      case 'active':
        result = directBookings.filter(b => ['accepted', 'in_progress'].includes(b.status));
        break;
      case 'completed':
        result = directBookings.filter(b => b.status === 'completed');
        break;
      case 'broadcast':
        result = broadcastJobs;
        break;
      case 'all':
      default:
        result = directBookings;
    }
    const query = jobSearch.trim().toLocaleLowerCase();
    if (!query) return result;
    return result.filter(job => [
      job.id, job.categoryName, job.customerName, job.customerPhone,
      job.serviceAddress, job.bookingDate, job.bookingTime, job.status
    ].filter(value => value !== null && value !== undefined).some(value => String(value).toLocaleLowerCase().includes(query)));
  }, [filterTab, directBookings, broadcastJobs, jobSearch]);

  async function runBookingAction(bookingId, action, ...args) {
    if (bookingId === null || bookingId === undefined || String(bookingId).trim() === '') return false;
    if (typeof action !== 'function') {
      setActionError(prev => ({ ...prev, [bookingId]: 'This action is currently unavailable. Refresh the page and try again.' }));
      return false;
    }
    if (actionBusyId) {
      setActionError(prev => ({ ...prev, [bookingId]: 'Another booking update is already in progress. Please wait and try again.' }));
      return false;
    }
    setActionBusyId(bookingId);
    setActionError(prev => ({ ...prev, [bookingId]: '' }));
    try {
      await action(bookingId, ...args);
      return true;
    } catch (error) {
      setActionError(prev => ({ ...prev, [bookingId]: error?.message || 'This action could not be completed. Please try again.' }));
      return false;
    } finally {
      setActionBusyId('');
    }
  }

  async function handleQuoteSubmit(booking, e) {
    e.preventDefault();
    if (!booking || booking.id === null || booking.id === undefined || String(booking.id).trim() === '') {
      setQuoteError(prev => ({ ...prev, [booking?.id ?? 'unknown']: 'This booking is missing a valid reference. Refresh the job list before quoting.' }));
      return;
    }
    if (typeof onSendQuote !== 'function') {
      setQuoteError(prev => ({ ...prev, [booking.id]: 'Quote submission is unavailable right now. Refresh the page and try again.' }));
      return;
    }
    const amountVal = quoteDrafts[booking.id] ?? booking.quote?.amount ?? booking.baseAmount;
    const amount = Number(amountVal);
    const description = String(quoteNotes[booking.id] ?? booking.quote?.description ?? '').trim();

    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 10000000) {
      setQuoteError(prev => ({ ...prev, [booking.id]: 'Enter a valid quote between LKR 1 and 10,000,000' }));
      return;
    }
    if (description.length < 5) {
      setQuoteError(prev => ({ ...prev, [booking.id]: 'Please enter a description (at least 5 characters)' }));
      return;
    }

    setQuoteError(prev => ({ ...prev, [booking.id]: '' }));
    if (quoteBusy === booking.id) return;
    setQuoteBusy(booking.id);
    try {
      await onSendQuote(booking, amount, description);
      setQuoteError(prev => ({ ...prev, [booking.id]: '' }));
    } catch (error) {
      setQuoteError(prev => ({ ...prev, [booking.id]: error?.message || 'Could not send the quote. Please try again.' }));
    } finally {
      setQuoteBusy('');
    }
  }

  const getStepIndex = (status) => {
    switch (status) {
      case 'requested': return 0;
      case 'accepted': return 1;
      case 'in_progress': return 2;
      case 'completed': return 3;
      default: return 0;
    }
  };

  if (isLoading) {
    return (
      <div style={{ display: 'grid', gap: '16px' }}>
        <Skeleton height="140px" radius="12px" />
        <Skeleton height="180px" radius="12px" />
        <Skeleton height="180px" radius="12px" />
      </div>
    );
  }

  const filterOptions = [
    { value: 'all', label: `All (${directBookings.length})` },
    { value: 'pending', label: `Pending (${directBookings.filter(b => b.status === 'requested').length})` },
    { value: 'active', label: `Active (${directBookings.filter(b => ['accepted', 'in_progress'].includes(b.status)).length})` },
    { value: 'completed', label: `Completed (${directBookings.filter(b => b.status === 'completed').length})` }
  ];

  if (broadcastJobs.length > 0) {
    filterOptions.push({ value: 'broadcast', label: `Broadcast Pool (${broadcastJobs.length})` });
  }

  return (
    <div className="provider-jobs-container" style={{ display: 'grid', gap: '20px' }}>
      {/* 1. Cascading Broadcast Pool Section (High Priority Banner) */}
      {broadcastJobs.length > 0 && filterTab !== 'broadcast' && (
        <Card style={{
          background: 'linear-gradient(135deg, var(--color-warning-50, #fef3c7) 0%, #fffbeb 100%)',
          border: '1.5px solid var(--color-warning-400, #f59e0b)',
          padding: '16px 20px'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, flexWrap: 'wrap', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{
                background: 'var(--color-warning-500, #f59e0b)',
                color: '#fff',
                borderRadius: '50%',
                width: 32,
                height: 32,
                display: 'grid',
                placeItems: 'center',
                flexShrink: 0
              }}>
                <Zap size={18} />
              </div>
              <div>
                <b style={{ color: 'var(--color-warning-900, #92400e)', fontSize: '0.95rem' }}>
                  {broadcastJobs.length} Open Broadcast Job{broadcastJobs.length > 1 ? 's' : ''} in Your Category
                </b>
                <p style={{ margin: '2px 0 0', fontSize: '0.8rem', color: 'var(--color-warning-800, #78350f)' }}>
                  Review the request details before claiming. Customer contact details may become available after assignment.
                </p>
              </div>
            </div>
            <Badge variant="warning" dot={false}>First-to-Claim Priority</Badge>
          </div>

          <div style={{ display: 'grid', gap: 10 }}>
            {broadcastJobs.slice(0, 2).map(b => (
              <div
                key={b.id}
                style={{
                  background: '#ffffff',
                  border: '1px solid var(--color-warning-200, #fde68a)',
                  borderRadius: 'var(--radius-md, 8px)',
                  padding: '12px 16px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 12
                }}
              >
                <div style={{ flex: 1, minWidth: 260 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                    <b style={{ color: 'var(--text-primary, #f8fafc)', fontSize: '0.95rem' }}>{b.categoryName || 'Service Job'}</b>
                    <span style={{ fontSize: '0.75rem', color: 'var(--color-neutral-500, #64748b)' }}>#{String(b.id || '—').slice(-6)}</span>
                    <Badge variant="success" dot={false}>{b.baseCharge || 'Quote required'}</Badge>
                  </div>
                  <div style={{ fontSize: '0.82rem', color: 'var(--color-neutral-600, #475569)', display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                    <span><MapPin size={13} style={{ verticalAlign: 'middle', marginRight: 4 }} />{b.serviceAddress}</span>
                    <span><Calendar size={13} style={{ verticalAlign: 'middle', marginRight: 4 }} />{b.bookingDate} ({b.bookingTime})</span>
                  </div>
                </div>

                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => runBookingAction(b.id, onClaimJob)}
                  disabled={claimingJobId === b.id || actionBusyId === b.id}
                  loading={claimingJobId === b.id}
                >
                  <Zap size={14} /> Claim Job (1-Tap)
                </Button>
              </div>
            ))}
          </div>
        </Card>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, flex: '1 1 260px', minWidth: 0, minHeight: 44, padding: '0 12px', border: '1px solid var(--color-border, #cbd5e1)', borderRadius: 10, background: 'var(--color-surface, #fff)' }}>
          <Filter size={16} aria-hidden="true" style={{ color: 'var(--color-neutral-500, #64748b)', flexShrink: 0 }} />
          <input type="search" value={jobSearch} onChange={event => setJobSearch(event.target.value)} placeholder="Search jobs by reference, service, customer or area" aria-label="Search provider jobs" style={{ width: '100%', minWidth: 0, border: 0, outline: 0, background: 'transparent', color: 'var(--color-neutral-900, #0f172a)', font: 'inherit', fontSize: '0.88rem' }} />
        </label>
        {jobSearch && <button type="button" onClick={() => setJobSearch('')} style={{ minHeight: 40, border: 0, borderRadius: 8, padding: '8px 12px', background: 'var(--color-brand-50, #edf7f2)', color: 'var(--color-brand-700, #174d3d)', fontWeight: 700, cursor: 'pointer' }}>Clear search</button>}
        <span role="status" aria-live="polite" aria-atomic="true" style={{ color: 'var(--color-neutral-500, #64748b)', fontSize: '0.78rem' }}>{filteredBookings.length} matching job{filteredBookings.length === 1 ? '' : 's'}</span>
      </div>

      {/* 2. Filter Tabs */}
      <div style={{ maxWidth: 640 }}>
        <SegmentedControl
          options={filterOptions}
          value={filterTab}
          onChange={setFilterTab}
        />
      </div>

      {/* 3. Bookings Feed */}
      {filteredBookings.length > 0 ? (
        <div style={{ display: 'grid', gap: '16px' }}>
          {filteredBookings.map(b => {
            const isBroadcast = b.status === 'broadcast_pool';
            const requestAge = b.status === 'requested' ? getRequestAge(b.createdAt) : null;
            const stepIndex = getStepIndex(b.status);

            return (
              <Card key={b.id} className="job-card">
                {/* Header Row */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12, marginBottom: 14 }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <h3 style={{ margin: 0, fontSize: '1.05rem', color: 'var(--text-primary, #f8fafc)' }}>
                        {b.categoryName || 'Service Request'}
                      </h3>
                      <span style={{ fontSize: '0.75rem', color: 'var(--color-neutral-500, #64748b)' }}>
                        #{String(b.id).slice(-6)}
                      </span>
                      <Badge variant="brand" dot={false}>
                        {b.baseCharge || 'Quote required'}
                      </Badge>
                    </div>
                    <div style={{ fontSize: '0.8rem', color: 'var(--color-neutral-500, #64748b)', marginTop: 2 }}>
                      Created: {b.createdAt && Number.isFinite(Date.parse(b.createdAt)) ? new Date(b.createdAt).toLocaleString() : 'Date unavailable'}
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    {requestAge && (
                      <Badge variant="neutral" dot={false}>
                        <Clock size={12} /> {requestAge}
                      </Badge>
                    )}
                    <StatusPill status={b.status} />
                  </div>
                </div>

                {/* Progress Stepper (Only for direct claimed/accepted bookings) */}
                {!isBroadcast && (
                  <div style={{ margin: '14px 0 16px', padding: '12px 16px', background: 'var(--surface-secondary, #161920)', borderRadius: 'var(--radius-md, 8px)' }}>
                    <Stepper
                      currentStep={stepIndex}
                      steps={[
                        { label: 'Requested' },
                        { label: 'Accepted' },
                        { label: 'In Progress' },
                        { label: 'Completed' }
                      ]}
                    />
                  </div>
                )}

                {/* Details Grid: Customer info shown per visibility rules */}
                <div className="job-detail-grid">
                  <div>
                    <span style={{ color: 'var(--color-neutral-500, #64748b)', fontSize: '0.75rem', display: 'block' }}>Customer</span>
                    <b style={{ color: 'var(--text-primary, #f8fafc)' }}>
                      {isBroadcast ? 'Confidential (Unassigned)' : (b.customerName || 'Customer details unavailable')}
                    </b>
                  </div>
                  <div>
                    <span style={{ color: 'var(--color-neutral-500, #64748b)', fontSize: '0.75rem', display: 'block' }}>Contact Phone</span>
                    {isBroadcast ? (
                      <span style={{ color: 'var(--color-neutral-500, #64748b)', fontStyle: 'italic' }}>Visible after claiming</span>
                    ) : b.customerPhone ? (
                      <a
                        href={`tel:${b.customerPhone}`}
                        style={{ color: 'var(--color-brand-600, #174d3d)', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                      >
                        <Phone size={13} /> {b.customerPhone} (Call)
                      </a>
                    ) : (
                      <span style={{ color: 'var(--color-neutral-500, #64748b)' }}>Not provided</span>
                    )}
                  </div>
                  <div>
                    <span style={{ color: 'var(--color-neutral-500, #64748b)', fontSize: '0.75rem', display: 'block' }}>Schedule</span>
                    <span style={{ fontWeight: 600 }}>{b.bookingDate} at {b.bookingTime}</span>
                  </div>
                  <div>
                    <span style={{ color: 'var(--color-neutral-500, #64748b)', fontSize: '0.75rem', display: 'block' }}>Location</span>
                    {b.serviceAddress ? (
                      <a
                        href={`https://maps.google.com/?q=${encodeURIComponent(b.serviceAddress)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ fontWeight: 600, color: 'var(--color-brand-700, #174d3d)', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                      >
                        <MapPin size={13} /> {b.serviceAddress} <ExternalLink size={11} />
                      </a>
                    ) : (
                      <span style={{ color: 'var(--color-neutral-500, #64748b)' }}>Address not provided</span>
                    )}
                  </div>
                </div>

                {/* Customer Problem / Notes */}
                {b.problemDescription && (
                  <div style={{
                    marginTop: 10,
                    padding: '10px 14px',
                    background: 'var(--surface-secondary, #161920)',
                    borderLeft: '3px solid var(--color-brand-500, #174d3d)',
                    borderRadius: '0 var(--radius-md, 8px) var(--radius-md, 8px) 0',
                    fontSize: '0.85rem'
                  }}>
                    <span style={{ fontWeight: 600, color: 'var(--color-neutral-700, #334155)', display: 'block', fontSize: '0.75rem' }}>
                      Customer Scope / Problem Notes:
                    </span>
                    <p style={{ margin: '4px 0 0', color: 'var(--color-neutral-800, #1e293b)' }}>
                      {b.problemDescription}
                    </p>
                  </div>
                )}

                {/* Reschedule Request Notice & Decision */}
                {b.rescheduleRequest?.status === 'pending' && (
                  <div style={{
                    marginTop: 14,
                    padding: '12px 16px',
                    border: '1px solid var(--color-warning-300, #fcd34d)',
                    background: 'var(--color-warning-50, #fffbeb)',
                    borderRadius: 'var(--radius-md, 8px)'
                  }}>
                    <b style={{ fontSize: '0.85rem', color: 'var(--color-warning-900, #78350f)', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <AlertTriangle size={15} color="#d97706" /> Customer Requested a Reschedule
                    </b>
                    <p style={{ fontSize: '0.82rem', color: 'var(--color-warning-800, #92400e)', margin: '4px 0 10px' }}>
                      Proposed new time: <b>{b.rescheduleRequest.date} ({b.rescheduleRequest.time})</b>
                      {b.rescheduleRequest.reason ? ` · "${b.rescheduleRequest.reason}"` : ''}
                    </p>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => runBookingAction(b.id, onDecideReschedule, 'accept')}
                        disabled={actionBusyId === b.id}
                      >
                        <Check size={14} /> Confirm New Time
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => runBookingAction(b.id, onDecideReschedule, 'reject')}
                        disabled={actionBusyId === b.id}
                      >
                        <Ban size={14} /> Decline Change
                      </Button>
                    </div>
                  </div>
                )}

                {actionError[b.id] && <div role="alert" aria-live="assertive" style={{ marginTop: 10, color: 'var(--color-danger-700, #b91c1c)', fontSize: '0.82rem' }}>{actionError[b.id]}</div>}

                {/* Quote Status Display */}
                {b.quote?.status === 'pending' && (
                  <div style={{
                    marginTop: 14,
                    padding: '12px 16px',
                    border: '1px solid #bfdbfe',
                    background: '#eff6ff',
                    borderRadius: 'var(--radius-md, 8px)'
                  }}>
                    <b style={{ fontSize: '0.85rem', color: '#1e40af' }}>
                      Quote Awaiting Customer Decision{b.quote.validUntil && Number.isFinite(Date.parse(b.quote.validUntil)) && Date.parse(b.quote.validUntil) <= Date.now() ? ' (Expired)' : ''}
                    </b>
                    <p style={{ fontSize: '0.82rem', color: '#334155', margin: '4px 0' }}>
                      <b>{Number.isFinite(Number(b.quote.amount)) && Number(b.quote.amount) >= 0 ? `LKR ${Number(b.quote.amount).toLocaleString('en-LK')}` : 'Amount unavailable'}</b> · {b.quote.description || 'Quote details unavailable'}
                    </p>
                    {b.quote.validUntil && Number.isFinite(Date.parse(b.quote.validUntil)) && (
                      <small style={{ color: '#64748b', fontSize: '0.75rem' }}>
                        Valid until {new Date(b.quote.validUntil).toLocaleDateString()}
                      </small>
                    )}
                  </div>
                )}

                {b.quote?.status === 'accepted' && (
                  <div style={{
                    marginTop: 12,
                    padding: '8px 12px',
                    background: 'var(--color-brand-50, #edf7f2)',
                    border: '1px solid var(--color-brand-200, #b7decb)',
                    borderRadius: 'var(--radius-md, 8px)',
                    fontSize: '0.85rem',
                    color: 'var(--color-brand-800, #154636)'
                  }}>
                    ✓ Customer accepted quote: <b>{Number.isFinite(Number(b.quote.amount)) && Number(b.quote.amount) >= 0 ? `LKR ${Number(b.quote.amount).toLocaleString('en-LK')}` : 'Amount unavailable'}</b>
                  </div>
                )}

                {/* Quote Composer Form (Available on requested/accepted before in_progress) */}
                {['requested', 'accepted'].includes(b.status) &&
                  (b.quote?.status !== 'pending' || (b.quote.validUntil && Number.isFinite(Date.parse(b.quote.validUntil)) && Date.parse(b.quote.validUntil) <= Date.now())) &&
                  b.quote?.status !== 'accepted' && (
                    <form
                      onSubmit={(e) => handleQuoteSubmit(b, e)}
                      className="quote-composer-card"
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                        <FileText size={15} color="var(--color-brand-600, #174d3d)" />
                        <b style={{ fontSize: '0.85rem', color: 'var(--color-neutral-800, #1e293b)' }}>
                          Send Custom Service Quote
                        </b>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(120px, 170px) 1fr', gap: 10 }}>
                        <div className="provider-form-group">
                          <label className="provider-form-label">
                            Quote Amount (LKR)
                          </label>
                          <input
                            type="number"
                            min="1"
                            max="10000000"
                            step="1"
                            required
                            value={quoteDrafts[b.id] ?? b.quote?.amount ?? b.baseAmount ?? ''}
                            onChange={(e) => setQuoteDrafts(prev => ({ ...prev, [b.id]: e.target.value }))}
                            className="provider-form-input"
                          />
                        </div>
                        <div className="provider-form-group">
                          <label className="provider-form-label">
                            Work Included & Scope
                          </label>
                          <input
                            type="text"
                            minLength={5}
                            required
                            placeholder="e.g. Labour, spare parts, and warranty scope"
                            value={quoteNotes[b.id] ?? b.quote?.description ?? ''}
                            onChange={(e) => setQuoteNotes(prev => ({ ...prev, [b.id]: e.target.value }))}
                            className="provider-form-input"
                          />
                        </div>
                      </div>

                      {quoteError[b.id] && (
                        <div style={{ color: 'var(--color-danger-600, #dc2626)', fontSize: '0.75rem', marginTop: 6 }}>
                          {quoteError[b.id]}
                        </div>
                      )}
                      <Button
                        type="submit"
                        variant="secondary"
                        size="sm"
                        loading={quoteBusy === b.id}
                        disabled={quoteBusy === b.id}
                        style={{ marginTop: 10 }}
                      >
                        <Send size={13} /> Send Official Quote to Customer
                      </Button>
                    </form>
                  )}

                {/* Allowed Transitions Action Row */}
                <div className="job-actions-row">
                  {isBroadcast ? (
                    <Button
                      variant="primary"
                      onClick={() => runBookingAction(b.id, onClaimJob)}
                      loading={claimingJobId === b.id || actionBusyId === b.id}
                      disabled={claimingJobId === b.id || actionBusyId === b.id}
                    >
                      <Zap size={15} /> Claim This Broadcast Job
                    </Button>
                  ) : (
                    <>
                      {b.status === 'requested' && (
                        <>
                          <Button
                            variant="primary"
                            onClick={() => runBookingAction(b.id, onUpdateStatus, 'accepted')}
                            loading={actionBusyId === b.id}
                            disabled={actionBusyId === b.id}
                          >
                            <Check size={16} /> Accept Job
                          </Button>
                          <Button
                            variant="danger"
                            onClick={() => setConfirmDeclineId(b.id)}
                          >
                            <Ban size={16} /> Decline
                          </Button>
                        </>
                      )}

                      {b.status === 'accepted' && (
                        <>
                          <Button
                            variant="primary"
                            onClick={() => runBookingAction(b.id, onUpdateStatus, 'in_progress')}
                            loading={actionBusyId === b.id}
                            disabled={actionBusyId === b.id}
                          >
                            <Zap size={16} /> Start Job
                          </Button>
                          <Button
                            variant="secondary"
                            onClick={() => runBookingAction(b.id, onUpdateStatus, 'completed')}
                            loading={actionBusyId === b.id}
                            disabled={actionBusyId === b.id}
                          >
                            <CheckCheck size={16} /> Mark Completed
                          </Button>
                        </>
                      )}

                      {b.status === 'in_progress' && (
                        <Button
                          variant="primary"
                          onClick={() => runBookingAction(b.id, onUpdateStatus, 'completed')}
                          loading={actionBusyId === b.id}
                          disabled={actionBusyId === b.id}
                        >
                          <CheckCheck size={16} /> Mark as Finished
                        </Button>
                      )}

                      {b.status === 'completed' && (
                        <div style={{ display: 'grid', gap: 8, width: '100%' }}>
                          <span style={{ fontSize: '0.85rem', color: 'var(--color-success-700, #047857)', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                            <CheckCircle2 size={16} /> Service Completed Successfully
                          </span>
                          {b.paymentStatus === 'cash_collected' ? (
                            <Badge variant="success" dot={false}>Cash received · LKR {Number(b.cashCollectedAmount || b.baseAmount || 0).toLocaleString('en-LK')}</Badge>
                          ) : (
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', padding: '10px 12px', borderRadius: 9, background: 'var(--color-warning-50, #fffbeb)', border: '1px solid var(--color-warning-200, #fde68a)' }}>
                              <div>
                                <b style={{ display: 'block', fontSize: '0.82rem', color: 'var(--color-warning-900, #78350f)' }}>Cash collection pending</b>
                                <span style={{ fontSize: '0.78rem', color: 'var(--color-warning-800, #92400e)' }}>Agreed amount: LKR {Number(b.baseAmount || 0).toLocaleString('en-LK')}</span>
                              </div>
                              <Button size="sm" variant="primary" disabled={actionBusyId === b.id || typeof onConfirmCashPayment !== 'function' || !(Number(b.baseAmount) > 0)} onClick={async () => {
                                if (typeof onConfirmCashPayment !== 'function') return;
                                setActionBusyId(b.id);
                                try { await onConfirmCashPayment(b.id, Number(b.baseAmount)); }
                                finally { setActionBusyId(''); }
                              }}><CheckCheck size={14} /> Confirm Cash Received</Button>
                            </div>
                          )}
                          {Number(b.platformFee || 0) > 0 && (
                            <div style={{ padding: '9px 11px', borderRadius: 8, background: 'var(--color-surface-subtle, #f8fafc)', border: '1px solid var(--color-border-subtle, #e2e8f0)', fontSize: '0.78rem', color: 'var(--color-neutral-700, #334155)' }}>
                              ARY commission ({Number(b.commissionRate || 0)}%): <b>LKR {Number(b.platformFee).toLocaleString('en-LK')}</b>
                              {b.paymentStatus === 'cash_collected' ? ' · Payable to ARY' : ' · Due after cash collection'}
                              <span style={{ display: 'block', marginTop: 3, color: 'var(--color-neutral-500, #64748b)' }}>Your amount after commission: LKR {Number(b.providerPayout ?? (Number(b.baseAmount || 0) - Number(b.platformFee || 0))).toLocaleString('en-LK')}</span>
                            </div>
                          )}
                        </div>
                      )}

                      {['rejected', 'cancelled'].includes(b.status) && (
                        <span style={{ fontSize: '0.85rem', color: 'var(--color-neutral-500, #64748b)' }}>
                          Job {b.status === 'rejected' ? 'Declined' : 'Cancelled'}
                        </span>
                      )}
                    </>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      ) : (
        <EmptyState
          icon={AlertTriangle}
          title={jobSearch.trim() ? "No matching booking requests" : "No booking requests in this category"}
          description={jobSearch.trim() ? "No jobs match your search in this view. Clear the search and view all requests to continue." : "Requests that match your services will appear here when they are available."}
          actionLabel={jobSearch.trim() || filterTab !== 'all' ? "Clear filters" : undefined}
          onAction={jobSearch.trim() || filterTab !== 'all' ? () => { setJobSearch(''); setFilterTab('all'); } : undefined}
        />
      )}

      {/* Confirm Decline Modal */}
      <ConfirmDialog
        isOpen={Boolean(confirmDeclineId)}
        onClose={() => setConfirmDeclineId(null)}
        title="Decline Booking Request?"
        message="Declining will pass this booking to the next available provider in your area. Are you sure you cannot attend to this job?"
        confirmLabel="Yes, Decline"
        cancelLabel="Keep Request"
        isDanger={true}
        onConfirm={async () => {
          if (confirmDeclineId) {
            await runBookingAction(confirmDeclineId, onUpdateStatus, 'rejected');
            setConfirmDeclineId(null);
          }
        }}
        onCancel={() => setConfirmDeclineId(null)}
      />
    </div>
  );
}
