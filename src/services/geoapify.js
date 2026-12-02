'use strict';
// Address validation and reverse/IP geolocation via Geoapify API (key stays server-side).
const cfg = require('../config/env');

const TIMEOUT_MS = 6500;
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function extractPlace(p) {
  if (!p) return null;
  const lineParts = [p.housenumber, p.street || p.address_line1, p.suburb || p.district || p.neighbourhood].filter(Boolean);
  const city = p.city || p.town || p.village || p.county || p.state_district || '';
  const state = p.state || p.region || '';
  const pin = String(p.postcode || '').replace(/\s+/g, '').slice(0, 10);
  const line1 = lineParts.join(', ') || p.address_line1 || p.name || city || '';
  return {
    line1: String(line1).slice(0, 160),
    city: String(city).slice(0, 60),
    state: String(state).slice(0, 60),
    pin,
    country: p.country || '',
    countryCode: (p.country_code || '').toUpperCase(),
    formatted: p.formatted || [line1, city, state, pin].filter(Boolean).join(', '),
    lat: Number.isFinite(p.lat) ? p.lat : null,
    lon: Number.isFinite(p.lon) ? p.lon : null,
    confidence: p.rank && Number.isFinite(p.rank.confidence) ? p.rank.confidence : 0,
  };
}

async function fetchJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: 'application/json' } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(j.message || `Geoapify error (${r.status})`);
    err.status = r.status >= 400 && r.status < 500 ? 400 : 502;
    throw err;
  }
  return j;
}

async function reverse(lat, lon) {
  if (!cfg.geoapifyConfigured) throw Object.assign(new Error('Location service is not configured'), { status: 503 });
  const la = Number(lat), lo = Number(lon);
  if (!Number.isFinite(la) || !Number.isFinite(lo) || la < -90 || la > 90 || lo < -180 || lo > 180) {
    throw Object.assign(new Error('Invalid latitude or longitude coordinates'), { status: 400 });
  }
  const url = `${cfg.geoapify.apiBase}/geocode/reverse?lat=${encodeURIComponent(la)}&lon=${encodeURIComponent(lo)}&format=json&apiKey=${encodeURIComponent(cfg.geoapify.apiKey)}`;
  const j = await fetchJson(url);
  const top = j.results && j.results[0];
  if (!top) throw Object.assign(new Error('Could not resolve an address for those coordinates'), { status: 404 });
  return { ...extractPlace(top), source: 'gps' };
}

async function ipLookup(rawIp) {
  if (!cfg.geoapifyConfigured) throw Object.assign(new Error('Location service is not configured'), { status: 503 });
  const cleanIp = String(rawIp || '').split(',')[0].trim();
  const isPrivate = !cleanIp || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1|fe80:)/i.test(cleanIp);
  const ipParam = isPrivate ? '' : `&ip=${encodeURIComponent(cleanIp)}`;
  const url = `${cfg.geoapify.apiBase}/ipinfo?apiKey=${encodeURIComponent(cfg.geoapify.apiKey)}${ipParam}`;
  const j = await fetchJson(url);
  const loc = j.location || {};
  if (Number.isFinite(loc.latitude) && Number.isFinite(loc.longitude)) {
    try {
      const rev = await reverse(loc.latitude, loc.longitude);
      return { ...rev, source: 'ip' };
    } catch (_) { /* fall back to ipinfo fields */ }
  }
  return {
    line1: '',
    city: (j.city && j.city.name) || '',
    state: (j.state && j.state.name) || '',
    pin: '',
    country: (j.country && j.country.name) || '',
    countryCode: (j.country && j.country.iso_code) || '',
    formatted: [j.city && j.city.name, j.state && j.state.name, j.country && j.country.name].filter(Boolean).join(', '),
    lat: loc.latitude || null,
    lon: loc.longitude || null,
    source: 'ip',
  };
}

function isPinFormatServiceable(pin) {
  const clean = String(pin || '').trim().replace(/\s+/g, '');
  if (clean.length < 4 || clean.length > 10) return false;
  if (/^(\d)\1{3,}$/.test(clean) || /^0\d{5}$/.test(clean)) return false;
  return true;
}

async function validateAddress({ line1, city, state, pin }) {
  if (!isPinFormatServiceable(pin)) {
    return { valid: false, reason: `PIN code "${pin}" is not serviceable for delivery. Orders cannot be placed for unserviceable pin codes.` };
  }
  if (!cfg.geoapifyConfigured) return { valid: true, skipped: true, normalized: null };
  const q = [line1, city, state, pin].filter(Boolean).join(', ');
  const url = `${cfg.geoapify.apiBase}/geocode/search?text=${encodeURIComponent(q)}&format=json&limit=5&apiKey=${encodeURIComponent(cfg.geoapify.apiKey)}`;
  const j = await fetchJson(url);
  const results = Array.isArray(j.results) ? j.results : [];
  if (!results.length) {
    return { valid: false, reason: `PIN "${pin}" or address is not serviceable — verify your street, city, state, and postal code.` };
  }

  const nCity = norm(city), nState = norm(state), nPin = norm(pin);
  let best = null;
  for (const r of results) {
    const place = extractPlace(r);
    const hay = norm(`${r.formatted || ''} ${r.city || ''} ${r.town || ''} ${r.village || ''} ${r.county || ''} ${r.state_district || ''} ${r.state || ''} ${r.postcode || ''}`);
    const cityOk = nCity.length >= 2 && (hay.includes(nCity) || nCity.includes(norm(place.city)) && norm(place.city).length >= 3);
    const pinOk = nPin.length >= 4 && (norm(r.postcode || '').includes(nPin) || hay.includes(nPin));
    const stateOk = nState.length >= 2 && (hay.includes(nState) || norm(r.state_code || '') === nState);
    const score = (cityOk ? 2 : 0) + (pinOk ? 2 : 0) + (stateOk ? 1 : 0) + (place.confidence || 0);
    if (!best || score > best.score) best = { place, cityOk, pinOk, stateOk, score };
  }

  // Must match serviceable postal code & city with reasonable confidence
  const p = best.place;
  const conf = p.confidence || 0;
  if (!best.cityOk && !best.pinOk) {
    return { valid: false, reason: `PIN code "${pin}" / city "${city}" is not serviceable. Order cannot be placed.` };
  }
  if (!best.pinOk && p.pin && nPin && p.pin.slice(0, 3) !== nPin.slice(0, 3)) {
    return { valid: false, reason: `PIN code "${pin}" is not serviceable for ${p.city || city} (${p.pin}). Order cannot be placed.` };
  }
  if (conf < 0.25 && !best.cityOk) {
    return { valid: false, reason: 'Address & PIN serviceability check failed — enter a valid serviceable street, city, state, and PIN code.' };
  }
  return { valid: true, normalized: p, matchScore: best.score };
}

module.exports = { reverse, ipLookup, validateAddress, isPinFormatServiceable };
