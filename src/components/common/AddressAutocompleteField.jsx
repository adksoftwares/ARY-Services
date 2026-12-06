import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MapPin, Map, Navigation, X, Loader2, Compass } from 'lucide-react';
import {
  fetchCurrentLocationAddress,
  getLastDetectedCoordinates,
  resolveCoordinates,
  searchSriLankaLocationsApi,
  SRI_LANKA_PRESET_LOCATIONS
} from '../../utils/location';
import InteractiveMapPicker from '../customer/InteractiveMapPicker';

/**
 * Address input with live Sri Lanka map search autocomplete dropdown,
 * quick GPS detection, and an interactive Leaflet map pin picker modal.
 */
export default function AddressAutocompleteField({
  label,
  value = '',
  onChange,
  onSelectLocation,
  placeholder = 'Search street, landmark, or town...',
  required = false,
  multiline = false,
  rows = 2,
  hint = '',
  initialCoords = null,
  enableGps = true,
  enableMapPicker = true,
  hideIcon = false,
  flat = false,
  disabled = false
}) {
  const inputId = useId();
  const containerRef = useRef(null);
  const fieldRef = useRef(null);
  const debounceRef = useRef(null);
  const requestRef = useRef(0);

  const [suggestions, setSuggestions] = useState([]);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [isLocating, setIsLocating] = useState(false);
  const [localError, setLocalError] = useState('');
  const [mapModalOpen, setMapModalOpen] = useState(false);

  useEffect(() => {
    function handleOutsideClick(event) {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setDropdownOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('touchstart', handleOutsideClick, { passive: true });
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('touchstart', handleOutsideClick);
      if (debounceRef.current) clearTimeout(debounceRef.current);
      requestRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!mapModalOpen) return undefined;
    function onKey(event) {
      if (event.key === 'Escape') setMapModalOpen(false);
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mapModalOpen]);

  function getInstantPresetMatches(cleanQuery) {
    const lower = cleanQuery.trim().toLowerCase();
    return SRI_LANKA_PRESET_LOCATIONS
      .filter(p => !lower || p.name.toLowerCase().includes(lower) || p.city.toLowerCase().includes(lower) || p.query.includes(lower))
      .slice(0, lower ? 8 : 25)
      .map(p => ({
        id: `preset-${p.query}`,
        name: p.name,
        displayName: `${p.name}, Sri Lanka`,
        city: p.city,
        lat: p.coords.lat,
        lng: p.coords.lng
      }));
  }

  function handleInputChange(nextValue) {
    setLocalError('');
    onChange?.(nextValue);

    if (debounceRef.current) clearTimeout(debounceRef.current);
    const requestId = ++requestRef.current;
    const trimmed = String(nextValue || '').trim();

    if (trimmed.length < 2) {
      const presets = getInstantPresetMatches(trimmed);
      setSuggestions(presets);
      setDropdownOpen(presets.length > 0);
      setIsSearching(false);
      return;
    }

    const instantMatches = getInstantPresetMatches(trimmed);
    if (instantMatches.length > 0) {
      setSuggestions(instantMatches);
    }
    setDropdownOpen(true);
    setIsSearching(true);

    debounceRef.current = setTimeout(async () => {
      try {
        const apiResults = await searchSriLankaLocationsApi(trimmed);
        if (requestId !== requestRef.current) return;
        const normalized = Array.isArray(apiResults)
          ? apiResults.filter(item =>
              item &&
              typeof item === 'object' &&
              (item.displayName || item.name) &&
              Number.isFinite(Number(item.lat)) &&
              Number.isFinite(Number(item.lng))
            )
          : [];
        setSuggestions(normalized.length > 0 ? normalized : instantMatches);
      } catch {
        if (requestId === requestRef.current) {
          setSuggestions(instantMatches);
        }
      } finally {
        if (requestId === requestRef.current) {
          setIsSearching(false);
        }
      }
    }, 260);
  }

  function commitSelection(addressText, coords) {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    requestRef.current += 1;
    setLocalError('');
    setDropdownOpen(false);
    setSuggestions([]);
    onChange?.(addressText);
    onSelectLocation?.({
      address: addressText,
      coords: coords || resolveCoordinates(addressText)
    });
  }

  function handleSelectSuggestion(item) {
    const labelText = item.displayName || item.name || '';
    const coords = Number.isFinite(Number(item.lat)) && Number.isFinite(Number(item.lng))
      ? { lat: Number(item.lat), lng: Number(item.lng) }
      : resolveCoordinates(labelText);
    commitSelection(labelText, coords);
  }

  async function handleGpsDetect() {
    if (isLocating || disabled) return;
    setIsLocating(true);
    setLocalError('');
    try {
      const addressText = await fetchCurrentLocationAddress();
      const coords = getLastDetectedCoordinates() || resolveCoordinates(addressText);
      commitSelection(addressText, coords);
    } catch (err) {
      setLocalError(err?.message || 'Could not detect current location.');
    } finally {
      setIsLocating(false);
    }
  }

  const effectiveInitialCoords =
    initialCoords && Number.isFinite(Number(initialCoords.lat)) && Number.isFinite(Number(initialCoords.lng))
      ? { lat: Number(initialCoords.lat), lng: Number(initialCoords.lng) }
      : getLastDetectedCoordinates() || resolveCoordinates(value);

  const sharedInputStyle = {
    width: '100%',
    border: 'none',
    outline: 'none',
    background: 'transparent',
    color: 'var(--color-text, #0f172a)',
    font: 'inherit',
    fontSize: '0.92rem',
    lineHeight: 1.45,
    resize: multiline ? 'vertical' : 'none',
    minWidth: 0
  };

  return (
    <div ref={containerRef} className="ary-address-autocomplete" style={{ position: 'relative', display: 'grid', gap: 6 }}>
      {/* Label + Map & GPS quick pills */}
      {(label || enableMapPicker || enableGps) && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          {label ? (
            <label
              htmlFor={inputId}
              style={{
                fontSize: '0.84rem',
                fontWeight: 700,
                color: 'var(--color-text, #1e293b)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4
              }}
            >
              <span>{label}</span>
              {required && <span style={{ color: '#dc2626' }}>*</span>}
            </label>
          ) : <span />}

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            {enableGps && (
              <button
                type="button"
                onClick={handleGpsDetect}
                disabled={isLocating || disabled}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '4px 9px',
                  borderRadius: 9999,
                  border: '1px solid var(--color-brand-200, #bbf7d0)',
                  background: 'var(--color-brand-50, #f0fdf4)',
                  color: 'var(--color-brand-700, #15803d)',
                  fontSize: '0.73rem',
                  fontWeight: 700,
                  cursor: isLocating ? 'wait' : 'pointer'
                }}
                title="Use current GPS location"
              >
                <Navigation size={11} className={isLocating ? 'spin' : ''} />
                <span>{isLocating ? 'Locating…' : 'GPS'}</span>
              </button>
            )}
            {enableMapPicker && (
              <button
                type="button"
                onClick={() => { setDropdownOpen(false); setMapModalOpen(true); }}
                disabled={disabled}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '4px 9px',
                  borderRadius: 9999,
                  border: '1px solid var(--color-border, #cbd5e1)',
                  background: 'var(--color-surface, #ffffff)',
                  color: 'var(--color-text, #0f172a)',
                  fontSize: '0.73rem',
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
                title="Pick location directly on map"
              >
                <Map size={11} color="#15803d" />
                <span>Pick on Map</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Input Shell */}
      <div
        className={flat ? 'ary-address-flat-shell' : undefined}
        style={{
          display: 'flex',
          alignItems: multiline ? 'flex-start' : 'center',
          gap: 8,
          padding: multiline ? '10px 12px' : flat ? '0 12px' : '0 12px',
          minHeight: multiline ? 76 : flat ? 42 : 44,
          borderRadius: flat ? 12 : 'var(--radius-md, 10px)',
          border: flat ? '1px solid transparent' : '1.5px solid var(--color-border, #cbd5e1)',
          background: flat ? 'var(--ary-flat-input-bg, #f1f5f9)' : 'var(--color-surface, #ffffff)',
          transition: 'border-color 0.15s ease'
        }}
      >
        {!hideIcon && (
          <MapPin
            size={16}
            color="#15803d"
            style={{ flexShrink: 0, marginTop: multiline ? 3 : 0 }}
          />
        )}

        {multiline ? (
          <textarea
            ref={fieldRef}
            id={inputId}
            rows={rows}
            required={required}
            disabled={disabled}
            value={value}
            onChange={e => handleInputChange(e.target.value)}
            onFocus={() => {
              if (String(value || '').trim().length < 2) {
                setSuggestions(getInstantPresetMatches(String(value || '')));
                setDropdownOpen(true);
              } else if (suggestions.length > 0) {
                setDropdownOpen(true);
              }
            }}
            placeholder={placeholder}
            autoComplete="off"
            style={sharedInputStyle}
          />
        ) : (
          <input
            ref={fieldRef}
            id={inputId}
            type="text"
            required={required}
            disabled={disabled}
            value={value}
            onChange={e => handleInputChange(e.target.value)}
            onFocus={() => {
              if (String(value || '').trim().length < 2) {
                setSuggestions(getInstantPresetMatches(String(value || '')));
                setDropdownOpen(true);
              } else if (suggestions.length > 0) {
                setDropdownOpen(true);
              }
            }}
            placeholder={placeholder}
            autoComplete="off"
            style={sharedInputStyle}
          />
        )}

        {isSearching && (
          <Loader2 size={15} className="spin" color="#15803d" style={{ flexShrink: 0, marginTop: multiline ? 3 : 0 }} />
        )}

        {!isSearching && value && !disabled && (
          <button
            type="button"
            onClick={() => {
              onChange?.('');
              setSuggestions([]);
              setDropdownOpen(false);
              fieldRef.current?.focus();
            }}
            aria-label="Clear address"
            style={{
              background: 'none',
              border: 'none',
              padding: 2,
              cursor: 'pointer',
              color: 'var(--color-neutral-400, #94a3b8)',
              display: 'inline-flex',
              alignItems: 'center',
              flexShrink: 0,
              marginTop: multiline ? 2 : 0
            }}
          >
            <X size={15} />
          </button>
        )}
      </div>

      {/* Live Map Suggestions Dropdown (rendered inline in flow so soft-keyboards/modals never clip it) */}
      {dropdownOpen && (
        <div
          role="listbox"
          aria-label="Map address suggestions"
          style={{
            background: 'var(--color-surface, #ffffff)',
            border: '1px solid var(--color-border, #cbd5e1)',
            borderRadius: 'var(--radius-md, 10px)',
            boxShadow: '0 10px 26px rgba(15, 23, 42, 0.14)',
            maxHeight: 230,
            overflowY: 'auto',
            zIndex: 50
          }}
        >
          {isSearching && suggestions.length === 0 ? (
            <div style={{ padding: '12px 14px', fontSize: '0.82rem', color: 'var(--color-neutral-500, #64748b)', display: 'flex', alignItems: 'center', gap: 8 }}>
              <Loader2 size={14} className="spin" color="#15803d" />
              <span>Searching map locations…</span>
            </div>
          ) : suggestions.length > 0 ? (
            suggestions.map((item, idx) => (
              <button
                key={`${item.id || idx}`}
                type="button"
                role="option"
                onMouseDown={e => e.preventDefault()}
                onClick={() => handleSelectSuggestion(item)}
                style={{
                  width: '100%',
                  textAlign: 'left',
                  padding: '10px 12px',
                  border: 'none',
                  borderBottom: '1px solid var(--color-border-subtle, #f1f5f9)',
                  background: 'transparent',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10
                }}
              >
                <MapPin size={15} color="#15803d" style={{ marginTop: 2, flexShrink: 0 }} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: '0.86rem', fontWeight: 700, color: 'var(--color-text, #0f172a)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.name}
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--color-neutral-500, #64748b)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.displayName}
                  </div>
                </div>
              </button>
            ))
          ) : (
            <div style={{ padding: '10px 12px', fontSize: '0.8rem', color: 'var(--color-neutral-500, #64748b)' }}>
              No exact map matches yet — keep typing or pin it directly on the map.
            </div>
          )}

          {enableMapPicker && (
            <button
              type="button"
              onMouseDown={e => e.preventDefault()}
              onClick={() => { setDropdownOpen(false); setMapModalOpen(true); }}
              style={{
                width: '100%',
                textAlign: 'left',
                padding: '10px 12px',
                border: 'none',
                background: 'var(--color-brand-50, #f0fdf4)',
                color: 'var(--color-brand-700, #15803d)',
                fontWeight: 700,
                fontSize: '0.82rem',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 8
              }}
            >
              <Compass size={15} />
              <span>Pin exact spot on Interactive Map…</span>
            </button>
          )}
        </div>
      )}

      {hint && !localError && (
        <small style={{ fontSize: '0.75rem', color: 'var(--color-neutral-500, #64748b)' }}>
          {hint}
        </small>
      )}

      {localError && (
        <small role="alert" style={{ fontSize: '0.76rem', color: '#dc2626', fontWeight: 600 }}>
          {localError}
        </small>
      )}

      {/* High-z-index Portal Map Picker Modal */}
      {mapModalOpen && typeof document !== 'undefined' && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Select Location on Map"
          onClick={() => setMapModalOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 10050,
            background: 'rgba(15, 23, 42, 0.68)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 12
          }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 560,
              maxHeight: '90vh',
              background: 'var(--color-surface, #ffffff)',
              color: 'var(--color-text, #0f172a)',
              borderRadius: 16,
              border: '1px solid var(--color-border-subtle, #e2e8f0)',
              boxShadow: '0 24px 60px rgba(0, 0, 0, 0.35)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden'
            }}
          >
            <div style={{
              padding: '12px 16px',
              borderBottom: '1px solid var(--color-border-subtle, #e2e8f0)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Map size={18} color="#15803d" />
                <b style={{ fontSize: '0.98rem' }}>Fetch Location from Map</b>
              </div>
              <button
                type="button"
                onClick={() => setMapModalOpen(false)}
                aria-label="Close map picker"
                style={{
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  padding: 4,
                  color: 'var(--color-neutral-500, #64748b)',
                  display: 'inline-flex',
                  alignItems: 'center'
                }}
              >
                <X size={18} />
              </button>
            </div>
            <div style={{ padding: 14, overflowY: 'auto' }}>
              <InteractiveMapPicker
                initialCoords={effectiveInitialCoords}
                initialAddress={value}
                onCancel={() => setMapModalOpen(false)}
                onConfirmLocation={(pickedAddress, pickedCoords) => {
                  commitSelection(pickedAddress, pickedCoords);
                  setMapModalOpen(false);
                }}
              />
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
