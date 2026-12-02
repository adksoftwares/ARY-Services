import React, { useEffect, useState } from 'react';
import { BrowserRouter, Link, useNavigate } from 'react-router-dom';
import {
  Bike,
  LogIn,
  LogOut,
  ShieldCheck,
  UserRound,
  Sun,
  Navigation,
  Radio,
  Clock,
  Layers,
  ChevronRight,
  Zap,
  DollarSign
} from 'lucide-react';
import { AuthProvider, useAuth } from '../../context/AuthContext';
import { API_BASE } from '../../config';
import { getFriendlyErrorMessage } from '../../utils/errorMessage';
import { subscribeToAppEvents } from '../../utils/events';
import DriverWorkspace from '../../components/driver/DriverWorkspace';
import AuthModal from '../../components/common/AuthModal';
import NotificationCenter from '../../components/common/NotificationCenter';
import OfflineBanner from '../../components/common/OfflineBanner';
import { ThemeToggle, Button, LanguageSwitcher } from '../../design-system';
import { LanguageProvider } from '../../utils/i18n';
import { App } from '@capacitor/app';

function DriverPortal() {
  const { currentUser, openAuthModal, logout } = useAuth();
  const navigate = useNavigate();
  const [notice, setNotice] = useState('');
  const [activeTab, setActiveTab] = useState('cockpit'); // 'cockpit' | 'trips' | 'streams' | 'profile'
  const isDriver = currentUser?.accountType === 'driver';

  // Capacitor hardware back-button listener
  const lastBackPressRef = React.useRef(0);
  useEffect(() => {
    const handleBackButton = () => {
      const openBackdrop = document.querySelector('.modal-backdrop, .modal-overlay, [role="dialog"]');
      if (openBackdrop) {
        const closeBtn = openBackdrop.querySelector('button[aria-label="Close"], button[aria-label="Dismiss"], .modal-close');
        if (closeBtn) {
          closeBtn.click();
          return;
        }
      }
      if (activeTab !== 'cockpit') {
        setActiveTab('cockpit');
        return;
      }
      const now = Date.now();
      if (now - lastBackPressRef.current < 2000) {
        App.exitApp();
      } else {
        lastBackPressRef.current = now;
        setNotice('Press back again to exit ARY Driver');
      }
    };
    const listenerPromise = App.addListener('backButton', handleBackButton);
    return () => {
      listenerPromise.then(h => h?.remove?.());
    };
  }, [activeTab]);

  useEffect(() => {
    if (!isDriver) return undefined;
    const notify = () => setNotice('Driver dispatch updated. Refreshing jobs...');
    return subscribeToAppEvents(currentUser?.token, {
      'driver:job_created': notify,
      'driver:job_updated': notify,
      'driver:application_reviewed': notify
    });
  }, [isDriver, currentUser?.token]);

  return (
    <div className="driver-app-shell ary-app-root ary-driver-root">
      <OfflineBanner />

      {/* Modern Driver Native Header */}
      <header className="driver-main-header">
        <div className="driver-header-brand-group">
          <Link to="." className="brand" aria-label="ARY Services Driver Home" style={{ textDecoration: 'none' }}>
            <span className="brand-mark">A</span>
            <span style={{ fontSize: '1.02rem', fontWeight: 800, color: 'inherit', whiteSpace: 'nowrap' }}>
              ARY <b style={{ color: '#15803d' }}>Driver</b>
            </span>
          </Link>
        </div>

        <div className="driver-header-controls" style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
          <div className="driver-lang-desktop-wrap">
            <LanguageSwitcher />
          </div>
          <ThemeToggle />
          {isDriver ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <NotificationCenter />
              <button
                type="button"
                className="user-badge"
                onClick={() => setActiveTab('profile')}
                style={{
                  background: activeTab === 'profile' ? '#dcfce7' : '#f1f5f9',
                  color: activeTab === 'profile' ? '#15803d' : '#0f172a',
                  border: '1px solid #cbd5e1',
                  borderRadius: 9999,
                  padding: '4px 10px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: '12px',
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
              >
                <UserRound size={14} />
                <span>{currentUser.fullName ? currentUser.fullName.split(' ')[0] : 'Driver'}</span>
              </button>
            </div>
          ) : (
            <Button variant="primary" size="sm" onClick={() => openAuthModal('login')}>
              <LogIn size={14} /> Sign in
            </Button>
          )}
        </div>
      </header>

      {/* Main Content Area */}
      {isDriver ? (
        <DriverWorkspace
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          onNotice={setNotice}
        />
      ) : (
        /* Driver Partner Onboarding Cockpit */
        <main style={{ maxWidth: 460, margin: '18px auto', padding: '0 14px', boxSizing: 'border-box' }}>
          <section style={{
            background: 'var(--color-surface, #ffffff)',
            border: '1px solid var(--color-border-subtle, #e2e8f0)',
            borderRadius: 22,
            padding: '24px 18px',
            textAlign: 'center',
            boxShadow: '0 10px 28px rgba(0,0,0,0.06)'
          }}>
            <div style={{
              width: 56,
              height: 56,
              borderRadius: 16,
              background: '#dcfce7',
              color: '#15803d',
              display: 'grid',
              placeItems: 'center',
              margin: '0 auto 12px'
            }}>
              <Bike size={28} />
            </div>

            <h1 style={{ margin: '0 0 8px', fontSize: '1.4rem', fontWeight: 800, color: 'inherit', lineHeight: 1.25 }}>
              Go Online. Drive &amp; Earn.
            </h1>

            <p style={{ margin: '0 0 18px', fontSize: '0.88rem', color: '#64748b', lineHeight: 1.5 }}>
              Live radar dispatches, instant LKR cash fares, and 2-step PIN verification for Sri Lankan drivers.
            </p>

            <div className="driver-guest-chips" style={{ display: 'flex', justifyContent: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 20 }}>
              <span className="driver-guest-pill">🛺 Rides</span>
              <span className="driver-guest-pill">🛒 Grocery</span>
              <span className="driver-guest-pill">📦 Courier</span>
              <span className="driver-guest-pill">💵 Cash Fares</span>
            </div>

            <div style={{ display: 'grid', gap: 10, width: '100%' }}>
              <Button
                variant="primary"
                size="lg"
                onClick={() => openAuthModal('login')}
                style={{ width: '100%', minHeight: 52, fontSize: '1rem', fontWeight: 800, borderRadius: 14 }}
              >
                <LogIn size={18} /> Sign in to Driver Cockpit
              </Button>
              <button
                type="button"
                onClick={() => openAuthModal('register')}
                style={{
                  width: '100%',
                  minHeight: 46,
                  borderRadius: 14,
                  border: '1.5px solid #cbd5e1',
                  background: 'transparent',
                  color: 'inherit',
                  fontSize: '0.94rem',
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
              >
                Register New Driver Account
              </button>
            </div>
          </section>
        </main>
      )}

      {/* 4-Item High-Contrast Driver Mobile Bottom Navigation */}
      {isDriver && (
        <nav className="driver-bottom-nav" aria-label="Driver Mobile Navigation">
          <button
            type="button"
            className={`driver-bottom-tab ${activeTab === 'cockpit' ? 'active' : ''}`}
            onClick={() => setActiveTab('cockpit')}
          >
            <span className="mob-nav-icon-box"><Navigation size={20} /></span>
            <span>Cockpit</span>
          </button>
          <button
            type="button"
            className={`driver-bottom-tab ${activeTab === 'trips' ? 'active' : ''}`}
            onClick={() => setActiveTab('trips')}
          >
            <span className="mob-nav-icon-box"><Clock size={20} /></span>
            <span>Trips</span>
          </button>
          <button
            type="button"
            className={`driver-bottom-tab ${activeTab === 'streams' ? 'active' : ''}`}
            onClick={() => setActiveTab('streams')}
          >
            <span className="mob-nav-icon-box"><Bike size={20} /></span>
            <span>Streams</span>
          </button>
          <button
            type="button"
            className={`driver-bottom-tab ${activeTab === 'profile' ? 'active' : ''}`}
            onClick={() => setActiveTab('profile')}
          >
            <span className="mob-nav-icon-box"><UserRound size={20} /></span>
            <span>Account</span>
          </button>
        </nav>
      )}

      <AuthModal onNotice={setNotice} />

      {notice && (
        <div className="toast" role="status">
          <span>{notice}</span>
          <button onClick={() => setNotice('')} aria-label="Dismiss">×</button>
        </div>
      )}
    </div>
  );
}

export default function DriverApp() {
  return (
    <LanguageProvider>
      <AuthProvider defaultPortal="driver">
        <BrowserRouter>
          <DriverPortal />
        </BrowserRouter>
      </AuthProvider>
    </LanguageProvider>
  );
}
