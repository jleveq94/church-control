// sACN (ANSI E1.31) wire format, shared by the sACN block (send and receive) and the tests.
//
// A data packet has three nested layers:
//   root layer    - ACN packet identifier "ASC-E1.17", the sender's 16-byte CID
//   framing layer - source name, priority, sequence number, options (bit 6 = stream terminated), universe
//   DMP layer     - a DMX start code (0) followed by up to 512 channel slots (0..255)
// It travels over UDP port 5568, to multicast group 239.255.<universe hi>.<universe lo> (or unicast).

export const SACN_PORT = 5568;
export const LOSS_MS = 2500;         // E1.31 network data-loss timeout: a source is "gone" after this quiet

// The multicast group a universe is streamed to.
export const multicastFor = u => `239.255.${(u >> 8) & 0xff}.${u & 0xff}`;

// Build a full 638-byte E1.31 data packet. `data` is up to 512 channel bytes (0..255).
export function packet({ cid, name = 'Church Control', priority = 100, seq = 0, universe = 1, data, terminated = false }) {
  const b = Buffer.alloc(638);
  // --- root layer ---
  b.writeUInt16BE(0x0010, 0); b.writeUInt16BE(0, 2);          // preamble / postamble size
  b.write('ASC-E1.17', 4, 'ascii');                          // ACN packet identifier (12 bytes, null padded)
  b.writeUInt16BE(0x7000 | (638 - 16), 16);                  // flags + length
  b.writeUInt32BE(0x00000004, 18);                           // vector: E1.31 data packet
  (Buffer.isBuffer(cid) ? cid : Buffer.from(String(cid), 'hex')).copy(b, 22);
  // --- framing layer ---
  b.writeUInt16BE(0x7000 | (638 - 38), 38);
  b.writeUInt32BE(0x00000002, 40);                           // vector: E1.31 data
  b.write(String(name).slice(0, 63), 44, 'utf8');            // source name (64 bytes)
  b[108] = priority;                                         // 0..200
  b.writeUInt16BE(0, 109);                                   // synchronization address
  b[111] = seq & 0xff;                                       // sequence number
  b[112] = terminated ? 0x40 : 0;                            // options: bit 6 = stream terminated
  b.writeUInt16BE(universe, 113);
  // --- DMP layer ---
  b.writeUInt16BE(0x7000 | (638 - 115), 115);
  b[117] = 0x02;                                             // vector: set property
  b[118] = 0xa1;                                             // address type & data type
  b.writeUInt16BE(0, 119);                                   // first property address
  b.writeUInt16BE(1, 121);                                   // address increment
  b.writeUInt16BE(513, 123);                                 // property value count: start code + 512 slots
  b[125] = 0;                                                // DMX start code
  (Buffer.isBuffer(data) ? data : Buffer.alloc(512)).copy(b, 126, 0, 512);
  return b;
}

// Parse an E1.31 data packet. Returns null if it isn't one.
export function parse(m) {
  if (m.length < 126 || m.toString('ascii', 4, 13) !== 'ASC-E1.17' || m.readUInt32BE(18) !== 4 || m.readUInt32BE(40) !== 2) return null;
  const slots = Math.max(0, m.readUInt16BE(123) - 1);        // minus the start code
  return {
    cid: m.toString('hex', 22, 38),
    name: m.toString('utf8', 44, 108).replace(/\0.*$/s, ''),
    priority: m[108],
    sequence: m[111],
    terminated: !!(m[112] & 0x40),
    universe: m.readUInt16BE(113),
    startCode: m[125],
    data: m.subarray(126, 126 + slots),
  };
}

// A fresh random 16-byte component identifier (CID), as a hex string.
export const randomCid = () => Buffer.from(Array.from({ length: 16 }, () => Math.floor(Math.random() * 256))).toString('hex');
