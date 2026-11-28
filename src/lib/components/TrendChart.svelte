<script lang="ts">
  import { toUnit } from '../health'
  import { app } from '../state.svelte'

  const RANGES = [
    { id: '7d', label: '7 days', days: 7 },
    { id: '30d', label: '30 days', days: 30 },
    { id: '90d', label: '90 days', days: 90 },
    { id: 'all', label: 'All', days: Infinity },
  ] as const
  let range = $state<(typeof RANGES)[number]['id']>('30d')

  let width = $state(600)
  const height = 220
  const pad = { top: 12, right: 16, bottom: 28, left: 44 }

  const unit = $derived(app.profile.unit)
  const points = $derived.by(() => {
    const days = RANGES.find((r) => r.id === range)!.days
    const from = Date.now() - days * 86_400_000
    return app.measurements
      .filter((m) => m.timestamp >= from)
      .map((m) => ({ t: m.timestamp, v: toUnit(m.weightKg, unit) }))
  })

  const scale = $derived.by(() => {
    if (!points.length) return null
    const ts = points.map((p) => p.t)
    const vs = points.map((p) => p.v)
    let t0 = Math.min(...ts)
    let t1 = Math.max(...ts)
    if (t0 === t1) {
      t0 -= 43_200_000
      t1 += 43_200_000
    }
    let v0 = Math.min(...vs)
    let v1 = Math.max(...vs)
    const span = Math.max(v1 - v0, 2)
    v0 = Math.floor(v0 - span * 0.15)
    v1 = Math.ceil(v1 + span * 0.15)
    const iw = Math.max(width - pad.left - pad.right, 10)
    const ih = height - pad.top - pad.bottom
    const x = (t: number) => pad.left + ((t - t0) / (t1 - t0)) * iw
    const y = (v: number) => pad.top + (1 - (v - v0) / (v1 - v0)) * ih
    const yTicks = Array.from({ length: 4 }, (_, i) => v0 + ((v1 - v0) * i) / 3)
    const xTicks = Array.from({ length: 4 }, (_, i) => t0 + ((t1 - t0) * i) / 3)
    return { x, y, yTicks, xTicks }
  })

  const path = $derived(
    scale ? points.map((p, i) => `${i ? 'L' : 'M'}${scale.x(p.t).toFixed(1)},${scale.y(p.v).toFixed(1)}`).join('') : '',
  )

  let hover = $state<number | null>(null)
  function onMove(e: PointerEvent) {
    if (!scale || !points.length) return
    const rect = (e.currentTarget as SVGElement).getBoundingClientRect()
    const mx = e.clientX - rect.left
    let best = 0
    let bestD = Infinity
    points.forEach((p, i) => {
      const d = Math.abs(scale.x(p.t) - mx)
      if (d < bestD) {
        bestD = d
        best = i
      }
    })
    hover = best
  }

  const fmtDate = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  const hp = $derived(hover !== null && scale ? points[hover] : null)
</script>

<section class="card">
  <div class="head">
    <h2>Weight trend <small>({unit})</small></h2>
    <div class="chips" role="group" aria-label="Time range">
      {#each RANGES as r (r.id)}
        <button class="chip" class:active={range === r.id} onclick={() => (range = r.id)}>{r.label}</button>
      {/each}
    </div>
  </div>

  <div class="chart" bind:clientWidth={width}>
    {#if points.length < 2 || !scale}
      <p class="empty">
        {points.length === 1 ? 'One reading in this range — the trend appears after the second.' : 'No readings in this range yet.'}
      </p>
    {:else}
      <svg
        {width}
        {height}
        role="img"
        aria-label="Weight over time"
        onpointermove={onMove}
        onpointerleave={() => (hover = null)}
      >
        {#each scale.yTicks as v (v)}
          <line class="grid" x1={pad.left} x2={width - pad.right} y1={scale.y(v)} y2={scale.y(v)} />
          <text class="axis" x={pad.left - 8} y={scale.y(v)} text-anchor="end" dominant-baseline="middle">{v.toFixed(0)}</text>
        {/each}
        {#each scale.xTicks as t, i (t)}
          <text class="axis" x={scale.x(t)} y={height - 8} text-anchor={i === 0 ? 'start' : i === 3 ? 'end' : 'middle'}>{fmtDate(t)}</text>
        {/each}
        <path class="line" d={path} />
        {#if points.length <= 60}
          {#each points as p (p.t)}
            <circle class="pt" cx={scale.x(p.t)} cy={scale.y(p.v)} r="3" />
          {/each}
        {/if}
        {#if hp}
          <line class="cross" x1={scale.x(hp.t)} x2={scale.x(hp.t)} y1={pad.top} y2={height - pad.bottom} />
          <circle class="hover-pt" cx={scale.x(hp.t)} cy={scale.y(hp.v)} r="5" />
        {/if}
      </svg>
      {#if hp}
        <div
          class="tooltip"
          style:left="{Math.min(Math.max(scale.x(hp.t), 70), width - 70)}px"
          style:top="{scale.y(hp.v) - 12}px"
        >
          <strong>{hp.v.toFixed(1)} {unit}</strong>
          <span>{new Date(hp.t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>
        </div>
      {/if}
    {/if}
  </div>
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
  .chips {
    display: flex;
    gap: 4px;
  }
  .chip {
    padding: 4px 10px;
    font-size: 0.8rem;
    border-radius: 999px;
  }
  .chip.active {
    background: var(--accent-bg);
    border-color: var(--accent-border);
    color: var(--text-h);
  }
  .chart {
    position: relative;
    margin-top: 12px;
    min-height: 220px;
  }
  svg {
    display: block;
    touch-action: none;
  }
  .grid {
    stroke: var(--border);
    stroke-width: 1;
  }
  .axis {
    fill: var(--text);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .line {
    fill: none;
    stroke: var(--accent);
    stroke-width: 2;
    stroke-linejoin: round;
    stroke-linecap: round;
  }
  .pt {
    fill: var(--accent);
    stroke: var(--card);
    stroke-width: 2;
  }
  .cross {
    stroke: var(--text);
    stroke-width: 1;
    stroke-dasharray: 3 3;
  }
  .hover-pt {
    fill: var(--accent);
    stroke: var(--card);
    stroke-width: 2;
  }
  .tooltip {
    position: absolute;
    transform: translate(-50%, -100%);
    background: var(--card);
    border: 1px solid var(--border);
    box-shadow: var(--shadow);
    border-radius: 8px;
    padding: 6px 10px;
    font-size: 0.8rem;
    pointer-events: none;
    display: flex;
    flex-direction: column;
    white-space: nowrap;
  }
  .tooltip strong {
    color: var(--text-h);
  }
  .empty {
    text-align: center;
    padding: 80px 0;
    margin: 0;
  }
</style>
