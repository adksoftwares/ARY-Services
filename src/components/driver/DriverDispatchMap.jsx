import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

const DEFAULT_CENTER = [7.2906, 80.6337];

function validCoord(point) {
  return (
    point &&
    Number.isFinite(Number(point.lat)) &&
    Number.isFinite(Number(point.lng)) &&
    Number(point.lat) !== 0 &&
    Number(point.lng) !== 0
  );
}

export default function DriverDispatchMap({
  driverLocation = null,
  activeTrip = null,
  availableJobs = []
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const groupRef = useRef(null);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return undefined;

    const startLat = validCoord(driverLocation) ? Number(driverLocation.lat) : DEFAULT_CENTER[0];
    const startLng = validCoord(driverLocation) ? Number(driverLocation.lng) : DEFAULT_CENTER[1];

    const map = L.map(containerRef.current, {
      center: [startLat, startLng],
      zoom: 14,
      zoomControl: false
    });
    mapRef.current = map;

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap'
    }).addTo(map);

    groupRef.current = L.layerGroup().addTo(map);

    const timer = setTimeout(() => map.invalidateSize(), 160);
    return () => {
      clearTimeout(timer);
      map.remove();
      mapRef.current = null;
      groupRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const group = groupRef.current;
    if (!map || !group) return;

    group.clearLayers();
    const boundsPoints = [];

    if (validCoord(driverLocation)) {
      const dPt = [Number(driverLocation.lat), Number(driverLocation.lng)];
      boundsPoints.push(dPt);
      L.marker(dPt, {
        icon: L.divIcon({
          className: 'ary-driver-self-pin',
          html: '<div class="driver-map-self-beacon"><span>YOU</span></div>',
          iconSize: [38, 38],
          iconAnchor: [19, 19]
        })
      }).addTo(group);
    }

    if (activeTrip) {
      const pPt = validCoord({ lat: activeTrip.pickupLat, lng: activeTrip.pickupLng })
        ? [Number(activeTrip.pickupLat), Number(activeTrip.pickupLng)]
        : null;
      const dPt = validCoord({ lat: activeTrip.destinationLat, lng: activeTrip.destinationLng })
        ? [Number(activeTrip.destinationLat), Number(activeTrip.destinationLng)]
        : null;

      if (pPt) {
        boundsPoints.push(pPt);
        L.marker(pPt, {
          icon: L.divIcon({
            className: 'ary-driver-stop-pin',
            html: '<div class="driver-map-pin pickup"><span>P</span></div>',
            iconSize: [28, 28],
            iconAnchor: [14, 14]
          })
        }).addTo(group);
      }

      if (dPt) {
        boundsPoints.push(dPt);
        L.marker(dPt, {
          icon: L.divIcon({
            className: 'ary-driver-stop-pin',
            html: '<div class="driver-map-pin dropoff"><span>D</span></div>',
            iconSize: [28, 28],
            iconAnchor: [14, 14]
          })
        }).addTo(group);
      }

      if (pPt && dPt) {
        L.polyline([pPt, dPt], {
          color: '#15803d',
          weight: 5,
          opacity: 0.9
        }).addTo(group);
      }
      if (validCoord(driverLocation) && pPt && ['assigned', 'accepted', 'arrived', 'arrived_pickup'].includes(activeTrip.status)) {
        L.polyline([[Number(driverLocation.lat), Number(driverLocation.lng)], pPt], {
          color: '#2563eb',
          weight: 4,
          dashArray: '6, 6'
        }).addTo(group);
      }
    } else if (Array.isArray(availableJobs)) {
      for (const job of availableJobs.slice(0, 10)) {
        if (!validCoord({ lat: job.pickupLat, lng: job.pickupLng })) continue;
        const jPt = [Number(job.pickupLat), Number(job.pickupLng)];
        boundsPoints.push(jPt);
        L.marker(jPt, {
          icon: L.divIcon({
            className: 'ary-driver-job-pin',
            html: '<div class="driver-map-pin pickup"><span>!</span></div>',
            iconSize: [26, 26],
            iconAnchor: [13, 13]
          })
        }).addTo(group);
      }
    }

    if (boundsPoints.length >= 2) {
      map.fitBounds(boundsPoints, { padding: [38, 38], maxZoom: 16 });
    } else if (boundsPoints.length === 1) {
      map.setView(boundsPoints[0], 15, { animate: true });
    }
  }, [driverLocation, activeTrip, availableJobs]);

  return (
    <div className="driver-dispatch-map-card">
      <div className="driver-dispatch-map-badge">
        {activeTrip ? '● Active Route Navigation' : '● Live Radar Map'}
      </div>
      <div ref={containerRef} className="driver-dispatch-map-canvas" aria-label="Driver live navigation map" />
    </div>
  );
}
