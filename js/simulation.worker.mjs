import { CancelledError, simulate, transferableBuffers } from './engine.mjs';
import { createLcg, createSeed } from './random.mjs';
import { createSelectors } from './quantiles.mjs';

const createSelector = createSelectors();
let active = null;
let queued = null;

// One computation runs at a time. Yield via the ordinary task queue so that
// cancel/run messages can interleave without the nested-timer minimum delay.
const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
const YIELD_MS = 4;

function createYield() {
  let last = performance.now();
  return () => {
    const now = performance.now();
    if (now - last < YIELD_MS) return;
    last = now;
    return new Promise(resolve => {
      if (!channel) {
        // Do not count the browser's timer delay as another slice of work.
        setTimeout(() => { last = performance.now(); resolve(); }, 0);
        return;
      }
      channel.port1.onmessage = () => resolve();
      channel.port2.postMessage(null);
    });
  };
}

async function run(request) {
  const token = { jobId: request.jobId, cancelled: false };
  active = token;
  const seed = Number.isInteger(request.seed) ? request.seed >>> 0 : createSeed();
  let lastProgressAt = 0;
  let lastPercent = -1;
  // Paths, aggregation and KDE alternate per strategy. Sum their partial
  // contributions instead of moving backwards when a new strategy starts.
  const weights = { reverse:12, paths:53, aggregate:25, distribution:10 };
  const done = { reverse:12, paths:0, aggregate:0, distribution:0 }; // non-positive expectancy skips reverse
  try {
    const result = await simulate(request.params, createLcg(seed), {
      createSelector,
      isCancelled: () => token.cancelled,
      yieldControl: createYield(),
      onProgress(progress) {
        const {stage, completed, total} = progress;
        done[stage] = weights[stage] * completed / total;
        const percent = done.reverse + done.paths + done.aggregate + done.distribution;
        const now = performance.now();
        if (percent === 100 || percent - lastPercent >= 1 || now - lastProgressAt >= 100) {
          lastPercent = percent; lastProgressAt = now;
          postMessage({ type:'progress', jobId:request.jobId, stage:progress.stage, percent });
        }
      }
    });
    if (token.cancelled) throw new CancelledError();
    postMessage({ type:'result', jobId:request.jobId, seed, result }, transferableBuffers(result));
  } catch (error) {
    if (error instanceof CancelledError || token.cancelled) postMessage({ type:'cancelled', jobId:request.jobId });
    else postMessage({ type:'error', jobId:request.jobId, message:error?.message || String(error) });
  } finally {
    if (active === token) active = null;
    if (queued) {
      const next = queued; queued = null;
      run(next);
    }
  }
}

self.addEventListener('message', event => {
  const message = event.data || {};
  if (message.type === 'cancel') {
    if (active && (message.jobId == null || active.jobId === message.jobId)) active.cancelled = true;
    if (queued && (message.jobId == null || queued.jobId === message.jobId)) {
      postMessage({ type:'cancelled', jobId:queued.jobId });
      queued = null;
    }
    return;
  }
  if (message.type !== 'run') return;
  if (active) {
    active.cancelled = true;
    if (queued) postMessage({ type:'cancelled', jobId:queued.jobId });
    queued = message;
  } else run(message);
});
