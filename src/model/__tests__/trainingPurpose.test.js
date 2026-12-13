import {trainingPurpose} from '../trainingPurpose.js';
test('purpose follows ladder rather than a coverage pick it overrides',()=>{
 expect(trainingPurpose({coverageSnap:true},{decision:'advance'}).label).toBe('You hit your target');
 expect(trainingPurpose({},{decision:'step_load'}).text).toMatch(/Increase the load/);
 expect(trainingPurpose({},{decision:'recalibrate'}).label).toBe('Load adjusted');
 // A short first rep may be a tired day, so the text never says the load was wrong.
 expect(trainingPurpose({},{decision:'recalibrate'}).text).toMatch(/fatigue as much as load/);
 expect(trainingPurpose({},{decision:'recalibrate'}).text).not.toMatch(/did not support|consistency/);
 expect(trainingPurpose({},{decision:'repeat'}).label).toBe('Build consistency');
});
test('an overshoot claims a heavier load only when the resolved load is heavier',()=>{
 const ladder={decision:'recalibrate_up',previousLoadByHand:{L:16.8},basis:{overshootHands:['L']}};
 expect(trainingPurpose({},ladder,{L:20.2}).label).toBe('You outperformed the load');
 expect(trainingPurpose({},ladder,{L:16.8}).label).toBe('Build consistency');
});
test('evidence collection is labeled without claiming a weakness',()=>{
 for(const rec of [{coldStart:true},{boundaryProbe:true},{coverageSnap:true}]) expect(trainingPurpose(rec).label).toBe('More data needed');
 expect(trainingPurpose({}).label).toBe('Build capacity');
});

test.each(['advance', 'step_load', 'recalibrate_up', 'repeat'])('a bounded %s load does not promise an increase or unchanged weight', decision => {
  const ladder = { decision, previousLoadByHand: { L: 23 }, basis: {
    overshootHands: ['L'], boundedByHand: { L: { from: 23, to: 19 } },
  } };
  const purpose = trainingPurpose({}, ladder, { L: 19 });
  expect(purpose.text).toMatch(/limit/i);
  expect(purpose.text).not.toMatch(/increase|same|repeat this load/i);
});
