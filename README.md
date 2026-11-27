# Squall

Live storm-cell radar. Rain, thunder, hail, and tornado cells are drawn on a map with motion arrows, NWS warnings, and a RainViewer radar overlay.

## Run

Requires Node.js 22.

```bash
npm install
npm run dev
```

Open http://localhost:8080.

Keep `.grok/app-env.json` so sign-in stays off. Weather data comes from public NWS, Iowa State Mesonet, and RainViewer feeds. No API key is required.

This app uses server functions, so it needs a Node host (Vercel, Railway, Fly, or a VPS). A static file host is not enough.

```bash
npm run build
```
