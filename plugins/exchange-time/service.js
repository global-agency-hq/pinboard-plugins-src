// Per-widget micro-service for the exchange-time widget.
//
// We poll public /time endpoints of crypto exchanges, but the naive
// "offset = serverTime - midpoint(t1, t4)" estimate jitters by ±RTT/2 every
// sample — which on a fresh TCP/TLS connection is ±200ms or worse. Two
// mitigations:
//
//   1. Reuse HTTPS connections via undici keep-alive so subsequent samples
//      pay only the actual round-trip, not a full TLS handshake.
//   2. Keep a rolling window of samples per exchange and report the offset
//      from the sample with the LOWEST RTT (NTP's classic filter trick:
//      smaller RTT ⇒ tighter bound on the midpoint approximation).
//
// The widget gets back min / p50 / p95 / last RTT for the tooltip but only
// uses `bestOffset` and `bestRtt` for the main numbers.

const https = require('https');

// Per-origin connection pooling via keep-alive: after the first request the
// TLS handshake is reused, so subsequent RTTs measure actual network latency
// rather than handshake overhead.
const keepAliveAgent = new https.Agent({
  keepAlive:      true,
  keepAliveMsecs: 30_000,
  maxSockets:     2,
  maxFreeSockets: 2,
  timeout:        10_000,
});

// GET a JSON endpoint over the keep-alive agent. Resolves with
// { statusCode, body }.
function httpsGetJSON(urlStr, timeoutMs) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(urlStr); } catch (e) { return reject(e); }

    const req = https.request({
      host:    u.hostname,
      port:    u.port || 443,
      path:    u.pathname + u.search,
      method:  'GET',
      agent:   keepAliveAgent,
      headers: { 'Accept': 'application/json', 'User-Agent': 'Pinboard/0.3' },
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end',  () => {
        resolve({ statusCode: res.statusCode, body: Buffer.concat(chunks).toString('utf8') });
      });
      res.on('error', reject);
    });

    req.on('error',   reject);
    req.on('timeout', () => req.destroy(new Error(`timeout after ${timeoutMs}ms`)));
    req.end();
  });
}

// Coerce a numeric-or-string field to a finite millisecond timestamp, or null.
function num(v) {
  const n = typeof v === 'string' ? Number(v) : v;
  return (typeof n === 'number' && Number.isFinite(n)) ? n : null;
}

// Each entry maps an exchange to its public time endpoint and a function that
// pulls the server's millisecond timestamp out of the parsed JSON.
const EXCHANGES = [
  { name: 'Binance', url: 'https://api.binance.com/api/v3/time',
    extract: (d) => num(d.serverTime) },

  { name: 'Bybit',   url: 'https://api.bybit.com/v5/market/time',
    extract: (d) => {
      if (typeof d.time === 'number') return d.time;
      if (d?.result?.timeNano)   return Math.round(Number(d.result.timeNano) / 1e6);
      if (d?.result?.timeSecond) return Number(d.result.timeSecond) * 1000;
      return null;
    } },

  { name: 'OKX',     url: 'https://www.okx.com/api/v5/public/time',
    extract: (d) => num(d?.data?.[0]?.ts) },

  { name: 'MEXC',    url: 'https://api.mexc.com/api/v3/time',
    extract: (d) => num(d.serverTime) },

  { name: 'Bitget',  url: 'https://api.bitget.com/api/v2/public/time',
    extract: (d) => num(d?.data?.serverTime ?? d?.serverTime) },

  { name: 'BingX',   url: 'https://open-api.bingx.com/openApi/swap/v2/server/time',
    extract: (d) => num(d?.data?.serverTime ?? d?.serverTime) },

  { name: 'Gate',    url: 'https://api.gateio.ws/api/v4/spot/time',
    extract: (d) => num(d?.server_time) },

  { name: 'HTX',     url: 'https://api.huobi.pro/v1/common/timestamp',
    extract: (d) => num(d?.data) },

  { name: 'KuCoin',  url: 'https://api.kucoin.com/api/v1/timestamp',
    extract: (d) => num(d?.data) },
];

const WINDOW_SIZE = 20;
const POLL_MS     = 3_000;
const TIMEOUT_MS  = 5_000;

function percentile(sortedArr, p) {
  if (!sortedArr.length) return null;
  const idx = Math.min(sortedArr.length - 1,
                       Math.max(0, Math.ceil((p / 100) * sortedArr.length) - 1));
  return sortedArr[idx];
}

module.exports = (ctx) => {
  // Per-exchange ring buffer of recent successful samples.
  // sample: { rtt, offset, serverTime, at }
  const history = new Map();
  const errors  = new Map(); // name → { msg, at }
  let inFlight = false;

  function pushSample(name, sample) {
    let arr = history.get(name);
    if (!arr) { arr = []; history.set(name, arr); }
    arr.push(sample);
    while (arr.length > WINDOW_SIZE) arr.shift();
    errors.delete(name);
  }

  async function fetchOne(ex) {
    const t1 = Date.now();
    try {
      const { statusCode, body } = await httpsGetJSON(ex.url, TIMEOUT_MS);
      const t4 = Date.now();
      if (statusCode !== 200) throw new Error(`HTTP ${statusCode}`);
      const data = JSON.parse(body);
      const serverTime = ex.extract(data);
      if (typeof serverTime !== 'number' || !Number.isFinite(serverTime)) {
        throw new Error('cannot parse serverTime');
      }
      const rtt = t4 - t1;
      // NTP-style midpoint approximation, corrected by our own NTP offset so
      // the result is "exchange − true wall-clock" rather than "exchange −
      // local clock".
      const myMidpoint = (t1 + t4) / 2 + ctx.getNtpOffset();
      const offset = serverTime - myMidpoint;
      pushSample(ex.name, { rtt, offset, serverTime, at: Date.now() });
    } catch (e) {
      errors.set(ex.name, { msg: e?.message || String(e), at: Date.now() });
    }
  }

  async function refreshAll() {
    if (inFlight) return;
    inFlight = true;
    try {
      // Parallel — keep-alive sockets are per-origin so they don't fight.
      await Promise.allSettled(EXCHANGES.map(fetchOne));
    } finally {
      inFlight = false;
    }
  }

  // Warm-up: a quick burst so the window has a few samples within ~5s.
  (async () => {
    for (let i = 0; i < 3; i++) {
      await refreshAll();
      await new Promise((r) => setTimeout(r, 500));
    }
  })().catch(() => {});

  setInterval(() => { refreshAll().catch(() => {}); }, POLL_MS);

  function statsFor(name) {
    const arr = history.get(name) || [];
    const err = errors.get(name);
    if (!arr.length) {
      return {
        name,
        ok: false,
        samples: 0,
        error: err ? err.msg : 'pending',
      };
    }
    const rtts = arr.map((s) => s.rtt).sort((a, b) => a - b);
    // The min-RTT sample yields the most accurate offset estimate.
    let best = arr[0];
    for (const s of arr) if (s.rtt < best.rtt) best = s;
    const last = arr[arr.length - 1];

    return {
      name,
      ok: true,
      samples:     arr.length,
      window:      WINDOW_SIZE,
      bestOffset:  best.offset,
      bestRtt:     best.rtt,
      medianRtt:   percentile(rtts, 50),
      p95Rtt:      percentile(rtts, 95),
      lastRtt:     last.rtt,
      lastOffset:  last.offset,
      at:          last.at,
      // staleErr: surface a recent error even though we still have samples,
      // so the widget can hint that the latest poll failed.
      staleErr:    err ? err.msg : null,
      staleErrAt:  err ? err.at  : null,
    };
  }

  // `exParam` (the widget's "?ex=Binance,Bybit,…" selection) narrows and
  // orders the result. Unknown names are ignored; an empty/absent param
  // returns every exchange. The poller always samples them all regardless.
  function snapshot(exParam) {
    let names = EXCHANGES.map((ex) => ex.name);
    if (typeof exParam === 'string' && exParam.trim()) {
      const want = new Set(exParam.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
      const picked = names.filter((n) => want.has(n.toLowerCase()));
      if (picked.length) names = picked;
    }
    return {
      ntpOffset:      ctx.getNtpOffset(),
      fetchedAt:      Date.now(),
      pollIntervalMs: POLL_MS,
      windowSize:     WINDOW_SIZE,
      exchanges:      names.map(statsFor),
    };
  }

  return {
    routes: {
      'GET /times':    async ({ query }) => ({ json: snapshot(query && query.ex) }),
      'POST /refresh': async ({ query }) => {
        await refreshAll();
        return { json: snapshot(query && query.ex) };
      },
    },
  };
};
