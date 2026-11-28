<script lang="ts">
  import { toUnit } from '../health'
  import { app } from '../state.svelte'

  const unit = $derived(app.profile.unit)
  const connected = $derived(app.connection === 'connected')

  const statusText = $derived.by(() => {
    switch (app.connection) {
      case 'connected':
        if (!app.live) return 'Connected — step on the scale'
        if (!app.live.stable) return 'Measuring… stand still'
        return app.autoSave ? 'Stable reading saved' : 'Stable — press Save'
      case 'connecting':
        return 'Connecting…'
      case 'disconnected':
        return app.autoReconnect && !app.userDisconnected
          ? 'Scale is asleep — tap it to wake; reconnecting automatically'
          : 'Disconnected'
      default:
        return 'Not connected'
    }
  })
</script>

<section class="card live" aria-live="polite">
  <div class="top">
    <div class="device">
      <span class="dot" class:on={connected}></span>
      <div>
        <strong>{app.deviceName || 'No scale'}</strong>
        <small>{app.deviceModel}{app.deviceModel && app.protocol ? ' · ' : ''}{app.protocol}</small>
      </div>
    </div>
    {#if app.battery !== undefined}
      <span class="badge">Battery {app.battery}%</span>
    {/if}
  </div>

  <div class="reading" class:stable={app.live?.stable}>
    <span class="value">{app.live ? toUnit(app.live.weightKg, unit).toFixed(1) : '--.-'}</span>
    <span class="unit">{unit}</span>
  </div>
  <p class="status">{statusText}</p>
  {#if app.notice && connected}
    <p class="notice" role="status">{app.notice}</p>
  {/if}

  <div class="actions">
    {#if connected}
      {#if !app.autoSave}
        <button class="primary" onclick={() => app.commit()} disabled={!app.live?.stable}>Save reading</button>
      {/if}
      <button onclick={() => app.disconnect()}>Disconnect</button>
    {:else if app.connection === 'disconnected' && app.deviceName}
      <button class="primary" onclick={() => app.reconnect()}>Reconnect</button>
      <button onclick={() => (app.step = 'connect')}>Choose another scale</button>
    {:else if app.connection !== 'connecting'}
      <button class="primary" onclick={() => (app.step = 'connect')}>Connect a scale</button>
    {/if}
  </div>
  <div class="toggles">
    <label><input type="checkbox" bind:checked={app.autoSave} /> Auto-save stable readings</label>
    <label><input type="checkbox" bind:checked={app.autoReconnect} /> Auto-reconnect</label>
  </div>
  {#if app.error}
    <div class="alert error" role="alert">{app.error}</div>
  {/if}
</section>

<style>
  .live {
    text-align: center;
  }
  .top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    text-align: left;
    gap: 12px;
  }
  .device {
    display: flex;
    gap: 10px;
    align-items: center;
  }
  .device small {
    display: block;
    color: var(--text);
    font-size: 0.8rem;
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--border);
    flex: none;
  }
  .dot.on {
    background: var(--good);
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--good) 25%, transparent);
  }
  .reading {
    margin: 24px 0 4px;
    color: var(--text);
    transition: color 0.2s;
    font-variant-numeric: tabular-nums;
  }
  .reading.stable {
    color: var(--text-h);
  }
  .value {
    font-size: clamp(3.5rem, 12vw, 6rem);
    font-weight: 600;
    letter-spacing: -2px;
    line-height: 1;
  }
  .unit {
    font-size: 1.5rem;
    margin-left: 6px;
  }
  .status {
    margin: 0 0 16px;
  }
  .notice {
    margin: -8px auto 16px;
    max-width: 44ch;
    padding: 8px 12px;
    border-radius: 10px;
    background: var(--accent-bg);
    color: var(--text-h);
    font-size: 0.9rem;
  }
  .actions {
    justify-content: center;
  }
  .toggles {
    display: flex;
    gap: 16px;
    justify-content: center;
    flex-wrap: wrap;
    font-size: 0.85rem;
    margin-top: 12px;
  }
</style>
