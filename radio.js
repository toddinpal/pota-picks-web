export const REPORT_WINDOW = 20 * 60_000;
export const SPOT_WINDOW = 30 * 60_000;
export const REPORT_SOURCES = { psk: 'PSK Reporter', rbn: 'Reverse Beacon Network', cluster: 'DX Cluster', wsprnet: 'WSPRnet' };
export const ANTENNA_RATINGS = { strong: 6, usable: 0, marginal: -8 };
export const BANDS = [
  ['2190m', 135.7, 137.8], ['630m', 472, 479], ['160m', 1800, 2000], ['80m', 3500, 4000],
  ['60m', 5250, 5450], ['40m', 7000, 7300], ['30m', 10100, 10150], ['20m', 14000, 14350],
  ['17m', 18068, 18168], ['15m', 21000, 21450], ['12m', 24890, 24990], ['10m', 28000, 29700],
  ['6m', 50000, 54000], ['4m', 69000, 70500], ['2m', 144000, 148000],
  ['1.25m', 219000, 225000], ['70cm', 420000, 450000], ['33cm', 902000, 928000], ['23cm', 1240000, 1300000],
];
const clamp = (number, min, max) => Math.max(min, Math.min(max, number));
const radians = (degrees) => degrees * Math.PI / 180;
const degrees = (rad) => rad * 180 / Math.PI;
const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const gridBases = [18, 10, 24, 10, 24];
const gridFormat = /^[A-R]{2}[0-9]{2}(?:[A-X]{2}(?:[0-9]{2}(?:[A-X]{2})?)?)?$/;

export function stationCallsign(value) {
  const call = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return call.length <= 24 && /^(?=.*[A-Z])(?=.*\d)[A-Z0-9]+(?:[/-][A-Z0-9]+)*$/.test(call) ? call : '';
}

export function readGrid(value) {
  const grid = String(value ?? '').trim().toUpperCase();
  if (!gridFormat.test(grid)) return null;
  let lon = -180;
  let lat = -90;
  let width = 360;
  let height = 180;
  for (let pair = 0; pair < grid.length / 2; pair += 1) {
    width /= gridBases[pair];
    height /= gridBases[pair];
    const alphabet = pair % 2 ? '0123456789' : alpha;
    lon += alphabet.indexOf(grid[pair * 2]) * width;
    lat += alphabet.indexOf(grid[pair * 2 + 1]) * height;
  }
  return { grid, lat: lat + height / 2, lon: lon + width / 2 };
}

export function makeGrid(lat, lon) {
  let x = clamp(lon + 180, 0, 360 - 1e-9) / 360;
  let y = clamp(lat + 90, 0, 180 - 1e-9) / 180;
  return gridBases.slice(0, 3).map((base, pair) => {
    x *= base;
    y *= base;
    const col = Math.floor(x);
    const row = Math.floor(y);
    x -= col;
    y -= row;
    const alphabet = pair % 2 ? '0123456789' : alpha;
    return alphabet[col] + alphabet[row];
  }).join('');
}

export function distance(a, b) {
  const dl = radians(b.lon - a.lon);
  const dp = radians(b.lat - a.lat);
  const h = Math.sin(dp / 2) ** 2 + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dl / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(clamp(h, 0, 1)));
}

function bearing(a, b) {
  const lon = radians(b.lon - a.lon);
  const aLat = radians(a.lat);
  const bLat = radians(b.lat);
  return (degrees(Math.atan2(Math.sin(lon) * Math.cos(bLat),
    Math.cos(aLat) * Math.sin(bLat) - Math.sin(aLat) * Math.cos(bLat) * Math.cos(lon))) + 360) % 360;
}

function midpoint(a, b) {
  const dl = radians(b.lon - a.lon);
  const x = Math.cos(radians(a.lat)) + Math.cos(radians(b.lat)) * Math.cos(dl);
  const y = Math.cos(radians(b.lat)) * Math.sin(dl);
  const z = Math.sin(radians(a.lat)) + Math.sin(radians(b.lat));
  const lon = a.lon + degrees(Math.atan2(y, x));
  return { lat: degrees(Math.atan2(z, Math.hypot(x, y))), lon: ((lon + 540) % 360) - 180 };
}

function sunlight(point, now) {
  const utc = new Date(now);
  const day = Math.floor((now - Date.UTC(utc.getUTCFullYear(), 0, 0)) / 86_400_000);
  const declination = radians(23.44) * Math.sin(2 * Math.PI * (day - 81) / 365.25);
  const solarHour = utc.getUTCHours() + utc.getUTCMinutes() / 60 + point.lon / 15;
  const sinElevation = Math.sin(radians(point.lat)) * Math.sin(declination)
    + Math.cos(radians(point.lat)) * Math.cos(declination) * Math.cos(radians((solarHour - 12) * 15));
  return clamp((sinElevation + 0.10) / 0.28, 0, 1);
}

export function utcTime(value) {
  if (typeof value !== 'string' || !value.trim()) return NaN;
  const time = value.trim();
  return Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/i.test(time) ? time : time + 'Z');
}

function number(value) {
  return typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
}

export const bandAt = (khz) => BANDS.find(([, low, high]) => khz >= low && khz <= high)?.[0] ?? 'Other';
export const modeOf = (value) => {
  const mode = String(value ?? '').trim().toUpperCase();
  return ['USB', 'LSB', 'PHONE'].includes(mode) ? 'SSB' : mode || 'UNKNOWN';
};
const callKey = (call) => call.toUpperCase().replace(/\/(P|M|QRP|PORTABLE)$/, '');
const parkId = /^[A-Z0-9]+-\d+$/;

export function activeSpots(rows, now) {
  const latest = new Map();
  const ended = new Map();
  for (const row of rows ?? []) {
    if (!row || row.invalid) continue;
    const call = String(row.activator ?? '').trim().toUpperCase();
    const ref = String(row.reference ?? '').trim().toUpperCase();
    const time = utcTime(row.spotTime);
    if (!call || !parkId.test(ref) || !Number.isFinite(time) || time > now + 2 * 60_000 || now - time >= SPOT_WINDOW) continue;
    const refs = [...new Set([ref, ...String(row.otherReferences ?? '').toUpperCase().split(/[\s,;]+/).filter((id) => parkId.test(id))])];
    const khz = number(row.frequency);
    const band = bandAt(khz);
    const mode = modeOf(row.mode);
    const qrt = /^\s*(?:\[[^\]]+\]\s*)?QRT\b/i.test(String(row.comments ?? ''));
    if (qrt) {
      for (const park of refs) {
        const key = callKey(call) + ':' + park;
        ended.set(key, Math.max(ended.get(key) ?? -Infinity, time));
      }
      continue;
    }
    if (!(khz > 0 && Number.isFinite(khz))) continue;
    const lat = number(row.latitude);
    const lon = number(row.longitude);
    const point = Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : readGrid(row.grid6) ?? readGrid(row.grid4);
    const spot = {
      id: String(row.spotId ?? [call, ref, band, mode, time].join('-')), call, ref, refs, time, khz, band, mode, point,
      name: String(row.name || row.parkName || ref), region: String(row.locationDesc ?? ''),
      comments: String(row.comments ?? ''),
    };
    const key = [callKey(call), ref, mode, band === 'Other' ? khz : band].join(':');
    const previous = latest.get(key);
    if (!previous || time > previous.time) latest.set(key, spot);
  }
  // A QRT on any frequency ends older spots for that station at the same activation.
  return [...latest.values()].filter((spot) =>
    spot.refs.every((ref) => (ended.get(callKey(spot.call) + ':' + ref) ?? -Infinity) < spot.time));
}

export function parseReception(raw) {
  const from = readGrid(raw?.sl);
  const to = readGrid(raw?.rl);
  const time = number(raw?.t_tx ?? raw?.t) * 1000;
  const call = String(raw?.sc ?? '').trim().toUpperCase();
  const receiver = String(raw?.rc ?? '').trim().toUpperCase();
  const khz = number(raw?.f) / 1000;
  const band = String(raw?.b ?? '').trim().toLowerCase() || bandAt(khz);
  if (!from || !to || !call || !receiver || !Number.isFinite(time) || !(khz > 0) || !Number.isFinite(khz)) return null;
  return {
    id: String(raw.sq ?? [call, receiver, time, khz].join(':')), time, from, to, call, receiver,
    callKey: callKey(call), khz, band, mode: modeOf(raw.md), snr: number(raw.rp), source: 'psk',
  };
}

export function parseWsprNetReports(data) {
  const rows = Array.isArray(data?.data) ? data.data : [];
  return rows.flatMap((raw) => {
    const report = parseReception({ ...raw, md: 'WSPR' });
    if (!report || report.callKey === callKey(report.receiver)) return [];
    return [{ ...report, id: 'wsprnet:' + report.id, source: 'wsprnet', powerDbm: number(raw.pw) }];
  });
}

export function parseHamQthReports(source, data, fetchedAt) {
  const rows = Array.isArray(data?.spots) ? data.spots : [];
  const locationRows = Array.isArray(data?.locations) ? data.locations : [];
  const locations = new Map(locationRows.filter((location) => typeof location?.call === 'string')
    .map((location) => [location.call.trim().toUpperCase(), location]));
  function locator(call, accuracy) {
    const location = locations.get(call);
    return location?.source === accuracy ? readGrid(location.grid) : null;
  }

  const reports = [];
  for (const spot of rows) {
    if (!spot) continue;
    const call = String(spot.dxcall ?? '').trim().toUpperCase();
    const khz = number(spot.freq);
    const age = number(spot.age);
    const time = source === 'rbn' ? fetchedAt - age * 1000 : utcTime(spot.time);
    const mode = modeOf(spot.mode);
    if (!call || !(khz > 0 && Number.isFinite(khz)) || !Number.isFinite(time)) continue;
    if (source === 'rbn' ? age < 0 || !Array.isArray(spot.skimmers) : mode !== 'SSB') continue;
    const band = bandAt(khz);
    // A callbook home grid cannot place a portable transmitter.
    const from = call.includes('/') ? null : locator(call, 'callbook');
    const receivers = source === 'rbn' ? spot.skimmers : [{ call: spot.spotter }];
    for (const item of receivers) {
      const receiver = String(item?.call ?? '').trim().toUpperCase();
      const to = locator(receiver, source === 'rbn' ? 'skimmer' : 'callbook');
      if (!to || receiver.endsWith('-#') || callKey(call) === callKey(receiver)) continue;
      reports.push({
        id: [source, call, receiver, mode, khz].join(':'), source, call, callKey: callKey(call), receiver,
        from, to, khz, band, mode, time, snr: number(item.snr),
        comment: source === 'cluster' ? String(spot.comment ?? '').trim().slice(0, 140) : '',
      });
    }
  }
  return reports;
}

function latestReading(feed, key, maxAge, now) {
  let latest = null;
  for (const row of feed?.data ?? []) {
    const time = utcTime(row?.time_tag);
    const value = number(row?.[key]);
    if (!Number.isFinite(time) || !Number.isFinite(value) || value < 0 || (key === 'Kp' && value > 9)) continue;
    if (time <= now + 5 * 60_000 && now - time <= maxAge && (!latest || time > latest.time)) latest = { time, value, stale: feed.stale };
  }
  return latest;
}

export function readConditions(feeds, now) {
  return {
    kp: latestReading(feeds?.[0], 'Kp', 6 * 3_600_000, now),
    flux: latestReading(feeds?.[1], 'flux', 48 * 3_600_000, now),
  };
}

export function localActivity(reports, station, now) {
  const byBand = new Map();
  if (!station) return byBand;
  const grid = station.grid.slice(0, 4);
  for (const report of reports) {
    if (now - report.time > REPORT_WINDOW || report.time > now + 60_000) continue;
    const inGrid = report.to.grid.startsWith(grid);
    const radius = report.source === 'psk' || report.source === 'wsprnet' ? 0 : report.khz >= 50_000 ? 100 : 500;
    const receiverKm = inGrid || !radius ? 0 : distance(station, report.to);
    const inbound = inGrid || (radius > 0 && receiverKm <= radius);
    const fromGrid = report.from?.grid.startsWith(grid);
    const senderKm = !inbound && radius && report.from && !fromGrid ? distance(station, report.from) : 0;
    const outbound = !inbound && (fromGrid || (radius > 0 && report.from && senderKm <= radius));
    if (!inbound && !outbound) continue;
    if (!byBand.has(report.band)) byBand.set(report.band, []);
    const nearbyWeight = radius ? 1 - 0.6 * (inbound ? receiverKm : senderKm) / radius : 1;
    byBand.get(report.band).push({ report, inbound, inGrid, nearbyWeight, remote: inbound ? report.from : report.to });
  }
  return byBand;
}

function pathEstimate(spot, station, km, conditions, now) {
  if (spot.khz >= 50_000) {
    if (km <= 80) return { weight: 24 - km * 0.17, label: 'Short local path' };
    return { weight: km <= 250 ? 7 : -13, label: km <= 250 ? 'Extended VHF/UHF path' : 'Long VHF/UHF path' };
  }
  const sun = sunlight(midpoint(station, spot.point), now);
  const flux = conditions?.flux?.stale ? undefined : conditions?.flux?.value;
  const kp = conditions?.kp?.stale ? undefined : conditions?.kp?.value;
  const mhz = spot.khz / 1000;
  let weight;
  let label;
  if (mhz < 5.5) {
    weight = 10 + (1 - sun) * 9 - clamp((km - 450) / 260, 0, 14);
    label = sun < 0.4 ? 'Lower band after dark' : 'Lower-band path';
  } else if (mhz < 11) {
    weight = 16 + (1 - sun) * 4 - clamp((km - 1400) / 420, 0, 13);
    label = 'Lower HF path';
  } else {
    const distanceFit = clamp((km - 110) / (mhz > 21 ? 1150 : 580), 0, 1);
    const fluxAdjustment = flux === undefined ? 0 : clamp((flux - 115) / 12, -5, 7);
    weight = 5 + 13 * distanceFit + 10 * sun - (mhz > 18 ? 14 * (1 - sun) : 5 * (1 - sun))
      + fluxAdjustment * (mhz > 18 ? 1 : 0.5) - clamp((km - 2600) / 650, 0, 10);
    if (km < 250) weight -= mhz > 18 ? 11 : 7;
    label = km < 250 ? 'Possible HF skip zone' : sun >= 0.45 ? 'Daylit HF path' : 'HF path after dark';
  }
  if (kp !== undefined) weight -= clamp(kp - 3, 0, 6) * (Math.abs(station.lat) + Math.abs(spot.point.lat) > 95 ? 2.1 : 1.2);
  return { weight, label };
}

function compareSignalReports(a, b) {
  const aSnr = Number.isFinite(a.snr) ? a.snr : -Infinity;
  const bSnr = Number.isFinite(b.snr) ? b.snr : -Infinity;
  return aSnr === bSnr ? b.time - a.time : bSnr - aSnr;
}

function reportExamples(orderedPaths, groupKey) {
  const groups = new Map();
  for (const { report } of orderedPaths) {
    const key = groupKey(report);
    if (!groups.has(key)) groups.set(key, report);
  }
  const examples = new Set(groups.values());
  for (const { report } of orderedPaths) {
    if (examples.size >= 3) break;
    examples.add(report);
  }
  return [...examples];
}

function heardEvidence(spot, activity, now, ownCall) {
  const sameCall = callKey(spot.call);
  let direct = 0;
  let corridor = 0;
  const receivers = new Map();
  const paths = new Set();
  const regionalReports = new Map();
  const comparePaths = (a, b) => b.weight - a.weight || compareSignalReports(a.report, b.report);
  const compareDirect = (a, b) => Number(b.own) - Number(a.own) || Number(a.report.source === 'cluster') - Number(b.report.source === 'cluster')
    || Number(b.inGrid) - Number(a.inGrid) || compareSignalReports(a.report, b.report);
  const radius = spot.khz >= 50_000 ? 90 : 600;
  for (const { report, inbound, inGrid, nearbyWeight, remote } of activity ?? []) {
    const separation = remote ? distance(spot.point, remote) : Infinity;
    const fresh = 1 - 0.55 * clamp((now - report.time) / REPORT_WINDOW, 0, 1);
    const beacon = report.mode === 'WSPR';
    const sameMode = !beacon && report.mode === spot.mode;
    const sourceWeight = (report.source === 'cluster' ? 0.52 : beacon ? 0.9 : 1) * nearbyWeight;
    const own = Boolean(ownCall && inbound && inGrid && report.receiver === ownCall && report.source !== 'cluster');
    const fromActivator = inbound && report.callKey === sameCall && sameMode
      && Math.abs(report.khz - spot.khz) <= (spot.mode === 'CW' ? 1.5 : 3.5) && (!remote || separation <= 170)
      && report.time >= spot.time - 8 * 60_000;
    if (fromActivator) {
      const snrBonus = Number.isFinite(report.snr) ? clamp((report.snr + 19) / 5, -2, 4) : 0;
      const weight = (25 * fresh + snrBonus) * sourceWeight * (own ? 1.35 : 1);
      direct = Math.max(direct, weight);
      const candidate = { report, weight, inGrid, own };
      const previous = receivers.get(report.receiver);
      if (!previous || compareDirect(candidate, previous) < 0) receivers.set(report.receiver, candidate);
    } else if (separation <= radius) {
      const modeWeight = sameMode ? 1 : 0.55;
      const weight = (13 - 9 * separation / radius) * fresh * modeWeight * (inbound ? 1 : 0.78) * sourceWeight * (own ? 1.3 : 1);
      corridor = Math.max(corridor, weight);
      const key = [report.call, report.receiver, report.mode, report.source].join(':');
      const candidate = { report, weight };
      const previous = regionalReports.get(key);
      if (!previous || comparePaths(candidate, previous) < 0) regionalReports.set(key, candidate);
      if (sameMode) paths.add(inbound ? report.call : report.receiver);
    }
  }
  const regionalWeight = corridor + Math.min(paths.size, 4);
  if (receivers.size) {
    const matches = [...receivers.values()].sort(compareDirect);
    const heard = matches.filter(({ report }) => report.source !== 'cluster');
    const label = heard.some(({ own }) => own) ? 'Your station heard the activator' : heard.length
      ? heard.some(({ inGrid }) => inGrid) ? 'Activator heard in your grid' : 'Activator heard near your grid'
      : 'Activator spotted near your grid';
    return {
      weight: Math.max(direct + Math.min(receivers.size - 1, 4) * 2, regionalWeight),
      label, kind: 'direct',
      detail: receivers.size + (receivers.size === 1 ? ' reporting station' : ' reporting stations'),
      reports: reportExamples(matches, (report) => report.source),
    };
  }
  if (corridor > 0) return {
    weight: regionalWeight,
    kind: 'regional',
    label: 'Similar path on ' + spot.band,
    detail: paths.size ? 'Same-mode path evidence' : 'Other-mode path evidence',
    reports: reportExamples([...regionalReports.values()].sort(comparePaths), (report) => report.mode + ':' + report.source),
  };
  return null;
}

export function rankSpots(spots, station, activity, conditions, now, profile) {
  const ownCall = stationCallsign(profile?.call);
  return spots.map((spot) => {
    const age = Math.max(0, (now - spot.time) / 60_000);
    if (!station || !spot.point) return { ...spot, age, score: null, label: station ? 'Park location unavailable' : 'Set your station location' };
    const km = distance(station, spot.point);
    const azimuth = bearing(station, spot.point);
    const path = pathEstimate(spot, station, km, conditions, now);
    const evidence = heardEvidence(spot, activity.get(spot.band), now, ownCall);
    const rating = profile?.ratings?.[spot.band];
    const gain = profile?.gains?.[spot.band];
    // An installation-specific rating takes precedence over published or entered gain.
    const antennaPoints = Object.hasOwn(ANTENNA_RATINGS, rating) ? ANTENNA_RATINGS[rating]
      : Number.isFinite(gain) ? clamp(Math.round(gain * 1.5), -8, 8) : 0;
    const score = Math.round(clamp(21 + 26 * (1 - clamp(age / 30, 0, 1)) + path.weight + (evidence?.weight ?? 0) + antennaPoints, 1, 99));
    return { ...spot, age, km, azimuth, score, label: evidence?.label ?? path.label, evidence, path, antennaPoints };
  }).sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.time - a.time || a.id.localeCompare(b.id));
}
