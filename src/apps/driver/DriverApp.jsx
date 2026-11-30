import React, { useEffect, useState } from 'react';
import { BrowserRouter, Link, useNavigate } from 'react-router-dom';
import {
  Bike,
  LogIn,
  LogOut,
  ShieldCheck,
  UserRound,
  ArrowLeftRight,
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
  const { currentUser, openAuthModal, logout, switchRole } = useAuth();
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
          <Link to="/" className="brand" aria-label="ARY Services Driver Home" style={{ textDecoration: 'none' }}>
            <span className="brand-mark">A</span>
            <span style={{ fontSize: '1.1rem', fontWeight: 800, color: 'inherit' }}>
              ARY <b style={{ color: '#15803d' }}>Driver</b>
            </span>
          </Link>
          <span className="driver-brand-tag">
            <Bike size={12} /> Partner
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <LanguageSwitcher />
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
        /* Driver Guest Onboarding Splash */
        <main style={{ maxWidth: 540, margin: '24px auto', padding: '0 16px', boxSizing: 'border-box' }}>
          <section style={{
            background: 'var(--color-surface, #ffffff)',
            border: '1px solid var(--color-border-subtle, #e2e8f0)',
            borderRadius: 24,
            padding: '32px 20px',
            textAlign: 'center',
            boxShadow: '0 8px 30px rgba(0,0,0,0.06)'
          }}>
            <div style={{
              width: 64,
              height: 64,
              borderRadius: 18,
              background: '#dcfce7',
              color: '#15803d',
              display: 'grid',
              placeItems: 'center',
              margin: '0 auto 16px'
            }}>
              <Bike size={32} />
            </div>

            <div style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              background: '#f0fdf4',
              color: '#15803d',
              fontSize: '11px',
              fontWeight: 800,
              padding: '4px 10px',
              borderRadius: 9999,
              letterSpacing: '0.04em',
              textTransform: 'uppercase',
              marginBottom: 10
            }}>
              <ShieldCheck size={14} />
              ARY Driver Cockpit
            </div>

            <h1 style={{ margin: '0 0 10px', fontSize: '1.65rem', fontWeight: 800, color: 'inherit', lineHeight: 1.25 }}>
              Drive, Deliver & Earn on Your Terms
            </h1>

            <p style={{ margin: '0 0 24px', fontSize: '0.92rem', color: '#64748b', lineHeight: 1.55 }}>
              Sign in with your Driver Partner account to receive nearby passenger rides, fresh market grocery deliveries, and courier dispatches with instant cash collection.
            </p>

            {/* Feature Highlights Grid */}
            <div style={{ display: 'grid', gap: 10, textAlign: 'left', marginBottom: 24 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', borderRadius: 14, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                <div style={{ width: 36, height: 36, borderRadius: 10, background: '#dcfce7', color: '#15803d', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                  <DollarSign size={18} />
                </div>
                <div>
                  <b style={{ fontSize: '0.92rem', display: 'block', color: 'inherit' }}>Instant Cash on Delivery</b>
                  <span style={{ fontSize: '0.78rem', color: '#64748b' }}>Collect full fares directly from customers upon PIN verification</span>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', borderRadius: 14, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                <div style={{ width: 36, height: 36, borderRadius: 10, background: '#eff6ff', color: '#1d4ed8', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                  <Navigation size={18} />
                </div>
                <div>
                  <b style={{ fontSize: '0.92rem', display: 'block', color: 'inherit' }}>Smart GPS Dispatch Radar</b>
                  <span style={{ fontSize: '0.78rem', color: '#64748b' }}>Nearby trips matched with Google Maps navigation and 1-tap claim</span>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', borderRadius: 14, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                <div style={{ width: 36, height: 36, borderRadius: 10, background: '#fef3c7', color: '#b45309', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                  <Zap size={18} />
                </div>
                <div>
                  <b style={{ fontSize: '0.92rem', display: 'block', color: 'inherit' }}>Multi-Stream Freedom</b>
                  <span style={{ fontSize: '0.78rem', color: '#64748b' }}>Switch freely between Tuk passenger rides, grocery items & parcels</span>
                </div>
              </div>
            </div>

            <Button
              variant="primary"
              size="lg"
              onClick={() => openAuthModal('login')}
              style={{ width: '100%', minHeight: 52, fontSize: '1rem', fontWeight: 800, borderRadius: 14 }}
            >
              <LogIn size={18} /> Sign in to Driver Cockpit
            </Button>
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
      <AuthProvider>
        <BrowserRouter>
          <DriverPortal />
        </BrowserRouter>
      </AuthProvider>
    </LanguageProvider>
  );
}
