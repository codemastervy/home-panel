# Home Panel

A fast, tidy dashboard for Home Assistant, for phones, tablets, wall tablets and the TV.

**[Open the app](https://codemastervy.github.io/home-panel/)**. It's the full app, not a demo: nothing to sign up for, and everything you enter is saved in your browser on your device. Use "Try the demo house" there; to connect your own Home Assistant from the demo page, it needs an https address (Nabu Casa or your own), since browsers block http from an https page.

<p>
  <img src="docs/screenshots/laptop.png" alt="home-panel on a laptop" width="49%">
  <img src="docs/screenshots/laptop-2.png" alt="Another home-panel screen on a laptop" width="49%">
</p>
<p align="center"><img src="docs/screenshots/phone.png" alt="home-panel on a phone" width="280"></p>

- **Connects directly** to your Home Assistant over its WebSocket API with a long-lived access token. No add-on or server needed; live updates; reconnects by itself, including after a tablet has been asleep. If the connection is down, a command fails straight away: it's never saved up to open your garage later.
- **Rooms from your areas:** devices are grouped by the areas you've set in Home Assistant, with hidden, disabled and settings entities left out. Scenes and scripts without a room get their own group at the top.
- **Tap to use:** lights, switches, fans, covers, locks, media players, scenes, scripts, buttons and robot vacuums. Locks, garage doors and gates always ask first.
- **Hold (or ⋯) for more:** brightness, warmth and colour, fan speed, heat pump temperature and mode, blind position, media controls and volume, number and option helpers, camera snapshots, a day or week of history for sensors, and pinning to Favourites.
- **Worth knowing:** open doors and windows, unlocked locks, low batteries, smoke and leak alarms, and lights left on (turn off a room, or everything) show at the top.
- **At a glance:** clock, weather, who's home, and readable sensor states ("Open", "Motion", "19.5 °C").
- **Wall mode:** full screen with bigger tiles, for a wall tablet or the TV. Keeps the screen on where the browser allows it.
- **Yours to arrange:** order your favourites and hide what you don't need, without changing Home Assistant. Press / to search.
- **Demo house** to try it without a Home Assistant.

The address and token are stored only in this browser, the same way Home Assistant's own web app keeps its login. On a shared computer, untick "Stay connected on this device" and the token goes when the tab closes. Use an https address for anything outside your home network: over plain http, the token can be read on the way.

Pages on the same web address share browser storage. If you're cautious, host your own copy (it's only static files) instead of using the public demo page with a real token.

If Home Panel is served over https, connect to Home Assistant's https address too (browsers block https pages from opening plain ws:// connections).

## Sync across devices (optional, not switched on)

A Cloudflare Worker with passkey sign-in and a D1 database is ready in `worker/`, and the app side is in `src/cloud/`. It stays off until you deploy the Worker and set one repo variable. See [docs/CLOUD.md](docs/CLOUD.md).

## Run it

```sh
npm install
npm run dev      # http://localhost:5173
npm test
npm run build    # static files in dist/: put them on any web server, or in Home Assistant's www folder
```
