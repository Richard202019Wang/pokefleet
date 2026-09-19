import schema from './collection_protocol_schema.js';
// Small, bounded protobuf reader. It skips every field outside the selected
// inventory/statistics schema and never materializes Pokémon or login packets.
function definition(name,parent){return schema[name]??parent?.nested?.[name]??null;}
export function decodeInventory(bytes,method=4){
  if(typeof bytes==='string')bytes=Uint8Array.from(atob(bytes),c=>c.charCodeAt(0));
  if(!(bytes instanceof Uint8Array)||bytes.length>16*1024*1024)throw Error('库存响应过大或格式无效');
  let budget=150000;
  function decode(buffer,def,depth=0){
    if(depth>12)throw Error('库存响应层级过深');
    let pos=0;const result={},fields=new Map(Object.entries(def?.fields??{}).map(([key,v])=>[v.id,{key,...v}]));
    const integer=()=>{let n=0n,shift=0n;for(let i=0;i<10;i++){if(pos>=buffer.length)throw Error('库存响应被截断');const b=buffer[pos++];n|=BigInt(b&127)<<shift;if(!(b&128))return n;shift+=7n;}throw Error('库存数字无效');};
    while(pos<buffer.length){
      if(--budget<0)throw Error('库存响应字段过多');
      const tag=Number(integer()),wire=tag&7,field=fields.get(tag>>>3);if(!(tag>>>3))throw Error('库存字段编号无效');let value;
      if(wire===0){const n=integer();value=n<=BigInt(Number.MAX_SAFE_INTEGER)?Number(n):n.toString();if(field?.type==='bool')value=n!==0n;}
      else if(wire===2){const size=Number(integer());if(!Number.isSafeInteger(size)||size<0||pos+size>buffer.length)throw Error('库存响应被截断');const part=buffer.subarray(pos,pos+size);pos+=size;
        const nested=field&&definition(field.type,def);
        if(field?.keyType){const mapDef={fields:{key:{id:1,type:field.keyType},value:{id:2,type:field.type}},nested:def.nested};value=decode(part,mapDef,depth+1);}
        else if(nested)value=decode(part,nested,depth+1);
        else if(field?.type==='string')value=new TextDecoder().decode(part);
        else if(field?.rule==='repeated'){
          // Packed numeric/enumeration list.
          let off=0;value=[];while(off<part.length){let n=0n,shift=0n,ended=false;for(let i=0;i<10&&off<part.length;i++){const b=part[off++];n|=BigInt(b&127)<<shift;if(!(b&128)){ended=true;break;}shift+=7n;}if(!ended)throw Error('库存列表被截断');value.push(Number(n));}
        }
      }else if(wire===1||wire===5){const size=wire===1?8:4;if(pos+size>buffer.length)throw Error('库存响应被截断');const view=new DataView(buffer.buffer,buffer.byteOffset+pos,size);value=wire===5?view.getFloat32(0,true):view.getFloat64(0,true);pos+=size;}
      else throw Error('库存响应编码暂不支持');
      if(field&&value!==undefined){if(field.keyType){const key=String(value.key??'');if(!['__proto__','constructor','prototype'].includes(key))(result[field.key]??={})[key]=value.value;}else if(field.rule==='repeated')(result[field.key]??=[]).push(...(Array.isArray(value)?value:[value]));else result[field.key]=value;}
    }return result;
  }
  return decode(bytes,schema[Number(method)===5005?'GetInventoryResponseProto':'GetHoloholoInventoryOutProto']);
}
