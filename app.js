import { activeSpots, ANTENNA_RATINGS, BANDS, distance, localActivity, makeGrid, parseHamQthReports, parseReception, parseWsprNetReports, rankSpots, readConditions, readGrid, REPORT_SOURCES, REPORT_WINDOW, stationCallsign } from './radio.js?v=1.3.0';
import { watchReports } from './reporter.js?v=1.3.0';
import { demoData, demoGrid } from './demo.js?v=1.3.0';
import { makeFeedReader } from './feeds.js';
import { antennaCatalog } from './antennas.js?v=1.3.0';
import { makeUsageCounter } from './analytics.js?v=1.3.0';

const $ = (id) => document.getElementById(id);
const usualModes = ['CW', 'SSB', 'FT8', 'FT4', 'FM', 'AM', 'RTTY', 'JS8', 'DATA'];
const usualPathModes = ['CW', 'SSB', 'FT8', 'FT4', 'RTTY', 'WSPR', 'JS8', 'PSK31', 'PSK63', 'VARAC', 'FM', 'AM'];
const usualBands = ['80m', '40m', '30m', '20m', '17m', '15m', '12m', '10m', '6m', '2m'];
const frequencies = new Intl.NumberFormat('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 4, useGrouping: false });
const distances = new Intl.NumberFormat('en-US');
const clock = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const bearings = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const polledReportSources = ['rbn', 'cluster', 'wsprnet'];
const rankingSourceLabels = { ...REPORT_SOURCES, noaa: 'NOAA space weather' };
const checklistKeys = { activator: 'activatorModeFilter', band: 'bandFilter', path: 'pathModeFilter', sources: 'rankingSourceFilter' };

function load(key) {
  try { return JSON.parse(localStorage.getItem('pota-picks:' + key) ?? localStorage.getItem('pota-spotter:' + key)); } catch { return null; }
}

function save(key, value) {
  try { localStorage.setItem('pota-picks:' + key, JSON.stringify(value)); } catch { /* Storage is optional. */ }
}

const usage = makeUsageCounter(document.querySelector('meta[name="pota-usage-endpoint"]').content);
const usageInput = $('usage-enabled');
usageInput.checked = load('usageStatistics') === true;
$('usage-opt-in').hidden = !usage.configured;
function countUsage(event) {
  if (usageInput.checked) usage.count(event);
}
usageInput.addEventListener('change', () => {
  save('usageStatistics', usageInput.checked);
  countUsage('visit');
});
countUsage('visit');

function loadChecklist(key, legacyKey, legacyExclusions = false) {
  const saved = load(key);
  const valid = typeof saved?.includeByDefault === 'boolean' && Array.isArray(saved.exceptions);
  const values = valid ? saved.exceptions : legacyKey ? load(legacyKey) : [];
  const exceptions = new Set(Array.isArray(values) ? values.filter((value) => typeof value === 'string' && value) : []);
  return { includeByDefault: valid ? saved.includeByDefault : legacyExclusions || !exceptions.size, exceptions };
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

const refreshInput = $('refresh-minutes');
refreshInput.value = load('refreshMinutes') ?? refreshInput.defaultValue;
if (!refreshInput.validity.valid) refreshInput.value = refreshInput.defaultValue;
let refreshMinutes = refreshInput.valueAsNumber;
let nextRefreshAt = 0;
let refreshTimer;
const state = {
  station: readGrid(load('grid')),
  profile: readProfile(load('stationProfile')),
  checklists: {
    activator: loadChecklist(checklistKeys.activator, 'modes'),
    band: loadChecklist(checklistKeys.band),
    path: loadChecklist(checklistKeys.path, 'pathModes'),
    sources: loadChecklist(checklistKeys.sources, 'excludedRankingSources', true),
  },
  demo: null, sampleStation: null, spots: null, noaa: null, reports: new Map(), reporterStatus: '',
  externalReports: new Map(), reportFeeds: {}, receiverInfo: new Map(),
};
let liveReports;
let subscribedGrid;
let refreshPending;
const readFeed = makeFeedReader();
let locationRequest = 0;
let tableSignature = '';
let activitySignature = '';

function now() { return state.demo?.time ?? Date.now(); }
function station() { return state.demo ? state.sampleStation : state.station; }

function readProfile(profile) {
  const model = typeof profile?.model === 'string' ? profile.model.trim().slice(0, 120) : '';
  const ratings = {};
  const gains = {};
  for (const [band] of BANDS) {
    const rating = profile?.ratings?.[band];
    const gain = profile?.gains?.[band];
    if (typeof rating === 'string' && Object.hasOwn(ANTENNA_RATINGS, rating)) ratings[band] = rating;
    if (Number.isFinite(gain) && gain >= -40 && gain <= 40) gains[band] = gain;
  }
  return { call: stationCallsign(profile?.call), model, ratings, gains };
}

const profileBands = BANDS.map(([band]) => {
  const row = el('div', 'profile-band');
  const rating = el('select');
  const gain = el('input');
  rating.setAttribute('aria-label', band + ' rating');
  gain.setAttribute('aria-label', band + ' gain in dBi');
  gain.type = 'number';
  gain.placeholder = 'dBi';
  gain.min = '-40';
  gain.max = '40';
  gain.step = 'any';
  for (const [value, name] of [['', 'Auto'], ['strong', 'Strong'], ['usable', 'Usable'], ['marginal', 'Marginal']]) {
    const option = el('option', '', name);
    option.value = value;
    rating.append(option);
  }
  row.append(el('span', '', band), rating, gain);
  $('profile-bands').append(row);
  return { band, rating, gain };
});

for (const antenna of antennaCatalog.values()) {
  const option = el('option');
  option.value = antenna.name;
  $('antenna-models').append(option);
}

function showProfileBands(profile) {
  for (const { band, rating, gain } of profileBands) {
    rating.value = profile.ratings?.[band] ?? '';
    gain.value = profile.gains?.[band] ?? '';
  }
}

function showAntennaSource() {
  const antenna = antennaCatalog.get($('antenna-model').value.trim().toLowerCase());
  const link = $('antenna-source');
  const reviews = $('antenna-reviews');
  link.hidden = !antenna?.source;
  if (antenna?.source) link.href = antenna.source;
  reviews.hidden = !antenna;
  if (antenna) {
    reviews.href = antenna.reviewSource;
    reviews.textContent = antenna.reviews + ' eHam reviews';
  }
  setText('antenna-note', antenna?.note ?? (antenna && !antenna.gains ? 'No verified band-by-band gain values. Enter your own settings below.' : ''));
}

function showProfileSummary() {
  setText('profile-summary', [state.profile.call, state.profile.model].filter(Boolean).join(' · '));
}

$('station-call').value = state.profile.call;
$('antenna-model').value = state.profile.model;
showProfileBands(state.profile);
showProfileSummary();
showAntennaSource();

function checklistIncludes(checklist, value) {
  return checklist.includeByDefault ? !checklist.exceptions.has(value) : checklist.exceptions.has(value);
}

function isChecklistDefault(checklist, includeByDefault) {
  return checklist.includeByDefault === includeByDefault && !checklist.exceptions.size;
}

function saveChecklist(key) {
  const { includeByDefault, exceptions } = state.checklists[key];
  save(checklistKeys[key], { includeByDefault, exceptions: [...exceptions] });
}

function resetChecklist(key, includeByDefault = true) {
  state.checklists[key] = { includeByDefault, exceptions: new Set() };
  saveChecklist(key);
}

function setChecklistChoice(key, value, included) {
  const { includeByDefault, exceptions } = state.checklists[key];
  if (included === includeByDefault) exceptions.delete(value);
  else exceptions.add(value);
  saveChecklist(key);
}

function syncReports() {
  const grid = !state.demo && state.station ? state.station.grid.slice(0, 4) : '';
  if (grid === subscribedGrid) return;
  subscribedGrid = grid;
  liveReports?.stop();
  liveReports = null;
  state.reports.clear();
  state.receiverInfo.clear();
  state.reporterStatus = '';
  if (!grid) return;
  try {
    liveReports = watchReports(grid, (message) => {
      if (grid !== subscribedGrid) return;
      const report = parseReception(message);
      const time = Date.now();
      if (!report || time - report.time > REPORT_WINDOW || report.time > time + 60_000) return;
      state.reports.set(report.id, report);
      if (state.reports.size > 25_000) state.reports.delete(state.reports.keys().next().value);
    }, (nextStatus) => {
      if (grid !== subscribedGrid) return;
      state.reporterStatus = nextStatus;
      if (nextStatus === 'Reconnecting') state.receiverInfo.clear();
      render();
    }, (call, data) => {
      if (grid !== subscribedGrid) return;
      const antenna = typeof data?.antenna === 'string' ? data.antenna.trim().slice(0, 160) : '';
      if (antenna) state.receiverInfo.set(call, { antenna, grid: readGrid(data.grid)?.grid });
      else state.receiverInfo.delete(call);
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

function makeFilterMenu(key, name, explanation) {
  const picker = el('details', 'filter-picker');
  picker.dataset.filter = key;
  picker.setAttribute('name', 'spot-filters');
  const summary = el('summary');
  const value = el('span', 'filter-value', 'All');
  summary.append(el('span', 'filter-name', name), value);
  const panel = el('div', 'filter-options');
  const list = el('div', 'filter-list');
  const help = el('p', 'filter-help', explanation);
  help.id = key + '-filter-help';
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', name);
  list.setAttribute('aria-describedby', help.id);

  const actions = el('div', 'filter-actions');
  const all = el('button', 'text-button', 'Use all');
  const none = el('button', 'text-button', 'Use none');
  for (const [button, include] of [[all, true], [none, false]]) {
    button.type = 'button';
    button.addEventListener('click', () => {
      resetChecklist(key, include);
      countUsage(key);
      render();
      summary.focus();
    });
  }
  actions.append(all, none);
  list.addEventListener('change', ({ target }) => {
    setChecklistChoice(key, target.value, target.checked);
    countUsage(key);
    render();
  });
  panel.append(actions, list, help);
  picker.append(summary, panel);
  $('spot-filters').append(picker);
  return { picker, summary, list, value, all, none, inputs: [], signature: '' };
}

const filterMenus = {
  activator: makeFilterMenu('activator', 'Activator modes', 'Choose which operating modes appear in the spot list.'),
  band: makeFilterMenu('band', 'Band', 'Choose which bands appear in the spot list.'),
  path: makeFilterMenu('path', 'Path modes', 'Choose the report modes used in ranking scores and Path.'),
  sources: makeFilterMenu('sources', 'Ranking sources', 'Choose the feeds used in ranking scores and Path.'),
};

function renderChecklist(key, choices) {
  const menu = filterMenus[key];
  const checklist = state.checklists[key];
  const signature = JSON.stringify(choices);
  if (signature !== menu.signature) {
    const focused = menu.list.contains(document.activeElement) ? document.activeElement.value : undefined;
    menu.signature = signature;
    menu.inputs = choices.map(([value, name]) => {
      const input = el('input');
      input.type = 'checkbox';
      input.name = key + '-filter';
      input.value = value;
      const label = el('label');
      label.append(input, name);
      return { input, label };
    });
    menu.list.replaceChildren(...menu.inputs.map(({ label }) => label));
    if (focused !== undefined) menu.inputs.find(({ input }) => input.value === focused)?.input.focus();
  }
  for (const { input } of menu.inputs) input.checked = checklistIncludes(checklist, input.value);
  const all = isChecklistDefault(checklist, true);
  const selected = menu.inputs.filter(({ input }) => input.checked).map(({ label }) => label.textContent);
  const summary = all ? 'All' : selected.join(', ') || 'None';
  if (menu.value.textContent !== summary) menu.value.textContent = summary;
  menu.picker.dataset.filtered = String(!all);
  menu.all.disabled = all;
  menu.none.disabled = isChecklistDefault(checklist, false);
}

function renderFilters(spots, availablePathModes, activity) {
  const modes = [...new Set([...usualModes, ...spots.map((spot) => spot.mode), ...state.checklists.activator.exceptions])];
  renderChecklist('activator', modes.map((mode) => [mode, mode]));
  renderChecklist('path', [...availablePathModes].map((mode) => [mode, mode]));
  renderChecklist('sources', Object.entries(rankingSourceLabels));

  const knownBands = new Set([...usualBands, ...spots.map((spot) => spot.band), ...activity.keys(), ...state.checklists.band.exceptions]);
  const bands = BANDS.map(([band]) => band).filter((band) => knownBands.has(band));
  if (knownBands.has('Other')) bands.push('Other');
  renderChecklist('band', bands.map((band) => [band, band]));
  $('reset-filters').hidden = Object.values(state.checklists).every((checklist) => isChecklistDefault(checklist, true));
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

function receivingAntenna(report) {
  if (report.source !== 'psk') return '';
  const info = state.demo ? state.demo.data.receiverInfo[report.receiver] : state.receiverInfo.get(report.receiver);
  return info && (!info.grid || report.to.grid.slice(0, 4) === info.grid.slice(0, 4)) ? info.antenna : '';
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
  const antenna = receivingAntenna(report);
  if (antenna) line.append(el('span', 'path-report-location', 'RX antenna · ' + antenna));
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
      const summary = el('summary', '', label);
      summary.addEventListener('click', () => {
        if (!details.open) countUsage('reports');
      });
      details.append(summary, list);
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
  if (spot.antennaPoints) {
    const points = (spot.antennaPoints > 0 ? '+' : '−') + Math.abs(spot.antennaPoints);
    score.append(el('span', 'row-sub', 'Antenna ' + points));
  }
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
      description = 'Change the band or activator mode filters, or select Reset filters.';
    }
    setText('empty-title', title);
    setText('empty-description', description);
  }
  const list = $('spot-list');
  const fingerprint = JSON.stringify([currentStation?.grid, visible.map((spot) =>
    [spot.id, spot.time, Math.floor(spot.age), spot.score, spot.antennaPoints, spot.label, spot.evidence?.detail, spot.comments,
      spot.evidence?.reports.map((report) => [report.source, report.mode, report.call, report.receiver, report.snr, report.time, report.to.grid, report.comment, report.powerDbm, receivingAntenna(report)])])]);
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
  const bandFilter = state.checklists.band;
  const filteringBands = !isChecklistDefault(bandFilter, true);
  const selected = bands.map((band) => filteringBands && checklistIncludes(bandFilter, band));
  const signature = JSON.stringify([bands, counts, Boolean(known), selected]);
  if (signature !== activitySignature) {
    activitySignature = signature;
    const peak = Math.max(1, ...counts);
    const rows = bands.map((band, index) => {
      const count = counts[index];
      const value = known ? String(count) : '—';
      const row = el('button', 'band-row');
      row.type = 'button';
      row.dataset.band = band;
      row.setAttribute('aria-pressed', String(selected[index]));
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
  if (hasReports) note = 'Counts include all report sources and modes. Select bands to filter the spot list.';
  else if (known) note = 'Waiting for reports in or near your grid.';
  setText('band-note', note);
}

function renderPathNotice(ranked, currentStation, activity, filtersActive, reportsEnabled) {
  let message = '';
  if (ranked.length && !ranked.some((spot) => spot.evidence)) {
    if (!currentStation) message = 'Set your station grid to see path reports.';
    else if (!reportsEnabled) message = 'Path reports are off in your filters.';
    else if (!activity.size) message = 'Waiting for recent reports near your grid.';
    else if (filtersActive) message = 'No recent path reports match these spots and filters.';
    else message = 'No recent path reports match these spots.';
  }
  setText('path-notice-text', message);
  $('path-notice').hidden = !message;
  $('reset-evidence').hidden = !currentStation || !filtersActive || !message;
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
  const { activator, band, path, sources } = state.checklists;
  const reportSources = Object.keys(REPORT_SOURCES);
  const includedReportSources = new Set(reportSources.filter((source) => checklistIncludes(sources, source)));
  const evidenceFiltersActive = !isChecklistDefault(path, true) || includedReportSources.size !== reportSources.length;
  const rankingActivity = evidenceFiltersActive ? new Map([...activity].map(([band, reports]) => [
    band, reports.filter(({ report }) => includedReportSources.has(report.source) && checklistIncludes(path, report.mode)),
  ])) : activity;
  const conditions = readConditions(state.demo?.data.conditions ?? state.noaa, time);
  const rankingConditions = checklistIncludes(sources, 'noaa') ? conditions : null;
  const availablePathModes = new Set([...usualPathModes, ...path.exceptions]);
  const counts = { psk: 0, rbn: 0, cluster: 0, wsprnet: 0 };
  for (const reports of activity.values()) {
    for (const { report } of reports) {
      availablePathModes.add(report.mode);
      counts[report.source] += 1;
    }
  }
  const spots = activeSpots(state.demo?.data.rows ?? state.spots?.data, time);
  const filtered = spots.filter((spot) => checklistIncludes(activator, spot.mode) && checklistIncludes(band, spot.band));
  const profile = state.demo ? { ...state.profile, call: '' } : state.profile;
  const ranked = rankSpots(filtered, currentStation, rankingActivity, rankingConditions, time, profile);
  if (liveReports) {
    const receivers = new Set(ranked.flatMap((spot) => (spot.evidence?.reports ?? [])
      .filter((report) => report.source === 'psk').map((report) => report.receiver)));
    for (const call of state.receiverInfo.keys()) {
      if (!receivers.has(call)) state.receiverInfo.delete(call);
    }
    liveReports.setReceivers(receivers);
  }
  renderFilters(spots, availablePathModes, activity);
  renderSpots(spots, ranked, currentStation, time);
  renderPathNotice(ranked, currentStation, activity, evidenceFiltersActive, includedReportSources.size > 0 && !isChecklistDefault(path, false));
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

$('antenna-model').addEventListener('change', () => {
  showProfileBands(antennaCatalog.get($('antenna-model').value.trim().toLowerCase()) ?? {});
  showAntennaSource();
});
$('profile-form').addEventListener('input', () => {
  $('station-call').setCustomValidity('');
  setText('profile-message', '');
});
$('profile-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const call = $('station-call');
  if (call.value.trim() && !stationCallsign(call.value)) {
    call.setCustomValidity('Enter the callsign used by your reporting station.');
    call.reportValidity();
    return;
  }
  if (!$('profile-form').reportValidity()) return;
  const ratings = {};
  const gains = {};
  for (const { band, rating, gain } of profileBands) {
    ratings[band] = rating.value;
    gains[band] = gain.valueAsNumber;
  }
  state.profile = readProfile({ call: call.value, model: $('antenna-model').value, ratings, gains });
  call.value = state.profile.call;
  save('stationProfile', state.profile);
  countUsage('profile');
  showProfileSummary();
  setText('profile-message', 'Station profile applied.');
  render();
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

$('reset-filters').addEventListener('click', () => {
  for (const key of Object.keys(state.checklists)) resetChecklist(key);
  render();
  filterMenus.activator.summary.focus();
});
$('reset-evidence').addEventListener('click', () => {
  resetChecklist('path');
  resetChecklist('sources');
  render();
  filterMenus.path.summary.focus();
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
$('band-list').addEventListener('click', (event) => {
  const band = event.target.closest('button')?.dataset.band;
  if (!band) return;
  const checklist = state.checklists.band;
  // The first activity button narrows the unfiltered list to that band.
  if (isChecklistDefault(checklist, true)) checklist.includeByDefault = false;
  setChecklistChoice('band', band, !checklistIncludes(checklist, band));
  countUsage('band');
  render();
});
$('refresh').addEventListener('click', () => {
  countUsage('refresh');
  refresh();
});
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
    countUsage('sample');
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
  liveReports?.stop();
  liveReports = null;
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
syncReports();
render();
refresh();
scheduleRefresh(true);
setInterval(() => { if (!document.hidden && !state.demo) updateRefreshCountdown(); }, 1000);
setInterval(() => { if (!document.hidden && !state.demo) render(); }, 5000);
