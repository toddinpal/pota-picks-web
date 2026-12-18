import { activeSpots, BANDS, distance, localActivity, makeGrid, parseHamQthReports, parseReception, parseWsprNetReports, rankSpots, readConditions, readGrid, REPORT_SOURCES, REPORT_WINDOW } from './radio.js';
import { watchReports } from './reporter.js';
import { demoData, demoGrid } from './demo.js';
import { makeFeedReader } from './feeds.js';

const $ = (id) => document.getElementById(id);
const usualModes = ['SSB', 'CW', 'FT8', 'FT4', 'FM', 'AM', 'RTTY', 'JS8', 'DATA'];
const usualPathModes = ['CW', 'SSB', 'FT8', 'FT4', 'RTTY', 'WSPR', 'JS8', 'PSK31', 'PSK63', 'VARAC', 'FM', 'AM'];
const usualBands = ['80m', '40m', '30m', '20m', '17m', '15m', '12m', '10m', '6m', '2m'];
const frequencies = new Intl.NumberFormat('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 4, useGrouping: false });
const distances = new Intl.NumberFormat('en-US');
const clock = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const bearings = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const polledReportSources = ['rbn', 'cluster', 'wsprnet'];
const rankingSourceLabels = { ...REPORT_SOURCES, noaa: 'NOAA space weather' };

function load(key) {
  try { return JSON.parse(localStorage.getItem('pota-picks:' + key) ?? localStorage.getItem('pota-spotter:' + key)); } catch { return null; }
}

function save(key, value) {
  try { localStorage.setItem('pota-picks:' + key, JSON.stringify(value)); } catch { /* Storage is optional. */ }
}

function loadPathModeFilter() {
  const saved = load('pathModeFilter');
  const valid = typeof saved?.includeByDefault === 'boolean' && Array.isArray(saved.exceptions);
  const modes = valid ? saved.exceptions : load('pathModes');
  const exceptions = new Set(Array.isArray(modes) ? modes.filter((mode) => typeof mode === 'string' && mode) : []);
  return { includeByDefault: valid ? saved.includeByDefault : exceptions.size === 0, exceptions };
}

function el(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}

function setText(id, value) {
  const node = $(id);
  if (node.textContent !== value) node.textContent = value;
}

function status(name, value, tone = '') {
  setText(name + '-status', value);
  $(name + '-dot').className = 'status-dot' + (tone ? ' ' + tone : '');
}

const savedModes = load('modes');
const savedExcludedSources = load('excludedRankingSources');
const refreshInput = $('refresh-minutes');
refreshInput.value = load('refreshMinutes') ?? refreshInput.defaultValue;
if (!refreshInput.validity.valid) refreshInput.value = refreshInput.defaultValue;
let refreshMinutes = refreshInput.valueAsNumber;
let nextRefreshAt = 0;
let refreshTimer;
const state = {
  station: readGrid(load('grid')), modes: new Set(Array.isArray(savedModes) ? savedModes : []), band: '',
  pathModeFilter: loadPathModeFilter(),
  excludedSources: new Set(Array.isArray(savedExcludedSources)
    ? savedExcludedSources.filter((source) => typeof source === 'string' && Object.hasOwn(rankingSourceLabels, source)) : []),
  demo: null, sampleStation: null, spots: null, noaa: null, reports: new Map(), reporterStatus: '',
  externalReports: new Map(), reportFeeds: {},
};
let stopReports;
let subscribedGrid;
let refreshPending;
const readFeed = makeFeedReader();
let locationRequest = 0;
const modeSignatures = new WeakMap();
let bandSignature = '';
let tableSignature = '';
let activitySignature = '';

function now() { return state.demo?.time ?? Date.now(); }
function station() { return state.demo ? state.sampleStation : state.station; }

function allPathModesSelected() {
  const { includeByDefault, exceptions } = state.pathModeFilter;
  return includeByDefault && exceptions.size === 0;
}

function includesPathMode(mode) {
  const { includeByDefault, exceptions } = state.pathModeFilter;
  return includeByDefault ? !exceptions.has(mode) : exceptions.has(mode);
}

function savePathModeFilter() {
  const { includeByDefault, exceptions } = state.pathModeFilter;
  save('pathModeFilter', { includeByDefault, exceptions: [...exceptions] });
  render();
}

function syncReports() {
  const grid = !state.demo && state.station ? state.station.grid.slice(0, 4) : '';
  if (grid === subscribedGrid) return;
  subscribedGrid = grid;
  stopReports?.();
  stopReports = null;
  state.reports.clear();
  state.reporterStatus = '';
  if (!grid) return;
  try {
    stopReports = watchReports(grid, (message) => {
      if (grid !== subscribedGrid) return;
      const report = parseReception(message);
      const time = Date.now();
      if (!report || time - report.time > REPORT_WINDOW || report.time > time + 60_000) return;
      state.reports.set(report.id, report);
      if (state.reports.size > 25_000) state.reports.delete(state.reports.keys().next().value);
    }, (nextStatus) => {
      if (grid !== subscribedGrid) return;
      state.reporterStatus = nextStatus;
      render();
    });
  } catch {
    state.reporterStatus = 'Unavailable';
  }
}

function showStation(message) {
  $('station-grid').value = station()?.grid ?? '';
  $('station-grid').removeAttribute('aria-invalid');
  setText('station-message', message ?? (station() ? 'Ranking for ' + station().grid : 'Enter your Maidenhead grid.'));
}

function setStation(value) {
  if (state.demo) state.sampleStation = value;
  else {
    state.station = value;
    save('grid', value.grid);
  }
  showStation();
  syncReports();
  render();
  refreshPathReports();
}

function parsePathReports(name, data, time) {
  return name === 'wsprnet' ? parseWsprNetReports(data) : parseHamQthReports(name, data, time);
}

function pathFeed(name, grid) {
  const feed = state.reportFeeds[name];
  return name !== 'wsprnet' || feed?.grid === grid ? feed : undefined;
}

function refreshPathReports() {
  if (state.demo || !state.station) return;
  const grid = state.station.grid.slice(0, 4);
  for (const name of polledReportSources) {
    readFeed(name, grid).then((feed) => {
      if (name === 'wsprnet' && state.station?.grid.slice(0, 4) !== grid) return;
      const last = pathFeed(name, grid);
      state.reportFeeds[name] = name === 'wsprnet' ? { ...feed, grid } : feed;
      if (feed.data && feed.fetchedAt !== last?.fetchedAt) {
        for (const report of parsePathReports(name, feed.data, feed.fetchedAt)) {
          const previous = state.externalReports.get(report.id);
          if (!previous || report.time >= previous.time) state.externalReports.set(report.id, report);
        }
      }
      render();
    });
  }
}

function refreshDueAt() {
  return Math.max(nextRefreshAt, state.spots?.nextRequestAt ?? 0);
}

function updateRefreshCountdown() {
  if (state.demo || document.hidden) {
    setText('refresh-countdown', 'Paused');
    return;
  }
  const seconds = Math.ceil((refreshDueAt() - Date.now()) / 1000);
  if (refreshPending || seconds <= 0) {
    setText('refresh-countdown', 'Updating…');
    return;
  }
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const remainder = String(seconds % 60).padStart(2, '0');
  const duration = hours ? hours + ':' + String(minutes).padStart(2, '0') + ':' + remainder : minutes + ':' + remainder;
  setText('refresh-countdown', 'Next in ' + duration);
}

function scheduleRefresh(restart = false) {
  clearTimeout(refreshTimer);
  if (restart) nextRefreshAt = Date.now() + refreshMinutes * 60_000;
  updateRefreshCountdown();
  if (state.demo || document.hidden || refreshPending) return;
  refreshTimer = setTimeout(() => {
    if (state.demo || document.hidden || refreshPending) return;
    refresh();
    scheduleRefresh(true);
  }, Math.max(0, refreshDueAt() - Date.now()));
}

async function refresh() {
  if (state.demo || refreshPending) return refreshPending;
  $('refresh').disabled = true;
  refreshPathReports();
  const requests = [
    readFeed('spots').then((data) => { state.spots = data; render(); }),
    Promise.all([readFeed('kp'), readFeed('flux')]).then((data) => { state.noaa = data; render(); }),
  ];
  refreshPending = Promise.all(requests).finally(() => {
    refreshPending = null;
    $('refresh').disabled = Boolean(state.demo);
    render();
    scheduleRefresh();
  });
  updateRefreshCountdown();
  return refreshPending;
}

function renderModeChoices(list, modes, selected) {
  const signature = JSON.stringify([modes, [...selected].sort()]);
  if (modeSignatures.get(list) === signature) return;
  modeSignatures.set(list, signature);
  const focusedValue = list.contains(document.activeElement) ? document.activeElement.value : '';
  const options = modes.map((mode) => {
    const label = el('label');
    const input = el('input');
    input.type = 'checkbox';
    input.value = mode;
    input.checked = selected.has(mode);
    label.append(input, mode);
    return label;
  });
  list.replaceChildren(...options);
  if (focusedValue) options.find((option) => option.firstChild.value === focusedValue)?.firstChild.focus();
}

function renderFilters(spots, availablePathModes) {
  const modes = [...new Set([...usualModes, ...spots.map((spot) => spot.mode), ...state.modes])];
  renderModeChoices($('mode-list'), modes, state.modes);
  setText('mode-summary', !state.modes.size ? 'All modes' : state.modes.size === 1 ? [...state.modes][0] : state.modes.size + ' modes');

  const pathOptions = [...availablePathModes];
  const included = new Set(pathOptions.filter(includesPathMode));
  const allPathModes = allPathModesSelected();
  renderModeChoices($('path-mode-list'), pathOptions, included);
  setText('path-mode-summary', allPathModes ? 'Path modes' : 'Path modes (' + included.size + ')');
  $('include-all-path-modes').disabled = allPathModes;
  $('exclude-all-path-modes').disabled = !state.pathModeFilter.includeByDefault && state.pathModeFilter.exceptions.size === 0;

  const knownBands = new Set([...usualBands, ...spots.map((spot) => spot.band), state.band]);
  const bands = BANDS.map(([band]) => band).filter((band) => knownBands.has(band));
  if (knownBands.has('Other')) bands.push('Other');
  const nextBandSignature = bands.join(',');
  if (nextBandSignature !== bandSignature) {
    bandSignature = nextBandSignature;
    $('band-filter').replaceChildren(new Option('All bands', ''), ...bands.map((band) => new Option(band, band)));
  }
  $('band-filter').value = state.band;
}

const sourceInputs = Object.entries(rankingSourceLabels).map(([source, name]) => {
  const label = el('label');
  const checkbox = el('input');
  checkbox.type = 'checkbox';
  checkbox.value = source;
  label.append(checkbox, name);
  $('source-list').append(label);
  return checkbox;
});

function updateSourceFilter() {
  for (const checkbox of sourceInputs) checkbox.checked = !state.excludedSources.has(checkbox.value);
  const excluded = state.excludedSources.size;
  const count = sourceInputs.length;
  setText('source-summary', excluded ? 'Ranking sources (' + (count - excluded) + '/' + count + ')' : 'Ranking sources');
  $('include-all-sources').disabled = !excluded;
}

function parkLink(ref, label, className) {
  const link = el('a', className, label);
  link.href = 'https://pota.app/park/' + encodeURIComponent(ref);
  link.target = '_blank';
  link.rel = 'noopener';
  return link;
}

function receptionAge(timestamp, time) {
  const minutes = Math.floor((time - timestamp) / 60_000);
  return minutes < 1 ? '<1 min ago' : minutes + ' min ago';
}

function reportLine(report, direct, currentStation, time, listItem = false) {
  const clusterSpot = report.source === 'cluster';
  const signal = Number.isFinite(report.snr)
    ? (report.snr > 0 ? '+' : '') + report.snr + ' dB SNR'
    : clusterSpot ? '' : 'SNR unavailable';
  const mode = report.mode === 'WSPR' ? 'WSPR beacon' : report.mode;
  const stations = clusterSpot
    ? (direct ? 'Spotted by ' + report.receiver : report.mode + ' · ' + report.call + ' spotted by ' + report.receiver)
    : (direct ? 'Heard by ' + report.receiver : mode + ' · ' + report.call + ' → ' + report.receiver);
  const line = el(listItem ? 'li' : 'span', listItem ? 'path-report' : 'row-sub path-report');
  const age = el('time', 'path-report-age', receptionAge(report.time, time));
  const timestamp = new Date(report.time);
  age.dateTime = timestamp.toISOString();
  age.title = timestamp.toUTCString() + (report.source === 'rbn' ? ' · latest detection for the RBN signal' : '');
  const km = distance(currentStation, report.to);
  const range = km < 1 ? '<1 km' : '≈' + distances.format(Math.round(km)) + ' km';
  const location = el('span', 'path-report-location', (clusterSpot ? 'Spotter grid ' : 'RX grid ') + report.to.grid + ' · ' + range + ' from you');
  location.title = clusterSpot ? 'Approximate distance to the spotter’s callbook grid center' : 'Approximate distance to the receiver’s grid center';
  line.append(el('span', 'report-source', REPORT_SOURCES[report.source]), ' ', stations);
  if (signal) line.append(' · ' + signal);
  if (Number.isFinite(report.powerDbm)) line.append(' · TX ' + report.powerDbm + ' dBm');
  line.append(report.source === 'rbn' ? ' · latest detection ' : ' · ', age, location);
  if (report.comment) line.append(el('span', 'path-report-location', 'Spot note · ' + report.comment));
  return line;
}

function spotRow(spot, index, currentStation, time) {
  const row = el('tr');
  const rank = el('td', 'rank', currentStation && spot.score !== null ? String(index + 1).padStart(2, '0') : '—');
  const park = el('td');
  const sub = el('span', 'row-sub');
  sub.append(parkLink(spot.ref, spot.name, 'park-link'));
  const refs = el('span', 'ref-links');
  refs.append(...spot.refs.map((ref) => parkLink(ref, ref)));
  if (spot.region) refs.append(el('span', '', spot.region));
  park.append(el('span', 'row-main technical', spot.call), sub, refs);

  const tuning = el('td');
  const tag = el('span', 'mode-tag', spot.mode);
  tag.dataset.mode = spot.mode;
  const tuningSub = el('span', 'row-sub');
  tuningSub.append(tag, spot.band === 'Other' ? '' : spot.band);
  tuning.append(el('span', 'row-main technical', frequencies.format(spot.khz / 1000) + ' MHz'), tuningSub);

  const path = el('td');
  if (spot.km === undefined) path.append(el('span', 'row-sub', '—'));
  else {
    const direction = bearings[Math.round(spot.azimuth / 45) % 8];
    path.append(el('span', 'row-main', distances.format(Math.round(spot.km)) + ' km ' + direction));
  }
  const evidence = el('span', spot.evidence?.kind === 'direct' ? 'row-sub direct' : 'row-sub', spot.label);
  if (spot.evidence?.detail) evidence.title = spot.evidence.detail;
  path.append(evidence);
  if (spot.evidence?.reports.length) {
    const direct = spot.evidence.kind === 'direct';
    const [first, ...others] = spot.evidence.reports;
    path.append(reportLine(first, direct, currentStation, time));
    if (others.length) {
      const details = el('details', 'row-sub path-reports');
      const list = el('ul');
      list.append(...others.map((report) => reportLine(report, direct, currentStation, time, true)));
      const otherModes = direct ? [] : [...new Set(others.map((report) => report.mode))].filter((mode) => mode !== first.mode);
      const label = otherModes.length ? 'More reports · ' + otherModes.join(', ') : 'More reports';
      details.append(el('summary', '', label), list);
      path.append(details);
    }
  }

  const age = el('td', 'age');
  const seen = el('time', 'row-main', spot.age < 1 ? '<1 min' : Math.floor(spot.age) + ' min');
  seen.dateTime = new Date(spot.time).toISOString();
  seen.title = new Date(spot.time).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC');
  if (spot.comments) seen.title += '\n' + spot.comments;
  age.append(seen);

  const score = el('td');
  const tone = spot.score >= 73 ? ' strong' : spot.score >= 55 ? ' moderate' : '';
  const value = el('span', 'score' + tone, spot.score === null ? '—' : spot.score);
  value.title = spot.score === null ? 'No path score available' : 'Relative contact score, 1–99';
  score.append(value);
  row.append(rank, park, tuning, path, age, score);
  return row;
}

function renderSpots(spots, visible, currentStation, time) {
  const count = visible.length;
  const total = spots.length;
  const summary = count + (count === 1 ? ' spot' : ' spots') + (count !== total ? ' of ' + total : '')
    + (currentStation ? ' · ' + currentStation.grid : ' · Newest first');
  setText('spot-summary', !state.spots && !state.demo ? 'Loading active spots…' : summary);
  $('spots-table').hidden = count === 0;
  $('empty-spots').hidden = count > 0;
  if (!count) {
    let title = 'No active spots';
    let description = 'Activations will appear here as they are spotted.';
    if (!state.demo && !state.spots) {
      title = 'Loading spots';
      description = 'Fetching the latest activity from Parks on the Air.';
    } else if (!state.demo && (state.spots.stale || !state.spots.data)) {
      title = 'Live POTA spots unavailable';
      description = 'Refresh to retry, or choose Try sample data to explore the ranking.';
    } else if (total) {
      title = 'No spots match these filters';
      description = 'Select another band or clear your mode filters.';
    }
    setText('empty-title', title);
    setText('empty-description', description);
  }
  const list = $('spot-list');
  const fingerprint = JSON.stringify([currentStation?.grid, visible.map((spot) =>
    [spot.id, spot.time, Math.floor(spot.age), spot.score, spot.label, spot.evidence?.detail, spot.comments,
      spot.evidence?.reports.map((report) => [report.source, report.mode, report.call, report.receiver, report.snr, report.time, report.to.grid, report.comment, report.powerDbm])])]);
  if (fingerprint === tableSignature) {
    for (const age of list.querySelectorAll('.path-report-age')) {
      const label = receptionAge(Date.parse(age.dateTime), time);
      if (age.textContent !== label) age.textContent = label;
    }
    return;
  }
  tableSignature = fingerprint;
  const focused = list.contains(document.activeElement) ? document.activeElement : null;
  const previousId = focused?.closest('tr')?.dataset.spot;
  const expanded = new Set([...list.querySelectorAll('.path-reports[open]')].map((details) => details.closest('tr').dataset.spot));
  const rows = visible.map((spot, i) => {
    const row = spotRow(spot, i, currentStation, time);
    row.dataset.spot = spot.id;
    const reports = row.querySelector('.path-reports');
    if (reports && expanded.has(spot.id)) reports.open = true;
    return row;
  });
  list.replaceChildren(...rows);
  if (previousId) {
    const row = rows.find((item) => item.dataset.spot === previousId);
    if (focused.matches('.path-reports summary')) row?.querySelector('.path-reports summary')?.focus();
    else [...(row?.querySelectorAll('a') ?? [])].find((link) => link.href === focused.href && link.textContent === focused.textContent)?.focus();
  }
}

function renderConditions(activity, currentStation, conditions) {
  const grid = currentStation?.grid.slice(0, 4);
  setText('conditions-location', grid ? 'Reports near ' + grid : 'Set a grid to see local activity.');
  setText('solar-value', conditions.flux ? String(Math.round(conditions.flux.value)) : '—');
  setText('solar-caption', conditions.flux?.stale ? 'Cached F10.7 in sfu' : 'F10.7 in sfu');
  setText('kp-value', conditions.kp ? conditions.kp.value.toFixed(2) : '—');
  setText('kp-caption', conditions.kp?.stale ? 'Cached Kp' : 'Geomagnetic activity');
  const relevant = new Set([...usualBands, ...activity.keys()]);
  const bands = BANDS.map(([band]) => band).filter((band) => relevant.has(band));
  bands.push(...[...activity.keys()].filter((band) => !bands.includes(band)));
  const counts = bands.map((band) => activity.get(band)?.length ?? 0);
  const hasReports = counts.some(Boolean);
  const known = currentStation && (hasReports || state.demo || state.reporterStatus === 'Connected' ||
    polledReportSources.some((name) => pathFeed(name, grid)?.data));
  const signature = JSON.stringify([bands, counts, Boolean(known), state.band]);
  if (signature !== activitySignature) {
    activitySignature = signature;
    const peak = Math.max(1, ...counts);
    const rows = bands.map((band, index) => {
      const count = counts[index];
      const value = known ? String(count) : '—';
      const row = el('button', 'band-row');
      row.type = 'button';
      row.dataset.band = band;
      row.setAttribute('aria-pressed', String(state.band === band));
      row.setAttribute('aria-label', band + ', ' + (known ? count + ' reports' : 'waiting for reports'));
      const meter = el('meter');
      meter.max = peak;
      meter.value = count;
      meter.setAttribute('aria-hidden', 'true');
      row.append(el('span', '', band), meter, el('span', '', value));
      return row;
    });
    const list = $('band-list');
    const focusedBand = list.contains(document.activeElement) ? document.activeElement.dataset.band : null;
    list.replaceChildren(...rows);
    if (focusedBand) rows.find((row) => row.dataset.band === focusedBand)?.focus();
  }
  let note = 'Recent reception reports and operator spots appear here.';
  if (hasReports) note = 'Counts include all report sources and modes. Select a band to filter the spot list.';
  else if (known) note = 'Waiting for reports in or near your grid.';
  setText('band-note', note);
}

function render() {
  const time = now();
  const currentStation = station();
  for (const reports of [state.reports, state.externalReports]) {
    for (const [id, report] of reports) {
      if (Date.now() - report.time > REPORT_WINDOW) reports.delete(id);
    }
  }
  const reception = state.demo
    ? [...state.demo.data.reports.map(parseReception).filter(Boolean),
      ...polledReportSources.flatMap((name) => parsePathReports(name, state.demo.data.pathReports?.[name], time))]
    : [...state.reports.values(), ...state.externalReports.values()];
  const activity = localActivity(reception, currentStation, time);
  const { excludedSources, pathModeFilter } = state;
  const rankingActivity = excludedSources.size || !allPathModesSelected() ? new Map([...activity].map(([band, reports]) => [
    band, reports.filter(({ report }) => !excludedSources.has(report.source) && includesPathMode(report.mode)),
  ])) : activity;
  const conditions = readConditions(state.demo?.data.conditions ?? state.noaa, time);
  const rankingConditions = excludedSources.has('noaa') ? null : conditions;
  const availablePathModes = new Set([...usualPathModes, ...pathModeFilter.exceptions]);
  const counts = { psk: 0, rbn: 0, cluster: 0, wsprnet: 0 };
  for (const reports of activity.values()) {
    for (const { report } of reports) {
      availablePathModes.add(report.mode);
      counts[report.source] += 1;
    }
  }
  const spots = activeSpots(state.demo?.data.rows ?? state.spots?.data, time);
  const filtered = spots.filter((spot) => (!state.modes.size || state.modes.has(spot.mode)) && (!state.band || state.band === spot.band));
  const ranked = rankSpots(filtered, currentStation, rankingActivity, rankingConditions, time);
  renderFilters(spots, availablePathModes);
  renderSpots(spots, ranked, currentStation, time);
  renderConditions(activity, currentStation, conditions);
  if (state.demo) {
    status('pota', 'Sample', 'attention');
    status('psk', 'Sample', 'attention');
    status('noaa', 'Sample', 'attention');
    for (const name of polledReportSources) status(name, 'Sample', 'attention');
    return;
  }
  if (!state.spots) status('pota', 'Loading');
  else if (!state.spots.data) status('pota', 'Unavailable', 'attention');
  else status('pota', (state.spots.stale ? 'Cached ' : 'Updated ') + clock.format(state.spots.fetchedAt), state.spots.stale ? 'attention' : 'good');
  if (!currentStation) status('psk', 'Set your grid');
  else if (state.reporterStatus === 'Connected') {
    status('psk', counts.psk ? counts.psk + (counts.psk === 1 ? ' local report' : ' local reports') : 'Listening', 'good');
  } else status('psk', state.reporterStatus || 'Connecting', ['Connecting', ''].includes(state.reporterStatus) ? '' : 'attention');
  for (const name of polledReportSources) {
    const feed = pathFeed(name, currentStation?.grid.slice(0, 4));
    if (!currentStation) status(name, 'Set your grid');
    else if (!feed) status(name, 'Loading');
    else if (feed.stale) status(name, counts[name] ? 'Cached' : 'Unavailable', 'attention');
    else status(name, counts[name] + ' nearby', 'good');
  }
  if (!state.noaa) status('noaa', 'Loading');
  else if (!conditions.kp && !conditions.flux) status('noaa', 'Unavailable', 'attention');
  else if (!conditions.kp || !conditions.flux || conditions.kp.stale || conditions.flux.stale) status('noaa', 'Partial or cached', 'attention');
  else status('noaa', 'Current', 'good');
}

$('station-form').addEventListener('submit', (event) => {
  event.preventDefault();
  locationRequest += 1;
  $('locate').disabled = false;
  const value = readGrid($('station-grid').value);
  if (value) setStation(value);
  else {
    $('station-grid').setAttribute('aria-invalid', 'true');
    setText('station-message', 'Use a grid such as DM79 or DM79LX.');
    $('station-grid').focus();
  }
});

$('locate').addEventListener('click', () => {
  if (!navigator.geolocation) {
    setText('station-message', 'Location is unavailable. Enter your grid.');
    return;
  }
  const request = ++locationRequest;
  $('locate').disabled = true;
  setText('station-message', 'Finding your grid…');
  navigator.geolocation.getCurrentPosition(({ coords }) => {
    if (request !== locationRequest) return;
    $('locate').disabled = false;
    setStation(readGrid(makeGrid(coords.latitude, coords.longitude)));
  }, () => {
    if (request !== locationRequest) return;
    $('locate').disabled = false;
    setText('station-message', 'Could not get your location. Enter your grid.');
  }, { timeout: 12_000, maximumAge: 300_000 });
});

$('mode-list').addEventListener('change', (event) => {
  const { value, checked } = event.target;
  if (checked) state.modes.add(value);
  else state.modes.delete(value);
  save('modes', [...state.modes]);
  render();
});
$('clear-modes').addEventListener('click', () => {
  state.modes.clear();
  save('modes', []);
  render();
});
$('path-mode-list').addEventListener('change', (event) => {
  const { value, checked } = event.target;
  const { includeByDefault, exceptions } = state.pathModeFilter;
  if (checked === includeByDefault) exceptions.delete(value);
  else exceptions.add(value);
  savePathModeFilter();
});
for (const [buttonId, includeByDefault] of [['include-all-path-modes', true], ['exclude-all-path-modes', false]]) {
  $(buttonId).addEventListener('click', () => {
    state.pathModeFilter = { includeByDefault, exceptions: new Set() };
    savePathModeFilter();
    $('path-mode-summary').focus();
  });
}
$('source-list').addEventListener('change', (event) => {
  const { value, checked } = event.target;
  if (checked) state.excludedSources.delete(value);
  else state.excludedSources.add(value);
  save('excludedRankingSources', [...state.excludedSources]);
  updateSourceFilter();
  render();
});
$('include-all-sources').addEventListener('click', () => {
  state.excludedSources.clear();
  save('excludedRankingSources', []);
  updateSourceFilter();
  $('source-summary').focus();
  render();
});
const filterPickers = document.querySelectorAll('.filter-picker');
document.addEventListener('pointerdown', (event) => {
  for (const picker of filterPickers) {
    if (!picker.contains(event.target)) picker.open = false;
  }
});
for (const picker of filterPickers) {
  picker.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && picker.open) {
      picker.open = false;
      picker.querySelector('summary').focus();
    }
  });
}
$('band-filter').addEventListener('change', (event) => {
  state.band = event.target.value;
  render();
});
$('band-list').addEventListener('click', (event) => {
  const band = event.target.closest('button')?.dataset.band;
  if (!band) return;
  state.band = state.band === band ? '' : band;
  render();
});
$('refresh').addEventListener('click', refresh);
refreshInput.addEventListener('input', () => {
  $('apply-refresh').disabled = refreshInput.valueAsNumber === refreshMinutes;
});
$('refresh-settings').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!refreshInput.reportValidity() || refreshInput.valueAsNumber === refreshMinutes) return;
  refreshMinutes = refreshInput.valueAsNumber;
  save('refreshMinutes', refreshMinutes);
  $('apply-refresh').disabled = true;
  scheduleRefresh(true);
});
$('demo-toggle').addEventListener('click', () => {
  locationRequest += 1;
  $('locate').disabled = false;
  if (state.demo) state.demo = null;
  else {
    const time = Date.now();
    state.demo = { time, data: demoData(time) };
    state.sampleStation = readGrid(demoGrid);
  }
  $('demo-toggle').setAttribute('aria-pressed', String(Boolean(state.demo)));
  setText('demo-toggle', state.demo ? 'Back to live feeds' : 'Try sample data');
  $('environment').classList.toggle('sample', Boolean(state.demo));
  $('environment').lastElementChild.textContent = state.demo ? 'Sample data' : 'Live feeds';
  $('refresh').disabled = Boolean(state.demo || refreshPending);
  showStation();
  syncReports();
  render();
  if (!state.demo) refresh();
  scheduleRefresh(true);
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) render();
  scheduleRefresh();
});
window.addEventListener('pagehide', () => {
  clearTimeout(refreshTimer);
  stopReports?.();
  subscribedGrid = undefined;
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) {
    syncReports();
    render();
    scheduleRefresh();
  }
});

showStation();
updateSourceFilter();
syncReports();
render();
refresh();
scheduleRefresh(true);
setInterval(() => { if (!document.hidden && !state.demo) updateRefreshCountdown(); }, 1000);
setInterval(() => { if (!document.hidden && !state.demo) render(); }, 5000);
