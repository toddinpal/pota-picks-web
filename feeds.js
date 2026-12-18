function wsprNetUrl(grid) {
  if (!/^[A-R]{2}\d{2}$/.test(grid)) throw new Error('A four-character grid is required for WSPRnet');
  const query = `SELECT toString(id) AS sq, toUnixTimestamp(time) AS t, frequency AS f,
    tx_sign AS sc, tx_loc AS sl, rx_sign AS rc, rx_loc AS rl, snr AS rp, power AS pw
    FROM wspr.rx
    WHERE time >= now() - INTERVAL 20 MINUTE
      AND band IN (1,3,5,7,10,14,18,21,24,28,50,70,144,432,1296)
      AND code IN (1, 2)
      AND (startsWith(upper(rx_loc), '${grid}') OR startsWith(upper(tx_loc), '${grid}'))
    ORDER BY time DESC LIMIT 40 BY band LIMIT 240 FORMAT JSON`;
  return 'https://db1.wspr.live/?' + new URLSearchParams({ query });
}

const feeds = {
  spots: { url: 'https://api.pota.app/spot/activator', interval: 60_000, maxAge: 30 * 60_000 },
  kp: { url: 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json', interval: 300_000, maxAge: 6 * 3_600_000 },
  flux: { url: 'https://services.swpc.noaa.gov/products/summary/10cm-flux.json', interval: 900_000, maxAge: 48 * 3_600_000 },
  rbn: { url: 'https://www.hamqth.com/api/v2/rbn?modes=CW,RTTY&maxAge=300&include=locations', interval: 60_000, maxAge: 20 * 60_000, rows: 'spots' },
  cluster: { url: 'https://www.hamqth.com/api/v2/spots?modes=SSB&limit=150&include=locations', interval: 60_000, maxAge: 20 * 60_000, rows: 'spots' },
  wsprnet: { url: wsprNetUrl, interval: 120_000, maxAge: 20 * 60_000, rows: 'data' },
};

export function makeFeedReader(fetcher = fetch, now = Date.now) {
  const cache = new Map();
  return async function readFeed(name, grid) {
    const { url, interval, maxAge, rows } = feeds[name];
    const address = typeof url === 'function' ? url(grid) : url;
    if (!cache.has(address)) cache.set(address, { next: 0, data: null, fetchedAt: null, stale: true });
    const entry = cache.get(address);
    if (entry.pending) return entry.pending;
    const snapshot = () => {
      const usable = entry.fetchedAt !== null && now() - entry.fetchedAt < maxAge;
      return { data: usable ? entry.data : null, fetchedAt: entry.fetchedAt, nextRequestAt: entry.next, stale: entry.stale || !usable };
    };
    const requestedAt = now();
    if (requestedAt < entry.next) return snapshot();
    entry.pending = (async () => {
      try {
        const response = await fetcher(address, { signal: AbortSignal.timeout(9000), headers: { Accept: 'application/json' } });
        if (!response.ok) throw new Error('Upstream response ' + response.status);
        const data = await response.json();
        if (!Array.isArray(rows ? data?.[rows] : data)) throw new Error('Unexpected feed format');
        entry.data = data;
        entry.fetchedAt = now();
        entry.stale = false;
        entry.next = requestedAt + interval;
      } catch {
        entry.stale = true;
        entry.next = requestedAt + Math.min(interval, 60_000);
      }
      return snapshot();
    })().finally(() => { entry.pending = null; });
    return entry.pending;
  };
}
