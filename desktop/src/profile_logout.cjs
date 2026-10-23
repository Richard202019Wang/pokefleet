'use strict';
const AUTH_KEYS=['pokefleet_token','pokefleet_user','pokefleet_auth_vault_v1','pokefleet_auth_crypto_key_v1','pokefleet_auth_recovery_v1'];
function clearProfileLogin(store,profile){
 // Pause saved reservations without deleting their plans. Identity stays bound
 // so a different LPM cannot accidentally inherit this account's data.
 const data=store.get(profile,'local');
 const reservations=data.pokefleet_reservations_v2;
 if(reservations)store.set(profile,'local',{pokefleet_reservations_v2:{...reservations,paused:true,pauseReason:'已退出登录；重新登录后请手动恢复预约'}});
 else {
  if(data.pokefleet_schedules_v1)store.set(profile,'local',{pokefleet_schedules_v1:data.pokefleet_schedules_v1.map(row=>({...row,enabled:false}))});
  store.remove(profile,'local','pokefleet_schedule_pending_v1');
 }
 store.remove(profile,'local',AUTH_KEYS);
 store.remove(profile,'session',Object.keys(store.get(profile,'session')));
 store.remove(profile,'alarms',['pokefleet_auth_recovery','pokefleet_auth_watchdog']);
}
module.exports={clearProfileLogin,AUTH_KEYS};
