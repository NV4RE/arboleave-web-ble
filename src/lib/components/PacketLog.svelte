<script lang="ts">
  import { app } from '../state.svelte'

  let open = $state(false)
  let box = $state<HTMLDivElement>()

  $effect(() => {
    void app.log.length
    if (open && box) box.scrollTop = box.scrollHeight
  })

  let rawHex = $state('')
  let autoChecksum = $state(true)
  let sendError = $state('')
  async function sendRaw(e: SubmitEvent) {
    e.preventDefault()
    sendError = ''
    try {
      await app.sendHex(rawHex, autoChecksum)
    } catch (err) {
      sendError = (err as Error).message
    }
  }

  function copy() {
    const text = app.log
      .map((e) => `${new Date(e.t).toISOString()} ${e.dir.toUpperCase()} ${e.message}${e.hex ? ` | ${e.hex}` : ''}`)
      .join('\n')
    void navigator.clipboard.writeText(text)
  }
</script>

<section class="card">
  <details bind:open>
    <summary>
      <h2>Bluetooth packet log <small>({app.log.length})</small></h2>
    </summary>
    <p class="hint">
      Raw traffic between the browser and the scale. If your scale connects but no weight appears,
      copy this log — it's what's needed to add support for a new model.
    </p>
    <div class="actions">
      <button onclick={copy} disabled={!app.log.length}>Copy log</button>
      <button onclick={() => (app.log = [])} disabled={!app.log.length}>Clear log</button>
    </div>
    <form class="send" onsubmit={sendRaw}>
      <input
        bind:value={rawHex}
        placeholder="Send hex to scale, e.g. 22 06 ff 00 03"
        aria-label="Hex bytes to send"
        spellcheck="false"
      />
      <label><input type="checkbox" bind:checked={autoChecksum} /> append checksum</label>
      <button type="submit" disabled={app.connection !== 'connected' || !rawHex.trim()}>Send</button>
    </form>
    {#if sendError}<div class="alert error">{sendError}</div>{/if}
    <div class="log" bind:this={box}>
      {#each app.log as e, i (i)}
        <div class="row {e.dir}">
          <span class="t">{new Date(e.t).toLocaleTimeString()}</span>
          <span class="d">{e.dir}</span>
          <span class="m">{e.message}</span>
          {#if e.hex}<code>{e.hex}</code>{/if}
        </div>
      {:else}
        <div class="row">No traffic yet.</div>
      {/each}
    </div>
  </details>
</section>

<style>
  summary {
    cursor: pointer;
    list-style: none;
  }
  summary::-webkit-details-marker {
    display: none;
  }
  summary h2::before {
    content: '▸ ';
    color: var(--text);
  }
  details[open] summary h2::before {
    content: '▾ ';
  }
  summary h2 {
    margin: 0;
  }
  h2 small {
    font-weight: 400;
    font-size: 0.8rem;
  }
  .hint {
    font-size: 0.85rem;
  }
  .send {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
    margin-top: 12px;
    font-size: 0.85rem;
  }
  .send input:not([type]) {
    flex: 1;
    min-width: 220px;
    font-family: var(--mono);
    font-size: 0.85rem;
  }
  .log {
    margin-top: 12px;
    max-height: 320px;
    overflow: auto;
    font-family: var(--mono);
    font-size: 0.75rem;
    background: var(--code-bg);
    border-radius: 8px;
    padding: 8px;
  }
  .row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    padding: 2px 0;
  }
  .t {
    opacity: 0.6;
  }
  .d {
    width: 3.5em;
    text-transform: uppercase;
    font-weight: 600;
  }
  .rx .d {
    color: var(--accent);
  }
  .tx .d {
    color: var(--good);
  }
  .error {
    color: var(--danger);
  }
  code {
    color: var(--text-h);
    background: none;
    padding: 0;
  }
</style>
