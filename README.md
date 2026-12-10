# Pulse

Manny's personal health tracker for the Amazfit Helio Strap. A small web app (PWA) hosted on GitHub Pages.

- **Now**: connect the strap over Bluetooth, live heart rate and zone, record workouts, 1-minute morning check (resting heart rate + HRV).
- **Workouts**: saved workouts with heart rate graph, zones, calories; weekly active-minutes ring.
- **Trends**: 7/30-day active minutes, energy burned, resting heart rate, HRV and time in zones.
- **Me**: age, weight, sex, max heart rate, goal, theme, backup/restore.

Needs Chrome on Android (Web Bluetooth). Turn on **Heart rate broadcast** for the strap in the Zepp app first. The strap only shares live heart rate; sleep and steps stay in Zepp.

All data stays on the phone (localStorage keys `pl_*`). Nothing is sent anywhere.
