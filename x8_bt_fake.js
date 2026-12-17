'use strict';

/* A fake X8 for trying the X8 Bluetooth tab in a browser with no AK-BT1. The page loads
   this file only when its address has ?fake-x8, so the published page never runs it.

     ?fake-x8              an X8 with bat firmware B315 (&fake-x8-build=305 for an earlier build,
                           &fake-x8-build=316 for one whose volume can be muted,
                           &fake-x8-build=317 for one that reports low gain, and that
                           powers off when asked with ?fake-x8=locked)
                           &fake-x8-page=open for one with a settings page open in MANUAL,
                           which ignores REC and HOME, and which says so with
                           &fake-x8-build=318 (FakeX8.pageOpen switches it). Opening
                           another app closes the page
     ?fake-x8=stock        refuses the bat packets as 'unknown', as stock firmware would
     ?fake-x8=silent       never answers the bat packets
     ?fake-x8=locked       the Remote code switch is on, with the code 493817: each
                           connection is locked until the page sends that code. Asked
                           for its code (B315), the fake answers 3 times that no bat
                           screen is open, 3 times that another bat screen is open, and
                           3 times that the button is shown, and then gives the code.
                           &fake-x8-phone-screen=none, other or phone keeps it at one
                           of the three; FakeX8.give() then presses the button.
     ?fake-x8=unsupported  as a browser with no Web Bluetooth

   It puts a fake navigator.bluetooth in place, so the page's own X8Bluetooth.connect runs
   against it: the chooser, the devices the browser remembers (getDevices), advertisements,
   the two characteristics and their notifications. Packets cross in both directions as the
   same frames a real link carries, with the serial port service's credits: the fake's
   adapter hands out a few credits at a time and counts the ones the page grants it.
   FakeX8.creditErrors counts writes and notifications that had no credit; it must stay 0.
   There are two fake X8s, both named Portacapture X8 as real ones are. How the fake reacts
   to buttons is made up for the test; only the packet layouts follow the X8.
   window.FakeX8 has switches for the browser console, listed at the end of this file. */
(function () {
    const B = window.X8Bluetooth;
    const kind = new URLSearchParams(location.search).get('fake-x8') || 'bat';
    const build = Number(new URLSearchParams(location.search).get('fake-x8-build')) || 315;
    /* B312 took out the Older COMB switch, and its COMB tuning reads as 0 from then on. */
    const OLDER_COMB_GONE_BUILD = 312;
    /* From this build, the status says that a settings page is open in MANUAL. */
    const PAGE_OPEN_BUILD = 318;
    /* How long BAT DETECTOR takes to close after the app changes. */
    const SCREEN_CLOSE_MS = 300;
    const phoneScreen = new URLSearchParams(location.search).get('fake-x8-phone-screen');
    const pageOpen = new URLSearchParams(location.search).get('fake-x8-page') === 'open';

    const fake = {
        firmware: kind === 'stock' || kind === 'silent' ? kind : 'bat',
        build: build,
        /* How many dB the output is turned down, every value the page set, and whether the
           backlight is fully off. */
        volumeDown: 6,
        volumeSets: [],
        lightOff: false,
        /* Touches from the page, as [x, y, down], and how many packets of pictures to lose. */
        touches: [],
        dropPictures: 0,
        screenOpen: true,
        /* A settings page is open in MANUAL. A real X8 ignores REC then; whether it ignores
           HOME is not known, and the fake ignores both. */
        pageOpen: pageOpen,
        /* Each app that the page opened, by its number in message 0x0D04. `appStays`: the
           X8 ignores a change of app. `staysClosed`: BAT DETECTOR does not open with MANUAL. */
        appsOpened: [],
        appStays: false,
        staysClosed: false,
        mode: 1,
        /* The result code for the next bat command, in place of the fake's own choice. */
        nextResult: null,
        /* False: accept a command and then never give its result. */
        givesResults: true,
        resultDelayMs: 700,
        /* 'NotFoundError' is what a browser gives when the chooser is closed. 'NetworkError'
           makes the connection itself fail. */
        connectError: null,
        /* Which of the two fake X8s the chooser gives: 0 or 1. */
        chooserPick: 0,
        /* False: a browser without navigator.bluetooth.getDevices. */
        hasGetDevices: true,
        /* True: a remembered device connects only after an advertisement from it. */
        needsAdvertisement: false,
        /* True: remembered devices neither connect nor advertise. */
        outOfRange: false,
        /* False: the browser has no Bluetooth adapter. */
        hasAdapter: true,
        /* How many of the next connections give the page no notifications, as Chrome on
           Linux sometimes does after a reconnect. */
        silentConnections: 0,
        /* What the page asked of the browser, in order: 'chooser', 'getDevices',
           'watchAdvertisements', 'connect fake-x8-a'. */
        log: [],
        /* Writes without response: there must be none. */
        writesWithoutResponse: 0,
        /* The Remote code as 6 digits while the Remote code switch is on, or null. */
        code: kind === 'locked' ? '493817' : null,
        /* What the X8's screen shows when the page asks for the code: 'none' for no bat
           screen, 'other' for a bat screen that is not SETTINGS, Phone tab, 'phone' for
           that tab, or 'auto' for each in turn and then a press of the button. */
        phoneScreen: ['none', 'other', 'phone'].indexOf(phoneScreen) >= 0 ? phoneScreen : 'auto',
        /* The number of each request for the code, and how often the code was given. */
        codeAsks: [],
        codesGiven: 0,
        /* Packets dropped because the connection was locked. */
        dropped: 0,
        /* False: bat firmware that has the commands but not detections and the waterfall. */
        hasStream: true,
        /* BAT DETECTOR's settings, by B.BAT_SETTING, and the switches and choices of Listen to
           that the fake offers. `dropBatSets` leaves settings messages without an answer. */
        batSettings: {
            0: 1, 1: 1, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0, 10: 0, 11: 1, 12: 0, 13: 0, 14: 1, 15: 1, 16: 0, 17: 0,
            18: kind === 'locked' ? 1 : 0, 19: 0, 32: 2, 33: 1, 34: 3, 35: 450, 36: build >= OLDER_COMB_GONE_BUILD ? 0 : 20, 37: 2, 38: 2, 39: 2
        },
        /* The Mono switch came with B315. Older COMB (switch 8) went with B312, as on a real X8. */
        batOffered: (build >= B.PHONE_VOLUME_BUILD ? 0x1fffff : 0x7ffff) & ~(build >= OLDER_COMB_GONE_BUILD ? 1 << B.BAT_SETTING.OLDER_COMB : 0),
        batListen: 0x3f,
        batInputs: ['3', '4'],
        dropBatSets: false,
        /* The CPU test: rows take `testRowMs` in place of the X8's 8 s. */
        testRowMs: 400,
        test: { running: false, done: 0, rows: 0, logs: 0, length: 0 },
        /* Every memory read: [address, length]. `refuseReads` answers them without bytes. */
        reads: [],
        refuseReads: false,
        /* What a read of the UART fix's count gives, on a fake whose build has the fix. */
        uartFixCount: 0,
        /* Reads to leave without an answer, as the X8 does while a take's files close. */
        dropReads: 0,
        /* How long after a test its log is there. */
        logDelayMs: 0,
        /* What the page asked the X8 to send, each time: 1 detections, 2 the waterfall. */
        streamAsked: [],
        /* The gain paths of inputs 3 to 6, which the status of B317 and later reports.
           Bits 0 to 3 of each are inputs 3, 4, 5 and 6. `gainPaths`: the input has two
           paths. `lowGain`: the input is on its low-gain path, and every status reply says
           so until a test clears the bit. FakeX8.lowGain = 1 puts input 3 on low gain. */
        gainPaths: 0x3,
        lowGain: 0,
        /* Power off (B317, with the Remote code switch on). The fake answers that it was told
           to power off, drops the link `powerOffMs` later, and is then off: `poweredOff` is
           true, and nothing connects to it until a test sets that to false.
           `powerOffBusy`: how many of the next requests get the answer 0, for busy.
           `powerOffStays`: true for an X8 that says it was told to power off and stays on.
           `powerOffAsks` counts the requests the fake answered. */
        poweredOff: false,
        powerOffMs: 1500,
        powerOffBusy: 0,
        powerOffStays: false,
        powerOffAsks: 0,
        /* True: the waterfall's columns are all at level 0, as with no sound at all. */
        quietWaterfall: false,
        /* Columns of the waterfall to lose, once. */
        dropColumns: 0,
        /* The file made current from the browser, and the names of deleted files. */
        selectedFile: null,
        deleted: [],
        /* The time in the last accepted unlock. A later unlock needs a later time. */
        lastUnlockTime: 0,
        /* TASCAM's own settings, as the X8 holds them: they stay over connections. `gains`
           and `limits` are tracks 1 to 6 in steps of 0.5 dB. */
        settings: {
            app: 2, sample: 1, fileFormat: 0, bitDepth: 1, bitRate: 3, recPause: 0, speaker: 0,
            lowCut: [0, 2, 0, 0, 0, 0], gainRange: [0, 0, 1, 1, 0, 0], micLine: [1, 1, 0, 1],
            gains: [24, 24, 40, 41, 0, 0], limits: [72, 72, 70, 70, 70, 70],
            mixerLevel: [97, 97, 90, 90, 0, 0], mixerPan: [0, 40, 20, 20, 20, 20],
            /* STEREO LINK for each track: tracks 1 and 2 are a pair. The page cannot change it.
               The fake copies a linked track's LOW CUT and LEVEL to the other track of the
               pair, and marks the track's number in its replies, as the X8 does. */
            stereoLink: [1, 1, 0, 0, 0, 0],
            /* Plain settings by message number: RECORDING GUIDE, PRE REC, DUAL REC, TIME FILE
               INCREMENT, AUTO REC and its four, MIC TRIM L and R, MS DECODE, REVERB and its
               three, the metronome's TEMPO, BEAT, SOUND, LEVEL and ACCENT, MASTER LEVEL, and CAMERA's
               OUTPUT and OUTPUT LEVEL. */
            plain: {
                0x0f00: 1, 0x0102: 0, 0x0104: 0, 0x0200: 0, 0x0201: 0, 0x020c: 0, 0x020d: 2, 0x020e: 4, 0x020f: 4,
                0x0f12: 3, 0x0f13: 3, 0x0106: 0, 0x0600: 0, 0x0601: 0, 0x0602: 3, 0x0603: 70,
                0x0502: 120, 0x0501: 4, 0x0503: 0, 0x0504: 50, 0x0507: 1, 0x0c08: 97, 0x0f30: 0, 0x0f31: 0
            }
        },
        /* The card: folders hold files. A file is [name, protected, the app that made it].
           Deleted files stay deleted until the page is loaded again. */
        card: {
            files: [['261203_0012.wav', false, 2], ['261203_0013.wav', true, 2], ['SAMPLE.mp3', false, 0]],
            folders: [
                ['MANUAL', { files: [['261201_0001.wav', false, 2], ['261201_0002.wav', false, 2], ['261201_0003.wav', false, 2],
                    ['261202_0004.wav', false, 2], ['261202_0005 a long name for a take.wav', false, 2]], folders: [] }],
                ['FIELD', { files: [], folders: [] }]
            ]
        },
        /* False: the X8 says nothing about the MIXER's levels, in the all-settings reply or
           after a set, so the page has no values to show. */
        reportsMixer: true,
        /* How far the X8's clock is from this computer's, in milliseconds. */
        clockOffsetMs: -5000,
        /* True: sets of TASCAM's settings get no answer, as while the X8's worker is busy. */
        dropSets: false,
        /* 0 to 8 eighths of full, 9 for USB power. */
        battery: 5,
        /* An answer to the keep-alive question: there must be none. */
        keepAliveAnswers: 0,
        /* What the page wrote: each write to FIFO (its length) and to Credits (its byte). */
        fifoWrites: [],
        creditWrites: [],
        creditErrors: 0,
        lastLocation: null,
        lastCommand: null,
        drop: function () {},
        press: function () {}
    };

    /* A real X8's log, cut to its first pass. */
    const TEST_LOG = [
        "CPU test, firmware B303, 192000 Hz, 2 inputs, synthetic calls on",
        "Each row: 2 s to settle, then 6 s measured.",
        "dsp, draw and the stages are elapsed time, so they include time spent in interrupts.",
        "Stopped after 22 of 44 rows.",
        "",
        "Record standby for every row. MIX file off.",
        "                         ------- % of CPU -------- ----------------- frames ------------------ ---------- % of CPU by stage ---------- -- draw --",
        "                          dsp  max draw  irq hook        dry     lost     drop     ring skip%    in dec ana  te mode vol out rest   frame copy",
        "Auto volume off",
        "  HET stereo               33   33   21   32    8          0        0        0     2876     0     4   0  21   0    4   0   0    4      14    7",
        "  HET mono                 31   31   21   32    8          0        0        0     2828     0     4   0  21   0    2   0   0    4      14    7",
        "  COMB stereo              35   35   21   32    8          0        0        0     2856     0     4   0  21   0    6   0   0    4      14    7",
        "  COMB mono                33   33   21   32    8          0        0        0     2840     0     4   0  21   0    4   0   0    4      14    7",
        "  FD                       41   41   21   32    8          0        0        0     2920     0     4   0  21   1   12   0   0    3      14    7",
        "  TE                       29   29   21   32    8          0        0        0     2836     0     4   0  21   0    0   0   0    4      14    7",
        "  PITCH stereo             57   57   21   32    8          0        0        0     3872     0     4   0  22   0   27   0   0    4      14    7",
        "  PITCH mono               44   45   21   32    8          0        0        0     3192     0     4   0  21   0   16   0   0    3      14    7",
        "  1:1 stereo               29   29   21   32    8          0        0        0     2804     0     4   0  21   0    0   0   0    4      14    7",
        "  1:1 mono                 29   29   21   32    8          0        0        0     2876     0     4   0  21   0    0   0   0    4      14    7",
        "Auto volume on",
        "  HET stereo               38   38   21   32    8          0        0        0     2964     0     4   0  21   0    4   5   0    4      14    7",
        "  HET mono                 34   34   21   32    8          0        0        0     2948     0     4   0  21   0    2   3   0    4      14    7",
        "  COMB stereo              40   40   21   32    8          0        0        0     2976     0     4   0  21   0    6   5   0    4      14    7",
        "  COMB mono                37   37   21   32    8          0        0        0     2952     0     4   0  21   0    4   3   0    5      14    7",
        "  FD                       44   44   22   32    8          0        0        0     3204     0     4   0  21   0   12   3   0    4      15    7",
        "  TE                       32   33   21   32    8          0        0        0     2880     0     4   0  21   0    0   3   0    4      14    7",
        "  PITCH stereo             63   64   21   32    8          0        0        0     4236     0     4   0  22   0   28   5   0    4      14    7",
        "  PITCH mono               48   48   22   32    8          0        0        0     3312     0     4   0  21   0   15   3   0    5      15    7",
        "  1:1 stereo               34   34   21   32    8          0        0        0     2888     0     4   0  21   0    0   5   0    4      14    7",
        "  1:1 mono                 32   32   21   32    8          0        0        0     2864     0     4   0  21   0    0   3   0    4      14    7",
        "Auto volume on, chime decoders running",
        "  FD                       51   51   22   32    8          0        0        0     3356     0     4   7  21   0   12   3   0    4      15    7"
    ].join('\n') + '\n';
    const LOG_AT = 5;

    if (kind === 'unsupported') B.supported = function () { return false; };

    /* The ids of the devices the chooser has given this page, as a browser keeps them. */
    const PERMITTED_KEY = 'fake-x8-permitted';
    function permitted() {
        try {
            const ids = JSON.parse(localStorage.getItem(PERMITTED_KEY));
            return Array.isArray(ids) ? ids : [];
        } catch (error) {
            return [];
        }
    }
    function permit(id) {
        const ids = permitted();
        if (ids.indexOf(id) < 0) ids.push(id);
        try { localStorage.setItem(PERMITTED_KEY, JSON.stringify(ids)); } catch (error) { /* Private window. */ }
    }

    function failure(name, message) {
        const error = new Error(message);
        error.name = name;
        return error;
    }

    /* A characteristic as Web Bluetooth gives it. `written(bytes)` gets each write. */
    function characteristic(written) {
        const self = new EventTarget();
        self.notifying = false;
        self.value = null;
        self.deaf = false;
        self.startNotifications = function () {
            self.notifying = true;
            return Promise.resolve(self);
        };
        self.stopNotifications = function () {
            fake.log.push('stopNotifications');
            self.notifying = false;
            return Promise.resolve(self);
        };
        self.notify = function (bytes) {
            if (!self.notifying || self.deaf) return;
            self.value = new DataView(Uint8Array.from(bytes).buffer);
            self.dispatchEvent(new Event('characteristicvaluechanged'));
        };
        self.writeValueWithResponse = function (bytes) {
            try {
                written(Uint8Array.from(bytes));
                return Promise.resolve();
            } catch (error) {
                return Promise.reject(error);
            }
        };
        self.writeValueWithoutResponse = function (bytes) {
            fake.writesWithoutResponse += 1;
            return self.writeValueWithResponse(bytes);
        };
        return self;
    }

    function fakeDevice(id) {
        const device = new EventTarget();
        let session = null;
        let advertised = false;
        device.id = id;
        device.name = 'Portacapture X8';
        const server = {
            getPrimaryService: function () {
                return Promise.resolve({
                    getCharacteristic: function (uuid) { return Promise.resolve(uuid === B.FIFO ? session.fifo : session.credits); }
                });
            }
        };
        device.gatt = {
            connected: false,
            connect: function () {
                fake.log.push('connect ' + id);
                return new Promise(function (resolve, reject) {
                    setTimeout(function () {
                        if (fake.connectError === 'NetworkError' || fake.outOfRange || fake.poweredOff || !fake.hasAdapter || (fake.needsAdvertisement && !advertised)) {
                            reject(failure('NetworkError', 'GATT Server is disconnected.'));
                            return;
                        }
                        session = open(device);
                        device.gatt.connected = true;
                        resolve(server);
                    }, 400);
                });
            },
            disconnect: function () { if (session) session.close(); }
        };
        device.watchAdvertisements = function () {
            fake.log.push('watchAdvertisements');
            setTimeout(function () {
                if (fake.outOfRange || fake.poweredOff || !fake.hasAdapter) return;
                advertised = true;
                device.dispatchEvent(new Event('advertisementreceived'));
            }, 300);
            return Promise.resolve();
        };
        return device;
    }

    const devices = [fakeDevice('fake-x8-a'), fakeDevice('fake-x8-b')];

    const bluetooth = {
        getAvailability: function () { return Promise.resolve(fake.hasAdapter); },
        requestDevice: function () {
            fake.log.push('chooser');
            if (!fake.hasAdapter) return Promise.reject(failure('NotFoundError', 'Bluetooth adapter not available.'));
            if (fake.connectError === 'NotFoundError') return Promise.reject(failure('NotFoundError', 'User cancelled the requestDevice() chooser.'));
            const device = devices[fake.chooserPick];
            permit(device.id);
            return Promise.resolve(device);
        }
    };
    Object.defineProperty(bluetooth, 'getDevices', {
        get: function () {
            if (!fake.hasGetDevices) return undefined;
            return function () {
                fake.log.push('getDevices');
                const ids = permitted();
                return Promise.resolve(devices.filter(function (device) { return ids.indexOf(device.id) >= 0; }));
            };
        }
    });
    if (kind !== 'unsupported') Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: bluetooth });

    function open(device) {
        /* The page uses flow control when it has turned on the Credits notifications. */
        const useCredits = function () { return credits.notifying; };
        /* Credits the page holds for writing, and the adapter holds for notifying. */
        let pageCredits = 0;
        let adapterCredits = 0;
        fake.fifoWrites = [];
        fake.creditWrites = [];
        fake.creditErrors = 0;
        fake.keepAliveAnswers = 0;
        let up = true;
        let transport = 0x10;
        /* BAT DETECTOR was asked for while another app was open: it opens with MANUAL. */
        let launching = false;
        let seconds = 0;
        let take = 12;
        let remaining = 7980;
        let result = 0;
        let resultCount = 0;
        let resultMode = 0;
        let unlocked = false;
        /* The folders opened on this connection, outermost first, and the current file. */
        let path = [];
        let currentFile = null;
        const timers = [];

        /* The adapter gives the page 4 credits at a time, when the page has 1 or none. */
        function giveCredits() {
            if (!useCredits() || !up || pageCredits > 1) return;
            pageCredits += 4;
            setTimeout(function () { if (up) credits.notify([4]); }, 30);
        }

        /* What the page writes to FIFO arrives at the fake as frames. */
        const fromPage = new B.FrameReader();
        const fifo = characteristic(function (bytes) {
            if (!up) throw failure('NetworkError', 'GATT Server is disconnected.');
            fake.fifoWrites.push(bytes.length);
            if (useCredits()) {
                if (pageCredits <= 0) fake.creditErrors += 1;
                pageCredits -= 1;
                giveCredits();
            }
            const packets = fromPage.push(bytes);
            /* A locked X8 reads the first packet of a write, and only a status request, an
               unlock or (B315) a request for the code. Whatever else the write holds is dropped. */
            if (locked()) {
                fake.dropped += packets.length - 1;
                if (packets.length > 0) setTimeout(function () { if (up) reactLocked(packets[0]); }, 20);
                return;
            }
            packets.forEach(function (packet) { setTimeout(function () { if (up) react(packet); }, 20); });
        });
        const credits = characteristic(function (bytes) {
            if (!up) throw failure('NetworkError', 'GATT Server is disconnected.');
            fake.creditWrites.push(bytes[0]);
            adapterCredits += bytes[0];
            /* The first grant opens the port, and the adapter answers with its own. */
            giveCredits();
        });
        if (fake.silentConnections > 0) {
            fake.silentConnections -= 1;
            fifo.deaf = true;
            credits.deaf = true;
        }

        /* The X8 puts 4 spare bytes after the 14, and a notification can end anywhere. Each
           notification uses one of the credits the page granted. */
        function toPage(packet, payload) {
            const bytes = Uint8Array.from([].concat(Array.from(packet), payload || [0, 0, 0, 0]));
            const frame = B.frame(bytes);
            for (let i = 0; i < frame.length; i += 7) {
                if (useCredits()) {
                    if (adapterCredits <= 0) fake.creditErrors += 1;
                    adapterCredits -= 1;
                }
                fifo.notify(frame.slice(i, i + 7));
            }
        }

        function from(classByte, rest) {
            const bytes = new Uint8Array(B.PACKET_LENGTH);
            bytes.set([0x44, 0x52, classByte, B.KIND.FROM_X8]);
            bytes.set(rest, 4);
            return bytes;
        }

        const u32 = function (value) { return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]; };

        function refuse(bytes, code) {
            const reply = Uint8Array.from(bytes.slice(0, B.PACKET_LENGTH));
            reply[3] = code;
            toPage(reply);
        }

        function sendTransport() {
            toPage(from(B.CLASS.STATUS, [B.STATUS.TRANSPORT, transport]));
            sendRemaining();
        }
        function sendCounter() {
            toPage(from(B.CLASS.STATUS, [B.STATUS.COUNTER, 3].concat(u32(seconds), u32(seconds + 3600))));
        }
        function sendRemaining() {
            toPage(from(B.CLASS.STATUS, [B.STATUS.REMAINING].concat(u32(remaining))));
        }
        function sendFileName() {
            const name = fake.selectedFile || '261203_' + String(take).padStart(4, '0') + '.wav';
            const payload = [];
            for (let i = 0; i < name.length; i += 1) payload.push(name.charCodeAt(i) & 0xff, name.charCodeAt(i) >> 8);
            toPage(from(B.CLASS.PAYLOAD, [B.PAYLOAD.FILE_NAME, 0, 0, 0, 0, 0, 0, 0, 0, payload.length]), payload);
        }
        function sendMeters() {
            const payload = [];
            const live = transport !== 0x10;
            for (let i = 0; i < 24; i += 1) {
                let level = live && i < 12 ? Math.round(30 + 40 * Math.abs(Math.sin(Date.now() / 700 + i))) : 0;
                if (i === 1 && live && Math.floor(Date.now() / 3000) % 2 === 0) level = 0x80 | 99;
                payload.push(level);
            }
            toPage(from(B.CLASS.PAYLOAD, [B.PAYLOAD.METERS, 0, 50, 50, 50, 99, 0, 0, 0, 24]), payload);
        }
        function sendBattery() {
            toPage(from(B.CLASS.STATUS, [B.STATUS.FLAGS, B.FLAG.BATTERY, 0, fake.battery]));
        }
        function sendAllStatus() {
            toPage(from(B.CLASS.STATUS, [B.STATUS.TRANSPORT, transport]));
            sendCounter();
            sendRemaining();
            sendFileName();
            sendBattery();
        }
        function sendDeviceInformation() {
            const payload = Array.from('DR-TURBO', function (letter) { return letter.charCodeAt(0); });
            while (payload.length < 16) payload.push(0);
            payload.push(0, 2, 0, 3, 0, 1, 0, 0);
            toPage(from(B.CLASS.PAYLOAD, [B.PAYLOAD.INFO, 2, 0, 0, 0, 0, 0, 0, 0, payload.length]), payload);
        }
        function sendBatStatus() {
            const flags = (fake.screenOpen ? 1 : 0) | (locked() ? 2 : 0) | (fake.code ? 4 : 0)
                | (fake.lightOff && fake.build >= B.PHONE_VOLUME_BUILD ? 0x10 : 0) | (fake.pageOpen && fake.build >= PAGE_OPEN_BUILD ? 0x20 : 0);
            const paths = fake.build >= B.GAIN_PATH_BUILD ? (fake.lowGain & 0x0f) | (fake.gainPaths & 0x0f) << 4 : 0;
            toPage(from(B.CLASS.SETTING, [0x42, 0x40, fake.build >> 8, fake.build & 0xff, flags, fake.mode, result, resultCount, resultMode, paths]));
        }

        /* Each connection starts locked while the X8 has a code. Stock firmware has no lock. */
        function locked() {
            return fake.firmware === 'bat' && fake.code !== null && !unlocked;
        }

        function reactLocked(bytes) {
            const number = (bytes[4] << 8) | bytes[5];
            const read = number === B.BAT.STATUS || number === B.BAT.UNLOCK || (number === B.BAT.CODE_ASK && fake.build >= B.CODE_ASK_BUILD);
            if (bytes[2] !== B.CLASS.SETTING || !read) {
                fake.dropped += 1;
                return;
            }
            react(bytes);
        }

        /* 1 unlocked, 0 wrong code, 2 the time is not later than the last unlock's, 3 no code needed. */
        function unlockResult(bytes) {
            if (fake.code === null) return 3;
            const view = new DataView(Uint8Array.from(bytes).buffer);
            const unixTime = view.getUint32(6);
            const right = B.batUnlock(fake.code, unixTime, view.getInt16(10));
            if (right[12] !== bytes[12] || right[13] !== bytes[13]) return 0;
            if (unixTime <= fake.lastUnlockTime) return 2;
            fake.lastUnlockTime = unixTime;
            unlocked = true;
            return 1;
        }

        /* The request for the Remote code that the X8 has now: its number, when it last
           came, how many times it came, when the button appeared, and whether the button
           has been pressed. The X8 forgets a request that is not repeated for 3 s. */
        let codeAsk = null;
        const CODE_ASK_KEPT_MS = 3000;
        /* The X8 ignores a press in the first half second after its button appears. */
        const CODE_ASK_PRESS_AFTER_MS = 500;
        function answerCodeAsk(bytes) {
            const number = bytes[6];
            const now = Date.now();
            fake.codeAsks.push(number);
            if (fake.code === null) {
                toPage(from(B.CLASS.SETTING, [0x42, 0x4f, B.CODE_ASK.OFF, number]));
                return;
            }
            if (codeAsk === null || codeAsk.number !== number || now - codeAsk.last > CODE_ASK_KEPT_MS) {
                codeAsk = { number: number, last: now, count: 0, shownAt: null, pressed: false };
            }
            codeAsk.last = now;
            codeAsk.count += 1;
            const auto = fake.phoneScreen === 'auto';
            const screen = !auto ? fake.phoneScreen : codeAsk.count <= 3 ? 'none' : codeAsk.count <= 6 ? 'other' : 'phone';
            if (screen !== 'phone') {
                codeAsk.shownAt = null;
                codeAsk.pressed = false;
                toPage(from(B.CLASS.SETTING, [0x42, 0x4f, screen === 'none' ? B.CODE_ASK.NO_BAT_SCREEN : B.CODE_ASK.OTHER_SCREEN, number]));
                return;
            }
            if (codeAsk.shownAt === null) codeAsk.shownAt = now;
            if (auto && codeAsk.count > 9) codeAsk.pressed = true;
            if (!codeAsk.pressed) {
                toPage(from(B.CLASS.SETTING, [0x42, 0x4f, B.CODE_ASK.WAITING, number]));
                return;
            }
            /* The code goes once, to the request that follows the press. */
            codeAsk = null;
            fake.codesGiven += 1;
            toPage(from(B.CLASS.SETTING, [0x42, 0x4f, B.CODE_ASK.GIVEN, number].concat(Array.from(fake.code, function (digit) { return digit.charCodeAt(0); }))));
        }
        /* A press of the X8's button. True when the X8 took it. */
        fake.give = function () {
            const now = Date.now();
            if (codeAsk === null || codeAsk.shownAt === null || now - codeAsk.last > CODE_ASK_KEPT_MS) return false;
            if (now - codeAsk.shownAt < CODE_ASK_PRESS_AFTER_MS) return false;
            codeAsk.pressed = true;
            return true;
        };

        function setTransport(next) {
            if (next === transport) return;
            if (next === 0x81 && transport !== 0x82) { take += 1; seconds = 0; fake.selectedFile = null; sendFileName(); }
            if (next === 0x82) { take += 1; seconds = 0; fake.selectedFile = null; sendFileName(); }
            if (next === 0x11 && transport === 0x10) seconds = 0;
            transport = next;
            sendTransport();
            sendCounter();
        }

        function pressButton(number) {
            /* FF and REW move the counter of a file that is playing. The mark buttons do
               nothing here that the page could see. */
            if (number === B.BUTTON.FF || number === B.BUTTON.REW) {
                if (transport !== 0x11 && transport !== 0x12) return false;
                seconds = Math.max(0, seconds + (number === B.BUTTON.FF ? 10 : -10));
                sendCounter();
                return true;
            }
            if (fake.pageOpen && (number === B.BUTTON.REC || number === B.BUTTON.HOME)) return true;
            if (number === B.BUTTON.REC) setTransport(transport === 0x82 ? 0x81 : transport === 0x81 ? 0x81 : 0x82);
            else if (number === B.BUTTON.HOME) setTransport(0x10);
            else if (number === B.BUTTON.PLAY) setTransport(transport === 0x11 ? 0x12 : 0x11);
            else if (number === B.BUTTON.MARK) return transport === 0x81;
            return true;
        }

        function batResult(command, argument) {
            const C = B.BAT_COMMAND;
            if (command === C.START) {
                if (transport === 0x81) return 2;
                /* Before B318, the bat firmware pressed REC from standby, and the recorder did
                   not respond. */
                if (fake.pageOpen) return transport === 0x82 && fake.build < PAGE_OPEN_BUILD ? 7 : 6;
                setTransport(0x81);
                return 1;
            }
            if (command === C.STOP) {
                if (transport !== 0x81 && transport !== 0x82) return 4;
                setTransport(0x10);
                return 3;
            }
            if (command === C.SET_CLOCK) return transport === 0x81 ? 10 : 9;
            if (command === C.LISTEN) {
                resultMode = argument;
                if ([1, 2, 3, 4, 6].indexOf(argument) < 0) return 13;
                fake.mode = argument;
                return 12;
            }
            return 8;
        }

        function react(bytes) {
            if (bytes[0] !== 0x44 || bytes[1] !== 0x52) return;
            const classByte = bytes[2];
            const packetKind = bytes[3];
            const number = (bytes[4] << 8) | bytes[5];
            if (classByte === B.CLASS.BUTTON) {
                if (!pressButton(number)) refuse(bytes, 0xa2);
            } else if (classByte === B.CLASS.STATUS && packetKind === B.KIND.GET) {
                if (bytes[4] === B.STATUS.TRANSPORT) toPage(from(B.CLASS.STATUS, [B.STATUS.TRANSPORT, transport]));
                else if (bytes[4] === B.STATUS.COUNTER) sendCounter();
                else if (bytes[4] === B.STATUS.REMAINING) sendRemaining();
                else if (bytes[4] === B.STATUS.FLAGS && bytes[5] === B.FLAG.BATTERY) sendBattery();
                /* The app's other start-up requests get an empty answer of their own kind. */
                else toPage(from(B.CLASS.STATUS, [bytes[4], bytes[5]]));
            } else if (classByte === B.CLASS.OUTPUT) {
                if (bytes[4] === B.OUTPUT.ALL_STATUS) sendAllStatus();
                else if (bytes[4] === B.OUTPUT.ALL_SETTINGS) Object.keys(SETTING_NUMBERS).forEach(function (number) { sendSetting(Number(number)); });
            } else if (classByte === B.CLASS.FILE) {
                fileCommand(bytes);
            } else if (classByte === B.CLASS.PAYLOAD && bytes[4] === B.PAYLOAD.INFO) {
                sendDeviceInformation();
            } else if (classByte === B.CLASS.STATUS && bytes[4] === B.STATUS.KEEP_ALIVE) {
                fake.keepAliveAnswers += 1;
            } else if (classByte === B.CLASS.PAYLOAD && bytes[4] === B.PAYLOAD.FILE_NAME) {
                sendFileName();
            } else if (classByte === B.CLASS.SETTING && number >= B.BAT.STATUS && number <= B.BAT.POWER_OFF) {
                if (fake.firmware === 'silent') return;
                if (fake.firmware === 'stock' || (number === B.BAT.STREAM && !fake.hasStream)) { refuse(bytes, 0xa5); return; }
                if (number === B.BAT.STREAM) {
                    streamBits = bytes[6] & 3;
                    fake.streamAsked.push(streamBits);
                    toPage(from(B.CLASS.SETTING, [0x42, 0x44, streamBits]));
                    return;
                }
                if (number === B.BAT.SCREEN) {
                    if (fake.build < B.SCREEN_BUILD) { refuse(bytes, 0xa5); return; }
                    /* As the bat firmware: BAT DETECTOR opens over MANUAL, and from another app it
                       opens once MANUAL does. Asked while it is still open, nothing changes. */
                    if (bytes[6] !== 1) fake.screenOpen = false;
                    else if (!fake.screenOpen && fake.settings.app === 2) fake.screenOpen = true;
                    else if (!fake.screenOpen) launching = true;
                    toPage(from(B.CLASS.SETTING, [0x42, 0x46, bytes[6]]));
                    return;
                }
                if (number === B.BAT.TOUCH || number === B.BAT.PICTURE) {
                    if (fake.build < B.PICTURE_BUILD || fake.code === null) refuse(bytes, 0xa5);
                    else if (number === B.BAT.TOUCH) touched(bytes);
                    else sendPicture(new DataView(Uint8Array.from(bytes).buffer).getUint32(6), bytes[11]);
                    return;
                }
                /* These two need no Remote code. */
                if (number === B.BAT.VOLUME || number === B.BAT.LIGHT) {
                    if (fake.build < B.PHONE_VOLUME_BUILD) { refuse(bytes, 0xa5); return; }
                    if (number === B.BAT.VOLUME) {
                        if (packetKind === B.KIND.SET) {
                            /* From B316, 41 is muted, and a larger number gives 41. */
                            fake.volumeDown = Math.min(B.volumeDownMost(fake.build), bytes[6]);
                            fake.volumeSets.push(bytes[6]);
                        }
                        toPage(from(B.CLASS.SETTING, [0x42, 0x4d, fake.volumeDown]));
                    } else {
                        fake.lightOff = bytes[6] === 0;
                        toPage(from(B.CLASS.SETTING, [0x42, 0x4e, bytes[6]]));
                    }
                    return;
                }
                if (number === B.BAT.CODE_ASK) {
                    if (fake.build < B.CODE_ASK_BUILD) refuse(bytes, 0xa5);
                    else answerCodeAsk(bytes);
                    return;
                }
                if (number === B.BAT.POWER_OFF) {
                    /* Only a set of 1, and only with the Remote code switch on. A locked
                       connection never gets here. */
                    if (fake.build < B.POWER_OFF_BUILD || fake.code === null || packetKind !== B.KIND.SET || bytes[6] !== 1) { refuse(bytes, 0xa5); return; }
                    fake.powerOffAsks += 1;
                    if (fake.powerOffBusy > 0) {
                        fake.powerOffBusy -= 1;
                        toPage(from(B.CLASS.SETTING, [0x42, 0x50, 0]));
                        return;
                    }
                    toPage(from(B.CLASS.SETTING, [0x42, 0x50, 1]));
                    if (fake.powerOffStays) return;
                    fake.poweredOff = true;
                    setTimeout(close, fake.powerOffMs);
                    return;
                }
                if (number >= B.BAT.SETTINGS) {
                    if (fake.build < B.SETTINGS_BUILD) refuse(bytes, 0xa5);
                    else later(bytes, number, packetKind);
                    return;
                }
                if (number === B.BAT.STATUS) {
                    sendBatStatus();
                } else if (number === B.BAT.UNLOCK) {
                    toPage(from(B.CLASS.SETTING, [0x42, 0x43, unlockResult(bytes)]));
                } else if (number === B.BAT.LOCATION) {
                    fake.lastLocation = Array.from(bytes.slice(6, 14));
                    const reply = Uint8Array.from(bytes.slice(0, B.PACKET_LENGTH));
                    reply[3] = B.KIND.FROM_X8;
                    toPage(reply);
                } else {
                    const view = new DataView(Uint8Array.from(bytes).buffer);
                    fake.lastCommand = { unixTime: view.getUint32(6), utcOffsetMinutes: view.getInt16(10), command: bytes[12], argument: bytes[13] };
                    toPage(from(B.CLASS.SETTING, [0x42, 0x41, fake.screenOpen ? 1 : 0]));
                    if (!fake.screenOpen || !fake.givesResults) return;
                    timers.push(setTimeout(function () {
                        const own = batResult(bytes[12], bytes[13]);
                        result = fake.nextResult === null ? own : fake.nextResult;
                        fake.nextResult = null;
                        resultCount = (resultCount + 1) & 0xff;
                    }, fake.resultDelayMs));
                }
            } else if (classByte === B.CLASS.SETTING && SETTING_NUMBERS[number]) {
                if (packetKind === B.KIND.GET) sendSetting(number);
                else if (!fake.dropSets) changeSetting(bytes, number);
            } else if (classByte === B.CLASS.SETTING) {
                refuse(bytes, 0xa5);
            }
        }

        /* The messages that B303 adds. */
        function sendBatSettings() {
            const v = fake.batSettings;
            let on = 0;
            for (let i = 0; i < 21; i += 1) on |= (v[i] || 0) << i;
            toPage(from(B.CLASS.SETTING, [0x42, 0x47, on >> 16, on >> 8 & 0xff, on & 0xff, v[32] | v[33] << 3 | v[34] << 5, v[35] >> 8, v[35] & 0xff,
                build >= B.PITCH_FACTOR_BUILD ? v[39] : v[36], v[37] | v[38] << 4]));
            const name = function (text) { return [text ? text.charCodeAt(0) : 0, text && text.length > 1 ? text.charCodeAt(1) : 0]; };
            const offered = fake.batOffered;
            toPage(from(B.CLASS.SETTING, [0x42, 0x48, offered >> 16, offered >> 8 & 0xff, offered & 0xff, fake.batListen | (fake.test.running ? 0x80 : 0)]
                .concat(name(fake.batInputs[0]), name(fake.batInputs[1]))));
        }
        function changeBatSetting(number, value) {
            const v = fake.batSettings;
            const N = B.BAT_SETTING;
            if (fake.test.running || number === N.REMOTE_CODE || v[number] === undefined) return;
            if (number === N.PITCH_FACTOR && build < B.PITCH_FACTOR_BUILD) return;
            if (number < 32) {
                if (fake.batOffered >> number & 1) v[number] = value === 0 ? 0 : 1;
                return;
            }
            const last = { 32: 4, 33: 2, 34: 5, 35: 950, 36: 36, 37: 4, 38: 5, 39: 5 }[number];
            v[number] = Math.min(value, last);
            const lowest = B.LOWEST_BAT_CALLS[v[N.LOWEST_BAT_CALL]];
            v[N.HET_TUNING] = Math.max(Math.round(v[N.HET_TUNING] / 5) * 5, lowest * 10);
            v[N.COMB_TUNING] = Math.max(v[N.COMB_TUNING], lowest);
        }
        function endTest() {
            clearInterval(testTimer);
            fake.test.running = false;
            if (fake.test.done === 0) return;
            timers.push(setTimeout(function () {
                fake.test.logs = (fake.test.logs + 1) & 0xff;
                fake.test.length = TEST_LOG.length;
            }, fake.logDelayMs));
        }
        function later(bytes, number, packetKind) {
            const test = fake.test;
            if (number === B.BAT.SETTINGS) {
                if (!fake.screenOpen) { refuse(bytes, 0xa5); return; }
                if (fake.dropBatSets) return;
                if (packetKind === B.KIND.SET) changeBatSetting(bytes[6], bytes[8] << 8 | bytes[9]);
                timers.push(setTimeout(sendBatSettings, 60));
            } else if (number === B.BAT.CPU_TEST) {
                /* The answer has the state before a start or stop is carried out. The log starts
                   at an odd place, as it can after another one. */
                toPage(from(B.CLASS.SETTING, [0x42, 0x49, (test.running ? 1 : 0) | (fake.screenOpen ? 2 : 0), test.running ? test.done : 0, test.running ? test.rows : 0,
                    test.logs, 0, test.length > 0 ? LOG_AT : 0, test.length >> 8, test.length & 0xff]));
                if (packetKind !== B.KIND.SET || !fake.screenOpen) return;
                if (bytes[6] === 1 && !test.running) {
                    test.running = true;
                    test.done = 0;
                    test.rows = bytes[7] & 2 ? 22 : 44;
                    testTimer = setInterval(function () {
                        test.done += 1;
                        if (test.done === test.rows) endTest();
                    }, fake.testRowMs);
                    timers.push(testTimer);
                } else if (bytes[6] === 0 && test.running) {
                    endTest();
                }
            } else {
                const address = new DataView(Uint8Array.from(bytes).buffer).getUint32(6);
                const length = Math.min(B.READ_BYTES, bytes[10] << 8 | bytes[11]) & ~3;
                fake.reads.push([address, length]);
                if (fake.dropReads > 0) {
                    fake.dropReads -= 1;
                    return;
                }
                const payload = [];
                if (!fake.refuseReads && address === B.UART_FIX_COUNT && length === 4 && fake.code) {
                    payload.push(fake.uartFixCount & 0xff, fake.uartFixCount >> 8 & 0xff, fake.uartFixCount >> 16 & 0xff, fake.uartFixCount >>> 24);
                } else if (!fake.refuseReads && address % 4 === 0 && address >= B.CPU_LOG) {
                    for (let i = 0; i < length; i += 1) payload.push(TEST_LOG.charCodeAt(address - B.CPU_LOG - LOG_AT + i) || 0);
                }
                toPage(from(B.CLASS.PAYLOAD, [B.MEMORY, 0].concat(u32(address), [0, 0, 0, payload.length])), payload);
            }
        }

        function touched(bytes) {
            fake.touches.push([bytes[8] << 8 | bytes[9], bytes[10] << 8 | bytes[11], bytes[6] === 1]);
            fake.lightOff = false;
            const reply = Uint8Array.from(bytes.slice(0, B.PACKET_LENGTH));
            reply[3] = B.KIND.FROM_X8;
            toPage(reply);
        }
        /* A made-up screen: a title bar, buttons, noise as in a waterfall, and a square where the
           last touch was. */
        function screenPixel(i) {
            const x = i % B.SCREEN.WIDTH;
            const y = Math.floor(i / B.SCREEN.WIDTH);
            const last = fake.touches[fake.touches.length - 1];
            if (last && Math.abs(x - last[0]) < 6 && Math.abs(y - last[1]) < 6) return 0xffe0;
            if (y < 30) return 0x3132;
            if (y > 400) return x % 80 > 4 && y > 410 && y < 470 ? 0x4208 : 0;
            return y > 60 && y < 300 ? (x * 7919 + y * 104729) % 97 % 6 * 0x0841 : 0;
        }
        /* Answers as the X8 does, with runs of up to 31 pixels and the colour in every run. The
           packets are 10 ms apart, which leaves the page time to grant credits. */
        async function sendPicture(first, packets) {
            let at = first;
            for (let left = packets - 1; left >= 0; left -= 1) {
                const start = at;
                const payload = [];
                const end = Math.min(B.SCREEN.WIDTH * B.SCREEN.HEIGHT, first + 32768);
                while (at < end && payload.length + 3 <= B.READ_BYTES) {
                    const colour = screenPixel(at);
                    let run = 1;
                    while (run < 31 && at + run < end && screenPixel(at + run) === colour) run += 1;
                    payload.push(0xe0 | run, colour & 0xff, colour >> 8);
                    at += run;
                }
                const more = left > 0 && at < end;
                if (fake.dropPictures > 0) fake.dropPictures -= 1;
                else toPage(from(B.CLASS.PAYLOAD, [B.SCREEN_PICTURE, more ? 1 : 0].concat(u32(start), [at - start >> 8, at - start & 0xff, 0, payload.length])), payload);
                if (!more) return;
                await new Promise(function (resolve) { setTimeout(resolve, 10); });
            }
        }

        /* The X8's file commands. All are refused unless the recorder is stopped. */
        function folderNow() {
            return path.reduce(function (folder, at) { return folder.folders[at][1]; }, fake.card);
        }
        function sendFileIndex() {
            const number = currentFile === null ? 0xffff : currentFile;
            toPage(from(B.CLASS.FILE, [B.FILE.INDEX, 0, number >> 8, number & 0xff]));
        }
        /* The list goes in packets of up to 3 entries, to show that a list can take several.
           Folders are numbered from 1 with the folder bit, because the folder bit alone
           means up a folder. How the X8 numbers them is not known. */
        function sendFileList() {
            const folder = folderNow();
            const entries = folder.folders.map(function (item, i) { return [B.FOLDER | (i + 1), item[0], false, 0]; })
                .concat(folder.files.map(function (item, i) { return [i, item[0], item[1], item[2]]; }));
            for (let at = 0; at === 0 || at < entries.length; at += 3) {
                const payload = [];
                entries.slice(at, at + 3).forEach(function (item) {
                    payload.push(item[0] >> 8, item[0] & 0xff, 0, 0, 0, 0, 0, item[2] ? 1 : 0, 0, 1, 0, 0, 0x30, 0x00, item[3] >> 8, item[3] & 0xff);
                    for (let i = 0; i < item[1].length; i += 1) payload.push(item[1].charCodeAt(i) & 0xff, item[1].charCodeAt(i) >> 8);
                    payload.push(0x0d, 0x00);
                });
                toPage(from(B.CLASS.FILE, [B.FILE.LIST, at === 0 ? 0 : 1, 0, 0, 0, entries.length, 0, 0, payload.length >> 8, payload.length & 0xff]), payload);
            }
        }
        function fileCommand(bytes) {
            if (transport !== 0x10) {
                refuse(bytes, 0xa2);
                return;
            }
            const command = bytes[4];
            const number = (bytes[6] << 8) | bytes[7];
            const folder = folderNow();
            if (command === B.FILE.LIST) {
                sendFileList();
                sendFileIndex();
            } else if (command === B.FILE.INDEX) {
                sendFileIndex();
            } else if (command === B.FILE.PATH) {
                let at = fake.card;
                const payload = ['SOUND'].concat(path.map(function (i) {
                    const item = at.folders[i];
                    at = item[1];
                    return item[0];
                })).join('\\').split('').flatMap(function (letter, i) { return [i < 2 ? 0 : letter.charCodeAt(0), 0]; });
                toPage(from(B.CLASS.FILE, [B.FILE.PATH, 0, 0, 0, 0, 0, 0, 0, 0, payload.length]), payload);
            } else if (command === B.FILE.OPEN_FOLDER) {
                if (number === B.FOLDER) {
                    path.pop();
                } else if ((number & B.FOLDER) && folder.folders[(number & 0x7fff) - 1]) {
                    path.push((number & 0x7fff) - 1);
                } else {
                    refuse(bytes, 0xa5);
                    return;
                }
                currentFile = null;
                toPage(from(B.CLASS.FILE, [B.FILE.REPLY]));
            } else if (command === B.FILE.SELECT) {
                if (!folder.files[number]) { refuse(bytes, 0xa5); return; }
                currentFile = number;
                fake.selectedFile = folder.files[number][0];
                toPage(from(B.CLASS.FILE, [B.FILE.SELECT, 0, number >> 8, number & 0xff]));
                sendFileIndex();
                sendFileName();
            } else if (command === B.FILE.DELETE) {
                if (!folder.files[number] || bytes[8] !== 1) { refuse(bytes, 0xa5); return; }
                if (folder.files[number][1]) { refuse(bytes, 0xa2); return; }
                fake.deleted.push(folder.files[number][0]);
                folder.files.splice(number, 1);
                currentFile = null;
            } else {
                refuse(bytes, 0xa5);
            }
        }

        /* TASCAM's settings that the fake holds, by message number. `per` settings have a
           value for each track or input; `max` is the limit a set value is held to. */
        const SETTING_NUMBERS = {
            0x0d04: { key: 'app', max: 11 }, 0x0101: { key: 'sample', max: 5 }, 0x0f03: { key: 'fileFormat', max: 1 },
            0x0f01: { key: 'bitDepth' }, 0x0f02: { key: 'recPause', max: 1 }, 0x0f11: { key: 'speaker', max: 1 },
            0x0a02: { key: 'lowCut', per: 6, max: 4, track: true, paired: true }, 0x0ff2: { key: 'gainRange', per: 6, max: 1 }, 0x0ff1: { key: 'micLine', per: 4, max: 1 },
            0x0b00: { key: 'gains' }, 0x0700: { key: 'clock' },
            0x0c03: { key: 'mixerLevel', per: 6, max: 127, mixer: true, track: true, paired: true },
            0x0c02: { key: 'mixerPan', per: 6, max: 40, mixer: true, track: true }
        };
        /* The plain settings' limits: [lowest, highest]. */
        const PLAIN_LIMITS = {
            0x0f00: [0, 1], 0x0102: [0, 1], 0x0104: [0, 2], 0x0200: [0, 5], 0x0201: [0, 1], 0x020c: [0, 1], 0x020d: [0, 4], 0x020e: [0, 4],
            0x020f: [0, 4], 0x0f12: [0, 6], 0x0f13: [0, 6], 0x0106: [0, 3], 0x0600: [0, 1], 0x0601: [0, 5], 0x0602: [0, 3], 0x0603: [0, 100],
            0x0502: [20, 250], 0x0501: [1, 9], 0x0503: [0, 2], 0x0504: [0, 100], 0x0507: [0, 1], 0x0c08: [0, 127], 0x0f30: [0, 1], 0x0f31: [0, 10]
        };
        Object.keys(PLAIN_LIMITS).forEach(function (number) { SETTING_NUMBERS[number] = { key: 'plain' }; });

        /* What the X8 sends for a setting: after a change, for a get, and for all of them. */
        function sendSetting(number, index) {
            const held = fake.settings;
            const row = SETTING_NUMBERS[number];
            const head = [number >> 8, number & 0xff];
            if ((row.mixer || number === 0x0c08) && !fake.reportsMixer) return;
            if (row.key === 'plain') {
                toPage(from(B.CLASS.SETTING, head.concat([0, held.plain[number]])));
            } else if (row.key === 'clock') {
                const now = new Date(Date.now() + fake.clockOffsetMs);
                toPage(from(B.CLASS.SETTING, head.concat([now.getFullYear() >> 8, now.getFullYear() & 0xff, now.getMonth() + 1, now.getDate(),
                    now.getHours(), now.getMinutes(), now.getSeconds()])));
            } else if (row.key === 'gains') {
                toPage(from(B.CLASS.SETTING, [0x0b, 0x01].concat(held.limits, [0, 0])));
                toPage(from(B.CLASS.SETTING, head.concat(held.gains, [0, 0])));
            } else if (row.key === 'bitDepth') {
                toPage(from(B.CLASS.SETTING, head.concat([0, held.fileFormat === 1 ? held.bitRate : held.bitDepth])));
            } else if (row.per) {
                const which = index === undefined ? held[row.key].map(function (value, i) { return i; }) : [index];
                /* 0x40 on the number of a track that is stereo linked. */
                which.forEach(function (i) {
                    toPage(from(B.CLASS.SETTING, head.concat([0, i | (row.track && held.stereoLink[i] ? 0x40 : 0), 0, held[row.key][i]])));
                });
            } else {
                toPage(from(B.CLASS.SETTING, head.concat([0, held[row.key]])));
            }
        }

        /* A set: the value is held to the setting's range, as the X8 does, and the X8 then
           sends the setting. SAMPLE is refused unless the recorder is stopped. */
        function changeSetting(bytes, number) {
            const held = fake.settings;
            const row = SETTING_NUMBERS[number];
            /* SAMPLE, MS DECODE and the clock change only while the X8 is stopped. */
            if ((row.key === 'sample' || row.key === 'clock' || number === 0x0106) && transport !== 0x10) {
                refuse(bytes, 0xa2);
                return;
            }
            if (row.key === 'plain') {
                held.plain[number] = Math.max(PLAIN_LIMITS[number][0], Math.min(PLAIN_LIMITS[number][1], bytes[7]));
                /* PRE REC or AUTO REC on also turns REC PAUSE on. The fake sends only the
                   setting that was set: whether the X8 sends the other is not known. */
                if ((number === 0x0102 || number === 0x0201) && held.plain[number] === 1) held.recPause = 1;
                sendSetting(number);
                return;
            }
            if (row.key === 'clock') {
                const sent = new Date((bytes[6] << 8) | bytes[7], bytes[8] - 1, bytes[9], bytes[10], bytes[11], bytes[12]);
                fake.clockOffsetMs = sent.getTime() - Date.now();
                sendSetting(number);
                return;
            }
            if (row.key === 'gains') {
                held.gains = held.gains.map(function (old, i) { return Math.min(held.limits[i], bytes[6 + i]); });
                sendSetting(number);
            } else if (row.key === 'bitDepth') {
                if (held.fileFormat === 1) held.bitRate = Math.min(3, bytes[7]);
                else held.bitDepth = Math.min(2, bytes[7]);
                sendSetting(number);
            } else if (row.per) {
                const index = bytes[7] & 0x3f;
                if (index >= row.per) return;
                held[row.key][index] = Math.min(row.max, bytes[9]);
                sendSetting(number, index);
                if (row.paired && held.stereoLink[index]) {
                    held[row.key][index ^ 1] = held[row.key][index];
                    sendSetting(number, index ^ 1);
                }
            } else {
                if (row.key === 'app' && fake.appStays) return;
                const was = held[row.key];
                held[row.key] = Math.min(row.max, bytes[7]);
                /* Another app: BAT DETECTOR closes unless MANUAL opens (the page asked for it
                   first), and the app opens on its main screen. Leaving standby with it is
                   made up for the test. */
                if (row.key === 'app' && held.app !== was) {
                    fake.pageOpen = false;
                    if (transport === 0x82) setTransport(0x10);
                    fake.appsOpened.push(held.app);
                    if (held.app === 2 && launching && !fake.staysClosed) fake.screenOpen = true;
                    launching = false;
                    /* The bat firmware closes its screen on its next pass after the app changes. */
                    if (held.app !== 2) setTimeout(function () { fake.screenOpen = false; }, SCREEN_CLOSE_MS);
                }
                /* REC PAUSE off also turns PRE REC and AUTO REC off. */
                if (row.key === 'recPause' && held.recPause === 0) {
                    held.plain[0x0102] = 0;
                    held.plain[0x0201] = 0;
                }
                sendSetting(number);
                /* The X8 follows a change of FILE FORMAT with the bit depth or bit rate. */
                if (row.key === 'fileFormat') sendSetting(0x0f01);
            }
        }

        function close() {
            if (!up) return;
            up = false;
            timers.forEach(function (timer) { clearInterval(timer); clearTimeout(timer); });
            device.gatt.connected = false;
            device.dispatchEvent(new Event('gattserverdisconnected'));
        }

        timers.push(setInterval(function () {
            if (transport === 0x81 || transport === 0x11) {
                seconds += 1;
                if (transport === 0x81) remaining -= 1;
                sendCounter();
                if (transport === 0x81 && seconds % 10 === 0) sendRemaining();
            }
        }, 1000));
        timers.push(setInterval(sendMeters, 200));

        /* The bat firmware's detections and waterfall, made up: a quiet background with a
           little noise and a steady faint tone, and every 2.4 s a downward sweep like a
           bat call, followed by its detection. Every fourth detection is another kind.
           Four 40 ms columns go in a packet, as the X8 sends them. The column number starts
           just below 65536, so it wraps soon. FakeX8.dropColumns = 12 loses that many once. */
        const ROWS = 53;
        const TOP = 960;
        let streamBits = 0;
        let testTimer = null;
        let columnNumber = 65520;
        let tick = 0;
        let calls = 0;
        function waterfallColumn() {
            const column = new Array(ROWS).fill(0);
            if (fake.quietWaterfall) {
                tick += 1;
                return column;
            }
            const rowOf = function (khz) { return Math.round((1 - khz * 10 / TOP) * (ROWS - 1)); };
            for (let i = 0; i < 3; i += 1) column[Math.floor(Math.random() * ROWS)] = Math.floor(Math.random() * 30);
            column[rowOf(22)] = 60;
            const phase = tick % 60;
            /* A sweep from 62 kHz down to 38 kHz over three columns. */
            if (phase < 3) {
                const khz = 62 - phase * 12;
                for (let k = khz; k > khz - 12; k -= 2) column[rowOf(k)] = 254 - (khz - k) * 8;
            }
            if (phase === 3) sendDetection();
            tick += 1;
            return column;
        }
        function sendDetection() {
            calls += 1;
            if ((streamBits & 1) === 0) return;
            const kinds = [5, 5, 5, 0, 5, 5, 5, 1, 5, 5, 5, 3];
            const kind = kinds[calls % kinds.length];
            const peak = kind === 5 ? 452 + (calls % 5) * 13 : kind === 0 ? 220 : kind === 3 ? 60 : 300;
            const low = kind === 5 ? 38 : Math.round(peak / 10) - 1;
            const high = kind === 5 ? 62 : Math.round(peak / 10) + 1;
            const length = kind === 5 ? 72 : 400;
            toPage(from(B.CLASS.SETTING, [0x42, 0x45, peak >> 8, peak & 0xff, low, high, 18 + (calls % 9), kind, length >> 8, length & 0xff]));
        }
        timers.push(setInterval(function () {
            if (streamBits === 0 || !fake.screenOpen || locked()) return;
            const payload = [];
            for (let i = 0; i < 4; i += 1) payload.push.apply(payload, waterfallColumn());
            if (fake.dropColumns > 0) {
                columnNumber = (columnNumber + fake.dropColumns) & 0xffff;
                fake.dropColumns = 0;
            }
            columnNumber = (columnNumber + 4) & 0xffff;
            if ((streamBits & 2) === 0) return;
            toPage(from(B.CLASS.PAYLOAD, [B.WATERFALL, 4, columnNumber >> 8, columnNumber & 0xff, ROWS, 40, TOP >> 8, TOP & 0xff, 0, payload.length]), payload);
        }, 160));
        timers.push(setInterval(function () {
            toPage(Uint8Array.from([0x44, 0x52, B.CLASS.STATUS, B.KIND.KEEP_ALIVE, B.STATUS.KEEP_ALIVE, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
        }, 5000));

        /* For the console: FakeX8.drop() loses the link; FakeX8.press(0x0b) presses a
           button on the fake itself, as a person at the X8 would. Also settable: firmware,
           screenOpen, pageOpen, appStays, staysClosed, mode, nextResult, givesResults, resultDelayMs, connectError, battery, chooserPick, hasGetDevices,
           needsAdvertisement, outOfRange, volumeDown, lightOff, phoneScreen, quietWaterfall, lowGain, gainPaths, poweredOff, powerOffMs, powerOffBusy, powerOffStays. FakeX8.give()
           presses the button that gives the Remote code. */
        fake.drop = close;
        fake.press = function (number) {
            fake.lightOff = false;
            return pressButton(number);
        };
        /* FakeX8.popup('ERROR 33') shows a pop-up, and FakeX8.popup('') closes it. */
        fake.popup = function (text) {
            const command = text.indexOf('CAUTION') === 0 ? B.PAYLOAD.CAUTION : text.indexOf('CONFIRM') === 0 ? B.PAYLOAD.CONFIRM : B.PAYLOAD.ERROR;
            toPage(from(B.CLASS.PAYLOAD, [command, 0, 0, 0, 0, 0, 0, 0, 0, text.length]), Array.from(text, function (letter) { return letter.charCodeAt(0); }));
        };

        return { fifo: fifo, credits: credits, close: close };
    }

    window.FakeX8 = fake;
}());
