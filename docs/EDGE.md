# Edge agent

A small computer in the venue reads the cameras, runs object detection and sends only numbers to Sala. Video stays on site. A 10–20 s clip without sound is sent only when the server asks for one after an alarm; clips are private and every view is logged.

## Setup

Requires Node.js 22+, `ffmpeg`, and hardware that can process at least 4 frames per second.

```bash
npm run edge:install                      # onnxruntime-node and the D-FINE model
npm run edge -- --url http://localhost:3600 --token <token>                    # camera addresses come from Sala
npm run edge -- --url http://localhost:3600 --token <token> --bar bar.mp4 --floor room.mp4
```

The model is D-FINE (Apache-2.0, `ustc-community/dfine-*-coco`, ONNX export by `onnx-community`), executed with ONNX Runtime (MIT).

- **Bar:** glasses and cups visible in the counter zone are counted. Bottles are skipped unless `--bottles` is given. `--cup` and `--wine` choose how a detection is reported.
- **Tables:** each person belongs to at most one table zone, smoothed with a median over recent frames.
- **Ignored areas:** draw them over mirrors, street windows and screens.

## API (header `X-Device: <token>`)

| Call | Body |
|---|---|
| `GET /api/edge/config` | returns cameras, stream addresses and zones (coordinates 0..1) |
| `POST /api/edge/heartbeat` | `{ cameras: [{ id, ok }] }` |
| `POST /api/edge/presence` | `{ cameraId, zones: [{ zoneId, people }] }` |
| `POST /api/edge/dispense` | `{ cameraId, events: [{ ts, type, confidence }] }` |
| `POST /api/edge/table-estimate` | `{ zoneId, glasses, plates }` (experimental) |
| `POST /api/edge/entrance` | `{ count }` |
| `GET /api/edge/clip-requests` | alarms waiting for a clip |
| `POST /api/edge/clips` | `{ cameraId, dataUrl, startTs, durationS, alertId? }` |

## Before using it with real cameras

Accuracy is unknown until measured in the venue: count drinks by hand for chosen intervals, mark each alert as true or false, and only then set thresholds. Table-level estimates must never be used for billing. Video surveillance has legal requirements (signage, internal policy, impact assessment) that must be met first.
