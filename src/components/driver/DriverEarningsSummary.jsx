import React, { useState, useMemo } from 'react';
import {
  Bike,
  PackageCheck,
  Package,
  CheckCircle2,
  DollarSign,
  Clock,
  MapPin,
  Calendar,
  Search,
  Navigation,
  ArrowUpRight
} from 'lucide-react';
import { Card, Badge, EmptyState, SegmentedControl } from '../../design-system';
import PartnerCommissionSettlement from '../common/PartnerCommissionSettlement';

export default function DriverEarningsSummary({
  completedJobs = [],
  presence,
  currentUser
}) {
  const [historyFilter, setHistoryFilter] = useState('all'); // 'all' | 'ride' | 'food_delivery' | 'parcel_delivery'
  const [historySearch, setHistorySearch] = useState('');

  const safeCompletedJobs = useMemo(() => (Array.isArray(completedJobs) ? completedJobs : []).filter(job =>
    job && typeof job === 'object' && job.id !== null && job.id !== undefined && String(job.id).trim() !== ''
  ), [completedJobs]);
  const completedCount = safeCompletedJobs.length;
  const totalEarnings = useMemo(() => safeCompletedJobs.reduce((sum, job) => {
    const fare = Number(job.cashCollectedAmount ?? job.cashAmount ?? job.estimatedFareLkr ?? job.fare ?? job.baseCharge);
    return sum + (Number.isFinite(fare) && fare >= 0 ? fare : 0);
  }, 0), [safeCompletedJobs]);
  const totalSuperAdminCommission = useMemo(() => safeCompletedJobs.reduce((sum, job) => {
    const fare = Number(job.cashCollectedAmount ?? job.cashAmount ?? job.estimatedFareLkr ?? job.fare ?? job.baseCharge);
    const safeFare = Number.isFinite(fare) && fare >= 0 ? fare : 0;
    const fee = Number.isFinite(Number(job.platformFee)) ? Number(job.platformFee) : Math.round(safeFare * 0.10);
    return sum + fee;
  }, 0), [safeCompletedJobs]);
  const netDriverEarnings = Math.max(0, totalEarnings - totalSuperAdminCommission);
  const filteredHistory = useMemo(() => {
    const query = historySearch.trim().toLocaleLowerCase();
    return safeCompletedJobs.filter(job => {
      const matchesType = historyFilter === 'all' || job.serviceType === historyFilter;
      const searchable = [job.id, job.pickupAddress, job.destinationAddress, job.serviceType, job.createdAt, job.updatedAt]
        .filter(value => value !== null && value !== undefined).join(' ').toLocaleLowerCase();
      return matchesType && (!query || searchable.includes(query));
    });
  }, [safeCompletedJobs, historyFilter, historySearch]);

  return (
    <div className="driver-earnings-container" style={{ display: 'grid', gap: '16px', marginBottom: '20px' }}>
      {/* 1. Summary Metric Cards */}
      <div className="driver-earnings-metrics" style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
        gap: '12px'
      }}>
        <Card style={{
          background: 'var(--color-surface, #fff)',
          padding: '16px 18px',
          border: '1px solid var(--color-border-subtle, #e2e8f0)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
            <div style={{
              width: 30,
              height: 30,
              borderRadius: 'var(--radius-sm, 6px)',
              background: 'var(--color-brand-50, #edf7f2)',
              color: 'var(--color-brand-600, #174d3d)',
              display: 'grid',
              placeItems: 'center'
            }}>
              <CheckCircle2 size={16} />
            </div>
            <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--color-neutral-600, #475569)' }}>
              Completed Jobs
            </span>
          </div>
          <div style={{ fontSize: '1.7rem', fontWeight: 800, color: 'var(--text-primary, #0f172a)', letterSpacing: '-0.02em' }}>
            {completedCount}
          </div>
          <small style={{ fontSize: '0.72rem', color: 'var(--color-neutral-500, #64748b)' }}>
            Across all transport streams
          </small>
        </Card>

        <Card style={{
          background: 'var(--color-brand-50, #edf7f2)',
          padding: '16px 18px',
          border: '1px solid var(--color-brand-200, #b7decb)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
            <div style={{
              width: 30,
              height: 30,
              borderRadius: 'var(--radius-sm, 6px)',
              background: 'var(--color-brand-600, #174d3d)',
              color: '#fff',
              display: 'grid',
              placeItems: 'center'
            }}>
              <DollarSign size={16} />
            </div>
            <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--color-brand-800, #154636)' }}>
              Driver Net (90%)
            </span>
          </div>
          <div style={{ fontSize: '1.7rem', fontWeight: 800, color: 'var(--color-brand-700, #174d3d)', letterSpacing: '-0.02em' }}>
            LKR {netDriverEarnings.toLocaleString()}
          </div>
          <small style={{ fontSize: '0.72rem', color: 'var(--color-brand-700, #1b5e4b)' }}>
            Gross LKR {totalEarnings.toLocaleString()} · 10% Super Admin fee LKR {totalSuperAdminCommission.toLocaleString()}
          </small>
        </Card>

        <Card style={{
          background: 'var(--color-surface, #fff)',
          padding: '16px 18px',
          border: '1px solid var(--color-border-subtle, #e2e8f0)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
            <div style={{
              width: 30,
              height: 30,
              borderRadius: 'var(--radius-sm, 6px)',
              background: 'var(--color-warning-50, #fffbeb)',
              color: 'var(--color-warning-700, #b45309)',
              display: 'grid',
              placeItems: 'center'
            }}>
              <DollarSign size={16} />
            </div>
            <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--color-neutral-600, #475569)' }}>
              Super Admin Fee (10%)
            </span>
          </div>
          <div style={{ fontSize: '1.7rem', fontWeight: 800, color: 'var(--color-warning-700, #b45309)', letterSpacing: '-0.02em' }}>
            LKR {totalSuperAdminCommission.toLocaleString()}
          </div>
          <small style={{ fontSize: '0.72rem', color: 'var(--color-neutral-500, #64748b)' }}>
            10% platform commission across completed trips
          </small>
        </Card>

        <Card style={{
          background: presence?.online === true ? 'var(--color-success-50, #ecfdf5)' : 'var(--color-neutral-50, #f8fafc)',
          padding: '16px 18px',
          border: presence?.online === true ? '1px solid var(--color-success-200, #a7f3d0)' : '1px solid var(--color-border-subtle, #e2e8f0)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
            <div style={{
              width: 30,
              height: 30,
              borderRadius: 'var(--radius-sm, 6px)',
              background: presence?.online ? 'var(--color-success-600, #059669)' : 'var(--color-neutral-400, #94a3b8)',
              color: '#fff',
              display: 'grid',
              placeItems: 'center'
            }}>
              <MapPin size={16} />
            </div>
            <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--color-neutral-600, #475569)' }}>
              Dispatch Status
            </span>
          </div>
          <div style={{ fontSize: '1.3rem', fontWeight: 800, color: presence?.online ? 'var(--color-success-800, #065f46)' : 'var(--color-neutral-700, #334155)' }}>
            {presence?.online === true ? 'Online' : presence?.online === false ? 'Offline' : 'Unknown'}
          </div>
          <small style={{ fontSize: '0.72rem', color: presence?.online ? 'var(--color-success-700, #047857)' : 'var(--color-neutral-500, #64748b)' }}>
            {presence?.online ? 'Driver presence is marked online' : 'Set your driver presence online to receive eligible requests'}
          </small>
        </Card>
      </div>

      <PartnerCommissionSettlement currentUser={currentUser} partnerLabel="driver" />

      {/* 2. Completed Trip History Feed */}
      {safeCompletedJobs.length > 0 && (
        <Card className="driver-trip-history-card" style={{ padding: '18px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
            <h2 style={{ margin: 0, fontSize: '0.95rem', color: 'var(--color-neutral-900, #0f172a)' }}>
              Completed Trip History ({safeCompletedJobs.length})
            </h2>

            <div style={{ maxWidth: 360 }}>
              <SegmentedControl
                options={[
                  { value: 'all', label: 'All' },
                  { value: 'ride', label: 'Rides' },
                  { value: 'food_delivery', label: 'Shop & Grocery' },
                  { value: 'parcel_delivery', label: 'Parcels' }
                ]}
                value={historyFilter}
                onChange={setHistoryFilter}
              />
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, flex: '1 1 220px', minWidth: 0, minHeight: 42, padding: '0 11px', border: '1px solid var(--color-border, #cbd5e1)', borderRadius: 9, background: 'var(--color-surface, #fff)' }}>
              <Search size={15} aria-hidden="true" style={{ color: 'var(--color-neutral-500, #64748b)', flexShrink: 0 }} />
              <input type="search" value={historySearch} onChange={event => setHistorySearch(event.target.value)} placeholder="Search trip, route or reference" aria-label="Search completed trip history" style={{ width: '100%', minWidth: 0, border: 0, outline: 0, background: 'transparent', color: 'var(--color-neutral-900, #0f172a)', font: 'inherit', fontSize: '0.84rem' }} />
            </label>
            {historySearch && <button type="button" onClick={() => setHistorySearch('')} style={{ minHeight: 38, border: 0, borderRadius: 8, padding: '7px 10px', background: 'var(--color-brand-50, #edf7f2)', color: 'var(--color-brand-700, #174d3d)', fontWeight: 700, cursor: 'pointer' }}>Clear</button>}
            <span aria-live="polite" style={{ color: 'var(--color-neutral-500, #64748b)', fontSize: '0.76rem' }}>{filteredHistory.length} matching trips</span>
          </div>

          {filteredHistory.length > 0 ? (
            <div style={{ display: 'grid', gap: 10 }}>
              {filteredHistory.map(job => {
                const fareValue = Number(job.cashCollectedAmount ?? job.cashAmount ?? job.estimatedFareLkr ?? job.fare ?? job.baseCharge);
                const fare = Number.isFinite(fareValue) && fareValue >= 0 ? fareValue : null;
                const Icon = job.serviceType === 'food_delivery' ? PackageCheck : job.serviceType === 'parcel_delivery' ? Package : Bike;

                return (
                  <div
                    key={String(job.id)}
                    style={{
                      padding: '12px 14px',
                      background: 'var(--color-surface-subtle, #f8faf8)',
                      border: '1px solid var(--color-border-subtle, #e5ebe2)',
                      borderRadius: 'var(--radius-md, 8px)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 10
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 200, flex: 1 }}>
                      <div style={{
                        width: 32,
                        height: 32,
                        borderRadius: 'var(--radius-sm, 6px)',
                        background: 'var(--color-brand-100, #d9ebe1)',
                        color: 'var(--color-brand-700, #174d3d)',
                        display: 'grid',
                        placeItems: 'center',
                        flexShrink: 0
                      }}>
                        <Icon size={16} />
                      </div>
                      <div>
                        <b style={{ fontSize: '0.88rem', color: 'var(--color-neutral-900, #0f172a)' }}>
                          {job.serviceType === 'food_delivery' ? 'Food Order' : job.serviceType === 'parcel_delivery' ? 'Parcel Delivery' : 'Passenger Ride'}
                        </b>
                        <div style={{ fontSize: '0.75rem', color: 'var(--color-neutral-500, #64748b)' }}>
                          {job.pickupAddress} &rarr; {job.destinationAddress}
                        </div>
                      </div>
                    </div>

                    <div style={{ textAlign: 'right' }}>
                      <b style={{ fontSize: '0.95rem', color: 'var(--color-success-700, #047857)' }}>
                        {fare != null ? `LKR ${fare.toLocaleString()}` : 'Fare not recorded'}
                      </b>
                      {fare != null ? (
                        <div style={{ fontSize: '0.72rem', color: 'var(--color-neutral-600, #475569)' }}>
                          Net LKR {(fare - (Number.isFinite(Number(job.platformFee)) ? Number(job.platformFee) : Math.round(fare * 0.10))).toLocaleString()} · 10% fee LKR {(Number.isFinite(Number(job.platformFee)) ? Number(job.platformFee) : Math.round(fare * 0.10)).toLocaleString()}
                        </div>
                      ) : null}
                      <div style={{ fontSize: '0.72rem', color: 'var(--color-neutral-400, #94a3b8)' }}>
                        {job.updatedAt || job.createdAt ? (Number.isFinite(new Date(job.updatedAt || job.createdAt).getTime()) ? new Date(job.updatedAt || job.createdAt).toLocaleString() : 'Time unavailable') : 'Time unavailable'}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div style={{ padding: '16px', textAlign: 'center', color: 'var(--color-neutral-500, #64748b)', fontSize: '0.82rem' }}>
              No completed trips in this category yet.
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
