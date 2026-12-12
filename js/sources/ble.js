// Direct device pairing with Web Bluetooth (Chrome / Edge, desktop or Android; HTTPS or localhost).
//
// What standard Bluetooth exposes without the vendor's app:
//   • Heart Rate Service (0x180D)  — Garmin: "Broadcast Heart Rate"; Amazfit: Zepp → "Heart rate sharing"
//   • Battery Service (0x180F)     — battery % when the device publishes it
//   • Device Information (0x180A)  — model, firmware & hardware revision strings
// The Oura ring uses a private, encrypted protocol and only talks to the Oura app,
// so it cannot be paired directly — use the Oura cloud sync instead.

export const bleSupported = () => typeof navigator !== 'undefined' && !!navigator.bluetooth;

const DIS = {
  manufacturer: 'manufacturer_name_string',
  model: 'model_number_string',
  firmware: 'firmware_revision_string',
  software: 'software_revision_string',
  hardware: 'hardware_revision_string',
};

function parseHeartRate(view) {
  const flags = view.getUint8(0);
  const wide = flags & 0x1;
  let i = 1;
  const bpm = wide ? view.getUint16(i, true) : view.getUint8(i);
  i += wide ? 2 : 1;
  const contact = (flags & 0x6) === 0x6 ? true : (flags & 0x6) === 0x4 ? false : null;
  if (flags & 0x8) i += 2; // energy expended
  const rr = [];
  if (flags & 0x10) for (; i + 1 < view.byteLength; i += 2) rr.push((view.getUint16(i, true) / 1024) * 1000);
  return { bpm, contact, rr };
}

export class BleDevice {
  constructor(source) {
    this.source = source;
    this.info = {};
    this.listeners = new Set();
    this.samples = [];
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(ev) { this.listeners.forEach((fn) => fn(ev)); }

  async connect() {
    if (!bleSupported()) throw new Error('Web Bluetooth is not available in this browser. Use Chrome or Edge over HTTPS or localhost.');
    this.device = await navigator.bluetooth.requestDevice({
      filters: [{ services: ['heart_rate'] }],
      optionalServices: ['battery_service', 'device_information'],
    });
    this.device.addEventListener('gattserverdisconnected', () => this.emit({ type: 'disconnected' }));
    this.server = await this.device.gatt.connect();
    this.info.name = this.device.name;

    try {
      const dis = await this.server.getPrimaryService('device_information');
      for (const [k, uuid] of Object.entries(DIS)) {
        try {
          const c = await dis.getCharacteristic(uuid);
          this.info[k] = new TextDecoder().decode(await c.readValue()).replace(/\0/g, '').trim();
        } catch { /* characteristic not published */ }
      }
    } catch { /* service not published */ }

    try {
      const bs = await this.server.getPrimaryService('battery_service');
      const c = await bs.getCharacteristic('battery_level');
      this.info.battery = (await c.readValue()).getUint8(0);
      try {
        await c.startNotifications();
        c.addEventListener('characteristicvaluechanged', (e) => {
          this.info.battery = e.target.value.getUint8(0);
          this.emit({ type: 'battery', battery: this.info.battery });
        });
      } catch { /* notifications optional */ }
    } catch { /* not published */ }

    const hrs = await this.server.getPrimaryService('heart_rate');
    const hr = await hrs.getCharacteristic('heart_rate_measurement');
    await hr.startNotifications();
    hr.addEventListener('characteristicvaluechanged', (e) => {
      const m = parseHeartRate(e.target.value);
      const sample = { t: Date.now(), ...m };
      this.samples.push(sample);
      if (this.samples.length > 600) this.samples.shift();
      this.emit({ type: 'hr', ...sample });
    });
    this.emit({ type: 'connected', info: this.info });
    return this.info;
  }

  disconnect() {
    try { this.device?.gatt?.disconnect(); } catch { /* ignore */ }
  }

  // RMSSD from beat-to-beat intervals, if the device streams them.
  rmssd(windowMs = 120000) {
    const rr = this.samples.filter((s) => s.t > Date.now() - windowMs).flatMap((s) => s.rr);
    if (rr.length < 10) return null;
    let sum = 0;
    for (let i = 1; i < rr.length; i++) sum += (rr[i] - rr[i - 1]) ** 2;
    return Math.sqrt(sum / (rr.length - 1));
  }
}

export { parseHeartRate };
