import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BrowserRouter, Link, useNavigate } from 'react-router-dom';
import { BriefcaseBusiness, LogIn, LogOut, RefreshCw, ShieldCheck, UserRound, ArrowLeftRight, Banknote, Wifi, WifiOff } from 'lucide-react';
import { AuthProvider, useAuth } from '../../context/AuthContext';
import { API_BASE } from '../../config';
import { getFriendlyErrorMessage } from '../../utils/errorMessage';
import { subscribeToAppEvents } from '../../utils/events';
import ProviderDashboard from '../../components/provider/ProviderDashboard';
import AuthModal from '../../components/common/AuthModal';
import NotificationCenter from '../../components/common/NotificationCenter';
import OfflineBanner from '../../components/common/OfflineBanner';
import { ThemeToggle, Button, LanguageSwitcher } from '../../design-system';
import { LanguageProvider } from '../../utils/i18n';
import { App } from '@capacitor/app';

function ProviderWorkspace() {
  const { currentUser, openAuthModal, logout, switchRole } = useAuth();
  const navigate = useNavigate();
  const [bookings, setBookings] = useState([]);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState('');
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const bookingsRequestRef = useRef(0);

  // Network online/offline monitor
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Hardware Back Button for Capacitor on Android
  const lastBackPressRef = React.useRef(0);
  useEffect(() => {
    const handleBackButton = () => {
      // If modals are open, the back button dismisses them
      const openBackdrop = document.querySelector('.modal-backdrop, .modal-overlay, [role="dialog"]');
      if (openBackdrop) {
        const closeBtn = openBackdrop.querySelector('button[aria-label="Close"], button[aria-label="Dismiss"], .modal-close');
        if (closeBtn) {
          closeBtn.click();
          return;
        }
      }
      if (window.history.length > 1 && window.location.pathname !== '/' && window.location.pathname !== '/provider') {
        window.history.back();
        return;
      }
      const now = Date.now();
      if (now - lastBackPressRef.current < 2000) {
        App.exitApp();
      } else {
        lastBackPressRef.current = now;
        setNotice('Press back again to exit ARY Partner');
      }
    };
    const listenerPromise = App.addListener('backButton', handleBackButton);
    return () => {
      listenerPromise.then(h => h?.remove?.());
    };
  }, []);

  const fetchBookings = useCallback(async () => {
    const requestId = ++bookingsRequestRef.current;
    if (!currentUser?.token || currentUser.accountType !== 'provider') {
      setBookings([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const response = await fetch(`${API_BASE}/bookings`, {
        headers: { Authorization: `Bearer ${currentUser.token}` }
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not load provider bookings.');
      if (requestId !== bookingsRequestRef.current) return;
      if (!Array.isArray(data.bookings)) throw new Error('The server returned an unexpected bookings list. Please refresh.');
      setBookings(data.bookings.filter(booking => booking && typeof booking === 'object' && booking.id !== null && booking.id !== undefined));
    } catch (error) {
      if (requestId === bookingsRequestRef.current) setNotice(getFriendlyErrorMessage(error, 'Could not load bookings.'));
    } finally {
      if (requestId === bookingsRequestRef.current) setLoading(false);
    }
  }, [currentUser]);

  useEffect(() => {
    fetchBookings();
    return () => { bookingsRequestRef.current += 1; };
  }, [fetchBookings]);

  useEffect(() => {
    if (!currentUser || currentUser.accountType !== 'provider') return undefined;
    const refresh = () => fetchBookings();
    return subscribeToAppEvents(currentUser?.token, {
      'booking:created': refresh,
      'booking:status_updated': refresh,
      'booking:quote_sent': refresh,
      'booking:quote_decided': refresh,
      'booking:reschedule_requested': refresh,
      'booking:reschedule_decided': refresh,
      'grocery:order_created': refresh,
      'grocery:order_updated': refresh,
      'driver:job_updated': refresh
    });
  }, [currentUser, fetchBookings]);

  async function updateBookingStatus(bookingId, status) {
    if (!currentUser?.token) return;
    try {
      const response = await fetch(`${API_BASE}/bookings/${bookingId}/status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${currentUser.token}`
        },
        body: JSON.stringify({ status })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not update booking status.');
      setNotice(`Booking status updated to ${status.replaceAll('_', ' ')}.`);
      await fetchBookings();
    } catch (error) {
      setNotice(getFriendlyErrorMessage(error, 'Could not update booking status.'));
    }
  }

  async function confirmCashPayment(bookingId, amount) {
    if (!currentUser?.token || !bookingId) return false;
    try {
      const response = await fetch(`${API_BASE}/bookings/${encodeURIComponent(bookingId)}/cash-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${currentUser.token}` },
        body: JSON.stringify({ amount })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not record cash received.');
      setNotice(data.message || 'Cash payment recorded.');
      await fetchBookings();
      return true;
    } catch (error) {
      setNotice(getFriendlyErrorMessage(error, 'Could not record cash received.'));
      return false;
    }
  }

  async function decideReschedule(bookingId, decision) {
    if (!currentUser?.token) return;
    try {
      const response = await fetch(`${API_BASE}/bookings/${encodeURIComponent(bookingId)}/reschedule`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${currentUser.token}` },
        body: JSON.stringify({ decision })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not update reschedule request.');
      setNotice(data.message || 'Reschedule request updated.');
      await fetchBookings();
    } catch (error) { setNotice(getFriendlyErrorMessage(error, 'Could not update reschedule request.')); }
  }

  const isProvider = currentUser?.accountType === 'provider';

  return (
    <div className="provider-app-shell ary-app-root ary-provider-root">
      <OfflineBanner />
      <header className="provider-main-header">
        <div className="provider-header-brand-group">
          <Link to="." className="brand" aria-label="ARY Services Provider home">
            <span className="brand-mark">A</span><span>ARY <b>Provider</b></span>
          </Link>
          <span className="provider-brand-tag">
            <BriefcaseBusiness size={12} /> Partner
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <LanguageSwitcher />
          <ThemeToggle />
          {isProvider ? (
            <div className="user-profile role-header-user-profile" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <NotificationCenter />
              <span className="user-badge" title="Provider account">
                <UserRound size={14} />
                <span>{currentUser.fullName}</span>
              </span>
              {(currentUser.roles || []).includes('customer') && (
                <button
                  type="button"
                  className="sign-in"
                  onClick={async () => {
                    try {
                      await switchRole('customer');
                      if (window.location.pathname.endsWith('provider.html')) {
                        window.location.href = '/';
                      } else {
                        setNotice('Customer role session activated. Open the ARY Customer app to continue.');
                      }
                    } catch (error) {
                      setNotice(getFriendlyErrorMessage(error));
                    }
                  }}
                  title="Switch to Customer Mode"
                >
                  <ArrowLeftRight size={13} style={{ marginRight: 4 }} /> Customer app
                </button>
              )}
              <button
                type="button"
                className="sign-out-btn"
                onClick={() => logout()}
                aria-label="Sign out"
              >
                <LogOut size={14} />
              </button>
            </div>
          ) : (
            <button className="sign-in" onClick={() => openAuthModal('login')}>
              <LogIn size={14} /> Sign in
            </button>
          )}
        </div>
      </header>

      {isProvider ? (
        <ProviderDashboard
          bookings={bookings}
          isLoading={loading}
          onRefresh={fetchBookings}
          onUpdateStatus={updateBookingStatus}
          onConfirmCashPayment={confirmCashPayment}
          onDecideReschedule={decideReschedule}
          notice={notice}
          onSetNotice={setNotice}
        />
      ) : (
        <main className="provider-workspace-container" style={{ minHeight: '80vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <section className="provider-guest-hero">
            <div className="provider-guest-icon-wrap">
              <ShieldCheck size={32} />
            </div>
            <div className="provider-guest-eyebrow">
              <BriefcaseBusiness size={13} /> ARY SERVICE PARTNER HUB
            </div>
            <h1 className="provider-guest-title">
              Grow Your Business on Your Terms
            </h1>
            <p className="provider-guest-subtitle">
              Join Sri Lanka's leading on-demand service network for verified electricians, plumbers, technicians, and local merchants with direct customer dispatches.
            </p>

            <div className="provider-guest-features">
              <div className="provider-guest-feature-card">
                <div className="provider-guest-feature-icon green">
                  <BriefcaseBusiness size={18} />
                </div>
                <div>
                  <div className="provider-guest-feature-title">Direct Customer Bookings</div>
                  <p className="provider-guest-feature-desc">Receive real-time service requests in your area with 1-tap accept and Google Maps navigation.</p>
                </div>
              </div>

              <div className="provider-guest-feature-card">
                <div className="provider-guest-feature-icon blue">
                  <Banknote size={18} />
                </div>
                <div>
                  <div className="provider-guest-feature-title">Instant Cash on Completion</div>
                  <p className="provider-guest-feature-desc">Collect full service charges directly from clients upon job completion with digital wallet tracking.</p>
                </div>
              </div>

              <div className="provider-guest-feature-card">
                <div className="provider-guest-feature-icon amber">
                  <ShieldCheck size={18} />
                </div>
                <div>
                  <div className="provider-guest-feature-title">Verified Pro Reputation</div>
                  <p className="provider-guest-feature-desc">Showcase your trade certifications, customer reviews, and earn top ranking across Sri Lanka.</p>
                </div>
              </div>
            </div>

            <button
              type="button"
              className="provider-guest-signin-btn"
              onClick={() => openAuthModal('login')}
            >
              <LogIn size={18} /> Sign in to Partner Hub
            </button>
          </section>
        </main>
      )}

      <AuthModal onNotice={setNotice} />
      {notice && (
        <div className="toast" role="status">
          {notice}
          <button onClick={() => setNotice('')} aria-label="Dismiss">×</button>
        </div>
      )}
    </div>
  );
}

export default function ProviderApp() {
  return (
    <LanguageProvider>
      <AuthProvider defaultPortal="provider">
        <BrowserRouter>
          <ProviderWorkspace/>
        </BrowserRouter>
      </AuthProvider>
    </LanguageProvider>
  );
}
