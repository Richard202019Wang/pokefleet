#!/usr/bin/env python3
"""Patch version and ASAR integrity resources in an unsigned runtime.
Preserves all PE section offsets and the complete Electron executable.
"""
import pathlib,struct,json,re,sys

def resources(data):
 pe=struct.unpack_from('<I',data,0x3c)[0];assert data[pe:pe+4]==b'PE\0\0'
 sections=struct.unpack_from('<H',data,pe+6)[0];opt=pe+24;size=struct.unpack_from('<H',data,pe+20)[0]
 magic=struct.unpack_from('<H',data,opt)[0];dirs=opt+(112 if magic==0x20b else 96)
 rva=struct.unpack_from('<I',data,dirs+16)[0]
 def raw(addr):
  for i in range(sections):
   off=opt+size+i*40;vsize,va,rsize,ptr=struct.unpack_from('<IIII',data,off+8)
   if va<=addr<va+max(vsize,rsize):return ptr+addr-va
  raise ValueError('RVA outside sections')
 root=raw(rva)
 def name(x):
  if not x&0x80000000:return x
  p=root+(x&0x7fffffff);n=struct.unpack_from('<H',data,p)[0];return data[p+2:p+2+2*n].decode('utf-16le')
 def walk(off,keys):
  named,ids=struct.unpack_from('<HH',data,root+off+12)
  for i in range(named+ids):
   a,b=struct.unpack_from('<II',data,root+off+16+i*8);path=keys+[name(a)]
   if b&0x80000000:yield from walk(b&0x7fffffff,path)
   else:
    addr,length=struct.unpack_from('<II',data,root+b);yield path,raw(addr),length
 return list(walk(0,[]))

def inspect(data):
 rows=resources(data);version=[r for r in rows if r[0][0]==16];integrity=[r for r in rows if r[0][:2]==['INTEGRITY','ELECTRONASAR']]
 assert len(version)==len(integrity)==1
 _,v,n=version[0];fixed=data.index(b'\xbd\x04\xef\xfe',v,v+n)
 ms,ls=struct.unpack_from('<II',data,fixed+8);value='.'.join(map(str,[ms>>16,ms&65535,ls>>16,ls&65535]))
 _,i,k=integrity[0];meta=json.loads(data[i:i+k]);return rows,version[0],integrity[0],fixed,value,meta

if __name__=='__main__':
 if sys.argv[1]=='--verify':
  path,version,digest=sys.argv[2:];*_,actual,meta=inspect(pathlib.Path(path).read_bytes());assert actual==version+'.0' and meta[0]['value']==digest;print('Verified PE version and ASAR integrity:',actual);sys.exit(0)
 path,version,digest=sys.argv[1:];p=pathlib.Path(path);data=bytearray(p.read_bytes());_,vr,ir,fixed,old,meta=inspect(data)
 major,minor,patch=map(int,version.split('.'));new=version+'.0';_,v,n=vr
 before=data[v:v+n];oldshort='.'.join(old.split('.')[:3]);a=oldshort.encode('utf-16le');b=version.encode('utf-16le')
 if len(a)==len(b):resource=before.replace(a,b)
 else:
  # Rebuild the VERSIONINFO tree within its original allocation. Optional
  # InternalName/OriginalFilename strings can be omitted to make room.
  def rebuild(start,omit=False):
   length,vl,typ=struct.unpack_from('<HHH',before,start);pos=start+6;end=pos
   while before[end:end+2]!=b'\0\0':end+=2
   key=before[pos:end].decode('utf-16le');pos=(end+2+3)&~3
   value=bytes(before[pos:pos+(vl*2 if typ else vl)]);child=(pos+len(value)+3)&~3;children=[]
   while child+6<=start+length and struct.unpack_from('<H',before,child)[0]:
    block,size=rebuild(child,omit)
    if block:children.append(block)
    child=(child+size+3)&~3
   if omit and key in ('InternalName','OriginalFilename'):return b'',length
   if key in ('FileVersion','ProductVersion'):
    value=(value.decode('utf-16le').rstrip('\0').replace(oldshort,version)+'\0').encode('utf-16le');vl=len(value)//2
   result=bytearray(struct.pack('<HHH',0,vl,typ)+key.encode('utf-16le')+b'\0\0');result.extend(bytes((-len(result))%4));result.extend(value)
   for block in children:result.extend(bytes((-len(result))%4));result.extend(block)
   struct.pack_into('<H',result,0,len(result));return bytes(result),length
  resource=rebuild(0)[0]
  if len(resource)>n:resource=rebuild(0,True)[0]
  assert len(resource)<=n,'VERSIONINFO allocation too small'
  resource=resource.ljust(n,b'\0')
 data[v:v+n]=resource
 for offset in [8,16]:struct.pack_into('<II',data,fixed+offset,(major<<16)|minor,patch<<16)
 _,i,k=ir;assert len(meta)==1 and meta[0]['alg']=='SHA256';oldhash=meta[0]['value'];assert re.fullmatch('[a-f0-9]{64}',digest)
 content=data[i:i+k];assert content.count(oldhash.encode())==1;data[i:i+k]=content.replace(oldhash.encode(),digest.encode())
 assert len(data)==p.stat().st_size
 # Patch only the two fixed-size resources, avoiding a full executable rewrite.
 import os
 with p.open('r+b') as out:
  out.seek(v);assert out.write(data[v:v+n])==n
  out.seek(i);assert out.write(data[i:i+k])==k
  out.flush();os.fsync(out.fileno())
 assert p.read_bytes()==data
 *_,actual,meta=inspect(data);assert actual==new and meta[0]['value']==digest
 print('Windows version and integrity updated without rebuilding PE sections:',actual)
