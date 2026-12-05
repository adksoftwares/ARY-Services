import React, { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Compass, Crosshair, Layers, MapPin, Navigation } from 'lucide-react';

const DEFAULT_CENTER = [80.6337, 7.2906]; // [lng, lat] Kandy, Sri Lanka
const VECTOR_LIBERTY_STYLE = 'https://tiles.openfreemap.org/styles/liberty';

function createRasterStyle(kind = 'osm') {
  const isSatellite = kind === 'satellite';
  const tileUrl = isSatellite
    ? 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
    : 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  return {
    version: 8,
    sources: {
      aryBasemap: {
        type: 'raster',
        tiles: [tileUrl],
        tileSize: 256,
        attribution: isSatellite ? '&copy; Esri' : '&copy; OpenStreetMap contributors'
      }
    },
    layers: [
      {
        id: 'ary-basemap-layer',
        type: 'raster',
        source: 'aryBasemap',
        minzoom: 0,
        maxzoom: 19
      }
    ]
  };
}

function isValidCoord(point) {
  return (
    point &&
    Number.isFinite(Number(point.lat)) &&
    Number.isFinite(Number(point.lng)) &&
    Number(point.lat) !== 0 &&
    Number(point.lng) !== 0
  );
}

function vehicleSvgMarkup(vehicleType = 'tuk', size = 28) {
  const s = size;
  if (vehicleType === 'bike') {
    return `<svg width="${s}" height="${s}" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect x="14" y="4" width="8" height="28" rx="4" fill="#0f172a" stroke="#ffffff" stroke-width="2"/>
      <rect x="11" y="10" width="14" height="3" rx="1.5" fill="#22c55e"/>
      <circle cx="18" cy="18" r="3" fill="#38bdf8"/>
    </svg>`;
  }
  if (vehicleType === 'mini' || vehicleType === 'car' || vehicleType === 'van') {
    const bodyColor = vehicleType === 'van' ? '#0f766e' : vehicleType === 'car' ? '#0f172a' : '#15803d';
    const len = vehicleType === 'van' ? 28 : 25;
    const y = vehicleType === 'van' ? 4 : 5.5;
    return `<svg width="${s}" height="${s}" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect x="10" y="${y}" width="16" height="${len}" rx="5" fill="${bodyColor}" stroke="#ffffff" stroke-width="2"/>
      <rect x="12" y="${y + 4}" width="12" height="6" rx="2" fill="#93c5fd"/>
      <rect x="12" y="${y + len - 8}" width="12" height="4" rx="1.5" fill="#475569"/>
    </svg>`;
  }
  // Sri Lankan Tuk-Tuk top-down silhouette
  return `<svg width="${s}" height="${s}" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M18 4C22.5 4 25.5 7.5 26 13L27 25C27 28 24.5 31 18 31C11.5 31 9 28 9 25L10 13C10.5 7.5 13.5 4 18 4Z" fill="#16a34a" stroke="#ffffff" stroke-width="2"/>
    <path d="M13 10C14 7.5 22 7.5 23 10L22 14H14L13 10Z" fill="#bbf7d0"/>
    <rect x="12" y="16" width="12" height="10" rx="3" fill="#065f46"/>
  </svg>`;
}

function toLngLatPairs(coordsList = []) {
  return coordsList
    .map(pt => (Array.isArray(pt) ? [Number(pt[1]), Number(pt[0])] : [Number(pt.lng), Number(pt.lat)]))
    .filter(pair => Number.isFinite(pair[0]) && Number.isFinite(pair[1]) && pair[0] !== 0 && pair[1] !== 0);
}

function emptyFeatureCollection() {
  return { type: 'FeatureCollection', features: [] };
}

export default function RideLiveMap({
  pickupCoords = null,
  dropoffCoords = null,
  driverLocation = null,
  nearbyDrivers = [],
  routeGeometry = null,
  distanceKm = null,
  etaMinutes = null,
  activeVehicle = 'tuk',
  pinMode = 'dropoff',
  searchingDriver = false,
  onChangePinMode,
  onMapPick,
  onRecenterGps,
  gpsBusy = false,
  fullScreen = false
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const markersRef = useRef({
    pickup: null,
    dropoff: null,
    driver: null,
    nearby: []
  });
  const driverAnimRef = useRef({ raf: null, lat: null, lng: null, heading: 0 });
  const latestOverlayDataRef = useRef({});
  const onMapPickRef = useRef(onMapPick);
  const pinModeRef = useRef(pinMode);
  const styleFallbackAppliedRef = useRef(false);

  const [mapStyle, setMapStyle] = useState('streets');
  const [crosshairActive, setCrosshairActive] = useState(false);

  useEffect(() => {
    onMapPickRef.current = onMapPick;
  }, [onMapPick]);

  useEffect(() => {
    pinModeRef.current = pinMode;
  }, [pinMode]);

  function ensureRouteLayers(map) {
    if (!map || !map.isStyleLoaded()) return;

    if (!map.getSource('ary-route-source')) {
      map.addSource('ary-route-source', {
        type: 'geojson',
        data: emptyFeatureCollection()
      });
    }
    if (!map.getLayer('ary-route-casing')) {
      map.addLayer({
        id: 'ary-route-casing',
        type: 'line',
        source: 'ary-route-source',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#ffffff', 'line-width': 8, 'line-opacity': 0.88 }
      });
    }
    if (!map.getLayer('ary-route-line')) {
      map.addLayer({
        id: 'ary-route-line',
        type: 'line',
        source: 'ary-route-source',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#16a34a', 'line-width': 4.8, 'line-opacity': 0.96 }
      });
    }

    if (!map.getSource('ary-approach-source')) {
      map.addSource('ary-approach-source', {
        type: 'geojson',
        data: emptyFeatureCollection()
      });
    }
    if (!map.getLayer('ary-approach-line')) {
      map.addLayer({
        id: 'ary-approach-line',
        type: 'line',
        source: 'ary-approach-source',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#2563eb',
          'line-width': 4,
          'line-dasharray': [2, 2],
          'line-opacity': 0.92
        }
      });
    }
  }

  function syncOverlaySourcesAndMarkers(map) {
    if (!map) return;
    const {
      pickupCoords: pCoords,
      dropoffCoords: dCoords,
      driverLocation: drvLoc,
      nearbyDrivers: nearList,
      routeGeometry: rGeom,
      activeVehicle: veh,
      searchingDriver: isSearching
    } = latestOverlayDataRef.current;

    ensureRouteLayers(map);

    // 1. Pickup marker (with searching pulse ring if searchingDriver)
    if (markersRef.current.pickup) {
      markersRef.current.pickup.remove();
      markersRef.current.pickup = null;
    }
    if (isValidCoord(pCoords)) {
      const el = document.createElement('div');
      el.className = 'ary-ml-pickup-wrap';
      el.innerHTML = `${isSearching ? '<span class="ary-ml-radar-ring"></span>' : ''}<div class="ary-map-pin pickup"><span>P</span></div>`;
      markersRef.current.pickup = new maplibregl.Marker({ element: el, anchor: 'bottom' })
        .setLngLat([Number(pCoords.lng), Number(pCoords.lat)])
        .addTo(map);
    }

    // 2. Dropoff marker
    if (markersRef.current.dropoff) {
      markersRef.current.dropoff.remove();
      markersRef.current.dropoff = null;
    }
    if (isValidCoord(dCoords)) {
      const el = document.createElement('div');
      el.className = 'ary-ml-dropoff-wrap';
      el.innerHTML = '<div class="ary-map-pin dropoff"><span>D</span></div>';
      markersRef.current.dropoff = new maplibregl.Marker({ element: el, anchor: 'bottom' })
        .setLngLat([Number(dCoords.lng), Number(dCoords.lat)])
        .addTo(map);
    }

    // 3. Smooth 60fps interpolated & rotated assigned driver vehicle marker
    if (isValidCoord(drvLoc)) {
      const targetLat = Number(drvLoc.lat);
      const targetLng = Number(drvLoc.lng);
      const targetHeading = Number.isFinite(Number(drvLoc.heading)) ? Number(drvLoc.heading) : driverAnimRef.current.heading;

      if (!markersRef.current.driver) {
        const el = document.createElement('div');
        el.className = 'ary-ml-driver-vehicle';
        el.innerHTML = `<div class="ary-ml-vehicle-rotator" style="transform: rotate(${targetHeading}deg)">${vehicleSvgMarkup(veh, 36)}</div>`;
        markersRef.current.driver = new maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat([targetLng, targetLat])
          .addTo(map);
        driverAnimRef.current = { raf: null, lat: targetLat, lng: targetLng, heading: targetHeading };
      } else {
        const startLat = driverAnimRef.current.lat ?? targetLat;
        const startLng = driverAnimRef.current.lng ?? targetLng;
        const startHeading = driverAnimRef.current.heading ?? targetHeading;
        const markerEl = markersRef.current.driver.getElement();
        const rotator = markerEl.querySelector('.ary-ml-vehicle-rotator');
        if (rotator) {
          rotator.innerHTML = vehicleSvgMarkup(veh, 36);
        }

        if (driverAnimRef.current.raf) cancelAnimationFrame(driverAnimRef.current.raf);
        const startTime = performance.now();
        const duration = 850;
        const tick = (now) => {
          const t = Math.min(1, (now - startTime) / duration);
          const eased = 1 - Math.pow(1 - t, 3);
          const curLat = startLat + (targetLat - startLat) * eased;
          const curLng = startLng + (targetLng - startLng) * eased;
          const deltaAngle = ((targetHeading - startHeading + 540) % 360) - 180;
          const curHeading = startHeading + deltaAngle * eased;
          markersRef.current.driver?.setLngLat([curLng, curLat]);
          if (rotator) rotator.style.transform = `rotate(${curHeading.toFixed(1)}deg)`;
          driverAnimRef.current.lat = curLat;
          driverAnimRef.current.lng = curLng;
          driverAnimRef.current.heading = curHeading;
          if (t < 1) {
            driverAnimRef.current.raf = requestAnimationFrame(tick);
          } else {
            driverAnimRef.current.raf = null;
          }
        };
        driverAnimRef.current.raf = requestAnimationFrame(tick);
      }
    } else if (markersRef.current.driver) {
      if (driverAnimRef.current.raf) cancelAnimationFrame(driverAnimRef.current.raf);
      markersRef.current.driver.remove();
      markersRef.current.driver = null;
    }

    // 4. Nearby online vehicle previews when waiting to book
    for (const m of markersRef.current.nearby) m.remove();
    markersRef.current.nearby = [];
    if (!isValidCoord(drvLoc) && Array.isArray(nearList)) {
      for (const drv of nearList) {
        if (!isValidCoord(drv)) continue;
        const el = document.createElement('div');
        el.className = 'ary-ml-nearby-vehicle';
        const rot = Number.isFinite(Number(drv.heading)) ? Number(drv.heading) : ((Number(drv.lat) * 1000) % 360);
        el.innerHTML = `<div style="transform: rotate(${rot}deg)">${vehicleSvgMarkup(drv.vehicleType || 'tuk', 26)}</div>`;
        const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat([Number(drv.lng), Number(drv.lat)])
          .addTo(map);
        markersRef.current.nearby.push(marker);
      }
    }

    // 5. GeoJSON Route + Approach Polylines
    const routeSource = map.getSource('ary-route-source');
    if (routeSource) {
      const roadPairs = Array.isArray(rGeom) && rGeom.length >= 2
        ? toLngLatPairs(rGeom)
        : isValidCoord(pCoords) && isValidCoord(dCoords)
          ? [[Number(pCoords.lng), Number(pCoords.lat)], [Number(dCoords.lng), Number(dCoords.lat)]]
          : [];
      routeSource.setData(
        roadPairs.length >= 2
          ? { type: 'Feature', geometry: { type: 'LineString', coordinates: roadPairs } }
          : emptyFeatureCollection()
      );
    }

    const approachSource = map.getSource('ary-approach-source');
    if (approachSource) {
      if (isValidCoord(drvLoc) && isValidCoord(pCoords)) {
        approachSource.setData({
          type: 'Feature',
          geometry: {
            type: 'LineString',
            coordinates: [
              [Number(drvLoc.lng), Number(drvLoc.lat)],
              [Number(pCoords.lng), Number(pCoords.lat)]
            ]
          }
        });
      } else {
        approachSource.setData(emptyFeatureCollection());
      }
    }
  }

  // Initialize MapLibre GL map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return undefined;

    const startLng = isValidCoord(pickupCoords) ? Number(pickupCoords.lng) : DEFAULT_CENTER[0];
    const startLat = isValidCoord(pickupCoords) ? Number(pickupCoords.lat) : DEFAULT_CENTER[1];

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: createRasterStyle('osm'),
      center: [startLng, startLat],
      zoom: 14.2,
      pitch: 22,
      bearing: 0,
      attributionControl: false
    });
    mapRef.current = map;

    map.on('style.load', () => {
      syncOverlaySourcesAndMarkers(map);
    });

    map.on('error', () => {
      if (!styleFallbackAppliedRef.current) {
        styleFallbackAppliedRef.current = true;
        map.setStyle(createRasterStyle('osm'));
      }
    });

    map.on('click', (event) => {
      if (typeof onMapPickRef.current === 'function' && event?.lngLat) {
        onMapPickRef.current({
          lat: Number(event.lngLat.lat.toFixed(6)),
          lng: Number(event.lngLat.lng.toFixed(6)),
          target: pinModeRef.current
        });
      }
    });

    const resizeTimer = setTimeout(() => map.resize(), 180);

    return () => {
      clearTimeout(resizeTimer);
      if (driverAnimRef.current.raf) cancelAnimationFrame(driverAnimRef.current.raf);
      map.remove();
      mapRef.current = null;
      markersRef.current = { pickup: null, dropoff: null, driver: null, nearby: [] };
    };
  }, []);

  // Sync map style toggle (Vector/OSM Streets vs Satellite)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (mapStyle === 'satellite') {
      map.setStyle(createRasterStyle('satellite'));
    } else {
      map.setStyle(createRasterStyle('osm'));
    }
  }, [mapStyle]);

  // Sync markers, route polylines & camera framing whenever props update
  useEffect(() => {
    latestOverlayDataRef.current = {
      pickupCoords,
      dropoffCoords,
      driverLocation,
      nearbyDrivers,
      routeGeometry,
      activeVehicle,
      searchingDriver
    };

    const map = mapRef.current;
    if (!map) return;
    syncOverlaySourcesAndMarkers(map);

    const bounds = new maplibregl.LngLatBounds();
    let pointCount = 0;
    if (isValidCoord(pickupCoords)) {
      bounds.extend([Number(pickupCoords.lng), Number(pickupCoords.lat)]);
      pointCount += 1;
    }
    if (isValidCoord(dropoffCoords)) {
      bounds.extend([Number(dropoffCoords.lng), Number(dropoffCoords.lat)]);
      pointCount += 1;
    }
    if (isValidCoord(driverLocation)) {
      bounds.extend([Number(driverLocation.lng), Number(driverLocation.lat)]);
      pointCount += 1;
    }

    if (pointCount >= 2) {
      map.fitBounds(bounds, {
        padding: { top: 64, bottom: 56, left: 48, right: 48 },
        maxZoom: 15.8,
        pitch: isValidCoord(driverLocation) ? 32 : 24,
        duration: 650
      });
    } else if (isValidCoord(driverLocation)) {
      map.easeTo({
        center: [Number(driverLocation.lng), Number(driverLocation.lat)],
        zoom: 15.2,
        pitch: 34,
        duration: 600
      });
    } else if (isValidCoord(pickupCoords)) {
      map.easeTo({
        center: [Number(pickupCoords.lng), Number(pickupCoords.lat)],
        zoom: 14.5,
        pitch: 22,
        duration: 600
      });
    }
  }, [pickupCoords, dropoffCoords, driverLocation, nearbyDrivers, routeGeometry, activeVehicle, searchingDriver]);

  function handleConfirmCenterPin() {
    const map = mapRef.current;
    if (!map || typeof onMapPickRef.current !== 'function') return;
    const center = map.getCenter();
    onMapPickRef.current({
      lat: Number(center.lat.toFixed(6)),
      lng: Number(center.lng.toFixed(6)),
      target: pinModeRef.current
    });
  }

  return (
    <div className={`ary-ride-map-shell ${fullScreen ? 'fullscreen-ride-map' : ''}`}>
      <div className="ary-ride-map-topbar">
        <div className="ary-ride-map-chips">
          {!fullScreen && (
            <>
              <button
                type="button"
                className={`ary-map-mode-chip ${pinMode === 'pickup' ? 'active pickup' : ''}`}
                onClick={() => onChangePinMode?.('pickup')}
              >
                <MapPin size={13} />
                <span>Pickup</span>
              </button>
              <button
                type="button"
                className={`ary-map-mode-chip ${pinMode === 'dropoff' ? 'active dropoff' : ''}`}
                onClick={() => onChangePinMode?.('dropoff')}
              >
                <Navigation size={13} />
                <span>Drop-off</span>
              </button>
            </>
          )}
        </div>

        <div className="ary-ride-map-actions">
          <button
            type="button"
            className={`ary-map-icon-btn ${crosshairActive ? 'active' : ''}`}
            onClick={() => setCrosshairActive(v => !v)}
            title="Pin at map center"
            aria-label="Toggle center crosshair"
          >
            <Crosshair size={15} />
          </button>
          <button
            type="button"
            className="ary-map-icon-btn"
            onClick={() => setMapStyle(s => (s === 'streets' ? 'satellite' : 'streets'))}
            title="Switch map style"
            aria-label="Switch map style"
          >
            <Layers size={15} />
          </button>
          <button
            type="button"
            className="ary-map-icon-btn"
            onClick={onRecenterGps}
            disabled={gpsBusy}
            title="Use current GPS"
            aria-label="Recenter on GPS"
          >
            <Compass size={15} className={gpsBusy ? 'spin' : ''} />
          </button>
        </div>
      </div>

      {/* Uber/PickMe Center Crosshair Pin */}
      {crosshairActive && !isValidCoord(driverLocation) && (
        <div className="ary-map-crosshair-overlay" aria-hidden="true">
          <div className={`ary-crosshair-pin ${pinMode}`}>
            <span className="ary-crosshair-dot" />
          </div>
        </div>
      )}

      <div ref={containerRef} className="ary-ride-leaflet-canvas ary-maplibre-canvas" aria-label="Interactive Sri Lanka live ride map" />

      {(crosshairActive || isValidCoord(driverLocation) || distanceKm) && (
        <div className="ary-ride-map-bottom-bar">
          {crosshairActive && !isValidCoord(driverLocation) && (
            <button
              type="button"
              className={`ary-set-center-pin-btn ${pinMode}`}
              onClick={handleConfirmCenterPin}
            >
              <Crosshair size={13} />
              <span>Set {pinMode === 'pickup' ? 'Pickup' : 'Drop-off'} Here</span>
            </button>
          )}

          {(isValidCoord(driverLocation) || distanceKm) && (
            <div className="ary-ride-map-bottom-pill">
              {isValidCoord(driverLocation) ? (
                <span className="ary-map-pill-live">● Driver Live Tracking{etaMinutes ? ` · ${etaMinutes}m away` : ''}</span>
              ) : (
                <span>
                  <b>{distanceKm} km</b> · ~{etaMinutes || 5} min
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
