const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// NXP NTAG213/215/216 §8.5.6, Table 5. Layout bytes at the start of page 4.
const NTAG213_LOCK_TLV = [0x01, 0x03, 0xa0, 0x0c, 0x34];
const NTAG213_FACTORY = [...NTAG213_LOCK_TLV, 0x03, 0x00, 0xfe];
function uriTlv(uri) {
  const payload = [0x04, ...Buffer.from(uri.slice('https://'.length))];
  const record = [0xd1, 1, payload.length, 0x55, ...payload];
  return [0x03, record.length, ...record, 0xfe];
}

// Exercise actual RF commands and EEPROM effects, including failure between individual page writes.
async function fixture(t, { nack = false, nackAt, tlv = [3, 3, 1, 2, 3, 254], capacity = 144, access = 0,
  previous = [3, 3, 9, 8, 7, 254] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stackchan-st25-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = fs.readFileSync(path.join(__dirname, '../robot/vendor/st25r3916.js'), 'utf8')
    .replace('from "timer"', 'from "./timer.mjs"')
    .replace('from "embedded:sensor/RFID/ndef"', 'from "./ndef.mjs"');
  fs.writeFileSync(path.join(dir, 'driver.mjs'), src);
  fs.writeFileSync(path.join(dir, 'timer.mjs'), 'export default { delay() {} };');
  fs.writeFileSync(path.join(dir, 'ndef.mjs'), `
    export const NDEF_MAX = 1024;
    export function encodeNdefOptions() { return Uint8Array.from(${JSON.stringify(Array.from(tlv))}); }
    export function extractNdefTlv(data, length) {
      let offset = 0;
      while (offset < length) {
        const type = data[offset++];
        if (type === 0) continue;
        if (type === 0xfe) return null;
        if (offset >= length) return;
        let size = data[offset++];
        if (size === 0xff) {
          if (offset + 2 > length) return;
          size = data[offset++] * 256 + data[offset++];
        }
        if (offset + size > length) return;
        if (type === 3) return size ? data.subarray(offset, offset + size) : null;
        offset += size;
      }
    }
    export function wrapNdef(message) {
      if (message?.[0] !== 0xd1 || message[1] !== 1 || message[3] !== 0x55 || message[4] !== 0x04) return;
      return { records: [{ tnf: 1, type: 'U', uri: 'https://' + new TextDecoder().decode(message.subarray(5)) }] };
    }
  `);
  const { default: Driver } = await import(pathToFileURL(path.join(dir, 'driver.mjs')));
  const exchanges = [], snapshots = [];
  class FakeBus {
    constructor() {
      this.reg = new Uint8Array(64); this.fifo = []; this.tx = []; this.memory = new Uint8Array(2048); this.attempt = 0;
      this.memory.set([0xe1, 0x10, capacity / 8, access], 12); this.memory.set(previous, 16);
      FakeBus.instance = this;
    }
    writeUint8(reg, value) { this.reg[reg] = value; }
    readUint8(reg) { if (reg === 0x7f) return 0x28; if (reg === 0x71) return 0x10; return this.reg[reg & 0x3f]; }
    writeBuffer(reg, data) { if (reg === 0x80) this.tx = Array.from(data); }
    readBuffer(reg, out) {
      out.fill(0);
      if (reg === 0x5a) { out[0] = 0x98; out[1] = 0x80; }
      else if (reg === 0x5e) out[0] = this.fifo.length;
      else if (reg === 0x9f) out.set(this.fifo.slice(0, out.length));
    }
    sendByte(cmd) {
      if (cmd === 0xc6 || cmd === 0xc7) this.fifo = [0x44, 0];
      if (cmd !== 0xc4 && cmd !== 0xc5) return;
      if (this.tx[0] === 0x93 && this.tx[1] === 0x20) this.fifo = [0x88, 4, 1, 2, 0x8f];
      else if (this.tx[0] === 0x93 && this.tx[1] === 0x70) this.fifo = [4];
      else if (this.tx[0] === 0x95 && this.tx[1] === 0x20) this.fifo = [3, 4, 5, 6, 4];
      else if (this.tx[0] === 0x95 && this.tx[1] === 0x70) this.fifo = [0];
      else if (this.tx[0] === 0x30) {
        exchanges.push({ operation: 'read', aux: this.reg[0x0a] });
        this.fifo = Array.from(this.memory.slice(this.tx[1] * 4, this.tx[1] * 4 + 16));
      } else if (this.tx[0] === 0xa2) {
        exchanges.push({ operation: 'write', aux: this.reg[0x0a], command: cmd, page: this.tx[1], data: this.tx.slice(2, 6) });
        const accepted = (this.reg[0x0a] & 0x80) && !nack && ++this.attempt !== nackAt;
        if (accepted) { this.memory.set(this.tx.slice(2, 6), this.tx[1] * 4); snapshots.push(this.memory.slice(16, 16 + capacity)); }
        this.fifo = accepted ? [0x0a] : [];
      } else this.fifo = [];
    }
    close() {}
  }
  const reader = new Driver({ sensor: { io: FakeBus } });
  return { reader, exchanges, snapshots, bus: FakeBus.instance };
}

test('Type 2 writes accept CRC-less ACKs and restore CRC for read-back', async t => {
  const f = await fixture(t);
  f.reader.writeNDEF({ uri: 'https://example.com' });
  const writes = f.exchanges.filter(x => x.operation === 'write');
  assert.equal(writes.length, 3);
  assert.deepEqual(writes.map(write => write.page), [4, 5, 4], 'length-zero first, payload next, final header last');
  assert.deepEqual(writes[0].data, [3, 0, 254, 0]);
  assert.ok(writes.every(x => (x.aux & 0x80) && x.command === 0xc4));
  assert.ok(f.exchanges.filter(x => x.operation === 'read').every(x => !(x.aux & 0x80)));
  assert.deepEqual(Array.from(f.bus.memory.slice(16, 22)), [3, 3, 1, 2, 3, 254]);
  f.reader.close();
});

test('a factory NTAG213 writes and reads back its URL without altering the five lock-control bytes', async t => {
  const uri = 'https://example.com/events';
  const tlv = uriTlv(uri);
  const f = await fixture(t, { previous: NTAG213_FACTORY, tlv });
  const { uidHex, sak, formatted, writable, capacity, ndef } = f.reader.inspect();
  assert.deepEqual({ uidHex, sak, formatted, writable, capacity, ndef }, {
    uidHex: '04010203040506', sak: 0, formatted: true, writable: true, capacity: 144, ndef: undefined,
  });
  assert.equal(f.reader.writeNDEF({ uri }).records[0].uri, uri);
  assert.equal(f.reader.readNDEF().records[0].uri, uri);
  const writes = f.exchanges.filter(exchange => exchange.operation === 'write');
  assert.deepEqual(writes[0].data, [0x34, 0x03, 0, 0xfe]);
  assert.equal(writes[0].page, 5);
  assert.equal(writes.at(-1).page, 5);
  assert.ok(writes.slice(1, -1).every(({ page }) => page >= 6 && page <= 39));
  assert.ok(f.snapshots.every(memory => NTAG213_LOCK_TLV.every((value, i) => memory[i] === value)));
  assert.ok(f.snapshots.slice(0, -1).every(memory => memory[6] === 0));
  assert.deepEqual(Array.from(f.bus.memory.slice(16, 21 + tlv.length)), [...NTAG213_LOCK_TLV, ...tlv]);
  f.reader.close();
});

test('factory NTAG215 and NTAG216 keep writing the NDEF header at page 4', async t => {
  const uri = 'https://example.com/visitor';
  for (const capacity of [496, 872]) {
    const f = await fixture(t, { previous: [0x03, 0, 0xfe], tlv: uriTlv(uri), capacity });
    assert.equal(f.reader.writeNDEF({ uri }).records[0].uri, uri);
    const writes = f.exchanges.filter(x => x.operation === 'write');
    assert.equal(writes[0].page, 4);
    assert.deepEqual(writes[0].data, [3, 0, 254, 0]);
    assert.equal(writes.at(-1).page, 4);
    f.reader.close();
  }
});

test('a used NTAG213 accepts the last available data byte and rejects overflow before any write', async t => {
  const base = 'https://example.com/';
  const uri = base + 'x'.repeat(139 - base.length);
  const tlv = uriTlv(uri);
  const old = 'https://example.com/previous';
  const previous = [...NTAG213_LOCK_TLV, ...uriTlv(old)];
  const fit = await fixture(t, { previous, tlv });
  fit.bus.memory.fill(0xa5, 160, 180);
  const protectedAfter = fit.bus.memory.slice(160);
  assert.equal(fit.reader.readNDEF().records[0].uri, old);
  assert.equal(fit.reader.writeNDEF({ uri }).records[0].uri, uri);
  assert.deepEqual(Array.from(fit.bus.memory.slice(16, 160)), [...NTAG213_LOCK_TLV, ...tlv]);
  assert.deepEqual(fit.bus.memory.slice(160), protectedAfter);
  assert.ok(fit.exchanges.filter(x => x.operation === 'write').every(({ page }) => page >= 5 && page <= 39));
  fit.reader.close();

  const excess = await fixture(t, { previous, tlv: uriTlv(uri + 'x') });
  const before = excess.bus.memory.slice();
  assert.throws(() => excess.reader.writeNDEF({ uri: uri + 'x' }), /too large/);
  assert.equal(excess.exchanges.some(x => x.operation === 'write'), false);
  assert.deepEqual(excess.bus.memory, before);
  excess.reader.close();
});

test('an interrupted NTAG213 payload or commit leaves an empty NDEF message and unchanged lock control', async t => {
  const uri = 'https://example.com/sticker';
  const tlv = uriTlv(uri);
  const lastWrite = Math.ceil((tlv.length - 3) / 4) + 2;
  for (const nackAt of [2, 4, lastWrite]) {
    const f = await fixture(t, { previous: NTAG213_FACTORY, tlv, nackAt });
    assert.throws(() => f.reader.writeNDEF({ uri }), /writePage failed/);
    assert.deepEqual(Array.from(f.bus.memory.slice(16, 24)), NTAG213_FACTORY);
    assert.ok(f.snapshots.every(memory => NTAG213_FACTORY.every((value, i) => memory[i] === value)));
    assert.equal(f.reader.readNDEF(), undefined);
    f.reader.close();
  }
});

test('failed Type 2 write restores the original CRC setting', async t => {
  const f = await fixture(t, { nack: true });
  assert.throws(() => f.reader.writeNDEF({ uri: 'https://example.com' }), /writePage failed/);
  assert.equal(f.bus.reg[0x0a] & 0x80, 0);
  f.reader.close();
});

test('an interrupted payload leaves an empty NDEF instead of exposing a partially written website', async t => {
  for (const nackAt of [2, 3, 4]) {
    const f = await fixture(t, { nackAt, tlv: [3, 9, 1, 2, 3, 4, 5, 6, 7, 8, 9, 254] });
    assert.throws(() => f.reader.writeNDEF({ uri: 'https://example.com' }), /writePage failed/);
    assert.equal(f.bus.memory[16], 3);
    assert.equal(f.bus.memory[17], 0, 'zero published length survives any payload/commit failure');
    assert.ok(f.snapshots.every(memory => memory[1] === 0));
    f.reader.close();
  }
});

test('extended NDEF length is also committed last and no reserved/configuration pages are touched', async t => {
  const payload = Array.from({ length: 256 }, (_, i) => i & 255);
  const tlv = [3, 255, 1, 0, ...payload, 254];
  const f = await fixture(t, { tlv, capacity: 496 });
  const protectedBefore = f.bus.memory.slice(0, 16), protectedAfter = f.bus.memory.slice(16 + 496);
  f.reader.writeNDEF({ uri: 'https://example.com' });
  const writes = f.exchanges.filter(x => x.operation === 'write');
  assert.deepEqual(writes.at(-1).data, [3, 255, 1, 0]);
  assert.ok(f.snapshots.slice(0, -1).every(memory => memory[1] === 0));
  assert.deepEqual(Array.from(f.bus.memory.slice(16, 16 + tlv.length)), tlv);
  assert.deepEqual(f.bus.memory.slice(0, 16), protectedBefore);
  assert.deepEqual(f.bus.memory.slice(16 + 496), protectedAfter);
  f.reader.close();
});

test('read-only, too-small and control-TLV layouts are rejected before mutating the NFC card', async t => {
  for (const [options, pattern] of [[{ access: 15 }, /locked/], [{ capacity: 8, tlv: Array(12).fill(3) }, /too large/],
    [{ capacity: 496, previous: NTAG213_FACTORY }, /layout/],
    [{ previous: [...NTAG213_LOCK_TLV, 0x03, 0x00, 0x02, 0x03, 0xa0, 0x10, 0x44, 0xfe] }, /layout/],
    [{ previous: [1, 3, 0xa0, 0x10, 0x44, 3, 0, 254] }, /layout/],
    [{ previous: [3, 3, 9, 8, 7, 2, 3, 0xa0, 0x10, 0x44, 254] }, /layout/]]) {
    const f = await fixture(t, options), before = f.bus.memory.slice();
    assert.throws(() => f.reader.writeNDEF({ uri: 'https://example.com' }), pattern);
    assert.equal(f.exchanges.some(exchange => exchange.operation === 'write'), false);
    assert.deepEqual(f.bus.memory, before);
    f.reader.close();
  }
});
