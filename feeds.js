const feeds = {
  spots: { url: 'https://api.pota.app/spot/activator', interval: 60_000, maxAge: 30 * 60_000 },
  kp: { url: 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json', interval: 300_000, maxAge: 6 * 3_600_000 },
  flux: { url: 'https://services.swpc.noaa.gov/products/summary/10cm-flux.json', interval: 900_000, maxAge: 48 * 3_600_000 },
  rbn: { url: 'https://www.hamqth.com/api/v2/rbn?modes=CW,RTTY&maxAge=300&include=locations', interval: 60_000, maxAge: 20 * 60_000, wrapped: true },
  cluster: { url: 'https://www.hamqth.com/api/v2/spots?modes=SSB&limit=150&include=locations', interval: 60_000, maxAge: 20 * 60_000, wrapped: true },
};

export function makeFeedReader(fetcher = fetch, now = Date.now) {
  const cache = new Map();
  return async function readFeed(name) {
    const { url, interval, maxAge, wrapped } = feeds[name];
    if (!cache.has(name)) cache.set(name, { next: 0, data: null, fetchedAt: null, stale: true });
    const entry = cache.get(name);
    if (entry.pending) return entry.pending;
    const snapshot = () => {
      const usable = entry.fetchedAt !== null && now() - entry.fetchedAt < maxAge;
      return { data: usable ? entry.data : null, fetchedAt: entry.fetchedAt, nextRequestAt: entry.next, stale: entry.stale || !usable };
    };
    const requestedAt = now();
    if (requestedAt < entry.next) return snapshot();
    entry.pending = (async () => {
      try {
        const response = await fetcher(url, { signal: AbortSignal.timeout(9000), headers: { Accept: 'application/json' } });
        if (!response.ok) throw new Error('Upstream response ' + response.status);
        const data = await response.json();
        if (!Array.isArray(wrapped ? data?.spots : data)) throw new Error('Unexpected feed format');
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
