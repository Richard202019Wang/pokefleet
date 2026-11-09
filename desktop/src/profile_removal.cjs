'use strict';
const {idleForUpdate}=require('./updater.cjs');
function assertRemovable(data,{loginPending=false,requests=0}={}){
 if(loginPending)throw Error('此空间正在登录，请等待登录结束');
 for(const [key,fleet] of Object.entries(data))if(key==='pokefleet_fleet'||/^pokefleet_fleet_group_g_[a-f0-9]{32}$/.test(key)){try{idleForUpdate({fleet});}catch{throw Error('暂不能退出登录或删除空间：'+(fleet.group?.name|| (key==='pokefleet_fleet'?'普通轮换':key.slice('pokefleet_fleet_group_'.length)))+' · '+(fleet.state==='stopped'?'已停止，收队尚未完成':'状态 '+fleet.state)+'。'+(fleet.stopLastError||fleet.message||'请到运行页查看收队状态并重试。'));}}
 idleForUpdate({jobs:data.pokefleet_jobs,requests,training:data.pokefleet_training_v1,trainingSession:data.pokefleet_training_session_v1,rename:data.pokefleet_trainer_rename_v1,renameSession:data.pokefleet_rename_session_v1,adventureTasks:data.pokefleet_adventure_tasks_v1,dailyGifts:data.pokefleet_daily_gifts_v1,dailyGiftSessions:data.pokefleet_daily_gift_sessions_v1,dailyNameJob:data.pokefleet_daily_names_job_v1,dailySession:data.pokefleet_daily_session_v1,dailyNameSessions:data.pokefleet_daily_name_sessions_v1,dailyLists:data.pokefleet_daily_interaction_v1,relayPlans:data.pokefleet_region_relay_v1});
 if(data.pokefleet_manual_restart_v1)throw Error('此空间仍有重新开始请求，请先取消');
}
module.exports={assertRemovable};

