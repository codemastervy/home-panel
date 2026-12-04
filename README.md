# Home Panel

A fast, tidy dashboard for Home Assistant, for phones, tablets, wall tablets and the TV.

**[Open the app](https://codemastervy.github.io/home-panel/)**. It\'s the full app, not a demo: nothing to sign up for, and everything you enter is saved in your browser on your device. Use "Try the demo house" there; to connect your own Home Assistant from the demo page, it needs an https address (Nabu Casa or your own), since browsers block http from an https page.

<p>
  <img src="docs/screenshots/laptop.png" alt="home-panel on a laptop" width="49%">
  <img src="docs/screenshots/laptop-2.png" alt="Another home-panel screen on a laptop" width="49%">
</p>
<p align="center"><img src="docs/screenshots/phone.png" alt="home-panel on a phone" width="280"></p>

- **Connects directly** to your Home Assistant over its WebSocket API with a long-lived access token. No add-on or server needed; live updates; reconnects by itself.
- **Rooms from your areas:** devices are grouped by the areas you've set in Home Assistant, with hidden, disabled and settings entities left out. Scenes and scripts without a room get their own group at the top.
- **Tap to use:** lights, switches, fans, covers, locks, media players, scenes, scripts and buttons. Locks and garage doors ask first.
- **Hold (or ⋯) for more:** brightness, heat pump temperature and mode, blind open/stop/close, media controls and volume, camera snapshots, and pinning to Favourites.
- **At a glance:** clock, weather, who's home, and readable sensor states ("Open", "Motion", "19.5 °C").
- **Wall mode:** full screen with bigger tiles, for a wall tablet or the TV.
- **Demo house** to try it without a Home Assistant.

The address and token are stored only in this browser, the same way Home Assistant's own web app keeps its login.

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
