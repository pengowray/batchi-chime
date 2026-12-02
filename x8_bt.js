'use strict';

/* The Tascam X8's Bluetooth remote protocol, for the AK-BT1 adapter. It was read from the
   stock firmware (V2.03) and from u-blox's serial port service documents. Nothing here has
   been tried against an AK-BT1 yet. Not known until then: whether the adapter wants the
   service's flow control (credits), the byte order of UTF-16 text, and which of the two
   counter values is the take's elapsed time. work/notes/bluetooth-messages.md in the
   oversample-tascam-firmware working folder has the evidence for each packet.
   tools/test_x8_bt.mjs tests the framing and the packets. */
(function (root) {
    /* u-blox serial port service: https://github.com/u-blox/sps */
    const SERVICE = '2456e1b9-26e2-8f83-e744-f34f01e9d701';
    const FIFO = '2456e1b9-26e2-8f83-e744-f34f01e9d703';
    const CREDITS = '2456e1b9-26e2-8f83-e744-f34f01e9d704';

    const PACKET_LENGTH = 14;

    const CLASS = { BUTTON: 0x10, STATUS: 0x20, SETTING: 0x30, FILE: 0x40, PAYLOAD: 0xf0 };
    const KIND = { SET: 0x41, GET: 0x42, FROM_X8: 0x20, KEEP_ALIVE: 0x22 };
    /* The X8 answers a packet it refuses by sending it back with one of these kinds. */
    const REFUSAL = { 0xa2: 'not allowed now', 0xa5: 'unknown', 0xa9: 'payload buffer full', 0xaa: 'payload too long' };

    /* Remote button numbers, which the X8 turns into its own button presses. */
    const BUTTON = { HOME: 0x08, PLAY: 0x09, REC: 0x0b, MARK: 0x18 };

    const STATUS = { TRANSPORT: 0x00, COUNTER: 0x11, FLAGS: 0x20, CARD_SIZE: 0x30, REMAINING: 0x31, KEEP_ALIVE: 0x80 };
    const PAYLOAD = { INFO: 0x00, METERS: 0x30, FILE_NAME: 0x32, CAUTION: 0x33, ERROR: 0x34, CONFIRM: 0x39 };

    /* Bat firmware B298 and later answers these three message numbers in the settings class.
       Stock firmware and earlier bat firmware refuse them as 'unknown'. Unlike TASCAM's own
       settings, they carry bytes at offsets 6 to 13, not four 16-bit values. */
    const BAT = { STATUS: 0x4240, COMMAND: 0x4241, LOCATION: 0x4242 };
    /* The same command and listening mode numbers as the phone remote by sound. */
    const BAT_COMMAND = { START: 1, STOP: 2, SET_CLOCK: 3, LISTEN: 4 };

    const TRANSPORT = {
        0x10: 'stopped', 0x11: 'playing', 0x12: 'paused', 0x81: 'standby', 0x82: 'recording',
        0x88: 'recording', 0x89: 'recording', 0x8a: 'recording'
    };

    /* Consistent Overhead Byte Stuffing: the result has no zero byte. */
    function cobsEncode(bytes) {
        const out = [0];
        let codeAt = 0;
        let code = 1;
        /* True straight after a full run of 254: the block that would follow is left out
           when the data ends there. */
        let afterFullRun = false;
        for (let i = 0; i < bytes.length; i += 1) {
            if (afterFullRun) {
                codeAt = out.length;
                out.push(0);
                afterFullRun = false;
            }
            if (bytes[i] === 0) {
                out[codeAt] = code;
                codeAt = out.length;
                out.push(0);
                code = 1;
            } else {
                out.push(bytes[i]);
                code += 1;
                if (code === 0xff) {
                    out[codeAt] = code;
                    code = 1;
                    afterFullRun = true;
                }
            }
        }
        if (!afterFullRun) out[codeAt] = code;
        return Uint8Array.from(out);
    }

    /* Returns the bytes, or null when `encoded` is not valid. */
    function cobsDecode(encoded) {
        const out = [];
        let i = 0;
        while (i < encoded.length) {
            const code = encoded[i];
            if (code === 0 || i + code > encoded.length) return null;
            for (let j = 1; j < code; j += 1) {
                if (encoded[i + j] === 0) return null;
                out.push(encoded[i + j]);
            }
            i += code;
            if (code !== 0xff && i < encoded.length) out.push(0);
        }
        return Uint8Array.from(out);
    }

    /* What goes over the air for one packet: 0, the encoded bytes, 0. */
    function frame(bytes) {
        const encoded = cobsEncode(bytes);
        const out = new Uint8Array(encoded.length + 2);
        out.set(encoded, 1);
        return out;
    }

    /* Collects bytes as they arrive and gives back each whole frame's decoded bytes.
       Notifications can split a frame anywhere. */
    function FrameReader() {
        this.pending = [];
    }

    FrameReader.prototype.push = function (chunk) {
        const frames = [];
        for (let i = 0; i < chunk.length; i += 1) {
            if (chunk[i] !== 0) {
                this.pending.push(chunk[i]);
            } else if (this.pending.length > 0) {
                const decoded = cobsDecode(this.pending);
                if (decoded) frames.push(decoded);
                this.pending = [];
            }
        }
        return frames;
    };

    function packet(classByte, kind, rest) {
        const bytes = new Uint8Array(PACKET_LENGTH);
        bytes.set([0x44, 0x52, classByte, kind]);
        bytes.set(rest, 4);
        return bytes;
    }

    function u16(value) {
        return [(value >> 8) & 0xff, value & 0xff];
    }

    function readU16(bytes, at) {
        return (bytes[at] << 8) | bytes[at + 1];
    }

    function readU32(bytes, at) {
        return ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
    }

    /* Press one of BUTTON. */
    function pressButton(number) {
        return packet(CLASS.BUTTON, KIND.SET, u16(number));
    }

    /* Ask for one of STATUS. `sub` picks the flag for STATUS.FLAGS. */
    function getStatus(command, sub) {
        return packet(CLASS.STATUS, KIND.GET, [command, sub || 0]);
    }

    /* Change a setting: `number` is the setting's message number, then up to four 16-bit values. */
    function setSetting(number, values) {
        const rest = u16(number);
        (values || []).slice(0, 4).forEach(function (value) { rest.push.apply(rest, u16(value)); });
        return packet(CLASS.SETTING, KIND.SET, rest);
    }

    function getSetting(number) {
        return packet(CLASS.SETTING, KIND.GET, u16(number));
    }

    /* Ask for the current take's file name. Payload-class requests use the "set" kind. */
    function getFileName() {
        return packet(CLASS.PAYLOAD, KIND.SET, [PAYLOAD.FILE_NAME]);
    }

    /* The answer to the X8's keep-alive question. The X8 restarts its timer on any
       status-class packet, whatever the kind. */
    function keepAliveAnswer() {
        return packet(CLASS.STATUS, KIND.SET, [STATUS.KEEP_ALIVE]);
    }

    /* A location in the 7 bytes that an AudioMoth chime holds, in the chime's own byte order:
       latitude in millionths of a degree and longitude in 2 millionths, 28 bits each, low
       bits first. It mirrors encodeLocation in audiomothchime_connector.js, which is not
       reachable from outside that file; tools/test_x8_bt.mjs compares the two. */
    function chimeLocation(latitude, longitude) {
        const lat = Math.round(Math.max(-90, Math.min(90, latitude)) * 1000000);
        const lon = Math.round(Math.max(-180, Math.min(180, longitude)) * 500000);
        return [
            lat & 0xff, (lat >> 8) & 0xff, (lat >> 16) & 0xff,
            ((lat >> 24) & 0x0f) | ((lon & 0x0f) << 4),
            (lon >> 4) & 0xff, (lon >> 12) & 0xff, (lon >> 20) & 0xff
        ];
    }

    /* Gives the X8 a location, which it attaches to the next bat command only.
       `accuracyStep` is 0 for none, or 1 to 15 from X8Remote.accuracyStep. */
    function batLocation(latitude, longitude, accuracyStep) {
        return packet(CLASS.SETTING, KIND.SET, u16(BAT.LOCATION).concat(chimeLocation(latitude, longitude), [accuracyStep & 0x0f]));
    }

    /* One of BAT_COMMAND with its argument, and `date` as the time now: Unix time to the
       nearest second (a chime instead waits for a second boundary), then the UTC offset in
       minutes as a signed 16-bit number. */
    function batCommand(command, argument, date) {
        const unixTime = Math.round(date.getTime() / 1000);
        const offset = -date.getTimezoneOffset();
        return packet(CLASS.SETTING, KIND.SET, u16(BAT.COMMAND).concat(
            [(unixTime >>> 24) & 0xff, (unixTime >>> 16) & 0xff, (unixTime >>> 8) & 0xff, unixTime & 0xff],
            u16(offset & 0xffff), [command, argument]));
    }

    function batStatus() {
        return getSetting(BAT.STATUS);
    }

    /* Low byte first is assumed: the X8's processor stores text that way. */
    function utf16(bytes) {
        let text = '';
        for (let i = 0; i + 1 < bytes.length; i += 2) {
            const unit = bytes[i] | (bytes[i + 1] << 8);
            if (unit === 0) break;
            text += String.fromCharCode(unit);
        }
        return text;
    }

    /* Describes one decoded frame from the X8, or returns null when it is not a packet.
       Every result has `type`; unknown packets have type 'other' and the raw bytes. */
    function parse(bytes) {
        if (bytes.length < PACKET_LENGTH || bytes[0] !== 0x44 || bytes[1] !== 0x52) return null;
        const classByte = bytes[2];
        const kind = bytes[3];
        const command = bytes[4];
        if (REFUSAL[kind]) {
            /* `number` is the message number of a refused settings packet, or the button. */
            return { type: 'refused', reason: REFUSAL[kind], classByte: classByte, number: readU16(bytes, 4), request: bytes.slice(0, PACKET_LENGTH) };
        }
        if (classByte === CLASS.STATUS && kind === KIND.KEEP_ALIVE) return { type: 'keep-alive' };
        if (kind !== KIND.FROM_X8) return { type: 'other', bytes: bytes };
        if (classByte === CLASS.SETTING) {
            const number = readU16(bytes, 4);
            if (number === BAT.STATUS) {
                return {
                    type: 'bat-status', build: readU16(bytes, 6), screenOpen: (bytes[8] & 1) === 1,
                    /* Listening mode code, 0 for unknown. */
                    mode: bytes[9],
                    /* The latest command's result code (0 for none yet), a count that goes up
                       by 1 with each result and wraps at 256, and the listening mode that a
                       result 12 or 13 is about. */
                    result: bytes[10], resultCount: bytes[11], resultMode: bytes[12]
                };
            }
            /* Not accepted means BAT DETECTOR is not open on the X8. */
            if (number === BAT.COMMAND) return { type: 'bat-command', accepted: bytes[6] === 1 };
            if (number === BAT.LOCATION) return { type: 'bat-location' };
            return {
                type: 'setting', number: readU16(bytes, 4),
                values: [readU16(bytes, 6), readU16(bytes, 8), readU16(bytes, 10), readU16(bytes, 12)]
            };
        }
        if (classByte === CLASS.STATUS) {
            if (command === STATUS.TRANSPORT) {
                return { type: 'transport', code: bytes[5], state: TRANSPORT[bytes[5]] || 'other' };
            }
            if (command === STATUS.COUNTER) {
                /* Which of the two is the take's elapsed time is not settled. */
                return { type: 'counter', rateIndex: bytes[5], seconds: [readU32(bytes, 6), readU32(bytes, 10)] };
            }
            if (command === STATUS.REMAINING) return { type: 'remaining', seconds: readU32(bytes, 5) };
            if (command === STATUS.FLAGS) return { type: 'flag', flag: bytes[5], values: [bytes[6], bytes[7]] };
        }
        if (classByte === CLASS.PAYLOAD) {
            const payload = bytes.slice(PACKET_LENGTH, PACKET_LENGTH + readU16(bytes, 12));
            if (command === PAYLOAD.METERS) {
                /* Levels are 0 to 99. Bit 7 of the first six is probably overload (a guess from
                   the stock firmware), so it is taken off the level and given apart. Which
                   six are inputs and which tracks is not known. */
                const raw = Array.from(payload.slice(0, 12));
                return {
                    type: 'meters',
                    levels: raw.map(function (level, i) { return i < 6 ? level & 0x7f : level; }),
                    overload: raw.slice(0, 6).map(function (level) { return (level & 0x80) !== 0; }),
                    master: [bytes[6], bytes[7]]
                };
            }
            if (command === PAYLOAD.FILE_NAME) return { type: 'file-name', name: utf16(payload) };
            return { type: 'payload', command: command, payload: payload };
        }
        return { type: 'other', bytes: bytes };
    }

    /* The part of a connection that is not Web Bluetooth: framing, one write at a time,
       the keep-alive answer and parsing. `writeFrame(bytes)` sends bytes to the X8 and
       returns a promise. Returns { send(packet), receive(chunk), queued(action) }. The fake
       X8 (x8_bt_fake.js) uses it too, so the page's tests go through the same framing. */
    function link(writeFrame, handlers) {
        const reader = new FrameReader();
        let queue = Promise.resolve();

        /* Web Bluetooth refuses a write while another is under way. A failed action is
           reported to its own caller and does not stop later ones. */
        function queued(action) {
            const done = queue.then(action);
            queue = done.catch(function () {});
            return done;
        }

        function send(bytes) {
            return queued(function () { return writeFrame(frame(bytes)); });
        }

        function receive(chunk) {
            reader.push(chunk).forEach(function (bytes) {
                const parsed = parse(bytes);
                if (!parsed) return;
                if (parsed.type === 'keep-alive') send(keepAliveAnswer()).catch(function () {});
                if (handlers.packet) handlers.packet(parsed, bytes);
            });
        }

        return { send: send, receive: receive, queued: queued };
    }

    /* Connects to an X8 with Web Bluetooth. Must be called from a tap or click.
       `handlers.packet(parsed, bytes)` gets each packet from the X8, and
       `handlers.disconnected()` is called when the link drops, also after disconnect().
       `options.credits` turns on the service's flow control; whether the AK-BT1 needs it
       is not known. Returns { send(bytes), disconnect(), name }.
       Callers use X8Bluetooth.connect, so a test can put another function there. */
    async function connect(handlers, options) {
        const useCredits = Boolean(options && options.credits);
        /* The name filters are for an adapter that does not advertise the service. */
        const device = await root.navigator.bluetooth.requestDevice({
            filters: [{ services: [SERVICE] }, { namePrefix: 'Portacapture' }, { namePrefix: 'TASCAM' }],
            optionalServices: [SERVICE]
        });
        const server = await device.gatt.connect();
        const service = await server.getPrimaryService(SERVICE);
        const fifo = await service.getCharacteristic(FIFO);
        const x8 = link(function (bytes) { return fifo.writeValueWithoutResponse(bytes); }, handlers);

        fifo.addEventListener('characteristicvaluechanged', function (event) {
            const value = event.target.value;
            x8.receive(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
        });
        device.addEventListener('gattserverdisconnected', function () {
            if (handlers.disconnected) handlers.disconnected();
        });

        if (useCredits) {
            /* The order matters: credits first, then the data. */
            const credits = await service.getCharacteristic(CREDITS);
            await credits.startNotifications();
            await fifo.startNotifications();
            /* Each notification from the X8 uses one credit, so keep it topped up. */
            const grant = function () { return credits.writeValueWithoutResponse(Uint8Array.of(0x20)); };
            let received = 0;
            fifo.addEventListener('characteristicvaluechanged', function () {
                received += 1;
                if (received % 0x10 === 0) x8.queued(grant).catch(function () {});
            });
            await grant();
        } else {
            await fifo.startNotifications();
        }

        return { send: x8.send, disconnect: function () { device.gatt.disconnect(); }, name: device.name || '' };
    }

    root.X8Bluetooth = {
        SERVICE: SERVICE, FIFO: FIFO, CREDITS: CREDITS,
        CLASS: CLASS, KIND: KIND, BUTTON: BUTTON, STATUS: STATUS, PAYLOAD: PAYLOAD,
        BAT: BAT, BAT_COMMAND: BAT_COMMAND, PACKET_LENGTH: PACKET_LENGTH,
        chimeLocation: chimeLocation, batLocation: batLocation, batCommand: batCommand, batStatus: batStatus,
        link: link,
        cobsEncode: cobsEncode, cobsDecode: cobsDecode, frame: frame, FrameReader: FrameReader,
        pressButton: pressButton, getStatus: getStatus, setSetting: setSetting, getSetting: getSetting,
        getFileName: getFileName, keepAliveAnswer: keepAliveAnswer, parse: parse, connect: connect,
        supported: function () { return Boolean(root.navigator && root.navigator.bluetooth); }
    };
}(typeof window === 'undefined' ? globalThis : window));
