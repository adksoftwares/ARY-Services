import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes, useNavigate, useLocation } from 'react-router-dom';
import {
  Search,
  ClipboardList,
  LogIn,
  LogOut,
  UserRound,
  ArrowRight,
  ShoppingBasket,
  Zap,
  Wrench,
  Sparkles,
  Package,
  Bike,
  Utensils,
  Moon,
  Sun,
  Shield,
  ShieldCheck,
  ShieldAlert,
  ShoppingBag,
  Bell,
  Home,
  MapPin,
  ChevronDown,
  BriefcaseBusiness,
  Navigation
} from 'lucide-react';
import CustomerLocationModal from '../../components/customer/CustomerLocationModal';
import { App } from '@capacitor/app';
import { fetchCurrentLocationAddress, fetchCurrentLocationCoords, getLastDetectedCoordinates, resolveCoordinates } from '../../utils/location';
import { AuthProvider, useAuth } from '../../context/AuthContext';
import { API_BASE } from '../../config';
import { getFriendlyErrorMessage } from '../../utils/errorMessage';
import { subscribeToAppEvents } from '../../utils/events';
import HeroSection from '../../components/customer/HeroSection';
import CategoryGrid from '../../components/customer/CategoryGrid';
import ProviderCatalog from '../../components/customer/ProviderCatalog';
import BookingModal from '../../components/customer/BookingModal';
import ReviewModal from '../../components/customer/ReviewModal';
import DisputeModal from '../../components/customer/DisputeModal';
import AccountView from '../../components/customer/AccountView';
import AuthModal from '../../components/common/AuthModal';
import Footer from '../../components/common/Footer';
import NotificationCenter from '../../components/common/NotificationCenter';
import OfflineBanner from '../../components/common/OfflineBanner';
import { Button, ThemeToggle, ToastProvider, Modal, LanguageSwitcher, useToast, Skeleton } from '../../design-system';
import { LanguageProvider, useT } from '../../utils/i18n';

// Route-level and heavy section code-splitting
const GroceryMarketplace = lazy(() => import('../../components/customer/GroceryMarketplace'));
const MobilityServices = lazy(() => import('../../components/customer/MobilityServices'));
const MyBookingsList = lazy(() => import('../../components/customer/MyBookingsList'));
const DesignSystemShowcase = lazy(() => import('../../components/design-system-showcase/DesignSystemShowcase'));

const SectionFallback = () => (
  <div style={{ padding: 'var(--space-6) var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
    <Skeleton height="28px" width="30%" />
    <Skeleton height="140px" width="100%" borderRadius="var(--radius-lg)" />
  </div>
);

const SERVICES = [
  { id: 1, name: 'Food Shops', slug: 'food-shops', description: 'Explore local shops and place an order', icon: ShoppingBasket, color: 'peach' },
  { id: 2, name: 'Electrical Repair', slug: 'electrical-repair', description: 'Electricians for home and business', icon: Zap, color: 'yellow' },
  { id: 3, name: 'Plumbing', slug: 'plumbing', description: 'Repairs, fittings and maintenance', icon: Wrench, color: 'blue' },
  { id: 4, name: 'Grocery Products', slug: 'grocery-products', description: 'Everyday grocery items by weight, volume and pack size', icon: Package, color: 'peach' },
  { id: 5, name: 'Other Services', slug: 'other-services', description: 'Discover more services near you', icon: Sparkles, color: 'lilac' }
];

function CustomerHeader({ address, launchCity, onOpenLocationModal, onOpenProfile }) {
  const { currentUser, openAuthModal, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  return (
    <header className="topbar customer-main-header">
      <div className="customer-header-brand-group" style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
        <Link to="/" className="brand" aria-label="ARY Services Home">
          <span className="brand-mark">A</span>
          <span>ARY <b>Services</b></span>
        </Link>

        {launchCity && !address && (
          <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>{launchCity}</span>
        )}

        {/* Dynamic Location Switcher Button */}
        <button
          type="button"
          onClick={onOpenLocationModal}
          className="header-location-pill mobile-hide-location"
          title="Click to view or change your delivery and service location"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '7px',
            background: 'var(--surface-muted, rgba(21, 128, 61, 0.08))',
            border: '1px solid var(--border-subtle, rgba(21, 128, 61, 0.25))',
            borderRadius: '9999px',
            padding: '5px 12px',
            fontSize: '12px',
            cursor: 'pointer',
            color: 'var(--text-primary, inherit)',
            maxWidth: '220px',
            transition: 'all 0.2s ease'
          }}
        >
          <span style={{
            width: '6px',
            height: '6px',
            borderRadius: '50%',
            background: '#10b981',
            boxShadow: '0 0 0 2px rgba(16, 185, 129, 0.2)',
            flexShrink: 0
          }} />
          <MapPin size={13} style={{ color: 'var(--brand-primary, #15803d)', flexShrink: 0 }} />
          <span style={{
            fontWeight: 600,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontSize: '12px'
          }}>
            {address || 'Select Location'}
          </span>
          <ChevronDown size={12} style={{ opacity: 0.6, flexShrink: 0 }} />
        </button>
      </div>

      <nav className="header-nav-links customer-header-links">
        <Link to="/" className={`nav-link-btn ${location.pathname === '/' ? 'active' : ''}`}>
          <Search size={15} /> Explore
        </Link>
        {currentUser && (
          <Link to="/bookings" className={`nav-link-btn ${location.pathname === '/bookings' ? 'active' : ''}`}>
            <ClipboardList size={15} /> My Bookings
          </Link>
        )}
      </nav>

      <div className="customer-header-controls" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
        <div className="desktop-header-controls" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <LanguageSwitcher />
          <ThemeToggle />
        </div>

        {currentUser ? (
          <div className="user-profile customer-header-user-actions">
            <NotificationCenter />
            <button
              type="button"
              className="user-badge"
              onClick={onOpenProfile}
              title="View account profile & roles"
              style={{ cursor: 'pointer', border: '1px solid var(--border-subtle)', background: 'transparent' }}
            >
              <UserRound size={14} />
              <span>{currentUser.fullName}</span>
            </button>
            <button
              className="sign-out-btn"
              onClick={() => { logout(); navigate('/'); }}
            >
              <LogOut size={14} /> Sign out
            </button>
          </div>
        ) : (
          <div className="header-guest-actions customer-header-guest-actions" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Button variant="primary" size="sm" className="header-signin-btn" onClick={() => openAuthModal('login')}>
              <LogIn size={14} /> Sign in
            </Button>
            <Button variant="secondary" size="sm" className="header-join-btn" onClick={() => openAuthModal('register')}>
              Join ARY <ArrowRight size={14} />
            </Button>
          </div>
        )}
      </div>
    </header>
  );
}

function CustomerMobileBottomNav({ bookingsCount = 0, onOpenProfile, onOpenAlerts }) {
  const { currentUser, openAuthModal } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  function scrollToSection(id) {
    navigate('/');
    setTimeout(() => {
      const el = document.getElementById(id);
      if (el) el.scrollIntoView({ behavior: 'smooth' });
    }, 100);
  }

  const isHome = location.pathname === '/';
  const isBookings = location.pathname === '/bookings';

  return (
    <nav className="mobile-bottom-nav customer-mobile-bottom-nav" aria-label="Customer Mobile Bottom Navigation">
      {/* 1. Home */}
      <Link to="/" className={`mob-nav-item ${isHome ? 'active' : ''}`}>
        <span className="mob-nav-icon-box"><Home size={20} /></span>
        <span>Explore</span>
      </Link>

      {/* 2. Bookings */}
      <Link
        to="/bookings"
        className={`mob-nav-item ${isBookings ? 'active' : ''}`}
        onClick={(e) => {
          if (!currentUser) {
            e.preventDefault();
            openAuthModal('login');
          }
        }}
      >
        <span className="mob-nav-icon-box">
          <ClipboardList size={20} />
          {bookingsCount > 0 && <span className="mob-nav-badge">{bookingsCount}</span>}
        </span>
        <span>Bookings</span>
      </Link>

      {/* 3. Orders */}
      <button
        type="button"
        className="mob-nav-item"
        onClick={() => scrollToSection('grocery-section')}
      >
        <span className="mob-nav-icon-box"><ShoppingBag size={20} /></span>
        <span>Orders</span>
      </button>

      {/* 4. Alerts / Notifications */}
      <button
        type="button"
        className="mob-nav-item"
        onClick={() => {
          if (!currentUser) {
            openAuthModal('login');
          } else if (onOpenAlerts) {
            onOpenAlerts();
          }
        }}
      >
        <span className="mob-nav-icon-box"><Bell size={20} /></span>
        <span>Alerts</span>
      </button>

      {/* 5. Account */}
      {currentUser ? (
        <button
          type="button"
          className="mob-nav-item"
          onClick={onOpenProfile}
        >
          <span className="mob-nav-icon-box"><UserRound size={20} /></span>
          <span>{currentUser.fullName ? currentUser.fullName.split(' ')[0] : 'Profile'}</span>
        </button>
      ) : (
        <button
          type="button"
          className="mob-nav-item"
          onClick={() => openAuthModal('login')}
        >
          <span className="mob-nav-icon-box"><LogIn size={20} /></span>
          <span>Sign In</span>
        </button>
      )}
    </nav>
  );
}

function CustomerWorkspace() {
  const { currentUser, openAuthModal, updateUserLocation } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const lastBackPressRef = React.useRef(0);
  const [query, setQuery] = useState('');
  const [address, setAddress] = useState(currentUser?.location || '');
  const [platformConfig, setPlatformConfig] = useState(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`${API_BASE}/platform/config`).then((response) => response.ok ? response.json() : null)
      .then((config) => { if (!cancelled && config) setPlatformConfig(config); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const [coords, setCoords] = useState(currentUser?.coords || null);
  const [locationModalOpen, setLocationModalOpen] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState(null);
  const [providers, setProviders] = useState([]);
  const [popularProviders, setPopularProviders] = useState([]);
  const [loadingProviders, setLoadingProviders] = useState(false);
  const [bookings, setBookings] = useState([]);
  const [loadingBookings, setLoadingBookings] = useState(false);
  const [notice, setNotice] = useState('');
  const [bookingProvider, setBookingProvider] = useState(null);
  const [bookingOpen, setBookingOpen] = useState(false);
  const [reviewBooking, setReviewBooking] = useState(null);
  const [disputeBookingItem, setDisputeBookingItem] = useState(null);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const autoDetectDoneRef = React.useRef(false);
  const providerRequestRef = React.useRef(0);
  const bookingRequestRef = React.useRef(0);

  // Auto-dismiss notice toast after 4 seconds to keep viewport completely clear
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => {
      setNotice('');
    }, 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  // Hardware Back Button Handling for Capacitor WebView & Native Android
  useEffect(() => {
    const handleBackButtonLogic = () => {
      // 1. First priority: Close any open modals or bottom sheets
      if (locationModalOpen) {
        setLocationModalOpen(false);
        return true;
      }
      if (profileModalOpen) {
        setProfileModalOpen(false);
        return true;
      }
      if (bookingOpen) {
        setBookingOpen(false);
        return true;
      }
      if (reviewBooking) {
        setReviewBooking(null);
        return true;
      }
      if (disputeBookingItem) {
        setDisputeBookingItem(null);
        return true;
      }

      // Check for any open generic modal / backdrop in DOM
      const activeModal = document.querySelector('.modal-overlay, .modal-backdrop, [role="dialog"]');
      if (activeModal) {
        const closeBtn = activeModal.querySelector('.modal-close, button[aria-label="Close"], button[aria-label="Dismiss"], button.close');
        if (closeBtn) {
          closeBtn.click();
          return true;
        }
      }

      // 2. Second priority: If not on home page ("/"), navigate back to home screen
      if (location.pathname !== '/') {
        navigate('/');
        return true;
      }

      // 3. Third priority: On home screen, double-tap back within 2 seconds to exit
      const now = Date.now();
      if (now - lastBackPressRef.current < 2000) {
        App.exitApp();
        return false;
      } else {
        lastBackPressRef.current = now;
        setNotice('Press back again to exit ARY Services');
        return true;
      }
    };

    window.__ARY_HANDLE_BACK__ = handleBackButtonLogic;

    const listenerPromise = App.addListener('backButton', () => {
      handleBackButtonLogic();
    });

    return () => {
      delete window.__ARY_HANDLE_BACK__;
      listenerPromise.then(h => h?.remove?.());
    };
  }, [
    locationModalOpen,
    profileModalOpen,
    bookingOpen,
    reviewBooking,
    disputeBookingItem,
    location.pathname,
    navigate
  ]);

  const fetchProviders = useCallback(async (category = selectedCategory?.slug, search = query, location = coords) => {
    const requestId = ++providerRequestRef.current;
    setLoadingProviders(true);
    try {
      const params = new URLSearchParams();
      if (category && category !== 'all') params.set('category', category);
      if (search) params.set('query', search);
      if (location?.lat !== null && location?.lat !== undefined && location?.lng !== null && location?.lng !== undefined && Number.isFinite(Number(location.lat)) && Number.isFinite(Number(location.lng))) {
        params.set('lat', String(location.lat));
        params.set('lng', String(location.lng));
      }
      params.set('radiusKm', 'all');
      const response = await fetch(`${API_BASE}/providers?${params.toString()}`);
      if (!response.ok) throw new Error('Could not load service providers.');
      const data = await response.json().catch(() => ({}));
      if (requestId === providerRequestRef.current) {
        const list = Array.isArray(data.providers) ? data.providers.filter(provider => provider && typeof provider === 'object') : [];
        setProviders(list);
        if ((!category || category === 'all') && !search) {
          setPopularProviders(list);
        }
      }
    } catch (err) {
      if (requestId === providerRequestRef.current) {
        setNotice(getFriendlyErrorMessage(err, 'Error loading providers.'));
      }
    } finally {
      if (requestId === providerRequestRef.current) setLoadingProviders(false);
    }
  }, [selectedCategory?.slug, query, coords]);

  useEffect(() => () => { providerRequestRef.current += 1; }, []);

  const handleAutoDetectLocation = useCallback(async () => {
    try {
      setNotice('📍 Detecting your current location in Sri Lanka...');
      const detectedAddress = await fetchCurrentLocationAddress();
      const detectedCoords = getLastDetectedCoordinates() || await fetchCurrentLocationCoords().catch(() => null);
      const effectiveCoords = detectedCoords || resolveCoordinates(detectedAddress);

      setAddress(detectedAddress);
      setCoords(effectiveCoords);
      if (updateUserLocation) {
        await updateUserLocation(detectedAddress, effectiveCoords);
      }
      fetchProviders(selectedCategory?.slug, query, effectiveCoords);
      setNotice(`📍 Location automatically detected: ${detectedAddress}`);
    } catch (err) {
      console.log('Location detection fallback:', err.message);
      if (currentUser?.location) {
        setAddress(currentUser.location);
        const savedCoords = currentUser?.coords || resolveCoordinates(currentUser.location);
        setCoords(savedCoords);
        fetchProviders(selectedCategory?.slug, query, savedCoords);
      }
    }
  }, [currentUser?.location, currentUser?.coords, selectedCategory?.slug, query, updateUserLocation, fetchProviders]);

  const handleSelectLocation = useCallback((newAddress, newCoords) => {
    setAddress(newAddress);
    setCoords(newCoords);
    setLocationModalOpen(false);
    if (updateUserLocation) {
      updateUserLocation(newAddress, newCoords);
    }
    fetchProviders(selectedCategory?.slug, query, newCoords);
  }, [updateUserLocation, fetchProviders, selectedCategory?.slug, query]);

  // Auto-detect current location on Customer Sign In / initial mount
  useEffect(() => {
    if (currentUser) {
      if (!autoDetectDoneRef.current) {
        autoDetectDoneRef.current = true;
        handleAutoDetectLocation();
      }
    } else {
      autoDetectDoneRef.current = false;
    }
  }, [currentUser?.id, handleAutoDetectLocation]);

  const fetchBookings = useCallback(async () => {
    const requestId = ++bookingRequestRef.current;
    if (!currentUser?.token) {
      setBookings([]);
      setLoadingBookings(false);
      return;
    }
    setLoadingBookings(true);
    try {
      const response = await fetch(`${API_BASE}/bookings`, { headers: { Authorization: `Bearer ${currentUser.token}` } });
      if (!response.ok) throw new Error('Could not load bookings.');
      const data = await response.json().catch(() => ({}));
      if (requestId !== bookingRequestRef.current) return;
      if (!Array.isArray(data.bookings)) throw new Error('The server returned an unexpected bookings list. Please refresh.');
      setBookings(data.bookings.filter(booking => booking && typeof booking === 'object' && booking.id !== null && booking.id !== undefined));
    } catch (error) {
      if (requestId === bookingRequestRef.current) setNotice(getFriendlyErrorMessage(error, 'Could not load your bookings.'));
    } finally {
      if (requestId === bookingRequestRef.current) setLoadingBookings(false);
    }
  }, [currentUser?.token]);

  useEffect(() => {
    fetchProviders();
  }, [fetchProviders]);

  // Auto-refresh providers list when user returns to tab/app (picks up newly Admin-approved providers immediately)
  useEffect(() => {
    const refreshCatalogOnReturn = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        fetchProviders();
      }
    };
    window.addEventListener('focus', refreshCatalogOnReturn);
    document.addEventListener('visibilitychange', refreshCatalogOnReturn);
    return () => {
      window.removeEventListener('focus', refreshCatalogOnReturn);
      document.removeEventListener('visibilitychange', refreshCatalogOnReturn);
    };
  }, [fetchProviders]);

  useEffect(() => {
    fetchBookings();
    return () => { bookingRequestRef.current += 1; };
  }, [fetchBookings]);

  useEffect(() => {
    if (!currentUser?.token) return undefined;
    const refresh = () => fetchBookings();
    const refreshProviders = () => fetchProviders();
    return subscribeToAppEvents(currentUser.token, {
      'booking:created': refresh,
      'booking:status_updated': refresh,
      'booking:cash_collected': refresh,
      'booking:quote_sent': refresh,
      'booking:quote_decided': refresh,
      'booking:reschedule_requested': refresh,
      'booking:reschedule_decided': refresh,
      'review:submitted': refresh,
      'user:status_changed': refreshProviders,
      'user:registered': refreshProviders,
      'user:role_application_reviewed': refreshProviders,
      'provider:service_request_reviewed': refreshProviders
    });
  }, [currentUser?.token, fetchBookings, fetchProviders]);

  const handleCategorySelect = (category, searchTerm = '') => {
    setSelectedCategory(category);
    fetchProviders(category?.slug || 'all', searchTerm, coords);
    const catalogEl = document.getElementById('providers-catalog') || document.querySelector('.providers-section');
    if (catalogEl) {
      catalogEl.scrollIntoView({ behavior: 'smooth' });
    }
  };

  const handleQuoteDecision = async (bookingId, decision) => {
    if (!currentUser?.token) return;
    const normalizedDecision = (decision === 'accepted' || decision === 'accept') ? 'accept' : 'reject';
    try {
      const response = await fetch(`${API_BASE}/bookings/${bookingId}/quote`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${currentUser.token}` },
        body: JSON.stringify({ decision: normalizedDecision })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed to update quote decision.');
      setNotice(data.message || `Quote ${normalizedDecision === 'accept' ? 'accepted' : 'declined'}.`);
      fetchBookings();
    } catch (error) {
      const msg = getFriendlyErrorMessage(error, 'Failed to update quote.');
      setNotice(msg);
      throw new Error(msg);
    }
  };

  const handleRescheduleBooking = async (bookingId, date, time, reason = 'Customer requested reschedule') => {
    if (!currentUser?.token) return;
    try {
      const response = await fetch(`${API_BASE}/bookings/${bookingId}/reschedule`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${currentUser.token}` },
        body: JSON.stringify({ date, time, reason })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed to reschedule booking.');
      setNotice(data.message || 'Reschedule request submitted.');
      fetchBookings();
    } catch (error) {
      const msg = getFriendlyErrorMessage(error, 'Failed to reschedule.');
      setNotice(msg);
      throw new Error(msg);
    }
  };

  const handleCancelBooking = async (bookingId, reason = 'Customer requested cancellation') => {
    if (!currentUser?.token) return;
    try {
      const response = await fetch(`${API_BASE}/bookings/${bookingId}/cancel`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${currentUser.token}` },
        body: JSON.stringify({ reason })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed to cancel booking.');
      setNotice(data.message || 'Booking cancelled successfully.');
      fetchBookings();
    } catch (error) {
      const msg = getFriendlyErrorMessage(error, 'Failed to cancel booking.');
      setNotice(msg);
      throw new Error(msg);
    }
  };

  const activeBookingsCount = bookings.filter(b => !['completed', 'cancelled', 'rejected'].includes(b.status)).length;

  return (
    <div className="app-shell ary-app-root ary-customer-root">
      <OfflineBanner />
      <CustomerHeader
        address={address}
        launchCity={platformConfig?.primaryLaunchCity || platformConfig?.launchCities?.[0] || ''}
        onOpenLocationModal={() => setLocationModalOpen(true)}
        onOpenProfile={() => setProfileModalOpen(true)}
      />

      <main tabIndex={-1}>
        <Routes>
          <Route path="/" element={
            <>
              <HeroSection
                address={address}
                setAddress={setAddress}
                query={query}
                setQuery={setQuery}
                onNotice={setNotice}
                onOpenLocationModal={() => setLocationModalOpen(true)}
                onSearch={() => {
                  setSelectedCategory(null);
                  fetchProviders('all', query, coords);
                  const catalogEl = document.getElementById('providers-catalog') || document.querySelector('.providers-section');
                  if (catalogEl) {
                    catalogEl.scrollIntoView({ behavior: 'smooth' });
                  }
                }}
                onSelectCategory={handleCategorySelect}
                onLocationDetected={(newCoords) => {
                  setCoords(newCoords);
                  fetchProviders(selectedCategory?.slug, query, newCoords);
                }}
                popularProviders={popularProviders.length > 0 ? popularProviders : providers}
                onBookProvider={(provider, service) => {
                  if (!currentUser) {
                    setNotice('Please sign in or create an account to book a service.');
                    openAuthModal('login');
                    return;
                  }
                  setBookingProvider({ ...provider, selectedService: service || null });
                  setBookingOpen(true);
                }}
              />

              <ProviderCatalog
                selectedCategory={selectedCategory}
                providers={providers}
                isLoading={loadingProviders}
                onRefresh={() => fetchProviders(selectedCategory?.slug, query, coords)}
                onResetSearch={() => {
                  setSelectedCategory(null);
                  setQuery('');
                  fetchProviders('all', '', coords);
                }}
                onSelectCategory={handleCategorySelect}
                onBookProvider={(provider) => {
                  if (!currentUser) {
                    setNotice('Please sign in or create an account to book a service.');
                    openAuthModal('login');
                    return;
                  }
                  setBookingProvider(provider);
                  setBookingOpen(true);
                }}
              />

              <div id="mobility-section">
                <Suspense fallback={<SectionFallback />}>
                  <MobilityServices onNotice={setNotice} />
                </Suspense>
              </div>

              <div className="customer-grocery-container">
                <Suspense fallback={<SectionFallback />}>
                  <GroceryMarketplace />
                </Suspense>
              </div>
            </>
          } />

          <Route path="/bookings" element={
            <Suspense fallback={<SectionFallback />}>
              <MyBookingsList
                bookings={bookings}
                isLoading={loadingBookings}
                onRefresh={fetchBookings}
                onCancelBooking={handleCancelBooking}
                onOpenDisputeModal={setDisputeBookingItem}
                onOpenReviewModal={setReviewBooking}
                onRescheduleBooking={handleRescheduleBooking}
                onQuoteDecision={handleQuoteDecision}
                onExploreServices={() => navigate('/')}
              />
            </Suspense>
          } />

          <Route path="/design-system" element={
            <Suspense fallback={<SectionFallback />}>
              <DesignSystemShowcase />
            </Suspense>
          } />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>

      {/* Guided Multi-step Booking BottomSheet Modal */}
      <BookingModal
        isOpen={bookingOpen}
        onClose={() => setBookingOpen(false)}
        provider={bookingProvider}
        selectedCategory={selectedCategory}
        initialAddress={address}
        onBookingSuccess={(_booking, provider) => {
          setBookingOpen(false);
          setNotice(`Booking request sent to ${provider.fullName}.`);
          navigate('/bookings');
          fetchBookings();
        }}
      />

      {/* Review Modal */}
      {reviewBooking && (
        <ReviewModal
          isOpen={Boolean(reviewBooking)}
          onClose={() => setReviewBooking(null)}
          booking={reviewBooking}
          onSuccess={() => { setNotice('Review published. Thank you!'); fetchBookings(); }}
        />
      )}

      {/* Dispute Modal */}
      {disputeBookingItem && (
        <DisputeModal
          isOpen={Boolean(disputeBookingItem)}
          onClose={() => setDisputeBookingItem(null)}
          booking={disputeBookingItem}
          onSuccess={() => { setNotice('Dispute submitted for admin review.'); fetchBookings(); }}
        />
      )}

      {/* Account Profile BottomSheet Modal */}
      <Modal
        isOpen={profileModalOpen}
        onClose={() => setProfileModalOpen(false)}
        title="My ARY Account"
        isBottomSheet={true}
        size="md"
      >
        <AccountView
          onNotice={setNotice}
          onClose={() => setProfileModalOpen(false)}
        />
      </Modal>

      <CustomerLocationModal
        isOpen={locationModalOpen}
        onClose={() => setLocationModalOpen(false)}
        currentAddress={address}
        onSelectLocation={handleSelectLocation}
        onNotice={setNotice}
      />

      <AuthModal onNotice={setNotice} />

      {notice && (
        <div
          className="toast"
          role="status"
          aria-live="polite"
          style={{ cursor: 'pointer' }}
          onClick={() => setNotice('')}
        >
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice('')} aria-label="Dismiss message">
            ×
          </button>
        </div>
      )}

      <Footer />

      {/* Mobile Bottom Navigation */}
      <CustomerMobileBottomNav
        bookingsCount={activeBookingsCount}
        onOpenProfile={() => setProfileModalOpen(true)}
        onOpenAlerts={() => setProfileModalOpen(true)}
      />
    </div>
  );
}

export default function CustomerApp() {
  return (
    <AuthProvider defaultPortal="customer">
      <LanguageProvider>
        <ToastProvider>
          <BrowserRouter>
            <CustomerWorkspace />
          </BrowserRouter>
        </ToastProvider>
      </LanguageProvider>
    </AuthProvider>
  );
}
