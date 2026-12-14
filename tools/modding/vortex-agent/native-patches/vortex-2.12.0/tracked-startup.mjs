import path from 'node:path';

export function createTrackedStartupGuard() {
  let phase='waiting', profile, stage;
  const invalidate=()=>{phase='invalid';};
  function begin(active, gameId) {
    if (phase!=='waiting' || gameId!=='cyberpunk2077' || active?.gameId!==gameId || !active.id)
      return invalidate();
    profile=active.id;
    phase='refreshing';
  }
  function finish(scannedStage) {
    if (phase!=='refreshing' || typeof scannedStage!=='string' || !path.isAbsolute(scannedStage))
      return invalidate();
    stage=scannedStage;
    phase='settled';
  }
  function check(plan) {
    if (phase!=='settled' || profile!==plan.profileId || plan.gameId!=='cyberpunk2077'
      || typeof plan.stage!=='string' || !path.isAbsolute(plan.stage) || path.relative(stage,plan.stage)!=='')
      throw Error('TRACKED_STARTUP_REFRESH_UNVERIFIED');
    if (!Number.isSafeInteger(plan.deadline) || Date.now()>=plan.deadline)
      throw Error('TRACKED_STARTUP_REFRESH_EXPIRED');
  }
  async function wait(plan) {
    if (!Number.isSafeInteger(plan.deadline) || plan.deadline-Date.now()>120000)
      throw Error('TRACKED_STARTUP_REFRESH_DEADLINE');
    while ((phase==='waiting'||phase==='refreshing') && Date.now()<plan.deadline) {
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    check(plan);
  }
  return Object.freeze({begin,finish,check,wait,invalidate});
}
export const trackedStartup=createTrackedStartupGuard();
