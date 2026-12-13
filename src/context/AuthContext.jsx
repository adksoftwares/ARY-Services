import React, { createContext, useContext, useState, useEffect, useMemo, useCallback } from 'react';
import { API_BASE } from '../config.js';
import { getFriendlyErrorMessage } from '../utils/errorMessage.js';

const AuthContext = createContext(null);

function isJwtExpired(token) {
  if (!token || typeof token !== 'string') return false;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return true;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(atob(base64));
    if (typeof json?.exp === 'number' && json.exp <= Date.now()) return true;
    return false;
  } catch {
    return true;
  }
}

function getStoredUser(key) {
  try {
    const saved = localStorage.getItem(key);
    if (!saved) return null;
    const u = JSON.parse(saved);
    if (!u || u.status === 'rejected' || u.status === 'suspended' || (u.token && isJwtExpired(u.token))) {
      localStorage.removeItem(key);
      return null;
    }
    return u;
  } catch {
    return null;
  }
}

function resolvePortalFromPath(pathname = '') {
  if (pathname.includes('/admin') || pathname.endsWith('admin.html')) return 'admin';
  if (pathname.includes('/provider') || pathname.endsWith('provider.html')) return 'provider';
  return 'customer';
}

export function AuthProvider({ children, defaultPortal = null }) {
  // Tag Capacitor native Android WebView root so CSS applies edge-to-edge safe-area clearances consistently
  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    if (window.Capacitor?.isNativePlatform?.()) {
      document.documentElement.classList.add('ary-native-android');
    }
  }, []);

  // 1. Detect current browser pathname & active portal
  const [currentPath, setCurrentPath] = useState(() => (typeof window !== 'undefined' ? window.location.pathname : '/'));
  
  useEffect(() => {
    const handleLocationChange = () => setCurrentPath(window.location.pathname);
    window.addEventListener('popstate', handleLocationChange);
    const interval = setInterval(() => {
      if (window.location.pathname !== currentPath) {
        setCurrentPath(window.location.pathname);
      }
    }, 150);
    return () => {
      window.removeEventListener('popstate', handleLocationChange);
      clearInterval(interval);
    };
  }, [currentPath]);

  const activePortal = useMemo(() => defaultPortal || resolvePortalFromPath(currentPath), [defaultPortal, currentPath]);

  // 2. Dedicated Sessions for Customer, Partner Pro & Super Admin (100% Isolated)
  const [sessions, setSessions] = useState(() => {
    return {
      customer: getStoredUser('ary_user_customer'),
      provider: getStoredUser('ary_user_provider'),
      admin: getStoredUser('ary_user_admin')
    };
  });

  // 3. Resolve active currentUser: STRICT ISOLATION
  // Each app ONLY sees and authenticates accounts belonging to its own accountType!
  const currentUser = useMemo(() => {
    const directUser = sessions[activePortal];
    if (!directUser) return null;

    if (activePortal === 'customer' && directUser.accountType === 'customer') return directUser;
    if (activePortal === 'provider' && directUser.accountType === 'provider') return directUser;
    if (activePortal === 'admin' && directUser.accountType === 'admin') return directUser;

    return null;
  }, [sessions, activePortal]);

  const [role, setRole] = useState(() => {
    if (currentUser) {
      if (currentUser.accountType === 'provider') return 'Provider';
      if (currentUser.accountType === 'admin') return 'Admin';
      return 'Customer';
    }
    return 'Customer';
  });

  useEffect(() => {
    if (currentUser) {
      if (currentUser.accountType === 'provider') setRole('Provider');
      else if (currentUser.accountType === 'admin') setRole('Admin');
      else setRole('Customer');
    } else {
      setRole(activePortal === 'admin' ? 'Admin' : activePortal === 'provider' ? 'Provider' : 'Customer');
    }
  }, [currentUser, activePortal]);

  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [authMode, setAuthMode] = useState('login'); // 'login' | 'register'
  const [authError, setAuthError] = useState('');
  const [authPortalTarget, setAuthPortalTarget] = useState(null);

  // Sync with cross-tab storage events (isolated per portal)
  useEffect(() => {
    function syncSharedSession(event) {
      if (!event.key || !event.key.startsWith('ary_user_')) return;
      const portal = event.key.replace('ary_user_', '');
      if (['customer', 'provider', 'admin'].includes(portal)) {
        setSessions(prev => ({
          ...prev,
          [portal]: getStoredUser(event.key)
        }));
      }
    }
    window.addEventListener('storage', syncSharedSession);
    return () => window.removeEventListener('storage', syncSharedSession);
  }, []);

  function persistUser(user, targetPortal = null) {
    if (!user) return;
    const portal = targetPortal || (
      user.accountType === 'admin' ? 'admin' :
      user.accountType === 'provider' ? 'provider' : 'customer'
    );
    try {
      localStorage.setItem(`ary_user_${portal}`, JSON.stringify(user));
    } catch (e) {
      console.warn('LocalStorage error:', e);
    }
    setSessions(prev => ({ ...prev, [portal]: user }));
  }

  function logout(portal = null) {
    const target = portal || activePortal;
    try {
      localStorage.removeItem(`ary_user_${target}`);
    } catch {}
    setSessions(prev => ({ ...prev, [target]: null }));
    setRole('Customer');
  }

  function openAuthModal(mode = 'login', targetPortal = null) {
    setAuthMode(mode);
    setAuthError('');
    setAuthPortalTarget(targetPortal || activePortal);
    setIsAuthModalOpen(true);
  }

  function closeAuthModal() {
    setIsAuthModalOpen(false);
    setAuthError('');
    setAuthPortalTarget(null);
  }

  async function sendOtp(phone, shieldToken = null) {
    let token = shieldToken;
    if (!token) {
      try {
        const challengeRes = await fetch(`${API_BASE}/auth/shield/challenge`);
        if (challengeRes.ok) {
          const chData = await challengeRes.json();
          token = chData.token;
        }
      } catch (err) {
        console.warn('Could not fetch security shield challenge token:', err);
      }
    }

    const res = await fetch(`${API_BASE}/auth/otp/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone, shieldToken: token })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Failed to send OTP code.');
    }
    return data;
  }

  function assertPortalAccountMatch(portal, userType) {
    if (portal === 'customer' && userType !== 'customer') {
      throw new Error(`This app is exclusively for Customers. Your account is registered as a ${userType.toUpperCase()}. Please use the dedicated ARY ${userType.charAt(0).toUpperCase() + userType.slice(1)} App.`);
    }
    if (portal === 'provider' && userType !== 'provider') {
      throw new Error(`This app is exclusively for Service Providers. Your account is registered as a ${userType.toUpperCase()}. Please use the dedicated ARY ${userType.charAt(0).toUpperCase() + userType.slice(1)} App.`);
    }
    if (portal === 'admin' && userType !== 'admin') {
      throw new Error('Access Denied: Super Admin credentials required.');
    }
  }

  async function verifyOtpAndLogin(phone, otp, fullName = '', location = '', registrationToken = '', targetPortal = null) {
    const portal = targetPortal || authPortalTarget || activePortal;
    const res = await fetch(`${API_BASE}/auth/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone, otp, fullName, location, registrationToken })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Verification failed.');
    }
    if (data.user) {
      assertPortalAccountMatch(portal, data.user.accountType);
      persistUser(data.user, portal);
    }
    return data;
  }

  async function login(identifier, password, targetPortal = null) {
    const portal = targetPortal || authPortalTarget || activePortal;
    try {
      const res = await fetch(`${API_BASE}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier, password })
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        if (data.accountStatus === 'pending' || (data.error && data.error.includes('pending'))) {
          throw new Error('Account Pending: Your application is pending Super Admin approval. Please wait for verification.');
        }
        if (data.accountStatus === 'rejected' || (data.error && data.error.includes('block'))) {
          throw new Error('Account Blocked: This account has been rejected or placed on the block list by administration.');
        }
        throw new Error(data.error || 'Login failed.');
      }

      // STRICT ISOLATION: Validate that the account role matches this dedicated app!
      assertPortalAccountMatch(portal, data.user.accountType);

      persistUser(data.user, portal);
      return data.user;
    } catch (err) {
      const friendlyMsg = getFriendlyErrorMessage(err, 'Login failed. Please check your credentials.');
      throw new Error(friendlyMsg);
    }
  }

  async function register(userData, targetPortal = null) {
    const portal = targetPortal || authPortalTarget || activePortal;

    if (portal === 'admin') {
      throw new Error('Public registration is not permitted for Super Admin accounts.');
    }

    let shieldToken = userData?.shieldToken || null;
    if (!shieldToken && !userData?.registrationToken) {
      try {
        const challengeRes = await fetch(`${API_BASE}/auth/shield/challenge`);
        if (challengeRes.ok) {
          const chData = await challengeRes.json();
          shieldToken = chData.token || null;
        }
      } catch (err) {
        console.warn('Could not fetch security shield challenge token:', err);
      }
    }

    const payload = {
      ...userData,
      ...(shieldToken ? { shieldToken } : {}),
      accountType: portal === 'provider' ? 'provider' : 'customer'
    };

    const res = await fetch(`${API_BASE}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      if (res.status === 413) {
        throw new Error(data.error || 'Uploaded document is too large. Please use a smaller photo or PDF under 700 KB.');
      }
      throw new Error(data.error || 'Registration failed.');
    }

    if (portal === 'customer' && data.user) {
      persistUser(data.user, 'customer');
    }

    return data;
  }

  async function switchRole(nextRole) {
    if (!currentUser?.token) throw new Error('Please sign in first.');
    const res = await fetch(`${API_BASE}/auth/active-role`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${currentUser.token}` },
      body: JSON.stringify({ role: String(nextRole).toLowerCase() })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Could not switch account role.');
    persistUser(data.user, String(nextRole).toLowerCase());
    setRole(nextRole === 'provider' ? 'Provider' : 'Customer');
    return data.user;
  }

  async function applyForRole(roleName, details = {}) {
    if (!currentUser?.token) throw new Error('Please sign in first.');
    const res = await fetch(`${API_BASE}/account/role-applications`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${currentUser.token}` },
      body: JSON.stringify({ role: String(roleName).toLowerCase(), details })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Could not submit role application.');
    const updated = { ...currentUser, roleApplications: { ...(currentUser.roleApplications || {}), [roleName]: data.application } };
    persistUser(updated);
    return data;
  }

  async function updateUserLocation(newLocation, newCoords = null) {
    if (!currentUser) return null;
    const cleanLocation = String(newLocation || '').trim();
    if (!cleanLocation) return currentUser;

    const updated = {
      ...currentUser,
      location: cleanLocation,
      ...(newCoords ? { coords: newCoords } : {})
    };
    persistUser(updated);

    if (currentUser?.token) {
      try {
        await fetch(`${API_BASE}/users/location`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${currentUser.token}`
          },
          body: JSON.stringify({
            location: cleanLocation,
            lat: newCoords?.lat,
            lng: newCoords?.lng
          })
        });
      } catch (err) {
        console.warn('Could not sync user location to server:', err);
      }
    }
    return updated;
  }

  const value = {
    activePortal,
    sessions,
    customerUser: sessions.customer,
    providerUser: sessions.provider,
    adminUser: sessions.admin,
    currentUser,
    token: currentUser?.token,
    role,
    setRole,
    isCustomerLoggedIn: Boolean(currentUser),
    isAuthModalOpen,
    setIsAuthModalOpen,
    authMode,
    setAuthMode,
    authError,
    setAuthError,
    openAuthModal,
    closeAuthModal,
    login,
    register,
    switchRole,
    applyForRole,
    sendOtp,
    verifyOtpAndLogin,
    persistUser,
    updateUserLocation,
    logout
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
