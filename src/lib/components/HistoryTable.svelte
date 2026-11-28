<script lang="ts">
  import { computeMetrics, toUnit, type Measurement } from '../health'
  import { app } from '../state.svelte'
  import { exportCsv, exportJson } from '../storage'

  const unit = $derived(app.profile.unit)
  const rows = $derived(
    [...app.measurements].reverse().map((m) => ({ m, x: computeMetrics(m, app.profile) })),
  )
  let fileInput: HTMLInputElement

  async function onImport(e: Event) {
    const file = (e.currentTarget as HTMLInputElement).files?.[0]
    if (!file) return
    try {
      const data = JSON.parse(await file.text()) as { measurements?: Measurement[] } | Measurement[]
      const list = Array.isArray(data) ? data : (data.measurements ?? [])
      app.importMeasurements(list)
    } catch {
      alert('Could not read that file. Import expects a JSON export from this page.')
    }
    fileInput.value = ''
  }

  function clearAll() {
    if (confirm(`Delete all ${app.measurements.length} saved measurements from this browser?`)) {
      app.clearMeasurements()
    }
  }
</script>

<section class="card">
  <div class="head">
    <h2>History <small>({app.measurements.length})</small></h2>
    <div class="actions">
      <button onclick={() => exportCsv(app.measurements, app.profile)} disabled={!app.measurements.length}>Export CSV</button>
      <button onclick={() => exportJson(app.measurements, app.profile)} disabled={!app.measurements.length}>Export JSON</button>
      <button onclick={() => fileInput.click()}>Import JSON</button>
      <input bind:this={fileInput} type="file" accept="application/json,.json" hidden onchange={onImport} />
      {#if app.measurements.length}
        <button class="danger" onclick={clearAll}>Clear</button>
      {/if}
    </div>
  </div>

  {#if rows.length}
    <div class="scroll">
      <table>
        <thead>
          <tr>
            <th>Date</th>
            <th class="n">Weight ({unit})</th>
            <th class="n">BMI</th>
            <th class="n">Body fat</th>
            <th class="n">Water</th>
            <th class="n">Muscle</th>
            <th class="n">Score</th>
            <th class="n">Impedance</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {#each rows as { m, x } (m.id)}
            <tr>
              <td>{new Date(m.timestamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</td>
              <td class="n">{toUnit(m.weightKg, unit).toFixed(1)}</td>
              <td class="n">{x.bmi.toFixed(1)}</td>
              <td class="n">{x.bodyFatPct !== undefined ? `${x.bodyFatPct.toFixed(1)}%${x.estimated ? '*' : ''}` : '—'}</td>
              <td class="n">{x.waterPct !== undefined ? `${x.waterPct.toFixed(1)}%` : '—'}</td>
              <td class="n">{x.scale ? toUnit(x.scale.muscleKg, unit).toFixed(1) : '—'}</td>
              <td class="n">{x.scale ? Math.round(x.scale.score) : '—'}</td>
              <td class="n">{m.impedance ? `${Math.round(m.impedance)} Ω` : '—'}</td>
              <td class="n">
                <button class="icon" title="Delete" aria-label="Delete measurement" onclick={() => app.deleteMeasurement(m.id)}>✕</button>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {:else}
    <p>Saved readings will appear here.</p>
  {/if}
</section>

<style>
  .head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
  }
  h2 small {
    font-weight: 400;
    font-size: 0.8rem;
  }
  .actions button {
    font-size: 0.8rem;
    padding: 6px 10px;
  }
  .scroll {
    overflow-x: auto;
    max-height: 420px;
    margin-top: 12px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.85rem;
  }
  th,
  td {
    padding: 8px;
    border-bottom: 1px solid var(--border);
    text-align: left;
    white-space: nowrap;
  }
  th {
    position: sticky;
    top: 0;
    background: var(--card);
    font-weight: 500;
    color: var(--text-h);
  }
  .n {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .icon {
    padding: 2px 8px;
    border: none;
    background: none;
  }
  .icon:hover {
    color: var(--danger);
  }
</style>
