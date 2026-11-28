<script lang="ts">
  import { app } from '../state.svelte'
</script>

<section class="card">
  <h2>Your profile</h2>
  <p class="hint">Used for BMI and body-composition estimates. Stored only in this browser.</p>
  <div class="grid">
    <label>
      Height (cm)
      <input
        type="number"
        min="80"
        max="250"
        value={app.profile.heightCm}
        onchange={(e) => app.updateProfile({ heightCm: +e.currentTarget.value || 170 })}
      />
    </label>
    <label>
      Age
      <input
        type="number"
        min="5"
        max="120"
        value={app.profile.age}
        onchange={(e) => app.updateProfile({ age: +e.currentTarget.value || 30 })}
      />
    </label>
    <label>
      Sex
      <select
        value={app.profile.sex}
        onchange={(e) => app.updateProfile({ sex: e.currentTarget.value as 'male' | 'female' })}
      >
        <option value="male">Male</option>
        <option value="female">Female</option>
      </select>
    </label>
    <label>
      Unit
      <select
        value={app.profile.unit}
        onchange={(e) => app.updateProfile({ unit: e.currentTarget.value as 'kg' | 'lb' })}
      >
        <option value="kg">kg</option>
        <option value="lb">lb</option>
      </select>
    </label>
  </div>
  <details class="advanced">
    <summary>Scale settings (8-electrode Arboleaf)</summary>
    <div class="grid">
      <label>
        Approx. weight (kg)
        <input
          type="number"
          min="20"
          max="300"
          step="0.1"
          value={app.profile.approxWeightKg}
          onchange={(e) => app.updateProfile({ approxWeightKg: +e.currentTarget.value || 75 })}
        />
      </label>
      <label>
        User slot
        <select
          value={app.profile.scaleSlot}
          onchange={(e) => app.updateProfile({ scaleSlot: +e.currentTarget.value })}
        >
          {#each [1, 2, 3, 4, 5, 6, 7, 8] as n (n)}<option value={n}>{n}</option>{/each}
        </select>
      </label>
      <label>
        User key
        <input
          type="number"
          min="1"
          max="9999"
          value={app.profile.scaleUserKey}
          onchange={(e) => app.updateProfile({ scaleUserKey: +e.currentTarget.value || 1000 })}
        />
      </label>
    </div>
    <p class="hint">
      The scale only starts a weigh-in near your last weight: it uses your latest saved reading, or the
      approximate weight above until there is one. The slot and key must match a user registered on the
      scale; the Arboleaf app uses key 1000. If the scale refuses slot 1, try slot 2.
    </p>
  </details>
</section>

<style>
  .advanced {
    margin-top: 14px;
    font-size: 0.9rem;
  }
  .advanced summary {
    cursor: pointer;
    color: var(--text-h);
    margin-bottom: 10px;
  }
  .hint {
    font-size: 0.85rem;
    margin-top: 0;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
    gap: 12px;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 0.85rem;
  }
</style>
