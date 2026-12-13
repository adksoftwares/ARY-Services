import assert from 'node:assert/strict';
import app, { generateToken } from '../src/server.js';
import { getUsers, initStorage } from '../src/storage.js';

console.log('🚀 [TEST] Testing Dynamic Provider Service Categories -> Admin Approval -> Customer Discovery...');

const server = app.listen(4004);
const baseUrl = 'http://localhost:4004/api';

try {
  await initStorage();
  const users = await getUsers();
  const adminUser = users.find(u => u.accountType === 'admin') || { id: 'ary-bootstrap-admin', accountType: 'admin' };
  const adminToken = generateToken(adminUser);

  const uniqueSuffix = Date.now().toString().slice(-6);
  const getShieldToken = async () => (await (await fetch(`${baseUrl}/auth/shield/challenge`)).json()).token;

  // 1. Register new provider proposing a brand-new category ("CCTV Installation")
  const regProvRes = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Lanka Security Pro',
      phone: `0771${uniqueSuffix}`,
      email: `cctv.${uniqueSuffix}@example.local`,
      password: 'CctvPass@123',
      accountType: 'provider',
      category: '__new__',
      proposedServiceName: 'CCTV Installation',
      proposedServiceDescription: 'HD security camera installation and mobile DVR setup',
      baseCharge: 'LKR 6,500',
      nsnNumber: 'NSN-CCTV-001',
      operatingMode: 'mobile',
      nicNumber: '199412345678',
      location: 'Kandy City, Kandy',
      shieldToken: await getShieldToken()
    })
  });
  const regProvData = await regProvRes.json();
  assert.equal(regProvRes.status, 200, `Provider register should return 200, got ${regProvRes.status}: ${JSON.stringify(regProvData)}`);
  assert.equal(regProvData.user.status, 'pending');
  const cctvProviderId = regProvData.user.id;

  // Before Admin approval, neither /api/service-categories nor /api/providers exposes the new service
  const preCatsRes = await fetch(`${baseUrl}/service-categories`);
  const preCatsData = await preCatsRes.json();
  assert.equal(preCatsRes.status, 200);
  assert(!preCatsData.items.some(c => c.slug === 'cctv-installation'), 'Unapproved proposed category must NOT appear in Customer categories');

  const preProvRes = await fetch(`${baseUrl}/providers?category=cctv-installation`);
  const preProvData = await preProvRes.json();
  assert.equal(preProvData.providers.length, 0, 'Unapproved provider must NOT appear in Customer provider listing');
  console.log('✓ Pending provider proposed new category hidden from Customer App before Admin approval');

  // Admin review queue should show the proposed service details
  const pendingAdminUsersRes = await fetch(`${baseUrl}/admin/users`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  const pendingAdminUsersData = await pendingAdminUsersRes.json();
  const pendingCctvAccount = pendingAdminUsersData.users.find(u => u.id === cctvProviderId);
  assert(pendingCctvAccount, 'Pending provider should appear in Admin queue');
  assert.equal(
    pendingCctvAccount.roleApplications?.provider?.details?.proposedServiceName,
    'CCTV Installation',
    'Admin queue must surface proposedServiceName on pending provider card'
  );

  // 2. Admin approves the Provider -> category activates automatically in Customer App
  const approveRes = await fetch(`${baseUrl}/admin/users/${cctvProviderId}/status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`
    },
    body: JSON.stringify({ status: 'active' })
  });
  assert.equal(approveRes.status, 200, 'Admin approval should succeed');

  const postCatsRes = await fetch(`${baseUrl}/service-categories`);
  const postCatsData = await postCatsRes.json();
  const cctvCat = postCatsData.items.find(c => c.slug === 'cctv-installation');
  assert(cctvCat, 'Approved custom category must appear in GET /api/service-categories');
  assert.equal(cctvCat.name, 'CCTV Installation');
  assert.equal(cctvCat.providerCount, 1);

  const postProvRes = await fetch(`${baseUrl}/providers?category=cctv-installation`);
  const postProvData = await postProvRes.json();
  assert(postProvData.providers.some(p => p.id === cctvProviderId), 'Customer filtering by new category must return approved provider');
  console.log('✓ Admin approval activated custom category & listed provider in Customer catalog');

  // 3. Existing provider proposes another custom category via POST /api/providers/services
  const cctvProviderToken = generateToken({ id: cctvProviderId, accountType: 'provider' });
  const reqExtraRes = await fetch(`${baseUrl}/providers/services`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cctvProviderToken}`
    },
    body: JSON.stringify({
      categorySlug: '__new__',
      newCategoryName: 'Pest Control',
      serviceName: 'Safe Home Termite Spray',
      description: 'Complete eco-friendly residential pest and termite protection treatment',
      baseCharge: 4500
    })
  });
  const reqExtraData = await reqExtraRes.json();
  assert.equal(reqExtraRes.status, 201, `Extra service request should succeed, got ${reqExtraRes.status}: ${JSON.stringify(reqExtraData)}`);

  // Hidden until Admin approves request
  const midCatsData = await (await fetch(`${baseUrl}/service-categories`)).json();
  assert(!midCatsData.items.some(c => c.slug === 'pest-control'), 'Pending additional service category must stay hidden until Admin approval');

  const approveExtraRes = await fetch(`${baseUrl}/admin/provider-service-requests/${cctvProviderId}/${reqExtraData.request.id}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`
    },
    body: JSON.stringify({ status: 'approved' })
  });
  assert.equal(approveExtraRes.status, 200, 'Admin approval of extra service request must succeed');

  const postExtraCatsData = await (await fetch(`${baseUrl}/service-categories`)).json();
  const pestCat = postExtraCatsData.items.find(c => c.slug === 'pest-control');
  assert(pestCat && pestCat.providerCount === 1, 'Pest Control category must appear with providerCount 1 after Admin approval');
  const pestProvData = await (await fetch(`${baseUrl}/providers?category=pest-control`)).json();
  assert(pestProvData.providers.some(p => p.id === cctvProviderId), 'Provider with approved custom service must match ?category=pest-control');
  console.log('✓ Additional custom service proposal -> Admin approval -> Customer listing verified');

  // 4. Customer->Provider role application proposing a new category ("Solar Panel Cleaning")
  const roleCustRes = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Solar Applicant Customer',
      phone: `0772${uniqueSuffix}`,
      email: `solar.${uniqueSuffix}@example.local`,
      password: 'SolarPass@123',
      accountType: 'customer',
      location: 'Galle Fort, Galle',
      shieldToken: await getShieldToken()
    })
  });
  const roleCustData = await roleCustRes.json();
  assert.equal(roleCustRes.status, 200);
  const custToken = roleCustData.token;
  const roleCustId = roleCustData.user.id;

  const applyRoleRes = await fetch(`${baseUrl}/account/role-applications`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${custToken}`
    },
    body: JSON.stringify({
      role: 'provider',
      details: {
        category: '__new__',
        proposedServiceName: 'Solar Panel Cleaning',
        operatingMode: 'mobile',
        nicNumber: '199612345678',
        baseCharge: 'LKR 3,500',
        location: 'Galle Fort, Galle'
      }
    })
  });
  assert.equal(applyRoleRes.status, 201, 'Customer role application for custom provider category should succeed');

  const approveRoleRes = await fetch(`${baseUrl}/admin/role-applications/${roleCustId}/provider`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`
    },
    body: JSON.stringify({ status: 'approved' })
  });
  assert.equal(approveRoleRes.status, 200, 'Admin approval of provider role application should succeed');

  const finalCatsData = await (await fetch(`${baseUrl}/service-categories`)).json();
  assert(finalCatsData.items.some(c => c.slug === 'solar-panel-cleaning' && c.name === 'Solar Panel Cleaning'), 'Solar Panel Cleaning must activate on role approval');
  const solarProvData = await (await fetch(`${baseUrl}/providers?category=solar-panel-cleaning`)).json();
  assert(solarProvData.providers.some(p => p.id === roleCustId), 'Role-approved custom category provider must appear in Customer search');
  console.log('✓ Customer->Provider role application with custom category verified');

  // 5. Customer creates a cash booking under the newly activated dynamic category
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const bookingRes = await fetch(`${baseUrl}/bookings`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${custToken}`
    },
    body: JSON.stringify({
      providerId: cctvProviderId,
      categorySlug: 'cctv-installation',
      serviceAddress: 'No 12, Peradeniya Road, Kandy',
      bookingDate: tomorrow,
      bookingTime: 'Morning (9 AM - 12 PM)',
      problemDescription: 'Need 4-camera outdoor CCTV setup for home gate and backyard.',
      paymentMethod: 'cash'
    })
  });
  const bookingData = await bookingRes.json();
  assert.equal(bookingRes.status, 200, `Booking under new dynamic category should succeed, got ${bookingRes.status}: ${JSON.stringify(bookingData)}`);
  assert.equal(bookingData.booking.categorySlug, 'cctv-installation');
  assert.equal(bookingData.booking.categoryName, 'CCTV Installation');
  console.log('✓ Customer cash booking on dynamically created category verified');

  console.log('\n🎉 ALL DYNAMIC SERVICE CATEGORY FLOWS PASSED END-TO-END!');
} finally {
  server.close();
}
