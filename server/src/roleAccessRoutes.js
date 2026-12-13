import { findServiceCategory, slugifyCategoryName } from './serviceCategoryStore.js';

const ROLE_TYPES = new Set(['customer', 'provider']);

function rolesFor(user) {
  return [...new Set([...(user.accountType === 'admin' ? [] : ['customer']), ...(Array.isArray(user.roles) ? user.roles : []), user.accountType].filter(Boolean))];
}

function publicUser(user, token, activeRole = user.accountType) {
  return {
    id: user.id,
    fullName: user.fullName,
    phone: user.phone,
    email: user.email,
    location: user.location || '',
    accountType: activeRole,
    roles: rolesFor(user),
    roleApplications: user.roleApplications || {},
    status: user.status,
    category: user.category || null,
    categoryName: user.categoryName || null,
    token
  };
}

export function registerRoleAccessRoutes(app, { requireAuth, requireAdmin, getUsers, updateUser, generateToken, broadcastEvent, recordAdminAudit, onProviderApproved }) {
  // Return the roles currently approved for this account and the status of pending requests.
  app.get('/api/auth/roles', requireAuth, async (req, res) => {
    const users = await getUsers();
    const user = users.find(item => item.id === req.user.id);
    if (!user) return res.status(404).json({ error: 'Account not found.' });
    res.json({ roles: rolesFor(user), applications: user.roleApplications || {}, activeRole: req.user.accountType });
  });

  // Issue a fresh signed session for a role that is already approved on this account.
  app.post('/api/auth/active-role', requireAuth, async (req, res) => {
    const requestedRole = String(req.body?.role || '').toLowerCase();
    if (!ROLE_TYPES.has(requestedRole)) return res.status(400).json({ error: 'Choose a valid app role.' });
    const users = await getUsers();
    const user = users.find(item => item.id === req.user.id);
    if (!user) return res.status(404).json({ error: 'Account not found.' });
    if (!rolesFor(user).includes(requestedRole)) {
      return res.status(403).json({ error: 'This role has not been approved for your account.' });
    }
    if (requestedRole === 'provider' && user.accountType !== 'provider' && user.providerStatus !== 'active') {
      return res.status(403).json({ error: 'Provider access is not active.' });
    }
    const token = generateToken({
      id: user.id, fullName: user.fullName, phone: user.phone,
      email: user.email, accountType: requestedRole,
      tokenVersion: Number(user.tokenVersion || 0)
    });
    res.json({ user: publicUser(user, token, requestedRole), token, activeRole: requestedRole });
  });

  // A signed-in Customer can request an additional Provider role without creating a duplicate account.
  app.post('/api/account/role-applications', requireAuth, async (req, res) => {
    const role = String(req.body?.role || '').toLowerCase();
    if (role !== 'provider') {
      return res.status(400).json({ error: 'Only Provider roles can be requested here.' });
    }
    const users = await getUsers();
    const current = users.find(item => item.id === req.user.id);
    if (!current) return res.status(404).json({ error: 'Account not found.' });
    if (current.accountType === 'admin' || rolesFor(current).includes(role)) {
      return res.status(409).json({ error: 'This role is already assigned to your account.' });
    }
    const existing = current.roleApplications?.[role];
    if (existing?.status === 'pending') {
      return res.status(409).json({ error: 'Your application for this role is already pending.' });
    }

    const details = req.body?.details && typeof req.body.details === 'object' ? req.body.details : {};
    const application = {
      role,
      status: 'pending',
      submittedAt: new Date().toISOString(),
      details: {}
    };

    if (role === 'provider') {
      const rawCategory = String(details.category || '');
      const proposedNewName = String(details.proposedServiceName || details.newServiceName || '').trim().slice(0, 80);
      const existingCategory = rawCategory && rawCategory !== '__new__' ? await findServiceCategory(rawCategory) : null;
      const category = rawCategory === '__new__' ? slugifyCategoryName(proposedNewName) : (existingCategory?.slug || '');
      const categoryName = rawCategory === '__new__' ? proposedNewName : (existingCategory?.name || '');
      const location = String(details.location || current.location || '').trim();
      const nicNumber = String(details.nicNumber || '').trim().toUpperCase();
      const operatingMode = String(details.operatingMode || '').trim();
      const nsnNumber = String(details.nsnNumber || '').trim();
      if (!category || category.length < 2 || !categoryName || !location || !nicNumber || !operatingMode) {
        return res.status(400).json({ error: 'Provider applications require a valid category or new service name, business/service address, NIC number and operating mode.' });
      }
      if (!/^([0-9]{9}[VX]|[0-9]{12})$/.test(nicNumber)) {
        return res.status(400).json({ error: 'Enter a valid Sri Lankan NIC number.' });
      }
      if (!['shop', 'online', 'mobile'].includes(operatingMode)) {
        return res.status(400).json({ error: 'Choose Shop-based, Online or Mobile / On-location as the operating mode.' });
      }
      if (nsnNumber && nsnNumber.length > 40) {
        return res.status(400).json({ error: 'NSN number must be 40 characters or fewer.' });
      }
      application.details = {
        category, categoryName: String(details.categoryName || categoryName).slice(0, 100),
        proposedServiceName: proposedNewName || null,
        proposedServiceDescription: String(details.proposedServiceDescription || details.newServiceDescription || '').trim().slice(0, 400) || null,
        location: location.slice(0, 300), nicNumber,
        operatingMode,
        nsnNumber: nsnNumber || null,
        baseCharge: String(details.baseCharge || '').trim().slice(0, 40) || null
      };
    }

    const updated = await updateUser(current.id, user => {
      user.roles = rolesFor(user);
      user.roleApplications = { ...(user.roleApplications || {}), [role]: application };
      if (role === 'provider') user.providerStatus = 'pending';
      return user;
    });
    broadcastEvent?.('user:role_application_created', { userId: current.id, role, application });
    res.status(201).json({ application, roles: rolesFor(updated || current) });
  });

  app.get('/api/admin/role-applications', requireAdmin, async (_req, res) => {
    const users = await getUsers();
    const applications = [];
    const seen = new Set();

    for (const user of users) {
      // 1. Direct provider registrations (pending, approved/active, or rejected)
      if (user.accountType === 'provider' && ['pending', 'active', 'rejected'].includes(user.status)) {
        const key = `${user.id}:${user.accountType}`;
        seen.add(key);
        const existingApp = user.roleApplications?.[user.accountType];
        const mappedStatus = existingApp?.status || (user.status === 'active' ? 'approved' : user.status);
        const effectiveApp = existingApp || {
          status: mappedStatus,
          requestedAt: user.createdAt || new Date().toISOString(),
          details: {
            category: user.category,
            categoryName: user.categoryName || user.category,
            location: user.location,
            nicNumber: user.nicNumber,
            nsnNumber: user.nsnNumber,
            operatingMode: user.operatingMode,
            baseCharge: user.baseCharge
          }
        };
        applications.push({
          userId: user.id,
          fullName: user.fullName,
          phone: user.phone,
          email: user.email,
          role: user.accountType,
          status: mappedStatus,
          requestedAt: effectiveApp.requestedAt || user.createdAt || new Date().toISOString(),
          application: { ...effectiveApp, status: mappedStatus }
        });
      }

      // 2. Existing users who applied for an additional role (pending, approved, or rejected)
      for (const [role, application] of Object.entries(user.roleApplications || {})) {
        const key = `${user.id}:${role}`;
        if (!seen.has(key) && ['pending', 'approved', 'rejected'].includes(application?.status)) {
          seen.add(key);
          applications.push({
            userId: user.id,
            fullName: user.fullName,
            phone: user.phone,
            email: user.email,
            role,
            status: application.status || 'pending',
            requestedAt: application.requestedAt || application.submittedAt || user.createdAt || new Date().toISOString(),
            application
          });
        }
      }
    }
    res.json({ applications });
  });

  app.patch('/api/admin/role-applications/:userId/:role', requireAdmin, async (req, res) => {
    const { userId, role } = req.params;
    const decision = String(req.body?.status || '');
    if (!['approved', 'rejected'].includes(decision) || role !== 'provider') {
      return res.status(400).json({ error: 'Invalid role application decision.' });
    }

    const reasonText = String(req.body?.reason || '').trim();
    const nowIso = new Date().toISOString();
    const updated = await updateUser(userId, user => {
      const existing = user.roleApplications?.[role] || {
        status: 'pending',
        requestedAt: user.createdAt || nowIso,
        details: {
          category: user.category,
          categoryName: user.categoryName,
          location: user.location,
          nicNumber: user.nicNumber,
          nsnNumber: user.nsnNumber,
          operatingMode: user.operatingMode,
          baseCharge: user.baseCharge
        }
      };
      const next = {
        ...existing,
        status: decision,
        reviewedAt: nowIso,
        reviewedBy: req.user.id
      };
      user.roleApplications = { ...(user.roleApplications || {}), [role]: next };
      if (decision === 'approved') {
        user.roles = [...new Set([...rolesFor(user), role])];
        user.status = 'active';
        user.kycStatus = 'verified';
        user.accountType = 'provider';
        user.providerStatus = 'active';
        if (next.details) {
          if (next.details.category) user.category = next.details.category;
          if (next.details.categoryName) user.categoryName = next.details.categoryName;
          if (next.details.location) user.location = next.details.location;
          if (next.details.nicNumber) user.nicNumber = next.details.nicNumber;
          if (next.details.nsnNumber) user.nsnNumber = next.details.nsnNumber;
          if (next.details.operatingMode) user.operatingMode = next.details.operatingMode;
          if (next.details.baseCharge) user.baseCharge = next.details.baseCharge;
        }
        const proposed = user.proposedNewService || (next.details?.proposedServiceName ? {
          id: `svc-${Date.now()}`,
          slug: user.category,
          name: next.details.proposedServiceName,
          description: next.details.proposedServiceDescription || ''
        } : null);
        if (proposed && proposed.name) {
          proposed.status = 'approved';
          proposed.approvedAt = nowIso;
          user.proposedNewService = proposed;
          user.approvedServices = Array.isArray(user.approvedServices) ? user.approvedServices : [];
          const targetSlug = slugifyCategoryName(proposed.slug || proposed.name) || user.category;
          if (!user.approvedServices.some(s => s.categorySlug === targetSlug && String(s.serviceName || '').toLowerCase() === proposed.name.toLowerCase())) {
            user.approvedServices.push({
              id: proposed.id || `svc-${Date.now()}`,
              categorySlug: targetSlug,
              categoryName: proposed.name,
              serviceName: proposed.name,
              description: proposed.description || `${proposed.name} service by ${user.fullName}`,
              baseCharge: user.baseCharge || null,
              approvedAt: nowIso
            });
          }
          if (Array.isArray(user.serviceRequests)) {
            user.serviceRequests = user.serviceRequests.map(reqItem =>
              reqItem && reqItem.status === 'pending' && String(reqItem.serviceName || '').toLowerCase() === proposed.name.toLowerCase()
                ? { ...reqItem, status: 'approved', reviewedAt: nowIso, reviewedBy: req.user.id }
                : reqItem
            );
          }
        }
      } else {
        user.providerStatus = 'rejected';
        if (user.accountType === role) {
          user.status = 'rejected';
          if (reasonText) user.rejectionReason = reasonText.slice(0, 400);
        }
      }
      return user;
    });

    if (!updated) {
      return res.status(404).json({ error: 'User not found.' });
    }

    if (decision === 'approved') {
      await onProviderApproved?.(updated, req.user.id);
    }

    await recordAdminAudit?.(req, 'role.application_reviewed', 'user', userId, { role, decision, reasonProvided: Boolean(reasonText) });
    broadcastEvent?.('user:role_application_reviewed', { userId, role, status: decision });
    broadcastEvent?.('user:status_changed', { userId, status: updated.status });
    res.json({ status: 'ok', user: publicUser(updated), application: updated.roleApplications[role] });
  });
}
