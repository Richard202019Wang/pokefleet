import {SHEET_LIMITS} from '../lib/training_limits.js';
import {trainingForms,partnerOptions,formCostLabel} from '../lib/training_form.js';
import {evolutionTargets,speciesLabel,moveLabel,trainingOptions} from '../lib/training_plan.js';
import {newTarget,targetPools,candyRule,compileTarget} from '../lib/training_sheet_plan.js';

export function node(tag,cls='',text){
  const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;
}
export function button(text,fn,cls='ghost'){
  const b=node('button',cls,text);b.type='button';b.onclick=fn;return b;
}
export function field(label,control){
  const l=node('label','training-field');l.append(node('span','',label),control);return l;
}
export function list(values,value,change){
  const n=node('select');for(const [id,name] of values)n.append(new Option(name,String(id)));
  n.value=String(value);n.onchange=()=>change(n.value);return n;
}
export function input(value,fn,{type='text',min=0,step=1}={}){
  const n=node('input');n.type=type;n.value=value??'';
  if(type==='number'){n.min=min;n.step=step;}
  n.oninput=()=>fn(n.value);return n;
}
export function toggle(text,value,change){
  const n=node('input');n.type='checkbox';n.checked=value;n.onchange=()=>change(n.checked);
  const l=node('label','training-toggle');l.append(n,node('span','',text));return l;
}
export function disclosure(title,...children){
  const d=node('details','sheet-disclosure');d.open=true;d.append(node('summary','',title),...children);return d;
}
export function editTarget({catalog,getSnapshot,accountIds=[],current,mode,rules,open,close,commit,remove,move}){
  let r=structuredClone(current||newTarget()),tab=mode==='candy'?0:1,applyPower=false;
  function draw(){
    const o=r.options,wrap=node('div'),identity=node('div','training-grid');
    const species=input(r.id||'',()=>{});species.placeholder='输入编号或搜索名称';species.setAttribute('list','training-species');
    const speciesList=node('datalist');speciesList.id='training-species';
    for(const [id,p] of Object.entries(catalog.pokemon)){const opt=new Option(speciesLabel(catalog,id),id);opt.label=[p.nameZh,p.name].filter(Boolean).join(' · ');speciesList.append(opt);}
    species.onchange=()=>{const id=Number(species.value);if(id===r.id)return;if(!catalog.pokemon[id]){r.id=0;species.setCustomValidity('请选择有效的精灵编号');species.reportValidity();return;}
      r={...r,id,form:null,options:{...o,changeForm:0,partnerMode:'unique',formPartners:{},evolve:'keep',targetDex:0,targetForm:0,fastTargets:[],chargedTargets:[],secondTargets:[]}};draw();
    };
    identity.append(field(r.id?speciesLabel(catalog,r.id):'精灵编号',species),field('每号数量',input(r.qty,v=>r.qty=v,{type:'number',min:1})),speciesList);wrap.append(identity);
    const hint=node('p','sheet-editor-issue');hint.setAttribute('aria-live','polite');wrap.append(hint);
    const validate=()=>{
      let message='';
      if(r.id){try{compileTarget(r,mode,rules,catalog);}catch(e){message=e.message;}}
      if(hint.textContent!==message)hint.textContent=message;
    };
    const tabs=node('div','sheet-edit-tabs');
    if(mode!=='candy')for(const [i,label] of ['给糖','进化与强化','洗技能'].entries()){
      const b=button(label,()=>{tab=i;draw();});b.setAttribute('aria-pressed',String(tab===i));tabs.append(b);
    }
    const pane=node('div','training-grid sheet-pane');wrap.append(tabs,pane);
    if(tab===0){
      for(const [k,label] of [['regular','普通彩糖'],['xl','XL 彩糖']]){
        const n=input(r[k],v=>r[k]=v);n.placeholder='颗数、百分比或全部';pane.append(field(label,n));
      }
    }else if(tab===1){
      const forms=r.form==null?[0,...Object.keys(catalog.pokemon[r.id]?.forms||{}).map(Number)]:[r.form];
      const targets=new Map(forms.flatMap(form=>evolutionTargets(catalog,{speciesId:r.id,form})).map(t=>[t.dex+':'+t.form,t.label]));
      const evo=o.evolve==='target'?o.targetDex+':'+o.targetForm:o.evolve;
      pane.append(field('进化到',list([['keep','保持当前形态'],['highest','最高可达阶段'],...targets],evo,v=>{
        const ids=v.split(':');o.evolve=ids.length===2?'target':v;o.targetDex=Number(ids[0])||0;o.targetForm=Number(ids[1])||0;draw();
      })),field('强化到',list([['keep','保持当前等级'],['level','指定等级'],['max','最高可达']],o.power,v=>{o.power=v;draw();})));
      if(o.power==='level')pane.append(field('目标等级',input(o.targetLevel,v=>o.targetLevel=v,{type:'number',min:1,step:0.5})));
      if(o.power!=='keep')pane.append(toggle('允许使用 XL 强化',o.allowXL,v=>o.allowXL=v));
    }else{
      const pools=targetPools(catalog,r);
      for(const [k,label,base,elite] of [['fastTargets','普通技能','fast','eliteFast'],['chargedTargets','第一蓄力','charged','eliteCharged'],['secondTargets','已解锁的第二蓄力','charged','eliteCharged']]){
        const s=node('select');s.multiple=true;s.size=4;
        const allowed=[...pools[base],...(o.elite?pools[elite]:[])];
        for(const id of new Set([...allowed,...o[k]])){
          const opt=new Option(moveLabel(catalog,id)+(allowed.includes(id)?'':' · 当前不可用'),id);opt.selected=o[k].includes(id);s.append(opt);
        }
        s.onchange=()=>{o[k]=Array.from(s.selectedOptions,x=>+x.value);};
        const l=field(label,s);l.append(button('清除此槽',()=>{o[k]=[];draw();},'sheet-link'));pane.append(l);
      }
      pane.append(toggle('允许厉害学习器',o.elite,v=>{o.elite=v;draw();}));
    }
    const forms=trainingForms.filter(f=>f.dex===r.id);
    if(mode!=='candy'&&forms.length){
      const group=node('section','sheet-disclosure'), select=list([[0,'保持形态'],...forms.map(f=>[f.target,f.label])],o.changeForm||0,v=>{
        o.changeForm=Number(v);o.formPartners={};draw();
      });
      group.append(field('改变形态（最后执行）',select));
      const rule=forms.find(f=>f.target===o.changeForm);
      if(rule)group.append(node('p','muted',formCostLabel(o.changeForm,r.id)+'。前序动作完成后执行，材料不足会显示原因。'));
      if(rule?.partner){
        group.append(field('融合伙伴 · '+rule.partnerName,list([['unique','仅在普通伙伴恰好一只时使用'],['specified','逐账号指定伙伴']],o.partnerMode||'unique',v=>{o.partnerMode=v;draw();})));
        if(o.partnerMode!=='specified')group.append(node('p','muted','自动选择排除闪光、收藏、当前伙伴、满 IV 和带背景的精灵。没有唯一匹配时跳过。'));
        else{
          o.formPartners??={};
          const account=list([['','选择账号'],...accountIds.map(cid=>[cid,'CID '+cid])],'',readPartners);
          const choices=node('div'),message=node('p','muted');
          group.append(field('按账号选择（可多选，按勾选顺序使用）',account),message,choices);
          async function readPartners(cid){
            choices.replaceChildren();message.textContent=cid?'读取仓库…':'';
            if(!cid)return;
            try{
              const box=await getSnapshot(cid);if(account.value!==cid)return;
              const candidates=partnerOptions(box?.pokemon||[],rule);
              message.textContent=candidates.length?'执行前会核对所选实例。':'本地没有候选，请先采集这个账号。';
              for(const p of candidates){
                const id=String(p.instanceId),label=[p.name,'CP '+p.cp,'IV '+(p.iv??'?')+'%',p.shiny?'闪光':'',p.favorite?'收藏':'',id].filter(Boolean).join(' · ');
                choices.append(toggle(label,(o.formPartners[cid]||[]).includes(id),on=>{
                  const ids=new Set(o.formPartners[cid]||[]);if(on)ids.add(id);else ids.delete(id);o.formPartners[cid]=[...ids];
                }));
              }
            }catch(e){if(account.value===cid)message.textContent=e.message;}
          }
        }
      }
      wrap.append(group);
    }
    const more=node('div','training-grid sheet-extra');
    for(const [k,label] of [['regularReserve','普通彩糖至少保留'],['xlReserve','XL 彩糖至少保留']])more.append(field(label,input(r[k],v=>r[k]=v,{type:'number'})));
    r.selection??={};
    more.append(field('本行闪光限制',list([['any','沿用培养规则'],['normal','仅非闪光'],['shiny','仅闪光']],r.selection.nonShinyOnly?'normal':r.selection.shinyOnly?'shiny':'any',v=>{r.selection.nonShinyOnly=v==='normal';r.selection.shinyOnly=v==='shiny';})),
      field('本行极巨化限制',list([['any','沿用培养规则'],['either','极巨化或超极巨化'],['dynamax','仅极巨化'],['gigantamax','仅超极巨化']],r.maxType||'any',v=>{r.maxType=v;r.selection.maxOnly=v!=='any';})));
    if(mode!=='candy'){
      more.append(field('来源形态',list([['all','全部形态'],...Object.entries(catalog.pokemon[r.id]?.forms||{}).map(([k])=>[k,speciesLabel(catalog,r.id,+k)])],r.form??'all',v=>{r.form=v==='all'?null:+v;draw();})));
      for(const [k,label] of [['dustBudget','每只星尘上限'],['dustReserve','星尘保留'],['candyBudget','同族糖果上限'],['candyReserve','同族糖果保留'],['xlBudget','同族 XL 上限'],['xlReserve','同族 XL 保留'],['rareBudget','补普通彩糖上限'],['rareReserve','补普通彩糖保留'],['rareXLBudget','补 XL 彩糖上限'],['rareXLReserve','补 XL 彩糖保留'],['maxFast','普通学习器上限'],['maxCharged','蓄力学习器上限'],['fastReserve','普通学习器保留'],['chargedReserve','蓄力学习器保留']]){
        const n=input(o[k],v=>o[k]=v===''&&k.endsWith('Budget')?null:v,{type:'number'});if(k.endsWith('Budget'))n.placeholder='不限';more.append(field(label,n));
      }
      for(const [k,title] of [['allowCandy','使用同族糖果'],['useRareCandy','允许补普通彩糖'],['useRareXL','允许补 XL 彩糖']])more.append(toggle(title,o[k],v=>o[k]=v));
      more.append(toggle('同步此强化设置和预算到清单其他目标',applyPower,v=>applyPower=v));
    }
    wrap.append(disclosure('筛选与资源预算',more));
    if(current){
      const order=node('div','training-actions sheet-order-tools');
      function reorder(direction){
        try{prepare();move(direction,r,applyPower);}catch(e){hint.textContent=e.message;}
      }
      order.append(button('保存并上移',()=>reorder(-1)),button('保存并下移',()=>reorder(1)),button('移除目标',remove,'sheet-link'));
      wrap.append(order);
    }
    wrap.addEventListener('input',validate);wrap.addEventListener('change',validate);validate();
    function prepare(){
      if(!catalog.pokemon[r.id]||!Number.isSafeInteger(+r.qty)||+r.qty<1||+r.qty>SHEET_LIMITS.perAccount)throw Error('请检查精灵编号与每号数量（1–'+SHEET_LIMITS.perAccount+'）');
      for(const k of ['regular','xl']){candyRule(r[k]);if(!Number.isSafeInteger(+r[k+'Reserve'])||+r[k+'Reserve']<0)throw Error('保留量必须是非负整数');r[k+'Reserve']=+r[k+'Reserve'];}
      r.qty=+r.qty;r.options=trainingOptions(o);
    }
    open(current?'编辑目标':'添加目标',wrap,'保存目标',()=>{
      prepare();commit(r,applyPower);close();
    });
  }
  draw();
}
