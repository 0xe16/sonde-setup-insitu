# Sonde Setup: In-Situ edition

A web app that walks anyone through connecting an **In-Situ instrument** (Aqua TROLL, Level TROLL, RDO and more) to a **Dragino RS485-LB** LoRaWAN node: wiring (including the 5 V to 12 V boost converter), Bluetooth pairing, sonde identification, sensor scan, choosing readings, programming the node and a field-identical test reading. Field users get **one HTML file** that works opened straight from disk, from GitHub Pages, and offline.

**Open the app:** https://0xe16.github.io/sonde-setup-insitu/ (Chrome or Edge on a laptop or Android; iPhone and iPad have no Web Bluetooth). Try it without hardware: tick **Practice mode** on the Home page. A printable field guide is under Help & wiring.

This version works with **any In-Situ instrument that has a Modbus interface**, using the In-Situ Modbus register database in `registry/`. It does the same operations as the Aqua TROLL 500 version (identify, scan, choose readings, program the node, test, decoders, reset) for:

| Register scheme | Instruments |
|---|---|
| PLC interface (discovery bitmap + 7-register blocks at 5451 + (ID − 1) × 7) | Aqua TROLL 500, 600, 700, 800 |
| Fixed table (8-register blocks at 38, 46, 54, …) | Level TROLL 400/500/700/700H, BaroTROLL, Rugged TROLL 200, Rugged BaroTROLL, Aqua TROLL 100/200, RDO PRO/PRO-X/Titan |
| Sensor map (fixed area per built-in sensor) | Aqua TROLL 400 |

Not readable over Modbus (listed with the reason): TROLL 9500, Rugged TROLL 100, Level TROLL 300.

### How the model is identified

1. Read the device ID (register 9001; the same on every model) and look it up in the database.
2. If several models share the ID (the manuals print 2 for both the Aqua TROLL 200 and the Level TROLL 700), read each candidate's first register blocks and keep the model whose blocks report the expected parameter IDs.
3. If the ID is unknown: an instrument that answers the PLC discovery block is treated as the Aqua TROLL 500-800 family; otherwise the fixed-table blocks are probed the same way.
4. The user can always choose the model ("Wrong model?").

All identification is read-only. The block layout (parameter ID at +2 or +4, which the manuals disagree on) is detected with the database's detection rule and remembered.

### Register database

- `registry/insitu_modbus_registry.xml`: the database (unchanged copy), with its README and validator. The validator needs the PDFs, which are not included here.
- `tools/build_registry.py` converts the XML into `js/registry-data.js`. After updating the XML, run `python3 tools/build_registry.py`. A test fails if the two differ.
- `js/sonde.js` adds what the XML does not contain, each with its source:
  - Aqua TROLL 500 device IDs 33/34 and minimum firmware 1.01, from the newer operator's manual. The archived older manual says 1.71; the PLC interface was confirmed working on firmware 1.54.
  - Power while measuring, per model, from each specification. Models whose manual gives no figure use the closest published one, marked as an estimate.

### Changes from the Aqua TROLL 500 version

- **Reading names follow the register database** (decided). For example `do_mg_l` → `do_concentration` and `specific_conductivity` → `conductivity_specific`. The message layout is unchanged, so decoders already deployed keep working; newly generated decoders use the new names, so ThingsBoard fields change name when a decoder is replaced. Where a parameter appears more than once on a model (Aqua TROLL 400 temperature), the reading name gets the sensor added (`temperature_rdo`).
- **Readings are identified by register, not parameter ID.** Saved systems from the old version are read automatically (as Aqua TROLL 500).
- **Status codes in the uplink** are only offered where the status register sits next to the value (7-register blocks).
- **Practice mode can simulate any supported model** (Home → Simulated instrument).


## Run it

**Field use:** open `SondeSetup.html` (the built single file, `dist/index.html`) in Chrome or Edge. Double-click it, or use the GitHub Pages address. Nothing to install, no server. On the Pages address the app also works offline after the first visit (photo text-reading and QR reading still download helpers the first time and need the internet).

Web Bluetooth needs **Chrome/Edge** (Windows, macOS, Android, ChromeOS). It does not work on iOS, Safari or Firefox.

**Practice mode** (tick it on the Home page) swaps Bluetooth for a simulated node and sonde, so the whole flow can be tried or used for training without hardware.

**Working on the code** (Node 20+, no packages to install):

```bash
npm start            # serve the source files at http://localhost:5500 (ES modules do not load from file://)
npm run build        # dist/index.html (everything inlined) + dist/sw.js (offline copy for Pages)
npm test             # core, simulated end-to-end, Bluetooth and model tests
npm run test:ui      # feature-parity suite in Chromium, on the source files (needs Playwright)
npm run test:ui:built   # the same suite on the built file, opened from disk
```

**GitHub Pages:** Settings → Pages → Source: GitHub Actions. `.github/workflows/pages.yml` runs the tests, builds and publishes `dist/` on every push to `main`.

## Sections

| Section | What it does |
|---|---|
| Set up a new sonde | Full guide or **quick setup** (experienced users: skips the hands-on steps; any step can be opened from the step list). 10 steps: get ready → prepare the cable (bare-wire ends, pinout photo, stripping video) → wire it up (diagram, step by step, booster) → power on & pair → connect to the node (photo of the sticker: QR code, else printed text read automatically and shown for checking; live QR scan; or typed; then connect and log in) → node check → sonde check → choose readings (interval presets or custom, power estimate) → program & test → finish (decoders, JSON report, **PDF record**) |
| My systems | Saved systems: reconnect and run the setup from "Check the node", quick test, rebuild decoders from a node, export all systems as CSV or PDF, and the **Send readings to a dashboard** guide (TTN device registration, ChirpStack codec, ThingsBoard converter; account, application and integration setup link to the official tutorials) |
| Reset | Clear the sonde configuration from the node, optional `AT+FDR`, optional restore of the sonde off-line values to 0.0 |
| AT console | Raw terminal over Bluetooth (the USB-TTL route is in the code but untested and switched off), history, command reference, read-only mode, Modbus register helper, log export. The **Console** button in the top bar opens a side panel on any page; typing is paused while the app runs a step |
| Help & wiring | Cable prep, wiring, booster, power/Bluetooth, how decisions are made, troubleshooting index, disclaimer |

## Hardware facts used (from the manuals)

- **Node terminals** (Dragino manual 1.8.1), top to bottom: VBAT_OUT, +5V, A, B, BOARD_RX, BOARD_TX, GPIO_EXTI, SCL, SDA, ONE_WIRE, GND. Power on/off: the yellow power jumper. SW1 must be on RUN.
- **Button** (1.6): hold > 3 s (about 5 s) → green LED flashes 5 times, device active and joining; short press 1-3 s → uplink + Bluetooth on (blue blink). The app describes these two LED signals (green flashes when switching on, blue blink for Bluetooth), although the SDI-12 bench notes advise against LED colours; 5 quick presses → deep sleep (red LED). Bluetooth turns off after 60 s without a connection (1.7).
- **Sonde cable** (In-Situ "Flying Leads Wire Diagram"): red power, black ground, blue RS485(+), green RS485(−), white SDI-12, brown not used. On this sonde RS485(−) is labelled A and RS485(+) B, so green → node A and blue → node B.
- **Sonde power**: 8-36 VDC, 16 mA typical / 45 mA max measuring, 0.1 mA sleep. Booster set to 12 V. Node battery 8500 mAh, 130 mA continuous, 5 µA sleep, 125 mA transmit.
- **Slots 10-15** are named `AT+COMMANDA` … `AT+COMMANDF` (2.6.2.3). `AT+CMDEAR` takes **decimal** slot numbers (`AT+CMDEAR=1,10` erases 1 to A, 3.3.8). The app sends the decimal form first and falls back to hex.
- **Off-line value** (In-Situ register offset 5, writable float, default 0.0). By default the app sets it to −9999 so an unplugged sensor cannot look like a real 0. The decoders turn it into `<reading>_offline = true`.

## Decoders

`js/decoder.js` produces one **general template** in three wrappers (the app calls them all "decoders"). They do the same job under each platform's name: TTN **payload formatter**, ChirpStack v4 **codec**, ThingsBoard **uplink data converter**. Only the lines at the top need editing:

```js
var READINGS = ["temperature", "conductivity_specific", "ph"];   // order = lowest parameter ID first
var WITH_STATUS = false;                                          // true if status codes are sent
```

The file lists every parameter ID and name at the bottom. With an empty list it outputs `value_1`, `value_2`, …. The app fills in the list for each saved system and can rebuild it from a connected node. Tests check that the generated decoders agree with the app's own decoder.

## Power estimate

`js/power.js` works out the battery-side charge per reading cycle. The app shows each step with its numbers under "How this is worked out":

1. Sonde power P = 12 V × 16 mA (In-Situ typical; 45 mA worst case).
2. Battery current I = P ÷ (η × 3.6 V), where η = 80% is the assumed combined efficiency of the node's 5 V output stage and the booster.
3. Plus the node's own ~5 mA while sampling, × the sonde-on time (warm-up + the maximum reply wait per slot, an upper bound).
4. Transmit: 125 mA × time on air at the chosen data rate (SF10 assumed with adaptive data rate). Receive: 12 mA × 0.2 s.
5. Sleep: 5 µA for the rest of the interval. The sonde's own 0.1 mA sleep current does not apply, because its power is switched off.
6. Per day = per cycle × readings per day. Life = 8500 mAh × 80% usable ÷ per day.

The app also shows the peak battery current and warns above the TTN fair-use limit of 30 s of radio time per day.

## How decisions are made (deterministic)

- `js/planner.js` turns the chosen readings into exact node settings: slot 1 = wake-up read (the sonde ignores the first frame), one slot per reading (`01 03 <addr> 00 02` + `DATACUT n,2,4~7`), fixed byte offsets, and the slowest US915 data rate the payload fits (`ADR` stays on if ≤ 11 bytes; `ADR=0` is sent before `DR`). Same input → same plan.
- **Never write onto unknown state.** Every programming run erases all 15 slots (`AT+CMDEAR=1,15`, hex `1,F` as fallback), writes every slot, then reads each one back. If the erase is refused, nothing is written and the app stops with a plain explanation. Other node settings that already match are left alone.
- **A timeout never means "not there".** Only a Modbus exception (or a block reporting another parameter) marks a reading as not on the instrument. No answer in time is shown as "No answer in time" with a retry, and does not count against a model during identification.
- **Config ID:** an 8-character fingerprint of the node commands (FNV-1a). Shown on the finished page, in the PDF record, the saved system, the CSV and at the top of each decoder, so paperwork, decoder and node can be matched.
- `js/workflow.js` applies the plan, reads every setting back, and finishes with `AT+GETSENSORVALUE=0` at the production `AT+5VT`, so the test matches the field. An optional second check reads back the node's stored copy of a real message (`AT+PLDTA=10,0`, after a short button press). It is hidden for now (`SHOW_RECORD_CHECK` in `js/views/setup.js`) until item 1 below is confirmed.

## Bluetooth and the node console (bench rules from the SDI-12 project)

`js/transport.js` and `js/session.js`:

- Service FFE0 / characteristic FFE1, writes of at most 20 bytes. A write that has not finished after 5 s is given up and reported (the link is half-closed).
- Connection tried 3 times, 3 s apart. A node already picked in this visit is reconnected without the device list; the list is the fallback.
- One notification listener per connection, removed on disconnect.
- **Node ID as a filter:** type all of it, part of it (e.g. the last 4 characters), or nothing. The browser's list can only filter on the start of a name, so the full ID or its first characters narrow the list; any other part shows every nearby node, and the chosen node is checked against what was typed. The full ID is then taken from the Bluetooth name. Example IDs in the app are a mask (`A84041xxxxxxxxxx`); the practice and test node is `A840410000000000`.
- Password first (raw), then `AT+VER=?`. "Incorrect Password" stops at once. An already unlocked node answers the password with `AT_ERROR`; that counts as logged in. No answer: the password is sent again every 3 s, up to 6 times (the node ignores it for ~15 s after a button press).
- The unlock runs out about 5 minutes after logging in, whatever the traffic: past that, the password is sent again before the next command, so a command is never taken as a wrong password. If a command fails and the console turns out to be locked, the app logs in again and retries once.
- `AT_BUSY_ERROR`: tried again every 3 s, for up to 30 s.
- LoRaWAN radio lines (`***** UpLinkCounter= n *****`, `TX on freq`, `txDone`, `RX on freq`, `rxTimeout`…) can arrive in the middle of a reply. They are logged but never taken as an answer, and they restart the reply timeout (answers can come ~10 s late).
- The restart banner (`Dragino OTA bootloader …`) is noticed: the console is locked again.
- Keep-alive: after 20 s without traffic, a quiet `AT+VER=?` (not shown in the log).

## Testing

- `tests/fake-bluetooth.js`: a pretend Web Bluetooth device, so the real Bluetooth code is tested (chooser, GATT retries, 20-byte writes, notifications in 20-byte pieces, a stalled write).
- `js/simulator.js` reproduces the bench quirks on request: echo + answer + blank line + `OK` with trailing spaces, radio lines mid-reply with a late answer, busy after a button press (link dropped), PIN expiry, restart banner, stored records.
- `tests/ui/parity.test.js` drives the page in Chromium: every page at 360 px and 1280 px (no sideways scrolling, every tap target at least 44 px, every field labelled, every image with alt text), a full guided setup in practice mode and through the pretend Bluetooth device with the bench quirks on, the console, quick setup with a Level TROLL 500, reset, decoder and CSV downloads, and the stored-message check. Run it before and after any restructuring; both must pass, on the source files and on the built file.
- `js/diagnose.js` maps each detectable failure to a plain-language explanation, a checklist, and at most one automatic fix tried once: re-apply 19200 8E1 on garbled replies, power + retry on no reply, retry a rejected setting once, longer warm-up when the test reading is incomplete.
- `js/decoder.js` generates the ThingsBoard and TTN decoders for the chosen layout. Tests check that they decode identically to the app.

## Files

```
index.html, css/app.css          source page and styles (the built file inlines everything)
tools/build.js sw-template.js    single-file build; offline service worker for Pages
serve.js                         local server for the source files
js/main.js app.js ui.js          shell, connection, routing, overlay/problem panels
js/transport.js session.js       Bluetooth / Web Serial / simulator transports; AT + CFGDEV session
js/modbus.js sonde.js            Modbus helpers; In-Situ models built from the register database
js/registry-data.js              generated from registry/insitu_modbus_registry.xml (tools/build_registry.py)
tests/models.test.js             multi-model tests (identification, layouts, set-up per register scheme)
js/planner.js workflow.js        deterministic plan + operations
js/diagnose.js decoder.js        troubleshooting rules; payload decoders
js/sticker.js store.js wiring.js sticker parsing; saved systems; wiring diagram
js/guide.js power.js export.js    instructions + disclaimer; battery estimate; CSV/PDF export
js/drawer.js                     console side panel
img/                             ECU WRC logos (white for the top bar, purple for print), favicon, sonde connector pinout photo
js/simulator.js                  simulated node + sonde (practice mode and tests)
js/views/*.js                    pages
tests/*.test.js                  node --test
tests/fake-bluetooth.js          pretend Web Bluetooth device
tests/ui/                        feature-parity suite (Playwright)
```

## Checked on real hardware, and what is not yet

Bench, December 2026: Aqua TROLL 500 on an RS485-LB (US915, v1.3.1), over Bluetooth.

Confirmed: `AT+CMDEAR=1,15`; `AT+COMMANDx=?` / `AT+DATACUTx=?` readback format; `AT+GETSENSORVALUE=0` output (`Payload  = ...` line);
`AT+PLDTA` record format (`0001-0002 date time length bytes...`, lines may be split); sonde write replies echo the register number
(address + 1); status codes 0-7 (In-Situ RDO PRO-X/Titan Modbus guide, section 4.3); a 0.0 value can come with status 4 (warm-up);
`AT+BAT=?` answers `AT_ERROR` on this firmware, so the node battery is taken from the test reading (first two bytes of every message).

Not yet verified:

1. Which records `AT+PLDTA=10,0` lists (oldest or newest), so the optional "read back a real message" check may not find a new message.
2. Whether the turbidity off-line value (-9999) is stored, or the sonde sends 0 while warming up (decoders treat the status, so either is safe).
3. Status 179 on dissolved oxygen (undocumented; shown as "Unknown status"). Sensor serial numbers: the documented register is refused with 0x80 "field mismatch" (option hidden).
4. PIN expiry time (about 5 minutes is assumed), the wrong-password retry and the in-page reconnect on real Bluetooth.
5. `AT+DR` values 1 and 2.
6. Writing the off-line value on models other than the Aqua TROLL 500; models marked "compatible-unverified" and every "inferred" register.
7. Web Bluetooth from a file opened from disk (`file://`) on Windows and Android; the node ID filter in Chrome's real device list.
8. Dragino sticker QR content; ThingsBoard menu names.

## Disclaimer

Provided "as is", without warranty of any kind. The authors accept no responsibility for damage to equipment, wiring mistakes, incorrect configuration, crashes, or lost or incorrect data. Check wiring and voltages against the manufacturers' manuals before connecting power. Not affiliated with In-Situ Inc. or Dragino Technology. The app shows the same text on first use.
