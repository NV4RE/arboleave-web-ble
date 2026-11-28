<script lang="ts">
  import ConnectPanel from './lib/components/ConnectPanel.svelte'
  import HistoryTable from './lib/components/HistoryTable.svelte'
  import Instructions from './lib/components/Instructions.svelte'
  import LiveReading from './lib/components/LiveReading.svelte'
  import MetricsPanel from './lib/components/MetricsPanel.svelte'
  import PacketLog from './lib/components/PacketLog.svelte'
  import ProfileForm from './lib/components/ProfileForm.svelte'
  import TrendChart from './lib/components/TrendChart.svelte'
  import { app, type Step } from './lib/state.svelte'

  const steps: { id: Step; label: string }[] = [
    { id: 'intro', label: 'Instructions' },
    { id: 'connect', label: 'Connect' },
    { id: 'collect', label: 'Collect data' },
  ]
  const current = $derived(steps.findIndex((s) => s.id === app.step))
</script>

<header>
  <div class="brand">
    <span class="logo" aria-hidden="true">⚖</span>
    <div>
      <h1>Scale Bridge</h1>
      <small>Your smart scale, straight to your browser — no vendor app, no cloud.</small>
    </div>
  </div>
  <nav aria-label="Progress">
    <ol>
      {#each steps as s, i (s.id)}
        <li class:done={i < current} class:active={i === current}>
          <button class="step" onclick={() => (app.step = s.id)} aria-current={i === current ? 'step' : undefined}>
            <span class="num">{i < current ? '✓' : i + 1}</span>{s.label}
          </button>
        </li>
      {/each}
    </ol>
  </nav>
</header>

<main>
  {#if app.step === 'intro'}
    <Instructions />
  {:else if app.step === 'connect'}
    <ConnectPanel />
  {:else}
    <div class="layout">
      <div class="col">
        <LiveReading />
        <ProfileForm />
      </div>
      <div class="col">
        <MetricsPanel />
        <TrendChart />
      </div>
    </div>
    <HistoryTable />
    <PacketLog />
  {/if}
</main>

<footer>
  Data is stored locally in this browser. Body-composition values are estimates and not medical advice.
</footer>

<style>
  header {
    max-width: 1100px;
    margin: 0 auto;
    padding: 24px 20px 8px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 16px;
  }
  .brand {
    display: flex;
    gap: 12px;
    align-items: center;
  }
  .logo {
    font-size: 1.6rem;
    width: 48px;
    height: 48px;
    border-radius: 12px;
    background: var(--accent-bg);
    color: var(--accent);
    display: grid;
    place-items: center;
  }
  h1 {
    margin: 0;
    font-size: 1.35rem;
  }
  header small {
    font-size: 0.85rem;
  }
  nav ol {
    list-style: none;
    display: flex;
    gap: 4px;
    margin: 0;
    padding: 0;
  }
  .step {
    border: none;
    background: none;
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 0.85rem;
    padding: 6px 10px;
  }
  .num {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    border: 1px solid var(--border);
    display: grid;
    place-items: center;
    font-size: 0.75rem;
  }
  li.active .step {
    color: var(--text-h);
    font-weight: 600;
  }
  li.active .num,
  li.done .num {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--on-accent);
  }
  main {
    max-width: 1100px;
    margin: 0 auto;
    padding: 12px 20px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .layout {
    display: grid;
    grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
    gap: 16px;
  }
  .col {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  @media (max-width: 860px) {
    .layout {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  footer {
    text-align: center;
    font-size: 0.8rem;
    padding: 24px 20px 40px;
  }
</style>
