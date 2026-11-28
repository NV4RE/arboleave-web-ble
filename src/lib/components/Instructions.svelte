<script lang="ts">
  import { bluetoothSupport } from '../ble/scale'
  import { app } from '../state.svelte'

  const support = bluetoothSupport()
</script>

<section class="card">
  <h2>Before you start</h2>
  <p class="lead">
    This page talks to your smart scale directly over Bluetooth, from the browser. Nothing is sent to
    a server: readings stay in this browser's local storage until you export them.
  </p>

  {#if !support.ok}
    <div class="alert error" role="alert">
      <strong>Web Bluetooth isn't available.</strong>
      {support.reason}
    </div>
  {/if}

  <ol class="steps">
    <li>
      <h3>Use a supported browser</h3>
      <p>
        Chrome, Edge or Opera on Windows, macOS, ChromeOS or Android. On Linux, enable
        <code>chrome://flags/#enable-experimental-web-platform-features</code> and make sure the BlueZ
        service is running (<code>sudo systemctl enable --now bluetooth</code>). On iPhone/iPad, use the <em>Bluefy</em> browser.
      </p>
    </li>
    <li>
      <h3>Close the vendor app</h3>
      <p>
        A scale accepts only one Bluetooth connection at a time. Force-close the Arboleaf (or other
        vendor) app on your phone, or turn off your phone's Bluetooth, so it doesn't grab the scale first.
      </p>
    </li>
    <li>
      <h3>Turn on Bluetooth and wake the scale</h3>
      <p>
        Most scales only advertise while their display is on. Tap the scale with your foot (or step on
        it briefly) until the display lights up, then press <strong>Connect</strong> within a few seconds.
      </p>
    </li>
    <li>
      <h3>Pick your scale in the browser dialog</h3>
      <p>
        The browser asks for permission and lists nearby devices. Arboleaf scales usually appear as
        <code>QN-Scale</code>. If yours isn't listed, tick <em>Show all nearby devices</em>.
      </p>
    </li>
    <li>
      <h3>Step on barefoot and stand still</h3>
      <p>
        Bare feet on the metal pads let the scale measure impedance for body-composition estimates.
        The reading is saved automatically once the weight is stable.
      </p>
      <p>
        <strong>8-electrode scale with a handle:</strong> once the weight locks, lift the handle, hold
        it with both hands and arms straight out in front of you, and keep still until the display
        finishes its body-composition animation.
      </p>
    </li>
  </ol>

  <div class="actions">
    <button class="primary" onclick={() => (app.step = 'connect')} disabled={!support.ok}>
      I'm ready — continue
    </button>
  </div>
</section>

<style>
  .lead {
    max-width: 60ch;
  }
  .steps {
    list-style: none;
    counter-reset: step;
    padding: 0;
    margin: 24px 0;
    display: grid;
    gap: 16px;
  }
  .steps li {
    counter-increment: step;
    position: relative;
    padding-left: 48px;
  }
  .steps li::before {
    content: counter(step);
    position: absolute;
    left: 0;
    top: 0;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    background: var(--accent-bg);
    color: var(--accent);
    font-weight: 600;
    display: grid;
    place-items: center;
  }
  h3 {
    margin: 4px 0;
    font-size: 1rem;
  }
  .steps p {
    margin: 0;
  }
</style>
