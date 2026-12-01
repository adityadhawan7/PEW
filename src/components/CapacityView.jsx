import { useState, useMemo } from 'react';
import PageView from './PageView.jsx';
import { buildCapacityPlan } from '../utils.js';

// ── Monthly capacity (full-page view) ──────────────────────
// Read-only "how many can I make in a month" per casting type, standalone (if you ran only that
// item). All the maths is buildCapacityPlan() in utils.js — this only renders it. Admin+supervisor.
export default function CapacityView({ castingTypes = [], machines = [], onBack }) {
  const [workingDays, setWorkingDays] = useState(26);
  const wd = Math.max(0, Number(workingDays) || 0);
  const plan = useMemo(() => buildCapacityPlan({ castingTypes, machines, workingDays: wd }), [castingTypes, machines, wd]);

  const items = [...plan.items].sort((a, b) => (b.monthlyCapacity ?? -1) - (a.monthlyCapacity ?? -1));

  return (
    <PageView title="Monthly capacity" onBack={onBack}>
      <p className="modal-note">
        The most of each item you could make in a month if you ran <b>only</b> that item — an upper bound per item.
        Each piece passes through every operation in its route; the slowest machine type (the bottleneck) caps it.
        CNC/VMC run two shifts a day, manual stations one. Scrap isn't netted out, and the figure uses each item's first route.
      </p>

      <div className="field" style={{ maxWidth: 220 }}>
        <label>Working days this month</label>
        <input className="mi" type="number" min="1" max="31" value={workingDays} onChange={e => setWorkingDays(e.target.value)} />
      </div>

      {plan.shared.length > 0 && (
        <div className="prod-entry" style={{ marginTop: '.5rem', borderColor: 'color-mix(in srgb, var(--warn) 40%, transparent)' }}>
          <div className="prod-entry-title" style={{ color: 'var(--warn)' }}>⚠ These machines are shared</div>
          <div style={{ fontSize: 12, color: 'var(--text2)', lineHeight: 1.6 }}>
            {plan.shared.map(s => `${s.machineType.toUpperCase()} (${s.count} items)`).join(' · ')} — because items share these machines, you <b>can't</b> hit every item's max at the same time. Treat each number as a standalone ceiling.
          </div>
        </div>
      )}

      {!items.length ? (
        <div className="empty" style={{ marginTop: '1rem' }}>No casting types yet — add them in Production jobs.</div>
      ) : (
        <div className="pj-list" style={{ marginTop: '1rem' }}>
          {items.map(it => (
            <div className="pj-row" key={it.id} style={{ alignItems: 'flex-start', gap: 10 }}>
              <div className="pj-info">
                <div className="pj-name">{it.name}</div>
                {it.monthlyCapacity != null ? (
                  <div className="pj-meta">
                    {it.bottleneck && (
                      <>limited by <b style={{ color: 'var(--text)' }}>{it.bottleneck.machineType.toUpperCase()}</b> · {it.bottleneck.machineCount} machine{it.bottleneck.machineCount === 1 ? '' : 's'} × {it.bottleneck.shiftsPerMachine} shift/day · for {it.bottleneck.ops.join(', ')}</>
                    )}
                  </div>
                ) : (
                  <div className="pj-meta" style={{ color: 'var(--danger)' }}>{it.issues[0]}</div>
                )}
                {it.monthlyCapacity != null && it.issues.length > 0 && (
                  <div className="pj-meta" style={{ color: 'var(--danger)' }}>{it.issues[0]}</div>
                )}
              </div>
              <div style={{ textAlign: 'right', flexShrink: 0 }}>
                <div style={{ fontSize: 22, fontWeight: 700, fontFamily: 'var(--mono)', color: it.monthlyCapacity ? 'var(--accent)' : 'var(--text3)' }}>
                  {it.monthlyCapacity != null ? it.monthlyCapacity.toLocaleString() : '—'}
                </div>
                <div style={{ fontSize: 10, color: 'var(--text3)', fontFamily: 'var(--mono)' }}>
                  {it.unit || 'pcs'}/month{it.perDay != null ? ` · ~${it.perDay}/day` : ''}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </PageView>
  );
}
