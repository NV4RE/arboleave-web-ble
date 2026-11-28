<script lang="ts">
  import { computeMetrics, formatWeight } from '../health'
  import { app } from '../state.svelte'

  const latest = $derived(app.measurements.at(-1))
  const m = $derived(latest ? computeMetrics(latest, app.profile) : null)
  const unit = $derived(app.profile.unit)
  const s = $derived(m?.scale)

  const SEGMENTS = [
    { name: 'Left arm', i: 0 },
    { name: 'Right arm', i: 2 },
    { name: 'Trunk', i: 8 },
    { name: 'Left leg', i: 4 },
    { name: 'Right leg', i: 6 },
  ]
</script>

<section class="card">
  <div class="head">
    <h2>Latest measurement</h2>
    {#if latest}
      <small>{new Date(latest.timestamp).toLocaleString()}</small>
    {/if}
  </div>
  {#if latest && m}
    {#if s}
      <div class="score">
        <div class="ring" style:--p={Math.max(0, Math.min(100, s.score))}>
          <span>{Math.round(s.score)}</span>
        </div>
        <div>
          <strong>Body score</strong>
          <p>
            Computed by the scale.
            {#if s.bodyAge}Body age {s.bodyAge}.{/if}
          </p>
        </div>
      </div>
    {/if}

    <div class="tiles">
      <div class="tile">
        <span class="label">Weight</span>
        <span class="v">{formatWeight(latest.weightKg, unit)}</span>
      </div>
      <div class="tile">
        <span class="label">BMI</span>
        <span class="v">{m.bmi.toFixed(1)}</span>
        <span class="sub">{m.bmiCategory}</span>
      </div>
      <div class="tile">
        <span class="label">Body fat{m.estimated ? '*' : ''}</span>
        <span class="v">{m.bodyFatPct !== undefined ? `${m.bodyFatPct.toFixed(1)}%` : '—'}</span>
        {#if m.fatMassKg !== undefined}<span class="sub">{formatWeight(m.fatMassKg, unit)}</span>{/if}
      </div>
      {#if s}
        <div class="tile">
          <span class="label">Muscle mass</span>
          <span class="v">{formatWeight(s.muscleKg, unit)}</span>
          <span class="sub">{s.musclePct.toFixed(1)}%</span>
        </div>
        <div class="tile">
          <span class="label">Skeletal muscle</span>
          <span class="v">{s.skeletalMusclePct.toFixed(1)}%</span>
        </div>
      {/if}
      <div class="tile">
        <span class="label">Lean mass{m.estimated ? '*' : ''}</span>
        <span class="v">{m.leanMassKg !== undefined ? formatWeight(m.leanMassKg, unit) : '—'}</span>
      </div>
      <div class="tile">
        <span class="label">Body water{m.estimated ? '*' : ''}</span>
        <span class="v">{m.waterPct !== undefined ? `${m.waterPct.toFixed(1)}%` : '—'}</span>
      </div>
      {#if s}
        <div class="tile">
          <span class="label">Visceral fat</span>
          <span class="v">{s.visceralFat}</span>
          <span class="sub">{s.visceralFat <= 9 ? 'Normal' : s.visceralFat <= 14 ? 'High' : 'Very high'}</span>
        </div>
        <div class="tile">
          <span class="label">Subcutaneous fat</span>
          <span class="v">{s.subcutaneousFatPct.toFixed(1)}%</span>
        </div>
        <div class="tile">
          <span class="label">Protein</span>
          <span class="v">{s.proteinPct.toFixed(1)}%</span>
        </div>
        <div class="tile">
          <span class="label">Bone mass</span>
          <span class="v">{formatWeight(s.boneKg, unit)}</span>
        </div>
      {/if}
      <div class="tile">
        <span class="label">BMR</span>
        <span class="v">{Math.round(m.bmrKcal)} kcal</span>
      </div>
      {#if latest.impedance && !s}
        <div class="tile">
          <span class="label">Impedance</span>
          <span class="v">{Math.round(latest.impedance)} Ω</span>
        </div>
      {/if}
    </div>

    {#if latest.segments}
      <details class="segments">
        <summary>Segment impedance (8-electrode)</summary>
        <table>
          <thead>
            <tr><th>Segment</th><th class="n">20 kHz</th><th class="n">100 kHz</th></tr>
          </thead>
          <tbody>
            {#each SEGMENTS as seg (seg.name)}
              <tr>
                <td>{seg.name}</td>
                <td class="n">{latest.segments.adjusted[seg.i].toFixed(1)} Ω</td>
                <td class="n">{latest.segments.adjusted[seg.i + 1].toFixed(1)} Ω</td>
              </tr>
            {/each}
          </tbody>
        </table>
        <p class="note">Values as corrected by the scale. Arms and legs are a few hundred ohm, the trunk a few tens.</p>
      </details>
    {/if}

    {#if s}
      <p class="note">Body composition measured and calculated by the scale (the same values the Arboleaf app shows).</p>
    {:else if m.estimated}
      <p class="note">
        * Estimated in the browser from impedance, height, sex and weight (Sun et al. 2003 BIA equations).
        Useful for trends; not a medical measurement.
      </p>
    {:else if m.bodyFatPct === undefined}
      <p class="note">
        No body composition yet. Stand barefoot on the pads and, on a scale with a handle, hold it with arms
        straight until the scale finishes.
      </p>
    {/if}
  {:else}
    <p>No measurements yet. Step on the scale once it's connected.</p>
  {/if}
</section>

<style>
  .head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 8px;
    flex-wrap: wrap;
  }
  .score {
    display: flex;
    gap: 16px;
    align-items: center;
    margin: 12px 0 4px;
  }
  .score p {
    margin: 2px 0 0;
    font-size: 0.85rem;
  }
  .ring {
    --p: 0;
    width: 72px;
    height: 72px;
    border-radius: 50%;
    background: conic-gradient(var(--accent) calc(var(--p) * 1%), var(--border) 0);
    display: grid;
    place-items: center;
    flex: none;
  }
  .ring span {
    width: 58px;
    height: 58px;
    border-radius: 50%;
    background: var(--card);
    display: grid;
    place-items: center;
    font-size: 1.4rem;
    font-weight: 700;
    color: var(--text-h);
    font-variant-numeric: tabular-nums;
  }
  .tiles {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
    gap: 12px;
    margin-top: 12px;
  }
  .tile {
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .label {
    font-size: 0.8rem;
  }
  .v {
    font-size: 1.35rem;
    font-weight: 600;
    color: var(--text-h);
    font-variant-numeric: tabular-nums;
  }
  .sub {
    font-size: 0.8rem;
  }
  .segments {
    margin-top: 14px;
    font-size: 0.9rem;
  }
  .segments summary {
    cursor: pointer;
    color: var(--text-h);
  }
  table {
    border-collapse: collapse;
    margin-top: 8px;
    min-width: 280px;
  }
  th,
  td {
    padding: 6px 10px;
    border-bottom: 1px solid var(--border);
    text-align: left;
  }
  th {
    font-weight: 500;
    color: var(--text-h);
  }
  .n {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .note {
    font-size: 0.8rem;
    margin-bottom: 0;
  }
</style>
