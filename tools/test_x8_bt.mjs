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

// x8_bt.js makes the unlock's check with x8_remote.js.
const remotePath = new URL('../x8_remote.js', import.meta.url);
vm.runInThisContext(readFileSync(remotePath, 'utf8'), { filename: remotePath.pathname });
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
        { type: 'transport', code: 0x82, state: 'standby' });
    assert.deepEqual(B.parse(bytes('44 52 20 20 11 03 00 00 00 0a 00 00 01 00 00 00 00 00')),
        { type: 'counter', rateIndex: 3, counter: 10, fileLength: 256 });
    assert.deepEqual(B.parse(bytes('44 52 20 20 31 00 00 0e 10 00 00 00 00 00')),
        { type: 'remaining', seconds: 3600 });
    assert.deepEqual(B.parse(bytes('44 52 30 20 0d 04 00 07 00 00 00 00 00 00')),
        { type: 'setting', number: 0x0d04, values: [7, 0, 0, 0] });
    assert.deepEqual(B.parse(bytes('44 52 20 22 80 00 00 00 00 00 00 00 00 00')), { type: 'keep-alive' });
    assert.equal(B.parse(bytes('44 52 30 a5 0d 04 00 07 00 00 00 00 00 00')).reason, 'unknown');
    assert.equal(B.parse(bytes('41 54 0d 0a')), null);
});

test('a file name payload is read as UTF-16 with the low byte first, as TASCAM\'s app reads it', () => {
    const packet = bytes('44 52 f0 20 32 00 00 00 00 00 00 00 00 06 41 00 2e 00 57 00');
    assert.deepEqual(B.parse(packet), { type: 'file-name', name: 'A.W' });
});

test('meters give inputs 1 to 6 with overload, tracks 1 to 6 and the stereo output, all in 7 bits', () => {
    const header = bytes('44 52 f0 20 30 00 ad 2e 00 63 00 00 00 18');
    const payload = Uint8Array.from({ length: 24 }, (_, i) => i === 1 ? 0x80 | 63 : i === 7 ? 0x80 | 99 : i);
    const parsed = B.parse(Uint8Array.from([...header, ...payload]));
    assert.deepEqual(parsed, {
        type: 'meters',
        inputs: [0, 63, 2, 3, 4, 5],
        overload: [false, true, false, false, false, false],
        tracks: [6, 99, 8, 9, 10, 11],
        output: [0x2d, 0x2e]
    });
});

test('the battery is the byte at offset 7 of status 0x20, sub-command 0x05', () => {
    assert.deepEqual(B.parse(bytes('44 52 20 20 20 05 00 05 00 00 00 00 00 00')), { type: 'battery', level: 5 });
    assert.deepEqual(B.parse(bytes('44 52 20 20 20 05 00 09 00 00 00 00 00 00')), { type: 'battery', level: 9 });
    assert.equal(B.parse(bytes('44 52 20 20 20 10 02 00 00 00 00 00 00 00')).type, 'flag');
});

test('transport states: searching, and the recording guide for 0x88 to 0x8A', () => {
    const state = (code) => B.parse(Uint8Array.from([0x44, 0x52, 0x20, 0x20, 0x00, code, 0, 0, 0, 0, 0, 0, 0, 0])).state;
    assert.deepEqual([0x10, 0x11, 0x12, 0x13, 0x14, 0x81, 0x82, 0x88, 0x89, 0x8a, 0x15].map(state),
        ['stopped', 'playing', 'paused', 'search-forward', 'search-back', 'recording', 'standby', 'guide', 'guide', 'guide', 'other']);
});

test('the buttons TASCAM\'s app sends', () => {
    assert.deepEqual(B.BUTTON, { HOME: 0x08, PLAY: 0x09, REC: 0x0b, FF: 0x0e, REW: 0x0f, NEXT_MARK: 0x10, PREVIOUS_MARK: 0x11, MARK: 0x18 });
});

test('the start-up requests are the app\'s 13, in its order', () => {
    const heads = ['20 42 00', '20 42 11', '20 42 31', 'f0 41 32', '20 42 20 10', '20 42 20 05', '20 42 21', '20 42 22',
        '20 42 26', '20 42 20 13', '00 41 1e', '00 41 15', 'f0 41 00 02'];
    const requests = B.startUpRequests();
    assert.equal(requests.length, 13);
    requests.forEach((request, i) => {
        assert.equal(request.length, 14);
        assert.equal(hex(request), ('44 52 ' + heads[i]).padEnd(41, ' ').replace(/ +$/, '') + ' 00'.repeat(14 - 2 - heads[i].split(' ').length));
    });
});

test('a location has the same 7 bytes as an AudioMoth chime', () => {
    // encodeLocation is private to the unmodified library, so its source is cut out and run.
    const source = readFileSync(new URL('../audiomothchime_connector.js', import.meta.url), 'utf8');
    const body = /function encodeLocation\(latitude, longitude\) \{[\s\S]*?return buffer;\s*\}/.exec(source)[0];
    const precision = (name) => Number(new RegExp('const ' + name + ' = (\\d+);').exec(source)[1]);
    const encodeLocation = new Function('LATITUDE_PRECISION', 'LONGITUDE_PRECISION', body + '; return encodeLocation;')(
        precision('LATITUDE_PRECISION'), precision('LONGITUDE_PRECISION'));
    for (const [latitude, longitude] of [[-37.8136, 144.9631], [51.5072, -0.1276], [0, 0], [90, 180], [-90, -180], [-0.000001, -0.000002]]) {
        assert.deepEqual(B.chimeLocation(latitude, longitude), encodeLocation(latitude, longitude), `${latitude}, ${longitude}`);
    }
    assert.equal(hex(B.chimeLocation(-37.8136, 144.9631)), 'a0 02 bf ed b0 1f 45');
});

test('bat packets: location, command and status requests', () => {
    assert.equal(hex(B.batLocation(-37.8136, 144.9631, 3)), '44 52 30 41 42 42 a0 02 bf ed b0 1f 45 03');
    assert.equal(hex(B.batStatus()), '44 52 30 42 42 40 00 00 00 00 00 00 00 00');
    // 1793000000.6 s rounds up to 0x6adf0241. The offset is this computer's own.
    const date = new Date(1793000000600);
    const offset = -date.getTimezoneOffset() & 0xffff;
    const offsetHex = hex([offset >> 8, offset & 0xff]);
    assert.equal(hex(B.batCommand(B.BAT_COMMAND.LISTEN, 6, date)), `44 52 30 41 42 41 6a df 02 41 ${offsetHex} 04 06`);
});

test('a UTC offset west of Greenwich is a negative 16-bit number', () => {
    const date = new Date(1793000000000);
    date.getTimezoneOffset = () => 300; // UTC-05:00
    assert.equal(hex(B.batCommand(B.BAT_COMMAND.START, 2, date).slice(10)), 'fe d4 01 02');
});

test('bat replies are read, and a refused status request names its message number', () => {
    assert.deepEqual(B.parse(bytes('44 52 30 20 42 40 01 2a 01 03 0c 07 03 00')),
        { type: 'bat-status', build: 298, screenOpen: true, locked: false, codeNeeded: false, playbackOpen: false, backlightOff: false, pageOpen: false, mode: 3, result: 12, resultCount: 7, resultMode: 3,
            lowGain: [false, false, false, false], gainPaths: [false, false, false, false] });
    assert.equal(B.parse(bytes('44 52 30 20 42 40 01 3e 21 03 0c 07 03 00')).pageOpen, true);
    assert.deepEqual(B.parse(bytes('44 52 30 20 42 41 01 00 00 00 00 00 00 00')), { type: 'bat-command', accepted: true });
    assert.deepEqual(B.parse(bytes('44 52 30 20 42 41 00 00 00 00 00 00 00 00')), { type: 'bat-command', accepted: false });
    assert.deepEqual(B.parse(bytes('44 52 30 20 42 42 a0 02 bf ed b0 1f 45 03')), { type: 'bat-location' });
    const refused = B.parse(B.batStatus().map((b, i) => i === 3 ? 0xa5 : b));
    assert.equal(refused.type, 'refused');
    assert.equal(refused.reason, 'unknown');
    assert.equal(refused.classByte, B.CLASS.SETTING);
    assert.equal(refused.number, B.BAT.STATUS);
});

// A link with what it wrote, for the flow control tests.
function testLink(options) {
    const fifo = [];
    const credits = [];
    const packets = [];
    const x8 = B.link({
        writeFifo: async (written) => { fifo.push(hex(written)); },
        writeCredits: async (written) => { credits.push(hex(written)); }
    }, { packet: (parsed) => packets.push(parsed.type) }, options);
    return { x8, fifo, credits, packets };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test('a link grants 0xFE first and sends nothing until the X8 gives credits', async () => {
    const { x8, fifo, credits } = testLink();
    await x8.open();
    assert.deepEqual(credits, ['fe']);
    const sent = x8.send(B.pressButton(B.BUTTON.REC));
    await settle();
    assert.deepEqual(fifo, []);
    x8.credits([2]);
    await sent;
    assert.deepEqual(fifo, [hex(B.frame(B.pressButton(B.BUTTON.REC)))]);
});

test('each write uses one credit, and a send with none left waits for the next credits', async () => {
    const { x8, fifo } = testLink();
    await x8.open();
    x8.credits([2]);
    const order = [];
    const sends = [8, 9, 0x0b, 0x18].map((button) => x8.send(B.pressButton(button)).then(() => order.push(button)));
    await settle();
    assert.equal(fifo.length, 2);
    x8.credits([1]);
    await settle();
    assert.equal(fifo.length, 3);
    x8.credits([5]);
    await Promise.all(sends);
    assert.deepEqual(order, [8, 9, 0x0b, 0x18]);
    assert.equal(fifo.length, 4);
});

test('several packets go in one write, for one credit: the 13 start-up requests are 221 bytes', async () => {
    const { x8, fifo } = testLink();
    await x8.open();
    x8.credits([1]);
    await x8.send(B.startUpRequests());
    assert.equal(fifo.length, 1);
    const written = bytes(fifo[0]);
    assert.equal(written.length, 221);
    const reader = new B.FrameReader();
    assert.deepEqual(reader.push(written).map(hex), B.startUpRequests().map(hex));
});

test('a send fails when the link closes before a credit comes', async () => {
    const { x8, fifo } = testLink();
    await x8.open();
    const sent = x8.send(B.pressButton(B.BUTTON.REC));
    x8.close();
    await assert.rejects(sent);
    assert.deepEqual(fifo, []);
});

test('each FIFO notification uses one of the X8\'s credits, and 0x7F more are granted at 0x7F left', async () => {
    const { x8, credits } = testLink();
    await x8.open();
    // 0xFE granted: the 127th notification leaves 0x7F, which brings the next grant.
    for (let i = 0; i < 126; i += 1) x8.receive([1]);
    await settle();
    assert.deepEqual(credits, ['fe']);
    x8.receive([1]);
    await settle();
    assert.deepEqual(credits, ['fe', '7f']);
    // Back at 0xFE, so the next grant is again 127 notifications later.
    for (let i = 0; i < 126; i += 1) x8.receive([1]);
    await settle();
    assert.equal(credits.length, 2);
    x8.receive([1]);
    await settle();
    assert.equal(credits.length, 3);
});

test('without flow control a link writes at once and never writes credits', async () => {
    const { x8, fifo, credits } = testLink({ credits: false });
    await x8.open();
    await x8.send(B.pressButton(B.BUTTON.REC));
    for (let i = 0; i < 300; i += 1) x8.receive([1]);
    await settle();
    assert.equal(fifo.length, 1);
    assert.deepEqual(credits, []);
});

test('a link reads split replies and does not answer the keep-alive, as TASCAM\'s app does not', async () => {
    const { x8, fifo, packets } = testLink();
    await x8.open();
    x8.credits([8]);
    const stream = [...B.frame(bytes('44 52 20 22 80 00 00 00 00 00 00 00 00 00')), ...B.frame(bytes('44 52 20 20 00 82 00 00 00 00 00 00 00 00 00 00 00 00'))];
    for (let i = 0; i < stream.length; i += 3) x8.receive(stream.slice(i, i + 3));
    await settle();
    assert.deepEqual(packets, ['keep-alive', 'transport']);
    assert.deepEqual(fifo, []);
});

test('the unlock packet matches the firmware\'s test vector', () => {
    assert.equal(hex(B.batUnlock('493817', 1793000000, 660)), '44 52 30 41 42 43 6a df 02 40 02 94 9d 3f');
});

test('an unlock\'s check changes with the code, the time and the offset', () => {
    const check = (...args) => hex(B.batUnlock(...args).slice(12));
    const base = check('493817', 1793000000, 660);
    assert.notEqual(check('493818', 1793000000, 660), base);
    assert.notEqual(check('493817', 1793000001, 660), base);
    assert.notEqual(check('493817', 1793000000, -300), base);
    assert.equal(hex(B.batUnlock('493817', 1793000000, -300).slice(10, 12)), 'fe d4');
});

test('the status flags give locked and code needed, and unlock replies are read', () => {
    const flags = (byte) => {
        const parsed = B.parse(Uint8Array.from([0x44, 0x52, 0x30, 0x20, 0x42, 0x40, 0x01, 0x2a, byte, 0, 0, 0, 0, 0]));
        return [parsed.screenOpen, parsed.locked, parsed.codeNeeded];
    };
    assert.deepEqual(flags(0), [false, false, false]);
    assert.deepEqual(flags(1), [true, false, false]);
    assert.deepEqual(flags(6), [false, true, true]);
    assert.deepEqual(flags(5), [true, false, true]);
    for (const result of [0, 1, 2, 3]) {
        assert.deepEqual(B.parse(Uint8Array.from([0x44, 0x52, 0x30, 0x20, 0x42, 0x43, result, 0, 0, 0, 0, 0, 0, 0])), { type: 'bat-unlock', result });
    }
    assert.deepEqual(B.UNLOCK, { WRONG_CODE: 0, UNLOCKED: 1, TIME_NOT_LATER: 2, NO_CODE_NEEDED: 3 });
});

test('the settings table: every number once, and options as value and name', () => {
    const numbers = B.SETTINGS.map((setting) => setting.number);
    assert.equal(new Set(numbers).size, numbers.length);
    assert.deepEqual(B.SETTINGS.map((setting) => setting.key),
        ['app', 'sample', 'fileFormat', 'bitDepth', 'recPause', 'recGuide', 'preRec', 'dualRec', 'fileIncrement', 'autoRec',
            'autoRecStart', 'autoRecEnd', 'autoRecDelay', 'autoRecMode', 'lowCut', 'gainRange', 'micLine', 'mixerLevel', 'mixerPan', 'mixerMaster', 'speaker', 'micTrimL', 'micTrimR',
            'cameraOutput', 'outputLevel', 'msDecode', 'reverb', 'reverbType', 'reverbSource', 'reverbLevel', 'dateTime', 'metronomeTempo', 'metronomeBeat',
            'metronomeAccent', 'metronomeSound', 'metronomeLevel']);
    for (const setting of B.SETTINGS) {
        if (setting.range) assert.ok(setting.range[0] < setting.range[1] && setting.range[1] <= 255);
        if (setting.range || setting.special) continue;
        const lists = Array.isArray(setting.options) ? [setting.options] : Object.values(setting.options);
        for (const list of lists) for (const [value, name] of list) {
            assert.equal(typeof value, 'number');
            assert.equal(typeof name, 'string');
        }
    }
});

const setting = (key) => B.SETTINGS.find((row) => row.key === key);

test('a plain setting is changed with its value in argument 1', () => {
    assert.equal(hex(B.changeSetting(setting('sample'), 5)), '44 52 30 41 01 01 00 05 00 00 00 00 00 00');
    assert.equal(hex(B.changeSetting(setting('fileFormat'), 1)), '44 52 30 41 0f 03 00 01 00 00 00 00 00 00');
    assert.equal(hex(B.changeSetting(setting('bitDepth'), 2)), '44 52 30 41 0f 01 00 02 00 00 00 00 00 00');
    assert.equal(hex(B.changeSetting(setting('recPause'), 1)), '44 52 30 41 0f 02 00 01 00 00 00 00 00 00');
    assert.equal(hex(B.changeSetting(setting('speaker'), 0)), '44 52 30 41 0f 11 00 00 00 00 00 00 00 00');
});

test('a setting for each track or input has the number from 0 in argument 1 and the value in argument 2', () => {
    assert.equal(hex(B.changeSetting(setting('lowCut'), 3, 5)), '44 52 30 41 0a 02 00 05 00 03 00 00 00 00');
    assert.equal(hex(B.changeSetting(setting('gainRange'), 1, 2)), '44 52 30 41 0f f2 00 02 00 01 00 00 00 00');
    // Input 3 is number 0 of MIC or LINE; 1 is MIC.
    assert.equal(hex(B.changeSetting(setting('micLine'), 1, 0)), '44 52 30 41 0f f1 00 00 00 01 00 00 00 00');
});

test('settings packets from the X8 are read by the table, with 0x40 taken off a linked track', () => {
    const read = (text) => {
        const found = B.readSetting(B.parse(bytes(text)));
        return found && [found.setting.key, found.index, found.value];
    };
    assert.deepEqual(read('44 52 30 20 0d 04 00 02 00 00 00 00 00 00'), ['app', 0, 2]);
    assert.deepEqual(read('44 52 30 20 01 01 00 05 00 00 00 00 00 00'), ['sample', 0, 5]);
    assert.deepEqual(read('44 52 30 20 0a 02 00 03 00 04 00 00 00 00'), ['lowCut', 3, 4]);
    assert.deepEqual(read('44 52 30 20 0a 02 00 43 00 04 00 00 00 00'), ['lowCut', 3, 4]);
    assert.deepEqual(read('44 52 30 20 0f f1 00 03 00 01 00 00 00 00'), ['micLine', 3, 1]);
    // Input 5 of MIC or LINE does not exist, and 0x0FF0 (phantom) is not in the table.
    assert.equal(read('44 52 30 20 0f f1 00 04 00 01 00 00 00 00'), null);
    assert.equal(read('44 52 30 20 0f f0 00 00 00 01 00 00 00 00'), null);
});

test('track gains: six bytes in one message, and the X8\'s gains and limits are read', () => {
    assert.equal(hex(B.setTrackGains([24, 24, 70, 0, 1, 2])), '44 52 30 41 0b 00 18 18 46 00 01 02 00 00');
    assert.deepEqual(B.parse(bytes('44 52 30 20 0b 00 18 18 46 00 01 02 00 00')), { type: 'track-gains', values: [24, 24, 70, 0, 1, 2] });
    assert.deepEqual(B.parse(bytes('44 52 30 20 0b 01 48 48 46 46 46 46 00 00')), { type: 'track-gain-limits', values: [72, 72, 70, 70, 70, 70] });
});

test('a refused setting names its number, for the control that asked', () => {
    const refused = B.parse(B.changeSetting(setting('sample'), 5).map((b, i) => i === 3 ? 0xa2 : b));
    assert.deepEqual([refused.type, refused.reason, refused.number], ['refused', 'not allowed now', 0x0101]);
});

test('the added settings use the numbers TASCAM\'s app uses, with the value in argument 1', () => {
    const numbers = Object.fromEntries(B.SETTINGS.map((row) => [row.key, row.number]));
    assert.deepEqual([numbers.recGuide, numbers.preRec, numbers.dualRec, numbers.fileIncrement, numbers.autoRec, numbers.autoRecMode,
        numbers.autoRecStart, numbers.autoRecEnd, numbers.autoRecDelay], [0x0f00, 0x0102, 0x0104, 0x0200, 0x0201, 0x020c, 0x020d, 0x020e, 0x020f]);
    assert.deepEqual([numbers.micTrimL, numbers.micTrimR, numbers.msDecode, numbers.reverb, numbers.reverbType, numbers.reverbSource, numbers.reverbLevel],
        [0x0f12, 0x0f13, 0x0106, 0x0600, 0x0601, 0x0602, 0x0603]);
    assert.deepEqual([numbers.metronomeTempo, numbers.metronomeBeat, numbers.metronomeSound, numbers.metronomeLevel, numbers.metronomeAccent],
        [0x0502, 0x0501, 0x0503, 0x0504, 0x0507]);
    assert.equal(hex(B.changeSetting(setting('metronomeTempo'), 250)), '44 52 30 41 05 02 00 fa 00 00 00 00 00 00');
    assert.equal(hex(B.changeSetting(setting('micTrimL'), 6)), '44 52 30 41 0f 12 00 06 00 00 00 00 00 00');
    const found = B.readSetting(B.parse(bytes('44 52 30 20 05 02 00 78 00 00 00 00 00 00')));
    assert.deepEqual([found.setting.key, found.value], ['metronomeTempo', 120]);
});

test('the date and time: the app\'s bytes to set it, and the X8\'s packet is read', () => {
    // 3 December 2026, 10:23:45, in this computer's local time. The last byte is the day again, as the app sends it.
    assert.equal(hex(B.setDateTime(new Date(2026, 11, 3, 10, 23, 45))), '44 52 30 41 07 00 07 ea 0c 03 0a 17 2d 03');
    assert.equal(hex(B.getSetting(B.SETTING_DATE_TIME)), '44 52 30 42 07 00 00 00 00 00 00 00 00 00');
    const parsed = B.parse(bytes('44 52 30 20 07 00 07 ea 0c 03 0a 17 2d 00'));
    assert.deepEqual(parsed, { type: 'date-time', year: 2026, month: 12, day: 3, hour: 10, minute: 23, second: 45 });
    assert.equal(B.readSetting({ type: 'setting', number: 0x0700, values: [2026, 0, 0, 0] }), null);
});

test('the mixer: a track\'s level and pan with the track in argument 1, the master level alone', () => {
    assert.equal(hex(B.changeSetting(setting('mixerLevel'), 97, 2)), '44 52 30 41 0c 03 00 02 00 61 00 00 00 00');
    assert.equal(hex(B.changeSetting(setting('mixerPan'), 40, 5)), '44 52 30 41 0c 02 00 05 00 28 00 00 00 00');
    assert.equal(hex(B.changeSetting(setting('mixerMaster'), 127)), '44 52 30 41 0c 08 00 7f 00 00 00 00 00 00');
    const read = (text) => {
        const found = B.readSetting(B.parse(bytes(text)));
        return found && [found.setting.key, found.index, found.value];
    };
    assert.deepEqual(read('44 52 30 20 0c 03 00 02 00 61 00 00 00 00'), ['mixerLevel', 2, 97]);
    assert.deepEqual(read('44 52 30 20 0c 02 00 45 00 14 00 00 00 00'), ['mixerPan', 5, 20]);
    assert.deepEqual(read('44 52 30 20 0c 08 00 61 00 00 00 00 00 00'), ['mixerMaster', 0, 97]);
    assert.equal(read('44 52 30 20 0c 03 00 06 00 61 00 00 00 00'), null);
});

test('upload and firmware update packets (payload class, 0x50 to 0x57) are never built or sent', async () => {
    for (let command = 0x50; command <= 0x57; command += 1) {
        assert.throws(() => B.packet(B.CLASS.PAYLOAD, B.KIND.SET, [command]), /never sent/);
        const made = Uint8Array.from([0x44, 0x52, 0xf0, 0x41, command, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        assert.equal(B.forbidden(made), true);
        const { x8, fifo } = testLink({ credits: false });
        await assert.rejects(x8.send(made), /never sent/);
        // Also when it is one of several packets in a write: nothing of the write goes.
        await assert.rejects(x8.send([B.pressButton(B.BUTTON.REC), made]), /never sent/);
        assert.deepEqual(fifo, []);
    }
    // The commands next to the range, and the same numbers in other classes, are not caught.
    assert.equal(B.forbidden(B.packet(B.CLASS.PAYLOAD, B.KIND.SET, [0x4f])), false);
    assert.equal(B.forbidden(B.packet(B.CLASS.PAYLOAD, B.KIND.SET, [0x58])), false);
    assert.equal(B.forbidden(B.packet(B.CLASS.FILE, B.KIND.SET, [0x50])), false);
    assert.equal(B.forbidden(B.getFileName()), false);
});

test('file browser requests are the app\'s packets', () => {
    assert.deepEqual(B.reloadFiles().map(hex), ['44 52 40 41 15 00 00 00 00 00 00 00 00 00', '44 52 40 41 10 00 00 00 00 00 00 00 00 00', '44 52 40 41 14 00 00 00 00 00 00 00 00 00']);
    const name = [...'SOUND\\261207'].flatMap((letter, i) => [i < 2 ? 0 : letter.charCodeAt(0), 0]);
    assert.deepEqual(B.parse(Uint8Array.from([0x44, 0x52, 0x40, 0x20, 0x14, 0, 0, 0, 0, 0, 0, 0, 0, name.length, ...name])), { type: 'file-path', folders: ['SOUND', '261207'] });
    assert.equal(hex(B.selectFile(3)), '44 52 40 41 21 00 00 03 00 00 00 00 00 00');
    assert.equal(hex(B.openFolder(0x8002)), '44 52 40 41 20 00 80 02 00 00 00 00 00 00');
    assert.equal(hex(B.folderUp()), '44 52 40 41 20 00 80 00 00 00 00 00 00 00');
    assert.equal(hex(B.deleteFile(0x0102)), '44 52 40 41 40 00 01 02 01 00 00 00 00 00');
    assert.throws(() => B.selectFile(0x8001));
    assert.throws(() => B.deleteFile(0x8001));
    assert.throws(() => B.openFolder(1));
});

// One list entry as the X8 sends it.
function entry(number, name, protect, app) {
    const head = [number >> 8, number & 0xff, 0, 0, 0, 0, 0, protect ? 1 : 0, 0, 1, 0, 0, 0x12, 0x34, app >> 8, app & 0xff];
    const text = [...name].flatMap((letter) => [letter.charCodeAt(0) & 0xff, letter.charCodeAt(0) >> 8]);
    return [...head, ...text, 0x0d, 0x00];
}

test('a file list packet is read as the app reads it', () => {
    const payload = [...entry(0x8000, 'MANUAL', false, 0), ...entry(0, '261203_0012.wav', false, 2), ...entry(1, 'b\u00e4t.wav', true, 5)];
    const header = [0x44, 0x52, 0x40, 0x20, 0x10, 0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, payload.length >> 8, payload.length & 0xff];
    assert.deepEqual(B.parse(Uint8Array.from([...header, ...payload])), {
        type: 'file-list', first: true, entries: [
            { number: 0x8000, folder: true, protect: false, app: 0, name: 'MANUAL' },
            { number: 0, folder: false, protect: false, app: 2, name: '261203_0012.wav' },
            { number: 1, folder: false, protect: true, app: 5, name: 'b\u00e4t.wav' }
        ]
    });
    const later = Uint8Array.from([...header, ...payload]);
    later[5] = 1;
    assert.equal(B.parse(later).first, false);
});

test('a list with no entries, and one cut off inside a name, give what is whole', () => {
    assert.deepEqual(B.fileEntries(Uint8Array.of()), []);
    const whole = entry(0, 'A.wav', false, 0);
    const cut = [...whole, ...entry(1, 'B.wav', false, 0).slice(0, 20)];
    assert.deepEqual(B.fileEntries(Uint8Array.from(cut)).map((found) => found.name), ['A.wav']);
});

test('the other file replies: the current file, a selected file, and the rest', () => {
    assert.deepEqual(B.parse(bytes('44 52 40 20 15 00 00 03 00 00 00 00 00 00')), { type: 'file-index', number: 3 });
    assert.deepEqual(B.parse(bytes('44 52 40 20 15 00 ff ff 00 00 00 00 00 00')), { type: 'file-index', number: null });
    assert.deepEqual(B.parse(bytes('44 52 40 20 21 00 00 02 00 00 00 00 00 00')), { type: 'file-selected', number: 2 });
    assert.deepEqual(B.parse(bytes('44 52 40 20 12 00 00 00 00 00 00 00 00 00')), { type: 'file-reply', command: 0x12 });
    const refused = B.parse(bytes('44 52 40 a2 10 00 00 00 00 00 00 00 00 00'));
    assert.deepEqual([refused.type, refused.reason, refused.classByte], ['refused', 'not allowed now', B.CLASS.FILE]);
});

test('asking for detections and the waterfall, and the X8\'s echo', () => {
    assert.equal(hex(B.batStream(true, false)), '44 52 30 41 42 44 01 00 00 00 00 00 00 00');
    assert.equal(hex(B.batStream(false, true)), '44 52 30 41 42 44 02 00 00 00 00 00 00 00');
    assert.equal(hex(B.batStream(true, true)), '44 52 30 41 42 44 03 00 00 00 00 00 00 00');
    assert.equal(hex(B.batStream(false, false)), '44 52 30 41 42 44 00 00 00 00 00 00 00 00');
    assert.deepEqual(B.parse(bytes('44 52 30 20 42 44 03 00 00 00 00 00 00 00')), { type: 'bat-stream', detections: true, waterfall: true });
    assert.equal(B.parse(bytes('44 52 30 a5 42 44 03 00 00 00 00 00 00 00')).number, B.BAT.STREAM);
});

test('a detection: peak, range, level, kind, and length in ms at 192 kHz', () => {
    // 45.2 kHz peak, 38 to 52 kHz, 24 dB, a bat call, 72 sixteenths of samples = 6 ms.
    assert.deepEqual(B.parse(bytes('44 52 30 20 42 45 01 c4 26 34 18 05 00 48')),
        { type: 'bat-detection', peakHz: 45200, lowKhz: 38, highKhz: 52, decibels: 24, kind: B.BAT_KIND.BAT_CALL, lengthMs: 6 });
    assert.deepEqual(B.BAT_KIND, { TONE: 0, BROADBAND: 1, TOO_LOW: 2, AUDIBLE: 3, SINGLE: 4, BAT_CALL: 5 });
});

test('a waterfall packet is read from its header, not from fixed sizes', () => {
    const packet = (columns, rows, last, ms, top, payload) => Uint8Array.from(
        [0x44, 0x52, 0xf0, 0x20, 0xb0, columns, last >> 8, last & 0xff, rows, ms, top >> 8, top & 0xff, payload.length >> 8, payload.length & 0xff, ...payload]);
    const levels = Array.from({ length: 212 }, (_, i) => i % 255);
    const parsed = B.parse(packet(4, 53, 0x0102, 40, 960, levels));
    assert.deepEqual([parsed.type, parsed.lastColumn, parsed.rows, parsed.columnMs, parsed.topHz, parsed.columns.length], ['waterfall', 0x0102, 53, 40, 96000, 4]);
    assert.deepEqual(Array.from(parsed.columns[0]), levels.slice(0, 53));
    assert.deepEqual(Array.from(parsed.columns[3]), levels.slice(159, 212));
    // Another layout: 2 columns of 3 rows.
    const small = B.parse(packet(2, 3, 7, 20, 1250, [1, 2, 3, 4, 5, 6]));
    assert.deepEqual([small.rows, small.columnMs, small.topHz], [3, 20, 125000]);
    assert.deepEqual(small.columns.map((column) => Array.from(column)), [[1, 2, 3], [4, 5, 6]]);
    // A payload shorter than its header says gives the whole columns it has, and no rows gives none.
    assert.equal(B.parse(packet(4, 53, 0, 40, 960, levels.slice(0, 110))).columns.length, 2);
    assert.equal(B.parse(packet(4, 0, 0, 40, 960, [])).columns.length, 0);
});

test('a pop-up on the X8 is read, and an empty one when it closes', () => {
    /* Both as a real X8 sent them, without the 4 spare bytes of the header. */
    const confirm = bytes('44 52 f0 20 39 00 00 00 00 00 00 00 00 09 43 4f 4e 46 49 52 4d 20 31 00 00 00 00');
    assert.deepEqual(B.parse(confirm), { type: 'popup', command: B.PAYLOAD.CONFIRM, text: 'CONFIRM 1' });
    const closed = bytes('44 52 f0 20 34 00 00 00 00 00 00 00 00 00 00 00 00 00');
    assert.deepEqual(B.parse(closed), { type: 'popup', command: B.PAYLOAD.ERROR, text: '' });
});

test('opening BAT DETECTOR is the bat firmware message, then TASCAM\'s packet that opens MANUAL', () => {
    assert.deepEqual(B.batScreen(true, false, false).map(hex), ['44 52 30 41 42 46 01 00 00 00 00 00 00 00', '44 52 30 41 0d 04 00 02 00 00 00 00 00 00']);
    /* In MANUAL already: MANUAL is not opened again, and a file that plays is stopped first. */
    assert.deepEqual(B.batScreen(true, true, true).map(hex), ['44 52 10 41 00 08 00 00 00 00 00 00 00 00', '44 52 30 41 42 46 01 00 00 00 00 00 00 00']);
    assert.deepEqual(B.batScreen(false, true, true).map(hex), ['44 52 30 41 42 46 00 00 00 00 00 00 00 00']);
});

test('a write that the browser refuses as already in progress is tried again, and another error is not', async () => {
    const written = [];
    let refusals = 2;
    let message = 'GATT operation already in progress.';
    const link = B.link({
        writeFifo: (data) => {
            if (refusals > 0) {
                refusals -= 1;
                return Promise.reject(new Error(message));
            }
            written.push(data);
            return Promise.resolve();
        },
        writeCredits: () => Promise.resolve()
    }, {}, { credits: false });
    await link.send(B.batStatus());
    assert.equal(written.length, 1);
    refusals = 1;
    message = 'GATT Server is disconnected.';
    await assert.rejects(link.send(B.batStatus()), /disconnected/);
    assert.equal(written.length, 1);
});

test('a remembered X8: a slow failure is tried again at once, and two failures at once open the chooser', async () => {
    const characteristic = () => {
        const self = Object.assign(new EventTarget(), {
            startNotifications: async () => {},
            /* The adapter answers the first grant with credits. */
            writeValueWithResponse: async () => {
                self.value = new DataView(Uint8Array.of(4).buffer);
                self.dispatchEvent(new Event('characteristicvaluechanged'));
            }
        });
        return self;
    };
    /* `refusals` connects fail, each after `afterMs`. */
    const setUp = (refusals, afterMs, watchAdvertisements) => {
        const asked = [];
        const server = { getPrimaryService: async () => ({ getCharacteristic: async () => characteristic() }) };
        const device = Object.assign(new EventTarget(), {
            id: 'known', name: 'X8', watchAdvertisements,
            gatt: {
                connect: async () => {
                    asked.push('connect');
                    if (asked.filter((what) => what === 'connect').length <= refusals) {
                        await new Promise((resolve) => setTimeout(resolve, afterMs));
                        throw new Error('Connection attempt failed.');
                    }
                    return server;
                },
                disconnect: () => { asked.push('disconnect'); }
            }
        });
        const bluetooth = {
            getDevices: async () => [device],
            requestDevice: async () => { asked.push('chooser'); throw new Error('closed'); }
        };
        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { bluetooth } });
        return asked;
    };
    const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    try {
        for (const watch of [undefined, async () => { throw new Error('not supported'); }]) {
            /* Slow failures: up to 4 tries. */
            let asked = setUp(3, 300, watch);
            assert.equal((await B.connect({}, { deviceId: 'known' })).chosen, false);
            assert.deepEqual(asked, ['connect', 'connect', 'connect', 'connect']);
            asked = setUp(4, 300, watch);
            await assert.rejects(B.connect({}, { deviceId: 'known' }), /closed/);
            assert.deepEqual(asked, ['connect', 'connect', 'connect', 'connect', 'chooser']);
            /* Failures at once: one more try, then the chooser. */
            asked = setUp(1, 0, watch);
            assert.equal((await B.connect({}, { deviceId: 'known' })).chosen, false);
            assert.deepEqual(asked, ['connect', 'connect']);
            asked = setUp(2, 0, watch);
            await assert.rejects(B.connect({}, { deviceId: 'known' }), /closed/);
            assert.deepEqual(asked, ['connect', 'connect', 'chooser']);
        }
    } finally {
        if (before) Object.defineProperty(globalThis, 'navigator', before); else delete globalThis.navigator;
    }
});

test('a device the chooser gave is connected to up to 3 times', async () => {
    const asked = [];
    let refusals = 2;
    const characteristic = () => {
        const self = Object.assign(new EventTarget(), {
            startNotifications: async () => {},
            writeValueWithResponse: async () => {
                self.value = new DataView(Uint8Array.of(4).buffer);
                self.dispatchEvent(new Event('characteristicvaluechanged'));
            }
        });
        return self;
    };
    const device = Object.assign(new EventTarget(), {
        id: 'new', name: 'X8',
        gatt: {
            connect: async () => {
                asked.push('connect');
                if (asked.length <= refusals) throw new Error('Connection attempt failed.');
                return { getPrimaryService: async () => ({ getCharacteristic: async () => characteristic() }) };
            },
            disconnect: () => {}
        }
    });
    const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { bluetooth: { requestDevice: async () => device } } });
    try {
        assert.equal((await B.connect({}, {})).chosen, true);
        assert.equal(asked.length, 3);
        asked.length = 0;
        refusals = 3;
        await assert.rejects(B.connect({}, {}), /Connection attempt failed/);
        assert.equal(asked.length, 3);
    } finally {
        if (before) Object.defineProperty(globalThis, 'navigator', before); else delete globalThis.navigator;
    }
});

test('a connection that gives no notifications is closed and made once more', async () => {
    const asked = [];
    let connections = 0;
    /* `deaf`: the browser gives the page none of this connection's notifications. */
    const characteristic = (deaf) => {
        const self = Object.assign(new EventTarget(), {
            startNotifications: async () => { asked.push('start'); },
            stopNotifications: async () => { asked.push('stop'); },
            writeValueWithResponse: async () => {
                if (deaf) return;
                self.value = new DataView(Uint8Array.of(4).buffer);
                self.dispatchEvent(new Event('characteristicvaluechanged'));
            }
        });
        return self;
    };
    const device = Object.assign(new EventTarget(), {
        id: 'known', name: 'X8',
        gatt: {
            connect: async () => {
                asked.push('connect');
                connections += 1;
                const deaf = connections === 1;
                return { getPrimaryService: async () => ({ getCharacteristic: async () => characteristic(deaf) }) };
            },
            disconnect: () => { asked.push('disconnect'); device.dispatchEvent(new Event('gattserverdisconnected')); }
        }
    });
    const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { bluetooth: { getDevices: async () => [device] } } });
    try {
        let dropped = 0;
        const x8 = await B.connect({ disconnected: () => { dropped += 1; } }, { deviceId: 'known' });
        assert.deepEqual(asked, ['connect', 'start', 'start', 'stop', 'stop', 'disconnect', 'connect', 'start', 'start']);
        /* The connection that was replaced is not reported as a drop. */
        assert.equal(dropped, 0);
        /* A pressed Disconnect turns the notifications off first, and is reported. */
        asked.length = 0;
        await x8.disconnect();
        assert.deepEqual(asked, ['stop', 'stop', 'disconnect']);
        assert.equal(dropped, 1);
    } finally {
        if (before) Object.defineProperty(globalThis, 'navigator', before); else delete globalThis.navigator;
    }
});

test('the bat settings: a request, a change, and the two packets that answer', () => {
    assert.equal(hex(B.batSettings()), '44 52 30 42 42 47 00 00 00 00 00 00 00 00');
    assert.equal(hex(B.setBatSetting(B.BAT_SETTING.HET_TUNING, 525)), '44 52 30 41 42 47 23 00 02 0d 00 00 00 00');
    // The same bytes as in the firmware's test: Lowest bat call 20 kHz, Bats only, 52.5 kHz, 31 kHz,
    // a division of 20 and a factor of 32. Listen to is 5 here, and switches 1, 11 and 18 are on.
    const { type, values } = B.parse(bytes('44 52 30 20 42 47 04 08 02 b3 02 0d 1f 54'));
    const N = B.BAT_SETTING;
    assert.equal(type, 'bat-settings');
    assert.deepEqual([values[N.LOWEST_BAT_CALL], values[N.AUTO_VOLUME], values[N.LISTEN_TO], values[N.HET_TUNING], values[N.COMB_TUNING], values[N.FD_DIVISION], values[N.TE_FACTOR]],
        [3, 2, 5, 525, 31, 4, 5]);
    // From B316 the COMB tuning's byte is PITCH's factor: 3 is a division of 16.
    assert.equal(B.parse(bytes('44 52 30 20 42 47 04 08 02 b3 02 0d 03 54')).values[N.PITCH_FACTOR], 3);
    assert.equal(B.PITCH_FACTORS[3], 16);
    assert.equal(hex(B.setBatSetting(N.PITCH_FACTOR, 5)), '44 52 30 41 42 47 27 00 00 05 00 00 00 00');
    assert.deepEqual(Object.keys(values).map(Number).filter((n) => n < 32 && values[n] === 1), [N.GUANO, N.BACKLIGHT_OFF, N.REMOTE_CODE]);
    assert.deepEqual(B.parse(bytes('44 52 30 20 42 48 07 ff ff 3f 33 00 34 00')),
        { type: 'bat-offered', switches: 0x7ffff, listen: [0, 1, 2, 3, 4, 5], testing: false, inputs: ['3', '4'] });
    assert.deepEqual(B.parse(bytes('44 52 30 20 42 48 00 00 01 90 45 4c 00 00')),
        { type: 'bat-offered', switches: 1, listen: [4], testing: true, inputs: ['EL'] });
});

test('every bat setting has its own number, as docs/BLUETOOTH.md lists them', () => {
    const numbers = Object.values(B.BAT_SETTING);
    assert.equal(new Set(numbers).size, numbers.length);
    assert.deepEqual(numbers.slice().sort((a, b) => a - b), [...Array(21).keys(), 32, 33, 34, 35, 36, 37, 38, 39]);
});

test('the CPU test: start, stop, its state, and reading its log', () => {
    assert.equal(hex(B.startCpuTest(true, true)), '44 52 30 41 42 49 01 00 00 00 00 00 00 00');
    assert.equal(hex(B.startCpuTest(false, false)), '44 52 30 41 42 49 01 03 00 00 00 00 00 00');
    assert.equal(hex(B.stopCpuTest()), '44 52 30 41 42 49 00 00 00 00 00 00 00 00');
    assert.equal(hex(B.cpuTest()), '44 52 30 42 42 49 00 00 00 00 00 00 00 00');
    assert.deepEqual(B.parse(bytes('44 52 30 20 42 49 03 05 2c 02 01 10 1f 40')),
        { type: 'cpu-test', running: true, detectorOpen: true, done: 5, rows: 44, logs: 2, logStart: 272, logLength: 8000 });
    assert.equal(hex(B.readMemory(B.CPU_LOG + 4, 200)), '44 52 30 42 42 4a 87 ef b0 04 00 c8 00 00');
    const memory = B.parse(bytes('44 52 f0 20 b1 00 87 ef b0 04 00 00 00 04 43 50 55 20'));
    assert.equal(memory.type, 'memory');
    assert.equal(memory.address, B.CPU_LOG + 4);
    assert.equal(hex(memory.bytes), '43 50 55 20');
    assert.equal(B.parse(bytes('44 52 f0 20 b1 00 87 ef b0 04 00 00 00 00')).bytes.length, 0);
});

test('touches and pictures of the screen', () => {
    assert.equal(hex(B.touch(319, 479, true)), '44 52 30 41 42 4b 01 00 01 3f 01 df 00 00');
    assert.equal(hex(B.touch(3, 4, false)), '44 52 30 41 42 4b 00 00 00 03 00 04 00 00');
    assert.equal(hex(B.picture(153599, 8)), '44 52 30 42 42 4c 00 02 57 ff 00 08 00 00');
    // The same payload as in the firmware's test (oversample-tascam-firmware, link_picture.rs).
    const payload = [0xe3, 0x00, 0xf8, 0xe0, 0x1f, 0x00, 40, 0, 0x20, 32, 0, 0xe1, 0xe0, 0x07];
    const parsed = B.parse(Uint8Array.from([0x44, 0x52, 0xf0, 0x20, 0xb2, 1, 0, 1, 0, 5, 0, 76, 0, payload.length, ...payload]));
    assert.equal(parsed.type, 'picture');
    assert.equal(parsed.first, 65541);
    assert.equal(parsed.more, true);
    const runs = [[3, 0xf800], [40, 0x001f], [32, 0xf800], [1, 0x07e0]].flatMap(([run, colour]) => Array(run).fill(colour));
    assert.deepEqual(Array.from(parsed.pixels), runs);
});

test('B315: the headphone volume is asked for, set and read, in dB turned down', () => {
    assert.equal(hex(B.batVolume()), '44 52 30 42 42 4d 00 00 00 00 00 00 00 00');
    assert.equal(hex(B.setBatVolume(12)), '44 52 30 41 42 4d 0c 00 00 00 00 00 00 00');
    assert.equal(hex(B.setBatVolume(0)), '44 52 30 41 42 4d 00 00 00 00 00 00 00 00');
    // Never more than the X8's 40 dB, and never below 0.
    assert.equal(hex(B.setBatVolume(41)), '44 52 30 41 42 4d 28 00 00 00 00 00 00 00');
    assert.equal(hex(B.setBatVolume(-3)), '44 52 30 41 42 4d 00 00 00 00 00 00 00 00');
    assert.deepEqual(B.parse(bytes('44 52 30 20 42 4d 0c 00 00 00 00 00 00 00')), { type: 'bat-volume', down: 12 });
    assert.deepEqual(B.parse(bytes('44 52 30 20 42 4d 28 00 00 00 00 00 00 00')), { type: 'bat-volume', down: 40 });
    const refused = B.parse(B.batVolume().map((b, i) => i === 3 ? 0xa5 : b));
    assert.deepEqual([refused.type, refused.reason, refused.number], ['refused', 'unknown', B.BAT.VOLUME]);
});

test('B315: the backlight is turned off and on, and the status says when it is off', () => {
    assert.equal(hex(B.setBacklight(false)), '44 52 30 41 42 4e 00 00 00 00 00 00 00 00');
    assert.equal(hex(B.setBacklight(true)), '44 52 30 41 42 4e 01 00 00 00 00 00 00 00');
    assert.deepEqual(B.parse(bytes('44 52 30 20 42 4e 00 00 00 00 00 00 00 00')), { type: 'bat-light', on: false });
    assert.deepEqual(B.parse(bytes('44 52 30 20 42 4e 01 00 00 00 00 00 00 00')), { type: 'bat-light', on: true });
    const status = (flags) => B.parse(Uint8Array.from([0x44, 0x52, 0x30, 0x20, 0x42, 0x40, 0x01, 0x3b, flags, 0, 0, 0, 0, 0]));
    assert.equal(status(0x10).backlightOff, true);
    assert.equal(status(0x0f).backlightOff, false);
    // Bit 4 changes none of the other flags.
    assert.deepEqual([status(0x19).screenOpen, status(0x19).playbackOpen, status(0x19).locked, status(0x19).backlightOff], [true, true, false, true]);
});

test('B315: the build that has the volume, the backlight button and Mono, and Mono is switch 19', () => {
    assert.equal(B.PHONE_VOLUME_BUILD, 315);
    assert.equal(B.VOLUME_DOWN_MAX, 40);
    const build = (number) => B.parse(Uint8Array.from([0x44, 0x52, 0x30, 0x20, 0x42, 0x40, number >> 8, number & 0xff, 0, 0, 0, 0, 0, 0])).build;
    assert.equal(build(314) >= B.PHONE_VOLUME_BUILD, false);
    assert.equal(build(315) >= B.PHONE_VOLUME_BUILD, true);
    assert.equal(B.BAT_SETTING.MONO, 19);
    assert.equal(hex(B.setBatSetting(B.BAT_SETTING.MONO, 1)), '44 52 30 41 42 47 13 00 00 01 00 00 00 00');
    // Switch 19 is bit 3 of the first of the three switch bytes, in the values and in what is offered.
    assert.equal(B.parse(bytes('44 52 30 20 42 47 08 00 00 00 00 00 00 00')).values[19], 1);
    assert.equal(B.parse(bytes('44 52 30 20 42 47 04 08 02 b3 02 0d 1f 54')).values[19], 0);
    assert.equal(B.parse(bytes('44 52 30 20 42 48 0f ff ff 3f 33 00 34 00')).switches >>> 19 & 1, 1);
    assert.equal(B.parse(bytes('44 52 30 20 42 48 07 ff ff 3f 33 00 34 00')).switches >>> 19 & 1, 0);
});

test('a slider\'s values go on at most one every 200 ms, the first at once and the last always', async () => {
    const sent = [];
    const start = Date.now();
    const send = B.latestEvery(200, (value) => sent.push([value, Date.now() - start]));
    send(1);
    send(2);
    send(3);
    assert.deepEqual(sent.map((one) => one[0]), [1]);
    await new Promise((resolve) => setTimeout(resolve, 80));
    send(4);
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.deepEqual(sent.map((one) => one[0]), [1, 4]);
    assert.ok(sent[1][1] >= 190, 'the second value waited: ' + sent[1][1] + ' ms');
    // After a pause, a value goes at once again.
    send(5);
    assert.deepEqual(sent.map((one) => one[0]), [1, 4, 5]);
});

// Getting the Remote code from the X8 (0x424F, bat firmware B315).

const codeReply = (state, number, digits) => Uint8Array.from(
    [0x44, 0x52, 0x30, 0x20, 0x42, 0x4f, state, number, ...Array.from(digits || '', (digit) => digit.charCodeAt(0))].concat([0, 0, 0, 0, 0, 0]).slice(0, 14));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('B315: the request for the Remote code has the page\'s number at offset 6, and nothing else', () => {
    assert.equal(B.BAT.CODE_ASK, 0x424f);
    assert.equal(hex(B.askForCode(47)), '44 52 30 41 42 4f 2f 00 00 00 00 00 00 00');
    assert.equal(hex(B.askForCode(10)), '44 52 30 41 42 4f 0a 00 00 00 00 00 00 00');
    assert.equal(hex(B.askForCode(99)), '44 52 30 41 42 4f 63 00 00 00 00 00 00 00');
    assert.equal(B.CODE_ASK_EVERY_MS, 1000);
    assert.equal(B.CODE_ASK_FOR_MS, 60000);
});

test('B315: the number shown on the X8\'s button is 10 to 99', () => {
    const seen = new Set();
    for (let i = 0; i < 5000; i += 1) seen.add(B.codeAskNumber());
    assert.equal(Math.min(...seen), 10);
    assert.equal(Math.max(...seen), 99);
    assert.equal(seen.size, 90);
});

test('B315: each state of the X8\'s answer is read, with the digits only when the code was given', () => {
    assert.deepEqual(B.CODE_ASK, { OFF: 0, NO_BAT_SCREEN: 1, OTHER_SCREEN: 2, WAITING: 3, GIVEN: 4 });
    for (const state of [0, 1, 2, 3]) {
        assert.deepEqual(B.parse(codeReply(state, 47)), { type: 'bat-code', state, number: 47, code: null });
    }
    assert.deepEqual(B.parse(bytes('44 52 30 20 42 4f 04 2f 34 39 33 38 31 37')), { type: 'bat-code', state: 4, number: 47, code: '493817' });
    assert.deepEqual(B.parse(codeReply(4, 12, '000000')), { type: 'bat-code', state: 4, number: 12, code: '000000' });
    // Digits in any other state are not a code, and neither are bytes that are not digits.
    assert.equal(B.parse(codeReply(3, 47, '493817')).code, null);
    assert.equal(B.parse(codeReply(4, 47, '4938')).code, null);
    assert.equal(B.parse(codeReply(4, 47, '49381x')).code, null);
    const refused = B.parse(B.askForCode(47).map((b, i) => i === 3 ? 0xa5 : b));
    assert.deepEqual([refused.type, refused.reason, refused.number], ['refused', 'unknown', B.BAT.CODE_ASK]);
});

test('B315: the button is offered on build 315 and hidden on build 314', () => {
    assert.equal(B.CODE_ASK_BUILD, 315);
    const status = (build) => B.parse(Uint8Array.from([0x44, 0x52, 0x30, 0x20, 0x42, 0x40, build >> 8, build & 0xff, 6, 0, 0, 0, 0, 0]));
    assert.equal(B.codeAskOffered(status(314)), false);
    assert.equal(B.codeAskOffered(status(315)), true);
    assert.equal(B.codeAskOffered(status(316)), true);
    // No status yet, and firmware that refuses the status request.
    assert.equal(B.codeAskOffered(null), false);
    assert.equal(B.codeAskOffered(B.parse(B.batStatus().map((b, i) => i === 3 ? 0xa5 : b))), false);
});

// An asking with what it sent and what it told its caller.
function testAsker(options) {
    const sent = [];
    const states = [];
    const ends = [];
    const asker = B.codeAsker(Object.assign({
        send: async (written) => { sent.push(hex(written)); },
        changed: (state) => states.push(state),
        ended: (outcome, detail) => ends.push([outcome, detail])
    }, options));
    return { asker, sent, states, ends };
}

test('B315: the request is repeated with the same number, each in a send of its own, and the states are passed on once each', async () => {
    const { asker, sent, states, ends } = testAsker({ number: 47, everyMs: 10, forMs: 5000 });
    assert.equal(asker.number, 47);
    assert.equal(asker.state, null);
    asker.start();
    assert.deepEqual(sent, [hex(B.askForCode(47))]);
    await wait(55);
    assert.ok(sent.length >= 4 && sent.length <= 7, sent.length + ' requests in 55 ms');
    assert.ok(sent.every((one) => one === hex(B.askForCode(47))));
    for (const state of [1, 1, 2, 2, 3, 3, 2]) asker.packet(B.parse(codeReply(state, 47)));
    assert.deepEqual(states, [1, 2, 3, 2]);
    assert.equal(asker.state, 2);
    assert.deepEqual(ends, []);
    // Cancel: nothing more is sent, and a late answer does nothing.
    asker.stop();
    const count = sent.length;
    await wait(40);
    asker.packet(B.parse(codeReply(4, 47, '493817')));
    assert.equal(sent.length, count);
    assert.deepEqual(ends, []);
});

test('B315: an answer with another number is ignored, also when it has a code', async () => {
    const { asker, states, ends } = testAsker({ number: 47, everyMs: 10, forMs: 5000 });
    asker.start();
    asker.packet(B.parse(codeReply(3, 48)));
    asker.packet(B.parse(codeReply(4, 48, '111111')));
    asker.packet(B.parse(codeReply(0, 74)));
    assert.deepEqual(states, []);
    assert.deepEqual(ends, []);
    asker.packet(B.parse(codeReply(4, 47, '493817')));
    assert.deepEqual(ends, [['given', '493817']]);
    asker.stop();
});

test('B315: the asking stops after its time: \'timeout\' when the X8 answered, \'silent\' when it never did', async () => {
    const answered = testAsker({ number: 20, everyMs: 10, forMs: 60 });
    answered.asker.start();
    answered.asker.packet(B.parse(codeReply(3, 20)));
    const silent = testAsker({ number: 21, everyMs: 10, forMs: 60 });
    silent.asker.start();
    await wait(100);
    assert.deepEqual(answered.ends, [['timeout', undefined]]);
    assert.deepEqual(silent.ends, [['silent', undefined]]);
    const count = answered.sent.length + silent.sent.length;
    await wait(40);
    assert.equal(answered.sent.length + silent.sent.length, count, 'nothing is sent after the time is up');
    // A code that comes after the time is not taken.
    answered.asker.packet(B.parse(codeReply(4, 20, '493817')));
    assert.equal(answered.ends.length, 1);
});

test('B315: the asking stops when the X8\'s Remote code switch is off, and when the X8 refuses the request', async () => {
    const off = testAsker({ number: 30, everyMs: 10, forMs: 5000 });
    off.asker.start();
    off.asker.packet(B.parse(codeReply(0, 30)));
    assert.deepEqual(off.ends, [['off', undefined]]);
    const refused = testAsker({ number: 31, everyMs: 10, forMs: 5000 });
    refused.asker.start();
    refused.asker.packet(B.parse(B.askForCode(31).map((b, i) => i === 3 ? 0xa5 : b)));
    assert.deepEqual(refused.ends, [['refused', 'unknown']]);
    const count = off.sent.length + refused.sent.length;
    await wait(40);
    assert.equal(off.sent.length + refused.sent.length, count);
});

// The fake X8 of x8_bt_fake.js, locked with the code 493817, in place of a browser's
// Bluetooth. `search` is the page's query, which sets the fake up (x8_bt_fake.js lists it).
async function withFakeX8(search, run) {
    const names = ['window', 'location', 'localStorage', 'navigator', 'FakeX8'];
    const before = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
    const kept = new Map();
    const set = (name, value) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    set('window', globalThis);
    set('location', { search });
    set('localStorage', { getItem: (key) => kept.has(key) ? kept.get(key) : null, setItem: (key, value) => kept.set(key, String(value)) });
    set('navigator', {});
    const fakePath = new URL('../x8_bt_fake.js', import.meta.url);
    vm.runInThisContext(readFileSync(fakePath, 'utf8'), { filename: fakePath.pathname });
    const packets = [];
    let asker = null;
    const link = await B.connect({
        packet: (parsed) => { packets.push(parsed); if (asker) asker.packet(parsed); },
        disconnected: () => {}
    }, { credits: true, deviceId: null });
    try {
        await run({ fake: globalThis.FakeX8, link, packets, setAsker: (next) => { asker = next; } });
    } finally {
        if (asker) asker.stop();
        link.disconnect();
        names.forEach((name, i) => { if (before[i]) Object.defineProperty(globalThis, name, before[i]); else delete globalThis[name]; });
    }
}
const until = async (condition, ms) => {
    const end = Date.now() + ms;
    while (!condition() && Date.now() < end) await wait(10);
    return condition();
};

test('B315, with the fake X8: the given code is stored on the selected X8, and one unlock made from it opens the connection', async () => {
    const devicesPath = new URL('../x8_devices.js', import.meta.url);
    vm.runInThisContext(readFileSync(devicesPath, 'utf8'), { filename: devicesPath.pathname });
    await withFakeX8('?fake-x8=locked&fake-x8-phone-screen=phone', async ({ fake, link, packets, setAsker }) => {
        const devices = globalThis.X8Devices.open(null);
        devices.add({ name: 'Field X8' });
        const last = (type) => packets.filter((parsed) => parsed.type === type).pop();
        await link.send(B.batStatus());
        assert.ok(await until(() => last('bat-status'), 1000));
        assert.equal(last('bat-status').locked, true);
        assert.equal(B.codeAskOffered(last('bat-status')), true);

        const states = [];
        const ends = [];
        const asker = B.codeAsker({ send: link.send, changed: (state) => states.push(state), ended: (...end) => ends.push(end), number: 47, everyMs: 50, forMs: 5000 });
        setAsker(asker);
        asker.start();
        assert.ok(await until(() => states.length > 0, 1000));
        assert.deepEqual(states, [3]);
        // The X8 ignores a press in the first half second after its button appears.
        assert.equal(fake.give(), false);
        await wait(550);
        assert.equal(fake.give(), true);
        assert.ok(await until(() => ends.length > 0, 1000));
        assert.deepEqual(ends, [['given', '493817']]);
        assert.equal(fake.codesGiven, 1);
        assert.ok(fake.codeAsks.every((number) => number === 47));
        assert.equal(fake.dropped, 0, 'every request was the first packet of its write');

        // What the page does with the code: the same store and the same unlock as a typed one.
        devices.setCode(devices.selected().id, ends[0][1]);
        assert.equal(globalThis.X8Remote.codeDigits(devices.selected().code), '493817');
        const now = Math.round(Date.now() / 1000);
        const writes = fake.fifoWrites.length;
        await link.send(B.batUnlock(globalThis.X8Remote.codeDigits(devices.selected().code), now, 600));
        assert.ok(await until(() => last('bat-unlock'), 1000));
        assert.equal(last('bat-unlock').result, B.UNLOCK.UNLOCKED);
        assert.equal(fake.fifoWrites.length, writes + 1);
        packets.length = 0;
        await link.send(B.batStatus());
        assert.ok(await until(() => last('bat-status'), 1000));
        assert.equal(last('bat-status').locked, false);
        // The asking stopped at the code: no request followed it.
        const asks = fake.codeAsks.length;
        await wait(120);
        assert.equal(fake.codeAsks.length, asks);
    });
});

test('with a settings page open in MANUAL, the fake X8 says so, ignores REC and HOME, and refuses a start', async () => {
    await withFakeX8('?fake-x8&fake-x8-build=318&fake-x8-page=open', async ({ fake, link, packets }) => {
        const last = (type) => packets.filter((parsed) => parsed.type === type).pop();
        await link.send(B.batStatus());
        assert.ok(await until(() => last('bat-status'), 1000));
        assert.equal(last('bat-status').pageOpen, true);
        assert.equal(fake.press(B.BUTTON.REC), true);
        await wait(100);
        assert.equal(packets.some((parsed) => parsed.type === 'transport' && parsed.state === 'standby'), false);
        const before = last('bat-status').resultCount;
        fake.resultDelayMs = 10;
        await link.send(B.batCommand(B.BAT_COMMAND.START, 0, new Date()));
        await wait(100);
        packets.length = 0;
        await link.send(B.batStatus());
        assert.ok(await until(() => last('bat-status'), 1000));
        assert.notEqual(last('bat-status').resultCount, before);
        assert.equal(last('bat-status').result, 6);

        fake.pageOpen = false;
        packets.length = 0;
        await link.send(B.batStatus());
        assert.ok(await until(() => last('bat-status'), 1000));
        assert.equal(last('bat-status').pageOpen, false);
    });
});

test('the LAUNCHER and then BAT DETECTOR close a settings page open in MANUAL', async () => {
    assert.equal(hex(B.openLauncher()), hex(B.setSetting(0x0d04, [0])));
    await withFakeX8('?fake-x8&fake-x8-build=318&fake-x8-page=open', async ({ fake, link, packets }) => {
        const last = (type) => packets.filter((parsed) => parsed.type === type).pop();
        await link.send(B.openLauncher());
        assert.ok(await until(() => fake.appsOpened.length === 1, 1000));
        await wait(400);
        await link.send(B.batStatus());
        assert.ok(await until(() => last('bat-status'), 1000));
        assert.equal(last('bat-status').screenOpen, false);
        assert.equal(last('bat-status').pageOpen, false);
        await link.send(B.batScreen(true, false, false));
        assert.ok(await until(() => fake.appsOpened.length === 2, 1000));
        assert.deepEqual(fake.appsOpened, [0, 2]);
        packets.length = 0;
        await link.send(B.batStatus());
        assert.ok(await until(() => last('bat-status'), 1000));
        assert.equal(last('bat-status').screenOpen, true);
        assert.equal(last('bat-status').pageOpen, false);
    });
});

test('B315, with the fake X8: the three screens in turn, then the code; build 314 does not read the request while locked', async () => {
    await withFakeX8('?fake-x8=locked', async ({ fake, link, setAsker }) => {
        const states = [];
        const ends = [];
        const asker = B.codeAsker({ send: link.send, changed: (state) => states.push(state), ended: (...end) => ends.push(end), number: 63, everyMs: 20, forMs: 5000 });
        setAsker(asker);
        asker.start();
        assert.ok(await until(() => ends.length > 0, 3000));
        assert.deepEqual(states, [1, 2, 3]);
        assert.deepEqual(ends, [['given', '493817']]);
        assert.equal(fake.codeAsks.length, 10);
    });
    await withFakeX8('?fake-x8=locked&fake-x8-build=314', async ({ fake, link, packets, setAsker }) => {
        const ends = [];
        const asker = B.codeAsker({ send: link.send, changed: () => {}, ended: (...end) => ends.push(end), number: 63, everyMs: 20, forMs: 150 });
        setAsker(asker);
        asker.start();
        assert.ok(await until(() => ends.length > 0, 1000));
        assert.deepEqual(ends, [['silent', undefined]]);
        assert.ok(fake.dropped > 0);
        packets.length = 0;
        await link.send(B.batStatus());
        assert.ok(await until(() => packets.some((parsed) => parsed.type === 'bat-status'), 1000));
        assert.equal(B.codeAskOffered(packets.find((parsed) => parsed.type === 'bat-status')), false);
    });
});

test('B316: the volume\'s highest value is 41 for muted, and 40 on B315', () => {
    assert.equal(B.MUTE_BUILD, 316);
    assert.equal(B.VOLUME_MUTED, B.VOLUME_DOWN_MAX + 1);
    assert.equal(B.volumeDownMost(315), 40);
    assert.equal(B.volumeDownMost(316), 41);
    assert.equal(B.volumeDownMost(320), 41);
    assert.equal(hex(B.setBatVolume(41, B.volumeDownMost(316))), '44 52 30 41 42 4d 29 00 00 00 00 00 00 00');
    assert.equal(hex(B.setBatVolume(60, B.volumeDownMost(316))), '44 52 30 41 42 4d 29 00 00 00 00 00 00 00');
    assert.equal(hex(B.setBatVolume(41, B.volumeDownMost(315))), '44 52 30 41 42 4d 28 00 00 00 00 00 00 00');
    assert.deepEqual(B.parse(bytes('44 52 30 20 42 4d 29 00 00 00 00 00 00 00')), { type: 'bat-volume', down: 41 });
});

test('32-bit float files: WAV with the third bit depth, and not MP3 at 256 kbps', () => {
    assert.equal(B.floatFile(0, 2), true);
    assert.equal(B.floatFile(0, 1), false);
    assert.equal(B.floatFile(0, 0), false);
    assert.equal(B.floatFile(1, 2), false);
    assert.equal(B.floatFile(undefined, undefined), false);
    const depth = B.SETTINGS.find((row) => row.key === 'bitDepth');
    assert.deepEqual(depth.options[0][2], [2, '32-bit float']);
    assert.deepEqual(depth.options[1][2], [2, '256 kbps']);
});

test('the meter\'s dB labels are the app\'s table, and a line for a level goes at the lowest number with that label', () => {
    assert.equal(B.METER_DB.length, 100);
    assert.equal(B.METER_DB[0], -Infinity);
    assert.deepEqual([1, 18, 19, 20, 26, 27, 28, 34, 49, 50, 57, 73, 77, 92, 95, 97, 98, 99].map((level) => B.METER_DB[level]),
        [-47, -30, -30, -29, -23, -23, -22, -20, -12, -12, -10, -6, -6, -3, -2, -1, 0, 0]);
    // Never lower as the number goes up.
    for (let level = 1; level < 100; level += 1) assert.ok(B.METER_DB[level] >= B.METER_DB[level - 1], `level ${level}`);
    assert.deepEqual([-6, -12, -24, -48, 0].map(B.meterLevelAt), [73, 49, 25, 1, 98]);
    // Every option of the two AUTO REC levels has its dB, and OFF has none.
    ['autoRecStart', 'autoRecEnd'].forEach((key) => {
        B.SETTINGS.find((row) => row.key === key).options.forEach(([value, name]) => {
            assert.equal(B.AUTO_REC_DB[value] === null ? 'OFF' : B.AUTO_REC_DB[value] + ' dB', name);
        });
    });
});

test('a settings packet says whether its track is stereo linked', () => {
    const linked = (text) => B.readSetting(B.parse(bytes(text))).linked;
    assert.equal(linked('44 52 30 20 0a 02 00 03 00 04 00 00 00 00'), false);
    assert.equal(linked('44 52 30 20 0a 02 00 43 00 04 00 00 00 00'), true);
    assert.equal(linked('44 52 30 20 0c 02 00 45 00 14 00 00 00 00'), true);
    assert.equal(linked('44 52 30 20 01 01 00 05 00 00 00 00 00 00'), false);
});

// A settings packet from the fake X8, read with the settings table: the latest one for `key`
// and `index`, as [value, linked], or null.
const latestSetting = (packets, key, index = 0) => {
    const found = packets.map((parsed) => parsed.type === 'setting' ? B.readSetting(parsed) : null)
        .filter((read) => read && read.setting.key === key && read.index === index).pop();
    return found ? [found.value, found.linked] : null;
};
const settingRow = (key) => B.SETTINGS.find((row) => row.key === key);

test('with the fake X8: B316 takes 41 for muted and reports it, and B315 holds the volume to 40', async () => {
    await withFakeX8('?fake-x8&fake-x8-build=316', async ({ fake, link, packets }) => {
        const volume = () => packets.filter((parsed) => parsed.type === 'bat-volume').pop();
        await link.send(B.setBatVolume(41, B.volumeDownMost(316)));
        assert.ok(await until(() => volume() && volume().down === 41, 1000));
        assert.equal(fake.volumeDown, 41);
        // Asked again, as after connecting: still muted.
        packets.length = 0;
        await link.send(B.batVolume());
        assert.ok(await until(() => volume() && volume().down === 41, 1000));
        // A larger number gives 41.
        await link.send(Uint8Array.from([0x44, 0x52, 0x30, 0x41, 0x42, 0x4d, 90, 0, 0, 0, 0, 0, 0, 0]));
        await wait(200);
        assert.equal(fake.volumeDown, 41);
        await link.send(B.setBatVolume(12, B.volumeDownMost(316)));
        assert.ok(await until(() => volume().down === 12, 1000));
    });
    await withFakeX8('?fake-x8', async ({ fake, link, packets }) => {
        await link.send(Uint8Array.from([0x44, 0x52, 0x30, 0x41, 0x42, 0x4d, 41, 0, 0, 0, 0, 0, 0, 0]));
        assert.ok(await until(() => packets.some((parsed) => parsed.type === 'bat-volume' && parsed.down === 40), 1000));
        assert.equal(fake.volumeDown, 40);
    });
});

test('with the fake X8: Mute while recording changes during a take, and the X8 answers with the new value', async () => {
    await withFakeX8('?fake-x8', async ({ fake, link, packets }) => {
        const mute = () => { const all = packets.filter((parsed) => parsed.type === 'bat-settings').pop(); return all && all.values[B.BAT_SETTING.MUTE_WHILE_RECORDING]; };
        await link.send(B.setBatSetting(B.BAT_SETTING.MUTE_WHILE_RECORDING, 1));
        assert.ok(await until(() => mute() === 1, 1000));
        // REC twice: standby, then a take.
        fake.press(B.BUTTON.REC);
        fake.press(B.BUTTON.REC);
        assert.ok(await until(() => packets.some((parsed) => parsed.type === 'transport' && parsed.state === 'recording'), 1000));
        await link.send(B.setBatSetting(B.BAT_SETTING.MUTE_WHILE_RECORDING, 0));
        assert.ok(await until(() => mute() === 0, 1000));
        assert.equal(fake.batSettings[B.BAT_SETTING.MUTE_WHILE_RECORDING], 0);
    });
});

test('with the fake X8: a stereo linked track is marked in its replies, and its LOW CUT goes to both tracks of the pair', async () => {
    await withFakeX8('?fake-x8', async ({ fake, link, packets }) => {
        assert.deepEqual(fake.settings.stereoLink, [1, 1, 0, 0, 0, 0]);
        await link.send(B.getSetting(settingRow('lowCut').number));
        assert.ok(await until(() => latestSetting(packets, 'lowCut', 5) !== null, 1000));
        assert.deepEqual([0, 1, 2, 3].map((track) => latestSetting(packets, 'lowCut', track)[1]), [true, true, false, false]);
        // A set on track 1 changes track 2 too. A set on track 3 changes only track 3.
        await link.send(B.changeSetting(settingRow('lowCut'), 4, 0));
        assert.ok(await until(() => (latestSetting(packets, 'lowCut', 1) || [])[0] === 4, 1000));
        assert.deepEqual(latestSetting(packets, 'lowCut', 0), [4, true]);
        await link.send(B.changeSetting(settingRow('lowCut'), 1, 2));
        assert.ok(await until(() => (latestSetting(packets, 'lowCut', 2) || [])[0] === 1, 1000));
        assert.deepEqual(fake.settings.lowCut.slice(0, 4), [4, 4, 1, 0]);
        // PAN is marked as linked, and each track keeps its own.
        await link.send(B.changeSetting(settingRow('mixerPan'), 10, 0));
        assert.ok(await until(() => (latestSetting(packets, 'mixerPan', 0) || [])[0] === 10, 1000));
        assert.deepEqual(latestSetting(packets, 'mixerPan', 0), [10, true]);
        assert.equal(fake.settings.mixerPan[1], 40);
    });
});

test('with the fake X8: PRE REC on turns REC PAUSE on, and REC PAUSE off turns PRE REC and AUTO REC off', async () => {
    await withFakeX8('?fake-x8', async ({ fake, link, packets }) => {
        const ask = async (key) => {
            packets.length = 0;
            await link.send(B.getSetting(settingRow(key).number));
            assert.ok(await until(() => latestSetting(packets, key) !== null, 1000), key);
            return latestSetting(packets, key)[0];
        };
        assert.equal(await ask('recPause'), 0);
        await link.send(B.changeSetting(settingRow('preRec'), 1));
        assert.ok(await until(() => (latestSetting(packets, 'preRec') || [])[0] === 1, 1000));
        assert.equal(await ask('recPause'), 1);
        await link.send(B.changeSetting(settingRow('autoRec'), 1));
        assert.ok(await until(() => (latestSetting(packets, 'autoRec') || [])[0] === 1, 1000));
        await link.send(B.changeSetting(settingRow('recPause'), 0));
        assert.ok(await until(() => (latestSetting(packets, 'recPause') || [])[0] === 0, 1000));
        assert.equal(await ask('preRec'), 0);
        assert.equal(await ask('autoRec'), 0);
    });
});

test('B317: the bat status says which of inputs 3 to 6 have two gain paths and which have been on low gain', () => {
    // Byte 13 is 0x35: inputs 3 and 4 have two paths; inputs 3 and 5 have their low-gain bit set.
    const status = B.parse(bytes('44 52 30 20 42 40 01 3d 01 01 00 00 00 35'));
    assert.equal(status.build, 317);
    assert.deepEqual(status.gainPaths, [true, true, false, false]);
    assert.deepEqual(status.lowGain, [true, false, true, false]);
    // Input 5 has no second path now, so its bit does not count.
    assert.deepEqual(B.lowGainInputs(status), [3]);
    assert.deepEqual(B.lowGainInputs(B.parse(bytes('44 52 30 20 42 40 01 3d 01 01 00 00 00 ff'))), [3, 4, 5, 6]);
    assert.deepEqual(B.lowGainInputs(B.parse(bytes('44 52 30 20 42 40 01 3d 01 01 00 00 00 f0'))), []);
    // B316 never sets the byte; if it did, the page would not read it.
    assert.deepEqual(B.lowGainInputs(B.parse(bytes('44 52 30 20 42 40 01 3c 01 01 00 00 00 ff'))), []);
    assert.deepEqual(B.lowGainInputs(null), []);
});

test('B317, with the fake X8: FakeX8.lowGain shows in the next status reply, and build 316 reports nothing', async () => {
    const statusOf = async (link, packets) => {
        packets.length = 0;
        await link.send(B.batStatus());
        assert.ok(await until(() => packets.some((packet) => packet.type === 'bat-status'), 1000));
        return packets.find((packet) => packet.type === 'bat-status');
    };
    await withFakeX8('?fake-x8&fake-x8-build=317', async ({ fake, link, packets }) => {
        assert.deepEqual((await statusOf(link, packets)).gainPaths, [true, true, false, false]);
        assert.deepEqual(B.lowGainInputs(await statusOf(link, packets)), []);
        fake.lowGain = 0b0110;
        // Input 5 has one path on the fake, so only input 4 counts.
        assert.deepEqual(B.lowGainInputs(await statusOf(link, packets)), [4]);
        fake.gainPaths = 0b1111;
        assert.deepEqual(B.lowGainInputs(await statusOf(link, packets)), [4, 5]);
        fake.lowGain = 0;
        assert.deepEqual(B.lowGainInputs(await statusOf(link, packets)), []);
    });
    await withFakeX8('?fake-x8&fake-x8-build=316', async ({ fake, link, packets }) => {
        fake.lowGain = 0b0001;
        const status = await statusOf(link, packets);
        assert.deepEqual(status.gainPaths, [false, false, false, false]);
        assert.deepEqual(B.lowGainInputs(status), []);
    });
});

test('which bat settings an X8 can be set to: not Remote code, not a switch or a Listen to choice it does not offer, and byte 12 by build', () => {
    const N = B.BAT_SETTING;
    // Every switch but Mono and Longer PRE REC, with the older COMB; Listen to offers choices 0 to 3.
    const older = { switches: 0x7ffff, listen: [0, 1, 2, 3] };
    assert.equal(B.batSettingSettable(N.SPEAKER, 1, older, 305), true);
    assert.equal(B.batSettingSettable(N.REMOTE_CODE, 1, older, 305), false);
    assert.equal(B.batSettingSettable(N.MONO, 1, older, 305), false);
    assert.equal(B.batSettingSettable(N.LISTEN_TO, 3, older, 305), true);
    assert.equal(B.batSettingSettable(N.LISTEN_TO, 4, older, 305), false);
    assert.equal(B.batSettingSettable(N.COMB_TUNING, 20, older, 305), true);
    assert.equal(B.batSettingSettable(N.PITCH_FACTOR, 2, older, 305), false);
    assert.equal(B.batSettingSettable(N.HET_TUNING, 450, older, 305), true);
    // B316: the PITCH factor, and no COMB tuning, with or without the Older COMB switch.
    const newer = { switches: 0x1fffff & ~(1 << N.OLDER_COMB), listen: [0, 1, 2, 3, 4, 5] };
    assert.equal(B.batSettingSettable(N.PITCH_FACTOR, 2, newer, 316), true);
    assert.equal(B.batSettingSettable(N.COMB_TUNING, 20, newer, 316), false);
    assert.equal(B.batSettingSettable(N.COMB_TUNING, 20, older, 316), false);
    assert.equal(B.batSettingSettable(N.OLDER_COMB, 1, newer, 316), false);
    assert.equal(B.batSettingSettable(N.MONO, 1, newer, 316), true);
    // A number that is no setting, and before the X8 has said what it offers.
    assert.equal(B.batSettingSettable(40, 1, newer, 316), false);
    assert.equal(B.batSettingSettable(21, 1, newer, 316), false);
    assert.equal(B.batSettingSettable(N.SPEAKER, 1, null, 316), false);
});

test('B317: the power-off request has 1 at offset 6, and its answer says whether the X8 was told to power off', () => {
    assert.equal(B.POWER_OFF_BUILD, 317);
    assert.equal(hex(B.powerOff()), '44 52 30 41 42 50 01 00 00 00 00 00 00 00');
    assert.deepEqual(B.parse(bytes('44 52 30 20 42 50 01 00 00 00 00 00 00 00')), { type: 'bat-power-off', accepted: true });
    assert.deepEqual(B.parse(bytes('44 52 30 20 42 50 00 00 00 00 00 00 00 00')), { type: 'bat-power-off', accepted: false });
    const refused = B.parse(B.powerOff().map((b, i) => i === 3 ? 0xa5 : b));
    assert.equal(refused.type, 'refused');
    assert.equal(refused.number, B.BAT.POWER_OFF);
});

// With the fake X8 of ?fake-x8=locked: unlocks the connection with the fake's code.
async function unlockFake(link, packets) {
    await link.send(B.batUnlock('493817', Math.round(Date.now() / 1000) + 5, 0));
    assert.ok(await until(() => packets.some((packet) => packet.type === 'bat-unlock' && packet.result === B.UNLOCK.UNLOCKED), 1000));
}
const answersTo = (packets, number) => packets.filter((packet) => packet.type === 'bat-power-off' || (packet.type === 'refused' && packet.number === number));

test('B317, with the fake X8: power off is answered with 1 and the link drops; busy is answered with 0 and the link stays', async () => {
    await withFakeX8('?fake-x8=locked&fake-x8-build=317', async ({ fake, link, packets }) => {
        fake.powerOffMs = 100;
        // While the connection is locked the X8 does not read the request.
        await link.send(B.powerOff());
        await wait(150);
        assert.deepEqual(answersTo(packets, B.BAT.POWER_OFF), []);
        assert.equal(fake.powerOffAsks, 0);
        await unlockFake(link, packets);

        fake.powerOffBusy = 1;
        await link.send(B.powerOff());
        assert.ok(await until(() => answersTo(packets, B.BAT.POWER_OFF).length === 1, 1000));
        assert.deepEqual(answersTo(packets, B.BAT.POWER_OFF)[0], { type: 'bat-power-off', accepted: false });
        await wait(250);
        assert.equal(fake.poweredOff, false);
        await link.send(B.batStatus());

        await link.send(B.powerOff());
        assert.ok(await until(() => answersTo(packets, B.BAT.POWER_OFF).length === 2, 1000));
        assert.deepEqual(answersTo(packets, B.BAT.POWER_OFF)[1], { type: 'bat-power-off', accepted: true });
        assert.equal(fake.poweredOff, true);
        await wait(250);
        await assert.rejects(link.send(B.batStatus()), /disconnected/);
        assert.equal(fake.powerOffAsks, 2);
        // A fake that is off cannot be connected to.
        await assert.rejects(B.connect({ packet: () => {}, disconnected: () => {} }, { credits: true, deviceId: null }));
    });
});

test('B317, with the fake X8: power off is refused as unknown with the Remote code switch off, before B317, and as a get or another value', async () => {
    const refusedOnce = async (link, packets, request) => {
        packets.length = 0;
        await link.send(request);
        assert.ok(await until(() => answersTo(packets, B.BAT.POWER_OFF).length === 1, 1000));
        assert.equal(answersTo(packets, B.BAT.POWER_OFF)[0].type, 'refused');
        assert.equal(answersTo(packets, B.BAT.POWER_OFF)[0].reason, 'unknown');
    };
    await withFakeX8('?fake-x8&fake-x8-build=317', async ({ fake, link, packets }) => {
        await refusedOnce(link, packets, B.powerOff());
        assert.equal(fake.poweredOff, false);
    });
    await withFakeX8('?fake-x8=locked&fake-x8-build=316', async ({ fake, link, packets }) => {
        await unlockFake(link, packets);
        await refusedOnce(link, packets, B.powerOff());
        assert.equal(fake.poweredOff, false);
    });
    await withFakeX8('?fake-x8=locked&fake-x8-build=317', async ({ fake, link, packets }) => {
        await unlockFake(link, packets);
        await refusedOnce(link, packets, B.powerOff().map((b, i) => i === 6 ? 2 : b));
        await refusedOnce(link, packets, B.powerOff().map((b, i) => i === 3 ? B.KIND.GET : b));
        assert.equal(fake.poweredOff, false);
        assert.equal(fake.powerOffAsks, 0);
    });
});

test('Listen to counts as the one input choice offered, when the X8 reports a choice it keeps for two inputs', () => {
    // One input on, with the mix: the X8 offers the three mixes and the first input.
    assert.equal(B.listenInEffect(3, { listen: [0, 1, 2, 4] }), 4);
    assert.equal(B.listenInEffect(5, { listen: [4] }), 4);
    // An offered choice, a mix, and two inputs with every choice offered stay as they are.
    assert.equal(B.listenInEffect(4, { listen: [0, 1, 2, 4] }), 4);
    assert.equal(B.listenInEffect(1, { listen: [4] }), 1);
    assert.equal(B.listenInEffect(3, { listen: [0, 1, 2, 3, 4, 5] }), 3);
    // No input choice offered, or nothing known about what is offered.
    assert.equal(B.listenInEffect(3, { listen: [0, 1, 2] }), 3);
    assert.equal(B.listenInEffect(3, null), 3);
});

test('the fake X8 offers Older COMB only before B312, as a real X8 does', async () => {
    const olderComb = 1 << B.BAT_SETTING.OLDER_COMB;
    await withFakeX8('?fake-x8&fake-x8-build=311', async ({ fake }) => {
        assert.equal(fake.batOffered & olderComb, olderComb);
        assert.equal(fake.batSettings[B.BAT_SETTING.COMB_TUNING], 20);
    });
    await withFakeX8('?fake-x8&fake-x8-build=317', async ({ fake }) => {
        assert.equal(fake.batOffered & olderComb, 0);
        assert.equal(fake.batSettings[B.BAT_SETTING.COMB_TUNING], 0);
        assert.equal(B.batSettingSettable(B.BAT_SETTING.OLDER_COMB, 1, { switches: fake.batOffered, listen: [] }, 317), false);
    });
});
