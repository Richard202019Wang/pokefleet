'use strict';
/** Main-process alarms survive UI closure; durable rows are replayed after restart. */
class DurableScheduler {
  constructor(store, deliver, clock=Date.now) {this.store=store;this.deliver=deliver;this.clock=clock;this.profiles=new Set();this.pending=new Set();}
  enable(profile){this.profiles.add(profile);}
  create(profile,name,info={}) {
    if(typeof name!=='string'||!name)throw new Error('Invalid alarm name');
    const when=Number(info.when ?? this.clock()+(info.delayInMinutes??info.periodInMinutes??0)*60000);
    if(!Number.isFinite(when))throw new Error('Invalid alarm time');
    const period=Number(info.periodInMinutes)||0;
    this.store.set(profile,'alarms',{[name]:{name,scheduledTime:when,periodInMinutes:period>0?period:undefined}});
  }
  get(profile,name){return this.store.get(profile,'alarms',name)[name];}
  all(profile){return Object.values(this.store.get(profile,'alarms'));}
  clear(profile,name){const existed=!!this.get(profile,name);this.store.remove(profile,'alarms',name);return existed;}
  async tick() {
    for(const profile of this.profiles)for(const alarm of this.all(profile)) {
      const key=profile+':'+alarm.name;
      if(alarm.scheduledTime>this.clock()||this.pending.has(key))continue;
      this.pending.add(key);
      // Save a recovery alarm before delivery. A crash cannot erase in-flight work.
      this.store.set(profile,'alarms',{[alarm.name]:{...alarm,scheduledTime:this.clock()+Math.max(1000,(alarm.periodInMinutes||1)*60000)}});
      try{await this.deliver(profile,alarm);}finally{this.pending.delete(key);}
    }
  }
  start(){this.interval=setInterval(()=>this.tick().catch(()=>{}),250);}
  stop(){clearInterval(this.interval);this.profiles.clear();}
}
module.exports={DurableScheduler};
