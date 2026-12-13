import assert from 'node:assert/strict';
import app, { generateToken } from '../src/server.js';
import { addUser, getUsers, initStorage } from '../src/storage.js';

console.log('🚀 [TEST] Testing Commission Policy & 6-Digit Customer Order PIN Flow Across Revenue Channels...');

const server = app.listen(4004);
const baseUrl = 'http://localhost:4004/api';

try {
  await initStorage();
  const existingUsers = await getUsers();
  const adminUser = existingUsers.find(u => u.accountType === 'admin') || {
    id: 'ary-bootstrap-admin',
    fullName: 'Bootstrap Admin',
    accountType: 'admin',
    roles: ['admin'],
    status: 'active'
  };
  const suffix = Date.now();

  const customerUser = {
    id: `cust-comm-${suffix}`,
    fullName: 'Commission Test Customer',
    phone: `0771${String(suffix).slice(-6)}`,
    accountType: 'customer',
    roles: ['customer'],
    status: 'active'
  };
  const serviceProviderUser = {
    id: `prov-comm-${suffix}`,
    fullName: 'Commission Electrical Partner',
    phone: `0772${String(suffix).slice(-6)}`,
    accountType: 'provider',
    roles: ['provider'],
    category: 'electrical-repair',
    categoryName: 'Electrical Repair',
    baseCharge: 'LKR 2,500',
    district: 'Batticaloa',
    city: 'Arayampathy',
    address: 'No 12, Main Street, Arayampathy',
    status: 'active'
  };
  await addUser(customerUser);
  await addUser(serviceProviderUser);

  const adminToken = generateToken(adminUser);
  const customerToken = generateToken(customerUser);
  const serviceProviderToken = generateToken(serviceProviderUser);

  // Baseline dashboard / cash-payments before our test transactions
  const beforeCashRes = await fetch(`${baseUrl}/admin/cash-payments`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(beforeCashRes.ok, true, 'Initial /api/admin/cash-payments should succeed');
  const beforeCash = await beforeCashRes.json();

  const beforeExecRes = await fetch(`${baseUrl}/admin/executive-dashboard`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(beforeExecRes.ok, true, 'Initial /api/admin/executive-dashboard should succeed');
  const beforeExec = await beforeExecRes.json();

  // 1. Service Booking (LKR 2,500 -> 10% = LKR 250, 90% = LKR 2,250)
  const localToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(new Date());
  const createBookingRes = await fetch(`${baseUrl}/bookings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customerToken}` },
    body: JSON.stringify({
      providerId: serviceProviderUser.id,
      categorySlug: 'electrical-repair',
      serviceAddress: 'TS Road, Arayampathy',
      bookingDate: localToday,
      bookingTime: 'Morning (9 AM - 12 PM)',
      problemDescription: 'Inspect main breaker switch and replace faulty socket',
      paymentMethod: 'cash'
    })
  });
  assert.equal(createBookingRes.ok, true, 'Service booking creation should succeed');
  const bookingCreated = await createBookingRes.json();
  const bookingId = bookingCreated.booking.id;
  assert.equal(bookingCreated.booking.baseAmount, 2500);
  assert.equal(bookingCreated.booking.commissionRate, 8);
  assert.equal(bookingCreated.booking.platformFee, 200);
  assert.equal(bookingCreated.booking.providerPayout, 2300);

  for (const nextStatus of ['accepted', 'in_progress', 'completed']) {
    const statusRes = await fetch(`${baseUrl}/bookings/${bookingId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${serviceProviderToken}` },
      body: JSON.stringify({ status: nextStatus })
    });
    assert.equal(statusRes.ok, true, `Booking transition to ${nextStatus} should succeed`);
  }

  const bookingCashRes = await fetch(`${baseUrl}/bookings/${bookingId}/cash-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${serviceProviderToken}` },
    body: JSON.stringify({ amount: 2500 })
  });
  assert.equal(bookingCashRes.ok, true, 'Recording service booking cash payment should succeed');
  const bookingPaid = await bookingCashRes.json();
  assert.equal(bookingPaid.booking.platformFee, 200, 'Booking Home Services launch 8% fee must be LKR 200');
  assert.equal(bookingPaid.booking.providerPayout, 2300, 'Booking provider net 92% share must be LKR 2,300');

  // 2. Grocery Order (LKR 1,080 x 2 = LKR 2,160 -> 10% = LKR 216, 90% = LKR 1,944)
  const groceryShop = {
    id: `prov-grocery-${suffix}`,
    fullName: 'Commission Pickup Mart',
    phone: `0774${String(suffix).slice(-6)}`,
    accountType: 'provider',
    roles: ['provider'],
    category: 'grocery-products',
    categoryName: 'Grocery Products / Mini Mart',
    status: 'active'
  };
  await addUser(groceryShop);
  const groceryShopToken = generateToken(groceryShop);

  const createProdRes = await fetch(`${baseUrl}/grocery/products`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${groceryShopToken}` },
    body: JSON.stringify({
      name: 'Commission Test Rice 5kg',
      category: 'Grains & Staples',
      brand: 'ARY Harvest',
      unitGroup: 'count',
      unit: 'pack',
      packSize: 1,
      price: 1080,
      stock: 20,
      sku: `COM-RICE-${suffix}`
    })
  });
  assert.equal(createProdRes.status, 201, 'Grocery shop product creation should succeed');
  const { product: groceryProduct } = await createProdRes.json();

  const createGroceryRes = await fetch(`${baseUrl}/grocery/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customerToken}` },
    body: JSON.stringify({
      customerPhone: customerUser.phone,
      deliveryAddress: 'Customer Pickup Counter, Arayampathy',
      items: [{ productId: groceryProduct.id, quantity: 2 }]
    })
  });
  assert.equal(createGroceryRes.status, 201, 'Grocery order creation should succeed');
  const groceryCreated = await createGroceryRes.json();
  const groceryOrder = groceryCreated.order;
  assert.equal(groceryOrder.deliveryFee, 0, 'Grocery order must not charge a rider deliveryFee');
  assert.equal(groceryOrder.total, 2160);
  assert.match(String(groceryOrder.deliveryPin || ''), /^\d{6}$/, 'Customer must receive a 6-digit Order PIN');
  assert.equal(groceryOrder.platformFeeRate, 0.05);
  assert.equal(groceryOrder.commissionRate, 5);
  assert.equal(groceryOrder.platformFee, 108, 'Grocery order must store 5% launch platformFee = LKR 108');
  assert.equal(groceryOrder.providerPayout, 2052, 'Grocery order must store 95% providerPayout = LKR 2,052');

  for (const nextStatus of ['accepted', 'preparing', 'ready_for_pickup']) {
    const orderStatusRes = await fetch(`${baseUrl}/grocery/orders/${groceryOrder.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${groceryShopToken}` },
      body: JSON.stringify({ status: nextStatus })
    });
    assert.equal(orderStatusRes.ok, true, `Grocery order status -> ${nextStatus} should succeed`);
  }

  // Wrong PIN must be rejected with 400
  const wrongPin = groceryOrder.deliveryPin === '000000' ? '111111' : '000000';
  const badPinRes = await fetch(`${baseUrl}/grocery/orders/${groceryOrder.id}/cash-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${groceryShopToken}` },
    body: JSON.stringify({ amount: 2160, pin: wrongPin })
  });
  assert.equal(badPinRes.status, 400, 'Wrong 6-digit Customer Order PIN must fail with 400');

  const groceryCashRes = await fetch(`${baseUrl}/grocery/orders/${groceryOrder.id}/cash-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${groceryShopToken}` },
    body: JSON.stringify({ amount: 2160, pin: groceryOrder.deliveryPin })
  });
  assert.equal(groceryCashRes.ok, true, 'Grocery shop cash payment recording with valid Customer Order PIN should succeed');
  const groceryPaid = await groceryCashRes.json();
  assert.equal(groceryPaid.order.status, 'delivered');
  assert.equal(groceryPaid.order.paymentStatus, 'cash_collected');
  assert.equal(groceryPaid.order.platformFeeRate, 0.05);
  assert.equal(groceryPaid.order.platformFee, 108);
  assert.equal(groceryPaid.order.providerPayout, 2052);
  assert.equal(groceryPaid.order.platformFeeDue, 108);
  assert.equal(groceryPaid.order.providerNetCash, 2052);

  // 3. Verify Admin Cash Payments & Executive Dashboard include exact delta across Home Service + Grocery channels
  const afterCashRes = await fetch(`${baseUrl}/admin/cash-payments`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(afterCashRes.ok, true, 'Final /api/admin/cash-payments should succeed');
  const afterCash = await afterCashRes.json();

  const addedGross = 2500 + 2160;
  const addedFee = 200 + 108;
  const addedNet = 2300 + 2052;

  assert.equal(afterCash.commissionRatePercent, 10);
  assert.equal(afterCash.summary.commissionRatePercent, 10);
  assert.equal(
    Number((afterCash.summary.totalCollected - beforeCash.summary.totalCollected).toFixed(2)),
    addedGross,
    'Cash summary totalCollected must include service + grocery gross total'
  );
  assert.equal(
    Number((afterCash.summary.superAdminCommissionCollected - beforeCash.summary.superAdminCommissionCollected).toFixed(2)),
    addedFee,
    'Cash summary superAdminCommissionCollected must equal commission sum across both channels'
  );
  assert.equal(
    Number((afterCash.summary.partnerNetCollected - beforeCash.summary.partnerNetCollected).toFixed(2)),
    addedNet,
    'Cash summary partnerNetCollected must equal partner net sum across both channels'
  );

  const afterExecRes = await fetch(`${baseUrl}/admin/executive-dashboard`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(afterExecRes.ok, true, 'Final /api/admin/executive-dashboard should succeed');
  const afterExec = await afterExecRes.json();
  assert.equal(
    Number((afterExec.executive.financials.totalVolume - beforeExec.executive.financials.totalVolume).toFixed(2)),
    addedGross,
    'Executive dashboard totalVolume must include both channels'
  );
  assert.equal(
    Number((afterExec.executive.financials.platformFees - beforeExec.executive.financials.platformFees).toFixed(2)),
    addedFee,
    'Executive dashboard platformFees must equal exact Super Admin share across both channels'
  );
  assert.equal(
    Number((afterExec.executive.financials.totalSettled - beforeExec.executive.financials.totalSettled).toFixed(2)),
    addedNet,
    'Executive dashboard totalSettled must equal exact partner net share'
  );

  console.log('✓ Category launch commission and 6-digit Order PIN verified across Home Service (200/2500) and Grocery (108/2160)');
} finally {
  server.close();
}
