/**
 * numpy `.npy` v1.0 for a C-order typed array -- what the dataset writers
 * hand to training code, readable with `np.load` and no dependency here.
 *
 * @param {ArrayBufferView} typed
 * @param {number[]} shape
 * @param {string} descr numpy dtype, e.g. '<u2', '|u1'
 */
export function npy(typed, shape, descr) {
  let head = `{'descr': '${descr}', 'fortran_order': False, 'shape': (${shape.join(', ')}${shape.length === 1 ? ',' : ''}), }`;
  const total = 10 + head.length + 1;
  head += ' '.repeat((64 - (total % 64)) % 64) + '\n';
  const pre = Buffer.alloc(10);
  pre.write('\x93NUMPY', 0, 'latin1');
  pre[6] = 1;
  pre[7] = 0;
  pre.writeUInt16LE(head.length, 8);
  return Buffer.concat([pre, Buffer.from(head, 'latin1'), Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength)]);
}

/** Base64 of little-endian uint16 to a Uint16Array (copies to align). */
export function u16FromB64(b) {
  const buf = Buffer.from(b, 'base64');
  return new Uint16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

/** Read a `.npy` (v1/v2, C order, little-endian u1/u2/f4) back: { data, shape, descr }. */
export function readNpy(bytes) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (b.toString('latin1', 0, 6) !== '\x93NUMPY') throw new Error('not a .npy');
  const major = b[6];
  const hlen = major === 1 ? b.readUInt16LE(8) : b.readUInt32LE(8);
  const off = (major === 1 ? 10 : 12) + hlen;
  const head = b.toString('latin1', major === 1 ? 10 : 12, off);
  const descr = /'descr':\s*'([^']+)'/.exec(head)[1];
  if (/'fortran_order':\s*True/.test(head)) throw new Error('fortran order not supported');
  const shape = /'shape':\s*\(([^)]*)\)/.exec(head)[1].split(',').map((s) => s.trim()).filter(Boolean).map(Number);
  const T = { '|u1': Uint8Array, '<u1': Uint8Array, '<u2': Uint16Array, '<f4': Float32Array, '<i4': Int32Array }[descr];
  if (!T) throw new Error(`dtype ${descr} not supported`);
  const raw = b.buffer.slice(b.byteOffset + off, b.byteOffset + b.length);
  return { data: new T(raw), shape, descr };
}
