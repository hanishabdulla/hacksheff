# iPad 20-Minute Continuous Soak Test Plan

## 1. Objective & Pass / Fail Criteria

Validate sustained real-device performance, thermal stability, memory discipline, and PWA shell reliability of the Pearce 3D CAD workspace (`2CylinderEngine.glb` — 121,496 triangles, 82 nodes) during 20 minutes of continuous interactive rendering, MediaPipe hand tracking, copilot commands, and TTS playback on iPadOS.

### Quantitative Pass Gates
| Metric | Pass Threshold | Source |
| --- | --- | --- |
| Sustained Render FPS | **`>= 50 fps`** across all 20 minutes | `PerfHud` (`Render FPS`) |
| Frame Time p95 | **`<= 20 ms`** across all 20 minutes | `PerfHud` (`Frame p50 / p95`) |
| Tab Crashes / WebGL Context Losses | **`0`** crashes, **`0`** reloads, **`0`** context losses | Visual observation + Safari console |
| Tracking Continuity | Hand tracking stays responsive (`GPU` or clean fallback without freeze) | `PerfHud` (`Tracking`) |
| Thermal Throttling Behavior | Any dynamic quality-tier / DPR step-down keeps FPS `>= 50` and `p95 <= 20 ms` | `PerfHud` (`tier` / `dpr`) |
| Console / CSP Errors | **`0`** uncaught exceptions or CSP violations | Safari Web Inspector |

---

## 2. Device & Environment Pre-Flight (HTTPS + Add to Home Screen)

### Test Environment Log
| Field | Value |
| --- | --- |
| Date / Time | |
| Git Branch / Commit SHA | |
| iPad Model & Chip (e.g., iPad Pro M2 / M4, iPad Air) | |
| iPadOS Version | |
| Display Brightness (fix at 50%, True Tone / Auto-Brightness OFF) | 50% |
| Low Power Mode | **OFF** |
| Auto-Lock | **Never** |
| Power State (Battery % start -> end / Plugged-in?) | |
| Ambient Room Temperature | |

### HTTPS Serving Setup
iPadOS Safari requires a secure origin (**HTTPS**) for `getUserMedia` camera access (hand tracking), Service Worker registration (`/sw.js`), and standalone Home Screen PWA installation.

Choose one production HTTPS path before testing:
1. **Deployed Production Preview**: Open the HTTPS deployment URL (e.g., Vercel production build).
2. **Local Production Server Behind HTTPS Tunnel**:
   ```bash
   cd app
   npm run build
   npm run start
   ```
   Expose port `4173` through a trusted HTTPS tunnel or reverse proxy (do not use plain `http://` LAN IP for camera/SW verification).

### Add to Home Screen (PWA Standalone Install)
1. Open the HTTPS app URL in **Safari** on the iPad.
2. Wait for initial page load so `/sw.js` installs and caches the shell (`manifest.webmanifest`, `index.html`, built JS/CSS bundles).
3. Tap **Share** -> **Add to Home Screen** -> confirm **Chalk** -> tap **Add**.
4. Close Safari and launch **Chalk** from the Home Screen icon.
5. Verify standalone full-screen framing:
   - Manifest declares `start_url: "/"`, `scope: "/"`, `display: "standalone"`, and `display_override: ["fullscreen", "standalone"]`.
   - `app/index.html` sets `viewport-fit=cover`, `mobile-web-app-capable=yes`, `apple-mobile-web-app-capable=yes`, and `apple-mobile-web-app-status-bar-style=black-translucent`.
   - Confirm no Safari address bar chrome is shown and safe-area insets do not clip the header or bottom dock.

---

## 3. Enabling the `P` Perf HUD & Reading Telemetry

1. Connect a hardware keyboard (Magic Keyboard / Bluetooth keyboard) or trigger the debug hotkey `P` inside the Pearce 3D stage.
2. Confirm the bottom-left overlay (`PERF · P to hide`, implemented by `app/src/pearce/PerfHud.tsx` and `app/src/pearce/perfMonitor.ts`) is visible throughout the 20-minute run.
3. Optional: connect the iPad via USB-C to a Mac and attach **Safari Web Inspector** (`Develop -> <iPad> -> Chalk`) to monitor console warnings, WebGL context events, and Memory timelines in parallel.

### Telemetry Fields to Record
- **Render FPS**: 1-second rolling average frames/sec (`>= 50.0` target).
- **Frame p50 / p95 (ms)**: 2-second window frame interval percentiles (`p95 <= 20.0 ms` target).
- **Longest (10s) (ms)**: Worst single frame interval over the trailing 10 seconds (flag spikes `> 33 ms`).
- **Quality Tier / DPR**: Current `tier` and `dpr` from the header (`tier: full · dpr 2.0`, etc.) — records adaptive throttling.
- **Tracking**: `trackingFps · trackingLatencyMs (delegate)` (`GPU`, `CPU`, or `off`).
- **Draw / Tris**: WebGL draw calls and triangle count (expected baseline for `2CylinderEngine.glb`: ~231 calls / ~121,498 tris, rising in `section` mode).
- **JS Heap**: Shows `n/a` on Safari/WebKit (`performance.memory` is Chromium-only); use Safari Web Inspector Timelines if memory profiling is attached.

---

## 4. 20-Minute Continuous Workload Schedule

Run continuously without reloading the app for the full 20 minutes:

| Window | Phase | Actions to Perform Continuously |
| --- | --- | --- |
| **00:00 – 02:00** | Cold Boot & Onboarding | Launch from Home Screen, open **2-Cylinder Engine** (`2CylinderEngine.glb`), enable **Hands** camera tracking, complete the 3-step onboarding (`1. Pinch to grab & turn`, `2. Open palm 0.6s for menu`, `3. Two-hand pinch to pull apart`). |
| **02:00 – 06:00** | One-Hand Orbit & Radial Menu | Continuous one-hand pinch grab & rotate across all axes; trigger open-palm 0.6 s dwell to open the radial menu and select tools every ~45 s. |
| **06:00 – 10:00** | Two-Hand Explode & Parts | Repeatedly pull apart (two-hand pinch) and reassemble; tap/highlight individual engine sub-parts (`piston`, `crankshaft`, `connecting rod`) and test isolate/show all. |
| **10:00 – 14:00** | Cross-Section Load Peak | Enable **Section** plane and scrub slice offset continuously while orbiting (highest draw call & triangle load). |
| **14:00 – 17:00** | Copilot Voice & TTS + Barge-In | Run guided tour / voice commands, trigger TTS narration, interrupt mid-speech to verify `Paused — Shall I carry on?` barge-in flow, then resume or dismiss. |
| **17:00 – 19:00** | Off-Grid & Touch Fallback | Enable Airplane Mode (or Off-Grid toggle), temporarily cover camera / toggle hands off to confirm calm touch fallback (`1-finger orbit · pinch zoom · 2-finger twist`), test touch orbit/pinch/twist and **Reset**, then restore hands. |
| **19:00 – 20:00** | Thermal Steady-State Check | Re-enable hands and hold steady one-hand orbit for final 60 s; verify FPS recovery and zero leaks/freezes. |

---

## 5. Minute-by-Minute Recording Table

Record live values from the `P` Perf HUD at the end of each minute (`00` = initial steady baseline right after loading `2CylinderEngine.glb`):

| Minute | Workload Phase | Render FPS (`>= 50`) | Frame p95 ms (`<= 20`) | Longest 10s ms | Quality Tier / DPR | Tracking FPS & Lat | Thermal Throttling (None / Warm / Hot / Dimmed) | Crash / Context Loss (Y/N) | Notes |
| :---: | --- | ---: | ---: | ---: | --- | --- | --- | :---: | --- |
| `00` | Baseline (`idle` + load) | | | | | | | | |
| `01` | Onboarding + Hands Enable | | | | | | | | |
| `02` | Onboarding Complete | | | | | | | | |
| `03` | 1-Hand Rotate + Radial | | | | | | | | |
| `04` | 1-Hand Rotate + Radial | | | | | | | | |
| `05` | 1-Hand Rotate + Radial | | | | | | | | |
| `06` | 2-Hand Explode / Parts | | | | | | | | |
| `07` | 2-Hand Explode / Parts | | | | | | | | |
| `08` | 2-Hand Explode / Parts | | | | | | | | |
| `09` | 2-Hand Explode / Parts | | | | | | | | |
| `10` | Cross-Section + Orbit | | | | | | | | |
| `11` | Cross-Section + Orbit | | | | | | | | |
| `12` | Cross-Section + Orbit | | | | | | | | |
| `13` | Cross-Section + Orbit | | | | | | | | |
| `14` | Copilot Tour + TTS | | | | | | | | |
| `15` | Copilot + Barge-In | | | | | | | | |
| `16` | Copilot Tour + TTS | | | | | | | | |
| `17` | Off-Grid + Touch Fallback | | | | | | | | |
| `18` | Touch Twist + Reset | | | | | | | | |
| `19` | Final 1-Hand Thermal Check | | | | | | | | |
| `20` | Final Steady-State Check | | | | | | | | |

---

## 6. Final Verdict & Sign-Off

### Pass Criteria Checklist
- [ ] **All 21 readings (`00`–`20`) report Render FPS `>= 50.0 fps`**
- [ ] **All 21 readings (`00`–`20`) report Frame p95 `<= 20.0 ms`**
- [ ] **Zero (`0`) Safari tab crashes, reloads, or WebGL context losses**
- [ ] **Thermal throttling (if any) did not breach `>= 50 fps` / `p95 <= 20 ms`**
- [ ] **PWA standalone mode launched cleanly over HTTPS from Home Screen with zero layout clipping**
- [ ] **Zero uncaught JS console or CSP errors in Safari Web Inspector**

### Triage Notes (If Any Check Fails)
- **FPS `< 50` or `p95 > 20 ms` under `section` or thermal load**: Check `tier` and `dpr` transitions in `PerfHud`, verify MediaPipe tracking cadence/resolution isn't starving rAF, and inspect longest 10s frame spikes for GC pauses or shader recompilation.
- **Camera or Service Worker unavailable**: Confirm the URL is valid HTTPS (not HTTP LAN IP) and that Safari privacy/camera permissions are granted for the origin.
- **Touch/gestures conflict in standalone mode**: Verify `touch-action: none` on `.pearce-gl-canvas` and safe-area margins under `viewport-fit=cover`.

**Tester Sign-Off**: `_____________________` | **Result**: `PASS / FAIL` | **Min FPS**: `_____` | **Max p95 (ms)**: `_____`
