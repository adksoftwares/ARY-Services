import assert from 'node:assert/strict';
import app, { generateToken } from '../src/server.js';
import { addUser, initStorage } from '../src/storage.js';

console.log('🚀 [TEST] Testing Distance-Based Vehicle Fare Calculation & Persistence...');

const server = app.listen(4003);
const baseUrl = 'http://localhost:4003/api';

try {
  await initStorage();
  const customerUser = {
    id: `cust-fare-${Date.now()}`,
    fullName: 'Fare Test Customer',
    phone: '0775551234',
    accountType: 'customer',
    roles: ['customer'],
    status: 'active'
  };
  await addUser(customerUser);
  const customerToken = generateToken(customerUser);

  // Short trip: Arayampathy -> Kattankudy (~1.7 km straight)
  const shortRes = await fetch(
    `${baseUrl}/mobility/fare-estimate?pickupLat=7.6789&pickupLng=81.7345&destinationLat=7.6890&destinationLng=81.7220&serviceType=ride&vehicleType=tuk`
  );
  assert.equal(shortRes.ok, true, 'Short-distance ride fare estimate should succeed');
  const shortData = await shortRes.json();

  // Long trip: Arayampathy -> Kandy (~129 km straight)
  const longRes = await fetch(
    `${baseUrl}/mobility/fare-estimate?pickupLat=7.6789&pickupLng=81.7345&destinationLat=7.2906&destinationLng=80.6337&serviceType=ride&vehicleType=tuk`
  );
  assert.equal(longRes.ok, true, 'Long-distance ride fare estimate should succeed');
  const longData = await longRes.json();

  assert(longData.estimate.distanceKm > shortData.estimate.distanceKm, 'Long route distance must exceed short route distance');
  assert(longData.estimate.total > shortData.estimate.total, 'Long route Tuk fare must exceed short route Tuk fare');
  assert.equal(shortData.vehicleOptions.length, 5, 'Should return all 5 vehicle tiers');

  for (const shortOpt of shortData.vehicleOptions) {
    const longOpt = longData.vehicleOptions.find(item => item.id === shortOpt.id);
    assert(longOpt, `Long route should include ${shortOpt.id}`);
    assert(longOpt.fareLkr > shortOpt.fareLkr, `${shortOpt.label} fare must scale up with distance (${shortOpt.fareLkr} -> ${longOpt.fareLkr})`);
    assert(Number.isFinite(shortOpt.perKmRate) && shortOpt.perKmRate > 0, `${shortOpt.label} must include perKmRate`);
  }

  // Parcel delivery distance scaling across vehicle tiers
  const parcelShortRes = await fetch(
    `${baseUrl}/mobility/fare-estimate?pickupLat=7.6789&pickupLng=81.7345&destinationLat=7.6890&destinationLng=81.7220&serviceType=parcel_delivery&vehicleType=van`
  );
  const parcelLongRes = await fetch(
    `${baseUrl}/mobility/fare-estimate?pickupLat=7.6789&pickupLng=81.7345&destinationLat=7.2906&destinationLng=80.6337&serviceType=parcel_delivery&vehicleType=van`
  );
  assert.equal(parcelShortRes.ok, true, 'Parcel short estimate should succeed');
  assert.equal(parcelLongRes.ok, true, 'Parcel long estimate should succeed');
  const parcelShort = await parcelShortRes.json();
  const parcelLong = await parcelLongRes.json();
  assert(parcelLong.estimate.total > parcelShort.estimate.total, 'Parcel Van fare must increase with distance');

  // Verify booked ride & parcel store the exact distance-calculated fare
  const rideBookRes = await fetch(`${baseUrl}/ride-trips`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customerToken}` },
    body: JSON.stringify({
      pickupAddress: 'Arayampathy',
      destinationAddress: 'Kandy City Center',
      pickupLat: 7.6789,
      pickupLng: 81.7345,
      destinationLat: 7.2906,
      destinationLng: 80.6337,
      vehicleType: 'car',
      passengerCount: 2
    })
  });
  assert.equal(rideBookRes.status, 201, 'Ride booking should succeed');
  const rideBookData = await rideBookRes.json();
  const expectedLongCar = longData.vehicleOptions.find(opt => opt.id === 'car');
  assert.equal(rideBookData.job.distanceKm, longData.estimate.distanceKm, 'Booked ride must store same distanceKm as estimate');
  assert.equal(rideBookData.job.estimatedFareLkr, expectedLongCar.fareLkr, 'Booked Car fare must match Car distance estimate');
  assert.equal(rideBookData.job.cashAmount, expectedLongCar.fareLkr, 'Booked Car cashAmount must match Car distance estimate');

  const parcelBookRes = await fetch(`${baseUrl}/parcels`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customerToken}` },
    body: JSON.stringify({
      pickupAddress: 'Arayampathy',
      destinationAddress: 'Kandy City Center',
      pickupContact: '0771234567',
      recipientContact: '0777654321',
      vehicleType: 'van',
      weightKg: 3
    })
  });
  // Without coords parcel still books cleanly; now verify WITH coords
  assert.equal(parcelBookRes.status, 201, 'Parcel booking without coords should still succeed');

  const parcelWithCoordsRes = await fetch(`${baseUrl}/parcels`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customerToken}` },
    body: JSON.stringify({
      pickupAddress: 'Arayampathy',
      destinationAddress: 'Kandy City Center',
      pickupContact: '0771234567',
      recipientContact: '0777654321',
      pickupLat: 7.6789,
      pickupLng: 81.7345,
      destinationLat: 7.2906,
      destinationLng: 80.6337,
      vehicleType: 'van',
      weightKg: 3
    })
  });
  assert.equal(parcelWithCoordsRes.status, 201, 'Parcel booking with coords should succeed');
  const parcelWithCoordsData = await parcelWithCoordsRes.json();
  assert.equal(parcelWithCoordsData.job.vehicleType, 'van');
  assert.equal(parcelWithCoordsData.job.distanceKm, parcelLong.estimate.distanceKm);
  assert.equal(parcelWithCoordsData.job.estimatedFareLkr, parcelLong.estimate.total);
  assert.equal(parcelWithCoordsData.job.cashAmount, parcelLong.estimate.total);

  console.log('✓ Distance-based vehicle fares and booked job amounts verified across all tiers!');
} finally {
  server.closeAllConnections?.();
  server.close();
}
