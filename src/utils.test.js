import { describe, it, expect } from 'vitest';
import { calcOtPay, computeShiftCompletionUpdate, wipKey, computeShiftPay, computeOperatorDayPay, orderDueState, applyDispatchToOrder, maintenanceDueDate, maintenanceDueState, aggregateDailyOutput, aggregateMachineEff, aggregateOperatorPerf, aggregateDefects, aggregateBreakdowns, aggregateMaintCost, aggregateFoundryScore, daysInMonth, finishedOnHand, bomLineAvailable, maxBuildable, computeAssemblyShiftUpdate, assemblyWipKey, operatorAssignments, attentionSummary, paidSundays, attendanceDaysInMonth, workedDaysInMonth, adjustmentTotalsForMonth, productionOtHoursForMonth, manualOtHoursForMonth, salarySheetDue, buildSalarySheetCsv, monthLabel, isActiveEmployee, employedDuring, wipInProcess, buildProductionPlan, buildCapacityPlan } from './utils.js';

describe('calcOtPay', () => {
  it('returns zero when produced is at or below target', () => {
    expect(calcOtPay(100, 100, 12.5, 500)).toEqual({ otHours: 0, otPay: 0 });
    expect(calcOtPay(90, 100, 12.5, 500)).toEqual({ otHours: 0, otPay: 0 });
  });

  it('returns zero when there is no rate per hour', () => {
    expect(calcOtPay(120, 100, 0, 500)).toEqual({ otHours: 0, otPay: 0 });
    expect(calcOtPay(120, 100, null, 500)).toEqual({ otHours: 0, otPay: 0 });
  });

  it('returns zero when there is no daily wage', () => {
    expect(calcOtPay(120, 100, 12.5, 0)).toEqual({ otHours: 0, otPay: 0 });
  });

  it('computes OT hours and pay for units produced above target', () => {
    // 20 extra units at 12.5 units/hour = 1.6 OT hours.
    // Hourly rate = 500/8 = 62.5. OT pay = 1.6 * 62.5 = 100.
    const result = calcOtPay(120, 100, 12.5, 500);
    expect(result.otHours).toBeCloseTo(1.6, 2);
    expect(result.otPay).toBeCloseTo(100, 2);
  });
});

// A casting type with a route: fixed(1) -> fixed(2) -> floating(3,4) -> fixed(5).
function makeCastingType() {
  return {
    id: 1,
    name: 'Shaft Blank',
    unit: 'pcs',
    rawBalance: 100,
    lowThreshold: 10,
    nodes: [
      { nodeId: 1, name: 'Rough turn', machineType: 'lathe', target: 100, ratePerHour: 12.5, shiftHours: 8 },
      { nodeId: 2, name: 'Drill', machineType: 'drilling', target: 100, ratePerHour: 12.5, shiftHours: 8 },
      { nodeId: 3, name: 'Mill A', machineType: 'milling', target: 50, ratePerHour: 6.25, shiftHours: 8 },
      { nodeId: 4, name: 'Mill B', machineType: 'milling', target: 50, ratePerHour: 6.25, shiftHours: 8 },
      { nodeId: 5, name: 'Final inspect', machineType: 'assembly', target: 100, ratePerHour: 12.5, shiftHours: 8 },
    ],
    routes: [{
      routeId: 1,
      name: 'Standard',
      steps: [
        { type: 'fixed', nodeId: 1 },
        { type: 'fixed', nodeId: 2 },
        { type: 'floating', nodeIds: [3, 4] },
        { type: 'fixed', nodeId: 5 },
      ],
    }],
  };
}

describe('computeShiftCompletionUpdate', () => {
  it('bails out with ok:false when nodeId is not in the route', () => {
    const ct = makeCastingType();
    const route = ct.routes[0];
    const result = computeShiftCompletionUpdate([ct], {}, {
      ct, route, nodeId: 999, machineName: 'CNC-1',
      consumed: 10, total: 8, newPieces: 8, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    expect(result).toEqual({ ok: false });
  });

  it('first step: pulls from raw stock, pushes output to the next fixed step', () => {
    const ct = makeCastingType();
    const route = ct.routes[0];
    const result = computeShiftCompletionUpdate([ct], {}, {
      ct, route, nodeId: 1, machineName: 'LTH-1',
      consumed: 10, total: 8, newPieces: 8, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    expect(result.ok).toBe(true);
    expect(result.updatedTypes[0].rawBalance).toBe(90); // 100 - 10
    expect(result.updatedWip[wipKey(1, 2)]).toBe(8); // pushed to node 2, the next fixed step
    expect(result.updatedWip[wipKey(1, 'entered')]).toBe(10); // cumulative counter, keyed off consumed
    expect(result.logEntries).toHaveLength(1);
    expect(result.logEntries[0]).toMatchObject({ type: 'out', qty: 10, itemId: 1, machine: 'LTH-1' });
  });

  it('middle fixed step: decrements its own input WIP, pushes to the next step (floating gate)', () => {
    const ct = makeCastingType();
    const route = ct.routes[0];
    const wip = { [wipKey(1, 2)]: 20 };
    const result = computeShiftCompletionUpdate([ct], wip, {
      ct, route, nodeId: 2, machineName: 'DRL-1',
      consumed: 10, total: 8, newPieces: 8, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    expect(result.ok).toBe(true);
    expect(result.updatedWip[wipKey(1, 2)]).toBe(10); // 20 - 10
    expect(result.updatedWip[wipKey(1, 'gate:3')]).toBe(8); // pushed into the floating group's gate
  });

  it('last fixed step: decrements input WIP, writes no forward WIP', () => {
    const ct = makeCastingType();
    const route = ct.routes[0];
    const wip = { [wipKey(1, 5)]: 15 };
    const result = computeShiftCompletionUpdate([ct], wip, {
      ct, route, nodeId: 5, machineName: 'ASM-1',
      consumed: 10, total: 9, newPieces: 9, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    expect(result.ok).toBe(true);
    expect(result.updatedWip[wipKey(1, 5)]).toBe(5); // 15 - 10
    // No other WIP keys should have been touched (besides the 'finished' cumulative counter) —
    // nothing comes after the last step in the live pool graph.
    expect(Object.keys(result.updatedWip).sort()).toEqual([wipKey(1, 5), wipKey(1, 'finished')].sort());
    expect(result.updatedWip[wipKey(1, 'finished')]).toBe(9); // total good output at the last step
  });

  it('floating group, partial release: gate and downstream WIP stay untouched until every node catches up', () => {
    const ct = makeCastingType();
    const route = ct.routes[0];
    const wip = {
      [wipKey(1, 'gate:3')]: 20,
      [wipKey(1, 'floatdone:3:3')]: 5,
      [wipKey(1, 'floatdone:3:4')]: 5, // node 4 hasn't done this round yet
      [wipKey(1, 'floatreleased:gate:3')]: 5,
    };
    const result = computeShiftCompletionUpdate([ct], wip, {
      ct, route, nodeId: 3, machineName: 'MIL-1',
      consumed: 3, total: 3, newPieces: 3, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    expect(result.ok).toBe(true);
    expect(result.updatedWip[wipKey(1, 'floatdone:3:3')]).toBe(8); // 5 + 3, node 3's own count moved
    expect(result.updatedWip[wipKey(1, 'floatdone:3:4')]).toBe(5); // node 4 untouched
    expect(result.updatedWip[wipKey(1, 'gate:3')]).toBe(20); // gate pool unchanged — node 4 is the bottleneck
    expect(result.updatedWip[wipKey(1, 'floatreleased:gate:3')]).toBe(5); // nothing newly released
    expect(result.updatedWip[wipKey(1, 5)]).toBeUndefined(); // nothing pushed downstream
  });

  it('floating group, full release: once every node catches up, the gate shrinks and pushes forward', () => {
    const ct = makeCastingType();
    const route = ct.routes[0];
    const wip = {
      [wipKey(1, 'gate:3')]: 20,
      [wipKey(1, 'floatdone:3:3')]: 8, // node 3 already ahead
      [wipKey(1, 'floatdone:3:4')]: 5, // node 4 about to catch up
      [wipKey(1, 'floatreleased:gate:3')]: 5,
    };
    const result = computeShiftCompletionUpdate([ct], wip, {
      ct, route, nodeId: 4, machineName: 'MIL-2',
      consumed: 5, total: 5, newPieces: 5, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    expect(result.ok).toBe(true);
    expect(result.updatedWip[wipKey(1, 'floatdone:3:4')]).toBe(10); // 5 + 5
    // min(done3=8, done4=10) = 8; already released 5, so 3 newly released.
    expect(result.updatedWip[wipKey(1, 'floatreleased:gate:3')]).toBe(8);
    expect(result.updatedWip[wipKey(1, 'gate:3')]).toBe(17); // 20 - 3
    expect(result.updatedWip[wipKey(1, 5)]).toBe(3); // newly released pieces pushed to the next (last) step
  });

  it('logs defect entries for scrapped casting/machining defects without affecting WIP math', () => {
    const ct = makeCastingType();
    const route = ct.routes[0];
    const result = computeShiftCompletionUpdate([ct], {}, {
      ct, route, nodeId: 1, machineName: 'LTH-1',
      consumed: 10, total: 8, newPieces: 8, reworkPieces: 0, castingDefects: 1, machiningDefects: 2,
    });
    expect(result.ok).toBe(true);
    const defectEntries = result.logEntries.filter(e => e.type === 'defect');
    expect(defectEntries).toHaveLength(2);
    expect(defectEntries).toEqual(expect.arrayContaining([
      expect.objectContaining({ qty: 1, stageLabel: expect.stringContaining('Casting defect') }),
      expect.objectContaining({ qty: 2, stageLabel: expect.stringContaining('Machining defect') }),
    ]));
    expect(result.updatedWip[wipKey(1, 'scrapped')]).toBe(3); // 1 casting + 2 machining defects
  });
});

// The real-world route this feature was built for: Bore-Face-OD(3) -> Milling(4) -> Side
// Drill(8) -> Balance(9), a strict fixed backbone, with Drill Tap(6)/Spot Face(7) as a
// side-track that unlocks after Bore-Face-OD (step 0) and must both clear before Balance
// (step 3).
function makeSideTrackCastingType() {
  return {
    id: 1,
    name: 'PP 330 3L',
    unit: 'pcs',
    rawBalance: 1000,
    lowThreshold: 10,
    nodes: [
      { nodeId: 3, name: 'Bore-Face-OD', machineType: 'cnc', target: 100, ratePerHour: 12.5, shiftHours: 8 },
      { nodeId: 4, name: 'Milling', machineType: 'milling', target: 100, ratePerHour: 12.5, shiftHours: 8 },
      { nodeId: 6, name: 'Drill Tap', machineType: 'drilling', target: 100, ratePerHour: 12.5, shiftHours: 8 },
      { nodeId: 7, name: 'Spot Face', machineType: 'drilling', target: 100, ratePerHour: 12.5, shiftHours: 8 },
      { nodeId: 8, name: 'Side Drill', machineType: 'vmc', target: 100, ratePerHour: 12.5, shiftHours: 8 },
      { nodeId: 9, name: 'Balance', machineType: 'assembly', target: 100, ratePerHour: 12.5, shiftHours: 8 },
    ],
    routes: [{
      routeId: 2,
      name: 'Direct to CNC',
      steps: [
        { type: 'fixed', nodeId: 3 },
        { type: 'fixed', nodeId: 4 },
        { type: 'fixed', nodeId: 8 },
        { type: 'fixed', nodeId: 9 },
      ],
      sideTracks: [
        { nodeIds: [6, 7], unlocksAfterStepIndex: 0, joinsBeforeStepIndex: 3 },
      ],
    }],
  };
}

describe('computeShiftCompletionUpdate — side-tracks', () => {
  it('bails out with ok:false when two side-tracks join before the same step', () => {
    const ct = makeSideTrackCastingType();
    const route = { ...ct.routes[0], sideTracks: [
      { nodeIds: [6, 7], unlocksAfterStepIndex: 0, joinsBeforeStepIndex: 3 },
      { nodeIds: [10, 11], unlocksAfterStepIndex: 1, joinsBeforeStepIndex: 3 },
    ]};
    const result = computeShiftCompletionUpdate([ct], {}, {
      ct, route, nodeId: 3, machineName: 'CNC-1',
      consumed: 10, total: 8, newPieces: 8, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    expect(result).toEqual({ ok: false });
  });

  it('bails out with ok:false when a side-track has an out-of-range joinsBeforeStepIndex', () => {
    const ct = makeSideTrackCastingType();
    const route = { ...ct.routes[0], sideTracks: [
      { nodeIds: [6, 7], unlocksAfterStepIndex: 0, joinsBeforeStepIndex: 99 },
    ]};
    const result = computeShiftCompletionUpdate([ct], {}, {
      ct, route, nodeId: 3, machineName: 'CNC-1',
      consumed: 10, total: 8, newPieces: 8, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    expect(result).toEqual({ ok: false });
  });

  it('the unlock step pushes output to BOTH the next backbone step AND the side-track gate', () => {
    const ct = makeSideTrackCastingType();
    const route = ct.routes[0];
    const result = computeShiftCompletionUpdate([ct], {}, {
      ct, route, nodeId: 3, machineName: 'CNC-2', // Bore-Face-OD, step 0, the unlock point
      consumed: 20, total: 20, newPieces: 20, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    expect(result.ok).toBe(true);
    expect(result.updatedTypes[0].rawBalance).toBe(980); // 1000 - 20
    expect(result.updatedWip[wipKey(1, 4)]).toBe(20); // ordinary next-step push, to Milling
    expect(result.updatedWip[wipKey(1, 'gate:6')]).toBe(20); // ALSO seeded into the side-track's gate
  });

  it('side-track siblings racing: gate stays put until both members catch up (same semantics as an in-sequence floating group)', () => {
    const ct = makeSideTrackCastingType();
    const route = ct.routes[0];
    const wip = { [wipKey(1, 'gate:6')]: 20 };
    const result = computeShiftCompletionUpdate([ct], wip, {
      ct, route, nodeId: 6, machineName: 'DRL-1', // Drill Tap only; Spot Face hasn't run
      consumed: 8, total: 8, newPieces: 8, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    expect(result.ok).toBe(true);
    expect(result.updatedWip[wipKey(1, 'floatdone:6:6')]).toBe(8);
    expect(result.updatedWip[wipKey(1, 'gate:6')]).toBe(20); // untouched — Spot Face is the bottleneck
    expect(result.updatedWip[wipKey(1, 'tracksarrived:6:9')]).toBeUndefined(); // nothing released toward the join yet
    expect(result.updatedWip[wipKey(1, 9)]).toBeUndefined();
  });

  it('walkthrough 1 — fixed chain races ahead of the side-track; the join banks the excess in chainarrived, releasing only what both sides have cleared', () => {
    const ct = makeSideTrackCastingType();
    const route = ct.routes[0];

    // Step 0 (Bore-Face-OD): 20 pieces, feeding both Milling and the side-track gate.
    let r = computeShiftCompletionUpdate([ct], {}, {
      ct, route, nodeId: 3, machineName: 'CNC-2',
      consumed: 20, total: 20, newPieces: 20, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    expect(r.ok).toBe(true);
    let wip = r.updatedWip;

    // Step 1 (Milling): consumes 20, produces 18 good.
    r = computeShiftCompletionUpdate([ct], wip, {
      ct, route, nodeId: 4, machineName: 'MILL-1',
      consumed: 20, total: 18, newPieces: 18, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    expect(r.ok).toBe(true);
    wip = r.updatedWip;
    expect(wip[wipKey(1, 8)]).toBe(18); // pushed to Side Drill (step 2), ordinary fixed push

    // Step 2 (Side Drill, the step right before the join): consumes 18, produces 17 good.
    // This is steps[joinsBeforeStepIndex-1], so its output goes to chainarrived, not straight to Balance.
    r = computeShiftCompletionUpdate([ct], wip, {
      ct, route, nodeId: 8, machineName: 'VMC-1',
      consumed: 18, total: 17, newPieces: 17, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    expect(r.ok).toBe(true);
    wip = r.updatedWip;
    expect(wip[wipKey(1, 'chainarrived:9')]).toBe(17);
    expect(wip[wipKey(1, 9)]).toBeUndefined(); // Balance gets nothing yet — side-track hasn't released anything

    // Drill Tap: 5 pieces. Spot Face hasn't run — nothing releases yet.
    r = computeShiftCompletionUpdate([ct], wip, {
      ct, route, nodeId: 6, machineName: 'DRL-1',
      consumed: 5, total: 5, newPieces: 5, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    expect(r.ok).toBe(true);
    wip = r.updatedWip;
    expect(wip[wipKey(1, 9)]).toBeUndefined();

    // Spot Face: 3 pieces. min(doneTap=5, doneFace=3) = 3 -> 3 newly released to the side-track's
    // track-side counter -> join recomputes: min(chainarrived=17, tracksarrived=3) = 3.
    r = computeShiftCompletionUpdate([ct], wip, {
      ct, route, nodeId: 7, machineName: 'DRL-2',
      consumed: 3, total: 3, newPieces: 3, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    expect(r.ok).toBe(true);
    wip = r.updatedWip;
    expect(wip[wipKey(1, 'gate:6')]).toBe(17); // 20 - 3 released
    expect(wip[wipKey(1, 'tracksarrived:6:9')]).toBe(3);
    expect(wip[wipKey(1, 'chainarrived:9')]).toBe(17); // unchanged — still remembers 14 more pieces banked, waiting
    expect(wip[wipKey(1, 9)]).toBe(3); // exactly 3 pieces ready for Balance — nothing lost, nothing double-counted
  });

  it('walkthrough 2 — side-track races ahead of the fixed chain; the join withholds everything until the chain catches up', () => {
    const ct = makeSideTrackCastingType();
    const route = ct.routes[0];

    // Seed the side-track gate as if Bore-Face-OD already ran (50 available), but Milling/Side
    // Drill have NOT run yet — chainarrived stays at 0.
    let wip = { [wipKey(1, 'gate:6')]: 50 };

    // Drill Tap then Spot Face both fully process 50 pieces.
    let r = computeShiftCompletionUpdate([ct], wip, {
      ct, route, nodeId: 6, machineName: 'DRL-1',
      consumed: 50, total: 50, newPieces: 50, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    expect(r.ok).toBe(true);
    wip = r.updatedWip;
    r = computeShiftCompletionUpdate([ct], wip, {
      ct, route, nodeId: 7, machineName: 'DRL-2',
      consumed: 50, total: 50, newPieces: 50, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    expect(r.ok).toBe(true);
    wip = r.updatedWip;

    expect(wip[wipKey(1, 'tracksarrived:6:9')]).toBe(50); // side-track fully released its side
    expect(wip[wipKey(1, 9)]).toBeUndefined(); // but Balance gets NOTHING — chainarrived is still 0
    expect(wip[wipKey(1, 'chainarrived:9')]).toBeUndefined();
  });

  it('a side-track member logging defects increments the scrapped counter, same as an ordinary backbone step', () => {
    const ct = makeSideTrackCastingType();
    const route = ct.routes[0];
    const wip = { [wipKey(1, 'gate:6')]: 20 };
    const result = computeShiftCompletionUpdate([ct], wip, {
      ct, route, nodeId: 6, machineName: 'DRL-1',
      consumed: 8, total: 6, newPieces: 6, reworkPieces: 0, castingDefects: 1, machiningDefects: 1,
    });
    expect(result.ok).toBe(true);
    expect(result.updatedWip[wipKey(1, 'scrapped')]).toBe(2);
  });

  it('conservation holds end to end: entered - finished - scrapped matches physical reality through a full side-track sequence', () => {
    const ct = makeSideTrackCastingType();
    const route = ct.routes[0];

    // Bore-Face-OD: 20 in, 20 good (feeds both Milling and the side-track gate).
    let r = computeShiftCompletionUpdate([ct], {}, {
      ct, route, nodeId: 3, machineName: 'CNC-2',
      consumed: 20, total: 20, newPieces: 20, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    let wip = r.updatedWip;
    expect(wip[wipKey(1, 'entered')]).toBe(20);

    // Milling: consumes 20, 2 scrapped, 18 good forward.
    r = computeShiftCompletionUpdate([ct], wip, {
      ct, route, nodeId: 4, machineName: 'MILL-1',
      consumed: 20, total: 18, newPieces: 18, reworkPieces: 0, castingDefects: 0, machiningDefects: 2,
    });
    wip = r.updatedWip;
    expect(wip[wipKey(1, 'scrapped')]).toBe(2);

    // Side Drill: consumes 18, all 18 good, banked in chainarrived (side-track hasn't caught up).
    r = computeShiftCompletionUpdate([ct], wip, {
      ct, route, nodeId: 8, machineName: 'VMC-1',
      consumed: 18, total: 18, newPieces: 18, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    wip = r.updatedWip;

    // Drill Tap then Spot Face both fully clear all 20 (the full gate, not just the 18 that
    // survived Milling — this is the known "scrap on one branch isn't propagated to the other
    // branch's pool" limitation flagged in computeShiftCompletionUpdate's header comment).
    r = computeShiftCompletionUpdate([ct], wip, {
      ct, route, nodeId: 6, machineName: 'DRL-1',
      consumed: 20, total: 20, newPieces: 20, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    wip = r.updatedWip;
    r = computeShiftCompletionUpdate([ct], wip, {
      ct, route, nodeId: 7, machineName: 'DRL-2',
      consumed: 20, total: 20, newPieces: 20, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    wip = r.updatedWip;
    // Join releases min(chainarrived=18, tracksarrived=20) = 18 to Balance.
    expect(wip[wipKey(1, 9)]).toBe(18);

    // Balance (the last step): consumes all 18, all good — finished.
    r = computeShiftCompletionUpdate([ct], wip, {
      ct, route, nodeId: 9, machineName: 'ASM-1',
      consumed: 18, total: 18, newPieces: 18, reworkPieces: 0, castingDefects: 0, machiningDefects: 0,
    });
    wip = r.updatedWip;

    expect(wip[wipKey(1, 'entered')]).toBe(20);
    expect(wip[wipKey(1, 'finished')]).toBe(18);
    expect(wip[wipKey(1, 'scrapped')]).toBe(2);
    // entered - finished - scrapped = 0: everything that left raw stock has either finished or
    // been scrapped — no pieces unaccounted for once the whole batch clears the route.
    expect(wip[wipKey(1, 'entered')] - wip[wipKey(1, 'finished')] - wip[wipKey(1, 'scrapped')]).toBe(0);
  });
});

// A minimal wage_log entry — facts only, no money (see computeShiftPay in utils.js).
function makeEntry(over={}) {
  return {
    id: 'wl_1', alertId: 1, date: '2026-07-05', username: 'operator1', operatorName: 'Operator 1',
    machine: 'CNC 1', machineId: 'CNC-1', shiftKey: 'day', job: 'PP 330 3L',
    produced: 100, target: 100, ratePerHour: 12.5, status: 'ok',
    reason: null, decisionNote: null, decidedBy: null,
    ...over,
  };
}

describe('computeShiftPay', () => {
  it('above target: full wage plus OT exactly matching calcOtPay', () => {
    const entry = makeEntry({ produced: 140, target: 100 });
    const result = computeShiftPay(entry, 500);
    const expected = calcOtPay(140, 100, 12.5, 500);
    expect(result.basePay).toBe(500);
    expect(result.otHours).toBe(expected.otHours);
    expect(result.otPay).toBe(expected.otPay); // 40/12.5 h × 62.5 = 200 = 40% of wage
    expect(result.pending).toBe(false);
  });

  it('exactly at target: full wage, zero OT', () => {
    const result = computeShiftPay(makeEntry(), 500);
    expect(result).toEqual({ basePay: 500, otHours: 0, otPay: 0, pending: false });
  });

  it('below target, pending review: proportional pay, flagged pending', () => {
    const result = computeShiftPay(makeEntry({ produced: 80, target: 100, status: 'pending' }), 500);
    expect(result.basePay).toBe(400); // 80% of 500
    expect(result.otPay).toBe(0);
    expect(result.pending).toBe(true);
  });

  it('below target, approved: full wage (legit reason), not pending', () => {
    const result = computeShiftPay(makeEntry({ produced: 80, target: 100, status: 'approved' }), 500);
    expect(result).toEqual({ basePay: 500, otHours: 0, otPay: 0, pending: false });
  });

  it('below target, disapproved: proportional pay, not pending', () => {
    const result = computeShiftPay(makeEntry({ produced: 80, target: 100, status: 'disapproved' }), 500);
    expect(result).toEqual({ basePay: 400, otHours: 0, otPay: 0, pending: false });
  });

  it('missing ratePerHour: full base above target but OT silently zero', () => {
    const result = computeShiftPay(makeEntry({ produced: 140, target: 100, ratePerHour: null }), 500);
    expect(result.basePay).toBe(500);
    expect(result.otPay).toBe(0);
  });

  it('setup-day regression: adjusted target must NOT change the OT rate', () => {
    // Setup ate 2 of 8 hours: target adjusted 100 -> 75 at rate 12.5/h. Producing 85 means
    // 10 extra pieces = 0.8 OT hours = 0.8 × (500/8) = 50.
    // The naive (extra/target)×wage formula would give 10/75×500 = 66.67 — wrong, which is
    // exactly why wage_log snapshots ratePerHour instead of deriving from the target.
    const result = computeShiftPay(makeEntry({ produced: 85, target: 75, ratePerHour: 12.5 }), 500);
    expect(result.basePay).toBe(500);
    expect(result.otHours).toBeCloseTo(0.8, 2);
    expect(result.otPay).toBeCloseTo(50, 2);
  });

  it('target 0 counts as met: full wage, no crash', () => {
    const result = computeShiftPay(makeEntry({ produced: 0, target: 0, ratePerHour: null }), 500);
    expect(result.basePay).toBe(500);
    expect(result.pending).toBe(false);
  });

  it('proportional pay rounds to 2 decimals', () => {
    const result = computeShiftPay(makeEntry({ produced: 33, target: 100, status: 'disapproved' }), 500);
    expect(result.basePay).toBe(165);
  });
});

describe('computeOperatorDayPay', () => {
  it('production, two shifts (one with OT, one approved shortfall): totals exceed one daily wage', () => {
    const entries = [
      makeEntry({ produced: 140, target: 100 }),                          // 500 + 200 OT
      makeEntry({ id: 'wl_2', alertId: 2, produced: 60, target: 100, status: 'approved' }), // 500
    ];
    const result = computeOperatorDayPay({ entries, attendanceStatus: 'present', dailyWage: 500, wageType: 'production' });
    expect(result.basePay).toBe(1000);
    expect(result.otPay).toBe(200);
    expect(result.total).toBe(1200);
    expect(result.pendingCount).toBe(0);
    expect(result.source).toBe('production');
  });

  it('production, no shifts: attendance fallback present/half/absent/unmarked', () => {
    const base = { entries: [], dailyWage: 500, wageType: 'production' };
    expect(computeOperatorDayPay({ ...base, attendanceStatus: 'present' }).total).toBe(500);
    expect(computeOperatorDayPay({ ...base, attendanceStatus: 'half' }).total).toBe(250);
    expect(computeOperatorDayPay({ ...base, attendanceStatus: 'absent' }).total).toBe(0);
    expect(computeOperatorDayPay({ ...base, attendanceStatus: undefined }).total).toBe(0);
    expect(computeOperatorDayPay({ ...base, attendanceStatus: 'present' }).source).toBe('attendance');
  });

  it('production, shifts exist: entries win over a half-day attendance mark', () => {
    const result = computeOperatorDayPay({
      entries: [makeEntry()], attendanceStatus: 'half', dailyWage: 500, wageType: 'production',
    });
    expect(result.total).toBe(500); // full shift pay, half-day mark ignored
    expect(result.source).toBe('production');
  });

  it('production, single pending shortfall: proportional total with pendingCount 1', () => {
    const result = computeOperatorDayPay({
      entries: [makeEntry({ produced: 80, target: 100, status: 'pending' })],
      attendanceStatus: 'present', dailyWage: 500, wageType: 'production',
    });
    expect(result.total).toBe(400);
    expect(result.pendingCount).toBe(1);
  });

  it('daily type with production entries: attendance base kept, only OT added (legacy math)', () => {
    const result = computeOperatorDayPay({
      entries: [makeEntry({ produced: 140, target: 100 })],
      attendanceStatus: 'present', dailyWage: 500, wageType: 'daily',
    });
    expect(result.basePay).toBe(500);  // from attendance, NOT replaced by shift pay
    expect(result.otPay).toBe(200);
    expect(result.total).toBe(700);
    expect(result.source).toBe('attendance');
  });

  it('missing wageType behaves exactly like daily', () => {
    const args = { entries: [makeEntry({ produced: 140, target: 100 })], attendanceStatus: 'present', dailyWage: 500 };
    expect(computeOperatorDayPay({ ...args, wageType: undefined })).toEqual(computeOperatorDayPay({ ...args, wageType: 'daily' }));
  });

  it('daily, completed shift but attendance UNMARKED: base still paid (a shift proves the day)', () => {
    const result = computeOperatorDayPay({
      entries: [makeEntry({ produced: 140, target: 100 })],
      attendanceStatus: undefined, dailyWage: 500, wageType: 'daily',
    });
    expect(result.basePay).toBe(500); // inferred present, not ₹0
    expect(result.otPay).toBe(200);
    expect(result.total).toBe(700);
  });

  it('monthly, completed shift but attendance UNMARKED: base still paid', () => {
    const result = computeOperatorDayPay({
      entries: [makeEntry({ produced: 140, target: 100 })],
      attendanceStatus: undefined, monthlySalary: 30000, wageType: 'monthly', date: '2026-06-15', // June = 30 days -> 1000/day
    });
    expect(result.basePay).toBe(1000);
    expect(result.otPay).toBe(400); // 40 extra units / (100/8) rate... see makeEntry ratePerHour
    expect(result.total).toBe(1400);
  });

  it('explicit absent still wins over a completed shift (no base)', () => {
    const result = computeOperatorDayPay({
      entries: [makeEntry({ produced: 140, target: 100 })],
      attendanceStatus: 'absent', dailyWage: 500, wageType: 'daily',
    });
    expect(result.basePay).toBe(0); // deliberate absent respected
    expect(result.otPay).toBe(200);
  });

  it('daily, absent, no entries: zero', () => {
    const result = computeOperatorDayPay({ entries: [], attendanceStatus: 'absent', dailyWage: 500, wageType: 'daily' });
    expect(result.total).toBe(0);
  });
});

// A two-line customer order (see the Orders section in CLAUDE.md for the shape).
function makeOrder(over={}) {
  return {
    id: 100, customer: 'Sharma Pumps', poRef: 'PO-77', notes: '', createdDate: '2026-07-01',
    dueDate: '2026-07-10', createdBy: 'Admin', status: 'open',
    items: [
      { castingTypeId: 1, qty: 100, dispatched: 0 },
      { castingTypeId: 2, qty: 50, dispatched: 0 },
    ],
    ...over,
  };
}

describe('orderDueState', () => {
  it('far-future due date on an open order is ok', () => {
    expect(orderDueState(makeOrder({ dueDate: '2026-07-30' }), '2026-07-05')).toBe('ok');
  });

  it('exactly leadDays away is dueSoon (inclusive)', () => {
    expect(orderDueState(makeOrder({ dueDate: '2026-07-08' }), '2026-07-05')).toBe('dueSoon');
  });

  it('due today is dueSoon, not overdue', () => {
    expect(orderDueState(makeOrder({ dueDate: '2026-07-05' }), '2026-07-05')).toBe('dueSoon');
  });

  it('past the due date is overdue', () => {
    expect(orderDueState(makeOrder({ dueDate: '2026-07-04' }), '2026-07-05')).toBe('overdue');
  });

  it('completed and cancelled orders have no due state', () => {
    expect(orderDueState(makeOrder({ status: 'completed', dueDate: '2026-07-01' }), '2026-07-05')).toBe(null);
    expect(orderDueState(makeOrder({ status: 'cancelled', dueDate: '2026-07-01' }), '2026-07-05')).toBe(null);
  });
});

describe('applyDispatchToOrder', () => {
  it('partial dispatch increments the right line and keeps the order open', () => {
    const [o] = applyDispatchToOrder([makeOrder()], 100, 1, 30);
    expect(o.items[0].dispatched).toBe(30);
    expect(o.items[1].dispatched).toBe(0);
    expect(o.status).toBe('open');
  });

  it('multi-line: one line full but the other short keeps the order open; both full completes it', () => {
    let orders = applyDispatchToOrder([makeOrder()], 100, 1, 100);
    expect(orders[0].status).toBe('open'); // line 2 still 0/50
    orders = applyDispatchToOrder(orders, 100, 2, 50);
    expect(orders[0].status).toBe('completed');
  });

  it('over-dispatch records the real shipped amount and completes the line', () => {
    const single = makeOrder({ items: [{ castingTypeId: 1, qty: 100, dispatched: 90 }] });
    const [o] = applyDispatchToOrder([single], 100, 1, 25);
    expect(o.items[0].dispatched).toBe(115); // reality, not clamped
    expect(o.status).toBe('completed');
  });

  it('a casting type not on the order leaves everything unchanged', () => {
    const input = [makeOrder()];
    const result = applyDispatchToOrder(input, 100, 999, 10);
    expect(result[0]).toBe(input[0]); // same reference — untouched
  });

  it('other orders in the array are untouched', () => {
    const other = makeOrder({ id: 200, customer: 'Other Co' });
    const result = applyDispatchToOrder([makeOrder(), other], 100, 1, 10);
    expect(result[1]).toBe(other);
  });
});

describe('maintenanceDueDate / maintenanceDueState', () => {
  const sched = (over={}) => ({ id: 1, machineId: 'MIL-1', title: 'Coolant change', intervalDays: 30, lastDoneDate: '2026-06-01', ...over });

  it('due date is lastDoneDate + intervalDays, crossing month boundaries', () => {
    expect(maintenanceDueDate(sched())).toBe('2026-07-01'); // 1 Jun + 30d
    expect(maintenanceDueDate(sched({ lastDoneDate: '2026-12-15', intervalDays: 30 }))).toBe('2027-01-14'); // year boundary
  });

  it('just done: state is ok', () => {
    expect(maintenanceDueState(sched({ lastDoneDate: '2026-07-05' }), '2026-07-06')).toBe('ok'); // due 4 Aug
  });

  it('exactly 7 days before due: dueSoon (inclusive lead)', () => {
    // due = 2026-07-13, today = 2026-07-06 → 7 days out
    expect(maintenanceDueState(sched({ lastDoneDate: '2026-06-13' }), '2026-07-06')).toBe('dueSoon');
  });

  it('due today: dueSoon, not overdue', () => {
    expect(maintenanceDueState(sched({ lastDoneDate: '2026-06-06' }), '2026-07-06')).toBe('dueSoon');
  });

  it('past due: overdue', () => {
    expect(maintenanceDueState(sched({ lastDoneDate: '2026-05-01' }), '2026-07-06')).toBe('overdue'); // was due 31 May
  });

  it('missing lastDoneDate: no due state', () => {
    expect(maintenanceDueState(sched({ lastDoneDate: null }), '2026-07-06')).toBe(null);
  });
});

describe('analytics aggregations', () => {
  const wl = (over={}) => ({ date: '2026-07-05', username: 'op1', operatorName: 'Operator 1', machine: 'CNC 1', machineId: 'CNC-1', produced: 100, target: 100, status: 'ok', ...over });

  it('aggregateDailyOutput zero-fills missing days and sums same-day entries', () => {
    const rows = aggregateDailyOutput([wl(), wl({ produced: 50, target: 100 }), wl({ date: '2026-07-07', produced: 80 })], '2026-07-04', '2026-07-07');
    expect(rows).toHaveLength(4);
    expect(rows[0]).toEqual({ date: '2026-07-04', produced: 0, target: 0 });   // zero-filled
    expect(rows[1]).toEqual({ date: '2026-07-05', produced: 150, target: 200 }); // summed
    expect(rows[3].produced).toBe(80);
  });

  it('aggregateMachineEff groups by machine with a zero-target guard', () => {
    const rows = aggregateMachineEff([wl(), wl({ produced: 120 }), wl({ machineId: 'VMC-1', machine: 'VMC 1', produced: 5, target: 0 })], '2026-07-01', '2026-07-31');
    const cnc = rows.find(r => r.machineId === 'CNC-1');
    expect(cnc.shifts).toBe(2);
    expect(cnc.eff).toBe(110); // 220/200
    expect(rows.find(r => r.machineId === 'VMC-1').eff).toBe(0); // target 0 → guard, no NaN
  });

  it('aggregateOperatorPerf counts every below-target shift as a shortfall, however it was decided', () => {
    const rows = aggregateOperatorPerf([
      wl(), wl({ status: 'pending', produced: 80 }), wl({ status: 'approved', produced: 70 }), wl({ status: 'disapproved', produced: 60 }),
    ], '2026-07-01', '2026-07-31');
    expect(rows[0].shifts).toBe(4);
    expect(rows[0].shortfalls).toBe(3); // 'ok' doesn't count
  });

  it('aggregateDefects excludes finished-goods dispatch rows from consumption', () => {
    const rows = aggregateDefects([
      { date: '2026-07-05', type: 'out', itemId: 1, itemName: 'PP 330 3L', qty: 100, stageLabel: 'Direct to CNC · Milling' },
      { date: '2026-07-05', type: 'out', itemId: 1, itemName: 'PP 330 3L', qty: 40, stageLabel: 'Finished goods dispatch' },
    ], '2026-07-01', '2026-07-31');
    expect(rows[0].consumed).toBe(100); // the 40 dispatched pieces are not production
  });

  it('aggregateDefects splits casting vs machining faults and computes the rate', () => {
    const rows = aggregateDefects([
      { date: '2026-07-05', type: 'out', itemId: 1, itemName: 'PP 330 3L', qty: 200, stageLabel: 'Direct to CNC · Milling' },
      { date: '2026-07-05', type: 'defect', itemId: 1, itemName: 'PP 330 3L', qty: 6, stageLabel: 'Direct to CNC · Milling · Casting defect' },
      { date: '2026-07-06', type: 'defect', itemId: 1, itemName: 'PP 330 3L', qty: 4, stageLabel: 'Direct to CNC · Milling · Machining defect' },
    ], '2026-07-01', '2026-07-31');
    expect(rows[0].castingDefects).toBe(6);
    expect(rows[0].machiningDefects).toBe(4);
    expect(rows[0].rate).toBe(5); // 10/200 = 5%
  });

  it('aggregateDefects: defects with no consumption in range still appear, rate guarded to 0', () => {
    const rows = aggregateDefects([
      { date: '2026-07-05', type: 'defect', itemId: 2, itemName: 'Other', qty: 3, stageLabel: 'R · N · Casting defect' },
    ], '2026-07-01', '2026-07-31');
    expect(rows[0].castingDefects).toBe(3);
    expect(rows[0].rate).toBe(0);
  });

  it('aggregateBreakdowns filters to breakdown alerts within range, Pareto-sorted', () => {
    const rows = aggregateBreakdowns([
      { date: '2026-07-05', data: { category: 'breakdown', machine: 'CNC 1' } },
      { date: '2026-07-06', data: { category: 'breakdown', machine: 'CNC 1' } },
      { date: '2026-07-06', data: { category: 'breakdown', machine: 'VMC 1' } },
      { date: '2026-07-06', data: { category: 'production', machine: 'CNC 1' } }, // not a breakdown
      { date: '2026-06-01', data: { category: 'breakdown', machine: 'CNC 1' } },  // out of range
    ], '2026-07-01', '2026-07-31');
    expect(rows).toEqual([{ machine: 'CNC 1', count: 2 }, { machine: 'VMC 1', count: 1 }]);
  });

  it('aggregateMaintCost sums costs, tallying null-cost entries without adding money', () => {
    const rows = aggregateMaintCost([
      { date: '2026-07-05', machineId: 'MIL-1', machineName: 'Milling M/C 1', cost: 800 },
      { date: '2026-07-06', machineId: 'MIL-1', machineName: 'Milling M/C 1', cost: null },
    ], '2026-07-01', '2026-07-31');
    expect(rows[0].entries).toBe(2);
    expect(rows[0].cost).toBe(800);
  });
});

describe('aggregateFoundryScore', () => {
  // stock_log is stored newest-first — fixtures below follow that convention because the
  // "latest in-entry wins" attribution takes the FIRST 'in' row it sees per itemId.
  it('attributes defects to the supplier on the LATEST stock-in for that casting type', () => {
    const rows = aggregateFoundryScore([
      { date: '2026-07-06', type: 'defect', itemId: 1, itemName: 'PP 330 3L', qty: 2, stageLabel: 'R · N · Casting defect' },
      { date: '2026-07-05', type: 'in', itemId: 1, itemName: 'PP 330 3L', qty: 100, supplier: 'New Foundry' },   // latest
      { date: '2026-06-01', type: 'in', itemId: 1, itemName: 'PP 330 3L', qty: 100, supplier: 'Old Foundry' },  // superseded
    ], '2026-07-01', '2026-07-31');
    const newF = rows.find(r => r.supplier === 'New Foundry');
    expect(newF.castingDefects).toBe(2);
    expect(rows.find(r => r.supplier === 'Old Foundry')).toBeUndefined(); // no in-range activity of its own
  });

  it('aggregates multiple casting types from one foundry into a single row, machining defects excluded', () => {
    const rows = aggregateFoundryScore([
      { date: '2026-07-05', type: 'in', itemId: 1, itemName: 'PP 330 3L', qty: 100, supplier: 'Sharma Castings' },
      { date: '2026-07-05', type: 'in', itemId: 2, itemName: 'PP 440', qty: 50, supplier: 'Sharma Castings' },
      { date: '2026-07-06', type: 'out', itemId: 1, itemName: 'PP 330 3L', qty: 80, stageLabel: 'R · Milling' },
      { date: '2026-07-06', type: 'out', itemId: 2, itemName: 'PP 440', qty: 20, stageLabel: 'R · Milling' },
      { date: '2026-07-06', type: 'defect', itemId: 1, itemName: 'PP 330 3L', qty: 4, stageLabel: 'R · N · Casting defect' },
      { date: '2026-07-06', type: 'defect', itemId: 2, itemName: 'PP 440', qty: 1, stageLabel: 'R · N · Casting defect' },
      { date: '2026-07-06', type: 'defect', itemId: 1, itemName: 'PP 330 3L', qty: 9, stageLabel: 'R · N · Machining defect' }, // ours, not theirs
    ], '2026-07-01', '2026-07-31');
    expect(rows).toHaveLength(1);
    expect(rows[0].supplied).toBe(150);
    expect(rows[0].castingDefects).toBe(5); // machining defect NOT counted
    expect(rows[0].processed).toBe(100);
    expect(rows[0].rate).toBe(5); // 5/100
    expect(rows[0].castingTypes.sort()).toEqual(['PP 330 3L', 'PP 440']);
  });

  it('rate guards to 0 when nothing was processed in range', () => {
    const rows = aggregateFoundryScore([
      { date: '2026-07-05', type: 'in', itemId: 1, itemName: 'PP 330 3L', qty: 100, supplier: 'Sharma Castings' },
    ], '2026-07-01', '2026-07-31');
    expect(rows[0].rate).toBe(0);
    expect(rows[0].supplied).toBe(100);
  });

  it('blank supplier lands in the (unspecified) bucket', () => {
    const rows = aggregateFoundryScore([
      { date: '2026-07-05', type: 'in', itemId: 1, itemName: 'PP 330 3L', qty: 100, supplier: '' },
      { date: '2026-07-06', type: 'defect', itemId: 1, itemName: 'PP 330 3L', qty: 2, stageLabel: 'R · N · Casting defect' },
    ], '2026-07-01', '2026-07-31');
    expect(rows[0].supplier).toBe('(unspecified)');
    expect(rows[0].castingDefects).toBe(2);
  });

  it('normalizes supplier names: " Foo " and "foo" are one row with first-seen display casing', () => {
    const rows = aggregateFoundryScore([
      { date: '2026-07-06', type: 'in', itemId: 1, itemName: 'PP 330 3L', qty: 50, supplier: ' Foo ' },  // newest first → display casing
      { date: '2026-07-05', type: 'in', itemId: 1, itemName: 'PP 330 3L', qty: 50, supplier: 'foo' },
    ], '2026-07-01', '2026-07-31');
    expect(rows).toHaveLength(1);
    expect(rows[0].supplier).toBe('Foo');
    expect(rows[0].supplied).toBe(100);
  });
});

describe('daysInMonth', () => {
  it('handles 31-day and 30-day months', () => {
    expect(daysInMonth('2026-07-15')).toBe(31); // July
    expect(daysInMonth('2026-04-01')).toBe(30); // April
  });
  it('handles February in a non-leap and a leap year', () => {
    expect(daysInMonth('2026-02-10')).toBe(28); // 2026 not a leap year
    expect(daysInMonth('2024-02-10')).toBe(29); // 2024 is a leap year
  });
});

describe('computeOperatorDayPay — monthly salary', () => {
  it('present day pays monthlySalary / daysInMonth for that date', () => {
    // July 2026 has 31 days.
    const result = computeOperatorDayPay({ entries: [], attendanceStatus: 'present', monthlySalary: 31000, wageType: 'monthly', date: '2026-07-15' });
    expect(result.basePay).toBe(1000);
    expect(result.source).toBe('attendance');
  });

  it('half day pays half the effective daily rate', () => {
    const result = computeOperatorDayPay({ entries: [], attendanceStatus: 'half', monthlySalary: 31000, wageType: 'monthly', date: '2026-07-15' });
    expect(result.basePay).toBe(500);
  });

  it('absent day pays nothing', () => {
    const result = computeOperatorDayPay({ entries: [], attendanceStatus: 'absent', monthlySalary: 31000, wageType: 'monthly', date: '2026-07-15' });
    expect(result.basePay).toBe(0);
  });

  it('overtime on a monthly-salary day matches calcOtPay at the same effective rate', () => {
    const effectiveDaily = 31000 / 31; // 1000
    const entry = { produced: 140, target: 100, ratePerHour: 12.5, status: 'ok' };
    const result = computeOperatorDayPay({ entries: [entry], attendanceStatus: 'present', monthlySalary: 31000, wageType: 'monthly', date: '2026-07-15' });
    const expectedOt = calcOtPay(140, 100, 12.5, effectiveDaily).otPay;
    expect(result.otPay).toBeCloseTo(expectedOt, 2);
    expect(result.basePay).toBe(1000);
  });

  it('missing monthlySalary pays 0 without crashing', () => {
    const result = computeOperatorDayPay({ entries: [], attendanceStatus: 'present', wageType: 'monthly', date: '2026-07-15' });
    expect(result.basePay).toBe(0);
  });

  it('proration sanity check: 2 present days out of a 30-day, ₹30,000 month sum to exactly ₹2,000', () => {
    const day = () => computeOperatorDayPay({ entries: [], attendanceStatus: 'present', monthlySalary: 30000, wageType: 'monthly', date: '2026-04-05' }).basePay; // April = 30 days
    expect(day() + day()).toBe(2000);
  });
});


// ── Assembly / BOM production ────────────────────────────────
// A casting type stub — finishedOnHand/bomLineAvailable only need id/name/unit, no nodes/routes.
function makeCT(id, name, unit='pcs') { return { id, name, unit }; }
function makePC(id, name, balance, vendor='Acme Vendor') { return { id, name, unit:'pcs', vendor, lowThreshold:10, balance }; }
function makeAssemblyModel(bom, over={}) {
  return { id: 500, name: 'Pump Assembly A', unit: 'pcs', target: 20, ratePerHour: 2.5, shiftHours: 8, bom, ...over };
}

describe('finishedOnHand', () => {
  it('is finished - dispatched - assembled, floored at 0', () => {
    const wip = { [wipKey(1,'finished')]: 100, [wipKey(1,'dispatched')]: 20, [wipKey(1,'assembled')]: 15 };
    expect(finishedOnHand(wip, 1)).toBe(65);
  });

  it('regression: matches the old 2-term formula when assembled is 0', () => {
    const wip = { [wipKey(1,'finished')]: 100, [wipKey(1,'dispatched')]: 40 };
    expect(finishedOnHand(wip, 1)).toBe(60);
  });

  it('floors at 0 rather than going negative', () => {
    const wip = { [wipKey(1,'finished')]: 10, [wipKey(1,'dispatched')]: 5, [wipKey(1,'assembled')]: 20 };
    expect(finishedOnHand(wip, 1)).toBe(0);
  });
});

describe('bomLineAvailable / maxBuildable', () => {
  const castingTypes = [makeCT(1,'Plate'), makeCT(2,'Cover')];
  const purchasedComponents = [makePC(10,'Lever kit',48), makePC(11,'Spring kit',12)];
  const wip = { [wipKey(1,'finished')]: 40, [wipKey(2,'finished')]: 35 };

  it('casting-kind line reads finishedOnHand; purchased-kind line reads balance directly', () => {
    expect(bomLineAvailable(castingTypes, purchasedComponents, wip, { kind:'casting', itemId:1, qty:1 })).toBe(40);
    expect(bomLineAvailable(castingTypes, purchasedComponents, wip, { kind:'purchased', itemId:10, qty:1 })).toBe(48);
  });

  it('the limiting line across a mixed casting+purchased BOM determines maxBuildable', () => {
    const bom = [
      { kind:'casting', itemId:1, qty:1 },   // 40 available / 1 = 40
      { kind:'casting', itemId:2, qty:1 },   // 35 available / 1 = 35
      { kind:'purchased', itemId:10, qty:1 },// 48 available / 1 = 48
      { kind:'purchased', itemId:11, qty:1 },// 12 available / 1 = 12  <- limiting
    ];
    expect(maxBuildable(castingTypes, purchasedComponents, wip, bom)).toBe(12);
  });

  it('a zero-qty line is guarded (no divide-by-zero)', () => {
    const bom = [{ kind:'casting', itemId:1, qty:0 }];
    expect(maxBuildable(castingTypes, purchasedComponents, wip, bom)).toBe(0);
  });

  it('an empty BOM cannot build anything', () => {
    expect(maxBuildable(castingTypes, purchasedComponents, wip, [])).toBe(0);
  });
});

describe('computeAssemblyShiftUpdate', () => {
  const castingTypes = [makeCT(1,'Plate'), makeCT(2,'Cover')];
  const bom = [
    { kind:'casting', itemId:1, qty:1 },
    { kind:'casting', itemId:2, qty:1 },
    { kind:'purchased', itemId:10, qty:1 },
    { kind:'purchased', itemId:11, qty:2 },
  ];
  const model = makeAssemblyModel(bom);

  it('full BOM consumption success: right counters, right stock_log shape', () => {
    const purchasedComponents = [makePC(10,'Lever kit',50), makePC(11,'Spring kit',50)];
    const wip = { [wipKey(1,'finished')]: 40, [wipKey(2,'finished')]: 40 };
    const result = computeAssemblyShiftUpdate(castingTypes, purchasedComponents, wip, {
      model, machineName:'ASM-1', consumed:10, total:10, newPieces:10, reworkPieces:0, defects:0,
    });
    expect(result.ok).toBe(true);
    expect(result.updatedWip[wipKey(1,'assembled')]).toBe(10);
    expect(result.updatedWip[wipKey(2,'assembled')]).toBe(10);
    expect(result.updatedComponents.find(p=>p.id===10).balance).toBe(40); // 50 - 10*1
    expect(result.updatedComponents.find(p=>p.id===11).balance).toBe(30); // 50 - 10*2
    expect(result.updatedWip[assemblyWipKey(model.id,'finished')]).toBe(10);
    expect(result.logEntries.filter(e=>e.stageLabel.includes('Consumed by assembly'))).toHaveLength(4);
  });

  it('insufficient stock on a casting-kind line blocks the whole build, nothing touched', () => {
    const purchasedComponents = [makePC(10,'Lever kit',50), makePC(11,'Spring kit',50)];
    const wip = { [wipKey(1,'finished')]: 5, [wipKey(2,'finished')]: 40 }; // Plate short
    const result = computeAssemblyShiftUpdate(castingTypes, purchasedComponents, wip, {
      model, machineName:'ASM-1', consumed:10, total:10, newPieces:10, reworkPieces:0, defects:0,
    });
    expect(result.ok).toBe(false);
    expect(result.shortages.some(s=>s.kind==='casting'&&s.itemId===1)).toBe(true);
  });

  it('insufficient stock on a purchased-kind line blocks the build; purchasedComponents untouched', () => {
    const purchasedComponents = [makePC(10,'Lever kit',3), makePC(11,'Spring kit',50)]; // Lever kit short
    const wip = { [wipKey(1,'finished')]: 40, [wipKey(2,'finished')]: 40 };
    const result = computeAssemblyShiftUpdate(castingTypes, purchasedComponents, wip, {
      model, machineName:'ASM-1', consumed:10, total:10, newPieces:10, reworkPieces:0, defects:0,
    });
    expect(result.ok).toBe(false);
    expect(result.shortages.some(s=>s.kind==='purchased'&&s.itemId===10)).toBe(true);
  });

  it('reports ALL short lines at once, not just the first', () => {
    const purchasedComponents = [makePC(10,'Lever kit',1), makePC(11,'Spring kit',1)];
    const wip = { [wipKey(1,'finished')]: 1, [wipKey(2,'finished')]: 40 };
    const result = computeAssemblyShiftUpdate(castingTypes, purchasedComponents, wip, {
      model, machineName:'ASM-1', consumed:10, total:10, newPieces:10, reworkPieces:0, defects:0,
    });
    expect(result.ok).toBe(false);
    expect(result.shortages.length).toBeGreaterThanOrEqual(3); // Plate, Lever kit, Spring kit all short
  });

  it('defects increment the scrapped counter and log a defect row; shortage check uses the full consumed figure', () => {
    const purchasedComponents = [makePC(10,'Lever kit',50), makePC(11,'Spring kit',50)];
    const wip = { [wipKey(1,'finished')]: 12, [wipKey(2,'finished')]: 12 }; // exactly enough for consumed=12
    const result = computeAssemblyShiftUpdate(castingTypes, purchasedComponents, wip, {
      model, machineName:'ASM-1', consumed:12, total:10, newPieces:10, reworkPieces:0, defects:2,
    });
    expect(result.ok).toBe(true);
    expect(result.updatedWip[wipKey(1,'assembled')]).toBe(12); // consumed, not just total
    expect(result.updatedWip[assemblyWipKey(model.id,'scrapped')]).toBe(2);
    expect(result.logEntries.some(e=>e.type==='defect'&&e.qty===2)).toBe(true);
  });

  it('assembly-model-id / casting-type-id collision: the asm: prefix keeps their counters independent', () => {
    // Same numeric id (1) used for both a casting type and the assembly model.
    const collidingModel = makeAssemblyModel([{ kind:'purchased', itemId:10, qty:1 }], { id: 1 });
    const purchasedComponents = [makePC(10,'Lever kit',50)];
    const wip = {};
    const result = computeAssemblyShiftUpdate(castingTypes, purchasedComponents, wip, {
      model: collidingModel, machineName:'ASM-1', consumed:5, total:5, newPieces:5, reworkPieces:0, defects:0,
    });
    expect(result.ok).toBe(true);
    // The assembly's own 'finished' counter lives under 'asm:1:finished' — completely distinct
    // from wipKey(1,'finished'), which belongs to casting type id 1 and is untouched.
    expect(result.updatedWip[assemblyWipKey(1,'finished')]).toBe(5);
    expect(result.updatedWip[wipKey(1,'finished')]).toBeUndefined();
  });
});

describe('applyDispatchToOrder — itemType', () => {
  it('assembly-kind line dispatches correctly when itemType is assembly', () => {
    const order = makeOrder({ items: [{ itemType:'assembly', assemblyModelId: 500, qty: 20, dispatched: 0 }] });
    const [o] = applyDispatchToOrder([order], 100, 500, 8, 'assembly');
    expect(o.items[0].dispatched).toBe(8);
    expect(o.status).toBe('open');
  });

  it('an assembly dispatch does not match a casting-kind line with the same numeric id', () => {
    const order = makeOrder(); // items use castingTypeId 1 and 2, no itemType field
    const result = applyDispatchToOrder([order], 100, 1, 10, 'assembly');
    expect(result[0]).toBe(order); // untouched — no assembly-kind line to match
  });
});

describe('isPipelineExit exclusion — assembly consumption', () => {
  it('aggregateDefects excludes "Consumed by assembly" rows from the consumed sum', () => {
    const rows = aggregateDefects([
      { date: '2026-07-05', type: 'out', itemId: 1, itemName: 'Plate', qty: 100, stageLabel: 'Direct route · Milling' },
      { date: '2026-07-05', type: 'out', itemId: 1, itemName: 'Plate', qty: 40, stageLabel: 'Consumed by assembly · Pump Assembly A' },
    ], '2026-07-01', '2026-07-31');
    expect(rows[0].consumed).toBe(100); // the 40 consumed-by-assembly pieces are not production
  });

  it('aggregateFoundryScore excludes "Consumed by assembly" rows from the processed sum', () => {
    const rows = aggregateFoundryScore([
      { date: '2026-07-05', type: 'in', itemId: 1, itemName: 'Plate', qty: 200, supplier: 'Sharma Castings' },
      { date: '2026-07-06', type: 'out', itemId: 1, itemName: 'Plate', qty: 100, stageLabel: 'Direct route · Milling' },
      { date: '2026-07-06', type: 'out', itemId: 1, itemName: 'Plate', qty: 40, stageLabel: 'Consumed by assembly · Pump Assembly A' },
    ], '2026-07-01', '2026-07-31');
    expect(rows[0].processed).toBe(100);
  });

  it('existing "Finished goods dispatch" exclusion still holds', () => {
    const rows = aggregateDefects([
      { date: '2026-07-05', type: 'out', itemId: 1, itemName: 'Plate', qty: 100, stageLabel: 'Direct route · Milling' },
      { date: '2026-07-05', type: 'out', itemId: 1, itemName: 'Plate', qty: 30, stageLabel: 'Finished goods dispatch' },
    ], '2026-07-01', '2026-07-31');
    expect(rows[0].consumed).toBe(100);
  });
});

describe('wage_log shape produced by an assembly shift', () => {
  it('computeShiftPay treats an assembly-model-shaped entry identically to an equivalent casting entry', () => {
    // An assembly model's target/ratePerHour are stored in exactly the same shape as a casting
    // node's — Dashboard writes the same wage_log entry shape for either job kind, so no wage
    // code needs to change. Prove it by constructing one and comparing to a hand-built casting
    // equivalent with the same numbers.
    const model = makeAssemblyModel([], { target: 20, ratePerHour: 2.5 });
    const assemblyEntry = { produced: 25, target: model.target, ratePerHour: model.ratePerHour, status: 'ok' };
    const castingEntry = { produced: 25, target: 20, ratePerHour: 2.5, status: 'ok' };
    expect(computeShiftPay(assemblyEntry, 500)).toEqual(computeShiftPay(castingEntry, 500));
  });
});

describe('operatorAssignments', () => {
  const cnc = (id, dayOp, nightOp) => ({
    id, name: `CNC ${id}`, shift: 'cnc_vmc',
    shifts: {
      day: { assignedOperator: dayOp, operator: dayOp, prodCount: 10, shiftComplete: false },
      night: { assignedOperator: nightOp, operator: nightOp, prodCount: 20, shiftComplete: false },
    },
  });
  const manual = (id, op) => ({ id, name: `Drill ${id}`, shift: 'manual', assignedOperator: op, operator: op, prodCount: 5 });

  it('returns one merged entry for a day-only cnc assignment', () => {
    const res = operatorAssignments([cnc('CNC1', 'ravi', null)], 'ravi');
    expect(res).toHaveLength(1);
    expect(res[0].shiftKey).toBe('day');
    expect(res[0].machine.prodCount).toBe(10);
    expect(res[0].machine.id).toBe('CNC1');
  });

  it('returns two entries (day then night) when both slots are assigned to the same operator', () => {
    const res = operatorAssignments([cnc('CNC1', 'ravi', 'ravi')], 'ravi');
    expect(res.map(r => r.shiftKey)).toEqual(['day', 'night']);
    expect(res[0].machine.prodCount).toBe(10);
    expect(res[1].machine.prodCount).toBe(20);
  });

  it('returns shiftKey manual for flat machines', () => {
    const res = operatorAssignments([manual('D1', 'ravi')], 'ravi');
    expect(res).toHaveLength(1);
    expect(res[0].shiftKey).toBe('manual');
    expect(res[0].machine.prodCount).toBe(5);
  });

  it('excludes machines assigned to other operators or nobody', () => {
    const res = operatorAssignments([cnc('CNC1', 'suresh', null), manual('D1', null), manual('D2', 'suresh')], 'ravi');
    expect(res).toEqual([]);
  });

  it('returns [] for a null/undefined username even when machines have assignedOperator null', () => {
    expect(operatorAssignments([manual('D1', null), cnc('CNC1', null, null)], null)).toEqual([]);
    expect(operatorAssignments([manual('D1', null)], undefined)).toEqual([]);
  });

  it('picks up legacy flat cnc_vmc machines (no shifts object) via the day-slot migration', () => {
    const legacy = { id: 'CNC9', name: 'CNC 9', shift: 'cnc_vmc', assignedOperator: 'ravi', operator: 'ravi', prodCount: 7 };
    const res = operatorAssignments([legacy], 'ravi');
    expect(res).toHaveLength(1);
    expect(res[0].shiftKey).toBe('day');
    expect(res[0].machine.prodCount).toBe(7);
  });

  it('preserves fleet order across a mixed fleet', () => {
    const res = operatorAssignments([cnc('CNC1', null, 'ravi'), manual('D1', 'ravi'), cnc('CNC2', 'ravi', null)], 'ravi');
    expect(res.map(r => `${r.machine.id}:${r.shiftKey}`)).toEqual(['CNC1:night', 'D1:manual', 'CNC2:day']);
  });
});

describe('attentionSummary', () => {
  const TODAY = '2026-07-14';
  const order = (dueDate, status = 'open') => ({ id: 1, customer: 'X', dueDate, status, items: [] });
  const sched = (lastDoneDate, intervalDays) => ({ id: 1, machineId: 'CNC1', title: 'Oil', lastDoneDate, intervalDays });

  it('returns all zeros and empty items for empty inputs', () => {
    const res = attentionSummary({ today: TODAY });
    expect(res.orders).toEqual({ overdue: 0, dueSoon: 0, total: 0 });
    expect(res.maint).toEqual({ overdue: 0, dueSoon: 0, total: 0 });
    expect(res.lowStock).toEqual({ count: 0, items: [] });
    expect(res.pendingReviews).toBe(0);
  });

  it('splits orders into overdue/dueSoon and excludes non-open and undated orders', () => {
    const orders = [
      order('2026-07-10'),                 // overdue
      order('2026-07-16'),                 // due soon (3-day lead)
      order('2026-08-01'),                 // ok
      order('2026-07-01', 'completed'),    // excluded — not open
      order(undefined),                    // excluded — no due date
    ];
    const res = attentionSummary({ orders, today: TODAY });
    expect(res.orders).toEqual({ overdue: 1, dueSoon: 1, total: 2 });
  });

  it('splits maintenance by the 7-day lead and excludes schedules without lastDoneDate', () => {
    const maintSchedules = [
      sched('2026-06-01', 30),  // due 2026-07-01 → overdue
      sched('2026-07-01', 15),  // due 2026-07-16 → dueSoon
      sched('2026-07-10', 60),  // due 2026-09-08 → ok
      sched(null, 30),          // excluded
    ];
    const res = attentionSummary({ maintSchedules, today: TODAY });
    expect(res.maint).toEqual({ overdue: 1, dueSoon: 1, total: 2 });
  });

  it('aggregates low stock across casting types and purchased components, threshold inclusive', () => {
    const castingTypes = [
      { id: 1, name: 'CI Plate', rawBalance: 5, lowThreshold: 5, unit: 'pcs' },   // at threshold — counts
      { id: 2, name: 'CI Cover', rawBalance: 50, lowThreshold: 5, unit: 'pcs' },  // fine
    ];
    const purchasedComponents = [
      { id: 1, name: 'Lever kit', balance: 2, lowThreshold: 10, unit: 'pcs' },    // low
      { id: 2, name: 'Spring kit', balance: 20, lowThreshold: 10, unit: 'pcs' },  // fine
      { id: 3, name: 'No threshold', balance: 0, unit: 'pcs' },                   // undefined threshold — excluded
    ];
    const res = attentionSummary({ castingTypes, purchasedComponents, today: TODAY });
    expect(res.lowStock.count).toBe(2);
    expect(res.lowStock.items).toEqual([
      { kind: 'casting', name: 'CI Plate', balance: 5, unit: 'pcs' },
      { kind: 'purchased', name: 'Lever kit', balance: 2, unit: 'pcs' },
    ]);
  });

  it('counts only pending shortfall and setting_review alerts', () => {
    const alerts = [
      { id: 1, data: { category: 'shortfall', status: 'pending' } },        // counts
      { id: 2, data: { category: 'setting_review', status: 'pending' } },   // counts
      { id: 3, data: { category: 'shortfall', status: 'approved' } },       // settled
      { id: 4, data: { category: 'setting_review', status: 'disapproved' } }, // settled
      { id: 5, data: { category: 'production', status: null } },            // not a review
      { id: 6, msg: 'plain info alert' },                                   // no data
    ];
    const res = attentionSummary({ alerts, today: TODAY });
    expect(res.pendingReviews).toBe(2);
  });

  it('is deterministic on the passed today', () => {
    const orders = [order('2026-07-16')];
    expect(attentionSummary({ orders, today: '2026-07-14' }).orders.dueSoon).toBe(1);
    expect(attentionSummary({ orders, today: '2026-06-01' }).orders.total).toBe(0);
    expect(attentionSummary({ orders, today: '2026-07-20' }).orders.overdue).toBe(1);
  });

  it('surfaces the salary-sheet due month from the 5th until generated', () => {
    expect(attentionSummary({ today: '2026-07-04' }).salarySheetDueMonth).toBe(null);
    expect(attentionSummary({ today: '2026-07-05' }).salarySheetDueMonth).toBe('2026-06');
    expect(attentionSummary({ today: '2026-07-20', salarySheets: { lastGeneratedMonth: '2026-06' } }).salarySheetDueMonth).toBe(null);
  });
});

describe('employee lifecycle', () => {
  const TODAY = '2026-07-14';
  it('isActiveEmployee: active with no leaving date, or a future one; inactive once passed', () => {
    expect(isActiveEmployee({}, TODAY)).toBe(true);
    expect(isActiveEmployee({ dateOfLeaving: '' }, TODAY)).toBe(true);
    expect(isActiveEmployee({ dateOfLeaving: '2026-08-01' }, TODAY)).toBe(true);  // future notice
    expect(isActiveEmployee({ dateOfLeaving: '2026-07-14' }, TODAY)).toBe(false); // today = left
    expect(isActiveEmployee({ dateOfLeaving: '2026-06-30' }, TODAY)).toBe(false); // past
  });

  it('employedDuring: overlap of [from,to] with the employment window', () => {
    const joinedLeft = { dateOfJoining: '2026-03-01', dateOfLeaving: '2026-06-30' };
    expect(employedDuring(joinedLeft, '2026-06-01', '2026-06-30')).toBe(true);  // month they left
    expect(employedDuring(joinedLeft, '2026-07-01', '2026-07-31')).toBe(false); // after leaving
    expect(employedDuring(joinedLeft, '2026-01-01', '2026-02-28')).toBe(false); // before joining
    expect(employedDuring(joinedLeft, '2026-03-01', '2026-03-31')).toBe(true);  // month they joined
    expect(employedDuring({}, '2026-06-01', '2026-06-30')).toBe(true);          // no dates -> always
    expect(employedDuring({ dateOfJoining: '2026-06-15' }, '2026-06-01', '2026-06-30')).toBe(true); // joined mid-range
  });
});

describe('manual overtime', () => {
  it('manualOtHoursForMonth sums a person\'s OT hours across the month only', () => {
    const overtime = {
      '2026-06-03': { ravi: 2, suresh: 1 },
      '2026-06-20': { ravi: 1.5 },
      '2026-05-30': { ravi: 4 }, // wrong month
    };
    expect(manualOtHoursForMonth(overtime, 'ravi', '2026-06')).toBe(3.5);
    expect(manualOtHoursForMonth(overtime, 'suresh', '2026-06')).toBe(1);
    expect(manualOtHoursForMonth({}, 'ravi', '2026-06')).toBe(0);
  });

  it('computeOperatorDayPay adds manual OT (hours × wage/8) for a daily worker', () => {
    const r = computeOperatorDayPay({ entries: [], attendanceStatus: 'present', dailyWage: 500, wageType: 'daily', otHours: 2 });
    expect(r.basePay).toBe(500);
    expect(r.otPay).toBe(125); // 2 × (500/8)
    expect(r.total).toBe(625);
  });

  it('computeOperatorDayPay adds manual OT for a monthly worker at the day rate', () => {
    const r = computeOperatorDayPay({ entries: [], attendanceStatus: 'present', monthlySalary: 30000, wageType: 'monthly', date: '2026-06-15', otHours: 2 });
    expect(r.basePay).toBe(1000); // 30000/30
    expect(r.otPay).toBe(250);    // 2 × (1000/8)
    expect(r.total).toBe(1250);
  });

  it('computeOperatorDayPay adds manual OT on top of machine OT for a production worker', () => {
    const entries = [{ produced: 140, target: 100, ratePerHour: 12.5, status: 'ok' }];
    const r = computeOperatorDayPay({ entries, attendanceStatus: 'present', dailyWage: 500, wageType: 'production', otHours: 2 });
    expect(r.basePay).toBe(500);
    expect(r.otPay).toBe(325); // 200 machine + 125 manual
    expect(r.source).toBe('production');
  });

  it('otHours defaulting to 0 leaves pay unchanged (backward compatible)', () => {
    const a = computeOperatorDayPay({ entries: [], attendanceStatus: 'present', dailyWage: 500, wageType: 'daily' });
    const b = computeOperatorDayPay({ entries: [], attendanceStatus: 'present', dailyWage: 500, wageType: 'daily', otHours: 0 });
    expect(a).toEqual(b);
    expect(a.otPay).toBe(0);
  });
});

describe('salary sheet helpers', () => {
  it('paidSundays mirrors the owner\'s IF ladder exactly', () => {
    expect(paidSundays(19)).toBe(0);
    expect(paidSundays(19.5)).toBe(0);
    expect(paidSundays(20)).toBe(1);
    expect(paidSundays(21)).toBe(2);
    expect(paidSundays(22)).toBe(3);
    expect(paidSundays(23)).toBe(4);
    expect(paidSundays(26)).toBe(4);
    expect(paidSundays(21.5)).toBe(4); // falls through the equality ladder, like the Sheets formula
  });

  it('attendanceDaysInMonth counts present=1, half=0.5, only in the month', () => {
    const attendance = {
      '2026-06-01': { ravi: 'present', suresh: 'absent' },
      '2026-06-02': { ravi: 'half' },
      '2026-06-30': { ravi: 'present' },
      '2026-07-01': { ravi: 'present' }, // outside month
    };
    expect(attendanceDaysInMonth(attendance, 'ravi', '2026-06')).toBe(2.5);
    expect(attendanceDaysInMonth(attendance, 'suresh', '2026-06')).toBe(0);
    expect(attendanceDaysInMonth({}, 'ravi', '2026-06')).toBe(0);
  });

  it('workedDaysInMonth counts marked attendance plus shift-days on unmarked days', () => {
    const attendance = {
      '2026-06-01': { ravi: 'present' },
      '2026-06-02': { ravi: 'half' },
      '2026-06-03': { ravi: 'absent' },
    };
    const wageLog = [
      { username: 'ravi', date: '2026-06-01', produced: 120, target: 100, ratePerHour: 10 }, // already present -> no double count
      { username: 'ravi', date: '2026-06-03', produced: 120, target: 100, ratePerHour: 10 }, // marked absent -> not overridden
      { username: 'ravi', date: '2026-06-10', produced: 120, target: 100, ratePerHour: 10 }, // unmarked -> counts as 1
      { username: 'ravi', date: '2026-05-10', produced: 120, target: 100, ratePerHour: 10 }, // wrong month
    ];
    // 06-01 present (1) + 06-02 half (0.5) + 06-03 absent (0) + 06-10 shift (1) = 2.5
    expect(workedDaysInMonth(attendance, wageLog, 'ravi', '2026-06')).toBe(2.5);
    // No attendance at all: pure shift-day fallback (06-01, 06-03, 06-10 distinct) so basic wage never goes missing.
    expect(workedDaysInMonth({}, wageLog, 'ravi', '2026-06')).toBe(3);
  });

  it('workedDaysInMonth: with no attendance, distinct shift-days each count once', () => {
    const wageLog = [
      { username: 'ravi', date: '2026-06-10', produced: 120, target: 100, ratePerHour: 10 },
      { username: 'ravi', date: '2026-06-10', produced: 130, target: 100, ratePerHour: 10 }, // same day, second machine
      { username: 'ravi', date: '2026-06-11', produced: 120, target: 100, ratePerHour: 10 },
    ];
    expect(workedDaysInMonth({}, wageLog, 'ravi', '2026-06')).toBe(2); // two distinct dates
  });

  it('adjustmentTotalsForMonth sums food/conveyance/advance for the person and month only', () => {
    const adjustments = [
      { username: 'ravi', date: '2026-06-03', type: 'conveyance', amount: 1200 },
      { username: 'ravi', date: '2026-06-20', type: 'conveyance', amount: 1300 },
      { username: 'ravi', date: '2026-06-10', type: 'advance', amount: 5000 },
      { username: 'ravi', date: '2026-06-12', type: 'food', amount: 250 },
      { username: 'ravi', date: '2026-05-30', type: 'advance', amount: 999 },   // wrong month
      { username: 'suresh', date: '2026-06-10', type: 'advance', amount: 777 }, // wrong person
    ];
    expect(adjustmentTotalsForMonth(adjustments, 'ravi', '2026-06')).toEqual({ food: 250, conveyance: 2500, advance: 5000 });
  });

  it('productionOtHoursForMonth converts extra units to hours via the snapshotted rate', () => {
    const wageLog = [
      { username: 'ravi', date: '2026-06-05', produced: 120, target: 100, ratePerHour: 10 }, // +2h
      { username: 'ravi', date: '2026-06-06', produced: 90, target: 100, ratePerHour: 10 },  // below target: 0
      { username: 'ravi', date: '2026-06-07', produced: 110, target: 100, ratePerHour: 0 },  // no rate: skipped
      { username: 'ravi', date: '2026-05-05', produced: 200, target: 100, ratePerHour: 10 }, // wrong month
      { username: 'suresh', date: '2026-06-05', produced: 200, target: 100, ratePerHour: 10 },
    ];
    expect(productionOtHoursForMonth(wageLog, 'ravi', '2026-06')).toBe(2);
  });

  it('salarySheetDue: due from the 5th until the previous month is generated', () => {
    expect(salarySheetDue('2026-07-04', null)).toBe(null);           // too early
    expect(salarySheetDue('2026-07-05', null)).toBe('2026-06');
    expect(salarySheetDue('2026-07-20', '2026-05')).toBe('2026-06'); // stale
    expect(salarySheetDue('2026-07-20', '2026-06')).toBe(null);      // generated
    expect(salarySheetDue('2026-01-10', null)).toBe('2025-12');      // year rollover
  });

  it('monthLabel renders the human month', () => {
    expect(monthLabel('2026-06')).toBe('June 2026');
  });
});

describe('buildSalarySheetCsv', () => {
  const users = [
    { username: 'mukesh', name: 'Mukesh Sharma', payGroup: 'cheque', wageType: 'daily', dailyWage: 887 },
    { username: 'dinesh', name: 'Dinesh', payGroup: 'cash', wageType: 'monthly', monthlySalary: 19100 },
    { username: 'akash', name: 'Akash', payGroup: 'office', wageType: 'monthly', monthlySalary: 50000 },
    { username: 'newguy', name: 'New Guy', wageType: 'daily', dailyWage: 400 }, // no payGroup -> Ungrouped
  ];
  const attendance = { '2026-06-01': { mukesh: 'present', dinesh: 'present', akash: 'present', newguy: 'half' } };
  const adjustments = [
    { username: 'mukesh', date: '2026-06-02', type: 'conveyance', amount: 6910 },
    { username: 'mukesh', date: '2026-06-15', type: 'advance', amount: 3000 },
  ];
  const wageLog = [{ username: 'mukesh', date: '2026-06-09', produced: 150, target: 100, ratePerHour: 25 }];
  const csv = buildSalarySheetCsv({ users, attendance, wageLog, adjustments, month: '2026-06', publicHolidays: 0 });
  const lines = csv.split('\n');

  // Layout: 1 title, 2 header, 3 "Cheque", 4 mukesh, 5 Total, 6 "Cash", 7 dinesh, 8 Total,
  // 9 "Office", 10 akash, 11 Total, 12 "Ungrouped", 13 newguy, 14 Total, 15 TOTAL WAGES
  it('lays out groups in fixed order with headers, and skips empty groups', () => {
    expect(lines[0].startsWith('June 2026')).toBe(true);
    expect(lines[2].startsWith('Cheque')).toBe(true);
    expect(lines[5].startsWith('Cash')).toBe(true);
    expect(lines[8].startsWith('Office')).toBe(true);
    expect(lines[11].startsWith('Ungrouped')).toBe(true);
    expect(csv.includes('Thekedar')).toBe(false); // empty group omitted
  });

  it('worker rows carry the owner\'s formulas with the right row references', () => {
    const mukesh = lines[3];
    expect(mukesh).toContain('Mukesh Sharma');
    expect(mukesh).toContain('887');
    expect(mukesh).toContain('"=IF(D4<20,0,IF(D4=20,1,IF(D4=21,2,IF(D4=22,3,4))))"');
    expect(mukesh).toContain('=C4/8');
    expect(mukesh).toContain('=C4*(D4+E4+F4)+H4*I4+J4'); // no comma in this formula -> unquoted cell
    expect(mukesh).toContain('6910');  // conveyance prefilled
    expect(mukesh).toContain('3000');  // advance prefilled
    expect(mukesh).toContain('2');     // 50 extra units / 25 rate = 2 OT hours
  });

  it('monthly workers get daily wage as monthly/daysInMonth formula', () => {
    const dinesh = lines[6];
    expect(dinesh).toContain('=G7/30'); // June has 30 days
    expect(dinesh).toContain('19100');
  });

  it('office staff get the base paid holiday; public holidays add for everyone', () => {
    const akash = lines[9];
    const cells = akash.split(',');
    expect(cells[4]).toBe('1'); // E column: office base holiday
    const csv2 = buildSalarySheetCsv({ users, attendance, wageLog, adjustments, month: '2026-06', publicHolidays: 1 });
    const lines2 = csv2.split('\n');
    expect(lines2[3].split(',')[4]).toBe('1'); // mukesh: 0+1
    expect(lines2[9].split(',')[4]).toBe('2'); // akash: 1+1
  });

  it('group totals SUM the right row ranges and TOTAL WAGES adds the group totals', () => {
    expect(lines[4]).toContain('=SUM(K4:K4)');
    expect(lines[4]).toContain('=SUM(N4:N4)');
    expect(lines[7]).toContain('=SUM(N7:N7)');
    expect(lines[14].startsWith('TOTAL WAGES')).toBe(true);
    expect(lines[14]).toContain('=N5+N8+N11+N14');
  });

  it('column I (Hours Worked) sums machine production OT and manual attendance OT', () => {
    const u = [{ username: 'ravi', name: 'Ravi', payGroup: 'cash', wageType: 'daily', dailyWage: 500 }];
    const wl = [{ username: 'ravi', date: '2026-06-05', produced: 150, target: 100, ratePerHour: 25 }]; // 50/25 = 2 machine OT hrs
    const overtime = { '2026-06-06': { ravi: 3 } }; // 3 manual OT hrs
    const out = buildSalarySheetCsv({ users: u, attendance: {}, wageLog: wl, adjustments: [], overtime, month: '2026-06', publicHolidays: 0 });
    const ravi = out.split('\n')[3];
    // Column H is =C4/8, immediately followed by column I (Hours Worked) = 2 machine + 3 manual = 5.
    // (A naive comma-split misaligns here because the Sunday formula cell contains commas.)
    expect(ravi).toContain('=C4/8,5,');
  });

  it('quotes every cell containing commas so formulas survive CSV parsing', () => {
    // The Sunday formula contains commas — it must arrive as ONE quoted cell.
    const mukeshCells = lines[3].match(/("([^"]|"")*"|[^,]*)(,|$)/g);
    expect(lines[3]).toContain('"=IF(D4<20,0,IF(D4=20,1,IF(D4=21,2,IF(D4=22,3,4))))"');
    expect(mukeshCells.length).toBeGreaterThan(0);
  });
});

describe('wipInProcess', () => {
  it('is entered minus finished minus scrapped, floored at 0', () => {
    expect(wipInProcess({ '1:entered': 10, '1:finished': 3, '1:scrapped': 1 }, 1)).toBe(6);
    expect(wipInProcess({ '1:entered': 2, '1:finished': 5 }, 1)).toBe(0); // never negative
    expect(wipInProcess({}, 1)).toBe(0);
  });
});

describe('buildProductionPlan', () => {
  const ct = () => makeCastingType(); // id 1, bottleneck node target 50, rawBalance 100
  const openOrder = (items, dueDate = '2026-08-25') => ({ id: 1, status: 'open', dueDate, items });

  it('demand nets dispatched and clamps at zero (fully dispatched line drops out)', () => {
    const plan = buildProductionPlan({
      castingTypes: [ct()], orders: [openOrder([{ castingTypeId: 1, qty: 20, dispatched: 5 }])],
      wip: {}, today: '2026-08-18',
    });
    expect(plan.castings).toHaveLength(1);
    expect(plan.castings[0].demand).toBe(15);

    const none = buildProductionPlan({
      castingTypes: [ct()], orders: [openOrder([{ castingTypeId: 1, qty: 20, dispatched: 20 }])],
      wip: {}, today: '2026-08-18',
    });
    expect(none.castings).toHaveLength(0); // no remaining demand
  });

  it('finished stock covering demand → verdict "covered"', () => {
    const plan = buildProductionPlan({
      castingTypes: [ct()], orders: [openOrder([{ castingTypeId: 1, qty: 5, dispatched: 0 }])],
      wip: { '1:finished': 10 }, today: '2026-08-18',
    });
    expect(plan.castings[0].verdict).toBe('covered');
    expect(plan.castings[0].notYetStarted).toBe(0);
  });

  it('WIP covering the remainder → verdict "inProcess", no raw needed', () => {
    const plan = buildProductionPlan({
      castingTypes: [ct()], orders: [openOrder([{ castingTypeId: 1, qty: 10, dispatched: 0 }])],
      wip: { '1:finished': 2, '1:entered': 10 }, today: '2026-08-18', // 2 finished + (10−2) in process = 10
    });
    expect(plan.castings[0].verdict).toBe('inProcess');
    expect(plan.castings[0].notYetStarted).toBe(0);
    expect(plan.castings[0].rawShortfall).toBe(0);
  });

  it('raw short of what must still be started → verdict "shortRaw" with the exact shortfall', () => {
    const short = { ...ct(), rawBalance: 3 };
    const plan = buildProductionPlan({
      castingTypes: [short], orders: [openOrder([{ castingTypeId: 1, qty: 20, dispatched: 0 }])],
      wip: {}, today: '2026-08-18',
    });
    expect(plan.castings[0].verdict).toBe('shortRaw');
    expect(plan.castings[0].notYetStarted).toBe(20);
    expect(plan.castings[0].rawShortfall).toBe(17); // 20 to make − 3 raw
    expect(plan.toOrder).toContainEqual({ kind: 'casting', name: 'Shaft Blank', shortfall: 17, unit: 'pcs' });
  });

  it('enough raw but nothing made yet → "rawReady" with a bottleneck-based shift estimate', () => {
    const plan = buildProductionPlan({
      castingTypes: [ct()], orders: [openOrder([{ castingTypeId: 1, qty: 10, dispatched: 0 }])],
      wip: {}, today: '2026-08-18',
    });
    expect(plan.castings[0].verdict).toBe('rawReady');
    expect(plan.castings[0].throughputPerShift).toBe(50); // slowest node target
    expect(plan.castings[0].shiftsNeeded).toBe(1); // ceil(10/50)
  });

  it('sorts overdue before due-soon before later-due', () => {
    const ctA = { ...makeCastingType(), id: 1, name: 'A' };
    const ctB = { ...makeCastingType(), id: 2, name: 'B' };
    const ctC = { ...makeCastingType(), id: 3, name: 'C' };
    const orders = [
      { id: 1, status: 'open', dueDate: '2026-08-20', items: [{ castingTypeId: 2, qty: 5 }] }, // dueSoon (within 3d)
      { id: 2, status: 'open', dueDate: '2026-08-10', items: [{ castingTypeId: 1, qty: 5 }] }, // overdue
      { id: 3, status: 'open', dueDate: '2026-09-30', items: [{ castingTypeId: 3, qty: 5 }] }, // ok, far off
    ];
    const plan = buildProductionPlan({ castingTypes: [ctA, ctB, ctC], orders, wip: {}, today: '2026-08-18' });
    expect(plan.castings.map(r => r.name)).toEqual(['A', 'B', 'C']);
  });

  it('assemblies: canBuildNow limited by the tightest BOM line, with that line as the bottleneck', () => {
    const model = { id: 7, name: 'Lever Assembly', unit: 'pcs', bom: [
      { kind: 'casting', itemId: 1, qty: 2 },   // 10 finished / 2 = 5
      { kind: 'purchased', itemId: 9, qty: 1 },  // 3 balance / 1 = 3  ← bottleneck
    ] };
    const plan = buildProductionPlan({
      castingTypes: [ct()], assemblyModels: [model],
      purchasedComponents: [{ id: 9, name: 'Spring kit', unit: 'set', balance: 3, lowThreshold: 5 }],
      orders: [], wip: { '1:finished': 10, 'asm:7:finished': 4 }, today: '2026-08-18',
    });
    expect(plan.assemblies[0].canBuildNow).toBe(3);
    expect(plan.assemblies[0].builtOnHand).toBe(4);
    expect(plan.assemblies[0].bottleneck.itemName).toBe('Spring kit');
    // Low purchased component also lands on the shopping list.
    expect(plan.toOrder).toContainEqual({ kind: 'purchased', name: 'Spring kit', balance: 3, unit: 'set', vendor: '' });
  });

  it('casting types with no open orders surface only when raw is at/below the low mark', () => {
    const lowCt = { ...makeCastingType(), id: 2, name: 'Idle low', rawBalance: 5, lowThreshold: 10 };
    const okCt = { ...makeCastingType(), id: 3, name: 'Idle fine', rawBalance: 80, lowThreshold: 10 };
    const plan = buildProductionPlan({ castingTypes: [lowCt, okCt], orders: [], wip: {}, today: '2026-08-18' });
    expect(plan.castings).toHaveLength(0);
    expect(plan.lowRawNoOrders.map(r => r.name)).toEqual(['Idle low']);
  });

  it('capacity counts cnc_vmc machines as two shifts/day, others as one, over the horizon', () => {
    const machines = [
      { id: 'C1', shift: 'cnc_vmc' }, { id: 'C2', shift: 'cnc_vmc' },
      { id: 'M1', shift: 'manual' }, { id: 'A1', shift: 'manual', type: 'assembly' },
    ];
    const plan = buildProductionPlan({ castingTypes: [], orders: [], wip: {}, machines, today: '2026-08-18' });
    expect(plan.capacity).toMatchObject({ horizonDays: 3, cncCount: 2, manualCount: 2, machineShifts: 2 * 2 * 3 + 2 * 3 });
  });

  it('ignores non-open orders', () => {
    const orders = [
      { id: 1, status: 'completed', dueDate: '2026-08-20', items: [{ castingTypeId: 1, qty: 5 }] },
      { id: 2, status: 'cancelled', dueDate: '2026-08-20', items: [{ castingTypeId: 1, qty: 5 }] },
    ];
    const plan = buildProductionPlan({ castingTypes: [ct()], orders, wip: {}, today: '2026-08-18' });
    expect(plan.castings).toHaveLength(0);
  });
});

describe('buildCapacityPlan', () => {
  // A casting type whose route runs the given nodes in order (all fixed steps).
  const ct = (id, name, nodes) => ({
    id, name, unit: 'pcs', rawBalance: 0, lowThreshold: 0, nodes,
    routes: [{ routeId: 1, name: 'R', steps: nodes.map(n => ({ type: 'fixed', nodeId: n.nodeId })), sideTracks: [] }],
  });

  it('single manual operation: machines × target × 1 shift × working days', () => {
    const plan = buildCapacityPlan({
      castingTypes: [ct(1, 'A', [{ nodeId: 1, name: 'Turn', machineType: 'lathe', target: 10 }])],
      machines: [{ id: 'L1', type: 'lathe', shift: 'manual' }, { id: 'L2', type: 'lathe', shift: 'manual' }],
      workingDays: 26,
    });
    expect(plan.items[0].monthlyCapacity).toBe(520); // 2 lathes × 10/shift × 1 shift × 26
    expect(plan.items[0].perDay).toBe(20);
    expect(plan.items[0].bottleneck.machineType).toBe('lathe');
  });

  it('cnc/vmc machines count as two shifts a day', () => {
    const plan = buildCapacityPlan({
      castingTypes: [ct(1, 'A', [{ nodeId: 1, name: 'Mill', machineType: 'cnc', target: 10 }])],
      machines: [{ id: 'C1', type: 'cnc', shift: 'cnc_vmc' }],
      workingDays: 26,
    });
    expect(plan.items[0].monthlyCapacity).toBe(520); // 1 cnc × 10 × 2 shifts × 26
  });

  it('two operations on the SAME machine type share it (demand adds up)', () => {
    const plan = buildCapacityPlan({
      castingTypes: [ct(1, 'A', [
        { nodeId: 1, name: 'Rough', machineType: 'lathe', target: 10 },
        { nodeId: 2, name: 'Finish', machineType: 'lathe', target: 10 },
      ])],
      machines: [{ id: 'L1', type: 'lathe', shift: 'manual' }, { id: 'L2', type: 'lathe', shift: 'manual' }],
      workingDays: 26,
    });
    expect(plan.items[0].monthlyCapacity).toBe(260); // half of 520 — both ops compete for the lathes
  });

  it('capacity is the slowest machine type (the bottleneck)', () => {
    const plan = buildCapacityPlan({
      castingTypes: [ct(1, 'A', [
        { nodeId: 1, name: 'Turn', machineType: 'lathe', target: 100 },   // fast
        { nodeId: 2, name: 'Drill', machineType: 'drilling', target: 10 }, // slow
      ])],
      machines: [{ id: 'L1', type: 'lathe', shift: 'manual' }, { id: 'D1', type: 'drilling', shift: 'manual' }],
      workingDays: 26,
    });
    expect(plan.items[0].monthlyCapacity).toBe(260); // drilling: 1 × 10 × 26
    expect(plan.items[0].bottleneck.machineType).toBe('drilling');
  });

  it('a machine type with no machines caps the item at 0 and flags it', () => {
    const plan = buildCapacityPlan({
      castingTypes: [ct(1, 'A', [{ nodeId: 1, name: 'Mill', machineType: 'milling', target: 10 }])],
      machines: [{ id: 'L1', type: 'lathe', shift: 'manual' }],
      workingDays: 26,
    });
    expect(plan.items[0].monthlyCapacity).toBe(0);
    expect(plan.items[0].issues.join(' ')).toMatch(/No MILLING machine/);
  });

  it('an operation with no target leaves capacity unknown (null) with an issue', () => {
    const plan = buildCapacityPlan({
      castingTypes: [ct(1, 'A', [{ nodeId: 1, name: 'Turn', machineType: 'lathe', target: 0 }])],
      machines: [{ id: 'L1', type: 'lathe', shift: 'manual' }],
      workingDays: 26,
    });
    expect(plan.items[0].monthlyCapacity).toBeNull();
    expect(plan.items[0].issues.join(' ')).toMatch(/no units\/shift target/);
  });

  it('working days scale the result linearly', () => {
    const base = { castingTypes: [ct(1, 'A', [{ nodeId: 1, name: 'Turn', machineType: 'lathe', target: 10 }])], machines: [{ id: 'L1', type: 'lathe', shift: 'manual' }] };
    expect(buildCapacityPlan({ ...base, workingDays: 26 }).items[0].monthlyCapacity).toBe(260);
    expect(buildCapacityPlan({ ...base, workingDays: 30 }).items[0].monthlyCapacity).toBe(300);
  });

  it('flags machine types shared across more than one casting type', () => {
    const plan = buildCapacityPlan({
      castingTypes: [
        ct(1, 'A', [{ nodeId: 1, name: 'Turn', machineType: 'lathe', target: 10 }]),
        ct(2, 'B', [{ nodeId: 1, name: 'Turn', machineType: 'lathe', target: 20 }]),
      ],
      machines: [{ id: 'L1', type: 'lathe', shift: 'manual' }],
      workingDays: 26,
    });
    expect(plan.shared).toContainEqual({ machineType: 'lathe', count: 2 });
  });

  it('no route set up → capacity null with a setup issue', () => {
    const plan = buildCapacityPlan({
      castingTypes: [{ id: 1, name: 'A', unit: 'pcs', nodes: [], routes: [] }],
      machines: [{ id: 'L1', type: 'lathe', shift: 'manual' }],
      workingDays: 26,
    });
    expect(plan.items[0].monthlyCapacity).toBeNull();
    expect(plan.items[0].issues.join(' ')).toMatch(/No route/);
  });
});
