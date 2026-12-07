/**
 * Maze Escape scheduled paint sweeper. Runs with Firebase Admin credentials.
 * Do not put service-account credentials in game HTML, a public repo, or client code.
 * Designed to avoid reading the paint payload: only room players/session + shallow keys.
 */
import { initializeApp, cert } from 'firebase-admin/app';
import { getDatabase } from 'firebase-admin/database';

const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
if (!raw) throw new Error('Missing FIREBASE_SERVICE_ACCOUNT secret');
const account = JSON.parse(raw);
const databaseURL = process.env.FIREBASE_DATABASE_URL ||
  'https://astrax-games-default-rtdb.asia-southeast1.firebasedatabase.app';
const credential = cert(account);
initializeApp({credential,databaseURL});
const db = getDatabase();
// Bound the complete run: if a Firebase request stalls, fail visibly rather
// than consuming the entire GitHub Actions ten-minute timeout.
const hardStop = setTimeout(() => {
  console.error('[Maze Escape] Cleaner exceeded 150 seconds. Check Firebase credentials/connectivity.');
  process.exit(1);
}, 150000);
hardStop.unref();
let oauthTimer;
let access_token;
try {
  ({access_token} = await Promise.race([
    credential.getAccessToken(),
    new Promise((_,reject) => {
      oauthTimer = setTimeout(()=>reject(new Error('Firebase OAuth request timed out')),15000);
    })
  ]));
} finally { clearTimeout(oauthTimer); }
console.log('[Maze Escape] Firebase credential acquired. Starting shallow paint scan.');
const BASE='session/worlds';
const NOW=Date.now();
const BUCKET_MS=300000;
const KEEP_MS=300000;      // 5-minute live lifetime; whole buckets may remain up to 10m
const HARD_TTL_MS=86400000; // Fallback for records that missed normal cleanup
const GHOST_MS=120000;
const JOIN_GRACE_MS=120000;
const safe = s => /^[A-Za-z0-9_-]+$/.test(s);
const live = p => {
  const n=Number(p?.seenAt);
  return p && p.active!==false && Number.isFinite(n) && n>=NOW-GHOST_MS && n<=NOW+GHOST_MS;
};
const hasLive = players => Object.values(players || {}).some(live);
async function shallow(path){
  const uri=databaseURL.replace(/\/$/,'')+'/'+path.split('/').map(encodeURIComponent).join('/')+
    '.json?shallow=true';
  const res=await fetch(uri,{
    headers:{accept:'application/json',authorization:'Bearer '+access_token},
    signal: AbortSignal.timeout(12000)
  });
  if(!res.ok)throw new Error('RTDB shallow read '+res.status+': '+path);
  const data=await res.json();
  return data && typeof data==='object'?Object.keys(data):[];
}
async function currentSession(room){
  return (await room.child('sprays/v2/session').get()).val();
}
async function removeOldRun(room,runId){
  if(!safe(runId))return;
  const session=await currentSession(room);
  // Never delete the run currently in use or opened by a concurrent join.
  if(session?.id===runId && session.closed!==true)return;
  await room.child('sprays/v2').update({[`data/${runId}`]:null,[`index/${runId}`]:null});
}
let rooms=0,empty=0,buckets=0,ghosts=0,oldRuns=0,legacy=0,failures=0;
const allRooms=await shallow(BASE);
console.log(`[Maze Escape] ${allRooms.length} room namespace(s) found.`);
for(const roomId of allRooms){
  if(!safe(roomId))continue;
  rooms++;
  console.log(`[Maze Escape] Checking room ${rooms}: ${roomId}`);
  const room=db.ref(`${BASE}/${roomId}`);
  const playersRef=room.child('players');
  let players=(await playersRef.get()).val()||{};
  for(const [pid,p] of Object.entries(players)){
    if(!safe(pid)||live(p))continue;
    // Only delete a ghost if its last heartbeat hasn't changed since our scan.
    await room.child('players/'+pid).transaction(current => {
      if(!current || live(current) || current.seenAt!==p.seenAt)return;
      return null;
    },undefined,false);
    ghosts++;
  }
  players=(await playersRef.get()).val()||{};
  let session=await currentSession(room);
  const emptyEnough=!hasLive(players) && (!session?.openedAt ||
    Number(session.openedAt)<NOW-JOIN_GRACE_MS);
  if(emptyEnough){
    // Recheck before attempting cleanup and fence the OLD session first.
    const verifyPlayers=(await playersRef.get()).val()||{};
    const verifySession=await currentSession(room);
    if(hasLive(verifyPlayers) || verifySession?.id!==session?.id ||
       (verifySession?.openedAt && Number(verifySession.openedAt)>NOW-JOIN_GRACE_MS))continue;
    if(session?.id && safe(session.id)){
      const claim='cleanup'+Math.random().toString(36).slice(2);
      const result=await room.child('sprays/v2/session').transaction(curr =>
        curr && curr.id===session.id && (!curr.cleanupId || curr.cleanupId===claim) ?
        {...curr,closed:true,cleanupId:claim}:undefined,undefined,false);
      if(!result.committed)continue;
      const after=(await playersRef.get()).val()||{};
      if(Object.values(after).some(p=>live(p) && p.paintRun===session.id)){
        await room.child('sprays/v2/session').transaction(curr=>
          curr && curr.id===session.id && curr.cleanupId===claim ?
          {...curr,closed:false,cleanupId:null}:undefined,undefined,false);
        continue;
      }
      // Remove only the old run, never a newly opened one.
      await room.child('sprays/v2').update({
        [`data/${session.id}`]:null,[`index/${session.id}`]:null
      });
      await room.child('sprays/v2/session').transaction(curr=>
        curr && curr.id===session.id && curr.cleanupId===claim ? null:undefined,undefined,false);
      empty++;
    }
    // Clean abandoned data namespaces. Session is checked immediately before each removal.
    for(const runId of await shallow(`${BASE}/${roomId}/sprays/v2/data`)){
      if(!safe(runId))continue;
      await removeOldRun(room,runId);
      oldRuns++;
    }
  } else {
    // While users remain, delete inactive older runs and expired time buckets.
    for(const runId of await shallow(`${BASE}/${roomId}/sprays/v2/data`)){
      if(!safe(runId))continue;
      session=await currentSession(room);
      if(runId!==session?.id || (session?.closed===true &&
          !Object.values(players).some(p=>live(p) && p.paintRun===runId))){
        await removeOldRun(room,runId);oldRuns++;
        continue;
      }
      for(const key of await shallow(`${BASE}/${roomId}/sprays/v2/data/${runId}`)){
        if(!/^b\d+$/.test(key))continue;
        const index=Number(key.slice(1));
        if(!Number.isSafeInteger(index))continue;
        // Five-minute client cleanup should run sooner; this is the 24h failsafe.
        if((index+1)*BUCKET_MS+HARD_TTL_MS>NOW)continue;
        await room.child('sprays/v2').update({
          [`data/${runId}/${key}`]:null,[`index/${runId}/${key}`]:null
        });
        buckets++;
      }
    }
  }
  // Older unversioned paint records are not used by the nearby-only system.
  // Remove them to prevent legacy bandwidth and storage growth.
  const sprayRoot=`${BASE}/${roomId}/sprays`;
  for(const oldKey of (await shallow(sprayRoot)).filter(k=>k!=='v2'&&safe(k))){
    // This never touches the current paint run.
    await room.child('sprays/'+oldKey).remove();legacy++;
  }
}
console.log(`[Maze Escape] ${rooms} rooms checked; ${empty} empty run(s), ${oldRuns} old run(s), ${buckets} >24h buckets, ${ghosts} stale players, ${legacy} legacy spray groups handled.`);
clearTimeout(hardStop);
if (process.env.MAZE_TEST_MODE !== '1') {
  db.goOffline();
  process.exit(0);
}
