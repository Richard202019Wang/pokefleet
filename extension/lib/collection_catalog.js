import {pokemonCategory} from './collection_data.js';
// Independent public catalog; account observations never define the target universe.
const IMAGE_ROOT='https://cdn.jsdelivr.net/gh/PokeMiners/pogo_assets/Images/Pokemon%20-%20256x256/Addressable%20Assets/';
const safeFile=s=>typeof s==='string'&&/^[A-Za-z0-9_. -]+\.png$/.test(s);
export function assetIdentity(asset,speciesId,identity){
 const s=String(asset??'').replace(/\.s(?=\.icon\.png$)/,'').replace(/\.icon\.png$/,'');
 const m=s.match(/^pm(\d+)((?:\.[fcg][A-Z0-9_]+)*)$/);if(!m||Number(m[1])!==Number(speciesId))return {mapping:'unmapped'};
 const out={mapping:'exact'};for(const token of m[2].split('.').filter(Boolean)){
  const kind=token[0],name=token.slice(1);
  if(kind==='f'&&name==='GIGANTAMAX'){out.bread='gigantamax';continue;}
  if(kind==='f'&&/^MEGA/.test(name)){out.mapping='unmapped';continue;}
  const map=kind==='c'?identity.costumes:kind==='f'?identity.forms:null;
  if(kind==='g'){const gender={MALE:1,FEMALE:2,GENDERLESS:3}[name];if(gender)out.gender=gender;else out.mapping='unmapped';continue;}
  const candidates=[name,`${identity.species[speciesId]}_${name}`].filter(k=>Object.hasOwn(map??{},k));
  const values=[...new Set(candidates.map(k=>map[k]))];if(values.length!==1){out.mapping='unmapped';continue;}out[kind==='c'?'costume':'form']=values[0];
 }
 return out;
}
export function normalizeLeek(rows,identity,now=Date.now()){
 if(!Array.isArray(rows)||rows.length<100||rows.length>20000)throw Error('形态目录格式不正确');const out=[];
 for(const r of rows){const date=String(r.released_date??'').replaceAll('/','-');if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||Date.parse(date)>now)continue;
  const id=Number(r.dex),asset=String(r.aa_fn??'');if(!Number.isSafeInteger(id)||id<1||id>10000||!/^pm\d+(?:\.[fcg][A-Z0-9_]+)*$/.test(asset))continue;
  const keys=assetIdentity(asset,id,identity);const category=keys.bread??(keys.costume!=null||/hat|crown|costume|bow|scarf|cap|shirt/i.test(r.name_suffix??'')?'costume':(asset.includes('.f')||asset.includes('.g'))?'form':'all');
  // Base species already have a release list. The shiny target remains specific to this exact variant.
  for(const shiny of [false,true]){if(category==='all')continue;out.push({id:`leek:${asset}:${shiny?'shiny':'any'}`,speciesId:id,...keys,shiny:shiny?true:null,category:shiny?'shiny':category,variantCategory:category,label:String(r.name_suffix??'').replace(/\s+/g,' ').trim(),releaseDate:date,source:'LeekDuck',image:IMAGE_ROOT+asset+(shiny?'.s':'')+'.icon.png'});}
 }
 return out;
}
export function normalizeBackgrounds(rows,identity,backgroundMap){
 if(!Array.isArray(rows)||rows.length<10||rows.length>30000)throw Error('背景目录格式不正确');const out=new Map();
 for(const r of rows){const speciesId=Number(r.pokemon_id);if(!Number.isSafeInteger(speciesId)||speciesId<1||speciesId>10000)continue;
  const pairs=[...(Array.isArray(r.pokemon_backgrounds)?r.pokemon_backgrounds:[])];if(r.background_link)pairs.push({background:{bg_link:r.background_link,name:r.background_name},shiny_eligible:r.shiny_eligible});
  for(const p of pairs){const b=p.background;if(!safeFile(b?.bg_link)||!safeFile(r.img))continue;
   const keys=assetIdentity(r.img,speciesId,identity),backgroundId=backgroundMap[b.bg_link]??null;
   
   const exactKeys={variant:{...keys},matchMode:'background-any-form'};
   const id=`background:${speciesId}:${backgroundId??b.bg_link}`;
   out.set(id,{id,speciesId,...exactKeys,mapping:backgroundId!=null?'exact':'unmapped',backgroundId,backgroundKey:b.bg_link,category:'background',label:[r.costume_name??r.form_name,b.name].filter(Boolean).join(' · ').slice(0,160),source:'PoGoTrades',image:'https://pogotrades.com/images/pokemons/'+encodeURIComponent(r.img),backgroundImage:'https://pogotrades.com/images/BgImage/'+encodeURIComponent(b.bg_link)});
  }
 }
 return [...out.values()];
}
export function targetInCategory(t,category){return category==='all'||(category==='form'?t.variantCategory==='form'||t.category==='form':category==='costume'?t.variantCategory==='costume'||t.category==='costume':t.category===category);}
export function currentTargetStatus(target,pokemon,complete){
 const same=pokemon.filter(p=>Number(p.speciesId)===Number(target.speciesId));
 if(target.mapping==='unmapped')return null;
 let unknown=false;for(const p of same){let missing=false,uncertain=false;
  for(const [k,prop] of [['form','form'],['costume','costume'],['gender','gender'],['backgroundId','locationCardId']])if(target[k]!=null){if(p[prop]==null)uncertain=true;else if(String(p[prop])!==String(target[k]))missing=true;}
  if(target.normalForms){if(p.form==null)uncertain=true;else if(!target.normalForms.map(String).includes(String(p.form)))missing=true;}
  if(target.shiny===true&&!p.shiny)missing=true;
  if(target.bread&&!p[target.bread])missing=true;
  if(target.trait&&!pokemonCategory(p,target.trait))missing=true;
  if(!missing&&!uncertain)return true;if(!missing&&uncertain)unknown=true;
 }
 return unknown||!complete?null:false;
}
export function historyTargetStatus(t,entry,complete){
 if(t.mapping==='unmapped')return null;
 if(!entry)return null;
 // A capture count alone does not override positive registered-form evidence.
 const constraints=['form','costume','gender','backgroundId'].filter(k=>t[k]!=null);
 // Separate form/costume/background lists do not prove a combination was ever acquired.
 if(t.normalForms&&constraints.length||constraints.length>1||t.shiny===true&&constraints.some(k=>k!=='form')||t.bread&&constraints.length)return null;
 if(t.bread)return entry.categories?.[t.bread]??null;
 if(t.trait)return entry.categories?.[t.trait]??null;
 if(t.shiny===true&&t.form!=null)return entry.shinyForms?.includes(String(t.form))?true:null;
 if(t.shiny===true)return entry.categories?.shiny??null;
 if(constraints.length){const k=constraints[0],a=entry[{form:'forms',costume:'costumes',gender:'genders',backgroundId:'backgrounds'}[k]];return a?.includes(String(t[k]))?true:null;}
 return entry.categories?.all??(entry.caught>0?true:null);
}
export function buildTargets(catalog,variants,category='all'){
 const base=(catalog.species??[]).filter(r=>r.released&&(category!=='shiny'||r.shinyReleased)).map(r=>({id:'species:'+r.id+':'+category,speciesId:r.id,mapping:'exact',category,source:'PoGoAPI',image:`https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/${category==='shiny'?'shiny/':''}${r.id}.png`,...(category==='shiny'?{shiny:true}:['perfect','lucky','xxs','xxl'].includes(category)?{trait:category}:{})}));
 return [...(['all','shiny','perfect','lucky','xxs','xxl'].includes(category)?base:[]),...variants.filter(t=>targetInCategory(t,category))];
}

// Positive stock evidence also proves historical ownership; lack of stock never disproves it.
export function historicalTargetWithStock(target,entry,pokemon){
 return currentTargetStatus(target,pokemon,false)===true?true:historyTargetStatus(target,entry,false);
}
export function targetUnknownReason(target,pokemon=[],mode='current',complete=false){
 const same=pokemon.filter(p=>Number(p.speciesId)===Number(target.speciesId));
 if(target.mapping==='unmapped'){
  if(target.category==='background'){
   const ids=[...new Set(same.map(p=>p.locationCardId).filter(v=>v!=null&&String(v)!=='0').map(String))];
   if(target.mappingStatus==='conflict')return '原背景对应 #'+target.mappingPreviousId+' 需要重新核对'+(target.mappingCandidates?.length?'；当前图片候选 #'+target.mappingCandidates.join('、#'):'')+'，暂无法确认持有';
   if(target.mappingStatus==='ambiguous')return '背景原图对应多个游戏编号，需确认具体活动；候选 #'+(target.mappingCandidates??[]).join('、#');
   if(target.mappingStatus==='candidate')return '找到近似背景图片，尚未确认编号；候选 #'+(target.mappingCandidates??[]).join('、#');
   return (ids.length?'已读取此精灵的背卡 #'+ids.slice(0,8).join('、#')+'；':'')+'背景原图尚未匹配到唯一游戏编号；可点击更新对照目录重试';
  }
  return '目录中的形态或装扮尚未对应游戏编号';
 }
 if(mode==='history')return '历史登记不足，且保存的库存未提供此项目的持有证据';
 if(same.some(p=>currentTargetStatus(target,[p],true)===null))return target.category==='background'?'已读取此精灵，但部分库存未返回背卡编号':'已读取此精灵，但缺少核对所需的形态或装扮字段';
 return complete?'本次数据无法确认此项目':'库存未完整读取，暂不能判断缺少';
}
