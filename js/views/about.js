// About: intended use, privacy, limits and trademarks.
import { esc } from '../ui/charts.js';
import { setHeader } from './shared.js';

// ------------------------------------------------------------------ ABOUT
export function viewAbout(root) {
  setHeader('About Wring', 'Intended use, privacy and limits');
  root.innerHTML = `
  <section class="card stack">
    <h2>Intended use</h2>
    <p>${esc(INTENDED_USE)}</p>
    <p class="fine">Wring does not screen for, diagnose, treat or monitor any disease, and it is not a medical device. If you feel unwell or a reading worries you, speak to a healthcare professional. In an emergency in South Africa call 10177 (ambulance) or 112 from a cellphone.</p>
  </section>
  <div class="grid g2">
    <section class="card stack">
      <h2>Privacy</h2>
      <ul class="fine">
        <li>Your data is stored only in this browser (localStorage). Wring has no account, analytics or telemetry.</li>
        <li>The optional local server runs on your computer, binds to 127.0.0.1 and talks only to the vendors' APIs (api.ouraring.com, Garmin Connect).</li>
        <li>Oura OAuth tokens are kept in <code>.wring/tokens.json</code> on your computer. A pasted token is kept for the browser tab only. Garmin login tokens live in <code>~/.garminconnect</code>.</li>
        <li>Export a backup any time from Sources &amp; sync. "Delete all data" removes everything Wring stored in this browser.</li>
      </ul>
    </section>
    <section class="card stack">
      <h2>Limits you should know</h2>
      <ul class="fine">
        <li>Consumer wearables estimate HRV, SpO₂, sleep stages and calories. They disagree with each other and with clinical equipment, which is why Wring shows each device's reading.</li>
        <li>The Charge formula, tolerances and device-trust defaults are reasoned estimates, not validated clinical models. Tune them on the Formula page.</li>
        <li>Garmin data uses an unofficial library; Zepp data comes from exported files. Either route can change without notice.</li>
      </ul>
      <h2>Trademarks</h2>
      <p class="fine">Garmin and Instinct are trademarks of Garmin Ltd. Oura is a trademark of Oura Health Oy. Amazfit and Zepp are trademarks of Zepp Health. Ultrahuman, WHOOP, Fitbit (Google LLC), Apple Watch (Apple Inc.) and Huawei are trademarks of their respective owners; Apple Health is a trademark of Apple Inc. and Health Connect of Google LLC. Wring is an independent project, not affiliated with or endorsed by any of them; names are used only to identify compatible devices.</p>
    </section>
  </div>`;
}

export const INTENDED_USE = 'Wring is a personal general-wellness tool. It brings together data from your own consumer wearables so you can see how they compare and follow trends in sleep, activity, recovery and stress.';
