import type { WorkerRequest, WorkerResponse } from './types';
import { vectorizeImage } from './vectorize';

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (msg: WorkerResponse) => void;
};

ctx.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const msg = e.data;
  if (msg.type !== 'vectorize') return;
  try {
    const rgba = new Uint8ClampedArray(msg.data);
    const doc = vectorizeImage(rgba, msg.width, msg.height, msg.settings, (stage, pct) => {
      const progress: WorkerResponse = { type: 'progress', id: msg.id, stage, pct };
      ctx.postMessage(progress);
    });
    const done: WorkerResponse = { type: 'done', id: msg.id, doc };
    ctx.postMessage(done);
  } catch (err: any) {
    const error: WorkerResponse = {
      type: 'error',
      id: msg.id,
      message: err?.message ?? 'Vectorisation failed'
    };
    ctx.postMessage(error);
  }
};
