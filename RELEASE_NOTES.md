# Release notes

Body for `gh release create`, consumed by [`scripts/release.js`](scripts/release.js)
(`--notes-file`, default `RELEASE_NOTES.md`). Edit this to match the plugin and
version you are tagging, then run `npm run release <plugin>`.

---

## v1.0.0

First public release of the Pinboard trading plugins.

### Trading Sessions

24-hour timeline of crypto and stock sessions on a single UTC axis.

- Asia / EU / US / NYSE / CME lanes with an NTP-accurate now-line.
- Sessions are fully configurable from the control panel: name, colour,
  start/end (24h `HH:MM`, UTC; wraps past midnight when end < start) and a
  per-session day-of-week selector — untick Sat/Sun for stocks and futures.
- Footer countdowns: daily candle close (00:00 UTC) and Deribit weekly options
  expiry (Fri 08:00 UTC); each can be hidden or relabelled.

### Exchange time

Live clock offset (Δ) and round-trip latency (RTT) to public exchange time
endpoints.

- Nine exchanges: Binance, Bybit, OKX, MEXC, Bitget, BingX, Gate, HTX, KuCoin —
  pick which to compare from the control panel.
- NTP-corrected, NTP-style filtering: keeps a rolling window per exchange and
  reports the offset from the lowest-RTT sample for a tighter estimate; HTTPS
  keep-alive so samples measure network latency, not handshake overhead.
- Visual styling aligned with the investing-economic-calendar widget; the card
  frame scales proportionally with the number of exchanges shown.

### Install

Drag the attached `.zip` onto the **Plugins** panel in the Pinboard control
panel (`http://127.0.0.1:7777/`), or `POST /plugins/install` with the raw bytes.

Each build emits a `*.zip.sha256` sidecar (printed by `npm run build:plugins`) —
verify the download against it.
