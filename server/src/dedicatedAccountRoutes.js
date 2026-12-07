import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPersistentState, mutatePersistentState, getUserById } from './storage.js';
import { cleanSriLankaCoordinates } from './mobilityDispatch.js';

export function registerDedicatedAccountRoutes(app, {
  requireAuth,
  requireAdmin,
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
  const driverDataFile = path.join(baseDataDir, 'driver-services.json');
  const groceryOrdersFile = path.join(baseDataDir, 'grocery-orders.json');
  const groceryProductsFile = path.join(baseDataDir, 'grocery-products.json');
  const emptyDriverState = { applications: [], jobs: [], presence: {} };

  async function getDriverState() {
    return await readPersistentState('driver-services', driverDataFile, emptyDriverState);
  }

  async function mutateDriverState(mutator) {
    return mutatePersistentState('driver-services', driverDataFile, emptyDriverState, state => {
      state.applications = Array.isArray(state.applications) ? state.applications : [];
      state.jobs = Array.isArray(state.jobs) ? state.jobs : [];
      state.presence = state.presence && typeof state.presence === 'object' ? state.presence : {};
      return mutator(state);
    });
  }

  async function getGroceryOrders() {
    return await readPersistentState('grocery_orders', groceryOrdersFile, []);
  }

  async function getGroceryProducts() {
    return await readPersistentState('grocery_products', groceryProductsFile, []);
  }

  // Role guards for account-scoped portal endpoints
  const requireCustomerRole = (req, res, next) => {
    if (!['customer', 'admin'].includes(req.user?.accountType)) {
      return res.status(403).json({ error: 'Customer account access required.' });
    }
    next();
  };
  const requireProviderRole = (req, res, next) => {
    if (!['provider', 'admin'].includes(req.user?.accountType)) {
      return res.status(403).json({ error: 'Service Provider account access required.' });
    }
    next();
  };
  const requireDriverRole = (req, res, next) => {
    if (!['driver', 'admin'].includes(req.user?.accountType)) {
      return res.status(403).json({ error: 'Driver account access required.' });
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

      const driverState = await getDriverState();
      const userMobility = (driverState.jobs || []).filter(j => j.customerId === req.user.id);

      const completedBookings = userBookings.filter(b => b.status === 'completed');
      const activeBookings = userBookings.filter(b => ['requested', 'accepted', 'in_progress', 'quoted'].includes(b.status));
      const activeOrders = userGrocery.filter(o => !['delivered', 'cancelled'].includes(o.status)).length +
                           userMobility.filter(m => !['completed', 'cancelled'].includes(m.status)).length;

      const summary = {
        totalBookings: userBookings.length,
        completedBookings: completedBookings.length,
        activeBookings: activeBookings.length,
        activeOrders,
        totalSpent: completedBookings.reduce((sum, b) => sum + (Number(b.baseAmount) || 0), 0)
      };

      const { passwordHash: _, ...safeProfile } = user;
      res.json({
        profile: safeProfile,
        summary
      });
    } catch (err) {
      console.error('Customer profile API error:', err);
      res.status(500).json({ error: 'Failed to load customer profile.' });
    }
  });

  // PATCH /api/customer/profile - Update Customer Name, Phone, and Address
  app.patch('/api/customer/profile', requireAuth, requireCustomerRole, async (req, res) => {
    try {
      const { fullName, phone, address } = req.body || {};
      const updated = await updateUser(req.user.id, current => {
        if (fullName && typeof fullName === 'string') current.fullName = fullName.trim().slice(0, 100);
        if (phone && typeof phone === 'string') current.phone = phone.trim().slice(0, 20);
        if (address && typeof address === 'string') current.address = address.trim().slice(0, 250);
        current.updatedAt = new Date().toISOString();
        return current;
      });

      if (!updated) return res.status(404).json({ error: 'Customer not found.' });
      const { passwordHash: _, ...safeProfile } = updated;
      res.json({ profile: safeProfile, message: 'Profile updated successfully.' });
    } catch (err) {
      console.error('Customer profile update error:', err);
      res.status(500).json({ error: 'Failed to update customer profile.' });
    }
  });

  // GET /api/customer/home-feed - Aggregated Home Screen Discovery Feed
  app.get('/api/customer/home-feed', async (req, res) => {
    try {
      const users = await getUsers();
      const verifiedProviders = users
        .filter(u => u.accountType === 'provider' && u.status === 'active')
        .map(({ passwordHash: _, ...p }) => p);

      const products = await getGroceryProducts();
      const popularProducts = products.filter(item => item.inStock !== false).slice(0, 8);

      res.json({
        topProviders: verifiedProviders.slice(0, 6),
        popularProducts,
        serviceCategories: [
          { id: 'electrician', name: 'Electrician', slug: 'electrician', icon: 'zap' },
          { id: 'plumbing', name: 'Plumbing', slug: 'plumbing', icon: 'tool' },
          { id: 'ac-repair', name: 'AC & Repairs', slug: 'ac-repair', icon: 'wind' },
          { id: 'cleaning', name: 'Cleaning', slug: 'cleaning', icon: 'check-circle' },
          { id: 'rides', name: 'Rides & Tuk', slug: 'rides', icon: 'car' },
          { id: 'grocery', name: 'Grocery Mart', slug: 'grocery', icon: 'shopping-bag' },
          { id: 'food', name: 'Food Delivery', slug: 'food', icon: 'utensils' },
          { id: 'courier', name: 'Express Courier', slug: 'courier', icon: 'package' }
        ]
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

  // POST /api/customer/bookings - Create a New Service Booking (Cash-Only)
  app.post('/api/customer/bookings', requireAuth, requireCustomerRole, async (req, res) => {
    try {
      if (!addBooking) return res.status(501).json({ error: 'Booking creation not supported.' });
      const { providerId, serviceName, category, scheduledAt, address, notes, baseAmount, paymentMethod = 'cash_on_delivery' } = req.body || {};

      if (!providerId || !serviceName) {
        return res.status(400).json({ error: 'Provider ID and service name are required.' });
      }
      const normalizedPayment = String(paymentMethod || 'cash_on_delivery').trim().toLowerCase();
      if (!['cash', 'cash_on_delivery', 'cash_on_completion'].includes(normalizedPayment)) {
        return res.status(400).json({ error: 'ARY Services currently accepts cash payments only.' });
      }

      const users = await getUsers();
      const provider = users.find(u => u.id === providerId);
      if (!provider) return res.status(404).json({ error: 'Selected provider does not exist.' });

      const numericBaseAmount = Number(baseAmount) || Number(String(provider.baseCharge || '').replace(/[^0-9]/g, '')) || 0;
      const newBooking = {
        id: `bk_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`,
        customerId: req.user.id,
        customerName: req.user.fullName || 'Customer',
        customerPhone: req.user.phone || '',
        providerId: provider.id,
        providerName: provider.fullName || 'Service Partner',
        providerPhone: provider.phone || '',
        serviceName: String(serviceName).trim().slice(0, 100),
        category: category || provider.category || 'home_services',
        status: 'requested',
        scheduledAt: scheduledAt || new Date(Date.now() + 3600000).toISOString(),
        address: address ? String(address).trim().slice(0, 300) : (req.user.address || 'Colombo'),
        notes: notes ? String(notes).trim().slice(0, 500) : '',
        baseAmount: numericBaseAmount,
        paymentMethod: 'cash_on_delivery',
        paymentStatus: numericBaseAmount > 0 ? 'pending_cash' : 'pending_quote',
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

      const updated = await updateBooking(id, b => {
        if (b.customerId !== req.user.id && req.user.accountType !== 'admin') {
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

  // GET /api/customer/orders - Isolated Customer Grocery & Mobility Orders
  app.get('/api/customer/orders', requireAuth, requireCustomerRole, async (req, res) => {
    try {
      const groceryOrders = await getGroceryOrders();
      const userGrocery = groceryOrders.filter(o => o.customerId === req.user.id);
      const driverState = await getDriverState();
      const userMobility = (driverState.jobs || []).filter(j => j.customerId === req.user.id);

      res.json({
        groceryOrders: userGrocery,
        mobilityJobs: userMobility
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

      const { passwordHash: _, ...safeProvider } = provider;
      res.json({
        provider: safeProvider,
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

      const updated = await updateBooking(id, b => {
        if (b.providerId !== req.user.id && req.user.accountType !== 'admin') return null;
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

      const updated = await updateBooking(id, b => {
        if (b.providerId !== req.user.id && req.user.accountType !== 'admin') return null;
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

      const updated = await updateBooking(id, b => {
        if (b.providerId !== req.user.id && req.user.accountType !== 'admin') return null;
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

      const updated = await updateBooking(id, b => {
        if (b.providerId !== req.user.id && req.user.accountType !== 'admin') return null;
        if (b.status !== 'in_progress' && b.status !== 'accepted') return null;
        b.status = 'completed';
        b.completedAt = new Date().toISOString();
        b.updatedAt = new Date().toISOString();

        if (b.paymentMethod === 'cash_on_delivery') {
          b.paymentStatus = 'cash_collected';
          b.cashCollectionStatus = 'collected';
        } else if (b.paymentMethod === 'escrow') {
          b.escrowStatus = 'released';
          b.paymentStatus = 'paid';
        }
        return b;
      });

      if (!updated) return res.status(400).json({ error: 'Job cannot be completed.' });

      if (updated.paymentMethod === 'escrow' && recordEscrowRelease) {
        try {
          await recordEscrowRelease({
            bookingId: updated.id,
            providerId: updated.providerId,
            customerId: updated.customerId,
            amount: updated.baseAmount,
            releasedAt: new Date().toISOString()
          });
        } catch (releaseErr) {
          console.warn('Escrow release ledger warning:', releaseErr);
        }
      }

      broadcastEvent('booking:status_updated', { booking: updated, customerId: updated.customerId, providerId: updated.providerId });
      res.json({ message: 'Job completed successfully.', job: updated });
    } catch (err) {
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

  // PUT /api/provider/services - Update Provider Rates and Offered Services
  app.put('/api/provider/services', requireAuth, requireProviderRole, async (req, res) => {
    try {
      const { services, baseCharge, callOutFee, operatingMode } = req.body || {};
      const updated = await updateUser(req.user.id, current => {
        if (Array.isArray(services)) current.services = services;
        if (baseCharge) current.baseCharge = String(baseCharge).trim();
        if (callOutFee) current.callOutFee = String(callOutFee).trim();
        if (operatingMode && ['shop', 'mobile', 'online'].includes(operatingMode)) {
          current.operatingMode = operatingMode;
        }
        current.updatedAt = new Date().toISOString();
        return current;
      });

      if (!updated) return res.status(404).json({ error: 'Provider not found.' });
      res.json({ message: 'Service settings updated successfully.', provider: updated });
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
      const { passwordHash: _, ...safeUpdated } = updated;
      broadcastEvent('provider:status_changed', { providerId: req.user.id, isOnline: safeUpdated.isOnline });
      res.json({ provider: safeUpdated, isOnline: safeUpdated.isOnline });
    } catch (err) {
      console.error('Provider status API error:', err);
      res.status(500).json({ error: 'Failed to update provider status.' });
    }
  });

  // ==========================================================================
  // 3. DEDICATED DRIVER & COURIER PORTAL APIS (/api/driver/*)
  // ==========================================================================

  // GET /api/driver/dashboard - Driver HUD Presence & Activity Metrics
  app.get('/api/driver/dashboard', requireAuth, requireDriverRole, async (req, res) => {
    try {
      const driverState = await getDriverState();
      const driverPresence = driverState.presence?.[req.user.id] || { online: false };
      const driverJobs = (driverState.jobs || []).filter(j => j.driverId === req.user.id);

      const today = new Date().toISOString().slice(0, 10);
      const todayJobs = driverJobs.filter(j => (j.createdAt || '').startsWith(today));
      const completedToday = todayJobs.filter(j => j.status === 'completed' || j.status === 'delivered');

      const todayEarnings = completedToday.reduce((sum, j) => sum + (Number(j.fare) || Number(j.driverPayout) || 0), 0);
      const activeTrip = driverJobs.find(j => ['assigned', 'picking_up', 'in_transit'].includes(j.status)) || null;

      const stats = {
        totalTrips: driverJobs.length,
        todayTrips: completedToday.length,
        todayEarnings,
        rating: req.user?.rating != null && Number.isFinite(Number(req.user.rating)) ? Number(req.user.rating) : null,
        acceptanceRate: driverJobs.length > 0 ? Math.round(((driverJobs.length - (driverJobs.filter(j => j.status === 'cancelled').length)) / driverJobs.length) * 100) : null
      };

      res.json({
        presence: driverPresence,
        activeTrip,
        stats
      });
    } catch (err) {
      console.error('Driver dashboard API error:', err);
      res.status(500).json({ error: 'Failed to load driver dashboard.' });
    }
  });

  // PATCH /api/driver/shift - Toggle Online Presence and Update GPS
  app.patch('/api/driver/shift', requireAuth, requireDriverRole, async (req, res) => {
    try {
      const { online, lat, lng } = req.body || {};
      const coords = cleanSriLankaCoordinates(lat, lng);

      await mutateDriverState(state => {
        state.presence = state.presence || {};
        const current = state.presence[req.user.id] || {};
        state.presence[req.user.id] = {
          ...current,
          online: typeof online === 'boolean' ? online : (current.online ?? false),
          location: coords ? { lat: coords.lat, lng: coords.lng } : (current.location || null),
          lastActive: new Date().toISOString()
        };
      });

      broadcastEvent('driver:presence_updated', { driverId: req.user.id, online });
      res.json({ message: 'Shift updated successfully.', online, coords });
    } catch (err) {
      console.error('Driver shift error:', err);
      res.status(500).json({ error: 'Failed to update shift status.' });
    }
  });

  // GET /api/driver/radar - Live Nearby Dispatches Available for Claim
  app.get('/api/driver/radar', requireAuth, requireDriverRole, async (_req, res) => {
    try {
      const driverState = await getDriverState();
      const openDispatches = (driverState.jobs || []).filter(j =>
        (j.status === 'requested' || j.status === 'broadcasted') && !j.driverId
      );

      res.json({ dispatches: openDispatches });
    } catch (err) {
      console.error('Driver radar API error:', err);
      res.status(500).json({ error: 'Failed to load radar dispatches.' });
    }
  });

  // POST /api/driver/jobs/:id/accept - Driver Claims Dispatch Job
  app.post('/api/driver/jobs/:id/accept', requireAuth, requireDriverRole, async (req, res) => {
    try {
      const { id } = req.params;
      let claimedJob = null;

      await mutateDriverState(state => {
        const job = (state.jobs || []).find(j => j.id === id);
        if (!job || job.driverId) return; // Already claimed or not found
        job.driverId = req.user.id;
        job.driverName = req.user.fullName || 'Driver';
        job.driverPhone = req.user.phone || '';
        job.status = 'assigned';
        job.assignedAt = new Date().toISOString();
        job.updatedAt = new Date().toISOString();
        claimedJob = job;
      });

      if (!claimedJob) {
        return res.status(400).json({ error: 'Dispatch job is no longer available or already claimed.' });
      }

      broadcastEvent('driver:job_updated', { jobId: id, driverId: req.user.id, customerId: claimedJob.customerId });
      res.json({ message: 'Dispatch claimed successfully!', job: claimedJob });
    } catch (err) {
      console.error('Driver claim job error:', err);
      res.status(500).json({ error: 'Failed to claim dispatch.' });
    }
  });

  // POST /api/driver/jobs/:id/arrive-pickup - Driver Arrives at Pickup Location
  app.post('/api/driver/jobs/:id/arrive-pickup', requireAuth, requireDriverRole, async (req, res) => {
    try {
      const { id } = req.params;
      let updatedJob = null;

      await mutateDriverState(state => {
        const job = (state.jobs || []).find(j => j.id === id);
        if (!job || job.driverId !== req.user.id) return;
        job.status = 'picking_up';
        job.arrivedAtPickupAt = new Date().toISOString();
        job.updatedAt = new Date().toISOString();
        updatedJob = job;
      });

      if (!updatedJob) return res.status(400).json({ error: 'Could not update job status.' });
      broadcastEvent('driver:job_updated', { jobId: id, customerId: updatedJob.customerId, driverId: req.user.id });
      res.json({ message: 'Arrived at pickup location.', job: updatedJob });
    } catch (err) {
      res.status(500).json({ error: 'Failed to mark arrival.' });
    }
  });

  // POST /api/driver/jobs/:id/start-trip - Passenger on Board / Parcel Picked Up
  app.post('/api/driver/jobs/:id/start-trip', requireAuth, requireDriverRole, async (req, res) => {
    try {
      const { id } = req.params;
      let updatedJob = null;

      await mutateDriverState(state => {
        const job = (state.jobs || []).find(j => j.id === id);
        if (!job || job.driverId !== req.user.id) return;
        job.status = 'in_transit';
        job.tripStartedAt = new Date().toISOString();
        job.updatedAt = new Date().toISOString();
        updatedJob = job;
      });

      if (!updatedJob) return res.status(400).json({ error: 'Could not start trip.' });
      broadcastEvent('driver:job_updated', { jobId: id, customerId: updatedJob.customerId, driverId: req.user.id });
      res.json({ message: 'Trip is now in transit.', job: updatedJob });
    } catch (err) {
      res.status(500).json({ error: 'Failed to start trip.' });
    }
  });

  // POST /api/driver/jobs/:id/verify-pin - Complete Trip with Customer Verification PIN
  app.post('/api/driver/jobs/:id/verify-pin', requireAuth, requireDriverRole, async (req, res) => {
    try {
      const { id } = req.params;
      const submittedPin = String(req.body?.pin || '').trim();
      let completedJob = null;

      await mutateDriverState(state => {
        const job = (state.jobs || []).find(j => j.id === id);
        if (!job || job.driverId !== req.user.id) return;

        if (job.deliveryPinForCustomer || job.deliveryPinHash) {
          if (!submittedPin) {
            return; // PIN required
          }
          if (job.deliveryPinForCustomer && submittedPin !== String(job.deliveryPinForCustomer).trim()) {
            return; // Invalid PIN
          }
          if (!job.deliveryPinForCustomer && job.deliveryPinHash && process.env.OTP_SHIELD_SECRET) {
            const actual = crypto.scryptSync(submittedPin, process.env.OTP_SHIELD_SECRET, 32);
            const expected = Buffer.from(job.deliveryPinHash, 'hex');
            if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
              return;
            }
          }
        }

        const grossAmount = Number(job.cashCollectedAmount ?? job.cashAmount ?? job.estimatedFareLkr ?? job.fare ?? 0);
        const safeGross = Number.isFinite(grossAmount) && grossAmount > 0 ? grossAmount : 0;
        const superAdminFee = safeGross > 0 ? Math.round(safeGross * 0.10) : 0;
        const driverNet = safeGross > 0 ? Math.max(0, Number((safeGross - superAdminFee).toFixed(2))) : 0;
        job.status = job.serviceType === 'ride' ? 'completed' : 'delivered';
        job.completedAt = new Date().toISOString();
        job.paymentStatus = 'cash_collected';
        if (safeGross > 0) {
          job.cashCollectedAmount = safeGross;
          job.platformFeeRate = 0.10;
          job.platformFee = superAdminFee;
          job.platformFeeDue = superAdminFee;
          job.driverPayout = driverNet;
          job.driverNetCash = driverNet;
        }
        job.updatedAt = new Date().toISOString();
        completedJob = job;
      });

      if (!completedJob) {
        return res.status(400).json({ error: 'Verification failed. Please check the PIN and try again.' });
      }

      broadcastEvent('driver:job_updated', { jobId: id, customerId: completedJob.customerId, driverId: req.user.id });
      res.json({ message: 'Trip verified and completed successfully!', job: completedJob });
    } catch (err) {
      res.status(500).json({ error: 'Failed to verify and complete trip.' });
    }
  });

  // GET /api/driver/jobs - Driver Dispatched & History Jobs
  app.get('/api/driver/jobs', requireAuth, requireDriverRole, async (req, res) => {
    try {
      const driverState = await getDriverState();
      const allJobs = driverState.jobs || [];
      const myJobs = allJobs.filter(j => j.driverId === req.user.id || (j.status === 'broadcasted' && !j.driverId));

      res.json({ jobs: myJobs });
    } catch (err) {
      console.error('Driver jobs API error:', err);
      res.status(500).json({ error: 'Failed to load driver jobs.' });
    }
  });

  // GET /api/driver/earnings - Driver Earnings Summary
  app.get('/api/driver/earnings', requireAuth, requireDriverRole, async (req, res) => {
    try {
      const driverState = await getDriverState();
      const myJobs = (driverState.jobs || []).filter(j => j.driverId === req.user.id && (j.status === 'completed' || j.status === 'delivered'));

      const grossEarnings = myJobs.reduce((sum, j) => {
        const val = Number(j.cashCollectedAmount ?? j.cashAmount ?? j.estimatedFareLkr ?? j.fare ?? 0);
        return sum + (Number.isFinite(val) && val > 0 ? val : 0);
      }, 0);
      const superAdminCommission = myJobs.reduce((sum, j) => {
        const gross = Number(j.cashCollectedAmount ?? j.cashAmount ?? j.estimatedFareLkr ?? j.fare ?? 0);
        const fee = Number(j.platformFee ?? (Number.isFinite(gross) && gross > 0 ? Math.round(gross * 0.10) : 0));
        return sum + (Number.isFinite(fee) && fee >= 0 ? fee : 0);
      }, 0);
      const totalEarnings = Math.max(0, Number((grossEarnings - superAdminCommission).toFixed(2)));
      res.json({
        grossEarnings,
        superAdminCommission,
        commissionRatePercent: 10,
        totalEarnings,
        completedTrips: myJobs.length,
        trips: myJobs.slice(0, 20)
      });
    } catch (err) {
      res.status(500).json({ error: 'Failed to load earnings.' });
    }
  });

  // ==========================================================================
  // 4. DEDICATED SUPER ADMIN PORTAL APIS (/api/admin/*)
  // ==========================================================================

  // GET /api/admin/executive-dashboard - Consolidated Executive Financials & Platform Pulse
  app.get('/api/admin/executive-dashboard', requireAdmin, async (_req, res) => {
    try {
      const [users, bookings, driverState, groceryOrders] = await Promise.all([
        getUsers(),
        getBookings(),
        getDriverState(),
        getGroceryOrders()
      ]);

      const customers = users.filter(u => u.accountType === 'customer' || !u.accountType);
      const providers = users.filter(u => u.accountType === 'provider');
      const drivers = users.filter(u => u.accountType === 'driver' || (u.roles || []).includes('driver'));
      const admins = users.filter(u => u.accountType === 'admin');

      const commissionFor = (gross, storedFee) => {
        const g = Number(gross || 0);
        if (!Number.isFinite(g) || g <= 0) return 0;
        const s = Number(storedFee);
        return Number.isFinite(s) && s > 0 ? s : Math.round(g * 0.10);
      };

      const bookingVolume = bookings.reduce((sum, b) => sum + (Number(b.baseAmount) || 0), 0);
      const groceryVolume = groceryOrders.filter(o => o.status !== 'cancelled').reduce((sum, o) => sum + (Number(o.total) || 0), 0);
      const driverVolume = (driverState.jobs || [])
        .filter(j => !String(j.orderReference || '').startsWith('gord-') && !['cancelled', 'failed_attempt', 'returned'].includes(j.status))
        .reduce((sum, j) => sum + (Number(j.cashCollectedAmount ?? j.cashAmount ?? j.estimatedFareLkr ?? 0) || 0), 0);
      const totalVolume = Number((bookingVolume + groceryVolume + driverVolume).toFixed(2));

      const completedBookingsFees = bookings
        .filter(b => b.status === 'completed' || b.paymentStatus === 'cash_collected')
        .reduce((sum, b) => sum + commissionFor(b.baseAmount, b.platformFee), 0);
      const collectedGroceryFees = groceryOrders
        .filter(o => o.status === 'delivered' || o.paymentStatus === 'cash_collected')
        .reduce((sum, o) => sum + commissionFor(o.cashCollectedAmount ?? o.total, o.platformFee), 0);
      const completedDriverFees = (driverState.jobs || [])
        .filter(j => !String(j.orderReference || '').startsWith('gord-') && (['completed', 'delivered'].includes(j.status) || j.paymentStatus === 'cash_collected'))
        .reduce((sum, j) => sum + commissionFor(j.cashCollectedAmount ?? j.cashAmount, j.platformFee), 0);
      const platformFees = Number((completedBookingsFees + collectedGroceryFees + completedDriverFees).toFixed(2));

      const escrowLocked = bookings
        .filter(b => ['accepted', 'in_progress', 'quoted'].includes(b.status))
        .reduce((sum, b) => sum + (Number(b.baseAmount) || 0), 0);

      const totalSettled = Math.max(0, Number((
        bookings.filter(b => b.status === 'completed').reduce((sum, b) => sum + (Number(b.providerPayout) || (Number(b.baseAmount || 0) - commissionFor(b.baseAmount, b.platformFee))), 0) +
        groceryOrders.filter(o => o.status === 'delivered').reduce((sum, o) => sum + (Number(o.providerPayout) || (Number(o.total || 0) - commissionFor(o.total, o.platformFee))), 0) +
        (driverState.jobs || []).filter(j => !String(j.orderReference || '').startsWith('gord-') && ['completed', 'delivered'].includes(j.status)).reduce((sum, j) => sum + (Number(j.driverPayout) || (Number(j.cashCollectedAmount ?? j.cashAmount ?? 0) - commissionFor(j.cashCollectedAmount ?? j.cashAmount, j.platformFee))), 0)
      ).toFixed(2)));

      const activeDisputes = bookings.filter(b => b.status === 'disputed' || b.disputeStatus === 'opened').length;
      const activeDispatches = (driverState.jobs || []).filter(j => ['assigned', 'in_transit', 'picking_up'].includes(j.status)).length;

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
          drivers: drivers.length,
          admins: admins.length,
          total: users.length
        },
        activeDisputes,
        activeDispatches,
        totalBookings: bookings.length,
        systemHealth: 'optimal'
      };

      res.json({ executive });
    } catch (err) {
      console.error('Admin executive dashboard API error:', err);
      res.status(500).json({ error: 'Failed to load executive dashboard.' });
    }
  });
}
