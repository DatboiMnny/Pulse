# Pulse

Manny's personal health tracker for the Amazfit Helio Strap. A small web app (PWA) hosted on GitHub Pages.

- **Today**: recovery score (HRV and resting HR vs your 30-day normal + last night's sleep), last night, vitals (HRV, resting/sleeping HR, SpO2, breathing, steps, active energy, VO2 max, wrist temp), Apple Health sync, live heart rate.
- **Sleep**: sleep score, stage timeline, stage minutes and %, efficiency, time to fall asleep, wake-ups, sleeping HR/HRV/SpO2, 14-night chart, sleep debt, bedtime consistency.
- **Workouts**: Pulse-recorded workouts (HR graph, zones, calories) plus Zepp workouts from Apple Health.
- **Trends**: 7/30/90 days of recovery, sleep, HRV, resting HR, night HR, SpO2, breathing, wrist temp, steps, energy, VO2 max, zones.
- **Me**: profile, max HR, goal, Day/Night theme, Apple Health import, backup/restore.

## Look
Rust and orange, light Helvetica numerals, dark see-through cards, one cream pill for whatever is selected. All styles are in `index.html`; charts are small SVG/CSS helpers at the top of `app.js` (`chart` is the shared frame with the tap/hover readout). Themes: Day, and a dimmer Night. `runner.webp` and `athlete.webp` are AI-generated pictures; icons are [Tabler Icons](https://tabler.io/icons) (MIT).

## Data in (iPhone)
Zepp syncs the Helio Strap's data to Apple Health. Pulse reads it two ways (`health.js`):
1. **Health export**: Health app › profile › Export All Health Data → pick `export.zip` in Pulse. Streamed with `DecompressionStream`, so large exports work.
2. **Pulse Sync shortcut** (guide in `shortcut.html`): copies the last 2 days as lines `Type|Start|End|Value|Unit|Source`; Pulse › Today › Paste.

Live heart rate uses Web Bluetooth: Chrome on Android, or the Bluefy browser on iPhone (Safari has no Web Bluetooth). Turn on **Heart rate broadcast** for the strap in Zepp first.

All data stays on the phone (localStorage keys `pl_*`). Nothing is sent anywhere.
