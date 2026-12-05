import React, { useEffect, useState } from 'react';
import {
  Banknote,
  CheckCircle2,
  Zap,
  Landmark,
  ShieldCheck,
  Download,
  Printer,
  FileSpreadsheet,
  AlertCircle,
  Clock,
  ArrowRight
} from 'lucide-react';
import { Card, Badge, Button, EmptyState, Modal, ConfirmDialog } from '../../design-system';
import { API_BASE } from '../../config';
import { useAuth } from '../../context/AuthContext';

export default function AdminPayouts({
  bookings = [],
  adminUsers = [],
  payoutResult,
  onRunPayout,
  isSettling = false
}) {
  const { currentUser } = useAuth();
  const [confirmModalOpen, setConfirmModalOpen] = useState(false);
  const [preview, setPreview] = useState({ candidates: [], eligibleCount: 0, missingBankDetailsCount: 0 });
  const [previewLoading, setPreviewLoading] = useState(true);
  const [previewError, setPreviewError] = useState('');
  const [recordingProviderId, setRecordingProviderId] = useState(null);
  const [payoutSearch, setPayoutSearch] = useState('');
  const [payoutFilter, setPayoutFilter] = useState('all');
  const [commissionPolicy, setCommissionPolicy] = useState(null);
  const [commissionPolicyError, setCommissionPolicyError] = useState('');
  const [commissionRequests, setCommissionRequests] = useState([]);
  const [commissionRequestsLoading, setCommissionRequestsLoading] = useState(false);
  const [commissionRequestsError, setCommissionRequestsError] = useState('');
  const [reviewingCommissionId, setReviewingCommissionId] = useState(null);
  const minThreshold = 1000;

  async function loadPayoutPreview() {
    if (!currentUser?.token) {
      setPreviewLoading(false);
      return;
    }
    setPreviewLoading(true);
    setPreviewError('');
    try {
      const response = await fetch(`${API_BASE}/admin/payouts/preview`, { headers: { Authorization: `Bearer ${currentUser.token}` } });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not load wallet balances');
      const candidates = Array.isArray(data.candidates) ? data.candidates
        .filter(item => item && typeof item === 'object' && item.providerId !== null && item.providerId !== undefined)
        .map(item => ({
          ...item,
          balance: Number(item.balance),
          bankDetailsComplete: item.bankDetailsComplete === true
        }))
        .filter(item => Number.isFinite(item.balance) && item.balance >= 0)
        : [];
      setPreview({
        candidates,
        eligibleCount: Number.isFinite(Number(data.eligibleCount)) && Number(data.eligibleCount) >= 0 ? Math.floor(Number(data.eligibleCount)) : 0,
        missingBankDetailsCount: Number.isFinite(Number(data.missingBankDetailsCount)) && Number(data.missingBankDetailsCount) >= 0 ? Math.floor(Number(data.missingBankDetailsCount)) : 0
      });
    } catch (error) {
      setPreviewError(error.message || 'Could not load wallet balances.');
    } finally {
      setPreviewLoading(false);
    }
  }

  useEffect(() => { loadPayoutPreview(); }, [currentUser?.token]);

  useEffect(() => {
    let cancelled = false;
    async function loadCommissionPolicy() {
      if (!currentUser?.token) return;
      try {
        const response = await fetch(`${API_BASE}/admin/commission-policy`, { headers: { Authorization: `Bearer ${currentUser.token}` } });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Could not load commission rates.');
        if (!cancelled) { setCommissionPolicy(data); setCommissionPolicyError(''); }
      } catch (error) {
        if (!cancelled) setCommissionPolicyError(error.message || 'Could not load commission rates.');
      }
    }
    loadCommissionPolicy();
    return () => { cancelled = true; };
  }, [currentUser?.token]);
  const loadCommissionRequests = async () => {
    if (!currentUser?.token) return;
    setCommissionRequestsLoading(true);
    setCommissionRequestsError('');
    try {
      const response = await fetch(`${API_BASE}/admin/commission-settlements`, { headers: { Authorization: `Bearer ${currentUser.token}` } });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not load commission transfer requests.');
      setCommissionRequests(Array.isArray(data.requests) ? data.requests : []);
    } catch (error) {
      setCommissionRequestsError(error.message || 'Could not load commission transfer requests.');
    } finally {
      setCommissionRequestsLoading(false);
    }
  };

  useEffect(() => { loadCommissionRequests(); }, [currentUser?.token]);

  async function reviewCommissionRequest(requestId, decision) {
    if (!currentUser?.token || reviewingCommissionId) return;
    const reviewNote = window.prompt(decision === 'approve'
      ? 'Confirm you have checked the ARY bank statement and the credit is received. Add an optional note:'
      : 'Enter the reason for rejecting this transfer reference:');
    if (reviewNote === null) return;
    if (decision === 'reject' && !reviewNote.trim()) {
      setCommissionRequestsError('Add a reason before rejecting a transfer request.');
      return;
    }
    setReviewingCommissionId(requestId);
    setCommissionRequestsError('');
    try {
      const response = await fetch(`${API_BASE}/admin/commission-settlements/${encodeURIComponent(requestId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${currentUser.token}` },
        body: JSON.stringify({ decision, reviewNote })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not review commission transfer.');
      await loadCommissionRequests();
    } catch (error) {
      setCommissionRequestsError(error.message || 'Could not review commission transfer.');
    } finally {
      setReviewingCommissionId(null);
    }
  }

  const pendingSettlements = preview.candidates || [];
  const eligibleSettlements = pendingSettlements.filter(item => item.balance >= minThreshold && item.bankDetailsComplete);
  const totalEligibleAmount = eligibleSettlements.reduce((sum, item) => sum + item.balance, 0);
  const normalizedPayoutSearch = payoutSearch.trim().toLowerCase();
  const visibleSettlements = pendingSettlements.filter(item => {
    const searchable = [item.providerId, item.fullName, item.phone, item.bankName, item.bankBranch, item.accountHolderName, item.accountNumber, item.status, item.balance]
      .filter(value => value !== null && value !== undefined).join(' ').toLowerCase();
    const matchesSearch = !normalizedPayoutSearch || searchable.includes(normalizedPayoutSearch);
    const matchesFilter = payoutFilter === 'all' || (payoutFilter === 'ready' ? item.balance >= minThreshold && item.bankDetailsComplete : payoutFilter === 'missing' ? !item.bankDetailsComplete : item.bankDetailsComplete && item.balance < minThreshold);
    return matchesSearch && matchesFilter;
  });

  // Client-side CSV Export for manual bank transfer instructions
  function handleExportCsv() {
    const preparedRecords = Array.isArray(payoutResult?.disbursements)
      ? payoutResult.disbursements.filter(record => record && typeof record === 'object')
      : [];
    const records = preparedRecords.length > 0 ? preparedRecords : eligibleSettlements;

    const csvCell = value => {
      const textValue = String(value ?? '');
      const safeValue = /^[=+@-]/.test(textValue) ? "'" + textValue : textValue;
      return '"' + safeValue.replace(/"/g, '""') + '"';
    };
    const headers = [
      'BeneficiaryName',
      'AccountHolderName',
      'BankName',
      'BranchNameOrCode',
      'AccountNumber',
      'AmountLKR',
      'Currency',
      'Narration',
      'BatchReference',
      'ExecutionDate'
    ];

    const rows = records.map(r => [
      csvCell(r.fullName || r.providerName || 'Contractor'),
      csvCell(r.accountHolderName || ''),
      csvCell(r.bankName || ''),
      csvCell(r.bankBranch || ''),
      csvCell(r.accountNumber || ''),
      Number(r.amount ?? r.balance ?? 0),
      'LKR',
      csvCell('ARY Services Partner Disbursal'),
      csvCell(payoutResult?.batchId || ''),
      csvCell(new Date().toISOString().split('T')[0])
    ]);

    const csvContent = [headers.join(','), ...rows.map(row => row.join(','))].join('\r\n');
    const encodedUri = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `ary_bank_transfer_instructions_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  function handlePrintManifest() {
    window.print();
  }

  return (
    <div className="admin-payouts-view" style={{ display: 'grid', gap: '16px' }}>
      <Card style={{ padding: '20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '1.05rem' }}>Provider & Driver Commission Transfers</h3>
            <p style={{ margin: '4px 0 0', fontSize: '0.8rem', color: 'var(--color-neutral-500, #64748b)' }}>Match each submitted reference against ARY's bank statement before verifying payment.</p>
          </div>
          <Button size="sm" variant="outline" onClick={loadCommissionRequests} loading={commissionRequestsLoading}><RefreshCw size={14} /> Refresh requests</Button>
        </div>
        {commissionRequestsError && <p role="alert" style={{ color: 'var(--color-danger-700, #b91c1c)', fontSize: '0.82rem' }}>{commissionRequestsError}</p>}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginTop: 12 }}>
          <div style={{ padding: 11, borderRadius: 8, background: 'var(--color-surface-subtle, #f8fafc)' }}><small>Pending requests</small><div style={{ fontSize: '1.2rem', fontWeight: 800 }}>{commissionRequests.filter(item => item.status === 'pending').length}</div></div>
          <div style={{ padding: 11, borderRadius: 8, background: 'var(--color-surface-subtle, #f8fafc)' }}><small>Pending amount</small><div style={{ fontSize: '1.2rem', fontWeight: 800 }}>LKR {commissionRequests.filter(item => item.status === 'pending').reduce((sum, item) => sum + Number(item.amount || 0), 0).toLocaleString('en-LK')}</div></div>
        </div>
        {commissionRequests.filter(item => item.status === 'pending').length === 0 ? (
          <p style={{ color: 'var(--color-neutral-500, #64748b)', fontSize: '0.84rem', marginBottom: 0 }}>{commissionRequestsLoading ? 'Loading transfer requests…' : 'No commission transfers are waiting for review.'}</p>
        ) : (
          <div style={{ display: 'grid', gap: 9, marginTop: 13 }}>
            {commissionRequests.filter(item => item.status === 'pending').map(item => (
              <div key={item.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, padding: 12, border: '1px solid var(--color-border-subtle, #e2e8f0)', borderRadius: 9 }}>
                <div style={{ minWidth: 190, flex: 1 }}>
                  <b>{item.partnerName}</b> <Badge variant="info" dot={false}>{item.partnerType}</Badge>
                  <div style={{ fontSize: '0.8rem', marginTop: 3 }}>LKR {Number(item.amount || 0).toLocaleString('en-LK')} · Bank ref: <code>{item.bankReference}</code></div>
                  <small style={{ color: 'var(--color-neutral-500, #64748b)' }}>Submitted {item.submittedAt ? new Date(item.submittedAt).toLocaleString('en-LK') : '—'}</small>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <Button size="sm" variant="primary" disabled={reviewingCommissionId !== null} loading={reviewingCommissionId === item.id} onClick={() => reviewCommissionRequest(item.id, 'approve')}><CheckCircle2 size={14} /> Verify bank credit</Button>
                  <Button size="sm" variant="outline" color="danger" disabled={reviewingCommissionId !== null} onClick={() => reviewCommissionRequest(item.id, 'reject')}>Reject</Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
      <Card style={{ padding: '20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '1.05rem', color: 'var(--color-neutral-900, #0f172a)' }}>ARY Commission Policy</h3>
            <p style={{ margin: '4px 0 0', color: 'var(--color-neutral-500, #64748b)', fontSize: '0.8rem' }}>Commission is paid by the provider or driver. Customers pay no separate ARY platform fee.</p>
          </div>
          <Badge variant={commissionPolicy?.campaign?.active ? 'success' : 'info'} dot={false}>
            {commissionPolicy?.campaign?.pendingStart ? 'Launch offer starts with first priced transaction' : commissionPolicy?.campaign?.active ? '3-month launch offer active' : 'Standard rates active'}
          </Badge>
        </div>
        {commissionPolicyError && <p role="alert" style={{ color: 'var(--color-danger-700, #b91c1c)', fontSize: '0.82rem' }}>{commissionPolicyError}</p>}
        {commissionPolicy?.rates?.length > 0 && (
          <div style={{ overflowX: 'auto', marginTop: 14 }}>
            <table style={{ width: '100%', minWidth: 520, borderCollapse: 'collapse', fontSize: '0.84rem' }}>
              <thead><tr style={{ textAlign: 'left', color: 'var(--color-neutral-500, #64748b)' }}>
                <th style={{ padding: '9px 10px' }}>Service</th><th style={{ padding: '9px 10px' }}>Launch (3 months)</th><th style={{ padding: '9px 10px' }}>Standard</th><th style={{ padding: '9px 10px' }}>Current</th>
              </tr></thead>
              <tbody>{commissionPolicy.rates.map(rate => (
                <tr key={rate.category} style={{ borderTop: '1px solid var(--color-border-subtle, #e2e8f0)' }}>
                  <td style={{ padding: '10px' }}>{rate.label}</td><td style={{ padding: '10px' }}>{rate.launchRate}%</td><td style={{ padding: '10px' }}>{rate.standardRate}%</td><td style={{ padding: '10px', fontWeight: 800 }}>{rate.activeRate}%</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        {commissionPolicy?.campaign?.startedAt && <p style={{ margin: '10px 0 0', fontSize: '0.76rem', color: 'var(--color-neutral-500, #64748b)' }}>Launch period: {new Date(commissionPolicy.campaign.startedAt).toLocaleDateString('en-LK')} – {new Date(commissionPolicy.campaign.endsAt).toLocaleDateString('en-LK')}</p>}
      </Card>
      {/* 1. Manual Bank Transfer Control */}
      <Card style={{ padding: '22px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{
                width: 40,
                height: 40,
                borderRadius: 10,
                background: 'var(--color-brand-50, #edf7f2)',
                color: 'var(--color-brand-600, #174d3d)',
                display: 'grid',
                placeItems: 'center'
              }}>
                <Landmark size={22} />
              </div>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.15rem', color: 'var(--color-brand-900, #173b2f)' }}>
                  Bank Transfer Preparation
                </h3>
                <p style={{ margin: '2px 0 0', fontSize: '0.8rem', color: 'var(--color-neutral-600, #475569)' }}>
                  Prepare a bank-transfer instruction file from actual wallet ledger balances. Transfers are completed outside ARY and confirmed by an administrator.
                </p>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <Button
              variant="outline"
              size="md"
              onClick={handleExportCsv}
              disabled={previewLoading || Boolean(previewError) || (eligibleSettlements.length === 0 && !payoutResult)}
            >
              <Download size={15} /> Export CEFT CSV
            </Button>

            <Button
              variant="primary"
              size="md"
              onClick={() => setConfirmModalOpen(true)}
              loading={isSettling}
              disabled={isSettling || previewLoading || Boolean(previewError) || eligibleSettlements.length === 0}
            >
              <Zap size={15} /> Prepare Transfer File
            </Button>
          </div>
        </div>

        {/* Financial Metrics Strip */}
        <div style={{
          marginTop: 18,
          padding: '14px 18px',
          background: 'var(--color-surface-raised, #f8fafc)',
          border: '1px solid var(--color-border-subtle, #e2e8f0)',
          borderRadius: 'var(--radius-md, 10px)',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: 14,
          fontSize: '0.85rem'
        }}>
          <div>
            <span style={{ color: 'var(--color-neutral-500, #64748b)', fontSize: '0.74rem', display: 'block', textTransform: 'uppercase' }}>
              Eligible Wallets
            </span>
            <b style={{ fontSize: '1.2rem', color: 'var(--color-brand-900, #0c2d23)' }}>
              {previewLoading ? 'Loading…' : `${eligibleSettlements.length} partners`}
            </b>
          </div>
          <div>
            <span style={{ color: 'var(--color-neutral-500, #64748b)', fontSize: '0.74rem', display: 'block', textTransform: 'uppercase' }}>
              Available Wallet Balance
            </span>
            <b style={{ fontSize: '1.2rem', color: 'var(--color-brand-700, #174d3d)' }}>
              LKR {totalEligibleAmount.toLocaleString()}
            </b>
          </div>
          <div>
            <span style={{ color: 'var(--color-neutral-500, #64748b)', fontSize: '0.74rem', display: 'block', textTransform: 'uppercase' }}>
              Missing Bank Details
            </span>
            <b style={{ fontSize: '1.2rem', color: 'var(--color-neutral-700, #334155)' }}>
              {preview.missingBankDetailsCount || 0}
            </b>
          </div>
          <div>
            <span style={{ color: 'var(--color-neutral-500, #64748b)', fontSize: '0.74rem', display: 'block', textTransform: 'uppercase' }}>
              Minimum Wallet Balance
            </span>
            <b style={{ fontSize: '1.2rem', color: '#64748b' }}>
              LKR {minThreshold.toLocaleString()}
            </b>
          </div>
        </div>
      </Card>

      {previewError && (
        <div role="alert" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '12px 16px', border: '1px solid var(--color-danger-200, #fecaca)', borderRadius: 'var(--radius-md, 8px)', background: 'var(--color-danger-50, #fef2f2)', color: 'var(--color-danger-700, #b91c1c)' }}>
          <span>Wallet preview unavailable: {previewError} Transfer preparation is disabled until current balances can be loaded.</span>
          <Button variant="outline" size="sm" onClick={loadPayoutPreview} loading={previewLoading}>Retry</Button>
        </div>
      )}

      {/* 2. Generated Settlement Manifest (if executed) */}
      {payoutResult && (
        <Card className="payout-manifest-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <CheckCircle2 size={24} color="var(--color-brand-600, #174d3d)" />
              <div>
                <b style={{ color: 'var(--color-brand-900, #0c2d23)', fontSize: '1.1rem' }}>
                  Transfer Instructions Prepared — Not Paid
                </b>
                <p style={{ margin: '2px 0 0', fontSize: '0.78rem', color: 'var(--color-brand-700, #174d3d)' }}>
                  Batch Reference: <code>{payoutResult.batchId}</code>
                </p>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <Button variant="outline" size="sm" onClick={handlePrintManifest}>
                <Printer size={14} /> Print Ledger
              </Button>
              <Button variant="primary" size="sm" onClick={handleExportCsv}>
                <FileSpreadsheet size={14} /> Download Bank CSV
              </Button>
            </div>
          </div>

          <div style={{
            background: 'var(--color-brand-50, #edf7f2)',
            border: '1px solid var(--color-brand-200, #b7decb)',
            borderRadius: 'var(--radius-md, 8px)',
            padding: '14px',
            marginBottom: 16
          }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10, fontSize: '0.85rem' }}>
              <div><b>Total to Transfer:</b> <span style={{ color: 'var(--color-brand-700, #174d3d)', fontWeight: 800 }}>LKR {payoutResult.totalPayoutAmount?.toLocaleString()}</span></div>
              <div><b>Providers Listed:</b> {payoutResult.providerCount || eligibleSettlements.length} partners</div>
              <div><b>Settlement Method:</b> Manual bank transfer</div>
              <div><b>Wallet Status:</b> No debit recorded yet</div>
            </div>
            {payoutResult.checksum && (
              <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--color-brand-200, #b7decb)', fontSize: '0.74rem', color: 'var(--color-brand-800, #154636)' }}>
                <b>Cryptographic SHA-256 Checksum:</b> <span className="payout-checksum-code">{payoutResult.checksum}</span>
              </div>
            )}
          </div>
        </Card>
      )}

      {/* 3. Pending Settlements Table */}
      <Card style={{ padding: '0', overflow: 'hidden' }}>
        <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--color-border-subtle, #f1f5f9)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <b style={{ fontSize: '0.95rem', color: 'var(--color-text, #0f172a)' }}>
            Provider Wallet Balances ({pendingSettlements.length} partners)
          </b>
          <span style={{ fontSize: '0.78rem', color: 'var(--color-neutral-500, #64748b)' }}>
            LankaPay CEFT Clearing Queue
          </span>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 1fr) minmax(170px, 220px) auto', gap: 10, alignItems: 'end', padding: '14px 20px', borderBottom: '1px solid var(--color-border-subtle, #e2e8f0)' }}>
          <label style={{ display: 'grid', gap: 5, fontSize: '0.75rem', color: 'var(--color-neutral-600, #475569)' }}>Search provider or bank details
            <input value={payoutSearch} onChange={event => setPayoutSearch(event.target.value)} placeholder="Name, phone, bank, account, reference…" aria-label="Search provider wallet balances" style={{ width: '100%', minWidth: 0, boxSizing: 'border-box', padding: '9px 11px', border: '1px solid var(--color-border, #cbd5e1)', borderRadius: 8, background: 'var(--color-surface, #fff)', color: 'var(--color-text, #0f172a)' }} />
          </label>
          <label style={{ display: 'grid', gap: 5, fontSize: '0.75rem', color: 'var(--color-neutral-600, #475569)' }}>Wallet status
            <select value={payoutFilter} onChange={event => setPayoutFilter(event.target.value)} aria-label="Filter provider wallets" style={{ width: '100%', padding: '9px 11px', border: '1px solid var(--color-border, #cbd5e1)', borderRadius: 8, background: 'var(--color-surface, #fff)', color: 'var(--color-text, #0f172a)' }}>
              <option value="all">All wallets</option><option value="ready">Ready for transfer</option><option value="missing">Missing bank details</option><option value="below">Below minimum balance</option>
            </select>
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'flex-end' }}><span aria-live="polite" style={{ fontSize: '0.78rem', color: 'var(--color-neutral-600, #475569)', whiteSpace: 'nowrap' }}>{visibleSettlements.length} of {pendingSettlements.length} shown</span>{(payoutSearch || payoutFilter !== 'all') && <Button size="sm" variant="ghost" onClick={() => { setPayoutSearch(''); setPayoutFilter('all'); }}>Clear</Button>}</div>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table className="admin-table">
            <thead>
              <tr>
                <th style={{ width: '25%' }}>Contractor Partner</th>
                <th style={{ width: '22%' }}>Bank Institution</th>
                <th style={{ width: '20%' }}>Account Reference</th>
                <th style={{ width: '18%', textAlign: 'right' }}>Net Balance (LKR)</th>
                <th style={{ width: '15%', textAlign: 'right' }}>Payout Status</th>
                <th style={{ width: '15%', textAlign: 'right' }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {pendingSettlements.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ padding: '36px', textAlign: 'center', color: '#64748b' }}>
                    {previewLoading ? 'Loading provider wallet balances…' : previewError ? 'Wallet balances could not be loaded. Retry the preview above.' : 'No contractor balances currently eligible for payout.'}
                  </td>
                </tr>
              ) : visibleSettlements.length === 0 ? (
                <tr><td colSpan={6} style={{ padding: '32px', textAlign: 'center', color: '#64748b' }}>No wallets match this search or status filter. <button type="button" onClick={() => { setPayoutSearch(''); setPayoutFilter('all'); }} style={{ marginLeft: 6, border: 0, background: 'transparent', color: 'var(--color-brand-700, #174d3d)', cursor: 'pointer', fontWeight: 700 }}>Clear filters</button></td></tr>
              ) : (
                visibleSettlements.map((item, index) => (
                  <tr key={item.providerId ?? `provider-${index}`}>
                    <td>
                      <b style={{ color: 'var(--color-text, #0f172a)', display: 'block' }}>{item.fullName}</b>
                      <span style={{ fontSize: '0.74rem', color: 'var(--color-neutral-500, #64748b)' }}>{item.phone}</span>
                    </td>
                    <td>
                      <b style={{ display: 'block' }}>{item.bankName || 'Not provided'}</b>
                      <small style={{ color: 'var(--color-neutral-500, #64748b)' }}>{item.accountHolderName || 'No account holder'} · {item.bankBranch || 'No branch'}</small>
                    </td>
                    <td>
                      <code style={{ fontSize: '0.78rem', background: 'var(--color-neutral-100, #f1f5f9)', padding: '2px 6px', borderRadius: 4 }}>
                        {item.accountNumber}
                      </code>
                    </td>
                    <td style={{ textAlign: 'right', fontWeight: 700, color: 'var(--color-brand-700, #174d3d)' }}>
                      LKR {item.balance.toLocaleString()}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <Badge variant={item.status === 'ready' && item.bankDetailsComplete ? 'success' : 'neutral'} dot={false}>
                        {!item.bankDetailsComplete ? 'BANK DETAILS NEEDED' : item.status === 'ready' ? 'READY' : 'BELOW THRESHOLD'}
                      </Badge>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={recordingProviderId !== null || !payoutResult?.batchId || !Array.isArray(payoutResult?.disbursements) || !payoutResult.disbursements.some(record => record && record.providerId === item.providerId)}
                        onClick={async () => {
                          const prepared = Array.isArray(payoutResult?.disbursements)
                            ? payoutResult.disbursements.find(record => record && record.providerId === item.providerId)
                            : null;
                          if (!prepared || !currentUser?.token || item.providerId === null || item.providerId === undefined || recordingProviderId !== null) return;
                          const bankReference = window.prompt('Enter the bank reference after you have completed this transfer externally:');
                          if (!bankReference || !bankReference.trim()) return;
                          if (bankReference.trim().length > 200) {
                            window.alert('Bank reference must be 200 characters or fewer.');
                            return;
                          }
                          setRecordingProviderId(item.providerId);
                          try {
                            const response = await fetch(API_BASE + '/admin/payouts/confirm', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + currentUser.token },
                              body: JSON.stringify({ providerId: item.providerId, batchId: payoutResult.batchId, amount: prepared.amount, bankReference: bankReference.trim() })
                            });
                            const result = await response.json().catch(() => ({}));
                            if (!response.ok) throw new Error(result.error || 'Could not record bank transfer');
                            window.alert('Recorded LKR ' + Number(result.amount).toLocaleString() + ' against bank reference ' + result.bankReference + '.');
                            await loadPayoutPreview();
                          } catch (error) {
                            window.alert(error.message || 'Could not record the bank transfer.');
                          } finally {
                            setRecordingProviderId(null);
                          }
                        }}
                        loading={recordingProviderId === item.providerId}
                      >Record Paid</Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Batch Settle Confirmation Modal */}
      <ConfirmDialog
        isOpen={confirmModalOpen}
        onClose={() => setConfirmModalOpen(false)}
        onConfirm={async () => {
          setConfirmModalOpen(false);
          await onRunPayout();
        }}
        title="Prepare Manual Bank Transfer Instructions?"
        message={`Prepare a transfer instruction file for LKR ${totalEligibleAmount.toLocaleString()} across ${eligibleSettlements.length} providers? This does not transfer funds or debit provider wallets. After completing each bank transfer externally, an administrator must record its bank reference to settle the wallet ledger.`}
        confirmLabel="Prepare Transfer File"
        isDanger={false}
      />
    </div>
  );
}
