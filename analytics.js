const events = Object.freeze({
  visit: 'Visit',
  profile: 'Saved station profile',
  refresh: 'Manual refresh',
  activator: 'Used Activator modes filter',
  band: 'Used Band filter',
  path: 'Used Path modes filter',
  sources: 'Used Ranking sources filter',
  sample: 'Opened sample data',
  reports: 'Expanded path reports',
});

export function makeUsageCounter(endpoint, fetcher = fetch) {
  // The endpoint is a public collector URL. Never put an API key in the page.
  const configured = /^https:\/\/[a-z0-9][a-z0-9-]*\.goatcounter\.com\/count$/.test(endpoint ?? '');
  const seen = new Set();
  return {
    configured,
    count(event) {
      if (!configured || !Object.hasOwn(events, event) || seen.has(event)) return;
      seen.add(event);
      const url = new URL(endpoint);
      url.search = new URLSearchParams(event === 'visit' ? { p: '/', t: 'POTA Picks' } : { p: event, t: events[event], e: '1' });
      return fetcher(url, {
        method: 'GET', mode: 'no-cors', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', keepalive: true,
      }).catch(() => {});
    },
  };
}
