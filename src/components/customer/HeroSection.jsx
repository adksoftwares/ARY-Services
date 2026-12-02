import React, { useState } from 'react';
import {
  MapPin,
  Search,
  Navigation,
  Lock,
  ArrowRight,
  ShieldCheck,
  CheckCircle2,
  Wrench,
  ShoppingBag,
  Zap,
  Utensils,
  Package,
  Car,
  Star,
  Clock,
  Sparkles,
  ChevronRight,
  Flame,
  Shield,
  Truck
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { fetchCurrentLocationAddress, getLastDetectedCoordinates, SRI_LANKA_PRESET_LOCATIONS } from '../../utils/location';
import { Button, Avatar, Badge } from '../../design-system';
import { useT } from '../../utils/i18n';

export default function HeroSection({
  address,
  setAddress,
  query,
  setQuery,
  onNotice,
  onSearch,
  onLocationDetected,
  onSelectCategory,
  onBookProvider,
  popularProviders = [],
  onOpenLocationModal,
  onOpenRides,
  onOpenGrocery
}) {
  const { isCustomerLoggedIn, openAuthModal } = useAuth();
  const { t } = useT();
  const [isLocating, setIsLocating] = useState(false);

  async function handleDetectLocation() {
    setIsLocating(true);
    try {
      const loc = await fetchCurrentLocationAddress();
      setAddress(loc);
      const coords = getLastDetectedCoordinates();
      if (onLocationDetected && coords) {
        onLocationDetected(coords);
      }
      if (onNotice) onNotice(`Location updated: ${loc}`);
    } catch (err) {
      if (onNotice) onNotice(err.message || 'Could not retrieve current location.');
    } finally {
      setIsLocating(false);
    }
  }

  const safePopularProviders = Array.isArray(popularProviders)
    ? popularProviders.filter(provider => provider && typeof provider === 'object' && provider.id !== null && provider.id !== undefined)
    : [];

  const CORE_CATEGORIES = [
    {
      id: 'electrical-repair',
      label: 'Electrician',
      subtitle: 'Wiring & Fans',
      icon: Zap,
      slug: 'electrical-repair',
      theme: 'amber',
      badge: 'Popular'
    },
    {
      id: 'plumbing',
      label: 'Plumbing',
      subtitle: 'Pipes & Taps',
      icon: Wrench,
      slug: 'plumbing',
      theme: 'blue',
      badge: null
    },
    {
      id: 'ac-repair',
      label: 'AC & Repairs',
      subtitle: 'Gas & Service',
      icon: Sparkles,
      slug: 'electrical-repair',
      theme: 'teal',
      badge: null
    },
    {
      id: 'cleaning',
      label: 'Cleaning',
      subtitle: 'Home & Office',
      icon: CheckCircle2,
      slug: 'other-services',
      theme: 'purple',
      badge: null
    },
    {
      id: 'rides',
      label: 'Rides & Tuk',
      subtitle: 'City Travel',
      icon: Car,
      slug: 'ride',
      theme: 'emerald',
      badge: 'Fast'
    },
    {
      id: 'grocery',
      label: 'Grocery Mart',
      subtitle: 'Fresh Mart',
      icon: ShoppingBag,
      slug: 'grocery-products',
      theme: 'coral',
      badge: null
    },
    {
      id: 'food',
      label: 'Food Delivery',
      subtitle: 'Hot Meals',
      icon: Utensils,
      slug: 'food',
      theme: 'orange',
      badge: null
    },
    {
      id: 'courier',
      label: 'Express Courier',
      subtitle: 'Express',
      icon: Package,
      slug: 'parcel',
      theme: 'indigo',
      badge: null
    }
  ];

  function handleCategoryClick(cat) {
    if (cat.slug === 'ride') {
      if (onOpenRides) { onOpenRides('mode=ride'); return; }
      const mobEl = document.getElementById('mobility-section');
      if (mobEl) mobEl.scrollIntoView({ behavior: 'smooth' });
    } else if (cat.slug === 'parcel') {
      if (onOpenRides) { onOpenRides('mode=parcel'); return; }
    } else if (cat.slug === 'food') {
      if (onOpenRides) { onOpenRides('mode=food'); return; }
    } else if (cat.slug === 'grocery-products') {
      if (onOpenGrocery) { onOpenGrocery(); return; }
      const grocEl = document.getElementById('grocery-section');
      if (grocEl) grocEl.scrollIntoView({ behavior: 'smooth' });
    } else {
      setQuery('');
      if (onSelectCategory) {
        onSelectCategory({ slug: cat.slug, name: cat.label }, '');
      }
      const catEl = document.getElementById('providers-catalog') || document.querySelector('.providers-section');
      if (catEl) catEl.scrollIntoView({ behavior: 'smooth' });
    }
  }

  return (
    <section className="ary-mobile-hub-container" aria-labelledby="hero-main-title">
      {/* 1. PickMe / Uber Super-App Launcher Hub */}
      <div className="ary-search-hub-card ary-pickme-home-hub">
        <div className="ary-location-subrow">
          <button
            type="button"
            className="ary-location-button"
            onClick={onOpenLocationModal}
            title="Change service location"
          >
            <div className="ary-pulse-dot" />
            <MapPin size={15} className="ary-loc-icon" />
            <span className="ary-loc-text">{address || 'Set Pickup & Service Area'}</span>
            <ChevronRight size={14} className="ary-loc-chevron" />
          </button>
          <button
            type="button"
            className="ary-gps-quick-btn"
            onClick={handleDetectLocation}
            disabled={isLocating}
            title="Use current GPS"
          >
            <Navigation size={13} className={isLocating ? 'spin' : ''} />
            <span>{isLocating ? 'GPS...' : 'GPS'}</span>
          </button>
        </div>

        {/* Big Bold Uber/PickMe "Where to?" Bar */}
        <button
          type="button"
          className="ary-uber-whereto-bar"
          onClick={() => {
            if (onOpenRides) { onOpenRides('mode=ride'); return; }
            const mobEl = document.getElementById('mobility-section');
            if (mobEl) mobEl.scrollIntoView({ behavior: 'smooth' });
          }}
        >
          <Search size={18} className="ary-whereto-search-icon" />
          <span className="ary-whereto-label">Where to?</span>
          <span className="ary-whereto-now-pill">🛺 Book Ride</span>
        </button>

        {/* Quick Destination Shortcuts straight into Map */}
        <div className="ary-home-quick-places" aria-label="Quick ride destinations">
          {['kollupitiya', 'kandy', 'batticaloa', 'galle']
            .map(key => SRI_LANKA_PRESET_LOCATIONS.find(loc => loc.query === key))
            .filter(Boolean)
            .map(loc => (
              <button
                key={loc.query}
                type="button"
                className="ary-home-place-chip"
                onClick={() => {
                  if (onOpenRides) {
                    const qs = new URLSearchParams({
                      mode: 'ride',
                      dest: `${loc.name}, ${loc.city}`,
                      lat: String(loc.coords.lat),
                      lng: String(loc.coords.lng)
                    }).toString();
                    onOpenRides(qs);
                  }
                }}
              >
                <MapPin size={12} />
                <span>{loc.city}</span>
              </button>
            ))}
        </div>
      </div>

      {/* 2. Super-App Primary 4-Tile Strip + Local Service Search */}
      <div className="ary-categories-hub">
        <div className="ary-superapp-quad-grid">
          <button type="button" className="ary-super-tile ride" onClick={() => onOpenRides && onOpenRides('mode=ride')}>
            <span className="ary-super-emoji" aria-hidden="true">🛺</span>
            <b>Rides</b>
            <small>Tuk · Bike · Car</small>
          </button>
          <button type="button" className="ary-super-tile parcel" onClick={() => onOpenRides && onOpenRides('mode=parcel')}>
            <span className="ary-super-emoji" aria-hidden="true">📦</span>
            <b>Courier</b>
            <small>Same-day parcel</small>
          </button>
          <button type="button" className="ary-super-tile food" onClick={() => onOpenRides && onOpenRides('mode=food')}>
            <span className="ary-super-emoji" aria-hidden="true">🍔</span>
            <b>Food</b>
            <small>Express delivery</small>
          </button>
          <button type="button" className="ary-super-tile mart" onClick={() => onOpenGrocery && onOpenGrocery()}>
            <span className="ary-super-emoji" aria-hidden="true">🛒</span>
            <b>Mart</b>
            <small>Fresh groceries</small>
          </button>
        </div>

        <div className="ary-hub-header" style={{ marginTop: 14 }}>
          <div>
            <h2 id="hero-main-title" className="ary-hub-title">Home Services Near You</h2>
            <p className="ary-hub-subtitle">Verified technicians, electricians &amp; plumbers</p>
          </div>
        </div>

        {/* Compact Local Technician Search */}
        <div className="ary-unified-search-bar" style={{ marginBottom: 10 }}>
          <Search size={16} className="ary-search-icon" />
          <input
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && onSearch) onSearch(); }}
            placeholder={t('searchPlaceholder', 'Search electrician, plumber, AC...')}
            className="ary-search-input"
            aria-label="Search services"
          />
          <button
            type="button"
            className="ary-search-action-btn"
            onClick={() => onSearch && onSearch()}
            aria-label="Search"
          >
            Find
          </button>
        </div>

        <div className="ary-native-category-grid">
          {CORE_CATEGORIES.filter(cat => !['rides', 'food', 'courier', 'grocery'].includes(cat.id)).map(cat => {
            const Icon = cat.icon;
            const isMatch = query.toLowerCase().includes(cat.label.toLowerCase());
            return (
              <button
                key={cat.id}
                type="button"
                className={`ary-category-tile theme-${cat.theme} ${isMatch ? 'active-tile' : ''}`}
                onClick={() => handleCategoryClick(cat)}
              >
                {cat.badge && <span className="ary-tile-badge">{cat.badge}</span>}
                <div className={`ary-tile-icon-wrap icon-bg-${cat.theme}`}>
                  <Icon size={24} />
                </div>
                <b className="ary-tile-name">{cat.label}</b>
                <span className="ary-tile-subtitle">{cat.subtitle}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 3. Cash & Security Highlight Cards */}
      <div className="ary-trust-carousel">
        <div className="ary-trust-card">
          <div className="ary-trust-icon-box trust-shield">
            <ShieldCheck size={20} />
          </div>
          <div className="ary-trust-info">
            <b>Verified Service Partners</b>
            <p>Pay cash directly upon satisfactory job completion</p>
          </div>
        </div>
        <div className="ary-trust-card">
          <div className="ary-trust-icon-box trust-speed">
            <Zap size={20} />
          </div>
          <div className="ary-trust-info">
            <b>Fast Local Dispatch</b>
            <p>Nearby active certified pros in your area</p>
          </div>
        </div>
        <div className="ary-trust-card">
          <div className="ary-trust-icon-box trust-lock">
            <Lock size={20} />
          </div>
          <div className="ary-trust-info">
            <b>6-Digit PIN Security</b>
            <p>Secure verification handoff on every trip &amp; delivery</p>
          </div>
        </div>
      </div>

      {/* 4. Guest Welcome Banner (Non-Intrusive) */}
      {!isCustomerLoggedIn && (
        <div className="ary-guest-action-card">
          <div className="ary-guest-card-left">
            <div className="ary-guest-badge-icon">
              <ShieldCheck size={20} />
            </div>
            <div>
              <b>Sign in for live tracking &amp; booking history</b>
              <p>Track arrival in real time, view booking history, and manage orders.</p>
            </div>
          </div>
          <div className="ary-guest-card-buttons">
            <button
              type="button"
              className="ary-btn-signin"
              onClick={() => openAuthModal('login')}
            >
              Sign In
            </button>
            <button
              type="button"
              className="ary-btn-join"
              onClick={() => openAuthModal('register')}
            >
              Join ARY
            </button>
          </div>
        </div>
      )}

      {/* 5. Popular Near You Showcase */}
      {safePopularProviders.length > 0 && (
        <div className="ary-popular-section" aria-labelledby="popular-near-you-title">
          <div className="ary-popular-header">
            <div>
              <div className="ary-popular-eyebrow">
                <Sparkles size={14} className="ary-sparkle" />
                <span>VERIFIED PARTNERS</span>
              </div>
              <h2 id="popular-near-you-title" className="ary-popular-title">Popular Near You</h2>
            </div>
            <span className="ary-popular-subtitle">Ready to book immediately</span>
          </div>

          <div className="ary-popular-cards-scroll">
            {safePopularProviders.slice(0, 12).map(p => (
              <div key={p.id} className="ary-popular-card">
                <div className="ary-card-top">
                  <Avatar name={p.fullName} size="md" isOnline={p.isOnline === true} />
                  <div className="ary-card-titles">
                    <b className="ary-provider-fullname">{p.fullName}</b>
                    <span className="ary-provider-cat">{p.categoryName || 'Home Services'}</span>
                  </div>
                  <span className="ary-badge-verified">Verified</span>
                </div>

                <div className="ary-card-details">
                  <div className="ary-card-ratings">
                    <span className="ary-star-pill">
                      <Star size={13} fill="currentColor" />
                      <span>{p.rating !== null && p.rating !== undefined && Number(p.rating) > 0 && Number(p.reviewCount) > 0 ? Number(p.rating).toFixed(1) : 'New'}</span>
                    </span>
                    <span className="ary-review-count">
                      ({Number.isFinite(Number(p.reviewCount)) && Number(p.reviewCount) > 0 ? `${Math.floor(Number(p.reviewCount))} reviews` : 'No reviews yet'})
                    </span>
                  </div>
                  <div className="ary-card-price">
                    <span>Starting:</span>
                    <b>{(() => {
                      const approved = Array.isArray(p.approvedServices) ? p.approvedServices.filter(Boolean) : [];
                      const prices = approved.map(s => Number(String(s?.baseCharge ?? '').replace(/[^\d.]/g, ''))).filter(n => Number.isFinite(n) && n > 0);
                      if (prices.length > 0) return `LKR ${Math.min(...prices).toLocaleString('en-LK')}`;
                      return p.baseCharge || (p.category === 'grocery-products' ? 'Store catalog' : 'Per-service rates');
                    })()}</b>
                  </div>
                </div>

                <button
                  type="button"
                  className="ary-book-service-btn"
                  onClick={() => onBookProvider && onBookProvider(p)}
                >
                  <span>Book Service</span>
                  <ChevronRight size={16} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
