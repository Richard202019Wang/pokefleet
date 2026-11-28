import {resolveRosterText} from './value-roster.js';
import {createPagination} from '../ui/pagination.js';

export function installRosterImport({host,getDirectory,onApply}){
  const node=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
  const input=node('textarea'),file=node('input'),mark=node('input'),label=node('label'),result=node('div'),counts=node('p'),apply=node('button'),close=node('button','关闭');
  const heading=node('div'),controls=node('div'),fileLabel=node('label','读取 TXT ');
  heading.className='vf-heading';controls.className='vf-bar';heading.append(node('h3','导入账号名单'),close);
  input.rows=4;input.placeholder='12, 18, 25-30\nCID:14753\n名称:007';input.setAttribute('aria-label','账号名单');
  file.type='file';file.accept='.txt,text/plain';fileLabel.append(file);
  mark.type='checkbox';mark.checked=true;label.append(mark,' 同时加入指定名单');
  const keep=node('input'),keepLabel=node('label');keep.type='checkbox';keepLabel.append(keep,' 保留此前已选账号');
  counts.setAttribute('role','status');controls.append(label,keepLabel,apply);host.append(heading,node('p','数字和 #数字按完整轮换序号匹配；支持范围。纯数字 LPM 名称请写「名称:007」，CID 请写「CID:14753」。'),input,fileLabel,counts,result,controls);
  let matches=[],choices=new Map(),ids=[],page=1,source,readToken=0;
  function closeImport(){readToken++;host.hidden=true;file.value='';}
  close.onclick=closeImport;
  function parse(){
    page=1;choices.clear();result.replaceChildren();ids=[];apply.disabled=true;
    try{matches=resolveRosterText(input.value,source);draw();}catch(e){counts.textContent=e.message;}
  }
  function draw(){
    const unique=new Set();let ambiguous=0,unresolved=0,duplicates=0;
    const chosen=row=>row.options.length===1?row.options[0].id:choices.get(row.text);
    for(const row of matches){
      const id=chosen(row);
      if(!row.options.length)unresolved++;
      else if(!id)ambiguous++;
      else if(unique.has(id))duplicates++;else unique.add(id);
    }
    ids=[...unique];counts.textContent='已匹配 '+ids.length+' 个 · 重名待选 '+ambiguous+' · 未匹配或异常 '+unresolved+' · 重复 '+duplicates;
    apply.textContent='选中已匹配的 '+ids.length+' 个';apply.disabled=!ids.length;result.replaceChildren();
    for(const row of matches.slice((page-1)*20,page*20)){
      const line=node('div');line.className='vf-mapline';line.append(node('b',row.text));
      const format=r=>'#'+r.ordinal+'　'+(r.label||r.username)+' · '+r.username+' · CID '+r.id;
      if(!row.options.length)line.append(node('span',row.reason));
      else if(row.options.length===1)line.append(node('span',format(row.options[0])));
      else{const select=node('select');select.setAttribute('aria-label',row.text+' 重名账号');select.add(new Option('选择对应账号',''));
        for(const r of row.options)select.add(new Option(format(r),r.id));
        select.value=choices.get(row.text)||'';select.onchange=()=>{choices.set(row.text,select.value);draw();};line.append(select);}
      result.append(line);
    }
    if(matches.length>20)result.prepend(createPagination({page,pages:Math.ceil(matches.length/20),total:matches.length,label:'导入名单分页',onPage:n=>{page=n;draw();}}));
  }
  input.oninput=()=>{readToken++;parse();};
  file.onchange=async()=>{const f=file.files[0];if(!f)return;const token=++readToken;apply.disabled=true;
    try{const text=await f.text();if(token===readToken){input.value=text;parse();}}
    catch(e){if(token===readToken){ids=[];matches=[];result.replaceChildren();counts.textContent='文件读取失败：'+e.message;}}
    finally{if(token===readToken)file.value='';}
  };
  apply.onclick=()=>{if(!ids.length||apply.disabled)return;const live=getDirectory();if(ids.some(id=>!live.byId.get(id)?.eligible)){counts.textContent='部分账号已失效，请重新打开名单核对';apply.disabled=true;return;}
    onApply(ids,mark.checked,keep.checked);closeImport();};
  return ()=>{source=getDirectory();host.hidden=false;parse();input.focus();};
}
