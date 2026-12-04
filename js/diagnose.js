// Deterministic troubleshooting: every failure the app can detect has a code, a plain explanation,
// ordered checks for the person on site, and (where safe) one automatic fix the app tries first.

// Shown on every connection failure that happens after the password was sent.
const PW_CHECK = 'Check the password: it is case-sensitive and on the sticker or box. A wrong password can make the node stay silent or drop the connection instead of saying "Incorrect".';

export const RULES = {
  NO_WEB_BLUETOOTH: { title: 'This browser cannot use Bluetooth',
    plain: 'Bluetooth from a web page works in Chrome or Edge on Windows, Mac, Android and ChromeOS. Safari, Firefox and iPhones/iPads do not support it.',
    checks: ['Open this page in Google Chrome or Microsoft Edge.', 'On Linux, enable chrome://flags/#enable-experimental-web-platform-features.', 'Brave and some company-managed browsers turn Bluetooth off. Try plain Chrome.'] },
  INSECURE: { title: 'Bluetooth is blocked on this address',
    plain: 'Browsers only allow Bluetooth on secure pages.', checks: ['Open the app file straight from your computer (double-click it), or use the https:// address.'] },
  CHOOSER_CANCELLED: { title: 'No device was picked',
    plain: 'The Bluetooth list closed without a device being chosen, or the node was not visible.',
    checks: ['Press the node button briefly (1-3 s, blue blink): Bluetooth only stays on for 60 seconds.', 'Stand within a few metres of the node.', 'Check the device ID you typed matches the sticker.', 'Then press Connect again.'] },
  WRONG_NODE: { title: 'That is not the node you typed',
    plain: 'The node picked in the Bluetooth list does not contain the characters you typed in the node ID box.',
    checks: ['Press Connect again and pick the node whose name contains those characters.', 'Or clear the node ID box to connect to any node.'] },
  BLE_GATT: { title: 'Bluetooth connection failed',
    plain: 'The node was found but the connection could not be opened, even after 3 tries. Usually the 60-second Bluetooth window ran out. The password had not been sent yet, so it is not the cause of this one.',
    checks: ['Press the node button briefly (1-3 s) and connect straight away.', 'Make sure no phone or other computer is already connected to the node.'] },
  NO_CHAR: { title: 'This does not look like a Dragino node',
    plain: 'The device has no serial channel the app recognises.', checks: ['Pick the device whose name matches the node ID on the sticker.'] },
  WRONG_PIN: { title: 'Password not accepted',
    plain: 'The node rejected the password. The Bluetooth connection is still open: retype the password and press "Try the password again".', checks: ['Check the password on the sticker or box (it is usually 6 characters, case-sensitive). Tick "Show password" to see what you typed; the console shows exactly what was sent.', 'If it is still refused, press "Disconnect and connect again", press the node button briefly (1-3 s) and connect fresh.', 'You can also open the Console (top right) and type the password there.', 'If the node was re-flashed, the password may have changed: ask whoever set it up.'] },
  LOGIN_DROPPED: { title: 'The node hung up after the password',
    plain: 'The Bluetooth connection opened, but the node closed it as soon as it received the password. This usually means the password is wrong.',
    checks: [PW_CHECK, 'Press the node button briefly (1-3 s) and try again.', 'If the password is definitely right, the 60-second Bluetooth window may have run out: connect straight after pressing the button.'] },
  NO_RESPONSE: { title: 'The node is not answering',
    plain: 'Bluetooth is connected but nothing came back, even after sending the password twice.', checks: [PW_CHECK, 'Disconnect, press the node button briefly, reconnect.', 'Check the yellow power jumper is fitted and the RUN/ISP switch is on RUN.'] },
  NO_OK: { title: 'The node answered unexpectedly',
    plain: 'The node replied but did not confirm commands. The password may be wrong or the console busy.', checks: [PW_CHECK, 'Try again.', 'Open the AT console tab to see the raw replies.'] },
  NODE_SILENT: { title: 'The node stopped answering', plain: 'A command got no reply at all.', checks: ['Check the Bluetooth connection is still up (top bar).', 'Reconnect and try again.'] },
  NO_REPLY: { title: 'The sonde is not answering',
    plain: 'The node is fine, but no answer came back from the sonde in time over the RS485 wires. This does not mean the sensor is missing: it means the app could not tell.', autoFix: 'POWER_AND_RETRY',
    checks: ['Booster: with a multimeter, the booster output should read 11.5-13 V while the sonde is being powered.',
      'Wiring: sonde GREEN goes to node A, sonde BLUE to node B. If it still does not answer, swap them and try again (this cannot damage anything).',
      'Power: sonde RED to booster OUT+, sonde BLACK to booster OUT-. Ground: node GND, booster IN- and sonde black must all be connected.',
      'Check the bare ends are clamped by the screw, not the insulation.',
      'The sonde Modbus address should be 1 (factory default).'] },
  LINE_NOISE: { title: 'Garbled reply from the sonde',
    plain: 'Bytes arrive but they are all 00 or FF. That almost always means a serial-setting mismatch (the sonde needs 19200 baud, even parity).', autoFix: 'REAPPLY_SERIAL',
    checks: ['Let the app re-apply 19200 / 8 / even / 1.', 'If it persists, check A and B are not swapped.'] },
  EXCEPTION: { title: 'The sonde refused the request',
    plain: 'The sonde answered with a Modbus error, so the wiring is fine but the register is not available.', checks: ['This reading may need a sensor that is not installed. Check the sensor is fitted.', 'Update the sonde firmware (minimum 1.01) with VuSitu.'] },
  UNKNOWN_MODEL: { title: 'Instrument model not recognised',
    plain: 'Something answered, but its device ID and registers do not match any model in the In-Situ register database.', checks: ['Check that only the sonde is on the RS485 wires.', 'Choose the model printed on the instrument under "Wrong model?".', 'The TROLL 9500, Rugged TROLL 100 and Level TROLL 300 cannot be read over Modbus.'] },
  LOW_SUPPLY: { title: 'Sonde supply voltage is low',
    plain: 'The sonde reports less than 9 V on its power input. It needs 8-36 V, so the booster may be set too low or overloaded.',
    checks: ['Adjust the booster output to about 12 V (measure with a multimeter, sonde red wire disconnected).', 'Check the node battery: low battery limits the booster.', 'The node battery is rated 130 mA continuous: a booster drawing more makes the voltage sag.'] },
  NO_SENSORS: { title: 'The sonde reports no readings', plain: 'The sonde answered, but no parameter (or none of its model\u2019s registers) responded as expected.', checks: ['Check the sensors are fully seated in the sonde ports.', 'Run the scan again: the first scan after power-up can be empty.'] },
  SLOTS_NOT_CLEARED: { title: 'Old reading slots could not be cleared',
    plain: 'Before writing your readings, the app erases all 15 reading slots on the node. The node did not accept the erase command, so nothing was written. Writing on top of old slots could add stray bytes to every reading.',
    checks: ['Press Try again.', 'If it fails again, note the node firmware version (shown on the "Check the node" step) and open the AT console: type AT+CMDEAR=1,15 and copy the reply for whoever maintains this app.'] },
  WRITE_FAILED: { title: 'The Bluetooth link stopped responding',
    plain: 'A message to the node did not go out within 5 seconds. The link is probably half-closed.',
    checks: ['Press Disconnect at the top.', 'Press the node button briefly (1-3 s), then reconnect.'] },
  SET_FAILED: { title: 'The node rejected a setting', plain: 'A setting command did not return OK.', autoFix: 'RETRY_ONCE',
    checks: ['Your node firmware may not support this command. Note the firmware version shown on the Node card.', 'Open the AT console to see the exact reply.'] },
  READBACK_MISMATCH: { title: 'Setting did not stick', plain: 'The node said OK, but reading the setting back gives a different value.',
    checks: ['Usually harmless if the readback is just formatted differently (shown in the details).', 'Otherwise retry, or check the node firmware version.'] },
  TEST_READ_FAILED: { title: 'Test reading failed',
    plain: 'The node is programmed but a full test reading did not return sonde values. The most common cause is that the sonde needs longer to start up after power is switched on.', autoFix: 'LONGER_WARMUP',
    checks: ['Let the app increase the power-on time and test again.', 'Check the booster output while the reading runs (should rise to ~12 V).'] },
  SENSOR_OFFLINE: { title: 'A sensor reports no valid reading',
    plain: 'The sonde answered, but for this sensor it sent its "off-line" value instead of a measurement. Wiring and node settings are fine; the problem is at the sensor.',
    checks: ['Check the sensor is pushed fully into its port and the port is not showing an error on the sonde\u2019s screen (hold the sonde upright to wake the screen).',
      'Dissolved oxygen (RDO): make sure the RDO sensor cap is fitted and not expired (status 7 = sensor missing or cap not fitted). Sensors in air can read invalid until wetted.',
      'Connect the sonde to VuSitu (through a Wireless TROLL Com, TROLL Com Plus or VuLink) and look at the sensor\u2019s status and calibration there.',
      'If the status is shown as "Unknown status", note the code number and ask In-Situ support.'] },
  DISCONNECTED: { title: 'Connection lost', plain: 'Bluetooth dropped during the operation.',
    checks: ['Press the node button and reconnect. The app resumes from the last completed step.'] },
  CANCELLED: { title: 'Stopped', plain: 'You cancelled the operation. Nothing else was sent.', checks: [] },
  UNKNOWN: { title: 'Something went wrong', plain: 'An unexpected error occurred.', checks: ['Try again. If it repeats, save the log from the AT console tab and share it.'] },
};

export function explain(code, detail) {
  const r = RULES[code] || RULES.UNKNOWN;
  return { code: RULES[code] ? code : 'UNKNOWN', ...r, detail: detail || '' };
}

// Map browser Bluetooth exceptions to rule codes.
export function bleErrorCode(e) {
  if (e?.code && RULES[e.code]) return e.code;
  if (e?.name === 'NotFoundError') return 'CHOOSER_CANCELLED';
  if (e?.name === 'NetworkError' || /GATT|disconnected/i.test(e?.message || '')) return 'BLE_GATT';
  if (e?.name === 'SecurityError') return 'INSECURE';
  return 'UNKNOWN';
}

// Classify a sonde-level problem from what has been observed so far (sonde info + scan values).
export function sondeHealth({ deviceId, externalV } = {}) {
  const issues = [];
  if (Number.isFinite(externalV) && externalV < 9) issues.push(explain('LOW_SUPPLY', externalV.toFixed(2) + ' V measured'));
  return issues;
}
