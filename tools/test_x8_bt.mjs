#!/usr/bin/env node
// Tests for x8_bt.js. Needs only Node:
//
//   node --test tools/test_x8_bt.mjs
//
// These check the framing and the packet layouts against what was read from the X8's stock
// firmware. They do not show that an X8 accepts the packets: that needs an AK-BT1.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const modulePath = new URL('../x8_bt.js', import.meta.url);
vm.runInThisContext(readFileSync(modulePath, 'utf8'), { filename: modulePath.pathname });
const B = globalThis.X8Bluetooth;

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');
const bytes = (text) => Uint8Array.from(text.split(' ').map((h) => parseInt(h, 16)));

test('COBS matches the published examples', () => {
    assert.equal(hex(B.cobsEncode([0x00])), '01 01');
    assert.equal(hex(B.cobsEncode([0x00, 0x00])), '01 01 01');
    assert.equal(hex(B.cobsEncode([0x11, 0x22, 0x00, 0x33])), '03 11 22 02 33');
    assert.equal(hex(B.cobsEncode([0x11, 0x00, 0x00, 0x00])), '02 11 01 01 01');
    const run = Array.from({ length: 254 }, (_, i) => i + 1);
    assert.equal(B.cobsEncode(run).length, 255);
    assert.equal(B.cobsEncode(run)[0], 0xff);
    assert.equal(hex(B.cobsEncode(run.concat([0])).slice(254)), 'fe 01 01');
});

test('COBS decodes what it encodes, at every length up to 600', () => {
    for (let length = 0; length <= 600; length += 1) {
        const data = Uint8Array.from({ length }, (_, i) => (i * 7 + length) % 5 === 0 ? 0 : (i % 255) + 1);
        const encoded = B.cobsEncode(data);
        assert.ok(!encoded.includes(0), `zero byte at length ${length}`);
        assert.deepEqual(B.cobsDecode(encoded), data, `length ${length}`);
    }
});

test('COBS refuses a block that runs past the end, and a zero inside', () => {
    assert.equal(B.cobsDecode([0x05, 0x11]), null);
    assert.equal(B.cobsDecode([0x03, 0x00, 0x11]), null);
});

test('a frame is the encoded packet between two zero bytes', () => {
    assert.equal(hex(B.frame(B.pressButton(B.BUTTON.REC))), '00 05 44 52 10 41 02 0b 01 01 01 01 01 01 01 01 00');
});

test('the reader joins frames that arrive in pieces', () => {
    const reader = new B.FrameReader();
    const stream = [...B.frame(B.pressButton(8)), ...B.frame(B.pressButton(9))];
    const frames = [];
    for (let i = 0; i < stream.length; i += 5) frames.push(...reader.push(stream.slice(i, i + 5)));
    assert.equal(frames.length, 2);
    assert.equal(hex(frames[1]), hex(B.pressButton(9)));
});

test('requests are 14 bytes with big-endian numbers', () => {
    assert.equal(hex(B.pressButton(B.BUTTON.MARK)), '44 52 10 41 00 18 00 00 00 00 00 00 00 00');
    assert.equal(hex(B.getStatus(B.STATUS.TRANSPORT)), '44 52 20 42 00 00 00 00 00 00 00 00 00 00');
    assert.equal(hex(B.setSetting(0x0ff0, [1, 0x1234])), '44 52 30 41 0f f0 00 01 12 34 00 00 00 00');
    assert.equal(hex(B.getSetting(0x0d04)), '44 52 30 42 0d 04 00 00 00 00 00 00 00 00');
    assert.equal(hex(B.getFileName()), '44 52 f0 41 32 00 00 00 00 00 00 00 00 00');
});

test('packets from the X8 are read, with 4 spare bytes after the 14', () => {
    assert.deepEqual(B.parse(bytes('44 52 20 20 00 82 00 00 00 00 00 00 00 00 00 00 00 00')),
        { type: 'transport', code: 0x82, state: 'recording' });
    assert.deepEqual(B.parse(bytes('44 52 20 20 11 03 00 00 00 0a 00 00 01 00 00 00 00 00')),
        { type: 'counter', rateIndex: 3, seconds: [10, 256] });
    assert.deepEqual(B.parse(bytes('44 52 20 20 31 00 00 0e 10 00 00 00 00 00')),
        { type: 'remaining', seconds: 3600 });
    assert.deepEqual(B.parse(bytes('44 52 30 20 0d 04 00 07 00 00 00 00 00 00')),
        { type: 'setting', number: 0x0d04, values: [7, 0, 0, 0] });
    assert.deepEqual(B.parse(bytes('44 52 20 22 80 00 00 00 00 00 00 00 00 00')), { type: 'keep-alive' });
    assert.equal(B.parse(bytes('44 52 30 a5 0d 04 00 07 00 00 00 00 00 00')).reason, 'unknown');
    assert.equal(B.parse(bytes('41 54 0d 0a')), null);
});

test('a file name payload is read as UTF-16 with the low byte first (assumed)', () => {
    const packet = bytes('44 52 f0 20 32 00 00 00 00 00 00 00 00 06 41 00 2e 00 57 00');
    assert.deepEqual(B.parse(packet), { type: 'file-name', name: 'A.W' });
});

test('meters give 12 levels and the two master levels', () => {
    const header = bytes('44 52 f0 20 30 00 2d 2e 00 63 00 00 00 18');
    const payload = Uint8Array.from({ length: 24 }, (_, i) => i);
    const parsed = B.parse(Uint8Array.from([...header, ...payload]));
    assert.equal(parsed.type, 'meters');
    assert.deepEqual(parsed.levels, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    assert.deepEqual(parsed.master, [0x2d, 0x2e]);
});
