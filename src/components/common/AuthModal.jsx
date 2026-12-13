import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  X,
  User,
  Briefcase,
  ArrowRight,
  Eye,
  EyeOff,
  KeyRound,
  CheckCircle2,
  RefreshCw,
  Bike,
  ShieldCheck,
  ShieldAlert,
  Lock,
  Sparkles
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { API_BASE } from '../../config.js';
import { getFriendlyErrorMessage } from '../../utils/errorMessage';
import AddressAutocompleteField from './AddressAutocompleteField';

export default function AuthModal({ onNotice, portal = null }) {
  const navigate = useNavigate();
  const {
    isAuthModalOpen,
    closeAuthModal,
    authMode,
    setAuthMode,
    authError,
    setAuthError,
    login,
    register,
    activePortal
  } = useAuth();

  const currentPortal = portal || activePortal || 'customer';

  // Mode: 'login' | 'register'
  // Form Fields - Login
  const [loginIdentifier, setLoginIdentifier] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);

  // Form Fields - Register
  const [regFullName, setRegFullName] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regLocation, setRegLocation] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [showRegPassword, setShowRegPassword] = useState(false);
  const [regAccountType, setRegAccountType] = useState(() => (
    currentPortal === 'provider' ? 'provider' : 'customer'
  ));
  const [regCategory, setRegCategory] = useState('electrical-repair');
  const [regNewServiceName, setRegNewServiceName] = useState('');
  const [regNewServiceDesc, setRegNewServiceDesc] = useState('');
  const [availableCategories, setAvailableCategories] = useState([
    { slug: 'electrical-repair', name: 'Electrical Repair' },
    { slug: 'plumbing', name: 'Plumbing' },
    { slug: 'food-shops', name: 'Food Shops & Groceries' },
    { slug: 'grocery-products', name: 'Grocery Products / Mini Mart' },
    { slug: 'other-services', name: 'Other Services (AC, Cleaning, Carpentry)' },
    { slug: 'beauty-personal-care', name: 'Beauty & Personal Care (Salon, Spa, Grooming)' },
    { slug: 'online-services', name: 'Online Services (Design, IT, Digital Support)' }
  ]);
  const [regNsnNumber, setRegNsnNumber] = useState('');
  const [regOperatingMode, setRegOperatingMode] = useState('mobile');
  const [regNicNumber, setRegNicNumber] = useState('');
  const [regNicDoc, setRegNicDoc] = useState('');
  const [regTradeCert, setRegTradeCert] = useState('');

  // Load dynamic approved service categories when modal opens for providers
  useEffect(() => {
    if (!isAuthModalOpen || regAccountType !== 'provider') return undefined;
    let cancelled = false;
    fetch(`${API_BASE}/service-categories`)
      .then(res => res.ok ? res.json() : null)
      .then(data => {
        if (cancelled || !Array.isArray(data?.items) || data.items.length === 0) return;
        setAvailableCategories(data.items.map(item => ({ slug: item.slug, name: item.name })));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [isAuthModalOpen, regAccountType]);

  // Sync regAccountType with the currentPortal
  useEffect(() => {
    if (currentPortal === 'provider') {
      setRegAccountType('provider');
    } else if (currentPortal === 'admin') {
      setAuthMode('login');
      setRegAccountType('admin');
    } else {
      setRegAccountType('customer');
    }
  }, [currentPortal, isAuthModalOpen, setAuthMode]);

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = event => resolve(event.target.result);
      reader.onerror = () => reject(new Error('Could not read the selected file.'));
      reader.readAsDataURL(file);
    });
  }

  function compressImageDataUrl(dataUrl, maxDimension = 1280, maxChars = 420000) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxDimension / Math.max(img.width || 1, img.height || 1));
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        for (const quality of [0.8, 0.65, 0.5, 0.35]) {
          const compressed = canvas.toDataURL('image/jpeg', quality);
          if (compressed.length <= maxChars || quality === 0.35) {
            resolve(compressed);
            return;
          }
        }
      };
      img.onerror = () => reject(new Error('Selected image could not be processed.'));
      img.src = dataUrl;
    });
  }

  async function handleFileUpload(e, setter) {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    setAuthError('');

    const isImage = typeof file.type === 'string' && file.type.startsWith('image/');
    const maxRawNonImageBytes = 700 * 1024;
    if (!isImage && file.size > maxRawNonImageBytes) {
      input.value = '';
      setter('');
      setAuthError('PDF document is too large. Please upload a PDF under 700 KB or a photo image.');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      input.value = '';
      setter('');
      setAuthError('Selected file is over 10 MB. Please choose a smaller photo or PDF.');
      return;
    }

    try {
      const rawDataUrl = await readFileAsDataUrl(file);
      const finalDataUrl = isImage ? await compressImageDataUrl(rawDataUrl) : rawDataUrl;
      if (typeof finalDataUrl === 'string' && finalDataUrl.length > 1024 * 1024) {
        input.value = '';
        setter('');
        setAuthError('Document stays too large after compression. Please upload a smaller image.');
        return;
      }
      setter(finalDataUrl);
    } catch (err) {
      input.value = '';
      setAuthError(getFriendlyErrorMessage(err, 'Could not process the uploaded document.'));
    }
  }

  // Loading States
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [regCoords, setRegCoords] = useState(null);
  const modalBodyRef = useRef(null);

  useEffect(() => {
    if (modalBodyRef.current) {
      modalBodyRef.current.scrollTop = 0;
    }
  }, [authMode, isAuthModalOpen]);

  if (!isAuthModalOpen) return null;

  async function handlePasswordLoginSubmit(e) {
    e.preventDefault();
    setAuthError('');
    setIsSubmitting(true);

    try {
      const user = await login(loginIdentifier, loginPassword, currentPortal);
      closeAuthModal();
      resetForms();
      if (onNotice) {
        onNotice(user.accountType === 'admin' ? `Welcome back, Super Admin ${user.fullName}!` : `Welcome back, ${user.fullName}!`);
      }
    } catch (err) {
      setAuthError(getFriendlyErrorMessage(err, 'Login failed. Please check your credentials.'));
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleRegisterSubmit(e) {
    e.preventDefault();
    setAuthError('');
    setIsSubmitting(true);

    const cleanPhoneDigits = regPhone.trim().replace(/[\s-]/g, '');
    if (!cleanPhoneDigits) {
      setAuthError('Mobile number is required.');
      setIsSubmitting(false);
      return;
    }
    if (regPassword.length < 8) {
      setAuthError('Password must be at least 8 characters long.');
      setIsSubmitting(false);
      return;
    }
    if (regAccountType === 'provider' && regCategory === '__new__' && regNewServiceName.trim().length < 2) {
      setAuthError('Enter the name of the new service you are proposing.');
      setIsSubmitting(false);
      return;
    }

    try {
      const selectedCatObj = availableCategories.find(c => c.slug === regCategory);
      const cleanProposed = regNewServiceName.trim();
      const payload = {
        fullName: regFullName.trim(),
        phone: regPhone.trim(),
        email: regAccountType === 'customer' ? null : (regEmail.trim() || null),
        location: regLocation.trim(),
        lat: regCoords?.lat,
        lng: regCoords?.lng,
        password: regPassword,
        accountType: regAccountType,
        category: regAccountType === 'provider' ? regCategory : null,
        categoryName: regAccountType === 'provider'
          ? (regCategory === '__new__' ? cleanProposed : (selectedCatObj?.name || 'General Services'))
          : null,
        proposedServiceName: regAccountType === 'provider' && cleanProposed ? cleanProposed : null,
        proposedServiceDescription: regAccountType === 'provider' && regNewServiceDesc.trim() ? regNewServiceDesc.trim() : null,
        baseCharge: null,
        nsnNumber: regAccountType === 'provider' && regNsnNumber.trim() ? regNsnNumber.trim() : null,
        operatingMode: regAccountType === 'provider' ? regOperatingMode : null,
        nicNumber: regAccountType === 'provider' ? regNicNumber.trim() : null,
        nicDocument: regAccountType === 'provider' ? regNicDoc : null,
        tradeCertificate: regAccountType === 'provider' ? regTradeCert : null
      };

      const data = await register(payload);
      closeAuthModal();
      resetForms();

      if (regAccountType === 'provider') {
        if (onNotice) onNotice('Provider application submitted! Your account is pending Admin approval before activation.');
      } else {
        if (onNotice && data.user) {
          onNotice(`Welcome, ${data.user.fullName}! Registered successfully.`);
        }
      }
    } catch (err) {
      setAuthError(getFriendlyErrorMessage(err, 'Registration failed.'));
    } finally {
      setIsSubmitting(false);
    }
  }

  function resetForms() {
    setLoginIdentifier('');
    setLoginPassword('');
    setRegFullName('');
    setRegPhone('');
    setRegEmail('');
    setRegLocation('');
    setRegCoords(null);
    setRegPassword('');
    setRegAccountType(currentPortal === 'provider' ? 'provider' : 'customer');
    setRegNewServiceName('');
    setRegNewServiceDesc('');
    setRegNicNumber('');
    setRegNsnNumber('');
    setRegOperatingMode('mobile');
    setRegNicDoc('');
    setRegTradeCert('');
  }

  return (
    <div className="modal-backdrop" onClick={closeAuthModal}>
      <div
        className="modal-card ary-auth-modal-card"
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={authMode === 'login' ? 'Sign in to ARY Services' : 'Create an ARY account'}
      >
        <div className="modal-header">
          <div>
            <h3>
              {currentPortal === 'admin'
                ? 'Super Admin Control Center'
                : currentPortal === 'provider'
                  ? (authMode === 'login' ? 'Sign In to ARY Provider' : 'Register as ARY Service Partner')
                  : (authMode === 'login' ? 'Sign In to ARY Services' : 'Create Customer Account')}
            </h3>
            <p>
              {currentPortal === 'admin'
                ? 'Restricted Master Console: Super Admin credentials required.'
                : currentPortal === 'provider'
                  ? (authMode === 'login'
                    ? 'Enter your partner credentials to manage bookings & inventory.'
                    : 'Join the verified merchant & professional services network.')
                  : (authMode === 'login'
                    ? 'Enter your mobile number or email to access services & shopping.'
                    : 'Sign up to book home repairs and order fresh groceries.')}
            </p>
          </div>
          <button className="modal-close" onClick={closeAuthModal} aria-label="Close modal">
            <X size={20} />
          </button>
        </div>

        {/* Portal-Scoped Tabs: Zero cross-app tabs */}
        {currentPortal !== 'admin' ? (
          <div className="auth-tabs" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
            <button
              type="button"
              className={`auth-tab ${authMode === 'login' ? 'active' : ''}`}
              onClick={() => { setAuthMode('login'); setAuthError(''); }}
              style={{ padding: '8px 4px', fontSize: '13px' }}
            >
              Sign In
            </button>
            <button
              type="button"
              className={`auth-tab ${authMode === 'register' ? 'active' : ''}`}
              onClick={() => { setAuthMode('register'); setAuthError(''); }}
              style={{ padding: '8px 4px', fontSize: '13px' }}
            >
              {currentPortal === 'provider' ? 'Partner Sign Up' : 'Create Account'}
            </button>
          </div>
        ) : (
          <div className="auth-tabs" style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '4px' }}>
            <div
              className="auth-tab active"
              style={{ textAlign: 'center', fontWeight: 800, color: '#ef4444', borderColor: '#ef4444', padding: '8px', cursor: 'default' }}
            >
              🛡️ Super Admin Authentication
            </div>
          </div>
        )}

        <div ref={modalBodyRef} className="auth-modal-body">
          {authError && <div className="auth-error-msg" style={{ margin: '12px 16px 0' }}>{authError}</div>}

          {authMode === 'login' || authMode === 'admin' ? (
          <div>
            {authMode === 'admin' && (
              <div style={{
                background: 'rgba(239, 68, 68, 0.1)',
                border: '1px solid rgba(239, 68, 68, 0.3)',
                borderRadius: '8px',
                padding: '10px 14px',
                marginBottom: '14px',
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                fontSize: '13px',
                color: '#ef4444'
              }}>
                <ShieldAlert size={18} style={{ flexShrink: 0 }} />
                <span><b>Super Admin Gate:</b> Authorized access to approvals, KYC and settings.</span>
              </div>
            )}

            <form className="modal-form" onSubmit={handlePasswordLoginSubmit}>
              <label>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>{authMode === 'admin' ? 'Super Admin Email' : 'Mobile Number or Email'}</span>

                </div>
                <input
                  required
                  type="text"
                  value={loginIdentifier}
                  onChange={e => setLoginIdentifier(e.target.value)}
                  placeholder={authMode === 'admin' ? 'Enter administrator email' : 'e.g. 077 123 4567 or user@example.com'}
                  autoComplete="username"
                  inputMode={authMode === 'admin' ? 'email' : 'text'}
                />
              </label>
              <label>
                <div className="label-with-btn">
                  <span>Password</span>
                </div>
                <div className="password-input-wrapper">
                  <input
                    required
                    type={showLoginPassword ? 'text' : 'password'}
                    value={loginPassword}
                    onChange={e => setLoginPassword(e.target.value)}
                    placeholder={authMode === 'admin' ? 'Enter Super Admin Password' : 'Enter your password'}
                    autoComplete="current-password"
                  />
                  <button
                    type="button"
                    className="password-toggle-btn"
                    onClick={() => setShowLoginPassword(prev => !prev)}
                    aria-label={showLoginPassword ? 'Hide password' : 'Show password'}
                  >
                    {showLoginPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </label>
              <button
                type="submit"
                className="modal-submit-btn"
                disabled={isSubmitting}
                style={authMode === 'admin' ? { background: '#dc2626' } : {}}
              >
                {isSubmitting
                  ? (authMode === 'admin' ? 'Signing in Super Admin...' : 'Signing in...')
                  : (authMode === 'admin' ? 'Sign In as Super Admin' : 'Sign In')} <ArrowRight size={16} />
              </button>

              {currentPortal !== 'admin' && authMode === 'login' && (
                <div style={{
                  textAlign: 'center',
                  marginTop: '12px',
                  paddingTop: '12px',
                  borderTop: '1px solid var(--border-subtle, rgba(255, 255, 255, 0.1))',
                  fontSize: '12px',
                  color: 'var(--text-muted, #94a3b8)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                  alignItems: 'center'
                }}>
                  <div>
                    Don't have an account yet?{' '}
                    <button
                      type="button"
                      onClick={() => { setAuthMode('register'); setAuthError(''); }}
                      style={{
                        background: 'none',
                        border: 0,
                        color: 'var(--ary-brand-strong, #15803d)',
                        fontWeight: 700,
                        cursor: 'pointer',
                        textDecoration: 'underline',
                        fontSize: '12px',
                        padding: 0
                      }}
                    >
                      {currentPortal === 'provider' ? 'Register as Service Partner' : 'Create Customer Account'}
                    </button>
                  </div>
                </div>
              )}
            </form>
          </div>
        ) : currentPortal !== 'admin' ? (
          <form className="modal-form" onSubmit={handleRegisterSubmit}>
            {currentPortal === 'customer' ? (
              <>
                <div className="quick-reg-banner">
                  <Sparkles size={15} style={{ verticalAlign: "middle", marginRight: 4 }} /> <b>Quick Customer Sign-Up:</b> Just enter your Name, Mobile Number, Password and Address!
                </div>

                <label>
                  <span>Full Name *</span>
                  <input
                    required
                    type="text"
                    value={regFullName}
                    onChange={e => setRegFullName(e.target.value)}
                    placeholder="e.g. Kannan Kumar"
                    autoComplete="name"
                  />
                </label>

                <label>
                  <span>Mobile Number *</span>
                  <input
                    required
                    type="tel"
                    value={regPhone}
                    onChange={e => setRegPhone(e.target.value)}
                    placeholder="e.g. 077 123 4567"
                    autoComplete="tel"
                    inputMode="tel"
                  />
                </label>

                <label>
                  <div className="label-with-btn">
                    <span>Create Password *</span>
                  </div>
                  <div className="password-input-wrapper">
                    <input
                      required
                      minLength={8}
                      type={showRegPassword ? 'text' : 'password'}
                      value={regPassword}
                      onChange={e => setRegPassword(e.target.value)}
                      placeholder="Create a password (min. 8 characters)"
                    autoComplete="new-password"
                    />
                    <button
                      type="button"
                      className="password-toggle-btn"
                      onClick={() => setShowRegPassword(prev => !prev)}
                      aria-label={showRegPassword ? 'Hide password' : 'Show password'}
                    >
                      {showRegPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </label>

                <div>
                  <AddressAutocompleteField
                    label="Address / Area"
                    required={true}
                    value={regLocation}
                    initialCoords={regCoords}
                    onChange={val => setRegLocation(val)}
                    onSelectLocation={({ address, coords }) => {
                      setRegLocation(address);
                      setRegCoords(coords);
                    }}
                    placeholder="e.g. Colombo 03, Western Province (or pick on map)"
                  />
                </div>

                <button type="submit" className="modal-submit-btn" disabled={isSubmitting}>
                  {isSubmitting ? 'Registering Customer...' : 'Register as Customer'} <ArrowRight size={16} />
                </button>

                <div style={{
                  textAlign: 'center',
                  marginTop: '12px',
                  paddingTop: '12px',
                  borderTop: '1px solid var(--border-subtle, rgba(255, 255, 255, 0.1))',
                  fontSize: '12px',
                  color: 'var(--text-muted, #94a3b8)'
                }}>
                  Already have an account?{' '}
                  <button
                    type="button"
                    onClick={() => { setAuthMode('login'); setAuthError(''); }}
                    style={{
                      background: 'none',
                      border: 0,
                      color: 'var(--ary-brand-strong, #15803d)',
                      fontWeight: 700,
                      cursor: 'pointer',
                      textDecoration: 'underline',
                      fontSize: '12px',
                      padding: 0
                    }}
                  >
                    Sign In
                  </button>
                </div>
              </>
            ) : (
              <>
                <label>
                  <span>Full Name *</span>
                  <input
                    required
                    type="text"
                    value={regFullName}
                    onChange={e => setRegFullName(e.target.value)}
                    placeholder="e.g. Ramesh Kumar"
                  />
                </label>

                <label>
                  <span>Mobile Number *</span>
                  <input
                    required
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    value={regPhone}
                    onChange={e => setRegPhone(e.target.value)}
                    placeholder="e.g. 077 765 4321"
                  />
                </label>

                <label>
                  <span>Email Address *</span>
                  <input
                    required
                    type="email"
                    value={regEmail}
                    onChange={e => setRegEmail(e.target.value)}
                    placeholder="e.g. provider@example.com"
                  />
                </label>

                <div>
                  <AddressAutocompleteField
                    label="Business Address / Service Area"
                    required={true}
                    value={regLocation}
                    initialCoords={regCoords}
                    onChange={val => setRegLocation(val)}
                    onSelectLocation={({ address, coords }) => {
                      setRegLocation(address);
                      setRegCoords(coords);
                    }}
                    placeholder="e.g. Wellawatte, Colombo (or pick on map)"
                  />
                </div>

                {regAccountType === 'provider' && <>
                  <label>
                    <span>Primary Service Category *</span>
                    <select
                      value={regCategory}
                      onChange={e => setRegCategory(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '11px',
                        borderRadius: '8px',
                        border: '1px solid #dce2d9',
                        background: 'white',
                        fontSize: '13px',
                        color: '#20332d',
                        outline: 'none'
                      }}
                    >
                      {availableCategories.map(cat => (
                        <option key={cat.slug} value={cat.slug}>{cat.name}</option>
                      ))}
                      <option value="__new__">+ Propose a New Service / Category</option>
                    </select>
                  </label>

                  <label>
                    <span>{regCategory === '__new__' ? 'New Service / Category Name *' : 'Propose an Additional New Service (Optional)'}</span>
                    <input
                      type="text"
                      required={regCategory === '__new__'}
                      value={regNewServiceName}
                      onChange={e => setRegNewServiceName(e.target.value)}
                      placeholder={regCategory === '__new__' ? 'e.g. CCTV Installation, Pest Control, Tailoring' : 'Optional — e.g. Solar Repair, Car Wash'}
                    />
                  </label>

                  {(regCategory === '__new__' || regNewServiceName.trim().length > 0) && (
                    <label>
                      <span>New Service Description (Optional)</span>
                      <input
                        type="text"
                        value={regNewServiceDesc}
                        onChange={e => setRegNewServiceDesc(e.target.value)}
                        placeholder="Short summary shown to customers after Admin approval"
                      />
                    </label>
                  )}
                </>}

                {regAccountType === 'provider' && <>
                  <label>
                    <span>Business Operating Mode *</span>
                    <select required value={regOperatingMode} onChange={e => setRegOperatingMode(e.target.value)} style={{width:'100%',padding:'11px',borderRadius:'8px',border:'1px solid #dce2d9',background:'white',fontSize:'13px',color:'#20332d'}}>
                      <option value="shop">Shop-based</option>
                      <option value="online">Online</option>
                      <option value="mobile">Mobile / On-location</option>
                    </select>
                  </label>
                  <label>
                    <span>Business Reg (BRN) / National Skills / Trade License (NSN) (Optional)</span>
                    <input
                      type="text"
                      value={regNsnNumber}
                      onChange={e => setRegNsnNumber(e.target.value)}
                      placeholder="Optional — BRN, NVQ or Trade Reg No"
                    />
                    <small style={{ fontSize: '11px', color: 'var(--color-neutral-500, #64748b)', marginTop: 2, display: 'block' }}>
                      Optional: enter your Business Registration Number, NVQ Trade Certification, or Vocational License if available.
                    </small>
                  </label>
                </>}

                {regAccountType === 'provider' && (
                  <div style={{
                    background: '#f0fdf4',
                    border: '1px solid #bbf7d0',
                    borderRadius: 10,
                    padding: '10px 12px',
                    fontSize: '12px',
                    color: '#166534',
                    lineHeight: 1.45
                  }}>
                    Pricing is set <b>after Admin approval</b> inside your Provider app — add individual prices for each{' '}
                    {regCategory === 'grocery-products'
                      ? 'grocery product in Product Inventory.'
                      : regCategory === 'food-shops'
                        ? 'food & menu item in Menu & Rates.'
                        : 'service you offer in Services & Rates.'}
                  </div>
                )}

                {/* Sri Lankan KYC Verification */}
                <div style={{
                  background: '#f8fafc',
                  border: '1px solid #cbd5e1',
                  borderRadius: '8px',
                  padding: '12px',
                  margin: '8px 0 12px'
                }}>
                  <div style={{ fontSize: '12px', fontWeight: 700, color: '#1e293b', marginBottom: 8 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><ShieldCheck size={16} /> Verified Partner KYC Documentation</span>
                  </div>

                  <label style={{ margin: '0 0 10px' }}>
                    <span style={{ fontSize: '12px' }}>National Identity Card (NIC) *</span>
                    <input
                      required
                      type="text"
                      value={regNicNumber}
                      onChange={e => setRegNicNumber(e.target.value.replace(/[\s-]/g, '').toUpperCase())}
                      placeholder="e.g. 951234567V or 199512345678"
                    />
                  </label>

                  <label style={{ margin: '0 0 10px' }}>
                    <span style={{ fontSize: '12px' }}>Upload NIC Front/Back Photo (Optional)</span>
                    <input
                      type="file"
                      accept="image/*,.pdf"
                      onChange={e => handleFileUpload(e, setRegNicDoc)}
                      style={{ fontSize: '12px', padding: '6px' }}
                    />
                    {regNicDoc && (
                      <span style={{ fontSize: '11px', color: '#059669', display: 'block', marginTop: 4 }}>
                        ✓ NIC document attached for Admin inspection
                      </span>
                    )}
                  </label>

                  <label style={{ margin: 0 }}>
                    <span style={{ fontSize: '12px' }}>Trade Certificate / License (Optional)</span>
                    <input
                      type="file"
                      accept="image/*,.pdf"
                      onChange={e => handleFileUpload(e, setRegTradeCert)}
                      style={{ fontSize: '12px', padding: '6px' }}
                    />
                    {regTradeCert && (
                      <span style={{ fontSize: '11px', color: '#059669', display: 'block', marginTop: 4 }}>
                        ✓ Trade certificate attached
                      </span>
                    )}
                  </label>
                </div>

                <div style={{
                  background: '#f0fdf4',
                  border: '1px solid #bbf7d0',
                  borderRadius: '8px',
                  padding: '10px 12px',
                  fontSize: '12px',
                  color: '#166534',
                  fontWeight: 600,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6
                }}>
                  <Lock size={15} /> Final Step: Set your login password to complete registration
                </div>

                <label>
                  <span>Login Password *</span>
                  <div className="password-input-wrapper">
                    <input
                      required
                      minLength={8}
                      type={showRegPassword ? 'text' : 'password'}
                      value={regPassword}
                      onChange={e => setRegPassword(e.target.value)}
                      placeholder="Create your provider password (min 8 characters)"
                    />
                    <button
                      type="button"
                      className="password-toggle-btn"
                      onClick={() => setShowRegPassword(prev => !prev)}
                      aria-label={showRegPassword ? 'Hide password' : 'Show password'}
                    >
                      {showRegPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </label>

                <div className="provider-helper-note">
                  ℹ️ Provider accounts require Super Admin approval before activation.
                </div>

                {authError && <div className="auth-error-msg" style={{ marginBottom: 12 }}>{authError}</div>}

                <button
                  type="submit"
                  className="modal-submit-btn"
                  disabled={isSubmitting}
                  style={{
                    padding: '14px',
                    fontSize: '14px',
                    fontWeight: 700,
                    background: '#15803d',
                    boxShadow: '0 4px 14px rgba(0, 0, 0, 0.4)'
                  }}
                >
                  {isSubmitting ? 'Submitting Registration...' : 'Register as Service Provider'} <ArrowRight size={18} />
                </button>

                <div style={{
                  textAlign: 'center',
                  marginTop: '12px',
                  paddingTop: '12px',
                  borderTop: '1px solid var(--border-subtle, rgba(255, 255, 255, 0.1))',
                  fontSize: '12px',
                  color: 'var(--text-muted, #94a3b8)'
                }}>
                  Already have an account?{' '}
                  <button
                    type="button"
                    onClick={() => { setAuthMode('login'); setAuthError(''); }}
                    style={{
                      background: 'none',
                      border: 0,
                      color: 'var(--ary-brand-strong, #15803d)',
                      fontWeight: 700,
                      cursor: 'pointer',
                      textDecoration: 'underline',
                      fontSize: '12px',
                      padding: 0
                    }}
                  >
                    Sign In
                  </button>
                </div>
              </>
            )}
          </form>
        ) : null}
        </div>
      </div>
    </div>
  );
}
