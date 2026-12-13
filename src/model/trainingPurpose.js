import { overshootRaisedHands } from './densityLadder.js';
import { EMPHASIS_BLOCK_NAME } from './emphasisPilot.js';

// A limit can change the direction of a planned ladder step.
export function ladderLimitLabel(ladder) {
  const capped = Object.keys(ladder?.basis?.boundedByHand || {}).length > 0;
  const floored = Object.keys(ladder?.basis?.flooredByHand || {}).length > 0;
  if (capped && floored) return 'load limits applied';
  if (capped) return 'load capped';
  if (floored) return 'load floor applied';
  return null;
}

// Explain the decision already made; never change the training prescription.
export function trainingPurpose(rec, ladder = null, ladderLoads = null) {
  if (ladder) {
    // Neutral wording (docs/coaching-foundation.md): a short first rep can
    // come from a tired day as much as from the load, so don't call it wrong.
    if (ladderLimitLabel(ladder)) return {
      label: 'Load adjusted',
      text: "Your last session sets the rep count. Today’s targets reflect each hand’s load limits.",
    };
    if (ladder.decision === 'return') return {label:'Back after a break', text:'This session starts a little under your curve at the first rung. How long you hold today resets your loads.'};
    if (ladder.decision === 'recalibrate') return {label:'Load adjusted', text:'Your last first rep ended before the target time, which can be fatigue as much as load. This session lowers the load and keeps the same reps.'};
    if (ladder.decision === 'recalibrate_up' && overshootRaisedHands(ladder, ladderLoads).length > 0) return {label:'You outperformed the load', text:'Your last first rep ran well past the target, so this session raises the load to match it.'};
    if (ladder.decision === 'advance') return {label:'You hit your target', text:"We'll keep the weight the same and add a rep to consolidate your gains."};
    if (ladder.decision === 'step_load') return {label:'Progress a demonstrated ability', text:'You completed the top rung. Increase the load and restart at fewer reps.'};
    return {label:'Build consistency', text:ladder.decision === 'incomplete' ? 'The previous session was incomplete. Repeat the rung before advancing.' : 'Repeat this load and rep count until the ladder gates are met.'};
  }
  if (rec?.pilot) return {label:'Pilot block', text:`Step ${rec.pilot.step} of ${rec.pilot.cycleLength} in the ${EMPHASIS_BLOCK_NAME[rec.pilot.emphasis]}.`};
  if (rec?.coldStart || rec?.boundaryProbe || rec?.coverageSnap) return {label:'More data needed', text:'Each workout helps us fine-tune your recommendations.'};
  return {label:'Build capacity', text:'This duration is selected from your recent performance and training coverage. It is a training opportunity, not proof that this is your weakest ability.'};
}
