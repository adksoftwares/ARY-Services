import React, { useEffect, useRef } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';

const DEFAULT_CENTER = [80.6337, 7.2906]; // [lng, lat] Kandy, Sri Lanka
const VECTOR_LIBERTY_STYLE = 'https://tiles.openfreemap.org/styles/liberty';

function createOsmRasterStyle() {
  return {
    version: 8,
    sources: {
      osm: {
        type: 'raster',
        tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
        tileSize: 256,
        attribution: '&copy; OpenStreetMap'
      }
    },
    layers: [{ id: 'osm-layer', type: 'raster', source: 'osm', minzoom: 0, maxzoom: 19 }]
  };
}

function validCoord(point) {
  return (
    point &&
    Number.isFinite(Number(point.lat)) &&
    Number.isFinite(Number(point.lng)) &&
    Number(point.lat) !== 0 &&
    Number(point.lng) !== 0
  );
}

function emptyFeatureCollection() {
  return { type: 'FeatureCollection', features: [] };
}

export default function DriverDispatchMap({
  driverLocation = null,
  activeTrip = null,
  availableJobs = []
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const markersRef = useRef([]);
  const latestRef = useRef({ driverLocation, activeTrip, availableJobs });
  const fallbackAppliedRef = useRef(false);

  function ensureLayers(map) {
    if (!map || !map.isStyleLoaded()) return;
    if (!map.getSource('drv-route-source')) {
      map.addSource('drv-route-source', { type: 'geojson', data: emptyFeatureCollection() });
    }
    if (!map.getLayer('drv-route-line')) {
      map.addLayer({
        id: 'drv-route-line',
        type: 'line',
        source: 'drv-route-source',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#16a34a', 'line-width': 5, 'line-opacity': 0.92 }
      });
    }
    if (!map.getSource('drv-approach-source')) {
      map.addSource('drv-approach-source', { type: 'geojson', data: emptyFeatureCollection() });
    }
    if (!map.getLayer('drv-approach-line')) {
      map.addLayer({
        id: 'drv-approach-line',
        type: 'line',
        source: 'drv-approach-source',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#2563eb',
          'line-width': 4,
          'line-dasharray': [2, 2],
          'line-opacity': 0.9
        }
      });
    }
  }

  function syncOverlays(map) {
    if (!map) return;
    const { driverLocation: drvLoc, activeTrip: trip, availableJobs: jobs } = latestRef.current;

    ensureLayers(map);
    for (const marker of markersRef.current) marker.remove();
    markersRef.current = [];

    const bounds = new maplibregl.LngLatBounds();
    let count = 0;

    if (validCoord(drvLoc)) {
      const dLngLat = [Number(drvLoc.lng), Number(drvLoc.lat)];
      bounds.extend(dLngLat);
      count += 1;
      const heading = Number.isFinite(Number(drvLoc.heading)) ? Number(drvLoc.heading) : 0;
      const el = document.createElement('div');
      el.className = 'driver-nav-arrow-beacon';
      el.innerHTML = `<div style="transform: rotate(${heading}deg)">
        <svg width="36" height="36" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg">
          <circle cx="18" cy="18" r="16" fill="#1d4ed8" fill-opacity="0.22"/>
          <circle cx="18" cy="18" r="11" fill="#1d4ed8" stroke="#ffffff" stroke-width="2.5"/>
          <path d="M18 10L23 22L18 19.5L13 22L18 10Z" fill="#ffffff"/>
        </svg>
      </div>`;
      markersRef.current.push(new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat(dLngLat).addTo(map));
    }

    let routeCoords = [];
    let approachCoords = [];

    if (trip) {
      const pPt = validCoord({ lat: trip.pickupLat, lng: trip.pickupLng })
        ? [Number(trip.pickupLng), Number(trip.pickupLat)]
        : null;
      const dPt = validCoord({ lat: trip.destinationLat, lng: trip.destinationLng })
        ? [Number(trip.destinationLng), Number(trip.destinationLat)]
        : null;

      if (pPt) {
        bounds.extend(pPt);
        count += 1;
        const el = document.createElement('div');
        el.innerHTML = '<div class="driver-map-pin pickup"><span>P</span></div>';
        markersRef.current.push(new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(pPt).addTo(map));
      }
      if (dPt) {
        bounds.extend(dPt);
        count += 1;
        const el = document.createElement('div');
        el.innerHTML = '<div class="driver-map-pin dropoff"><span>D</span></div>';
        markersRef.current.push(new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(dPt).addTo(map));
      }

      if (pPt && dPt) routeCoords = [pPt, dPt];
      if (validCoord(drvLoc) && pPt && ['assigned', 'accepted', 'arrived', 'arrived_pickup'].includes(trip.status)) {
        approachCoords = [[Number(drvLoc.lng), Number(drvLoc.lat)], pPt];
      } else if (validCoord(drvLoc) && dPt && ['picked_up', 'in_progress', 'in_transit'].includes(trip.status)) {
        approachCoords = [[Number(drvLoc.lng), Number(drvLoc.lat)], dPt];
      }
    } else if (Array.isArray(jobs)) {
      for (const job of jobs.slice(0, 10)) {
        if (!validCoord({ lat: job.pickupLat, lng: job.pickupLng })) continue;
        const jPt = [Number(job.pickupLng), Number(job.pickupLat)];
        bounds.extend(jPt);
        count += 1;
        const el = document.createElement('div');
        el.innerHTML = '<div class="driver-map-pin pickup"><span>!</span></div>';
        markersRef.current.push(new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(jPt).addTo(map));
      }
    }

    const rSrc = map.getSource('drv-route-source');
    if (rSrc) {
      rSrc.setData(
        routeCoords.length >= 2
          ? { type: 'Feature', geometry: { type: 'LineString', coordinates: routeCoords } }
          : emptyFeatureCollection()
      );
    }
    const aSrc = map.getSource('drv-approach-source');
    if (aSrc) {
      aSrc.setData(
        approachCoords.length >= 2
          ? { type: 'Feature', geometry: { type: 'LineString', coordinates: approachCoords } }
          : emptyFeatureCollection()
      );
    }

    if (count >= 2) {
      map.fitBounds(bounds, { padding: 44, maxZoom: 15.8, pitch: trip ? 40 : 28, duration: 550 });
    } else if (validCoord(drvLoc)) {
      const heading = Number.isFinite(Number(drvLoc.heading)) ? Number(drvLoc.heading) : 0;
      map.easeTo({
        center: [Number(drvLoc.lng), Number(drvLoc.lat)],
        zoom: 15,
        pitch: trip ? 42 : 28,
        bearing: trip ? heading : 0,
        duration: 500
      });
    }
  }

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return undefined;

    const startLng = validCoord(driverLocation) ? Number(driverLocation.lng) : DEFAULT_CENTER[0];
    const startLat = validCoord(driverLocation) ? Number(driverLocation.lat) : DEFAULT_CENTER[1];

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: createOsmRasterStyle(),
      center: [startLng, startLat],
      zoom: 14.5,
      pitch: 42,
      attributionControl: false
    });
    mapRef.current = map;

    map.on('style.load', () => syncOverlays(map));
    map.on('error', () => {
      if (!fallbackAppliedRef.current) {
        fallbackAppliedRef.current = true;
        map.setStyle(createOsmRasterStyle());
      }
    });

    const timer = setTimeout(() => map.resize(), 160);
    return () => {
      clearTimeout(timer);
      for (const m of markersRef.current) m.remove();
      markersRef.current = [];
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    latestRef.current = { driverLocation, activeTrip, availableJobs };
    if (mapRef.current) syncOverlays(mapRef.current);
  }, [driverLocation, activeTrip, availableJobs]);

  return (
    <div className="driver-dispatch-map-card">
      <div className="driver-dispatch-map-badge">
        {activeTrip ? '● 3D Live Navigation' : '● Live Radar Map'}
      </div>
      <div ref={containerRef} className="driver-dispatch-map-canvas" aria-label="Driver live navigation map" />
    </div>
  );
}
