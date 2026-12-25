// D-FINE (Apache-2.0) through onnxruntime, and video frames through ffmpeg (file or RTSP camera).
import * as ort from 'onnxruntime-node';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SIZE = 640;

export async function loadDetector(model = 'm') {
  const session = await ort.InferenceSession.create(join(HERE, 'models', `dfine_${model}.onnx`), { logSeverityLevel: 3 });
  const labels = JSON.parse(readFileSync(join(HERE, 'models', `dfine_${model}.config.json`), 'utf8')).id2label;
  const input = new Float32Array(3 * SIZE * SIZE);
  /** rgb: SIZE×SIZE×3 bytes. Returns [{cls, score, box}] with box as fractions of the frame. */
  return async function detect(rgb, minScore = 0.3) {
    const px = SIZE * SIZE;
    for (let i = 0; i < px; i++) for (let c = 0; c < 3; c++) input[c * px + i] = rgb[i * 3 + c] / 255;
    const out = await session.run({ pixel_values: new ort.Tensor('float32', input, [1, 3, SIZE, SIZE]) });
    const logits = out.logits.data, boxes = out.pred_boxes.data, [, queries, classes] = out.logits.dims;
    const dets = [];
    for (let q = 0; q < queries; q++) {
      let best = 0;
      for (let c = 1; c < classes; c++) if (logits[q * classes + c] > logits[q * classes + best]) best = c;
      const score = 1 / (1 + Math.exp(-logits[q * classes + best]));
      if (score < minScore) continue;
      const [cx, cy, w, h] = boxes.subarray(q * 4, q * 4 + 4);
      dets.push({ cls: labels[best], score, box: [cx - w / 2, cy - h / 2, w, h] });
    }
    return dets;
  };
}

/** Async iterator of { t, rgb } at `fps`. For live cameras only the newest frame is kept, so we never lag behind. */
export async function* frames(source, fps = 4) {
  const live = /^rtsps?:|^https?:/i.test(source);
  const ff = spawn('ffmpeg', ['-loglevel', 'error', ...(source.startsWith('rtsp') ? ['-rtsp_transport', 'tcp'] : []), '-i', source, '-an', '-vf', `fps=${fps},scale=${SIZE}:${SIZE}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const frameSize = SIZE * SIZE * 3;
  let buf = Buffer.alloc(0), n = 0;
  try {
    for await (const chunk of ff.stdout) {
      buf = Buffer.concat([buf, chunk]);
      if (live && buf.length > frameSize * 2) { const skip = Math.floor(buf.length / frameSize) - 1; n += skip; buf = buf.subarray(skip * frameSize); }
      while (buf.length >= frameSize) {
        yield { t: n++ / fps, rgb: buf.subarray(0, frameSize) };
        buf = buf.subarray(frameSize);
      }
    }
    if (n === 0) throw new Error(`No video from ${source}`);
  } finally { ff.kill(); }
}
