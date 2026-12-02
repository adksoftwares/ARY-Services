import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Compass, Crosshair, Layers, MapPin, Navigation } from 'lucide-react';

const DEFAULT_CENTER = [7.2906, 80.6337];

function isValidCoord(point) {
  return (
    point &&
    Number.isFinite(Number(point.lat)) &&
    Number.isFinite(Number(point.lng)) &&
    Number(point.lat) !== 0 &&
    Number(point.lng) !== 0
  );
}

function vehicleEmoji(vehicleType) {
  if (vehicleType === 'bike') return '🛵';
  if (vehicleType === 'mini' || vehicleType === 'car') return '🚗';
  if (vehicleType === 'van') return '🚐';
  return '🛺';
}

function getTileConfig(style) {
  if (style === 'satellite') {
    return {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      attribution: '&copy; Esri',
      subdomains: undefined
    };
  }
  const isDark =
    typeof document !== 'undefined' &&
    document.documentElement?.getAttribute('data-theme') === 'dark';
  if (isDark) {
    return {
      url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
      attribution: '&copy; OpenStreetMap &copy; CARTO',
      subdomains: 'abcd'
    };
  }
  return {
    url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
    attribution: '&copy; OpenStreetMap &copy; CARTO',
    subdomains: 'abcd'
  };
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
  onChangePinMode,
  onMapPick,
  onRecenterGps,
  gpsBusy = false,
  fullScreen = false
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const tileRef = useRef(null);
  const layersRef = useRef({
    pickupMarker: null,
    dropoffMarker: null,
    driverMarker: null,
    routeLine: null,
    driverLine: null,
    nearbyGroup: null
  });
  const onMapPickRef = useRef(onMapPick);
  const pinModeRef = useRef(pinMode);

  const [mapStyle, setMapStyle] = useState('voyager');
  const [crosshairActive, setCrosshairActive] = useState(fullScreen);

  useEffect(() => {
    onMapPickRef.current = onMapPick;
  }, [onMapPick]);

  useEffect(() => {
    pinModeRef.current = pinMode;
  }, [pinMode]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return undefined;

    const startLat = isValidCoord(pickupCoords) ? Number(pickupCoords.lat) : DEFAULT_CENTER[0];
    const startLng = isValidCoord(pickupCoords) ? Number(pickupCoords.lng) : DEFAULT_CENTER[1];

    const map = L.map(containerRef.current, {
      center: [startLat, startLng],
      zoom: 15,
      zoomControl: false
    });
    mapRef.current = map;

    const cfg = getTileConfig('voyager');
    const tile = L.tileLayer(cfg.url, {
      maxZoom: 19,
      subdomains: cfg.subdomains || 'abc',
      attribution: cfg.attribution
    });
    tile.on('tileerror', () => {
      // Fallback cleanly to standard OSM tiles if Voyager CDN is unreachable
      if (tileRef.current && tile._url !== 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png') {
        tile.setUrl('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png');
      }
    });
    tile.addTo(map);
    tileRef.current = tile;

    layersRef.current.nearbyGroup = L.layerGroup().addTo(map);

    map.on('click', event => {
      if (typeof onMapPickRef.current === 'function') {
        onMapPickRef.current({
          lat: Number(event.latlng.lat.toFixed(6)),
          lng: Number(event.latlng.lng.toFixed(6)),
          target: pinModeRef.current
        });
      }
    });

    const resizeTimer = setTimeout(() => {
      map.invalidateSize();
    }, 180);

    return () => {
      clearTimeout(resizeTimer);
      map.remove();
      mapRef.current = null;
      tileRef.current = null;
      layersRef.current = {
        pickupMarker: null,
        dropoffMarker: null,
        driverMarker: null,
        routeLine: null,
        driverLine: null,
        nearbyGroup: null
      };
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (tileRef.current) map.removeLayer(tileRef.current);
    const cfg = getTileConfig(mapStyle);
    const nextTile = L.tileLayer(cfg.url, {
      maxZoom: 19,
      subdomains: cfg.subdomains || 'abc',
      attribution: cfg.attribution
    });
    nextTile.on('tileerror', () => {
      if (nextTile._url !== 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png') {
        nextTile.setUrl('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png');
      }
    });
    nextTile.addTo(map);
    tileRef.current = nextTile;
  }, [mapStyle]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const layers = layersRef.current;
    const boundsPoints = [];

    if (layers.pickupMarker) {
      map.removeLayer(layers.pickupMarker);
      layers.pickupMarker = null;
    }
    if (isValidCoord(pickupCoords)) {
      const pLat = Number(pickupCoords.lat);
      const pLng = Number(pickupCoords.lng);
      boundsPoints.push([pLat, pLng]);
      layers.pickupMarker = L.marker([pLat, pLng], {
        icon: L.divIcon({
          className: 'ary-ride-pin-icon',
          html: '<div class="ary-map-pin pickup"><span>P</span></div>',
          iconSize: [30, 30],
          iconAnchor: [15, 15]
        })
      }).addTo(map);
    }

    if (layers.dropoffMarker) {
      map.removeLayer(layers.dropoffMarker);
      layers.dropoffMarker = null;
    }
    if (isValidCoord(dropoffCoords)) {
      const dLat = Number(dropoffCoords.lat);
      const dLng = Number(dropoffCoords.lng);
      boundsPoints.push([dLat, dLng]);
      layers.dropoffMarker = L.marker([dLat, dLng], {
        icon: L.divIcon({
          className: 'ary-ride-pin-icon',
          html: '<div class="ary-map-pin dropoff"><span>D</span></div>',
          iconSize: [30, 30],
          iconAnchor: [15, 15]
        })
      }).addTo(map);
    }

    if (layers.routeLine) {
      map.removeLayer(layers.routeLine);
      layers.routeLine = null;
    }
    const validRoute = Array.isArray(routeGeometry) && routeGeometry.length >= 2
      ? routeGeometry
      : isValidCoord(pickupCoords) && isValidCoord(dropoffCoords)
        ? [
            [Number(pickupCoords.lat), Number(pickupCoords.lng)],
            [Number(dropoffCoords.lat), Number(dropoffCoords.lng)]
          ]
        : null;

    if (validRoute) {
      layers.routeLine = L.polyline(validRoute, {
        color: '#15803d',
        weight: 5,
        opacity: 0.92,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(map);
    }

    if (layers.driverMarker) {
      map.removeLayer(layers.driverMarker);
      layers.driverMarker = null;
    }
    if (layers.driverLine) {
      map.removeLayer(layers.driverLine);
      layers.driverLine = null;
    }
    if (isValidCoord(driverLocation)) {
      const drLat = Number(driverLocation.lat);
      const drLng = Number(driverLocation.lng);
      boundsPoints.push([drLat, drLng]);
      layers.driverMarker = L.marker([drLat, drLng], {
        icon: L.divIcon({
          className: 'ary-ride-driver-icon',
          html: `<div class="ary-map-driver-beacon"><span>${vehicleEmoji(activeVehicle)}</span></div>`,
          iconSize: [38, 38],
          iconAnchor: [19, 19]
        })
      }).addTo(map);

      if (isValidCoord(pickupCoords)) {
        layers.driverLine = L.polyline(
          [
            [drLat, drLng],
            [Number(pickupCoords.lat), Number(pickupCoords.lng)]
          ],
          {
            color: '#ea580c',
            weight: 3.5,
            dashArray: '7, 7',
            opacity: 0.88
          }
        ).addTo(map);
      }
    }

    if (layers.nearbyGroup) {
      layers.nearbyGroup.clearLayers();
      if (!isValidCoord(driverLocation) && Array.isArray(nearbyDrivers)) {
        for (const drv of nearbyDrivers) {
          if (!isValidCoord(drv)) continue;
          L.marker([Number(drv.lat), Number(drv.lng)], {
            icon: L.divIcon({
              className: 'ary-ride-nearby-icon',
              html: `<div class="ary-map-nearby-chip">${vehicleEmoji(drv.vehicleType)}</div>`,
              iconSize: [28, 28],
              iconAnchor: [14, 14]
            })
          }).addTo(layers.nearbyGroup);
        }
      }
    }

    if (boundsPoints.length >= 2) {
      map.fitBounds(boundsPoints, { padding: [52, 52], maxZoom: 16 });
    } else if (boundsPoints.length === 1) {
      map.setView(boundsPoints[0], 15, { animate: true });
    }
  }, [pickupCoords, dropoffCoords, driverLocation, nearbyDrivers, routeGeometry, activeVehicle]);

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
        </div>

        <div className="ary-ride-map-actions">
          <button
            type="button"
            className={`ary-map-icon-btn ${crosshairActive ? 'active' : ''}`}
            onClick={() => setCrosshairActive(v => !v)}
            title="Toggle center crosshair pin"
            aria-label="Toggle center crosshair"
          >
            <Crosshair size={15} />
          </button>
          <button
            type="button"
            className="ary-map-icon-btn"
            onClick={() => setMapStyle(s => (s === 'voyager' ? 'satellite' : 'voyager'))}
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

      <div ref={containerRef} className="ary-ride-leaflet-canvas" aria-label="Interactive Sri Lanka live ride map" />

      <div className="ary-ride-map-bottom-bar">
        {crosshairActive && !isValidCoord(driverLocation) && (
          <button
            type="button"
            className={`ary-set-center-pin-btn ${pinMode}`}
            onClick={handleConfirmCenterPin}
          >
            <Crosshair size={13} />
            <span>Set {pinMode === 'pickup' ? 'Pickup' : 'Drop-off'} at Map Pin</span>
          </button>
        )}

        <div className="ary-ride-map-bottom-pill">
          {isValidCoord(driverLocation) ? (
            <span className="ary-map-pill-live">● Driver Live GPS Tracking Active</span>
          ) : distanceKm ? (
            <span>
              <b>{distanceKm} km</b> · ~{etaMinutes || 5} min trip
            </span>
          ) : (
            <span>
              {Array.isArray(nearbyDrivers) && nearbyDrivers.length > 0
                ? `${nearbyDrivers.length} drivers nearby`
                : 'Drag map or tap to set pin'}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
