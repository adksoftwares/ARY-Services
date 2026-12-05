import assert from 'node:assert/strict';
import {
  upsertDriverTelemetry,
  getLiveDriverLocation,
  getNearbyDriversSnapshot,
  startSequentialMatching,
  declineOffer,
  clearMatch,
  getPendingOfferForDriver
} from '../src/realtimeEngine.js';

async function runRealtimeUnitTests() {
  console.log('🚀 [TEST] Testing Realtime Geo Telemetry & Sequential 15s Offer Matching...');

  upsertDriverTelemetry('drv-alpha', {
    online: true,
    lat: 7.2906,
    lng: 80.6337,
    heading: 90,
    speedKmh: 34,
    vehicleType: 'tuk',
    services: ['ride']
  });
  upsertDriverTelemetry('drv-beta', {
    online: true,
    lat: 7.2940,
    lng: 80.6390,
    heading: 180,
    speedKmh: 28,
    vehicleType: 'car',
    services: ['ride']
  });

  const alphaLoc = getLiveDriverLocation('drv-alpha');
  assert.equal(alphaLoc?.heading, 90, 'Alpha driver heading should persist');
  assert.equal(alphaLoc?.speedKmh, 34, 'Alpha driver speed should persist');

  const nearby = getNearbyDriversSnapshot({ lat: 7.2906, lng: 80.6337 }, {}, new Set(), new Map([
    ['drv-alpha', ['ride']],
    ['drv-beta', ['ride']]
  ]));
  assert.equal(nearby.length, 2, 'Both live nearby drivers should appear in spatial snapshot');
  assert.ok(nearby[0].distanceKm <= nearby[1].distanceKm, 'Closest driver should sort first');

  const fakeJob = {
    id: 'job-seq-test-1',
    customerId: 'cust-1',
    serviceType: 'ride',
    pickupAddress: 'Kandy City Centre',
    destinationAddress: 'Peradeniya Royal Botanic Gardens',
    cashAmount: 800
  };

  const firstOffer = startSequentialMatching(fakeJob, ['drv-alpha', 'drv-beta'], fakeJob);
  assert.equal(firstOffer?.driverId, 'drv-alpha', 'First candidate should receive initial 15s offer');
  assert.equal(getPendingOfferForDriver('drv-alpha')?.jobId, 'job-seq-test-1');
  assert.equal(getPendingOfferForDriver('drv-beta'), null, 'Second driver should not hold offer yet');

  const cascaded = declineOffer('job-seq-test-1', 'drv-alpha');
  assert.equal(cascaded, true, 'Declining by active driver should cascade immediately');
  assert.equal(getPendingOfferForDriver('drv-alpha'), null);
  assert.equal(getPendingOfferForDriver('drv-beta')?.jobId, 'job-seq-test-1', 'Second driver should receive cascaded offer');

  clearMatch('job-seq-test-1');
  assert.equal(getPendingOfferForDriver('drv-beta'), null, 'Clearing match cancels active offer cleanly');

  console.log('✓ Realtime spatial store & sequential offer cascading tests passed!');
}

runRealtimeUnitTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
