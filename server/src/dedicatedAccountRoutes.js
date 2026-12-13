import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPersistentState, getUserById } from './storage.js';
import { calculateCommission, COMMISSION_RATES, getCommissionPolicy, resolveCommissionCategory } from './commissionPolicy.js';
import { normalizePhone, verifyOtp } from './otpService.js';
import { sanitizeGroceryOrderForCustomer } from './groceryRoutes.js';
import { findServiceCategory, readServiceCategories } from './serviceCategoryStore.js';

function defaultSanitizeUser(user) {
  if (!user || typeof user !== 'object') return null;
  const {
    passwordHash: _passwordHash,
    nicDocument: _nicDocument,
    tradeCertificate: _tradeCertificate,
    bankAccount: _bankAccount,
    tokenVersion: _tokenVersion,
    passwordChangedAt: _passwordChangedAt,
    otpSecret: _otpSecret,
    ...safe
  } = user;
  if (user.roleApplications && typeof user.roleApplications === 'object') {
    const safeApps = {};
    for (const [role, appData] of Object.entries(user.roleApplications)) {
      if (!appData || typeof appData !== 'object') {
        safeApps[role] = appData;
        continue;
      }
      const details = appData.details && typeof appData.details === 'object'
        ? (() => {
            const { nicDocument: _nd, tradeCertificate: _tc, ...restDetails } = appData.details;
            return restDetails;
          })()
        : appData.details;
      safeApps[role] = { ...appData, details };
    }
    safe.roleApplications = safeApps;
  }
  return safe;
}

function sanitizePublicProvider(provider) {
  if (!provider || typeof provider !== 'object') return null;
  return {
    id: provider.id,
    fullName: provider.fullName || 'Service Provider',
    category: provider.category || 'general',
    categoryName: provider.categoryName || 'General Services',
    operatingMode: provider.operatingMode || null,
    location: provider.location || 'Local Area',
    baseCharge: provider.baseCharge || null,
    rating: provider.rating !== undefined && provider.rating !== null ? Number(provider.rating) : null,
    reviewCount: provider.reviewCount !== undefined && provider.reviewCount !== null ? Number(provider.reviewCount) : 0,
    experienceYears: provider.experienceYears !== undefined && provider.experienceYears !== null ? Number(provider.experienceYears) : null,
    approvedServices: (Array.isArray(provider.approvedServices) ? provider.approvedServices : []).map(service => ({
      id: service.id,
      categorySlug: service.categorySlug,
      categoryName: service.categoryName,
      serviceName: service.serviceName,
      description: service.description,
      baseCharge: service.baseCharge
    }))
  };
}

function parseWholeLkrAmount(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 0 || raw > 10_000_000) return Number.NaN;
    return raw;
  }
  const text = String(raw).trim();
  if (!text) return null;
  if (/^-/.test(text)) return Number.NaN;
  const digits = text.replace(/[^0-9]/g, '');
  if (!digits) return Number.NaN;
  const num = Number.parseInt(digits, 10);
  if (!Number.isSafeInteger(num) || num < 0 || num > 10_000_000) return Number.NaN;
  return num;
}

export function registerDedicatedAccountRoutes(app, {
  requireAuth,
  requireAdmin,
  isDesignatedSuperAdmin = () => false,
  sanitizeUser = defaultSanitizeUser,
  getUsers,
  updateUser,
  getBookings,
  addBooking,
  updateBooking,
  getReviews = async () => [],
  addReview,
  getLedgerEntries = async () => [],
  recordEscrowRelease,
  broadcastEvent = () => {},
  recordAdminAudit = async () => {}
}) {
  const baseDataDir = process.env.DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
  const groceryOrdersFile = path.join(baseDataDir, 'grocery-orders.json');
  const groceryProductsFile = path.join(baseDataDir, 'grocery-products.json');

  async function getGroceryOrders() {
    return await readPersistentState('grocery_orders', groceryOrdersFile, []);
  }

  async function getGroceryProducts() {
    return await readPersistentState('grocery_products', groceryProductsFile, []);
  }

  // Role guards for account-scoped portal endpoints
  const requireCustomerRole = (req, res, next) => {
    const isAdmin = isDesignatedSuperAdmin(req.user);
    const hasCustomer = req.user?.accountType === 'customer' ||
      (Array.isArray(req.user?.roles) && req.user.roles.includes('customer'));
    if (!isAdmin && !hasCustomer) {
      return res.status(403).json({ error: 'Customer account access required.' });
    }
    next();
  };
  const requireProviderRole = (req, res, next) => {
    const isAdmin = isDesignatedSuperAdmin(req.user);
    const isProvider = req.user?.accountType === 'provider' ||
      (Array.isArray(req.user?.roles) && req.user.roles.includes('provider'));
    const isActiveProvider = req.user?.accountType === 'provider'
      ? req.user?.status === 'active'
      : req.user?.providerStatus === 'active';
    if (!isAdmin && (!isProvider || !isActiveProvider)) {
      return res.status(403).json({ error: 'Active Service Provider account access required.' });
    }
    next();
  };

  // ==========================================================================
  // 1. DEDICATED CUSTOMER SUITE (/api/customer/*)
  // ==========================================================================

  // GET /api/customer/profile - Customer Profile & Account Summary
  app.get('/api/customer/profile', requireAuth, requireCustomerRole, async (req, res) => {
    try {
      const users = await getUsers();
      const user = users.find(u => u.id === req.user.id) || req.user;
      const bookings = await getBookings();
      const userBookings = bookings.filter(b => b.customerId === req.user.id);
      const groceryOrders = await getGroceryOrders();
      const userGrocery = groceryOrders.filter(o => o.customerId === req.user.id);

      const completedBookings = userBookings.filter(b => b.status === 'completed');
      const activeBookings = userBookings.filter(b => ['requested', 'accepted', 'in_progress', 'quoted'].includes(b.status));
      const activeOrders = userGrocery.filter(o => !['delivered', 'cancelled'].includes(o.status)).length;

      const summary = {
        totalBookings: userBookings.length,
        completedBookings: completedBookings.length,
        activeBookings: activeBookings.length,
        activeOrders,
        totalSpent: completedBookings.reduce((sum, b) => sum + (Number(b.baseAmount) || 0), 0)
      };

      res.json({
        profile: sanitizeUser(user),
        summary
      });
    } catch (err) {
      console.error('Customer profile API error:', err);
      res.status(500).json({ error: 'Failed to load customer profile.' });
    }
  });

  // PATCH /api/customer/profile - Update Customer Name, Verified Phone, and Address
  app.patch('/api/customer/profile', requireAuth, requireCustomerRole, async (req, res) => {
    try {
      const { fullName, phone, address, otp } = req.body || {};
      const users = await getUsers();
      const existingUser = users.find(u => u.id === req.user.id);
      if (!existingUser) return res.status(404).json({ error: 'Customer not found.' });

      let verifiedNewPhone = null;
      if (phone !== undefined && phone !== null && String(phone).trim() !== '') {
        const cleanPhone = normalizePhone(String(phone));
        if (!/^0\d{9}$/.test(cleanPhone)) {
          return res.status(400).json({ error: 'Enter a valid 10-digit Sri Lankan mobile number (e.g. 0771234567).' });
        }
        const currentNormalized = normalizePhone(String(existingUser.phone || ''));
        if (cleanPhone !== currentNormalized) {
          const duplicateOwner = users.find(u => u.id !== req.user.id && normalizePhone(String(u.phone || '')) === cleanPhone);
          if (duplicateOwner) {
            return res.status(409).json({ error: 'This mobile number is already linked to another account.' });
          }
          if (!otp || typeof otp !== 'string') {
            return res.status(400).json({ error: 'OTP verification is required before changing your mobile number.' });
          }
          const otpResult = await verifyOtp(cleanPhone, otp.trim());
          if (!otpResult?.valid) {
            return res.status(403).json({ error: otpResult?.error || 'Invalid or expired OTP code for the new phone number.' });
          }
          verifiedNewPhone = cleanPhone;
        }
      }

      const updated = await updateUser(req.user.id, current => {
        if (fullName && typeof fullName === 'string' && fullName.trim().length >= 2) {
          current.fullName = fullName.trim().slice(0, 100);
        }
        if (verifiedNewPhone) {
          current.phone = verifiedNewPhone;
          current.phoneVerified = true;
        }
        if (address !== undefined && typeof address === 'string') {
          current.address = address.trim().slice(0, 250);
        }
        current.updatedAt = new Date().toISOString();
        return current;
      });

      if (!updated) return res.status(404).json({ error: 'Customer not found.' });
      res.json({ profile: sanitizeUser(updated), message: 'Profile updated successfully.' });
    } catch (err) {
      console.error('Customer profile update error:', err);
      res.status(500).json({ error: 'Failed to update customer profile.' });
    }
  });

  // GET /api/customer/home-feed - Aggregated Home Screen Discovery Feed
  app.get('/api/customer/home-feed', async (req, res) => {
    try {
      const [users, products, activeCategories] = await Promise.all([
        getUsers(),
        getGroceryProducts(),
        readServiceCategories()
      ]);
      const verifiedProviders = users
        .filter(u =>
          u.status === 'active' &&
          (u.accountType === 'provider' || (Array.isArray(u.roles) && u.roles.includes('provider') && u.providerStatus === 'active'))
        )
        .map(sanitizePublicProvider)
        .filter(Boolean);

      const popularProducts = products.filter(item => item.inStock !== false && item.isAvailable !== false).slice(0, 8);

      res.json({
        topProviders: verifiedProviders.slice(0, 6),
        popularProducts,
        serviceCategories: activeCategories.map(cat => ({
          id: cat.id || cat.slug,
          name: cat.name,
          slug: cat.slug,
          icon: cat.icon || 'sparkles'
        }))
      });
    } catch (err) {
      console.error('Home feed API error:', err);
      res.status(500).json({ error: 'Failed to load customer home feed.' });
    }
  });

  // GET /api/customer/bookings - Isolated Customer Bookings List
  app.get('/api/customer/bookings', requireAuth, requireCustomerRole, async (req, res) => {
    try {
      const bookings = await getBookings();
      const userBookings = bookings
        .filter(b => b.customerId === req.user.id)
        .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
      res.json({ bookings: userBookings });
    } catch (err) {
      console.error('Customer bookings API error:', err);
      res.status(500).json({ error: 'Failed to load customer bookings.' });
    }
  });

  // POST /api/customer/bookings - Create a New Service Booking (Cash-Only, Server-Side Pricing)
  app.post('/api/customer/bookings', requireAuth, requireCustomerRole, async (req, res) => {
    try {
      if (!addBooking) return res.status(501).json({ error: 'Booking creation not supported.' });
      const {
        providerId,
        serviceId,
        serviceName,
        category,
        categorySlug,
        scheduledAt,
        address,
        serviceAddress,
        notes,
        baseAmount,
        paymentMethod = 'cash_on_delivery'
      } = req.body || {};

      if (!providerId || (!serviceName && !serviceId)) {
        return res.status(400).json({ error: 'Provider ID and service name are required.' });
      }
      if (baseAmount !== undefined && baseAmount !== null && baseAmount !== '') {
        const clientAmount = Number(baseAmount);
        if (!Number.isFinite(clientAmount) || clientAmount < 0) {
          return res.status(400).json({ error: 'Invalid booking price.' });
        }
      }
      const normalizedPayment = String(paymentMethod || 'cash_on_delivery').trim().toLowerCase();
      if (!['cash', 'cash_on_delivery', 'cash_on_completion'].includes(normalizedPayment)) {
        return res.status(400).json({ error: 'ARY Services currently accepts cash payments only.' });
      }

      const candidate = await getUserById(String(providerId));
      const provider = candidate &&
        (candidate.accountType === 'provider' || (Array.isArray(candidate.roles) && candidate.roles.includes('provider'))) &&
        (candidate.accountType === 'provider' ? candidate.status === 'active' : candidate.providerStatus === 'active')
        ? candidate
        : null;
      if (!provider) return res.status(404).json({ error: 'Selected approved service provider does not exist.' });
      if (provider.id === req.user.id) {
        return res.status(400).json({ error: 'You cannot book your own provider account.' });
      }

      const selectedService = serviceId
        ? (Array.isArray(provider.approvedServices) ? provider.approvedServices : []).find(s => s.id === serviceId)
        : null;
      if (serviceId && !selectedService) {
        return res.status(404).json({ error: 'The selected service offering is not approved or is no longer available.' });
      }

      const resolvedCategorySlug = selectedService?.categorySlug || categorySlug || category || provider.category || 'general';
      const resolvedCategory = await findServiceCategory(resolvedCategorySlug);
      const serverBaseAmount = Number.parseInt(
        String((selectedService ? selectedService.baseCharge : provider.baseCharge) ?? '').replace(/[^0-9]/g, ''),
        10
      ) || 0;
      const commission = serverBaseAmount > 0
        ? await calculateCommission({ amount: serverBaseAmount, categorySlug: resolvedCategorySlug })
        : null;
      const cleanAddress = String(serviceAddress || address || req.user.address || 'Colombo').trim().slice(0, 300);

      const newBooking = {
        id: `bk_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`,
        customerId: req.user.id,
        customerName: req.user.fullName || 'Customer',
        customerPhone: req.user.phone || '',
        providerId: provider.id,
        providerName: provider.fullName || 'Service Partner',
        providerPhone: provider.phone || '',
        serviceId: selectedService?.id || null,
        serviceName: String(selectedService?.serviceName || serviceName || resolvedCategory?.name || provider.categoryName || 'Service Booking').trim().slice(0, 100),
        categorySlug: resolvedCategory?.slug || resolvedCategorySlug,
        categoryName: resolvedCategory?.name || provider.categoryName || 'General Services',
        category: resolvedCategory?.slug || resolvedCategorySlug,
        status: 'requested',
        scheduledAt: scheduledAt || new Date(Date.now() + 3600000).toISOString(),
        address: cleanAddress,
        serviceAddress: cleanAddress,
        notes: notes ? String(notes).trim().slice(0, 500) : '',
        baseAmount: serverBaseAmount,
        quoteRequired: serverBaseAmount === 0,
        platformFee: commission?.fee || 0,
        providerPayout: commission?.providerNet || 0,
        commissionRate: commission?.rate ?? 0,
        commissionCategory: commission?.category || resolveCommissionCategory({ categorySlug: resolvedCategorySlug, source: 'service_booking' }),
        commissionCampaign: commission?.campaign || null,
        commissionPayer: 'provider',
        paymentMethod: 'cash_on_delivery',
        paymentStatus: serverBaseAmount > 0 ? 'pending_cash' : 'pending_quote',
        cashCollectionStatus: 'pending',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      await addBooking(newBooking);
      broadcastEvent('booking:created', { booking: newBooking, customerId: newBooking.customerId, providerId: newBooking.providerId });

      res.status(201).json({
        message: 'Booking created successfully.',
        booking: newBooking
      });
    } catch (err) {
      console.error('Customer booking creation error:', err);
      res.status(500).json({ error: 'Failed to create booking.' });
    }
  });

  // PATCH /api/customer/bookings/:id/cancel - Cancel Customer Booking
  app.patch('/api/customer/bookings/:id/cancel', requireAuth, async (req, res) => {
    try {
      if (!updateBooking) return res.status(501).json({ error: 'Booking update not supported.' });
      const { id } = req.params;
      const { reason } = req.body || {};
      const isAdmin = isDesignatedSuperAdmin(req.user);

      const updated = await updateBooking(id, b => {
        if (b.customerId !== req.user.id && !isAdmin) {
          return null;
        }
        if (['completed', 'cancelled', 'rejected'].includes(b.status)) {
          return null; // Cannot cancel completed/already cancelled booking
        }
        b.status = 'cancelled';
        b.cancellationReason = reason ? String(reason).slice(0, 250) : 'Cancelled by customer';
        b.cancelledBy = req.user.id;
        b.cancelledAt = new Date().toISOString();
        b.updatedAt = new Date().toISOString();
        return b;
      });

      if (!updated) {
        return res.status(400).json({ error: 'Could not cancel booking. It may already be completed or belong to another account.' });
      }

      broadcastEvent('booking:status_updated', { bookingId: id, customerId: updated.customerId, providerId: updated.providerId, booking: updated });
      res.json({ message: 'Booking cancelled successfully.', booking: updated });
    } catch (err) {
      console.error('Customer booking cancel error:', err);
      res.status(500).json({ error: 'Failed to cancel booking.' });
    }
  });

  // POST /api/customer/bookings/:id/review - Review Completed Booking
  app.post('/api/customer/bookings/:id/review', requireAuth, async (req, res) => {
    try {
      if (!addReview) return res.status(501).json({ error: 'Reviews not supported.' });
      const { id } = req.params;
      const { rating, comment } = req.body || {};

      const bookings = await getBookings();
      const booking = bookings.find(b => b.id === id);
      if (!booking) return res.status(404).json({ error: 'Booking not found.' });
      if (booking.customerId !== req.user.id) return res.status(403).json({ error: 'Not authorized to review this booking.' });
      if (booking.status !== 'completed') return res.status(400).json({ error: 'Only completed bookings can be reviewed.' });

      const numRating = Math.max(1, Math.min(5, Number(rating) || 5));
      const newReview = {
        id: `rev_${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`,
        bookingId: id,
        customerId: req.user.id,
        customerName: req.user.fullName || 'Customer',
        providerId: booking.providerId,
        rating: numRating,
        comment: comment ? String(comment).slice(0, 500) : '',
        createdAt: new Date().toISOString()
      };

      await addReview(newReview);
      broadcastEvent('review:submitted', { review: newReview, providerId: booking.providerId });

      res.status(201).json({ message: 'Review published successfully.', review: newReview });
    } catch (err) {
      console.error('Customer review creation error:', err);
      res.status(500).json({ error: 'Failed to publish review.' });
    }
  });

  // GET /api/customer/orders - Isolated Customer Shop / Mart Orders
  app.get('/api/customer/orders', requireAuth, requireCustomerRole, async (req, res) => {
    try {
      const groceryOrders = await getGroceryOrders();
      const userGrocery = groceryOrders
        .filter(o => o.customerId === req.user.id)
        .map(sanitizeGroceryOrderForCustomer);

      res.json({
        groceryOrders: userGrocery
      });
    } catch (err) {
      console.error('Customer orders API error:', err);
      res.status(500).json({ error: 'Failed to load customer orders.' });
    }
  });

  // GET /api/customer/dashboard - Aggregated Customer Hub
  app.get('/api/customer/dashboard', requireAuth, requireCustomerRole, async (req, res) => {
    try {
      const bookings = await getBookings();
      const userBookings = bookings.filter(b => b.customerId === req.user.id);
      const recent = userBookings.slice(0, 5);
      const active = userBookings.filter(b => ['requested', 'accepted', 'in_progress'].includes(b.status));

      res.json({
        recentBookings: recent,
        activeBookings: active,
        count: userBookings.length
      });
    } catch (err) {
      res.status(500).json({ error: 'Failed to load customer dashboard.' });
    }
  });

  // ==========================================================================
  // 2. DEDICATED PARTNER PRO PORTAL APIS (/api/provider/*)
  // ==========================================================================

  // GET /api/provider/dashboard - Partner Pro Performance & KPI Metrics
  app.get('/api/provider/dashboard', requireAuth, requireProviderRole, async (req, res) => {
    try {
      const [loadedProvider, bookings, reviews] = await Promise.all([
        getUserById(req.user.id),
        getBookings(),
        getReviews()
      ]);
      const provider = loadedProvider || req.user;
      const providerBookings = bookings.filter(b => b.providerId === req.user.id);

      const completed = providerBookings.filter(b => b.status === 'completed');
      const inProgress = providerBookings.filter(b => b.status === 'in_progress');
      const pending = providerBookings.filter(b => b.status === 'requested' || b.status === 'pending');
      const pendingQuotes = providerBookings.filter(b => b.status === 'quoted' || b.quoteRequired);

      const totalEarnings = completed.reduce((sum, b) => sum + (Number(b.providerPayout) || Number(b.baseAmount) || 0), 0);
      const providerReviews = reviews.filter(r => r.providerId === req.user.id);
      const avgRating = providerReviews.length > 0
        ? Number((providerReviews.reduce((sum, r) => sum + (Number(r.rating) || 0), 0) / providerReviews.length).toFixed(1))
        : Number(provider.rating || 5.0);

      const completionRate = providerBookings.length > 0
        ? Math.round((completed.length / providerBookings.length) * 100)
        : 100;

      const kpis = {
        totalJobs: providerBookings.length,
        pendingJobs: pending.length,
        inProgressJobs: inProgress.length,
        completedJobs: completed.length,
        pendingQuotes: pendingQuotes.length,
        totalEarnings,
        walletBalance: provider.walletBalance || totalEarnings,
        rating: avgRating,
        reviewCount: providerReviews.length,
        completionRate
      };

      res.json({
        provider: sanitizeUser(provider),
        kpis
      });
    } catch (err) {
      console.error('Provider dashboard API error:', err);
      res.status(500).json({ error: 'Failed to load provider dashboard.' });
    }
  });

  // GET /api/provider/jobs - Partner Pro Jobs & Tasks with status filtering
  app.get('/api/provider/jobs', requireAuth, requireProviderRole, async (req, res) => {
    try {
      const { status } = req.query || {};
      const bookings = await getBookings();
      let providerBookings = bookings
        .filter(b => b.providerId === req.user.id)
        .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

      if (status && status !== 'all') {
        if (status === 'pending') {
          providerBookings = providerBookings.filter(b => b.status === 'requested' || b.status === 'pending');
        } else if (status === 'in_progress') {
          providerBookings = providerBookings.filter(b => b.status === 'accepted' || b.status === 'in_progress');
        } else if (status === 'completed') {
          providerBookings = providerBookings.filter(b => b.status === 'completed');
        } else {
          providerBookings = providerBookings.filter(b => b.status === status);
        }
      }

      res.json({ jobs: providerBookings });
    } catch (err) {
      console.error('Provider jobs API error:', err);
      res.status(500).json({ error: 'Failed to load provider jobs.' });
    }
  });

  // POST /api/provider/jobs/:id/accept - Partner Accepts a Booking Request
  app.post('/api/provider/jobs/:id/accept', requireAuth, requireProviderRole, async (req, res) => {
    try {
      if (!updateBooking) return res.status(501).json({ error: 'Booking update not supported.' });
      const { id } = req.params;
      const isAdmin = isDesignatedSuperAdmin(req.user);

      const updated = await updateBooking(id, b => {
        if (b.providerId !== req.user.id && !isAdmin) return null;
        if (b.status !== 'requested' && b.status !== 'pending') return null;
        b.status = 'accepted';
        b.acceptedAt = new Date().toISOString();
        b.updatedAt = new Date().toISOString();
        return b;
      });

      if (!updated) return res.status(400).json({ error: 'Booking could not be accepted.' });

      broadcastEvent('booking:status_updated', { booking: updated, customerId: updated.customerId, providerId: updated.providerId });
      res.json({ message: 'Job accepted successfully.', job: updated });
    } catch (err) {
      console.error('Provider accept job error:', err);
      res.status(500).json({ error: 'Failed to accept job.' });
    }
  });

  // POST /api/provider/jobs/:id/decline - Partner Declines a Booking Request
  app.post('/api/provider/jobs/:id/decline', requireAuth, requireProviderRole, async (req, res) => {
    try {
      if (!updateBooking) return res.status(501).json({ error: 'Booking update not supported.' });
      const { id } = req.params;
      const { reason } = req.body || {};
      const isAdmin = isDesignatedSuperAdmin(req.user);

      const updated = await updateBooking(id, b => {
        if (b.providerId !== req.user.id && !isAdmin) return null;
        if (b.status !== 'requested' && b.status !== 'pending') return null;
        b.status = 'rejected';
        b.declineReason = reason ? String(reason).slice(0, 250) : 'Declined by service partner';
        b.declinedAt = new Date().toISOString();
        b.updatedAt = new Date().toISOString();
        return b;
      });

      if (!updated) return res.status(400).json({ error: 'Booking could not be declined.' });

      broadcastEvent('booking:status_updated', { booking: updated, customerId: updated.customerId, providerId: updated.providerId });
      res.json({ message: 'Job declined.', job: updated });
    } catch (err) {
      console.error('Provider decline job error:', err);
      res.status(500).json({ error: 'Failed to decline job.' });
    }
  });

  // POST /api/provider/jobs/:id/start - Partner Starts Job (In-Progress)
  app.post('/api/provider/jobs/:id/start', requireAuth, requireProviderRole, async (req, res) => {
    try {
      if (!updateBooking) return res.status(501).json({ error: 'Booking update not supported.' });
      const { id } = req.params;
      const isAdmin = isDesignatedSuperAdmin(req.user);

      const updated = await updateBooking(id, b => {
        if (b.providerId !== req.user.id && !isAdmin) return null;
        if (b.status !== 'accepted') return null;
        b.status = 'in_progress';
        b.startedAt = new Date().toISOString();
        b.updatedAt = new Date().toISOString();
        return b;
      });

      if (!updated) return res.status(400).json({ error: 'Job cannot be started. It must be accepted first.' });

      broadcastEvent('booking:status_updated', { booking: updated, customerId: updated.customerId, providerId: updated.providerId });
      res.json({ message: 'Job is now in progress.', job: updated });
    } catch (err) {
      console.error('Provider start job error:', err);
      res.status(500).json({ error: 'Failed to start job.' });
    }
  });

  // POST /api/provider/jobs/:id/complete - Partner Completes Job & Confirms Collection
  app.post('/api/provider/jobs/:id/complete', requireAuth, requireProviderRole, async (req, res) => {
    try {
      if (!updateBooking) return res.status(501).json({ error: 'Booking update not supported.' });
      const { id } = req.params;
      const isAdmin = isDesignatedSuperAdmin(req.user);
      let escrowReleaseTx = null;

      const updated = await updateBooking(id, b => {
        if (b.providerId !== req.user.id && !isAdmin) return null;
        if (b.status !== 'in_progress' && b.status !== 'accepted') return null;

        const now = new Date().toISOString();
        const isEscrowHeld = b.paymentStatus === 'escrow_held';
        if (b.paymentMethod === 'escrow' && !isEscrowHeld) {
          const err = new Error('Escrow release requires a verified escrow_held payment status.');
          err.status = 409;
          throw err;
        }
        if (isEscrowHeld && (!Number.isSafeInteger(Number(b.baseAmount)) || Number(b.baseAmount) <= 0)) {
          const err = new Error('Cannot release escrow because the booking has no valid recorded payment amount.');
          err.status = 409;
          throw err;
        }

        b.status = 'completed';
        b.completedAt = now;
        b.updatedAt = now;

        if (isEscrowHeld) {
          const gross = Number(b.baseAmount);
          const fee = Number(b.platformFee ?? Math.round(gross * 0.10));
          const payout = Number(b.providerPayout ?? Math.max(0, gross - fee));
          b.escrowStatus = 'released';
          b.paymentStatus = 'released_to_provider';
          escrowReleaseTx = { bookingId: b.id, providerId: b.providerId, amount: gross, platformFee: fee, providerPayout: payout };
        } else {
          const gross = Number(b.baseAmount || 0);
          const fee = gross > 0 ? Number(b.platformFee ?? Math.round(gross * 0.10)) : 0;
          b.paymentMethod = b.paymentMethod === 'cash' ? 'cash' : 'cash_on_delivery';
          b.paymentStatus = 'cash_collected';
          b.cashCollectionStatus = 'collected';
          b.cashCollectedAmount = gross;
          b.cashCollectedAt = now;
          b.cashCollectedBy = req.user.id;
          b.cashCollectedByRole = req.user.accountType;
          b.platformFee = fee;
          b.platformFeeDue = fee;
          b.providerNetCash = Math.max(0, gross - fee);
        }
        return b;
      });

      if (!updated) return res.status(400).json({ error: 'Job cannot be completed.' });

      if (escrowReleaseTx && recordEscrowRelease) {
        await recordEscrowRelease(escrowReleaseTx);
      }

      await recordAdminAudit(req, updated.paymentStatus === 'cash_collected' ? 'cash.collection_confirmed' : 'booking.completed', 'booking', updated.id, {
        amount: updated.baseAmount || 0,
        currency: 'LKR',
        collectorRole: req.user.accountType,
        paymentStatus: updated.paymentStatus
      });

      broadcastEvent('booking:status_updated', { booking: updated, customerId: updated.customerId, providerId: updated.providerId });
      res.json({ message: 'Job completed successfully.', job: updated });
    } catch (err) {
      if ([400, 403, 409].includes(err.status)) return res.status(err.status).json({ error: err.message });
      console.error('Provider complete job error:', err);
      res.status(500).json({ error: 'Failed to complete job.' });
    }
  });

  // GET /api/provider/services - Get Provider Offered Services & Rates
  app.get('/api/provider/services', requireAuth, requireProviderRole, async (req, res) => {
    try {
      const users = await getUsers();
      const provider = users.find(u => u.id === req.user.id);
      if (!provider) return res.status(404).json({ error: 'Provider not found.' });

      res.json({
        services: provider.services || [],
        baseCharge: provider.baseCharge || 'LKR 2,000',
        callOutFee: provider.callOutFee || 'LKR 500',
        operatingMode: provider.operatingMode || 'shop'
      });
    } catch (err) {
      res.status(500).json({ error: 'Failed to load services.' });
    }
  });

  // PUT /api/provider/services - Update Provider Rates, Skill Tags and Operating Mode (never bypasses Admin category approval)
  app.put('/api/provider/services', requireAuth, requireProviderRole, async (req, res) => {
    try {
      const { services, baseCharge, callOutFee, operatingMode } = req.body || {};

      let cleanServiceTags;
      if (services !== undefined) {
        if (!Array.isArray(services) || services.length > 15) {
          return res.status(400).json({ error: 'Skill tags must be an array of at most 15 text items.' });
        }
        cleanServiceTags = [];
        for (const item of services) {
          if (typeof item !== 'string') {
            return res.status(400).json({ error: 'Additional service categories must be submitted for Admin approval via POST /api/providers/services.' });
          }
          const tag = item.trim().slice(0, 60);
          if (tag) cleanServiceTags.push(tag);
        }
      }

      const parsedBaseCharge = parseWholeLkrAmount(baseCharge);
      if (Number.isNaN(parsedBaseCharge)) {
        return res.status(400).json({ error: 'Enter a valid whole-number LKR base charge (0 - 10,000,000).' });
      }
      const parsedCallOutFee = parseWholeLkrAmount(callOutFee);
      if (Number.isNaN(parsedCallOutFee)) {
        return res.status(400).json({ error: 'Enter a valid whole-number LKR call-out fee (0 - 10,000,000).' });
      }
      if (operatingMode !== undefined && !['shop', 'mobile', 'online'].includes(operatingMode)) {
        return res.status(400).json({ error: 'Operating mode must be shop, mobile, or online.' });
      }

      const updated = await updateUser(req.user.id, current => {
        if (cleanServiceTags !== undefined) current.services = cleanServiceTags;
        if (parsedBaseCharge !== null) current.baseCharge = `LKR ${parsedBaseCharge.toLocaleString('en-LK')}`;
        if (parsedCallOutFee !== null) current.callOutFee = `LKR ${parsedCallOutFee.toLocaleString('en-LK')}`;
        if (operatingMode && ['shop', 'mobile', 'online'].includes(operatingMode)) {
          current.operatingMode = operatingMode;
        }
        current.updatedAt = new Date().toISOString();
        return current;
      });

      if (!updated) return res.status(404).json({ error: 'Provider not found.' });
      res.json({ message: 'Service settings updated successfully.', provider: sanitizeUser(updated) });
    } catch (err) {
      res.status(500).json({ error: 'Failed to update services.' });
    }
  });

  // GET /api/provider/reviews - Provider Reviews Breakdown
  app.get('/api/provider/reviews', requireAuth, requireProviderRole, async (req, res) => {
    try {
      const reviews = await getReviews();
      const providerReviews = reviews
        .filter(r => r.providerId === req.user.id)
        .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

      const avgRating = providerReviews.length > 0
        ? Number((providerReviews.reduce((sum, r) => sum + (Number(r.rating) || 0), 0) / providerReviews.length).toFixed(1))
        : 5.0;

      res.json({
        reviews: providerReviews,
        averageRating: avgRating,
        totalReviews: providerReviews.length
      });
    } catch (err) {
      res.status(500).json({ error: 'Failed to load reviews.' });
    }
  });

  // GET /api/provider/wallet - Provider Wallet & Earnings History
  app.get('/api/provider/wallet', requireAuth, requireProviderRole, async (req, res) => {
    try {
      const bookings = await getBookings();
      const providerBookings = bookings.filter(b => b.providerId === req.user.id && b.status === 'completed');
      const ledger = await getLedgerEntries();
      const providerLedger = ledger.filter(l => l.providerId === req.user.id);

      const totalEarnings = providerBookings.reduce((sum, b) => sum + (Number(b.providerPayout) || Number(b.baseAmount) || 0), 0);
      const users = await getUsers();
      const provider = users.find(u => u.id === req.user.id);

      res.json({
        balance: provider?.walletBalance || totalEarnings,
        totalEarnings,
        completedJobsCount: providerBookings.length,
        ledger: providerLedger
      });
    } catch (err) {
      res.status(500).json({ error: 'Failed to load wallet.' });
    }
  });

  // PATCH /api/provider/status - Partner Pro Online Status & Operating Mode
  app.patch('/api/provider/status', requireAuth, requireProviderRole, async (req, res) => {
    try {
      const { isOnline, operatingMode } = req.body || {};
      const updated = await updateUser(req.user.id, current => {
        if (typeof isOnline === 'boolean') current.isOnline = isOnline;
        if (operatingMode && ['shop', 'mobile', 'online'].includes(operatingMode)) {
          current.operatingMode = operatingMode;
        }
        current.updatedAt = new Date().toISOString();
        return current;
      });

      if (!updated) return res.status(404).json({ error: 'Provider not found.' });
      const safeUpdated = sanitizeUser(updated);
      broadcastEvent('provider:status_changed', { providerId: req.user.id, isOnline: safeUpdated.isOnline });
      res.json({ provider: safeUpdated, isOnline: safeUpdated.isOnline });
    } catch (err) {
      console.error('Provider status API error:', err);
      res.status(500).json({ error: 'Failed to update provider status.' });
    }
  });

  // ==========================================================================
  // 3. DEDICATED SUPER ADMIN PORTAL APIS (/api/admin/*)
  // ==========================================================================

  // GET /api/admin/executive-dashboard - Consolidated Executive Financials & Platform Pulse
  app.get('/api/admin/executive-dashboard', requireAdmin, async (_req, res) => {
    try {
      const [users, bookings, groceryOrders] = await Promise.all([
        getUsers(),
        getBookings(),
        getGroceryOrders()
      ]);

      const customers = users.filter(u => u.accountType === 'customer' || !u.accountType);
      const providers = users.filter(u => u.accountType === 'provider');
      const admins = users.filter(u => u.accountType === 'admin');

      const commissionFor = (gross, storedFee) => {
        const g = Number(gross || 0);
        if (!Number.isFinite(g) || g <= 0) return 0;
        const s = Number(storedFee);
        return Number.isFinite(s) && s > 0 ? s : Math.round(g * 0.10);
      };

      const bookingVolume = bookings.reduce((sum, b) => sum + (Number(b.baseAmount) || 0), 0);
      const groceryVolume = groceryOrders.filter(o => o.status !== 'cancelled').reduce((sum, o) => sum + (Number(o.total) || 0), 0);
      const totalVolume = Number((bookingVolume + groceryVolume).toFixed(2));

      const completedBookingsFees = bookings
        .filter(b => b.status === 'completed' || b.paymentStatus === 'cash_collected')
        .reduce((sum, b) => sum + commissionFor(b.baseAmount, b.platformFee), 0);
      const collectedGroceryFees = groceryOrders
        .filter(o => o.status === 'delivered' || o.paymentStatus === 'cash_collected')
        .reduce((sum, o) => sum + commissionFor(o.cashCollectedAmount ?? o.total, o.platformFee), 0);
      const platformFees = Number((completedBookingsFees + collectedGroceryFees).toFixed(2));

      const escrowLocked = bookings
        .filter(b => ['accepted', 'in_progress', 'quoted'].includes(b.status))
        .reduce((sum, b) => sum + (Number(b.baseAmount) || 0), 0);

      const totalSettled = Math.max(0, Number((
        bookings.filter(b => b.status === 'completed').reduce((sum, b) => sum + (Number(b.providerPayout) || (Number(b.baseAmount || 0) - commissionFor(b.baseAmount, b.platformFee))), 0) +
        groceryOrders.filter(o => o.status === 'delivered').reduce((sum, o) => sum + (Number(o.providerPayout) || (Number(o.total || 0) - commissionFor(o.total, o.platformFee))), 0)
      ).toFixed(2)));

      const activeDisputes = bookings.filter(b => b.status === 'disputed' || b.disputeStatus === 'opened').length;

      const executive = {
        financials: {
          commissionRatePercent: 10,
          totalVolume,
          platformFees,
          superAdminCommission: platformFees,
          escrowLocked,
          totalSettled
        },
        userCounts: {
          customers: customers.length,
          providers: providers.length,
          admins: admins.length,
          total: users.length
        },
        activeDisputes,
        totalBookings: bookings.length,
        systemHealth: 'optimal'
      };

      res.json({ executive });
    } catch (err) {
      console.error('Admin executive dashboard API error:', err);
      res.status(500).json({ error: 'Failed to load executive dashboard.' });
    }
  });

  // GET /api/admin/cash-payments - Unified cash ledger across service bookings and Mart orders
  app.get('/api/admin/cash-payments', requireAdmin, async (_req, res) => {
    try {
      const settlementFile = path.join(baseDataDir, 'commission-settlements.json');
      const [bookings, users, groceryOrders, settlementState, policy] = await Promise.all([
        getBookings(),
        getUsers(),
        getGroceryOrders(),
        readPersistentState('ary_commission_settlements', settlementFile, { requests: [] }),
        getCommissionPolicy()
      ]);

      const usersById = new Map((users || []).map(user => [user.id, user]));
      const userNames = new Map((users || []).map(user => [user.id, user.fullName || user.name || 'Platform user']));
      const rateByCategory = new Map((policy?.rates || []).map(item => [item.category, Number(item.activeRate)]));
      const getEffectiveRate = ({ categorySlug = '', serviceType = '', source = '', storedRate = 0 }) => {
        const explicitRate = Number(storedRate);
        if (Number.isFinite(explicitRate) && explicitRate > 0) return explicitRate;
        const resolvedCat = resolveCommissionCategory({ categorySlug, serviceType, source });
        const policyRate = rateByCategory.get(resolvedCat);
        if (Number.isFinite(policyRate) && policyRate > 0) return policyRate;
        return COMMISSION_RATES[resolvedCat]?.launchRate ?? 10;
      };
      const buildCommissionFields = (amountValue, storedFee, storedRate, meta = {}) => {
        const ratePercent = getEffectiveRate({ ...meta, storedRate });
        if (!Number.isFinite(amountValue) || amountValue <= 0) {
          return { amount: null, superAdminCommission: null, partnerNetAmount: null, commissionRatePercent: ratePercent };
        }
        const feeNum = Number(storedFee);
        const commission = Number.isFinite(feeNum) && feeNum > 0 ? feeNum : Math.round((amountValue * ratePercent) / 100);
        const partnerNetAmount = Math.max(0, Number((amountValue - commission).toFixed(2)));
        return { amount: amountValue, superAdminCommission: commission, partnerNetAmount, commissionRatePercent: ratePercent };
      };

      const records = [];
      for (const booking of bookings || []) {
        const amount = Number(booking.baseAmount);
        const cancelled = ['cancelled', 'rejected', 'refunded'].includes(booking.status);
        const categorySlug = booking.categorySlug || booking.category || '';
        const serviceLabel = booking.serviceName || booking.categoryName || 'Service booking';
        const commissionMeta = buildCommissionFields(amount, booking.platformFeeDue ?? booking.platformFee, booking.commissionRate, {
          categorySlug, serviceType: serviceLabel, source: 'service_booking'
        });
        const record = {
          id: booking.id, reference: booking.id, source: 'service_booking', serviceType: serviceLabel,
          customerName: booking.customerName || 'Customer', collectorName: userNames.get(booking.cashCollectedBy) || null,
          partnerId: booking.providerId || null, partnerType: 'provider',
          providerName: booking.providerName || userNames.get(booking.providerId) || 'Provider',
          ...commissionMeta, currency: 'LKR',
          commissionRate: commissionMeta.commissionRatePercent,
          commissionDue: Number(booking.platformFeeDue ?? booking.platformFee ?? commissionMeta.superAdminCommission ?? 0),
          commissionCategory: booking.commissionCategory || resolveCommissionCategory({ categorySlug, serviceType: serviceLabel, source: 'service_booking' }),
          commissionPayer: 'provider',
          paymentMethod: 'cash', paymentStatus: booking.paymentStatus || (amount > 0 ? 'pending_cash' : 'pending_quote'),
          status: booking.status || 'unknown', createdAt: booking.createdAt || booking.bookingDate || null,
          collectedAt: booking.cashCollectedAt || null, collectorRole: booking.cashCollectedByRole || null
        };
        if (cancelled && record.paymentStatus !== 'cash_collected') {
          record.paymentStatus = 'not_due';
          record.superAdminCommission = 0;
          record.partnerNetAmount = 0;
          record.commissionDue = 0;
        }
        records.push(record);
      }

      for (const order of groceryOrders || []) {
        const cancelled = order.status === 'cancelled';
        const orderAmount = Number(order.subtotal ?? order.total);
        const commissionMeta = buildCommissionFields(orderAmount, order.platformFeeDue ?? order.platformFee, order.commissionRate, {
          categorySlug: 'grocery-products', serviceType: 'Grocery order', source: 'grocery'
        });
        const record = {
          id: order.id, reference: order.id, source: 'grocery_order', serviceType: 'Grocery order',
          customerName: order.customerName || 'Customer', collectorName: userNames.get(order.cashCollectedBy) || null,
          partnerId: order.providerId || null, partnerType: 'provider',
          providerName: order.providerName || userNames.get(order.providerId) || 'Grocery provider',
          ...commissionMeta, currency: order.currency || 'LKR',
          commissionRate: commissionMeta.commissionRatePercent,
          commissionDue: Number(order.platformFeeDue ?? order.platformFee ?? commissionMeta.superAdminCommission ?? 0),
          commissionCategory: order.commissionCategory || 'grocery', commissionPayer: 'provider',
          paymentMethod: 'cash_on_delivery', paymentStatus: order.paymentStatus || 'unpaid', status: order.status || 'unknown',
          createdAt: order.createdAt || null, collectedAt: order.cashCollectedAt || null, collectorRole: order.cashCollectedBy ? 'provider' : null
        };
        if (cancelled && record.paymentStatus !== 'cash_collected') {
          record.paymentStatus = 'not_due';
          record.superAdminCommission = 0;
          record.partnerNetAmount = 0;
          record.commissionDue = 0;
        }
        records.push(record);
      }

      const settlementRequests = Array.isArray(settlementState?.requests) ? settlementState.requests : [];
      const partnerMap = new Map();
      const ensurePartnerEntry = (partnerId, fallbackName = '') => {
        const key = `provider:${partnerId}`;
        if (partnerMap.has(key)) return partnerMap.get(key);
        const u = usersById.get(partnerId);
        const primaryServiceLabel = u?.categoryName || u?.category || 'Service Provider';
        const defaultCat = resolveCommissionCategory({ categorySlug: u?.category || '', source: 'service_booking' });
        const defaultRate = getEffectiveRate({ categorySlug: u?.category || '' });
        const entry = {
          partnerId,
          partnerName: u?.fullName || fallbackName || 'Partner',
          partnerType: 'provider',
          partnerPhone: u?.phone || '',
          partnerLocation: u?.location || '',
          status: u?.status || 'active',
          primaryServiceLabel,
          defaultCategory: defaultCat,
          defaultRatePercent: defaultRate,
          grossCollected: 0,
          grossPending: 0,
          commissionEarnedByAdmin: 0,
          upcomingCommission: 0,
          remittedPaid: 0,
          remittedPendingReview: 0,
          outstandingCommissionDue: 0,
          remainingToSubmit: 0,
          collectedCount: 0,
          pendingCount: 0,
          _services: new Map()
        };
        partnerMap.set(key, entry);
        return entry;
      };

      for (const u of users || []) {
        if (u.status !== 'active') continue;
        if (u.accountType === 'provider' || (Array.isArray(u.roles) && u.roles.includes('provider') && u.providerStatus === 'active')) {
          ensurePartnerEntry(u.id, u.fullName);
        }
      }

      for (const item of records) {
        if (!item.partnerId || item.paymentStatus === 'not_due') continue;
        const partner = ensurePartnerEntry(item.partnerId, item.providerName);
        const svcName = item.serviceType || 'Service';
        const svcRate = Number(item.commissionRatePercent || partner.defaultRatePercent || 10);
        const svcKey = `${svcName}:${svcRate}`;
        if (!partner._services.has(svcKey)) {
          partner._services.set(svcKey, {
            serviceName: svcName,
            category: item.commissionCategory || partner.defaultCategory,
            ratePercent: svcRate,
            collectedCount: 0,
            collectedGross: 0,
            commissionCollected: 0,
            pendingCount: 0,
            pendingGross: 0,
            commissionPending: 0
          });
        }
        const svcRow = partner._services.get(svcKey);
        const gross = Number(item.amount || 0);
        const comm = Number(item.superAdminCommission || 0);
        if (item.paymentStatus === 'cash_collected') {
          partner.grossCollected += gross;
          partner.commissionEarnedByAdmin += comm;
          partner.collectedCount += 1;
          svcRow.collectedCount += 1;
          svcRow.collectedGross += gross;
          svcRow.commissionCollected += comm;
        } else if (['pending_cash', 'unpaid'].includes(item.paymentStatus) && gross > 0) {
          partner.grossPending += gross;
          partner.upcomingCommission += comm;
          partner.pendingCount += 1;
          svcRow.pendingCount += 1;
          svcRow.pendingGross += gross;
          svcRow.commissionPending += comm;
        }
      }

      for (const reqItem of settlementRequests) {
        if (!reqItem?.partnerId || reqItem.partnerType === 'driver') continue;
        const partner = ensurePartnerEntry(reqItem.partnerId, reqItem.partnerName);
        const amt = Number(reqItem.amount || 0);
        if (reqItem.status === 'paid') partner.remittedPaid += amt;
        else if (reqItem.status === 'pending') partner.remittedPendingReview += amt;
      }

      const partnerReceivables = [...partnerMap.values()].map(p => {
        const serviceBreakdown = [...p._services.values()].sort((a, b) => (b.commissionCollected + b.commissionPending) - (a.commissionCollected + a.commissionPending));
        const outstandingCommissionDue = Math.max(0, p.commissionEarnedByAdmin - p.remittedPaid);
        const remainingToSubmit = Math.max(0, p.commissionEarnedByAdmin - p.remittedPaid - p.remittedPendingReview);
        const { _services, ...rest } = p;
        return { ...rest, outstandingCommissionDue, remainingToSubmit, serviceBreakdown };
      }).sort((a, b) =>
        (b.outstandingCommissionDue - a.outstandingCommissionDue) ||
        (b.upcomingCommission - a.upcomingCommission) ||
        (b.grossCollected - a.grossCollected) ||
        String(a.partnerName).localeCompare(String(b.partnerName))
      );

      const visibleRecords = records.filter(item => item.paymentStatus !== 'not_due' && !['cancelled', 'rejected', 'failed_attempt', 'returned'].includes(item.status));
      visibleRecords.sort((a, b) => Date.parse(b.createdAt || '') - Date.parse(a.createdAt || ''));
      const collected = visibleRecords.filter(item => item.paymentStatus === 'cash_collected');
      const pending = visibleRecords.filter(item => ['pending_cash', 'unpaid'].includes(item.paymentStatus) && Number(item.amount) > 0);
      const totalCommissionCollected = collected.reduce((sum, item) => sum + Number(item.superAdminCommission || 0), 0);
      const totalCommissionRemitted = partnerReceivables.reduce((sum, p) => sum + Number(p.remittedPaid || 0), 0);
      const totalCommissionPendingReview = partnerReceivables.reduce((sum, p) => sum + Number(p.remittedPendingReview || 0), 0);
      const totalCommissionOutstanding = partnerReceivables.reduce((sum, p) => sum + Number(p.outstandingCommissionDue || 0), 0);

      return res.json({
        policy: 'cash_only',
        commissionPolicy: policy,
        currency: 'LKR',
        commissionRatePercent: 10,
        records: visibleRecords,
        partnerReceivables,
        summary: {
          commissionRatePercent: 10,
          totalCollected: collected.reduce((sum, item) => sum + Number(item.amount || 0), 0),
          totalPending: pending.reduce((sum, item) => sum + Number(item.amount || 0), 0),
          superAdminCommissionCollected: totalCommissionCollected,
          superAdminCommissionPending: pending.reduce((sum, item) => sum + Number(item.superAdminCommission || 0), 0),
          totalCommissionRemitted,
          totalCommissionPendingReview,
          totalCommissionOutstanding,
          partnerCountDue: partnerReceivables.filter(p => p.outstandingCommissionDue > 0).length,
          partnerNetCollected: collected.reduce((sum, item) => sum + Number(item.partnerNetAmount || 0), 0),
          collectedCount: collected.length,
          pendingCount: pending.length,
          totalRecords: visibleRecords.length,
          totalCommissionDue: totalCommissionOutstanding
        }
      });
    } catch (error) {
      console.error('Admin cash payment report error:', error);
      return res.status(500).json({ error: 'Could not load cash collection records.' });
    }
  });
}
