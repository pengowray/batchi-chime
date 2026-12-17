'use strict';

/* The Tascam X8's Bluetooth remote protocol, for the AK-BT1 adapter. It was read from the
   stock firmware (V2.03), from u-blox's serial port service documents, and from TASCAM's
   Android app (Portacapture Control 2.0.0), whose behaviour the connection copies: flow
   control with credits, every write with response, no answer to the keep-alive, and the
   same first requests. Connecting, the lock, settings, buttons, recording and the file list
   have been used with an AK-BT1 and bat firmware B298 or B302. The bat settings and the CPU test,
   which B303 adds, have not.
   docs/BLUETOOTH.md in the oversample-tascam-firmware repository describes the protocol.
   The notes behind it are beside it in docs/bluetooth/: link.md, messages.md, settings.md
   and app.md (what TASCAM's app does). tools/test_x8_bt.mjs tests the framing and the
   packets. */
(function (root) {
    /* u-blox serial port service: https://github.com/u-blox/sps */
    const SERVICE = '2456e1b9-26e2-8f83-e744-f34f01e9d701';
    const FIFO = '2456e1b9-26e2-8f83-e744-f34f01e9d703';
    const CREDITS = '2456e1b9-26e2-8f83-e744-f34f01e9d704';

    const PACKET_LENGTH = 14;

    /* OUTPUT is class 0x00: what the X8 sends over Bluetooth, as TASCAM's app asks for it. */
    const CLASS = { OUTPUT: 0x00, BUTTON: 0x10, STATUS: 0x20, SETTING: 0x30, FILE: 0x40, PAYLOAD: 0xf0 };
    /* ALL_SETTINGS and ALL_STATUS ask the X8 to send every setting and every status. OFF and
       ON stop and start the X8's sending; the app uses them when it goes to the background. */
    const OUTPUT = { ALL_SETTINGS: 0x15, ALL_STATUS: 0x1e, OFF: 0x1f, ON: 0x20 };
    const KIND = { SET: 0x41, GET: 0x42, FROM_X8: 0x20, KEEP_ALIVE: 0x22 };
    /* The X8 answers a packet it refuses by sending it back with one of these kinds. */
    const REFUSAL = { 0xa2: 'not allowed now', 0xa5: 'unknown', 0xa9: 'payload buffer full', 0xaa: 'payload too long' };

    /* Remote button numbers, which the X8 turns into its own button presses. The numbers
       are the ones TASCAM's app sends. HOME is also stop. */
    const BUTTON = { HOME: 0x08, PLAY: 0x09, REC: 0x0b, FF: 0x0e, REW: 0x0f, NEXT_MARK: 0x10, PREVIOUS_MARK: 0x11, MARK: 0x18 };

    const STATUS = {
        TRANSPORT: 0x00, COUNTER: 0x11, FLAGS: 0x20, TRACKS_PLAYING: 0x21, TRACKS_RECORDING: 0x22, PLAY_BITMAP: 0x26,
        CARD_SIZE: 0x30, REMAINING: 0x31, KEEP_ALIVE: 0x80
    };
    /* Sub-commands of STATUS.FLAGS. */
    const FLAG = { BATTERY: 0x05, MIC_MODE: 0x10, METRONOME: 0x13 };
    /* Sub-command of PAYLOAD.INFO for the model name and firmware version. */
    const INFO_DEVICE = 0x02;
    const PAYLOAD = { INFO: 0x00, METERS: 0x30, FILE_NAME: 0x32, CAUTION: 0x33, ERROR: 0x34, CONFIRM: 0x39 };

    /* Bat firmware B298 and later answers STATUS, COMMAND, LOCATION, UNLOCK and STREAM in the
       settings class, and later builds the rest.
       Stock firmware and earlier bat firmware refuse them as 'unknown'. Unlike TASCAM's own
       settings, they carry bytes at offsets 6 to 13, not four 16-bit values. */
    const BAT = { STATUS: 0x4240, COMMAND: 0x4241, LOCATION: 0x4242, UNLOCK: 0x4243, STREAM: 0x4244, DETECTION: 0x4245, SCREEN: 0x4246,
        SETTINGS: 0x4247, OFFERED: 0x4248, CPU_TEST: 0x4249, READ: 0x424a, TOUCH: 0x424b, PICTURE: 0x424c, VOLUME: 0x424d, LIGHT: 0x424e, CODE_ASK: 0x424f, POWER_OFF: 0x4250 };
    /* The first build that answers BAT.SCREEN. From this build PLAY over Bluetooth plays or
       pauses the current file in MANUAL; in earlier builds it swaps between BAT DETECTOR's
       screen and MANUAL's, as the X8's own PLAY button does. */
    const SCREEN_BUILD = 301;
    /* The first build that answers BAT.SETTINGS, CPU_TEST and READ. */
    const SETTINGS_BUILD = 303;
    /* The first build that answers BAT.TOUCH and PICTURE. */
    const PICTURE_BUILD = 305;
    /* The first build with the fix for the stock UART driver, and the address of the word in
       which the fix counts how often it was used since power-on (a 4-byte memory read). */
    const UART_FIX_BUILD = 310;
    /* From this build the X8 deletes a file only for a phone that gave the Remote code. */
    const DELETE_CODE_BUILD = 314;
    /* The first build that answers BAT.VOLUME and BAT.LIGHT, says in its status that the
       backlight is off, and has the Mono switch. Not used with a real X8 yet. */
    const PHONE_VOLUME_BUILD = 315;
    /* From this build, BAT.VOLUME also takes VOLUME_MUTED, and the X8 reports it back. Not
       used with a real X8 yet. */
    const MUTE_BUILD = 316;
    /* From this build the bat status says which of inputs 3 to 6 have two gain paths, and
       which of them have been on the low-gain path. Not used with a real X8 yet. */
    const GAIN_PATH_BUILD = 317;
    /* The first build that answers BAT.POWER_OFF. Not used with a real X8 yet. */
    const POWER_OFF_BUILD = 317;
    /* The first build that answers BAT.CODE_ASK. Not used with a real X8 yet. */
    const CODE_ASK_BUILD = 315;
    /* The X8's answers to BAT.CODE_ASK. OFF: the X8's Remote code switch is off, so it has no
       code to give. NO_BAT_SCREEN: no bat screen is open. OTHER_SCREEN: a bat screen is open,
       and it is not SETTINGS, Phone tab. WAITING: the Phone tab shows the button with the
       request's number. GIVEN: the button was pressed, and the code is in this answer. */
    const CODE_ASK = { OFF: 0, NO_BAT_SCREEN: 1, OTHER_SCREEN: 2, WAITING: 3, GIVEN: 4 };
    /* The page asks again this often with the same number (the X8 forgets a request that
       is not repeated for 3 s), and stops asking after this long. */
    const CODE_ASK_EVERY_MS = 1000;
    const CODE_ASK_FOR_MS = 60000;
    /* The most dB that BAT.VOLUME turns the X8's output down. */
    const VOLUME_DOWN_MAX = 40;
    /* The value of BAT.VOLUME for no sound at all, from MUTE_BUILD: one more than VOLUME_DOWN_MAX. */
    const VOLUME_MUTED = 41;
    const UART_FIX_COUNT = 0x818300cc;
    /* BAT DETECTOR's settings, by the numbers of BAT.SETTINGS. Those below 32 are switches. */
    const BAT_SETTING = {
        MIX_FILE: 0, GUANO: 1, PAUSE_WITH_REC: 2, MUTE_WHILE_RECORDING: 3, SPEAKER: 4, BATTERIES_ON_WEAK_USB: 5,
        CLOCK_FROM_CHIMES: 6, PHONE_REMOTE: 7, OLDER_COMB: 8, FASTER_RETURN: 9, LATER_LOW_GAIN: 10, BACKLIGHT_OFF: 11,
        DEBUG_INFO: 12, FREEZE_SCREEN: 13, MARK_BATS: 14, MARK_TONES: 15, MARK_AUDIBLE: 16, MARK_CLICKS: 17, REMOTE_CODE: 18, MONO: 19, LONG_PRE_REC: 20,
        LOWEST_BAT_CALL: 32, AUTO_VOLUME: 33, LISTEN_TO: 34, HET_TUNING: 35, COMB_TUNING: 36, FD_DIVISION: 37, TE_FACTOR: 38, PITCH_FACTOR: 39
    };
    const SWITCH_COUNT = 21;
    /* The values that LOWEST_BAT_CALL (kHz), FD_DIVISION and TE_FACTOR count along. */
    const LOWEST_BAT_CALLS = [14, 16, 18, 20, 25];
    const FD_DIVISIONS = [4, 8, 10, 16, 20];
    const TE_FACTORS = [5, 8, 10, 16, 20, 32];
    /* PITCH's factor can be read and set from this build. Its byte held the COMB tuning before B312. */
    const PITCH_FACTOR_BUILD = 316;
    const PITCH_FACTORS = [4, 8, 10, 16, 20, 32];
    /* Where the CPU test's log is in the X8's memory, and the most bytes in one read. */
    const CPU_LOG = 0x87efb000;
    const READ_BYTES = 200;
    /* What BAT DETECTOR took a detection to be. */
    const BAT_KIND = { TONE: 0, BROADBAND: 1, TOO_LOW: 2, AUDIBLE: 3, SINGLE: 4, BAT_CALL: 5 };
    /* The payload-class command of the bat firmware's waterfall. */
    const WATERFALL = 0xb0;
    /* The payload-class command of an answer to BAT.READ. */
    const MEMORY = 0xb1;
    /* The payload-class command of an answer to BAT.PICTURE, and the screen's size. */
    const SCREEN_PICTURE = 0xb2;
    const SCREEN = { WIDTH: 320, HEIGHT: 480 };
    /* The X8's answers to an unlock. TIME_NOT_LATER: the unlock's time was not after the
       last accepted unlock's, so it is sent again with the time now. */
    const UNLOCK = { WRONG_CODE: 0, UNLOCKED: 1, TIME_NOT_LATER: 2, NO_CODE_NEEDED: 3 };
    /* The same command and listening mode numbers as the phone remote by sound. */
    const BAT_COMMAND = { START: 1, STOP: 2, SET_CLOCK: 3, LISTEN: 4 };

    /* With REC PAUSE on, a real X8 sends 0x82 after the first press of REC, with the counter
       still, and 0x81 after the second, with the counter running.
       0x88 to 0x8A are the recording guide's three pages: TASCAM's app shows the guide for
       them. Whether the X8 is writing a take in these states is not known. */
    const TRANSPORT = {
        0x10: 'stopped', 0x11: 'playing', 0x12: 'paused', 0x13: 'search-forward', 0x14: 'search-back',
        0x81: 'recording', 0x82: 'standby', 0x88: 'guide', 0x89: 'guide', 0x8a: 'guide'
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

    /* Payload-class commands 0x50 to 0x57 start and finish an upload to the X8 and, it is
       guessed, a firmware update. This page never sends them: packet() will not build one,
       and a link will not send one that was built some other way. */
    function forbidden(bytes) {
        return bytes[0] === 0x44 && bytes[1] === 0x52 && bytes[2] === CLASS.PAYLOAD && bytes[4] >= 0x50 && bytes[4] <= 0x57;
    }

    function packet(classByte, kind, rest) {
        const bytes = new Uint8Array(PACKET_LENGTH);
        bytes.set([0x44, 0x52, classByte, kind]);
        bytes.set(rest, 4);
        if (forbidden(bytes)) throw new Error('Upload and firmware update packets are never sent.');
        return bytes;
    }

    /* The X8's file browser, with the packets TASCAM's app sends (its reload_browse,
       browse_fileselect, browse_folderopen, browse_folderup and browse_filedelete). The X8
       takes file commands only while it is stopped. A file or folder is named by the number
       the X8 gave it in the list; a folder's number has bit 15 set. */
    const FILE = { LIST: 0x10, REPLY: 0x12, PATH: 0x14, INDEX: 0x15, OPEN_FOLDER: 0x20, SELECT: 0x21, DELETE: 0x40 };
    const FOLDER = 0x8000;

    /* Asks for the current file's index and the current folder's list, in the app's order, and
       then the folder's path. */
    function reloadFiles() {
        return [packet(CLASS.FILE, KIND.SET, [FILE.INDEX]), packet(CLASS.FILE, KIND.SET, [FILE.LIST]), packet(CLASS.FILE, KIND.SET, [FILE.PATH])];
    }

    function fileCommand(command, number, more) {
        return packet(CLASS.FILE, KIND.SET, [command, 0].concat(u16(number), more || []));
    }

    function openFolder(number) {
        if ((number & FOLDER) === 0) throw new Error('Not a folder\'s number.');
        return fileCommand(FILE.OPEN_FOLDER, number);
    }

    /* The app sends the folder bit alone to go up a folder. The X8 stays where it is in the
       top folder, which is SOUND and not the top of the card. */
    function folderUp() {
        return fileCommand(FILE.OPEN_FOLDER, FOLDER);
    }

    /* Makes a file the current one, which PLAY then plays. */
    function selectFile(number) {
        if ((number & FOLDER) !== 0) throw new Error('Not a file\'s number.');
        return fileCommand(FILE.SELECT, number);
    }

    /* Deletes one file. The 1 after the number is what the app sends for a file. The X8
       refuses a protected file. */
    function deleteFile(number) {
        if ((number & FOLDER) !== 0) throw new Error('Not a file\'s number.');
        return fileCommand(FILE.DELETE, number, [1, 0]);
    }

    /* The entries of one list packet, as TASCAM's app reads them. Each entry is 16 bytes,
       then its name in UTF-16 with the low byte first, ended by a carriage return:
       bytes 0 and 1 the number (bit 15 for a folder), byte 7 not 0 for a protected file,
       bytes 14 and 15 the app that made the file (1 ASMR, 2 MANUAL, 3 MUSIC, 4 VOICE,
       5 FIELD, 6 PODCAST, 9 POCKET STUDIO). The other bytes are not read here: what the
       app does with bytes 8 to 13 (a size or a length) was not made out. */
    function fileEntries(payload) {
        const entries = [];
        let at = 0;
        while (at + 18 <= payload.length) {
            let end = at + 16;
            while (end + 1 < payload.length && !(payload[end] === 0x0d && payload[end + 1] === 0)) end += 2;
            if (end + 1 >= payload.length) break;
            const number = readU16(payload, at);
            entries.push({
                number: number, folder: (number & FOLDER) !== 0, protect: payload[at + 7] !== 0,
                app: readU16(payload, at + 14), name: utf16(payload.slice(at + 16, end))
            });
            at = end + 2;
        }
        return entries;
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

    /* TASCAM's own settings that the page shows and changes. Each is here only because its
       message number and argument layout are the same in the stock firmware (read for
       docs/BLUETOOTH.md) and in TASCAM's app; the value meanings are the firmware's, with
       the X8's own names. Left out on purpose: phantom
       power (0x0FF0), and INPUT SELECT, STEREO LINK, AUTO GAIN and LIMITER, which the app
       sends but does not read back from these packets.

       `options` are [value on the wire, name]. A setting with `per` has one value for each
       track or input: argument 1 is its number from 0 (`first` is the number that the X8's
       own screen gives the first one, 1 if left out) and argument 2 the value. In its
       replies the X8 adds 0x40 to the number of a track that is stereo linked.
       `optionsBy` names another setting whose value picks the option list.
       `range` is [lowest, highest] for a setting that is a number, with `unit` after it, and
       `reset` is the value that a double-click on its slider sets: 0 dB, the centre, or the
       X8's default.
       More can be added as rows.

       Also left out: NOISE GATE and EQ (the app does not read them back either), the
       metronome's START / STOP (the app's name for 0x0500 is another), its signature, bar
       display and CLICK, PHANTOM voltage and CAMERA OUTPUT (which value is which rests on
       the menu's order alone). */
    const OFF_ON = [[0, 'OFF'], [1, 'ON']];
    const AUTO_REC_LEVELS = [[0, 'OFF'], [1, '-6 dB'], [2, '-12 dB'], [3, '-24 dB'], [4, '-48 dB']];
    const MIC_TRIMS = [[0, '-3 dB'], [1, '-2 dB'], [2, '-1 dB'], [3, '0 dB'], [4, '+1 dB'], [5, '+2 dB'], [6, '+3 dB']];
    const OUTPUT_LEVELS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(function (step) { return [step, step === 0 ? '0 dB' : '-' + step + ' dB']; });
    const SETTINGS = [
        { key: 'app', number: 0x0d04, name: 'App', readOnly: true, options: [
            [0, 'LAUNCHER'], [1, 'ASMR'], [2, 'MANUAL'], [3, 'MUSIC'], [4, 'VOICE'], [5, 'FIELD'], [6, 'PODCAST'],
            [7, 'TUNER'], [8, 'METRONOME'], [9, 'POCKET STUDIO'], [10, 'POCKET STUDIO, TUNER'], [11, 'POCKET STUDIO, METRONOME']] },
        /* 2 (88.2 kHz) and 4 (176.4 kHz) exist on the wire but not on the X8's menu. The X8
           refuses a change of SAMPLE while it is not stopped. */
        { key: 'sample', number: 0x0101, menu: 'REC SETTINGS', name: 'SAMPLE', options: [[0, '44.1 kHz'], [1, '48 kHz'], [3, '96 kHz'], [5, '192 kHz']] },
        { key: 'fileFormat', number: 0x0f03, menu: 'REC SETTINGS', name: 'FILE FORMAT', options: [[0, 'WAV'], [1, 'MP3']] },
        /* One message for both: its values mean bit depths while FILE FORMAT is WAV and bit
           rates while it is MP3. */
        { key: 'bitDepth', number: 0x0f01, menu: 'REC SETTINGS', name: 'BIT DEPTH / BIT RATE', optionsBy: 'fileFormat', options: {
            0: [[0, '16 bit'], [1, '24 bit'], [2, '32-bit float']],
            1: [[0, '128 kbps'], [1, '192 kbps'], [2, '256 kbps'], [3, '320 kbps']] } },
        /* Turning REC PAUSE off also turns AUTO REC and PRE REC off on the X8. */
        { key: 'recPause', number: 0x0f02, menu: 'REC SETTINGS', name: 'REC PAUSE', options: OFF_ON },
        /* MANUAL's recording guide. While it is on, the bat firmware cannot start a take. */
        { key: 'recGuide', number: 0x0f00, menu: 'REC SETTINGS', name: 'RECORDING GUIDE', options: OFF_ON },
        /* Turning PRE REC or AUTO REC on also turns REC PAUSE on, on the X8. */
        { key: 'preRec', number: 0x0102, menu: 'REC SETTINGS', name: 'PRE REC', options: OFF_ON },
        { key: 'dualRec', number: 0x0104, menu: 'REC SETTINGS', name: 'DUAL REC', options: [[0, 'OFF'], [1, 'MP3'], [2, 'FLOAT']] },
        { key: 'fileIncrement', number: 0x0200, menu: 'REC SETTINGS', name: 'TIME FILE INCREMENT',
            options: [[0, 'OFF'], [1, '5 min'], [2, '10 min'], [3, '15 min'], [4, '30 min'], [5, '60 min']] },
        { key: 'autoRec', number: 0x0201, menu: 'REC SETTINGS', name: 'AUTO REC', options: OFF_ON },
        { key: 'autoRecStart', number: 0x020d, menu: 'REC SETTINGS', name: 'AUTO REC START LEVEL', options: AUTO_REC_LEVELS },
        { key: 'autoRecEnd', number: 0x020e, menu: 'REC SETTINGS', name: 'AUTO REC END LEVEL', options: AUTO_REC_LEVELS },
        { key: 'autoRecDelay', number: 0x020f, menu: 'REC SETTINGS', name: 'AUTO REC END DELAY',
            options: [[0, '1 sec'], [1, '2 sec'], [2, '3 sec'], [3, '4 sec'], [4, '5 sec']] },
        { key: 'autoRecMode', number: 0x020c, menu: 'REC SETTINGS', name: 'AUTO REC END MODE', options: [[0, 'SAME FILE'], [1, 'NEW FILE']] },
        { key: 'lowCut', number: 0x0a02, menu: 'INPUT SETTINGS', name: 'LOW CUT', per: 'track', count: 6, extra: [0],
            options: [[0, 'OFF'], [1, '40 Hz'], [2, '80 Hz'], [3, '120 Hz'], [4, '220 Hz']] },
        /* The manual calls this the INPUT GAIN switch, with GAIN LOW and GAIN HIGH. A track's
           GAIN in dB is a different control (setTrackGains). */
        { key: 'gainRange', number: 0x0ff2, menu: 'INPUT SETTINGS', name: 'INPUT GAIN', per: 'input', count: 6, options: [[0, 'LOW'], [1, 'HIGH']] },
        /* Inputs 3 to 6 only: argument 1 is 0 for input 3. */
        { key: 'micLine', number: 0x0ff1, menu: 'INPUT SETTINGS', name: 'INPUT', per: 'input', count: 4, first: 3, options: [[1, 'MIC'], [0, 'LINE']] },
        /* The monitor levels of the MIXER screen. TASCAM's app reads all three from settings
           packets in this layout, and takes 20 off PAN, so 20 is the centre. LEVEL 97 is
           0 dB on the X8; the rest of its scale has not been read. */
        { key: 'mixerLevel', number: 0x0c03, menu: 'MIXER', name: 'LEVEL', per: 'track', count: 6, range: [0, 127], reset: 97 },
        { key: 'mixerPan', number: 0x0c02, menu: 'MIXER', name: 'PAN', per: 'track', count: 6, range: [0, 40], reset: 20, format: 'pan' },
        { key: 'mixerMaster', number: 0x0c08, menu: 'MIXER', name: 'MASTER LEVEL', range: [0, 127], reset: 97 },
        { key: 'speaker', number: 0x0f11, menu: 'I/O SETTINGS', name: 'SPEAKER', options: OFF_ON },
        { key: 'micTrimL', number: 0x0f12, menu: 'I/O SETTINGS', name: 'MIC TRIM, MIC L', options: MIC_TRIMS },
        { key: 'micTrimR', number: 0x0f13, menu: 'I/O SETTINGS', name: 'MIC TRIM, MIC R', options: MIC_TRIMS },
        /* CAMERA's two settings. OUTPUT LEVEL turns down everything the X8 plays, through the
           headphones and the speaker as well as the line output: 0 to 10 for 0 dB to -10 dB. */
        { key: 'cameraOutput', number: 0x0f30, menu: 'I/O SETTINGS', name: 'CAMERA, OUTPUT', options: [[0, 'LINE'], [1, 'CAMERA']] },
        { key: 'outputLevel', number: 0x0f31, menu: 'I/O SETTINGS', name: 'CAMERA, OUTPUT LEVEL', options: OUTPUT_LEVELS },
        /* The X8 changes MS DECODE only while it is stopped. */
        { key: 'msDecode', number: 0x0106, menu: 'I/O SETTINGS', name: 'MS DECODE', options: [[0, 'OFF'], [1, 'TRACK 1-2'], [2, 'TRACK 3-4'], [3, 'TRACK 5-6']] },
        { key: 'reverb', number: 0x0600, menu: 'I/O SETTINGS', name: 'REVERB', options: OFF_ON },
        { key: 'reverbType', number: 0x0601, menu: 'I/O SETTINGS', name: 'REVERB TYPE',
            options: [[0, 'LARGE HALL'], [1, 'SMALL HALL'], [2, 'ROOM'], [3, 'STUDIO'], [4, 'PLATE 1'], [5, 'PLATE 2']] },
        { key: 'reverbSource', number: 0x0602, menu: 'I/O SETTINGS', name: 'REVERB SOURCE', options: [[0, 'TRACK 1-2'], [1, 'TRACK 3-4'], [2, 'TRACK 5-6'], [3, 'MIX']] },
        { key: 'reverbLevel', number: 0x0603, menu: 'I/O SETTINGS', name: 'REVERB LEVEL', range: [0, 100] },
        /* The X8's clock, in the X8's own local time: it has no time zone. It is not a
           value in argument 1, so setDateTime and the 'date-time' packet handle it. */
        { key: 'dateTime', number: 0x0700, menu: 'SYSTEM', name: 'DATE/TIME', special: 'dateTime' },
        { key: 'metronomeTempo', number: 0x0502, menu: 'METRONOME', name: 'TEMPO', range: [20, 250], reset: 120 },
        { key: 'metronomeBeat', number: 0x0501, menu: 'METRONOME', name: 'BEAT',
            options: [[1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '5'], [6, '6'], [7, '7'], [8, '8'], [9, '9']] },
        { key: 'metronomeAccent', number: 0x0507, menu: 'METRONOME', name: 'ACCENT', options: OFF_ON },
        { key: 'metronomeSound', number: 0x0503, menu: 'METRONOME', name: 'SOUND', options: [[0, 'CLICK'], [1, 'STICK'], [2, 'BELL']] },
        { key: 'metronomeLevel', number: 0x0504, menu: 'METRONOME', name: 'LEVEL', range: [0, 100], reset: 50 }
    ];

    /* Sets the X8's clock to `date`, in this device's local time. The bytes are the ones
       TASCAM's app sends: the year, then month, day, hour, minute and second, and the day
       once more in the last byte. The X8 changes its clock only while it is stopped.
       getSetting(SETTING_DATE_TIME) asks for the clock. */
    const SETTING_DATE_TIME = 0x0700;
    function setDateTime(date) {
        return packet(CLASS.SETTING, KIND.SET, u16(SETTING_DATE_TIME).concat(u16(date.getFullYear()),
            [date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds(), date.getDate()]));
    }

    /* The packet that asks the X8 to change one of SETTINGS. `index` is the track or input
       from 0, for a setting with `per`. */
    function changeSetting(setting, value, index) {
        return setSetting(setting.number, setting.per ? [index, value].concat(setting.extra || []) : [value]);
    }

    /* What a 'setting' packet from the X8 says about one of SETTINGS: { setting, index,
       value, linked }, with index 0 for a setting without `per`; `linked` is true for a track
       that is stereo linked. Null for any other setting, and for
       a track or input that the setting does not have. */
    function readSetting(parsed) {
        const setting = SETTINGS.find(function (row) { return row.number === parsed.number; });
        if (!setting || setting.special) return null;
        if (!setting.per) return { setting: setting, index: 0, value: parsed.values[0] & 0xff, linked: false };
        const index = parsed.values[0] & 0x3f;
        return index < setting.count ? { setting: setting, index: index, value: parsed.values[1] & 0xff, linked: (parsed.values[0] & 0x40) !== 0 } : null;
    }

    /* True when the X8's files are 32-bit float: FILE FORMAT is WAV and BIT DEPTH is its
       third option. Such a file does not clip at 0 dBFS. With MP3 the same value of the
       second setting is a bit rate. DUAL REC's FLOAT is a second file, and the first one
       still clips. */
    function floatFile(fileFormat, bitDepth) {
        return fileFormat === 0 && bitDepth === 2;
    }

    /* The dB of each option of AUTO REC START LEVEL and END LEVEL, by its value on the wire:
       null for OFF. */
    const AUTO_REC_DB = [null, -6, -12, -24, -48];

    /* The dB that TASCAM's app writes beside a meter, for each of its 100 label numbers
       (docs/bluetooth/app.md in the firmware repository): number 0 is the app's "--", 1 to 18
       are -47 to -30 dB, and the steps grow to 5 numbers a dB near the top.
       The X8 sends a level (0 to 99) and a label number for each meter. This page reads only
       the level, and takes the level to be on the label's scale. That has not been checked
       against a real X8: no meter packet from one has been kept. */
    const METER_DB = (function () {
        const table = [-Infinity];
        for (let i = 1; i <= 18; i += 1) table[i] = -48 + i;
        table[19] = -30;
        for (let i = 20; i <= 26; i += 1) table[i] = -49 + i;
        table[27] = -23;
        [[28, 29, -22], [30, 31, -21], [32, 34, -20], [35, 36, -19], [37, 38, -18], [39, 40, -17], [41, 42, -16], [43, 44, -15],
            [45, 46, -14], [47, 48, -13], [49, 50, -12], [51, 52, -11], [53, 57, -10], [58, 62, -9], [63, 67, -8], [68, 72, -7],
            [73, 77, -6], [78, 82, -5], [83, 87, -4], [88, 92, -3], [93, 95, -2], [96, 97, -1], [98, 99, 0]].forEach(function (run) {
            for (let i = run[0]; i <= run[1]; i += 1) table[i] = run[2];
        });
        return table;
    }());

    /* The lowest meter level (1 to 99) that TASCAM's app labels with `decibels` or more:
       where a line for that many dB goes on a meter. -48 dB is below the scale, so it gives 1. */
    function meterLevelAt(decibels) {
        const level = METER_DB.findIndex(function (labelled) { return labelled >= decibels; });
        return level < 0 ? 99 : level;
    }

    /* The GAIN of tracks 1 to 6 in one message, each in steps of 0.5 dB from 0. The X8
       limits each to its track's maximum (0x0B01), and skips a track that has AUTO GAIN on.
       All six go together, so the caller sends back the values it has for the others. */
    const TRACK_GAINS = 0x0b00;
    const TRACK_GAIN_LIMITS = 0x0b01;
    function setTrackGains(gains) {
        return packet(CLASS.SETTING, KIND.SET, u16(TRACK_GAINS).concat(gains.slice(0, 6)));
    }

    /* Ask for the current take's file name. Payload-class requests use the "set" kind. */
    function getFileName() {
        return packet(CLASS.PAYLOAD, KIND.SET, [PAYLOAD.FILE_NAME]);
    }

    /* The first requests after connecting, the same 13 in the same order as TASCAM's app,
       which sends them all in one write: the state the app shows, then every status and
       every setting, then the model name and firmware version. */
    function startUpRequests() {
        return [
            getStatus(STATUS.TRANSPORT),
            getStatus(STATUS.COUNTER),
            getStatus(STATUS.REMAINING),
            getFileName(),
            getStatus(STATUS.FLAGS, FLAG.MIC_MODE),
            getStatus(STATUS.FLAGS, FLAG.BATTERY),
            getStatus(STATUS.TRACKS_PLAYING),
            getStatus(STATUS.TRACKS_RECORDING),
            getStatus(STATUS.PLAY_BITMAP),
            getStatus(STATUS.FLAGS, FLAG.METRONOME),
            packet(CLASS.OUTPUT, KIND.SET, [OUTPUT.ALL_STATUS]),
            packet(CLASS.OUTPUT, KIND.SET, [OUTPUT.ALL_SETTINGS]),
            packet(CLASS.PAYLOAD, KIND.SET, [PAYLOAD.INFO, INFO_DEVICE])
        ];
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

    /* Asks the X8 to send each detection, the waterfall, both or neither. A connection
       starts with both off, and the X8 sends neither while BAT DETECTOR is closed. */
    function batStream(detections, waterfall) {
        return packet(CLASS.SETTING, KIND.SET, u16(BAT.STREAM).concat([(detections ? 1 : 0) | (waterfall ? 2 : 0)]));
    }

    /* Opens BAT DETECTOR, or MANUAL's own screen, from any app, with packets for one write.
       BAT DETECTOR runs over MANUAL. `manualOpen` is true when MANUAL is the open app: it is
       then left alone, so a take goes on. Otherwise MANUAL is opened as TASCAM's app opens it,
       after the bat firmware has been told which of the two is wanted. `playing` is true while
       a file plays or is paused: it is stopped first. */
    const SETTING_APP = 0x0d04;
    const APP_MANUAL = 2;
    function batScreen(detector, manualOpen, playing) {
        const packets = playing && detector ? [pressButton(BUTTON.HOME)] : [];
        packets.push(packet(CLASS.SETTING, KIND.SET, u16(BAT.SCREEN).concat([detector ? 1 : 0])));
        if (!manualOpen) packets.push(setSetting(SETTING_APP, [APP_MANUAL]));
        return packets;
    }

    /* Opens the LAUNCHER, as a hold of HOME does. The app opened after it starts on its main
       screen, so this and then batScreen(true, false) close a settings page left open in
       MANUAL. Opening MANUAL while it is open would not: the X8 resets its own record of
       the page, but its screen keeps the page. */
    const APP_LAUNCHER = 0;
    function openLauncher() {
        return setSetting(SETTING_APP, [APP_LAUNCHER]);
    }

    /* With the X8's Remote code switch on, the X8 drops every packet of a connection until
       this one has been accepted. While it is locked the X8 reads only a status request, an
       unlock or (from B315) a request for the code, and only as the first packet of a write. `digits` is the Remote code's 6
       digits. The check is the one a coded command of the phone remote by sound has
       (X8Remote.codedId in x8_remote.js), made as for command 0xB with argument 7 over
       `unixTime` and `utcOffsetMinutes`. */
    function batUnlock(digits, unixTime, utcOffsetMinutes) {
        const id = root.X8Remote.codedId(digits, 0x0b, 0x07, unixTime, utcOffsetMinutes);
        return packet(CLASS.SETTING, KIND.SET, u16(BAT.UNLOCK).concat(
            [(unixTime >>> 24) & 0xff, (unixTime >>> 16) & 0xff, (unixTime >>> 8) & 0xff, unixTime & 0xff],
            u16(utcOffsetMinutes & 0xffff), [id[6], id[7]]));
    }

    /* Asks the X8 to give its Remote code to this page, in a write of its own: a locked X8
       reads it. `number` is 10 to 99 (codeAskNumber), the same in every request of one
       asking. The X8 shows it on a button on SETTINGS, Phone tab, and gives the code once,
       in its answer to the request that follows a press of that button. The code crosses
       Bluetooth unencrypted. */
    function askForCode(number) {
        return packet(CLASS.SETTING, KIND.SET, u16(BAT.CODE_ASK).concat([number]));
    }

    /* A number from 10 to 99, each as likely as any other. */
    function codeAskNumber() {
        const byte = new Uint8Array(1);
        do {
            root.crypto.getRandomValues(byte);
        } while (byte[0] >= 180);
        return 10 + byte[0] % 90;
    }

    /* Whether an X8 with this 'bat-status' answers BAT.CODE_ASK. */
    function codeAskOffered(status) {
        return Boolean(status) && status.type === 'bat-status' && status.build >= CODE_ASK_BUILD;
    }

    /* One asking for the Remote code. `options.send(bytes)` writes one packet and gives a
       promise. `options.changed(state)` is called when the X8 answers with another of
       CODE_ASK's states 1 to 3. `options.ended(outcome, detail)` is called once, when the
       asking stops by itself:
         'given'    the X8 gave its code: `detail` is the 6 digits
         'off'      the X8's Remote code switch is off
         'refused'  the X8 refused the request: `detail` is the reason
         'timeout'  the X8 answered, and nobody pressed its button in `forMs`
         'silent'   the X8 never answered in `forMs`
       The caller passes every packet from the X8 to packet(), and calls stop() to end the
       asking itself (Cancel, a disconnect), after which nothing more is sent or called. An
       answer with another request's number is ignored. `number`, `everyMs` and `forMs` are
       for tests. */
    function codeAsker(options) {
        const number = options.number === undefined ? codeAskNumber() : options.number;
        const everyMs = options.everyMs === undefined ? CODE_ASK_EVERY_MS : options.everyMs;
        const forMs = options.forMs === undefined ? CODE_ASK_FOR_MS : options.forMs;
        let timer = null;
        let limit = null;
        let running = false;
        let answered = false;
        const asker = { number: number, state: null };

        function ask() {
            Promise.resolve(options.send(askForCode(number))).catch(function () {});
        }

        function stop() {
            running = false;
            clearInterval(timer);
            clearTimeout(limit);
        }

        function end(outcome, detail) {
            stop();
            options.ended(outcome, detail);
        }

        asker.start = function () {
            if (running) return;
            running = true;
            timer = setInterval(ask, everyMs);
            limit = setTimeout(function () { end(answered ? 'timeout' : 'silent'); }, forMs);
            ask();
        };
        asker.stop = stop;
        asker.packet = function (parsed) {
            if (!running) return;
            if (parsed.type === 'refused' && parsed.classByte === CLASS.SETTING && parsed.number === BAT.CODE_ASK) {
                if (parsed.request[6] === number) end('refused', parsed.reason);
                return;
            }
            if (parsed.type !== 'bat-code' || parsed.number !== number) return;
            answered = true;
            if (parsed.state === CODE_ASK.OFF) {
                end('off');
            } else if (parsed.state === CODE_ASK.GIVEN) {
                /* Without six digits there is no code in the answer: the asking goes on. */
                if (parsed.code !== null) end('given', parsed.code);
            } else if (parsed.state !== asker.state) {
                asker.state = parsed.state;
                options.changed(parsed.state);
            }
        };
        return asker;
    }

    /* Whether an X8 can be set to `value` for the bat setting `number` now, for applying a
       saved set of settings. `offered` is the X8's 'bat-offered' packet and `build` its bat
       firmware's build. Not the Remote code switch, which only the X8 itself changes; not
       a switch that the X8 does not offer; not a choice of Listen to that the inputs in
       use do not give. Byte 12 of the settings is the PITCH factor from PITCH_FACTOR_BUILD
       and was the COMB tuning while the X8 had the Older COMB switch, so each of those two
       can be set only on a build that has it. */
    function batSettingSettable(number, value, offered, build) {
        const N = BAT_SETTING;
        if (!offered || number === N.REMOTE_CODE) return false;
        if (number < 32) return number < SWITCH_COUNT && (offered.switches >>> number & 1) === 1;
        if (number === N.LISTEN_TO) return offered.listen.indexOf(value) >= 0;
        if (number === N.COMB_TUNING) return build < PITCH_FACTOR_BUILD && (offered.switches >>> N.OLDER_COMB & 1) === 1;
        if (number === N.PITCH_FACTOR) return build >= PITCH_FACTOR_BUILD;
        return [N.LOWEST_BAT_CALL, N.AUTO_VOLUME, N.HET_TUNING, N.FD_DIVISION, N.TE_FACTOR].indexOf(number) >= 0;
    }

    /* Listen to as the X8 plays it. The values 3, 4 and 5 are both inputs, the first and the
       second. With one input on, the X8 still reports the choice it keeps for two inputs
       (say 3) and offers only the one input (4); a set to 4 then changes nothing. So a
       reported input choice that is not offered counts as the one input choice that is
       offered. Any other value is returned as it is. `offered` is the 'bat-offered' packet. */
    function listenInEffect(value, offered) {
        if (!offered || value < 3 || value > 5 || offered.listen.indexOf(value) >= 0) return value;
        const inputs = offered.listen.filter(function (choice) { return choice >= 3 && choice <= 5; });
        return inputs.length === 1 ? inputs[0] : value;
    }

    /* The numbers of the inputs (3 to 6) that this 'bat-status' says have been on their
       low-gain path since the status before it. An input counts only while it has two gain
       paths. Empty for no status and for a build before GAIN_PATH_BUILD. */
    function lowGainInputs(status) {
        if (!status || status.type !== 'bat-status' || status.build < GAIN_PATH_BUILD) return [];
        return [3, 4, 5, 6].filter(function (input, i) { return status.gainPaths[i] && status.lowGain[i]; });
    }

    /* Asks for every bat setting. The X8 answers with a 'bat-settings' packet and then a
       'bat-offered' packet, and with the same two after a set. */
    function batSettings() {
        return getSetting(BAT.SETTINGS);
    }

    /* One of BAT_SETTING with its new value. */
    function setBatSetting(number, value) {
        return packet(CLASS.SETTING, KIND.SET, u16(BAT.SETTINGS).concat([number, 0], u16(value)));
    }

    /* Asks how far the CPU test is. */
    function cpuTest() {
        return getSetting(BAT.CPU_TEST);
    }

    /* Starts the CPU test: with or without synthetic bat calls, and the second pass that
       records a take. The X8 answers with the state before the start. */
    function startCpuTest(calls, record) {
        return packet(CLASS.SETTING, KIND.SET, u16(BAT.CPU_TEST).concat([1, (calls ? 0 : 1) | (record ? 0 : 2)]));
    }

    function stopCpuTest() {
        return packet(CLASS.SETTING, KIND.SET, u16(BAT.CPU_TEST).concat([0, 0]));
    }

    /* Asks for bytes of the X8's memory: the CPU test's log, or any memory with the X8's remote
       code in use. `address` and `length` are multiples of 4, and `length` at most READ_BYTES. */
    function readMemory(address, length) {
        return packet(CLASS.SETTING, KIND.GET, u16(BAT.READ).concat(
            [(address >>> 24) & 0xff, (address >>> 16) & 0xff, (address >>> 8) & 0xff, address & 0xff], u16(length)));
    }

    /* A finger at x, y on the X8's screen, or lifted there. The X8 takes these two packets only
       with its remote code in use. */
    function touch(x, y, down) {
        return packet(CLASS.SETTING, KIND.SET, u16(BAT.TOUCH).concat([down ? 1 : 0, 0], u16(x), u16(y)));
    }

    /* Asks for the screen's pixels from the pixel `first` on, counted in rows from the top, in up
       to `packets` 'picture' packets (1 to 8). */
    function picture(first, packets) {
        return packet(CLASS.SETTING, KIND.GET, u16(BAT.PICTURE).concat(u16(first >>> 16), u16(first & 0xffff), u16(packets)));
    }

    /* Asks how many dB the X8's output is turned down: 0 to VOLUME_DOWN_MAX, and 0 for not
       turned down. It applies to everything the X8 plays (headphones, speaker and line out)
       in every app, after the X8's own volume control, and the X8 keeps it over power-off. */
    function batVolume() {
        return getSetting(BAT.VOLUME);
    }

    /* The highest value that bat firmware of this build takes in BAT.VOLUME: VOLUME_MUTED
       from MUTE_BUILD, and VOLUME_DOWN_MAX before it. */
    function volumeDownMost(build) {
        return build >= MUTE_BUILD ? VOLUME_MUTED : VOLUME_DOWN_MAX;
    }

    /* Turns the X8's output down by `decibels`. The X8 answers with the value now in use.
       `most` is the highest value to send, from volumeDownMost: VOLUME_DOWN_MAX if left out. */
    function setBatVolume(decibels, most) {
        const top = most === undefined ? VOLUME_DOWN_MAX : most;
        return packet(CLASS.SETTING, KIND.SET, u16(BAT.VOLUME).concat([Math.max(0, Math.min(top, Math.round(decibels)))]));
    }

    /* Turns the X8's backlight fully off, or on again. A touch or a button on the X8 also
       turns it on. The X8 answers with the same byte. */
    function setBacklight(on) {
        return packet(CLASS.SETTING, KIND.SET, u16(BAT.LIGHT).concat([on ? 1 : 0]));
    }

    /* Turns the X8 off, as holding its power switch does: a take in progress ends, and the
       X8 can then be turned on only at its switch. The X8 takes this only with its Remote
       code switch on and the connection unlocked with the code, as it takes a touch;
       otherwise it refuses the packet as unknown. It answers with a 'bat-power-off' packet. */
    function powerOff() {
        return packet(CLASS.SETTING, KIND.SET, u16(BAT.POWER_OFF).concat([1]));
    }

    /* Calls `action(value)` with the values given to the returned function: the first at
       once, and then at most one every `ms`. A value that had to wait is replaced by a newer
       one, so the last value given is always passed on. */
    function latestEvery(ms, action) {
        let waiting = false;
        let timer = null;
        let latest;
        function run() {
            timer = null;
            if (!waiting) return;
            waiting = false;
            timer = setTimeout(run, ms);
            action(latest);
        }
        return function (value) {
            latest = value;
            waiting = true;
            if (timer === null) run();
        };
    }

    /* The pixels of a 'picture' packet, as RGB565. A run's first byte has its length in the low
       5 bits (0: the length is in 2 bytes of its own) and, in the high 3 bits, its colour's place
       in the table of the latest 7 colours (7: a new colour in 2 bytes). */
    function unpackPixels(payload, count) {
        const pixels = new Uint16Array(count);
        const table = [];
        let at = 0;
        let filled = 0;
        while (at < payload.length && filled < count) {
            const head = payload[at++];
            const place = head >> 5;
            let colour;
            if (place === 7) {
                colour = payload[at] | payload[at + 1] << 8;
                at += 2;
            } else {
                colour = table.splice(place, 1)[0];
            }
            table.unshift(colour);
            table.length = Math.min(table.length, 7);
            let run = head & 31;
            if (run === 0) {
                run = payload[at] | payload[at + 1] << 8;
                at += 2;
            }
            pixels.fill(colour, filled, filled + run);
            filled += run;
        }
        return pixels;
    }

    /* Low byte first, as TASCAM's app reads it. */
    function utf16(bytes) {
        let text = '';
        for (let i = 0; i + 1 < bytes.length; i += 2) {
            const unit = bytes[i] | (bytes[i + 1] << 8);
            if (unit === 0) break;
            text += String.fromCharCode(unit);
        }
        return text;
    }

    function ascii(bytes) {
        const end = bytes.indexOf(0);
        return String.fromCharCode.apply(null, end < 0 ? bytes : bytes.slice(0, end));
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
            /* Six tracks' GAIN, or each one's maximum: 8 bytes, of which tracks 1 to 6 are used. */
            if (number === TRACK_GAINS || number === TRACK_GAIN_LIMITS) {
                return { type: number === TRACK_GAINS ? 'track-gains' : 'track-gain-limits', values: Array.from(bytes.slice(6, 12)) };
            }
            if (number === SETTING_DATE_TIME) {
                return { type: 'date-time', year: readU16(bytes, 6), month: bytes[8], day: bytes[9], hour: bytes[10], minute: bytes[11], second: bytes[12] };
            }
            if (number === BAT.STATUS) {
                return {
                    type: 'bat-status', build: readU16(bytes, 6), screenOpen: (bytes[8] & 1) === 1,
                    /* Locked: this X8 needs its code and this connection has not given it. */
                    locked: (bytes[8] & 2) !== 0, codeNeeded: (bytes[8] & 4) !== 0,
                    /* BAT PLAYBACK is open. Builds before B301 never say so. */
                    playbackOpen: (bytes[8] & 8) !== 0,
                    /* The backlight is fully off. Builds before B315 never say so. */
                    backlightOff: (bytes[8] & 0x10) !== 0,
                    /* A settings page is open in MANUAL under the bat screen, so the X8 mutes
                       its inputs (on most pages) and ignores REC. Builds before B318 never
                       say so. */
                    pageOpen: (bytes[8] & 0x20) !== 0,
                    /* Listening mode code, 0 for unknown. */
                    mode: bytes[9],
                    /* The latest command's result code (0 for none yet), a count that goes up
                       by 1 with each result and wraps at 256, and the listening mode that a
                       result 12 or 13 is about. */
                    result: bytes[10], resultCount: bytes[11], resultMode: bytes[12],
                    /* Inputs 3 to 6 each have two paths into the X8: high gain, and low gain
                       for loud sound. For inputs 3, 4, 5 and 6 in that order: whether the
                       input has been on its low-gain path since the last status reply, and
                       whether it has two paths now. All false before GAIN_PATH_BUILD. */
                    lowGain: [0, 1, 2, 3].map(function (bit) { return (bytes[13] >> bit & 1) === 1; }),
                    gainPaths: [4, 5, 6, 7].map(function (bit) { return (bytes[13] >> bit & 1) === 1; })
                };
            }
            /* Not accepted means BAT DETECTOR is not open on the X8. */
            if (number === BAT.COMMAND) return { type: 'bat-command', accepted: bytes[6] === 1 };
            if (number === BAT.LOCATION) return { type: 'bat-location' };
            /* One of UNLOCK. */
            if (number === BAT.UNLOCK) return { type: 'bat-unlock', result: bytes[6] };
            if (number === BAT.STREAM) return { type: 'bat-stream', detections: (bytes[6] & 1) !== 0, waterfall: (bytes[6] & 2) !== 0 };
            if (number === BAT.DETECTION) {
                return {
                    type: 'bat-detection',
                    /* The peak, and the range the call covered. */
                    peakHz: readU16(bytes, 6) * 100, lowKhz: bytes[8], highKhz: bytes[9],
                    /* How far the peak rose above the floor. */
                    decibels: bytes[10],
                    /* One of BAT_KIND. */
                    kind: bytes[11],
                    /* The length in samples divided by 16. The packet does not say the
                       sample rate, so milliseconds assume 192 kHz, the rate the bat
                       firmware is used at: 12 of these for each millisecond. */
                    lengthMs: readU16(bytes, 12) / 12
                };
            }
            if (number === BAT.SETTINGS) {
                /* Every setting's value, by the numbers of BAT_SETTING. */
                const switches = bytes[6] << 16 | bytes[7] << 8 | bytes[8];
                const values = {};
                for (let i = 0; i < SWITCH_COUNT; i += 1) values[i] = switches >>> i & 1;
                values[BAT_SETTING.LOWEST_BAT_CALL] = bytes[9] & 7;
                values[BAT_SETTING.AUTO_VOLUME] = bytes[9] >> 3 & 3;
                values[BAT_SETTING.LISTEN_TO] = bytes[9] >> 5;
                values[BAT_SETTING.HET_TUNING] = readU16(bytes, 10);
                values[BAT_SETTING.COMB_TUNING] = bytes[12];
                values[BAT_SETTING.FD_DIVISION] = bytes[13] & 0x0f;
                values[BAT_SETTING.TE_FACTOR] = bytes[13] >> 4;
                values[BAT_SETTING.PITCH_FACTOR] = Math.min(bytes[12], PITCH_FACTORS.length - 1);
                return { type: 'bat-settings', values: values };
            }
            if (number === BAT.OFFERED) {
                return {
                    type: 'bat-offered',
                    /* Bit n: the X8 offers switch n. */
                    switches: bytes[6] << 16 | bytes[7] << 8 | bytes[8],
                    /* The values of LISTEN_TO that can be chosen now. */
                    listen: [0, 1, 2, 3, 4, 5].filter(function (choice) { return bytes[9] >> choice & 1; }),
                    testing: (bytes[9] & 0x80) !== 0,
                    /* The names of the inputs that are on: at most two. */
                    inputs: [bytes.slice(10, 12), bytes.slice(12, 14)].map(ascii).filter(Boolean)
                };
            }
            /* How many dB the X8's output is turned down. */
            if (number === BAT.VOLUME) return { type: 'bat-volume', down: bytes[6] };
            if (number === BAT.LIGHT) return { type: 'bat-light', on: bytes[6] === 1 };
            /* Accepted: the X8 was told to power off, and the connection ends within a few
               seconds. Not accepted: the X8 is busy (it is carrying out a phone command or
               a clock set, or a take is starting or ending), so the page can ask again. */
            if (number === BAT.POWER_OFF) return { type: 'bat-power-off', accepted: bytes[6] === 1 };
            if (number === BAT.CODE_ASK) {
                /* One of CODE_ASK, the request's number, and the Remote code's 6 digits when
                   the state is GIVEN and all six bytes are digits. */
                const digits = ascii(bytes.slice(8, 14));
                return { type: 'bat-code', state: bytes[6], number: bytes[7], code: bytes[6] === CODE_ASK.GIVEN && /^\d{6}$/.test(digits) ? digits : null };
            }
            if (number === BAT.CPU_TEST) {
                return {
                    type: 'cpu-test', running: (bytes[6] & 1) !== 0, detectorOpen: (bytes[6] & 2) !== 0,
                    done: bytes[7], rows: bytes[8],
                    /* A count of logs since power-on, which wraps at 256, and where the latest
                       one is, in bytes after CPU_LOG. */
                    logs: bytes[9], logStart: readU16(bytes, 10), logLength: readU16(bytes, 12)
                };
            }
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
                /* Both in seconds, as TASCAM's app reads them: the counter on the home
                   screen, and the file's length. The app does not read byte 5; in the
                   firmware it is the sample rate's index. */
                return { type: 'counter', rateIndex: bytes[5], counter: readU32(bytes, 6), fileLength: readU32(bytes, 10) };
            }
            if (command === STATUS.REMAINING) return { type: 'remaining', seconds: readU32(bytes, 5) };
            if (command === STATUS.FLAGS && bytes[5] === FLAG.BATTERY) {
                /* 0 to 8 is the battery in eighths of full, 9 is USB power, and for 10 or
                   more TASCAM's app shows nothing. */
                return { type: 'battery', level: bytes[7] };
            }
            if (command === STATUS.FLAGS) return { type: 'flag', flag: bytes[5], values: [bytes[6], bytes[7]] };
        }
        if (classByte === CLASS.FILE) {
            /* A long list comes in several packets: offset 5 is 0 in the first. */
            if (command === FILE.LIST) {
                return { type: 'file-list', first: bytes[5] === 0, entries: fileEntries(bytes.slice(PACKET_LENGTH, PACKET_LENGTH + readU16(bytes, 12))) };
            }
            /* The current folder and the ones above it, from the top one: ['SOUND', '261207'].
               The X8 sends zeros for the first two letters of SOUND, or of MTR, which is the top
               folder with the recorder in multitrack mode. */
            if (command === FILE.PATH) {
                const folders = utf16(bytes.slice(PACKET_LENGTH + 4, PACKET_LENGTH + readU16(bytes, 12))).split('\\');
                folders[0] = folders[0] === 'R' ? 'MTR' : 'SOUND';
                return { type: 'file-path', folders: folders };
            }
            /* The current file's number, or null when there is none. */
            if (command === FILE.INDEX) return { type: 'file-index', number: readU16(bytes, 6) === 0xffff ? null : readU16(bytes, 6) };
            if (command === FILE.SELECT) return { type: 'file-selected', number: readU16(bytes, 6) };
            return { type: 'file-reply', command: command };
        }
        if (classByte === CLASS.PAYLOAD) {
            const payload = bytes.slice(PACKET_LENGTH, PACKET_LENGTH + readU16(bytes, 12));
            if (command === PAYLOAD.METERS) {
                /* As TASCAM's app reads them. Each level is 0 to 99 in the low 7 bits. The
                   payload's first six are inputs 1 to 6, with overload in bit 7, and the
                   next six are tracks 1 to 6. Offsets 6 and 7 are the stereo output, left
                   and right. The payload's other 12 bytes pick the app's dB labels. */
                const low = function (level) { return level & 0x7f; };
                return {
                    type: 'meters',
                    inputs: Array.from(payload.slice(0, 6), low),
                    overload: Array.from(payload.slice(0, 6), function (level) { return (level & 0x80) !== 0; }),
                    tracks: Array.from(payload.slice(6, 12), low),
                    output: [low(bytes[6]), low(bytes[7])]
                };
            }
            if (command === PAYLOAD.FILE_NAME) return { type: 'file-name', name: utf16(payload) };
            /* A pop-up on the X8's screen: `text` is the X8's own, such as "ERROR 33". An error
               or a question is sent again with an empty text when it closes; a caution is not. */
            if (command === PAYLOAD.CAUTION || command === PAYLOAD.ERROR || command === PAYLOAD.CONFIRM) {
                return { type: 'popup', command: command, text: ascii(payload).trim() };
            }
            if (command === WATERFALL) {
                /* The bat firmware's waterfall. The header says how the columns are laid
                   out, so nothing here is fixed: each column runs from the top row, at
                   `topHz`, down to 0 Hz, with levels 0 (the background) to 254. `lastColumn`
                   counts columns and wraps at 65536; a jump means columns were lost. */
                const rows = bytes[8];
                const count = rows > 0 ? Math.min(bytes[5], Math.floor(payload.length / rows)) : 0;
                const columns = [];
                for (let i = 0; i < count; i += 1) columns.push(payload.slice(i * rows, (i + 1) * rows));
                return { type: 'waterfall', lastColumn: readU16(bytes, 6), rows: rows, columnMs: bytes[9], topHz: readU16(bytes, 10) * 100, columns: columns };
            }
            /* No bytes: the X8 does not let this connection read there. */
            if (command === MEMORY) return { type: 'memory', address: readU32(bytes, 6), bytes: payload };
            /* `more`: another packet of the same answer follows. */
            if (command === SCREEN_PICTURE) return { type: 'picture', first: readU32(bytes, 6), pixels: unpackPixels(payload, readU16(bytes, 10)), more: bytes[5] === 1 };
            return { type: 'payload', command: command, payload: payload };
        }
        return { type: 'other', bytes: bytes };
    }

    /* The serial port service's flow control, with the numbers TASCAM's app uses. */
    const FIRST_GRANT = 0xfe;
    const LATER_GRANT = 0x7f;
    /* How long a packet waits for a credit from the X8 before its send fails. */
    const CREDIT_WAIT_MS = 5000;
    /* Chrome on Linux sometimes refuses a write with "GATT operation already in progress"
       although this page has no other write under way. Such a write was not sent, and the
       same write works a moment later. */
    const BUSY_RETRY_MS = 60;
    const BUSY_TRIES = 12;

    async function writeWhenFree(write) {
        for (let tries = 1; ; tries += 1) {
            try {
                return await write();
            } catch (error) {
                if (tries >= BUSY_TRIES || !/already in progress/i.test(String(error && error.message))) throw error;
            }
            await new Promise(function (resolve) { setTimeout(resolve, BUSY_RETRY_MS); });
        }
    }

    /* The part of a connection that is not Web Bluetooth: framing, flow control, one write
       at a time and parsing. The fake X8 (x8_bt_fake.js) uses it too, so the page's tests go
       through the same framing and the same credits.

       `io.writeFifo(bytes)` and `io.writeCredits(bytes)` write to the two characteristics
       and return promises. The caller passes each FIFO notification to receive() and each
       Credits notification to credits(), and calls open() once notifications are on.

       Flow control, as TASCAM's app does it:
       - open() grants the X8 0xFE credits. Each FIFO notification uses one. When 0x7F or
         fewer are left, 0x7F more are granted.
       - Nothing is sent until the X8's adapter grants credits. Each FIFO write uses one,
         however many packets it holds. With none left the app drops the packet; here it
         waits for a credit, and its send fails after CREDIT_WAIT_MS.
       `options.credits: false` leaves all of that out, for an adapter that turns out not to
       use it.

       The X8's keep-alive question is parsed and not answered: the app never answers it.

       Returns { open(), send(packets), receive(chunk), credits(chunk), close() }. */
    function link(io, handlers, options) {
        const useCredits = !(options && options.credits === false);
        const reader = new FrameReader();
        let queue = Promise.resolve();
        let txCredits = 0;
        let rxCredits = 0;
        const waiting = [];

        /* Web Bluetooth refuses a write while another is under way. A failed write is
           reported to its own caller and does not stop later ones. */
        function queued(action) {
            const done = queue.then(function () { return writeWhenFree(action); });
            queue = done.catch(function () {});
            return done;
        }

        /* Ends when this send has a credit, in the order the sends were made. */
        function takeCredit() {
            if (!useCredits) return Promise.resolve();
            if (txCredits > 0 && waiting.length === 0) {
                txCredits -= 1;
                return Promise.resolve();
            }
            return new Promise(function (resolve, reject) {
                const wait = { resolve: resolve, reject: reject };
                wait.timer = setTimeout(function () {
                    waiting.splice(waiting.indexOf(wait), 1);
                    reject(new Error('No credits from the X8.'));
                }, CREDIT_WAIT_MS);
                waiting.push(wait);
            });
        }

        function credits(chunk) {
            if (chunk.length === 0) return;
            txCredits += chunk[0];
            while (txCredits > 0 && waiting.length > 0) {
                const wait = waiting.shift();
                clearTimeout(wait.timer);
                txCredits -= 1;
                wait.resolve();
            }
        }

        /* One packet, or a list of packets that go in one write and use one credit. */
        function send(packets) {
            const list = packets.length > 0 && typeof packets[0] === 'number' ? [packets] : Array.from(packets);
            if (list.some(forbidden)) return Promise.reject(new Error('Upload and firmware update packets are never sent.'));
            const frames = list.map(frame);
            const bytes = new Uint8Array(frames.reduce(function (total, part) { return total + part.length; }, 0));
            let at = 0;
            frames.forEach(function (part) {
                bytes.set(part, at);
                at += part.length;
            });
            return takeCredit().then(function () {
                return queued(function () { return io.writeFifo(bytes); });
            });
        }

        function receive(chunk) {
            if (useCredits) {
                rxCredits -= 1;
                if (rxCredits <= LATER_GRANT) {
                    rxCredits += LATER_GRANT;
                    queued(function () { return io.writeCredits(Uint8Array.of(LATER_GRANT)); }).catch(function () {});
                }
            }
            reader.push(chunk).forEach(function (bytes) {
                const parsed = parse(bytes);
                if (parsed && handlers.packet) handlers.packet(parsed, bytes);
            });
        }

        function open() {
            if (!useCredits) return Promise.resolve();
            rxCredits = FIRST_GRANT;
            return queued(function () { return io.writeCredits(Uint8Array.of(FIRST_GRANT)); });
        }

        /* Sends that are waiting for a credit fail now, not after their wait. */
        function close() {
            waiting.splice(0).forEach(function (wait) {
                clearTimeout(wait.timer);
                wait.reject(new Error('The connection to the X8 ended.'));
            });
        }

        return { open: open, send: send, receive: receive, credits: credits, close: close };
    }

    /* An X8 took 5.0 s to connect to Chrome on Linux (2026-12-07), so the limit is well over that. */
    const KNOWN_CONNECT_WAIT_MS = 15000;
    /* All the tries together, and the waits between them. */
    const KNOWN_TRIES_MS = 40000;
    /* Short enough that the chooser can still open after it: Chrome lets a press open one for about 5 s. */
    const ADVERTISEMENT_WAIT_MS = 3000;
    const KNOWN_TRIES = 4;
    /* No new try starts with less than this left of KNOWN_TRIES_MS. */
    const KNOWN_LAST_TRY_MS = 3000;

    function within(ms, promise) {
        return Promise.race([promise, new Promise(function (resolve, reject) {
            setTimeout(function () { const error = new Error('Timed out.'); error.timedOut = true; reject(error); }, ms);
        })]);
    }

    /* Ends when the browser has received an advertisement from `device`. */
    function seen(device) {
        const stop = new AbortController();
        const heard = new Promise(function (resolve) {
            device.addEventListener('advertisementreceived', resolve, { once: true });
        });
        return within(ADVERTISEMENT_WAIT_MS, device.watchAdvertisements({ signal: stop.signal }).then(function () { return heard; }))
            .finally(function () { stop.abort(); });
    }

    /* How a failed gatt.connect() is tried again. Timed from Chrome on Linux with an X8 in
       range (2026-12-09, 14 connects):
       - "Connection attempt failed" came after 1.6 to 7 s, and the next try, made at once,
         connected in under 1 ms every time. So such a failure is tried again without a wait.
       - "Bluetooth Device is no longer in range" came in under 3 ms, six times in a row: the
         computer's Bluetooth had dropped the X8 from its list, and only a scan brings it
         back. Trying again at once does nothing. */
    const QUICK_FAILURE_MS = 250;
    const CHOSEN_TRIES = 3;

    /* gatt.connect() on a device the chooser has just given, up to CHOSEN_TRIES times. A
       first try that fails is common on Android too, and without this the user had to press
       Connect and pick the X8 again. */
    async function connectChosen(device) {
        for (let attempt = 1; ; attempt += 1) {
            try {
                return await within(KNOWN_CONNECT_WAIT_MS, device.gatt.connect());
            } catch (error) {
                if (error.timedOut) device.gatt.disconnect();
                if (attempt >= CHOSEN_TRIES) throw error;
            }
        }
    }

    /* Connects to the device that this browser was given on an earlier visit, with no
       chooser. Returns { device, server }, or null when the browser cannot list its devices
       (navigator.bluetooth.getDevices), no longer has this one, or cannot reach it.
       A try that fails after a while is made again at once, up to KNOWN_TRIES in
       KNOWN_TRIES_MS. A try that fails at once means the browser's Bluetooth does not list
       the device: the page then watches for an advertisement for a few seconds, which can
       start a scan, and tries once more. If that fails at once too, this returns null
       straight away, while the press that started it still lets the chooser open: the
       chooser scans, and picking the X8 there connects. */
    async function connectKnown(deviceId) {
        const bluetooth = root.navigator.bluetooth;
        if (!deviceId || !bluetooth.getDevices) return null;
        let device = null;
        const until = Date.now() + KNOWN_TRIES_MS;
        try {
            const devices = await bluetooth.getDevices();
            device = devices.find(function (known) { return known.id === deviceId; });
            if (!device) return null;
            let quickFailures = 0;
            for (let attempt = 1; ; attempt += 1) {
                const started = Date.now();
                try {
                    const wait = Math.min(KNOWN_CONNECT_WAIT_MS, until - Date.now());
                    return { device: device, server: await within(wait, device.gatt.connect()) };
                } catch (error) {
                    /* The browser may still be connecting, so that is stopped. */
                    if (error.timedOut) device.gatt.disconnect();
                    if (attempt >= KNOWN_TRIES || until - Date.now() < KNOWN_LAST_TRY_MS) return null;
                }
                if (Date.now() - started < QUICK_FAILURE_MS) {
                    quickFailures += 1;
                    if (quickFailures >= 2) return null;
                    if (device.watchAdvertisements) await seen(device).catch(function () {});
                }
            }
        } catch (error) {
            return null;
        }
    }

    /* Connects to an X8 with Web Bluetooth. Must be called from a tap or click.
       `handlers.packet(parsed, bytes)` gets each packet from the X8, and
       `handlers.disconnected()` is called when the link drops, also after disconnect().
       `options.deviceId` is the id of a device connected on an earlier visit: it is tried
       first, and the browser's chooser opens only when that fails. The chooser needs a
       recent tap, so after a long failed try it can be refused; the caller then asks again
       without the id.
       `options.knownOnly` fails in place of opening the chooser, for a call that no tap started.
       `options.credits: false` leaves out the flow control (see link).
       Returns { send(packets), disconnect(), name, id, chosen }: `id` is the device's id
       for a later visit, and `chosen` is true when the chooser was used.
       Callers use X8Bluetooth.connect, so a test can put another function there. */
    async function connect(handlers, options) {
        await closing;
        const known = await connectKnown(options && options.deviceId);
        if (!known && options && options.knownOnly) throw Object.assign(new Error('The X8 did not answer'), { name: 'NetworkError' });
        /* TASCAM's app picks the device by these two exact names and does not look at the
           advertised services. The service filter is for an adapter with another name. */
        const device = known ? known.device : await root.navigator.bluetooth.requestDevice({
            filters: [{ name: 'Portacapture X8' }, { name: 'Portacapture X6' }, { services: [SERVICE] }],
            optionalServices: [SERVICE]
        });
        const server = known ? known.server : await connectChosen(device);
        let opened = await attach(device, server, handlers, options);
        if (!await opened.heard(FIRST_NOTIFICATION_MS)) {
            await opened.end(true);
            await new Promise(function (resolve) { setTimeout(resolve, SILENT_RETRY_GAP_MS); });
            opened = await attach(device, await connectChosen(device), handlers, options);
        }
        const current = opened;
        return {
            send: current.send,
            disconnect: function () {
                closing = current.end(false).catch(function () {});
                return closing;
            },
            name: device.name || '', id: device.id || '', chosen: !known
        };
    }

    /* Chrome on Linux sometimes gives a new connection no notifications, while the computer's
       Bluetooth receives them from the X8 (2026-12-09, on the second connection of a page
       load). The page then holds no credits and nothing it sends goes out. Turning the
       notifications off and on again brought back FIFO's and not the credits already lost,
       so a silent connection is closed and made once more.
       An X8 sends its status twice a second without being asked, and its adapter answers
       the first grant with credits, so a working connection is heard well inside this. */
    const FIRST_NOTIFICATION_MS = 2500;
    const SILENT_RETRY_GAP_MS = 1000;
    const STOP_NOTIFICATIONS_WAIT_MS = 1000;
    /* The end of the last connection: the next connect waits for it, so that the
       disconnect it ends with cannot close the new connection. */
    let closing = Promise.resolve();

    /* Turns on the notifications of a connected X8 and opens the flow control.
       Returns { send(packets), heard(ms), end(quiet) }. heard resolves true at the first
       notification, or false after `ms`. end turns the notifications off and disconnects;
       `quiet` leaves out handlers.disconnected, for a connection the caller replaces. */
    async function attach(device, server, handlers, options) {
        const useCredits = !(options && options.credits === false);
        const service = await server.getPrimaryService(SERVICE);
        const fifo = await service.getCharacteristic(FIFO);
        const credits = useCredits ? await service.getCharacteristic(CREDITS) : null;
        const chunk = function (event) {
            const value = event.target.value;
            return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        };
        /* Every write is a write with response, as TASCAM's app does. The 13 start-up
           packets are one write of 221 bytes, which a write with response can carry
           whatever the connection's packet size. */
        const x8 = link({
            writeFifo: function (bytes) { return fifo.writeValueWithResponse(bytes); },
            writeCredits: function (bytes) { return credits.writeValueWithResponse(bytes); }
        }, handlers, options);

        let any = false;
        let quiet = false;
        let firstHeard = function () {};
        const first = new Promise(function (resolve) { firstHeard = resolve; });
        const onFifo = function (event) { any = true; firstHeard(); x8.receive(chunk(event)); };
        const onCredits = function (event) { any = true; firstHeard(); x8.credits(chunk(event)); };
        const onDisconnected = function () {
            device.removeEventListener('gattserverdisconnected', onDisconnected);
            x8.close();
            if (!quiet && handlers.disconnected) handlers.disconnected();
        };
        fifo.addEventListener('characteristicvaluechanged', onFifo);
        device.addEventListener('gattserverdisconnected', onDisconnected);

        /* The app's order: Credits notifications, FIFO notifications, then the first grant. */
        if (credits) {
            credits.addEventListener('characteristicvaluechanged', onCredits);
            await credits.startNotifications();
        }
        await fifo.startNotifications();
        await x8.open();

        /* Chrome on Linux can keep the notifications of a connection that has ended, and
           give the next connection none. Turning them off before the disconnect is meant
           to prevent that; whether it does has not been tried on an X8. */
        async function end(quietly) {
            quiet = Boolean(quietly);
            const stop = function (characteristic) {
                if (!characteristic || !characteristic.stopNotifications) return Promise.resolve();
                return within(STOP_NOTIFICATIONS_WAIT_MS, characteristic.stopNotifications()).catch(function () {});
            };
            await stop(fifo);
            await stop(credits);
            if (quiet) {
                fifo.removeEventListener('characteristicvaluechanged', onFifo);
                if (credits) credits.removeEventListener('characteristicvaluechanged', onCredits);
            }
            device.gatt.disconnect();
        }

        return {
            send: x8.send,
            heard: function (ms) {
                if (any) return Promise.resolve(true);
                return Promise.race([first.then(function () { return true; }),
                    new Promise(function (resolve) { setTimeout(function () { resolve(false); }, ms); })]);
            },
            end: end
        };
    }

    root.X8Bluetooth = {
        SERVICE: SERVICE, FIFO: FIFO, CREDITS: CREDITS,
        CLASS: CLASS, KIND: KIND, BUTTON: BUTTON, STATUS: STATUS, PAYLOAD: PAYLOAD, OUTPUT: OUTPUT, FLAG: FLAG,
        FIRST_GRANT: FIRST_GRANT, LATER_GRANT: LATER_GRANT, startUpRequests: startUpRequests,
        FILE: FILE, FOLDER: FOLDER, reloadFiles: reloadFiles, openFolder: openFolder, folderUp: folderUp,
        selectFile: selectFile, deleteFile: deleteFile, fileEntries: fileEntries, forbidden: forbidden, packet: packet,
        SETTINGS: SETTINGS, changeSetting: changeSetting, readSetting: readSetting,
        SETTING_DATE_TIME: SETTING_DATE_TIME, setDateTime: setDateTime,
        TRACK_GAINS: TRACK_GAINS, TRACK_GAIN_LIMITS: TRACK_GAIN_LIMITS, setTrackGains: setTrackGains,
        BAT_KIND: BAT_KIND, WATERFALL: WATERFALL, batStream: batStream,
        SETTINGS_BUILD: SETTINGS_BUILD, BAT_SETTING: BAT_SETTING, LOWEST_BAT_CALLS: LOWEST_BAT_CALLS, FD_DIVISIONS: FD_DIVISIONS, TE_FACTORS: TE_FACTORS,
        PITCH_FACTOR_BUILD: PITCH_FACTOR_BUILD, PITCH_FACTORS: PITCH_FACTORS, batSettingSettable: batSettingSettable, listenInEffect: listenInEffect,
        batSettings: batSettings, setBatSetting: setBatSetting, cpuTest: cpuTest, startCpuTest: startCpuTest, stopCpuTest: stopCpuTest,
        PICTURE_BUILD: PICTURE_BUILD, UART_FIX_BUILD: UART_FIX_BUILD, DELETE_CODE_BUILD: DELETE_CODE_BUILD,
        POWER_OFF_BUILD: POWER_OFF_BUILD, powerOff: powerOff,
        GAIN_PATH_BUILD: GAIN_PATH_BUILD, lowGainInputs: lowGainInputs,
        CODE_ASK_BUILD: CODE_ASK_BUILD, CODE_ASK: CODE_ASK, CODE_ASK_EVERY_MS: CODE_ASK_EVERY_MS, CODE_ASK_FOR_MS: CODE_ASK_FOR_MS,
        askForCode: askForCode, codeAskNumber: codeAskNumber, codeAskOffered: codeAskOffered, codeAsker: codeAsker,
        MUTE_BUILD: MUTE_BUILD, VOLUME_MUTED: VOLUME_MUTED, volumeDownMost: volumeDownMost,
        floatFile: floatFile, AUTO_REC_DB: AUTO_REC_DB, METER_DB: METER_DB, meterLevelAt: meterLevelAt,
        PHONE_VOLUME_BUILD: PHONE_VOLUME_BUILD, VOLUME_DOWN_MAX: VOLUME_DOWN_MAX, batVolume: batVolume, setBatVolume: setBatVolume, setBacklight: setBacklight, latestEvery: latestEvery,
        UART_FIX_COUNT: UART_FIX_COUNT, SCREEN: SCREEN, SCREEN_PICTURE: SCREEN_PICTURE, touch: touch, picture: picture,
        CPU_LOG: CPU_LOG, READ_BYTES: READ_BYTES, MEMORY: MEMORY, readMemory: readMemory,
        BAT: BAT, SCREEN_BUILD: SCREEN_BUILD, batScreen: batScreen, openLauncher: openLauncher, SETTING_APP: SETTING_APP, BAT_COMMAND: BAT_COMMAND, UNLOCK: UNLOCK, batUnlock: batUnlock, PACKET_LENGTH: PACKET_LENGTH,
        chimeLocation: chimeLocation, batLocation: batLocation, batCommand: batCommand, batStatus: batStatus,
        link: link,
        cobsEncode: cobsEncode, cobsDecode: cobsDecode, frame: frame, FrameReader: FrameReader,
        pressButton: pressButton, getStatus: getStatus, setSetting: setSetting, getSetting: getSetting,
        getFileName: getFileName, parse: parse, connect: connect,
        supported: function () { return Boolean(root.navigator && root.navigator.bluetooth); },
        /* Whether the browser has a Bluetooth adapter to use. True when it does not say. */
        available: async function () {
            const bluetooth = root.navigator && root.navigator.bluetooth;
            if (!bluetooth || !bluetooth.getAvailability) return true;
            return bluetooth.getAvailability().catch(function () { return true; });
        }
    };
}(typeof window === 'undefined' ? globalThis : window));
