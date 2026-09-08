// Local, deterministic quick configuration. Unrecognized clauses remain visible;
// no setting is applied until the complete request is reviewed.
export function analyzeChineseConfig(text, { current = {}, tasks = [] } = {}) {
  if (typeof text !== 'string' || !text.trim()) throw Error('请先输入你想要的配置');
  if (text.length > 4000) throw Error('请将需求控制在 4000 字以内');
  const changes = {}, unsupported = [];
  const put = (key, value) => {
    if (key in changes && JSON.stringify(changes[key]) !== JSON.stringify(value)) throw Error('同一设置出现不同要求，请只保留一种要求');
    changes[key] = value;
  };
  const aliases = new Map(tasks.flatMap(([id, label]) => [[id.toLowerCase(), id], [label, id]]));
  for (const [label, id] of Object.entries({盖章:'stamp_rally',集章:'stamp_rally',raid:'raider',打团:'raider',团战:'raider'})) {
    if (tasks.some(t => t[0] === id)) aliases.set(label, id);
  }
  const switches = {'车头模式':'fleet-tether','智能批量':'fleet-auto-size','提前收工':'fleet-early-exit','只抓闪光':'fleet-stamp-shiny','集章通知':'fleet-stamp-notification','发送集章通知':'fleet-stamp-notification','自动挑集章':'fleet-stamp-auto','独立小号模式':'fleet-solo-on'};
  const clauses=text.normalize('NFKC').replace(/[–—]/g,'-').split(/[，,。；;\n]+/).map(s=>s.trim()).filter(Boolean);
  for (let clause of clauses) {
    clause = clause.replace(/^(?:请|帮我)\s*/, '').trim(); let m;
    clause=clause.replace(/^(?:用|使用|采用)?车头模式(?:来)?(?:运行|执行|做)(.+)$/,'开启车头模式；任务：$1');
    if(clause.includes('；')){
      const part=analyzeChineseConfig(clause,{current,tasks});
      if(part.unsupported.length){unsupported.push(...part.unsupported);continue;}
      for(const [key,value]of Object.entries(part.changes))put(key,value);continue;
    }
    if(/^(?:所有|全部)?(?:没盖完|未盖完|没盖满|未盖满)(?:的活动|的)?(?:都|全部)?(?:盖章|集章|做|执行)?$/.test(clause))clause='所有没盖满的';
    if(/^(?:用|使用|采用)?车头模式$/.test(clause))clause='开启车头模式';
    if(/^(?:逐号|每个号)?(?:独立运行|独立执行|不编队)$/.test(clause))clause='关闭车头模式';
    clause=clause.replace(/^(?:运行|执行|做)(盖章|集章|团战|打团|raid)$/i,'任务：$1');
    clause=clause.replace(/^盖章(?=按|完成|奖励)/,'集章');
    if ((m = clause.match(/^(?:账号|帐号)(?:范围)?\s*第?\s*(\d+)\s*(?:到|至|-|~)\s*第?\s*(\d+)(?:个|号)?$/))) {
      if (+m[1] < 1 || +m[2] < +m[1]) throw Error('账号范围必须从较小序号到较大序号；倒序请单独写“倒序”');
      put('fleet-pool=range', true); put('fleet-range-from', +m[1]); put('fleet-range-to', +m[2]);
    } else if (/^(?:全部账号|所有账号)$/.test(clause)) put('fleet-pool=all', true);
    else if (/^只用当前选中(?:账号)?$/.test(clause)) put('fleet-pool=selected', true);
    else if (/^(?:倒序|倒叙|逆序)(?:执行)?$/.test(clause)) put('fleet-account-order', 'reverse');
    else if (/^(?:顺序|正序)(?:执行)?$/.test(clause)) put('fleet-account-order', 'forward');
    else if ((m = clause.match(/^每批\s*(\d+)\s*(?:个|号|个账号)?$/))) { put('fleet-batch-size', +m[1]); put('fleet-auto-size', false); }
    else if ((m = clause.match(/^上号并发\s*(\d+)$/))) put('fleet-login-concurrency', +m[1]);
    else if ((m = clause.match(/^循环\s*(\d+)\s*(?:次|轮)$/))) put('fleet-loops', +m[1]);
    else if ((m = clause.match(/^(挂机|上限|timer|批间隔|任务间隔|恢复无进展|恢复总上限)\s*(\d+(?:\.\d+)?)\s*(秒|分钟|分|小时)$/i))) {
      const seconds = +m[2] * ({秒:1,分钟:60,分:60,小时:3600})[m[3]];
      const key = ({挂机:'fleet-soak-min',上限:'fleet-soak-min',timer:'fleet-soak-min',批间隔:'fleet-gap-sec',任务间隔:'fleet-task-gap',恢复无进展:'fleet-recovery-idle',恢复总上限:'fleet-recovery-total'})[m[1].toLowerCase()];
      put(key, key.includes('recovery') || key === 'fleet-soak-min' ? seconds / 60 : seconds);
    } else if (/^(?:开启)?无人值守(?:模式)?$/.test(clause)) put('fleet-onfail=skip', true);
    else if (/^(?:关闭无人值守(?:模式)?|异常时停止)$/.test(clause)) put('fleet-onfail=halt', true);
    else if (/^集章(?:按完成状态结束|完成后结束|奖励领完结束)$/.test(clause)) { put('fleet-stamp-end', 'status'); if(clause.includes('奖励'))put('fleet-stamp-scope=rewarded',true); }
    else if (/^集章按(?:timer|时间)结束$/i.test(clause)) put('fleet-stamp-end', 'timer');
    else if (/^(?:集章)?所有没盖满的$/.test(clause)) {put('fleet-stamp-scope=all', true);put('fleet-stamp-auto',true);put('fleet-stamp-rally','');}
    else if (/^(?:集章)?只领奖励没领完的$/.test(clause)) {put('fleet-stamp-scope=rewarded',true);put('fleet-stamp-auto',true);put('fleet-stamp-rally','');}
    else if ((m = clause.match(/^(开启|打开|关闭)(.+)$/)) && switches[m[2].trim()]) put(switches[m[2].trim()], m[1] !== '关闭');
    else if ((m = clause.match(/^(只做|任务顺序|任务)\s*[:：]?\s*(.+)$/))) {
      const ids = m[2].split(/\s*(?:→|->|然后|再|、|和|\+)\s*/).map(s => aliases.get(s.trim().toLowerCase()));
      if (ids.some(id => !id) || new Set(ids).size !== ids.length) {unsupported.push(clause);continue;}
      put('_checkedTasks', ids);
      put('_taskOrder', [...ids, ...(current._taskOrder ?? tasks.map(t=>t[0])).filter(id => !ids.includes(id))]);
    } else unsupported.push(clause);
  }
  return {changes,unsupported};
}

export function parseChineseConfig(text, context) {
  const {changes,unsupported}=analyzeChineseConfig(text,context);
  if(unsupported.length){const error=Error(`暂不理解：${unsupported.map(s=>`「${s}」`).join('、')}。已识别内容保留在预览中；请补充这些内容后再确认。`);error.changes=changes;error.unsupported=unsupported;throw error;}
  if(!Object.keys(changes).length)throw Error('没有识别到配置要求');
  return changes;
}
