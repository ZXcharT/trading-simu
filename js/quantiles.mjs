// Only the dedicated worker imports this module. Both implementations take
// the same column and return exact (non-interpolated) order statistics.
const HIGH = new Uint16Array(new Float64Array([1]).buffer).indexOf(0x3ff0);
const highWords = array => new Uint16Array(array.buffer, array.byteOffset, 4 * array.length);

export function jsSelector(column, ranks) {
  const input = highWords(column);
  const grouped = new Float64Array(column.length);
  const keys = highWords(grouped);
  const ends = new Uint32Array(0x8000);
  const out = new Float64Array(3);
  return () => {
    // Positive finite equity has the same order as its unsigned bits. Use
    // the high word to group, then sort the original doubles within each
    // requested group. A repeated group only needs to be sorted once.
    let lo = ends.length, hi = 0;
    for (let i = HIGH; i < input.length; i += 4) {
      const key = input[i];
      ends[key]++;
      if (key < lo) lo = key;
      if (key > hi) hi = key;
    }
    let offset = 0;
    for (let k = lo; k <= hi; k++) {
      const count = ends[k];
      ends[k] = offset;
      offset += count;
    }
    for (let i = 0; i < column.length; i++) grouped[ends[input[i*4 + HIGH]]++] = column[i];
    let sortedEnd = 0;
    for (let i = 0; i < 3; i++) {
      const rank = ranks[i], key = keys[rank*4 + HIGH], end = ends[key];
      if (end > sortedEnd) {
        grouped.subarray(key === lo ? 0 : ends[key-1], end).sort();
        sortedEnd = end;
      }
      out[i] = grouped[rank];
    }
    ends.fill(0, lo, hi+1);
    return out;
  };
}

export async function loadKernel() {
  if (typeof WebAssembly === 'undefined' || HIGH !== 3) return null;
  const response = await fetch(new URL('./quantiles.wasm', import.meta.url));
  if (!response.ok) throw new Error('Quantile module unavailable');
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer());
  const { memory, INPUT, OUTPUT, quantiles } = instance.exports;
  const input = new Float64Array(memory.buffer, INPUT.value, 2000);
  const output = new Float64Array(memory.buffer, OUTPUT.value, 3);
  if (typeof quantiles !== 'function') throw new Error('Missing quantile export');
  // Reject a stale binary with an incompatible interface before using it
  // on a real path. Two input values differ by just one ULP.
  input.set([1 + Number.EPSILON, 1e80, 1, 0.001, 2]);
  quantiles(5, 0, 2, 4);
  if (output[0] !== 0.001 || output[1] !== 1 + Number.EPSILON || output[2] !== 1e80) {
    throw new Error('Incompatible quantile module');
  }
  return { input, output, quantiles };
}

// The loader runs concurrently with risk and path generation. A slow or
// unavailable module must never block the first simulation or cancellation.
export function createSelectors(load = loadKernel) {
  // Recheck at each strategy boundary. A late load can still accelerate
  // the remaining strategies, without changing a column during a checkpoint.
  let kernel = null, cached = null;
  if (load) load().then(value => { kernel = value; cached = null; }).catch(() => {});
  return runs => {
    if (cached?.column.length === runs) return cached;
    const ranks = [0.1, 0.5, 0.9].map(p => Math.floor(runs * p));
    const useWasm = kernel && runs <= kernel.input.length;
    const column = useWasm ? kernel.input.subarray(0, runs) : new Float64Array(runs);
    function selectWasm() {
      try {
        kernel.quantiles(runs, ranks[0], ranks[1], ranks[2]);
        return kernel.output;
      } catch {
        // A trap leaves INPUT unchanged. Retire this instance and
        // finish the current job in JS without rewinding the RNG.
        kernel = null;
        selector.select = jsSelector(column, ranks);
        return selector.select();
      }
    }
    const selector = { column, select:useWasm ? selectWasm : jsSelector(column, ranks) };
    cached = selector;
    return selector;
  };
}
