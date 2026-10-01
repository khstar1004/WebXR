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
