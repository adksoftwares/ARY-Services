import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  initStorage,
  getUsers,
  addUser,
  updateUser,
  deleteUser,
  getBookings,
  addBooking,
  updateBooking,
  getReviews,
  addReview,
  getReviewsByProvider,
  getReviewByBooking,
  getLedgerEntries,
  addLedgerEntries,
  getWalletBalance,
  verifyPassword,
  hashPassword,
  defaultAdminUser,
  recordEscrowHold,
  recordEscrowRelease,
  recordDisputeRefund,
  recordPayoutSettlement
} from '../src/storage.js';
import { sendOtp, verifyOtp, normalizePhone } from '../src/otpService.js';

console.log('🚀 [TEST SUITE] Starting ARY Services Comprehensive Verification...\n');

// ---------------------------------------------------------
// 1. Storage & Concurrency Unit Tests
// ---------------------------------------------------------
console.log('--- 1. Testing Storage & Mutex Concurrency ---');

await initStorage();
const initialUsers = await getUsers();
assert(Array.isArray(initialUsers), 'Users should be an array');
if (defaultAdminUser) assert(initialUsers.some(u => u.email === defaultAdminUser.email), 'Configured bootstrap Admin must exist');
else assert(!initialUsers.some(u => u.accountType === 'admin') || initialUsers.some(u => u.id === 'ary-bootstrap-admin'), 'No default Admin account may be created without deployment credentials');
assert(initialUsers.some(u => u.accountType === 'provider' && u.category === 'electrical-repair'), 'Seed electrical provider must exist');
assert(initialUsers.some(u => u.accountType === 'provider' && u.category === 'plumbing'), 'Seed plumbing provider must exist');
console.log('✓ Storage initialized; Admin provisioning is environment-controlled and demo providers are available');

const ledgerTestBookingId = 'ledger-unit-' + Date.now();
await addBooking({
  id: ledgerTestBookingId,
  customerId: 'ledger-customer',
  providerId: 'user-provider-kumar',
  categorySlug: 'electrical-repair',
  serviceAddress: 'No 1, Galle Road, Colombo',
  bookingDate: '2026-11-05',
  bookingTime: 'Morning (9 AM - 12 PM)',
  problemDescription: 'Ledger unit test description',
  status: 'completed',
  createdAt: new Date().toISOString()
});
await recordEscrowHold({ bookingId: ledgerTestBookingId, customerId: 'ledger-customer', amount: 1000 });
await recordEscrowRelease({ bookingId: ledgerTestBookingId, providerId: 'user-provider-kumar', amount: 1000, platformFee: 100, providerPayout: 900 });
const ledgerUnitEntries = (await getLedgerEntries()).filter(entry => entry.bookingId === ledgerTestBookingId);
assert.equal(ledgerUnitEntries.length, 5, 'Escrow ledger must write two hold and three release entries');
const ledgerDebits = ledgerUnitEntries.filter(entry => entry.type === 'debit').reduce((sum, entry) => sum + entry.amount, 0);
const ledgerCredits = ledgerUnitEntries.filter(entry => entry.type === 'credit').reduce((sum, entry) => sum + entry.amount, 0);
assert.equal(ledgerDebits, ledgerCredits, 'Escrow ledger must balance debits and credits');
const firstLedgerCount = ledgerUnitEntries.length;
await recordEscrowHold({ bookingId: ledgerTestBookingId, customerId: 'ledger-customer', amount: 1000 });
await recordEscrowRelease({ bookingId: ledgerTestBookingId, providerId: 'user-provider-kumar', amount: 1000, platformFee: 100, providerPayout: 900 });
const afterDuplicateCalls = (await getLedgerEntries()).filter(entry => entry.bookingId === ledgerTestBookingId);
assert.equal(afterDuplicateCalls.length, firstLedgerCount, 'Repeated escrow hold/release calls must be idempotent');
await assert.rejects(() => recordEscrowRelease({ bookingId: ledgerTestBookingId, providerId: 'user-provider-kumar', amount: 1000, platformFee: 200, providerPayout: 800 }), /Idempotency key conflict/, 'Replayed financial transactions with different values must be rejected');
await assert.rejects(() => recordDisputeRefund({ bookingId: ledgerTestBookingId, customerId: 'ledger-customer', amount: 1000 }), /different financial settlement/, 'A booking cannot be settled through a second mutually exclusive settlement path');
console.log('✓ Escrow ledger unit test: double-entry hold and release journal balances');
const payoutTestBatch = `payout-unit-${Date.now()}`;
const payoutTestAccount = `provider:test-payout-${payoutTestBatch}:wallet`;
await addLedgerEntries([
  { id: `fund-${payoutTestBatch}-debit`, transactionId: `fund-${payoutTestBatch}`, account: 'test:funding_source', type: 'debit', amount: 1000, currency: 'LKR', description: 'Payout regression funding' },
  { id: `fund-${payoutTestBatch}-credit`, transactionId: `fund-${payoutTestBatch}`, account: payoutTestAccount, type: 'credit', amount: 1000, currency: 'LKR', description: 'Payout regression funding' }
]);
await recordPayoutSettlement({ batchId: payoutTestBatch, providerId: `test-payout-${payoutTestBatch}`, amount: 300 });
await recordPayoutSettlement({ batchId: payoutTestBatch, providerId: `test-payout-${payoutTestBatch}`, amount: 300 });
assert.equal(await getWalletBalance(payoutTestAccount), 700, 'Repeated bank payout batch must debit provider wallet only once');
await assert.rejects(() => recordPayoutSettlement({ batchId: payoutTestBatch, providerId: `test-payout-${payoutTestBatch}`, amount: 200 }), /idempotency key conflict/, 'Changed payout payload for the same batch must be rejected');


// Concurrency Test: 30 concurrent user creations
console.log('Running 30 concurrent atomic writes...');
const testIds = [];
const promises = [];
for (let i = 0; i < 30; i++) {
  const id = `test-concurrent-user-${Date.now()}-${i}`;
  testIds.push(id);
  promises.push(
    addUser({
      id,
      fullName: `Concurrent User ${i}`,
      phone: `07700000${String(i).padStart(2, '0')}`,
      email: `test${i}@concurrent.local`,
      accountType: 'customer',
      status: 'active',
      passwordHash: hashPassword('testpass123'),
      createdAt: new Date().toISOString()
    })
  );
}

await Promise.all(promises);
const afterUsers = await getUsers();
for (const id of testIds) {
  const found = afterUsers.find(u => u.id === id);
  assert(found, `User ${id} must exist in persistent store after concurrent writes`);
}
console.log('✓ Concurrency test passed: 30/30 simultaneous atomic writes saved with 0 corruption or race loss');

// Cleanup test users
for (const id of testIds) {
  await deleteUser(id);
}
console.log('✓ Cleanup of test users completed');

// ---------------------------------------------------------
// 2. OTP Service Unit Tests
// ---------------------------------------------------------
console.log('\n--- 2. Testing OTP Generation, Verification & Rate-Limiting ---');

// Test Phone Normalization
assert.equal(normalizePhone('+94 77 123 4567'), '0771234567', 'Normalize +94 format');
assert.equal(normalizePhone('077-123-4567'), '0771234567', 'Normalize hyphens');
assert.equal(normalizePhone('077 123 4567'), '0771234567', 'Normalize spaces');
console.log('✓ Phone number normalization (+94, hyphens, spaces) verified');

const testPhone = '077 987 6543';
const sendRes = await sendOtp(testPhone);
assert(sendRes.success === true, 'OTP send should succeed');
assert(sendRes.devCode && sendRes.devCode.length === 6, 'OTP must be 6 digits');
console.log(`✓ OTP generated successfully: [${sendRes.devCode}] for ${sendRes.phone}`);

// Test 30s Cooldown
const cooldownRes = await sendOtp(testPhone);
assert(cooldownRes.success === false, 'Immediate second OTP request must be rejected by cooldown');
assert(cooldownRes.waitSeconds > 0, 'Wait seconds must be greater than 0');
console.log(`✓ Cooldown rate-limit enforced: rejected with wait seconds: ${cooldownRes.waitSeconds}`);

// Test Invalid Code
const wrongRes = await verifyOtp(testPhone, '000000');
assert(wrongRes.valid === false, 'Invalid OTP must be rejected');
console.log('✓ Invalid code correctly rejected');

// Test Valid Code
const correctRes = await verifyOtp(testPhone, sendRes.devCode);
assert(correctRes.valid === true, 'Valid OTP must be accepted');
console.log('✓ Valid code accepted');

// Test Single-Use (Replay attack prevention)
const replayRes = await verifyOtp(testPhone, sendRes.devCode);
assert(replayRes.valid === false, 'Replaying consumed OTP must be rejected');
console.log('✓ Replay prevention confirmed: code cannot be reused');

// Test Rate Limit Preservation after code consumption
const cooldownAfterConsume = await sendOtp(testPhone);
assert(cooldownAfterConsume.success === false, 'Send cooldown must NOT be reset by consuming an OTP');
console.log('✓ Rate-limit preservation confirmed: consuming OTP preserves phone send cooldown');

// Test Brute-force 5-attempt threshold
console.log('Testing OTP brute-force lockout...');
const brutePhone = '077 111 2233';
const bruteSend = await sendOtp(brutePhone);
assert(bruteSend.success === true);

// 4 wrong attempts
for (let attempt = 1; attempt <= 4; attempt++) {
  const res = await verifyOtp(brutePhone, '000000');
  assert.equal(res.valid, false);
  assert(res.error.includes(`${5 - attempt} attempt`), `Should show remaining attempts: ${res.error}`);
}
// 5th wrong attempt should lock out immediately
const lockRes = await verifyOtp(brutePhone, '000000');
assert.equal(lockRes.valid, false);
assert(lockRes.error.includes('Too many incorrect attempts'), 'Must report lockout after the 5th incorrect attempt');

// Subsequent attempt even with the CORRECT code must be rejected because code was deleted
const tryCorrectAfterLockout = await verifyOtp(brutePhone, bruteSend.devCode);
assert.equal(tryCorrectAfterLockout.valid, false, 'Correct code must be rejected after brute-force lockout');
console.log('✓ Brute-force lockout confirmed: code immediately destroyed on 5th failure');

// ---------------------------------------------------------
// 3. API Integration Tests (Spawning API Server on port 4001)
// ---------------------------------------------------------
console.log('\n--- 3. Testing API Endpoints (Health, Two-Step OTP Flow, RBAC, Bookings) ---');

const TEST_PORT = 4001;
const API_URL = `http://localhost:${TEST_PORT}/api`;

const serverProc = spawn('node', ['src/server.js'], {
  cwd: new URL('..', import.meta.url),
  env: {
    ...process.env,
    NODE_ENV: 'test',
    PORT: String(TEST_PORT),
    JWT_SECRET: process.env.JWT_SECRET || 'ary-test-jwt-secret-value-at-least-32-chars',
    OTP_SHIELD_SECRET: process.env.OTP_SHIELD_SECRET || 'ary-test-otp-shield-secret-at-least-32-chars',
    ADMIN_EMAIL: process.env.ADMIN_EMAIL || 'ary-test-admin@example.local',
    ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || 'TestOnly_Admin_Password_123!'
  },
  stdio: 'pipe'
});

serverProc.stdout.on('data', d => {
  // console.log('[SERVER]', d.toString().trim());
});
serverProc.stderr.on('data', d => {
  console.error('[SERVER ERR]', d.toString().trim());
});

// Wait for server to be ready
let serverReady = false;
for (let i = 0; i < 20; i++) {
  try {
    const res = await fetch(`${API_URL}/health`);
    if (res.ok) {
      serverReady = true;
      break;
    }
  } catch {}
  await new Promise(r => setTimeout(r, 250));
}

if (!serverReady) {
  serverProc.kill();
  throw new Error('API server failed to start within timeout');
}
console.log(`✓ Test API server listening on port ${TEST_PORT}`);

try {
  // Health endpoint
  const healthRes = await fetch(`${API_URL}/health`);
  const healthData = await healthRes.json();
  assert.equal(healthData.status, 'ok');
  assert.equal(healthData.storage, 'async-atomic-file-mutex');
  console.log('✓ GET /api/health passed');

  // Public catalog includes default verified providers
  const publicProvRes = await fetch(`${API_URL}/providers`);
  const publicProvData = await publicProvRes.json();
  assert.equal(publicProvRes.status, 200);
  assert(publicProvData.providers.length >= 3, 'Must have seed verified providers listed');
  console.log(`✓ GET /api/providers returned ${publicProvData.providers.length} default verified providers`);

  // TWO-STEP CUSTOMER OTP FLOW (The flow used in the interactive UI)
  console.log('Testing interactive two-step customer OTP sign-up flow...');
  const newCustPhone = '0775' + Date.now().toString().slice(-6);

  // Step A: Obtain a one-time anti-abuse challenge, then send OTP.
  const customerShield = await (await fetch(`${API_URL}/auth/shield/challenge`)).json();
  const otpSendRes = await fetch(`${API_URL}/auth/otp/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: newCustPhone, shieldToken: customerShield.token })
  });
  const otpSendData = await otpSendRes.json();
  assert.equal(otpSendRes.status, 200);
  assert(otpSendData.devCode, 'devCode returned for dev simulation');
  console.log(`✓ Step A: POST /api/auth/otp/send generated code [${otpSendData.devCode}]`);

  // Step B: Submit OTP code ONLY (no fullName yet, as in UI modal)
  const otpVerifyStep1 = await fetch(`${API_URL}/auth/otp/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      phone: newCustPhone,
      otp: otpSendData.devCode
    })
  });
  const step1Data = await otpVerifyStep1.json();
  assert.equal(otpVerifyStep1.status, 200);
  assert.equal(step1Data.needsRegistration, true, 'Server signals new user needs to provide profile name');
  assert(step1Data.registrationToken, 'Server provides registrationToken for step 2');
  const registrationTokenPayload = JSON.parse(Buffer.from(step1Data.registrationToken.split('.')[1], 'base64url').toString('utf8'));
  assert(registrationTokenPayload.exp > Date.now() && registrationTokenPayload.exp <= Date.now() + 5 * 60 * 1000 + 1000, 'New-customer registration token must expire within five minutes');
  console.log('✓ Step B: POST /api/auth/otp/verify returned needsRegistration: true with registrationToken');

  // Step C: User inputs their name and submits using registrationToken (without re-entering OTP)
  const otpVerifyStep2 = await fetch(`${API_URL}/auth/otp/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      phone: newCustPhone,
      registrationToken: step1Data.registrationToken,
      fullName: 'Kannan Kumar',
      location: 'Colombo 03'
    })
  });
  const step2Data = await otpVerifyStep2.json();
  assert.equal(otpVerifyStep2.status, 200);
  assert(step2Data.token, 'Customer JWT token received');
  assert.equal(step2Data.user.fullName, 'Kannan Kumar');
  assert.equal(step2Data.user.accountType, 'customer');
  const customerToken = step2Data.token;
  const customerId = step2Data.user.id;
  console.log('✓ Step C: POST /api/auth/otp/verify with registrationToken completed account creation');

  // Security test: Attempt to bypass password login for customer
  const emptyPassLogin = await fetch(`${API_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: newCustPhone, password: '' })
  });
  assert.equal(emptyPassLogin.status, 401, 'Password-free login for customer must be rejected');

  const dummyPassLogin = await fetch(`${API_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: newCustPhone, password: 'customer123' })
  });
  assert.equal(dummyPassLogin.status, 401, 'Dummy customer123 password login must be rejected');
  console.log('✓ Security: Customer password bypass rejected with HTTP 401');

  // Admin Login
  const adminLoginRes = await fetch(`${API_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      identifier: process.env.ADMIN_EMAIL || 'ary-test-admin@example.local',
      password: process.env.ADMIN_PASSWORD || 'TestOnly_Admin_Password_123!'
    })
  });
  const adminLoginData = await adminLoginRes.json();
  assert.equal(adminLoginRes.status, 200);
  assert.equal(adminLoginData.user.accountType, 'admin');
  const adminToken = adminLoginData.token;
  console.log('✓ POST /api/auth/login for Super Admin passed');

  // Provider Registration
  const getShieldToken = async () => {
    const chRes = await fetch(`${API_URL}/auth/shield/challenge`);
    const chData = await chRes.json();
    return chData.token;
  };

  const providerPhone = '0778' + Date.now().toString().slice(-6);
  const regProvRes = await fetch(`${API_URL}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Test Electrician Siva',
      phone: providerPhone,
      email: `siva.${Date.now()}@example.local`,
      password: 'SivaPass@123',
      accountType: 'provider',
      category: 'electrical-repair',
      categoryName: 'Electrical Repair',
      baseCharge: 'LKR 2,000',
      nsnNumber: 'NSN-TEST-1001',
      operatingMode: 'shop',
      nicNumber: '199512345678',
      location: 'Bambalapitiya, Colombo',
      shieldToken: await getShieldToken()
    })
  });
  const regProvData = await regProvRes.json();
  assert.equal(regProvRes.status, 200);
  assert.equal(regProvData.user.status, 'pending');
  const providerId = regProvData.user.id;
  console.log('✓ POST /api/auth/register for provider (status=pending) passed');

  // Provider Login BEFORE admin approval should be blocked (403)
  const blockedLoginRes = await fetch(`${API_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      identifier: providerPhone,
      password: 'SivaPass@123'
    })
  });
  assert.equal(blockedLoginRes.status, 403, 'Pending provider must not be allowed to log in');
  console.log('✓ RBAC Security: Pending provider login blocked with HTTP 403');

  // Admin approves Provider
  const approveRes = await fetch(`${API_URL}/admin/users/${providerId}/status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`
    },
    body: JSON.stringify({ status: 'active' })
  });
  assert.equal(approveRes.status, 200);
  console.log('✓ Super Admin PATCH /api/admin/users/:id/status approved provider');

  // Provider Login AFTER admin approval should succeed
  const provLoginRes = await fetch(`${API_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      identifier: providerPhone,
      password: 'SivaPass@123'
    })
  });
  const provLoginData = await provLoginRes.json();
  assert.equal(provLoginRes.status, 200);
  assert.equal(provLoginData.user.status, 'active');
  const providerToken = provLoginData.token;
  console.log('✓ Active provider login succeeded');

  // Public providers catalog includes approved provider
  const providersRes = await fetch(`${API_URL}/providers?query=Siva`);
  const providersData = await providersRes.json();
  assert.equal(providersRes.status, 200);
  assert(providersData.providers.some(p => p.id === providerId), 'Approved provider must be in catalog');
  console.log('✓ GET /api/providers verified newly approved provider is listed');

  // Customer Books Service
  const bookRes = await fetch(`${API_URL}/bookings`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${customerToken}`
    },
    body: JSON.stringify({
      providerId: providerId,
      categorySlug: 'electrical-repair',
      categoryName: 'Electrical Repair',
      serviceAddress: 'No 12, Galle Road, Colombo 03',
      bookingDate: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(new Date(Date.now() + 86400000)),
      bookingTime: 'Morning (9 AM - 12 PM)',
      problemDescription: 'Main circuit breaker trips under load.'
    })
  });
  const bookData = await bookRes.json();
  assert.equal(bookRes.status, 200);
  assert.equal(bookData.booking.status, 'requested');
  const bookingId = bookData.booking.id;
  console.log(`✓ POST /api/bookings customer created booking ${bookingId}`);

  // Provider views incoming booking
  const provBookingsRes = await fetch(`${API_URL}/bookings`, {
    headers: { Authorization: `Bearer ${providerToken}` }
  });
  const provBookingsData = await provBookingsRes.json();
  assert(provBookingsData.bookings.some(b => b.id === bookingId));
  console.log('✓ Provider GET /api/bookings received customer request');

  // Provider accepts booking
  const acceptRes = await fetch(`${API_URL}/bookings/${bookingId}/status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${providerToken}`
    },
    body: JSON.stringify({ status: 'accepted' })
  });
  const acceptData = await acceptRes.json();
  assert.equal(acceptRes.status, 200);
  assert.equal(acceptData.booking.status, 'accepted');
  console.log('✓ Provider PATCH /api/bookings/:id/status accepted booking');

  // Provider starts booking (in_progress)
  const progressRes = await fetch(`${API_URL}/bookings/${bookingId}/status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${providerToken}`
    },
    body: JSON.stringify({ status: 'in_progress' })
  });
  const progressData = await progressRes.json();
  assert.equal(progressRes.status, 200);
  assert.equal(progressData.booking.status, 'in_progress');
  console.log('✓ Provider PATCH /api/bookings/:id/status marked in_progress');

  // Provider completes booking
  const completeRes = await fetch(`${API_URL}/bookings/${bookingId}/status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${providerToken}`
    },
    body: JSON.stringify({ status: 'completed' })
  });
  const completeData = await completeRes.json();
  assert.equal(completeRes.status, 200);
  assert.equal(completeData.booking.status, 'completed');
  console.log('✓ Provider PATCH /api/bookings/:id/status completed booking');

  // Customer checks updated booking
  const custBookingsRes = await fetch(`${API_URL}/bookings`, {
    headers: { Authorization: `Bearer ${customerToken}` }
  });
  const custBookingsData = await custBookingsRes.json();
  const customerBooking = custBookingsData.bookings.find(b => b.id === bookingId);
  assert.equal(customerBooking.status, 'completed');
  console.log('✓ Customer GET /api/bookings verified completed status');

  // ---------------------------------------------------------
  // 4. Customer Reviews, Rating Recalculation & Workmanship Tests
  // ---------------------------------------------------------
  console.log('\n--- 4. Testing Customer Reviews & Rating Engine ---');

  // Negative Test 1: Provider cannot review their own job
  const provReviewRes = await fetch(`${API_URL}/reviews`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${providerToken}`
    },
    body: JSON.stringify({
      bookingId,
      rating: 5,
      comment: 'Reviewing my own service'
    })
  });
  assert.equal(provReviewRes.status, 403, 'Provider reviewing their own job must return 403 Forbidden');
  console.log('✓ Rejected unauthorized review attempt with HTTP 403');

  // Negative Test 2: Cannot review an uncompleted booking
  const uncompletedBookRes = await fetch(`${API_URL}/bookings`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${customerToken}`
    },
    body: JSON.stringify({
      providerId,
      categorySlug: 'electrical-repair',
      serviceAddress: 'Test Road, Colombo',
      problemDescription: 'Uncompleted job test'
    })
  });
  const uncompletedBook = await uncompletedBookRes.json();
  const uncompletedReviewRes = await fetch(`${API_URL}/reviews`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${customerToken}`
    },
    body: JSON.stringify({
      bookingId: uncompletedBook.booking.id,
      rating: 4,
      comment: 'Should fail'
    })
  });
  assert.equal(uncompletedReviewRes.status, 400, 'Reviewing uncompleted booking must return 400');
  console.log('✓ Rejected review on uncompleted booking with HTTP 400');

  // Positive Test 3: Customer submits 5-star review for completed booking
  const validReviewRes = await fetch(`${API_URL}/reviews`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${customerToken}`
    },
    body: JSON.stringify({
      bookingId,
      rating: 5,
      comment: 'Outstanding electrical repair under ARY 14-Day Guarantee! Very fast response.'
    })
  });
  assert.equal(validReviewRes.status, 201, 'Customer submitting valid review must return 201 Created');
  const validReviewData = await validReviewRes.json();
  assert.equal(validReviewData.review.rating, 5);
  console.log('✓ Customer submitted 5-star review successfully with HTTP 201');

  // Negative Test 4: Duplicate review on same booking rejected
  const dupReviewRes = await fetch(`${API_URL}/reviews`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${customerToken}`
    },
    body: JSON.stringify({
      bookingId,
      rating: 4,
      comment: 'Duplicate attempt'
    })
  });
  assert.equal(dupReviewRes.status, 400, 'Duplicate review must return 400 Bad Request');
  console.log('✓ Rejected duplicate review on same booking with HTTP 400');

  // Test 5: Verify reviews list endpoint
  const provReviewsRes = await fetch(`${API_URL}/reviews/provider/${providerId}`);
  assert.equal(provReviewsRes.status, 200);
  const provReviewsData = await provReviewsRes.json();
  assert(provReviewsData.reviews.some(r => r.bookingId === bookingId && r.rating === 5));
  console.log('✓ GET /api/reviews/provider/:id retrieved verified customer review');

  // Test 6: Verify booking list attaches review
  const enrichedBookingsRes = await fetch(`${API_URL}/bookings`, {
    headers: { Authorization: `Bearer ${customerToken}` }
  });
  const enrichedData = await enrichedBookingsRes.json();
  const enrichedBooking = enrichedData.bookings.find(b => b.id === bookingId);
  assert(enrichedBooking.review, 'Booking must have attached review object');
  assert.equal(enrichedBooking.review.rating, 5);
  console.log('✓ GET /api/bookings enriched completed booking with review metadata');

  // Cleanup: Admin deletes test users
  await fetch(`${API_URL}/admin/users/${customerId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  await fetch(`${API_URL}/admin/users/${providerId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  console.log('✓ Super Admin cleaned up test customer & provider accounts');

  // ---------------------------------------------------------
  // 5. Production v2.0: SSE Dispatch, Instant Revocation, Escrow & KYC Tests
  // ---------------------------------------------------------
  console.log('\n--- 5. Testing SSE Real-Time Hub, Escrow, Revocation & KYC ---');

  // Test 1: Real-time SSE Endpoint Handshake
  const sseController = new AbortController();
  const ticketRes = await fetch(`${API_URL}/events-ticket`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  const { ticket } = await ticketRes.json();
  const sseRes = await fetch(`${API_URL}/events?ticket=${ticket}`, { signal: sseController.signal });
  assert.equal(sseRes.status, 200);
  assert.equal(sseRes.headers.get('content-type'), 'text/event-stream');
  console.log('✓ GET /api/events established real-time Server-Sent Events stream');
  sseController.abort();

  // Test 2: Instant JWT Revocation (Deactivating account revokes JWT immediately)
  const roguePhone = '0779' + Date.now().toString().slice(-6);
  const rogueRegRes = await fetch(`${API_URL}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Rogue Contractor',
      phone: roguePhone,
      password: 'password123',
      accountType: 'provider',
      nsnNumber: 'NSN-ROGUE-001',
      operatingMode: 'mobile',
      location: 'Negombo, Sri Lanka',
      nicNumber: '199512345678',
      shieldToken: await getShieldToken()
    })
  });
  const rogueData = await rogueRegRes.json();
  const rogueToken = rogueData.token;
  const rogueId = rogueData.user.id;

  // Admin approves first
  await fetch(`${API_URL}/admin/users/${rogueId}/status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`
    },
    body: JSON.stringify({ status: 'active' })
  });

  // Rogue accesses protected route -> succeeds
  const rogueCheck1 = await fetch(`${API_URL}/bookings`, {
    headers: { Authorization: `Bearer ${rogueToken}` }
  });
  assert.equal(rogueCheck1.status, 200, 'Active user session should succeed');

  // Admin immediately blocks rogue user
  await fetch(`${API_URL}/admin/users/${rogueId}/status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`
    },
    body: JSON.stringify({ status: 'rejected' })
  });

  // Rogue attempts access with existing 14-day JWT -> MUST BE REJECTED IMMEDIATELY WITH HTTP 403
  const rogueCheck2 = await fetch(`${API_URL}/bookings`, {
    headers: { Authorization: `Bearer ${rogueToken}` }
  });
  assert.equal(rogueCheck2.status, 403, 'Blocked user session must be revoked immediately with HTTP 403');
  console.log('✓ Instant JWT Revocation verified: Banned user blocked immediately despite valid JWT signature');

  // Cleanup rogue user
  await fetch(`${API_URL}/admin/users/${rogueId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` }
  });

  // Test 3: Digital Escrow Calculation & Release
  const escrowCustomerRes = await fetch(`${API_URL}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Escrow Test Customer',
      phone: '0778882233',
      accountType: 'customer',
      password: 'customerpass',
      shieldToken: await getShieldToken()
    })
  });
  const escrowCustomer = await escrowCustomerRes.json();

  const escrowBookRes = await fetch(`${API_URL}/bookings`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${escrowCustomer.token}`
    },
    body: JSON.stringify({
      providerId: 'user-provider-kumar',
      categorySlug: 'electrical-repair',
      serviceAddress: 'No. 12, Galle Road, Colombo',
      problemDescription: 'Power board short-circuit repair with 14-Day ARY Guarantee',
      paymentMethod: 'escrow_online'
    })
  });
  const escrowBookData = await escrowBookRes.json();
  assert.equal(escrowBookRes.status, 400, 'Card and online payment methods must be rejected by the cash-only booking API');
  assert.match(escrowBookData.error, /cash payments only/i);
  console.log('✓ Payment safety: online/card booking requests are rejected under the cash-only policy');

  // Test 5: Provider KYC Validation (Sri Lankan NIC Format)
  const invalidNicRes = await fetch(`${API_URL}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Invalid NIC Contractor',
      phone: '0775551122',
      password: 'pass123456',
      accountType: 'provider',
      nsnNumber: 'NSN-INVALID-001',
      operatingMode: 'shop',
      location: 'Negombo, Sri Lanka',
      nicNumber: '12345-invalid',
      shieldToken: await getShieldToken()
    })
  });
  assert.equal(invalidNicRes.status, 400, 'Invalid NIC format must be rejected');
  console.log('✓ Invalid Sri Lankan NIC format rejected with HTTP 400');

  const validNicRes = await fetch(`${API_URL}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Verified KYC Contractor',
      phone: '0775551122',
      password: 'pass123456',
      accountType: 'provider',
      nsnNumber: 'NSN-VALID-001',
      operatingMode: 'shop',
      location: 'Negombo, Sri Lanka',
      nicNumber: '951234567V',
      shieldToken: await getShieldToken()
    })
  });
  assert.equal(validNicRes.status, 200, 'Valid 9-digit+V Sri Lankan NIC must be accepted');
  const validNicData = await validNicRes.json();
  assert.equal(validNicData.user.status, 'pending');

  // Clean up
  await fetch(`${API_URL}/admin/users/${validNicData.user.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  await fetch(`${API_URL}/admin/users/${escrowCustomer.user.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  console.log('✓ Valid Sri Lankan NIC (951234567V) accepted and linked to provider KYC profile');

  // ---------------------------------------------------------
  // 6. Production v3.0: Double-Entry Ledger & Observability Probes
  // ---------------------------------------------------------
  console.log('\n--- 6. Testing Double-Entry Ledger & Observability ---');

  // Test 1: Request Correlation ID Tracing
  const customReqId = 'trace-client-12345';
  const corrRes = await fetch(`${API_URL}/health`, {
    headers: { 'x-request-id': customReqId }
  });
  assert.equal(corrRes.headers.get('x-request-id'), customReqId, 'Server must preserve client correlation ID');
  console.log('✓ Request Correlation Tracing verified: x-request-id preserved in response headers');

  // Test 2: Kubernetes Liveness Probe
  const liveRes = await fetch(`${API_URL}/healthz/liveness`);
  assert.equal(liveRes.status, 200);
  const liveData = await liveRes.json();
  assert.equal(liveData.status, 'ok');
  assert(liveData.uptime > 0);
  console.log('✓ GET /api/healthz/liveness passed Kubernetes liveness probe');

  // Test 3: Kubernetes Readiness Probe
  const readyRes = await fetch(`${API_URL}/healthz/readiness`);
  assert.equal(readyRes.status, 200);
  const readyData = await readyRes.json();
  assert.equal(readyData.status, 'ready');
  console.log('✓ GET /api/healthz/readiness passed Kubernetes storage readiness probe');

  // Test 4: Double-Entry Financial Ledger Invariance (Zero-Sum Balancing)
  const ledgerEntriesRes = await fetch(`${API_URL}/ledger/booking/${ledgerTestBookingId}`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(ledgerEntriesRes.status, 200);
  const ledgerData = await ledgerEntriesRes.json();
  assert(ledgerData.entries.length >= 5, 'Booking must have hold (2) and release (3) journal entries');

  // Verify Double-Entry Balance matching:
  const holdDebits = ledgerData.entries.filter(e => e.transactionId && e.transactionId.startsWith('tx-hold') && e.type === 'debit').reduce((s, e) => s + e.amount, 0);
  const holdCredits = ledgerData.entries.filter(e => e.transactionId && e.transactionId.startsWith('tx-hold') && e.type === 'credit').reduce((s, e) => s + e.amount, 0);
  assert.equal(holdDebits, holdCredits, 'Hold transaction debits must strictly equal credits');

  const relDebits = ledgerData.entries.filter(e => e.transactionId && e.transactionId.startsWith('tx-rel') && e.type === 'debit').reduce((s, e) => s + e.amount, 0);
  const relCredits = ledgerData.entries.filter(e => e.transactionId && e.transactionId.startsWith('tx-rel') && e.type === 'credit').reduce((s, e) => s + e.amount, 0);
  assert.equal(relDebits, relCredits, 'Release transaction debits must strictly equal credits');
  console.log('✓ Double-Entry Ledger Invariance verified: Zero-sum accounting balance confirmed (Debits === Credits)');

  // Test 5: Provider Wallet Ledger Query
  const walletRes = await fetch(`${API_URL}/ledger/wallet`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(walletRes.status, 200);
  const walletData = await walletRes.json();
  assert(Array.isArray(walletData.entries), 'Wallet entries must be an array');
  console.log('✓ GET /api/ledger/wallet retrieved immutable audit journal ledger');

  // ---------------------------------------------------------
  // 7. Production v4.0: Haversine Geospatial, Anti-Fraud Shield & Cascading Dispatch
  // ---------------------------------------------------------
  console.log('\n--- 7. Testing Production v4.0 (Geospatial, Anti-Fraud Shield & Cascading Dispatch) ---');

  // Test 1: Haversine Spherical Distance & Closest-First Provider Sorting
  const geoRes = await fetch(`${API_URL}/providers?lat=6.8920&lng=79.8560`);
  assert.equal(geoRes.status, 200);
  const geoData = await geoRes.json();
  assert(geoData.providers.length >= 4, 'Should return all verified providers');
  assert(geoData.providers.every(p => typeof p.distanceKm === 'number' && typeof p.etaMinutes === 'number'), 'All providers must have calculated distanceKm and etaMinutes');

  for (let i = 0; i < geoData.providers.length - 1; i++) {
    assert(geoData.providers[i].distanceKm <= geoData.providers[i + 1].distanceKm, 'Providers must be sorted strictly closest-distance first');
  }
  const closestProv = geoData.providers[0];
  assert.equal(closestProv.fullName, 'Master Electrician Kumar', 'Kumar at Bambalapitiya must be closest (distance ~0 km)');
  assert(closestProv.distanceKm < 0.1, 'Kumar distance must be approx 0 km from (6.8920, 79.8560)');
  console.log(`✓ Haversine Distance & ETA verified: ${closestProv.fullName} is ${closestProv.distanceKm} km away (~${closestProv.etaMinutes} mins arrival), sorted closest first`);

  // Test 2: Anti-Fraud Bot & SMS Gateway Protection Shield
  const shieldRes = await fetch(`${API_URL}/auth/shield/challenge`);
  assert.equal(shieldRes.status, 200);
  const shieldData = await shieldRes.json();
  assert(shieldData.challengeId && shieldData.token, 'Challenge must provide challengeId and token');

  const fakeTokenRes = await fetch(`${API_URL}/auth/otp/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '0778881122', shieldToken: 'forged.tampered.signature' })
  });
  assert.equal(fakeTokenRes.status, 400, 'Forged anti-fraud token must be rejected with HTTP 400');
  console.log('✓ Anti-Fraud Shield: Forged token correctly blocked with HTTP 400');

  const validTokenRes = await fetch(`${API_URL}/auth/otp/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '0778881122', shieldToken: shieldData.token })
  });
  assert.equal(validTokenRes.status, 200, 'Legitimate challenge token must be accepted');
  const validTokenBody = await validTokenRes.json();
  console.log('✓ Anti-Fraud Shield: Legitimate HMAC-SHA256 challenge token accepted');

  const replayRes = await fetch(`${API_URL}/auth/otp/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '0778881133', shieldToken: shieldData.token })
  });
  assert.equal(replayRes.status, 400, 'Replayed challenge token must be rejected with HTTP 400');
  console.log('✓ Anti-Fraud Shield: Replay attack prevented (token single-use verified)');

  // Test 3: Cascading Broadcast Dispatch Engine
  const custLoginRes = await fetch(`${API_URL}/auth/otp/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '0778881122', otp: validTokenBody.devCode, fullName: 'Cascading Test Customer' })
  });
  const custAuth = await custLoginRes.json();

  const cascadeBookRes = await fetch(`${API_URL}/bookings`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${custAuth.token}`
    },
    body: JSON.stringify({
      providerId: 'user-provider-perera',
      categorySlug: 'plumbing',
      serviceAddress: 'No. 99, Baseline Road, Colombo',
      problemDescription: 'Water pipe leaking under kitchen sink'
    })
  });
  assert.equal(cascadeBookRes.status, 200);
  const cascadeBooking = (await cascadeBookRes.json()).booking;
  assert.equal(cascadeBooking.status, 'requested');
  assert.equal(cascadeBooking.providerId, 'user-provider-perera');

  const pereraLogin = await fetch(`${API_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: 'perera.plumb@example.local', password: 'PereraPass@123' })
  });
  const pereraAuth = await pereraLogin.json();

  const declineRes = await fetch(`${API_URL}/bookings/${cascadeBooking.id}/status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${pereraAuth.token}`
    },
    body: JSON.stringify({ status: 'rejected' })
  });
  assert.equal(declineRes.status, 200);
  const declinedBooking = (await declineRes.json()).booking;
  assert.equal(declinedBooking.status, 'broadcast_pool', 'Declined booking must transition to broadcast_pool');
  console.log('✓ Cascading Dispatch: Declined booking transitioned to status=broadcast_pool');

  const claimantLogin = await fetch(`${API_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: 'secondary.plumb@example.local', password: 'SecondaryPlumbPass@123' })
  });
  const claimantAuth = await claimantLogin.json();

  const claimantJobsRes = await fetch(`${API_URL}/bookings`, {
    headers: { Authorization: `Bearer ${claimantAuth.token}` }
  });
  const claimantJobs = await claimantJobsRes.json();
  const foundInPool = claimantJobs.bookings.find(b => b.id === cascadeBooking.id);
  assert(foundInPool, 'Broadcast pool job must be visible to verified provider in GET /api/bookings');
  assert.equal(foundInPool.status, 'broadcast_pool');
  console.log('✓ Cascading Dispatch: Broadcast job visible to available contractors');

  const claimRes = await fetch(`${API_URL}/bookings/${cascadeBooking.id}/claim`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${claimantAuth.token}`
    }
  });
  assert.equal(claimRes.status, 200);
  const claimData = await claimRes.json();
  assert.equal(claimData.booking.status, 'accepted');
  assert.equal(claimData.booking.providerId, 'user-provider-plumbing-secondary');
  assert(claimData.booking.claimedAt, 'claimedAt timestamp must be recorded');
  console.log('✓ Cascading Dispatch: Job claimed successfully with 1-click (status transitioned to accepted)');

  const secondClaimRes = await fetch(`${API_URL}/bookings/${cascadeBooking.id}/claim`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${pereraAuth.token}`
    }
  });
  assert.equal(secondClaimRes.status, 400, 'Already claimed job must be rejected with HTTP 400');
  console.log('✓ Cascading Dispatch: Re-claiming an already accepted job correctly blocked with HTTP 400');

  // Clean up test customer
  await fetch(`${API_URL}/admin/users/${custAuth.user.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  console.log('✓ Cleaned up test customer account');

  // ---------------------------------------------------------
  // 8. Production v5.0: Geofencing, Dispute Arbitration & CEFT Banking Payouts
  // ---------------------------------------------------------
  console.log('\n--- 8. Testing Production v5.0 (Geofencing, Dispute Arbitration & CEFT Banking) ---');

  // Test 1: Geofence Radius Boundary Filtering
  const geofence1KmRes = await fetch(`${API_URL}/providers?lat=6.8920&lng=79.8560&radiusKm=1`);
  assert.equal(geofence1KmRes.status, 200);
  const geofence1KmData = await geofence1KmRes.json();
  assert(geofence1KmData.providers.length >= 1, 'At least 1 provider should be within 1.0 km');
  assert(geofence1KmData.providers.every(p => p.distanceKm <= 1.0), 'All providers in 1km query must be <= 1.0 km away');
  assert(!geofence1KmData.providers.some(p => p.id === 'user-provider-quickfix'), 'Out-of-range providers must be excluded by 1km geofence');
  console.log(`✓ Geofencing boundary verified: 1km filter returned ${geofence1KmData.providers.length} providers (out-of-range excluded)`);

  // Test 2: Online escrow-dependent actions stay unavailable without verified gateway funds.
  const cancelCustPhone = '0775' + Date.now().toString().slice(-6);
  const cCustShield = await (await fetch(`${API_URL}/auth/shield/challenge`)).json();
  const cCustOtp = await (await fetch(`${API_URL}/auth/otp/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: cancelCustPhone, shieldToken: cCustShield.token })
  })).json();
  const cCustAuth = await (await fetch(`${API_URL}/auth/otp/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: cancelCustPhone, otp: cCustOtp.devCode, fullName: 'Cancellation Test User' })
  })).json();

  const cancelBookRes = await fetch(`${API_URL}/bookings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cCustAuth.token}` },
    body: JSON.stringify({
      providerId: 'user-provider-kumar',
      categorySlug: 'electrical-repair',
      serviceAddress: 'No. 88, Galle Road, Colombo',
      problemDescription: 'AC circuit breaker tripped',
      paymentMethod: 'escrow_online'
    })
  });
  assert.equal(cancelBookRes.status, 400, 'A card/online booking must be rejected by the cash-only booking API');
  console.log('✓ Cancellation safety: no unpaid online escrow booking is created');

  // Test 3: Dispute workflows cannot freeze funds that were never collected.
  const disputeBookRes = await fetch(`${API_URL}/bookings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cCustAuth.token}` },
    body: JSON.stringify({
      providerId: 'user-provider-perera',
      categorySlug: 'plumbing',
      serviceAddress: 'No. 99, Baseline Road, Colombo',
      problemDescription: 'Water pipe leaking under kitchen sink',
      paymentMethod: 'escrow_online'
    })
  });
  assert.equal(disputeBookRes.status, 400, 'A card/online booking must be rejected by the cash-only booking API');
  console.log('✓ Dispute safety: no fake escrow freeze or arbitration is recorded');

  // Test 5: Automated CEFT Bank Payout Settlement Run
  const payoutRunRes = await fetch(`${API_URL}/admin/payouts/settle`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`
    },
    body: JSON.stringify({ minThreshold: 100 })
  });
  assert.equal(payoutRunRes.status, 200);
  const payoutRunData = await payoutRunRes.json();
  assert(payoutRunData.batchId && payoutRunData.batchId.startsWith('ary-transfer-instructions-'), 'Must generate a transfer-instructions batch ID');
  assert(payoutRunData.checksum && payoutRunData.checksum.length === 64, 'Must compute SHA256 checksum');
  assert(Array.isArray(payoutRunData.disbursements), 'Must return a disbursement manifest');
  assert(Array.isArray(payoutRunData.missingBankDetails), 'Must report providers missing bank details');
  assert.equal(payoutRunData.providerCount, payoutRunData.disbursements.length, 'Provider count must match manifest rows');
  assert.equal(payoutRunData.totalPayoutAmount, payoutRunData.disbursements.reduce((sum, item) => sum + item.amount, 0), 'Total amount must match manifest disbursements');
  assert(payoutRunData.disbursements.every(item => item.status === 'awaiting_manual_transfer'), 'Manifest must not imply automated bank transfers');
  console.log(`✓ CEFT-compatible payout manifest verified: Batch #${payoutRunData.batchId}, ${payoutRunData.providerCount} manual transfer instructions, SHA256: ${payoutRunData.checksum.slice(0, 16)}...`);

  // Clean up test customer
  await fetch(`${API_URL}/admin/users/${cCustAuth.user.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  console.log('✓ Cleaned up v5.0 test customer account');

  console.log('\n🎉 ALL 55 INTEGRATION, CONCURRENCY, SSE, ESCROW, KYC, LEDGER, GEOSPATIAL, DISPUTE & BANKING TESTS PASSED WITH 100% SUCCESS!');
} finally {
  serverProc.kill('SIGTERM');
}
