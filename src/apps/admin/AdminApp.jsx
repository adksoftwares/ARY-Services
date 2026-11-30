import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BrowserRouter, Link, useNavigate } from 'react-router-dom';
import { LogIn, ShieldCheck, ShieldAlert, UserCheck, Radio, Scale, ArrowLeftRight, LogOut, UserRound } from 'lucide-react';
import { AuthProvider, useAuth } from '../../context/AuthContext';
import { API_BASE } from '../../config';
import AdminWorkspace from '../../components/admin/AdminWorkspace';
import AuthModal from '../../components/common/AuthModal';
import OfflineBanner from '../../components/common/OfflineBanner';
import { subscribeToAppEvents } from '../../utils/events';
import { ThemeToggle, Button, LanguageSwitcher } from '../../design-system';
import { LanguageProvider } from '../../utils/i18n';
import { App } from '@capacitor/app';

const initialServices = [
  { id: 1, name: 'Food Shops', slug: 'food-shops', description: 'Explore local shops and place an order', color: 'peach' },
  { id: 2, name: 'Electrical Repair', slug: 'electrical-repair', description: 'Electricians for home and business', color: 'yellow' },
  { id: 3, name: 'Plumbing', slug: 'plumbing', description: 'Repairs, fittings and maintenance', color: 'blue' },
  { id: 4, name: 'Grocery Products', slug: 'grocery-products', description: 'Shop everyday grocery items by weight, volume and pack size', color: 'peach' },
  { id: 5, name: 'Other Services', slug: 'other-services', description: 'Discover more services near you', color: 'lilac' }
];

function AdminPortal() {
  const { currentUser, openAuthModal, logout, switchRole } = useAuth();
  const navigate = useNavigate();
  const [adminUsers, setAdminUsers] = useState([]);
  const [services, setServices] = useState(initialServices);
  const [isLoadingUsers, setIsLoadingUsers] = useState(false);
  const [notice, setNotice] = useState('');
  const usersRequestRef = useRef(0);
  const lastBackPressRef = useRef(0);
  const isAdmin = currentUser?.accountType === 'admin';

  // Hardware Back Button for Capacitor on Android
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
      if (window.history.length > 1 && window.location.pathname !== '/' && window.location.pathname !== '/admin') {
        window.history.back();
        return;
      }
      const now = Date.now();
      if (now - lastBackPressRef.current < 2000) {
        App.exitApp();
      } else {
        lastBackPressRef.current = now;
        setNotice('Press back again to exit ARY Admin');
      }
    };
    const listenerPromise = App.addListener('backButton', handleBackButton);
    return () => {
      listenerPromise.then(h => h?.remove?.());
    };
  }, []);

  const fetchAdminUsers = useCallback(async () => {
    const requestId = ++usersRequestRef.current;
    if (!currentUser?.token || currentUser.accountType !== 'admin') {
      setAdminUsers([]);
      setIsLoadingUsers(false);
      return;
    }
    setIsLoadingUsers(true);
    try {
      const response = await fetch(`${API_BASE}/admin/users`, {
        headers: { Authorization: `Bearer ${currentUser.token}` }
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not load registered accounts.');
      if (requestId !== usersRequestRef.current) return;
      if (!Array.isArray(data.users)) throw new Error('The server returned an unexpected user list. Please refresh.');
      setAdminUsers(data.users.filter(user => user && typeof user === 'object' && user.id !== null && user.id !== undefined));
    } catch (error) {
      if (requestId === usersRequestRef.current) setNotice(error.message || 'Could not load registered accounts.');
    } finally {
      if (requestId === usersRequestRef.current) setIsLoadingUsers(false);
    }
  }, [currentUser?.token, currentUser?.accountType]);

  useEffect(() => {
    fetchAdminUsers();
    return () => { usersRequestRef.current += 1; };
  }, [fetchAdminUsers]);

  useEffect(() => {
    if (!isAdmin) return undefined;
    const refresh = () => fetchAdminUsers();
    return subscribeToAppEvents(currentUser?.token, {
      'driver:application_created': refresh,
      'driver:application_reviewed': refresh,
      'user:registered': refresh,
      'user:status_changed': refresh
    });
  }, [isAdmin, fetchAdminUsers, currentUser?.token]);

  return (
    <div className="admin-app-shell ary-app-root ary-admin-root">
      <OfflineBanner />
      {isAdmin ? (
        <AdminWorkspace
          adminUsers={adminUsers}
          setAdminUsers={setAdminUsers}
          services={services}
          setServices={setServices}
          isLoadingUsers={isLoadingUsers}
          fetchAdminUsers={fetchAdminUsers}
          onNotice={setNotice}
        />
      ) : (
        <>
          <header className="topbar admin-main-header">
            <div className="admin-header-brand-group">
              <Link to="/admin" className="brand" aria-label="ARY Services Admin home">
                <span className="brand-mark" style={{ background: '#e11d48' }}>A</span>
                <span>ARY <b>Admin</b></span>
              </Link>
              <span className="admin-brand-tag">
                <ShieldAlert size={12} /> Super Admin
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <LanguageSwitcher />
              <ThemeToggle />
              <button className="sign-in" onClick={() => openAuthModal('login')}>
                <LogIn size={14} /> Admin sign in
              </button>
            </div>
          </header>

          <main className="admin-workspace-container" style={{ minHeight: '80vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <section className="admin-guest-hero">
              <div className="admin-guest-icon-wrap">
                <ShieldCheck size={32} />
              </div>
              <div className="admin-guest-eyebrow">
                <ShieldAlert size={13} /> ARY ENTERPRISE CONTROL CONSOLE
              </div>
              <h1 className="admin-guest-title">
                Super Administrator Workspace
              </h1>
              <p className="admin-guest-subtitle">
                Authorized master access for platform security, KYC identity approvals, customer disputes, live GPS dispatches, and financial settlements.
              </p>

              <div className="admin-guest-features">
                <div className="admin-guest-feature-card">
                  <div className="admin-guest-feature-icon red">
                    <UserCheck size={18} />
                  </div>
                  <div>
                    <div className="admin-guest-feature-title">KYC & Identity Verification</div>
                    <p className="admin-guest-feature-desc">Audit citizen NIC documents, driver vehicle revenue licenses, and trade certificates with tamper-proof logs.</p>
                  </div>
                </div>

                <div className="admin-guest-feature-card">
                  <div className="admin-guest-feature-icon blue">
                    <Radio size={18} />
                  </div>
                  <div>
                    <div className="admin-guest-feature-title">Live Dispatch & Dispute Oversight</div>
                    <p className="admin-guest-feature-desc">Monitor real-time ride-hailing trips and grocery deliveries, resolve booking escalations, and reassign jobs.</p>
                  </div>
                </div>

                <div className="admin-guest-feature-card">
                  <div className="admin-guest-feature-icon emerald">
                    <Scale size={18} />
                  </div>
                  <div>
                    <div className="admin-guest-feature-title">Secure Escrow & Settlement</div>
                    <p className="admin-guest-feature-desc">Audit platform fee commissions, manage provider wallets, and approve CEFT manual bank payout manifests.</p>
                  </div>
                </div>
              </div>

              <button
                type="button"
                className="admin-guest-signin-btn"
                onClick={() => openAuthModal('login')}
              >
                <LogIn size={18} /> Sign In to Super Admin Console
              </button>
            </section>
          </main>
        </>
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

export default function AdminApp() {
  return (
    <LanguageProvider>
      <AuthProvider>
        <BrowserRouter>
          <AdminPortal />
        </BrowserRouter>
      </AuthProvider>
    </LanguageProvider>
  );
}
