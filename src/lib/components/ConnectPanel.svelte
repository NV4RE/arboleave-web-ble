<script lang="ts">
  import { untrack } from 'svelte'
  import { app } from '../state.svelte'

  let showAll = $state(false)
  const busy = $derived(app.connection === 'requesting' || app.connection === 'connecting')

  // Start watching for the remembered scale while this page is open.
  $effect(() => {
    untrack(() => void app.startAutoConnect())
    return () => app.stopAutoConnect()
  })
</script>

<section class="card connect">
  <div class="bt-icon" class:pulse={busy} aria-hidden="true">
    <svg viewBox="0 0 24 24" width="48" height="48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M7 7l10 10-5 5V2l5 5L7 17" />
    </svg>
  </div>
  <h2>Connect your scale</h2>
  <p>
    Wake the scale first (tap it until the display lights up), then press the button. Your browser
    will ask for permission to use Bluetooth and show a list of nearby scales.
  </p>

  <div class="auto" class:on={app.autoStatus === 'waiting'}>
    <label class="check">
      <input
        type="checkbox"
        checked={app.autoConnectEnabled}
        onchange={(e) => app.setAutoConnect(e.currentTarget.checked)}
      />
      <strong>Auto-connect</strong>
    </label>
    <p>
      {#if !app.autoConnectEnabled}
        Off. Turn it on to connect automatically whenever your scale wakes up.
      {:else if app.connection === 'connecting'}
        Connecting to {app.autoDeviceName || 'your scale'}…
      {:else if app.autoStatus === 'waiting'}
        <span class="dot" aria-hidden="true"></span>
        Waiting for <strong>{app.autoDeviceName}</strong>. Step on or tap the scale and it connects by itself.
      {:else if app.autoStatus === 'no-device' && app.rememberedDeviceId}
        The browser forgot the permission for your scale. Connect with the button below; to keep it across
        restarts in Chrome, enable <code>chrome://flags/#enable-web-bluetooth-new-permissions-backend</code>.
      {:else if app.autoStatus === 'no-device'}
        Connect once with the button below. Next time this page connects to that scale automatically.
      {:else if app.autoStatus === 'unsupported'}
        This browser can't reconnect without the device picker. In Chrome, enable
        <code>chrome://flags/#enable-web-bluetooth-new-permissions-backend</code> and restart, or use the
        button below.
      {:else if app.autoStatus === 'error'}
        Auto-connect stopped. <button class="link" onclick={() => app.startAutoConnect()}>Retry</button>
      {:else}
        Starting…
      {/if}
    </p>
    {#if app.rememberedDeviceId && app.autoStatus !== 'unsupported'}
      <button class="link small" onclick={() => app.forgetDevice()}>Forget this scale</button>
    {/if}
  </div>

  <button class="primary big" onclick={() => app.connect(showAll)} disabled={busy}>
    {#if app.connection === 'requesting'}
      Waiting for you to pick a device…
    {:else if app.connection === 'connecting'}
      Connecting…
    {:else}
      Connect via Bluetooth
    {/if}
  </button>

  <label class="check">
    <input type="checkbox" bind:checked={showAll} />
    Show all nearby devices (if your scale isn't listed)
  </label>

  {#if app.error}
    <div class="alert error" role="alert">{app.error}</div>
  {/if}

  <details class="help">
    <summary>Not working?</summary>
    <ul>
      <li>The list is empty → the scale went to sleep. Tap it again and retry immediately.</li>
      <li>
        "Connection failed" → another device (your phone's vendor app) is connected. Close it or turn
        off phone Bluetooth.
      </li>
      <li>On Linux, confirm <code>bluetoothctl show</code> reports <code>Powered: yes</code>.</li>
      <li>Still nothing? Tick "Show all nearby devices" and look for an unnamed device with strong signal.</li>
    </ul>
  </details>

  <button class="link" onclick={() => (app.step = 'intro')}>← Back to instructions</button>
  {#if app.measurements.length}
    <button class="link" onclick={() => (app.step = 'collect')}>View saved history →</button>
  {/if}
</section>

<style>
  .connect {
    text-align: center;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
  }
  .connect p {
    max-width: 52ch;
  }
  .bt-icon {
    width: 96px;
    height: 96px;
    border-radius: 50%;
    background: var(--accent-bg);
    color: var(--accent);
    display: grid;
    place-items: center;
  }
  .pulse {
    animation: pulse 1.4s ease-in-out infinite;
  }
  @keyframes pulse {
    0%,
    100% {
      box-shadow: 0 0 0 0 var(--accent-border);
    }
    50% {
      box-shadow: 0 0 0 16px transparent;
    }
  }
  .auto {
    width: 100%;
    max-width: 52ch;
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 12px 16px;
    text-align: left;
    margin-bottom: 4px;
  }
  .auto.on {
    border-color: var(--accent-border);
    background: var(--accent-bg);
  }
  .auto p {
    margin: 6px 0 0;
    font-size: 0.9rem;
  }
  .auto .dot {
    display: inline-block;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent);
    margin-right: 4px;
    animation: blink 1.2s ease-in-out infinite;
  }
  @keyframes blink {
    50% {
      opacity: 0.25;
    }
  }
  .small {
    font-size: 0.8rem;
    margin-top: 4px;
  }
  .check {
    font-size: 0.9rem;
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .help {
    text-align: left;
    max-width: 52ch;
    font-size: 0.9rem;
  }
  .help summary {
    cursor: pointer;
    color: var(--text-h);
  }
</style>
