// Fictional callsigns and reception records for an explicitly labeled offline preview.
export const demoGrid = 'DM79LX';

export function demoData(now) {
  const instant = (minutes) => new Date(now - minutes * 60_000).toISOString();
  const rows = [
    ['K7FDE/P', 'US-6434', 'Champoeg State Park', 'OR', 45.2513, -122.886, 14074, 'FT8', 2, 'CQ POTA'],
    ['N4VTX', 'US-0708', 'Stones River National Battlefield', 'TN', 35.8719, -86.4278, 14271, 'SSB', 4, 'Calling CQ'],
    ['W6VKE', 'US-1207', 'Wilder Ranch State Park', 'CA', 36.9608, -122.083, 14058.1, 'CW', 6, 'CQ POTA at 18 WPM'],
    ['K0VTX', 'US-1212', 'Chatfield State Park', 'CO', 39.5306, -105.068, 7230, 'SSB', 8, 'Calling CQ from the park'],
    ['W5FDE', 'US-3051', 'Ray Roberts Lake State Park', 'TX', 33.3688, -97.0094, 28074, 'FT8', 10, 'CQ POTA'],
    ['N9VKE', 'US-1001', 'James Pate Philip State Park', 'IL', 41.9779, -88.2576, 10115, 'CW', 13, 'Calling CQ'],
    ['K7VKE', 'US-3400', 'Auburn State Recreation Area', 'CA', 38.9672, -120.975, 21074, 'FT8', 15, 'CQ POTA'],
  ].map(([activator, reference, name, region, latitude, longitude, frequency, mode, age, comments], i) => ({
    spotId: i + 1, activator, reference, name, locationDesc: 'US-' + region, latitude, longitude, frequency,
    mode, spotTime: instant(age), comments,
  }));

  const reports = [];
  const add = (f, md, sc, sl, rc, rl, rp, age) => reports.push({
    sq: reports.length + 1, f, md, sc, sl, rc, rl, rp, t: Math.floor((now - age * 60_000) / 1000),
  });
  add(14_075_370, 'FT8', 'K7FDE/P', 'CN85NG', 'W0DEH', 'DM79LW', -7, 0.4);
  add(14_075_370, 'FT8', 'K7FDE/P', 'CN85NG', 'N0WQF', 'DM79PL', -11, 1);
  add(28_075_520, 'FT8', 'W5FDE', 'EM13LI', 'W0DEH', 'DM79LW', -14, 4);
  add(14_058_100, 'CW', 'W6FDE', 'CM87XL', 'W0DEH', 'DM79LW', -2, 2);
  add(14_081_500, 'FT4', 'N4VQD', 'EM65SU', 'W0DEH', 'DM79LW', -9, 3);
  add(14_052_000, 'CW', 'N4FDE', 'EM65SU', 'N0WQF', 'DM79PL', 7, 4);
  add(14_079_230, 'JS8', 'W4VKE', 'EM65SU', 'W0DEH', 'DM79LW', -14, 6);
  add(7_079_400, 'JS8', 'N0VQD', 'DM79LR', 'W0DEH', 'DM79LW', -6, 3);
  add(10_140_200, 'WSPR', 'W9FDE', 'EN51UX', 'N0WQF', 'DM79PL', -19, 5);
  add(21_141_120, 'FT4', 'W6VQD', 'CM98MX', 'W0DEH', 'DM79LW', -12, 7);
  for (let i = 0; i < 23; i += 1) {
    const [frequency, bandMode, remote] = [
      [14_075_000, 'FT8', 'EM65SU'], [7_075_000, 'FT8', 'DM79LR'], [21_075_000, 'FT8', 'CM98MX'],
      [10_137_300, 'FT8', 'EN51UX'], [28_075_000, 'FT8', 'EM13LI'], [18_102_000, 'FT8', 'EM74PF'],
    ][i % 6];
    add(frequency + i * 31, bandMode, 'N' + (i % 9) + 'FXQ', remote, 'W0DEH', 'DM79LW', -4 - i % 15, i * 0.34);
  }

  const pathReports = {
    wsprnet: {
      data: [
        { sq: 'demo-1', t: now / 1000 - 95, f: 10140200, sc: 'N9WSP', sl: 'EN51UX', rc: 'W0DEH', rl: 'DM79LW', rp: -19, pw: 23 },
        { sq: 'demo-2', t: now / 1000 - 175, f: 21096610, sc: 'W6WSP', sl: 'CM98MX', rc: 'N0WQF', rl: 'DM79PL', rp: -13, pw: 20 },
      ],
    },
    rbn: {
      spots: [
        { dxcall: 'W6VKE', mode: 'CW', freq: 14058.1, age: 40, skimmers: [{ call: 'K0SKM', snr: 14 }] },
        { dxcall: 'N9VQD', mode: 'CW', freq: 10116.2, age: 120, skimmers: [{ call: 'K0SKM', snr: 8 }] },
      ],
      locations: [
        { call: 'K0SKM', grid: 'DM79', source: 'skimmer' },
        { call: 'W6VKE', grid: 'CM86', source: 'callbook' },
        { call: 'N9VQD', grid: 'EN51', source: 'callbook' },
      ],
    },
    cluster: {
      spots: [
        { dxcall: 'N4VTX', spotter: 'W0VQE', mode: 'SSB', freq: 14271, time: instant(2), comment: '55 CO' },
        { dxcall: 'W0VQD', spotter: 'W0VQE', mode: 'SSB', freq: 7229, time: instant(3), comment: 'LSB, heard in Colorado' },
      ],
      locations: [
        { call: 'N4VTX', grid: 'EM65', source: 'callbook' },
        { call: 'W0VQD', grid: 'DM79', source: 'callbook' },
        { call: 'W0VQE', grid: 'DM79', source: 'callbook' },
      ],
    },
  };

  const receiverInfo = {
    W0DEH: { antenna: 'Multiband vertical', grid: 'DM79' },
    N0WQF: { antenna: 'Fan dipole at 11 m', grid: 'DM79' },
  };
  return { rows, reports, pathReports, receiverInfo, conditions: [
    { stale: false, data: [{ time_tag: instant(45), Kp: 2.33 }] },
    { stale: false, data: [{ time_tag: instant(180), flux: 148 }] },
  ] };
}
