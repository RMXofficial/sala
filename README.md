# Sala — café and restaurant management with AI invoice reading and camera checks

[![CI](https://github.com/RMXofficial/sala/actions/workflows/ci.yml/badge.svg)](https://github.com/RMXofficial/sala/actions/workflows/ci.yml)

> **Note:** a personal portfolio project, not a commercial product. All businesses, people and figures in it are demo data.

Sala runs a small café or restaurant from one Node.js server: QR ordering, a waiter app, floor plan, kitchen display, stock and recipes, payments, reservations, shifts and reports. Two AI features sit on top of that core:

- **Invoice OCR with Claude** turns a photo or PDF of a supplier invoice into structured lines that a person reviews before stock is booked.
- **On-site computer vision** counts served drinks and occupied tables, and raises alerts when the cameras and the till disagree.

The product UI is in Macedonian (the guest menu and website also speak Albanian and English). It is a working prototype with demo data; it has not been run in a real venue.

![Floor view](docs/screenshots/floor.png)

| Kitchen / bar display | Invoice OCR (demo sample) |
|---|---|
| ![Kitchen display](docs/screenshots/kitchen-display.png) | ![Invoice OCR](docs/screenshots/invoice-ocr.png) |
| **Camera alerts (simulated input)** | **Public website** |
| ![Camera alerts](docs/screenshots/camera-alerts.png) | ![Website](docs/screenshots/website.png) |

All screenshots use generated demo data.

## Architecture

```mermaid
flowchart LR
  subgraph Venue
    CAM[IP cameras] -->|RTSP| EDGE["Edge agent<br/>ffmpeg + D-FINE (ONNX)"]
  end
  subgraph Clients
    GUEST[Guest QR menu]
    STAFF["Staff app<br/>(PWA and Angular)"]
    KDS[Kitchen display]
  end
  EDGE -->|"counts, short clips on alarm"| API
  GUEST --> API
  STAFF --> API
  API["Node.js HTTP server"] -->|server-sent events| STAFF
  API -->|server-sent events| KDS
  API --> DB[(SQLite)]
  API -->|invoice image or PDF| CLAUDE[Claude API]
  CLAUDE -->|JSON matching a schema| API
  API -->|ESC/POS over TCP| PRN[Station printers]
```

## The AI parts

### Invoice OCR ([src/ocr.js](src/ocr.js))

1. The upload is sent to Claude with a JSON schema (`output_config.format`), so the reply has a fixed shape. The model is `claude-opus-5-5` by default (`OCR_MODEL`), with server-side fallback enabled.
2. The prompt tells the model to extract only what is printed, to return `null` plus a warning for unreadable values, and to ignore handwriting.
3. Lines are matched to stock ingredients by name (Cyrillic is transliterated to Latin), by pack size, and by matches staff confirmed earlier for the same supplier.
4. A person confirms every line. Nothing is booked automatically.
5. An invoice can also be compared with a goods receipt that is already booked, to show quantity and price differences.

In demo mode a fixed sample is returned and no API call is made, unless `OCR_DRIVER=claude` is set.

### Table occupancy and bar counting ([edge/](edge/))

- The edge agent runs on a computer inside the venue. Video stays there; the server receives numbers, and a short silent clip only when it asks for one after an alarm.
- Detection uses the pretrained D-FINE model through ONNX Runtime. The model is not fine-tuned.
- The counting rules are plain, testable functions in [edge/lib.js](edge/lib.js):
  - a drink counts once, after staying visible in the counter zone;
  - a person belongs to at most one table, based on the lower part of the body;
  - a median over recent frames removes passers-by;
  - mirrors, windows and screens can be marked as ignored areas.
- An alert is a prompt to check, not proof. Staff mark alerts as true or false, and a manual count can be entered to measure accuracy during a pilot.
- Cameras stay off until the owner confirms a legal checklist (signage, internal policy, data protection impact assessment).

### Evaluation

| Command | What it checks | What it does not tell you |
|---|---|---|
| `npm run eval` | Counting rules on **synthetic** detections with seeded noise (dropped frames, false detections, a passer-by) | Anything about model accuracy on real video |
| `node edge/eval.js --truth … --videos …` | Model plus rules on clips you label yourself (format described in the file) | No clips or labels are included |
| `npm test` | API flows, including OCR review, camera alerts and the counting rules | Real OCR quality |

The synthetic run is useful because it shows a weakness: with some seeds, dropped frames and position jitter make one glass count twice. No accuracy figure is claimed for OCR or for the vision pipeline.

## Quick start

The server and tests require Node.js 22.13 or newer. Building the Angular client requires 22.22.3+, 24.15+ or 26+.

```bash
npm install
npm run web:install && npm run web:build   # Angular client, served at /ng/
npm run demo                               # http://localhost:3600
npm test
```

Demo data: a menu, 12 tables, stock, recipes, staff and four weeks of generated sales. Demo logins (phone / PIN), for local use only:

| Role | Phone | PIN |
|---|---|---|
| Owner | 070000001 | 1111 |
| Manager | 070000002 | 2222 |
| Waiter | 070000003 | 3333 |
| Kitchen | 070000006 | 6666 |

| URL | What it is |
|---|---|
| `/` | Public website with menu and reservations |
| `/app` | Staff app (PWA) |
| `/ng/` | Angular client |
| `/kds` | Kitchen / bar display |
| `/kiosk` | Clock-in tablet |
| `/lab` | In-browser vision demo (needs video clips, see below) |

To try real OCR, copy `.env.example` to `.env`, set `ANTHROPIC_API_KEY` and `OCR_DRIVER=claude`. This sends the uploaded document to the Anthropic API and is billed to your account.

**Cameras without hardware:** in the app, enable cameras, create a device token, then run `node scripts/edge-sim.js --token <token>`.

**Cameras with video files:** install `ffmpeg`, then `npm run edge:install` (downloads the model) and `npm run edge -- --token <token> --floor room.mp4`. See [docs/EDGE.md](docs/EDGE.md).

**Lab clips:** `sh scripts/fetch-lab-videos.sh` downloads stock footage from Mixkit and Pexels. It is not part of this repository and is covered by those sites' licences.

## What else is in it

- QR ordering with an HMAC-signed token per table; guests can order only while the table is open
- Offline-tolerant waiter orders, deduplicated by UUID
- Split bills, tips, refunds; pluggable fiscal receipt driver
- Stock, recipes, margins, write-offs, supplier order suggestions
- Reservations, waiting list, delivery webhooks, happy-hour pricing
- Shift generator, rotating-QR attendance, seven staff roles, TOTP 2FA, append-only audit log

## Design decisions

- **One process, SQLite (`node:sqlite`), no server framework.** A venue can run it on a mini PC next to the router, and it keeps working on the local network.
- **One server runtime dependency** (`@anthropic-ai/sdk`), loaded only when OCR is used.
- **Server-sent events** for live updates; the clients only need one-way push.
- **Human review for AI output.** OCR results are drafts and camera alerts are indicators.
- **Video stays on site**, which limits both privacy exposure and bandwidth.
- **Detection logic separated from the model**, so it can be tested without footage.

## Limitations

- Prototype; not used in production.
- Not tested with a real IP camera. Drink type is not recognised, and bottles are not counted by default.
- OCR has no accuracy evaluation set, and handwriting is not supported.
- Online card payments are a demo provider only. Fiscalisation and delivery platforms need real integrations.
- Two staff clients exist side by side (`/app` and the newer `/ng/`); not every screen has been moved to Angular.
- The `/lab` page loads TensorFlow.js from a CDN, and a few pages load fonts and a QR library from CDNs.
- Labour-law limits in the shift checker are defaults that have not been legally verified.

## Deployment notes

- The first non-demo start requires `OWNER_PIN` (6–8 digits).
- Behind a reverse proxy set `TRUST_PROXY=1` and forward `X-Forwarded-For`; turn off buffering for `/api/events` and `/api/t/`.
- `node scripts/backup.js data/sala.db backups/` makes a checked copy of the database.

## Licence

[MIT](LICENSE) © 2026 Boris Goshevski. Third-party models, libraries, fonts and footage keep their own licences and are not included in this repository.
