import React, { useCallback, useEffect, useState } from 'react';
import { Banknote, RefreshCw, Send, ShieldCheck, Clock3 } from 'lucide-react';
import { Card, Badge, Button } from '../../design-system';
import { API_BASE } from '../../config';

const money = value => `LKR ${Number(value || 0).toLocaleString('en-LK')}`;

export default function PartnerCommissionSettlement({ currentUser, partnerLabel = 'service partner' }) {
  const [account, setAccount] = useState(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [amount, setAmount] = useState('');
  const [bankReference, setBankReference] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadAccount = useCallback(async () => {
    if (!currentUser?.token) { setLoading(false); return; }
    setLoading(true);
    setError('');
    try {
      const response = await fetch(`${API_BASE}/partner/commission-account`, {
        headers: { Authorization: `Bearer ${currentUser.token}` }
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not load commission balance.');
      setAccount(data);
    } catch (err) {
      setError(err.message || 'Could not load commission balance.');
    } finally {
      setLoading(false);
    }
  }, [currentUser?.token]);

  useEffect(() => { loadAccount(); }, [loadAccount]);

  async function submitTransfer(e) {
    e.preventDefault();
    if (!currentUser?.token || submitting) return;
    setSubmitting(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch(`${API_BASE}/partner/commission-settlements`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${currentUser.token}` },
        body: JSON.stringify({ amount: Number(amount), bankReference: bankReference.trim() })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not submit transfer reference.');
      setNotice(data.message || 'Transfer reference submitted for verification.');
      setAmount('');
      setBankReference('');
      await loadAccount();
    } catch (err) {
      setError(err.message || 'Could not submit transfer reference.');
    } finally {
      setSubmitting(false);
    }
  }

  const bank = account?.bankDetails || {};
  const requests = Array.isArray(account?.requests) ? account.requests : [];
  return (
    <Card style={{ padding: 20, display: 'grid', gap: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '1.05rem', color: 'var(--color-neutral-900, #0f172a)' }}>ARY Commission Settlement</h3>
          <p style={{ margin: '4px 0 0', fontSize: '0.8rem', color: 'var(--color-neutral-500, #64748b)' }}>Pay commission due by bank transfer and submit the transfer reference for Admin verification.</p>
        </div>
        <Button size="sm" variant="outline" onClick={loadAccount} loading={loading}><RefreshCw size={14} /> Refresh</Button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: 10 }}>
        {[
          ['Commission due', account?.due],
          ['Awaiting review', account?.pending],
          ['Verified paid', account?.paid],
          ['Available to submit', account?.availableToSubmit]
        ].map(([label, value]) => (
          <div key={label} style={{ padding: 12, border: '1px solid var(--color-border-subtle, #e2e8f0)', borderRadius: 9 }}>
            <small style={{ color: 'var(--color-neutral-500, #64748b)' }}>{label}</small>
            <div style={{ marginTop: 4, fontWeight: 800, color: label === 'Available to submit' ? 'var(--color-brand-700, #174d3d)' : 'var(--color-neutral-900, #0f172a)' }}>{loading ? '—' : money(value)}</div>
          </div>
        ))}
      </div>
      {bank.instructionsConfigured ? (
        <div style={{ padding: 13, borderRadius: 9, background: 'var(--color-surface-subtle, #f8fafc)', border: '1px solid var(--color-border-subtle, #e2e8f0)', fontSize: '0.84rem' }}>
          <b style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 8 }}><Banknote size={16} /> ARY official bank account</b>
          <div><b>Bank:</b> {bank.bankName}</div>
          <div><b>Account name:</b> {bank.accountName}</div>
          <div><b>Account number:</b> {bank.accountNumber}</div>
          {bank.branch && <div><b>Branch:</b> {bank.branch}</div>}
          <small style={{ display: 'block', marginTop: 7, color: 'var(--color-neutral-500, #64748b)' }}>Transfer only to this verified ARY account. Keep your bank receipt until Admin verifies the credit.</small>
        </div>
      ) : (
        <div role="note" style={{ padding: 12, borderRadius: 9, background: 'var(--color-warning-50, #fffbeb)', border: '1px solid var(--color-warning-200, #fde68a)', color: 'var(--color-warning-900, #78350f)', fontSize: '0.82rem' }}>
          ARY bank details have not been configured yet. Do not transfer money to an unverified account. Contact ARY Admin for the official bank details.
        </div>
      )}
      {error && <div role="alert" style={{ color: 'var(--color-danger-700, #b91c1c)', fontSize: '0.82rem' }}>{error}</div>}
      {notice && <div role="status" style={{ color: 'var(--color-success-700, #047857)', fontSize: '0.82rem' }}>{notice}</div>}
      <form onSubmit={submitTransfer} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10, alignItems: 'end' }}>
        <label style={{ display: 'grid', gap: 5, fontSize: '0.78rem', color: 'var(--color-neutral-600, #475569)' }}>Amount (LKR)
          <input required type="number" min="1" step="1" max={Math.max(0, Number(account?.availableToSubmit || 0))} value={amount} onChange={e => setAmount(e.target.value)} placeholder="Enter amount" disabled={loading || Number(account?.availableToSubmit || 0) <= 0} style={{ minHeight: 40, padding: '8px 10px', border: '1px solid var(--color-border, #cbd5e1)', borderRadius: 8, background: 'var(--color-surface, #fff)', color: 'var(--color-text, #0f172a)' }} />
        </label>
        <label style={{ display: 'grid', gap: 5, fontSize: '0.78rem', color: 'var(--color-neutral-600, #475569)' }}>Bank transfer reference
          <input required minLength="3" maxLength="80" value={bankReference} onChange={e => setBankReference(e.target.value)} placeholder="Reference from your bank receipt" disabled={loading || Number(account?.availableToSubmit || 0) <= 0} style={{ minHeight: 40, padding: '8px 10px', border: '1px solid var(--color-border, #cbd5e1)', borderRadius: 8, background: 'var(--color-surface, #fff)', color: 'var(--color-text, #0f172a)' }} />
        </label>
        <Button type="submit" disabled={loading || submitting || !account?.bankDetails?.instructionsConfigured || Number(account?.availableToSubmit || 0) <= 0}><Send size={14} /> Submit transfer reference</Button>
      </form>
      <div>
        <b style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: '0.88rem' }}><Clock3 size={15} /> Recent commission transfers</b>
        {requests.length ? <div style={{ display: 'grid', gap: 7, marginTop: 9 }}>
          {requests.slice(0, 8).map(item => <div key={item.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '9px 11px', border: '1px solid var(--color-border-subtle, #e2e8f0)', borderRadius: 8, fontSize: '0.8rem' }}>
            <div><b>{money(item.amount)}</b><small style={{ display: 'block', color: 'var(--color-neutral-500, #64748b)' }}>Ref: {item.bankReference} · {new Date(item.submittedAt).toLocaleDateString('en-LK')}</small></div>
            <Badge variant={item.status === 'paid' ? 'success' : item.status === 'rejected' ? 'danger' : 'warning'} dot={false}>{item.status === 'paid' ? 'Verified paid' : item.status === 'rejected' ? 'Rejected' : 'Pending review'}</Badge>
          </div>)}
        </div> : <p style={{ color: 'var(--color-neutral-500, #64748b)', fontSize: '0.8rem', marginBottom: 0 }}>No transfer references submitted yet.</p>}
      </div>
      <small style={{ color: 'var(--color-neutral-500, #64748b)' }}><ShieldCheck size={13} style={{ verticalAlign: 'middle' }} /> Only transfers confirmed against ARY's bank statement are marked paid. This is a manual bank-transfer process, not an automatic payment gateway.</small>
    </Card>
  );
}
