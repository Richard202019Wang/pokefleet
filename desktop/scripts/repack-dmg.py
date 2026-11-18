#!/usr/bin/env python3
"""Update existing HFS+ files in a DMG template, preserving layout and symlinks.
Only replaces existing catalog files; refuses fragmented/overflow catalog forks.
Usage: repack-dmg.py prior.dmg hfs-partition.hfsx signed.app output.dmg version
"""
import pathlib,struct,plistlib,zlib,sys,math,time,hashlib,re
source,hfs,app,dest,version=sys.argv[1:];app=pathlib.Path(app)
u16=lambda b,o:struct.unpack_from('>H',b,o)[0];u32=lambda b,o:struct.unpack_from('>I',b,o)[0];u64=lambda b,o:struct.unpack_from('>Q',b,o)[0]
p32=lambda b,o,n:struct.pack_into('>I',b,o,n)
original=pathlib.Path(source).read_bytes();footer=bytearray(original[-512:]);assert footer[:4]==b'koly'
xml_offset,xml_len=struct.unpack_from('>QQ',footer,216);plist=plistlib.loads(original[xml_offset:xml_offset+xml_len]);entries=plist['resource-fork']['blkx']
def unpack(entry):
 block=entry['Data'];raw=bytearray(u64(block,16)*512);offset=u64(block,24)
 for i in range(u32(block,200)):
  typ,comment,start,n,off,length=struct.unpack_from('>IIQQQQ',block,204+i*40)
  if typ in (0,2,0x7ffffffe,0xffffffff):continue
  packed=original[offset+off:offset+off+length]
  data=zlib.decompress(packed) if typ==0x80000005 else packed if typ==1 else None
  assert data is not None and len(data)==n*512
  raw[start*512:(start+n)*512]=data
 assert zlib.crc32(raw)&0xffffffff==u32(block,72),'Template partition CRC mismatch'
 return raw
hfs_entry=next(e for e in entries if 'Apple_HFS' in e.get('Name',''))
buf=unpack(hfs_entry)
bs=u32(buf,1064);blocks=u32(buf,1068);assert len(buf)==blocks*bs and buf[1024:1026] in (b'H+',b'HX')
def fork(b,o):return u64(b,o),[struct.unpack_from('>II',b,o+16+8*i) for i in range(8)]
def readfork(f):
 size,ext=f;assert sum(n for _,n in ext)*bs>=size,'Overflow extents not supported'
 return bytearray(b''.join(buf[s*bs:(s+n)*bs] for s,n in ext)[:size])
def writefork(f,data):
 assert len(data)<=sum(n for _,n in f[1])*bs
 pos=0
 for s,n in f[1]:
  amount=min(n*bs,len(data)-pos)
  if amount>0:buf[s*bs:s*bs+amount]=data[pos:pos+amount];pos+=amount
 assert pos==len(data)
catfork=fork(buf,1296);cat=readfork(catfork);ns=u16(cat,32);rows={}
for base in range(0,len(cat),ns):
 if cat[base+8]!=255:continue
 for i in range(u16(cat,base+10)):
  off=base+u16(cat,base+ns-2*(i+1));kl,parent,n=struct.unpack_from('>HIH',cat,off);name=cat[off+8:off+8+n*2].decode('utf-16be');r=(off+2+kl+1)&~1;typ=u16(cat,r)
  if typ in (1,2):rows[u32(cat,r+8)]=(parent,name,r,typ)
def full(cid):
 parent,name,_,_=rows[cid];return full(parent)+'/'+name if parent in rows else name
allocation=fork(buf,1136);bitmap=readfork(allocation)
def allocated(i):return bool(bitmap[i//8]&(128>>(i%8)))
def mark(i,used):
 mask=128>>(i%8)
 if used:bitmap[i//8]|=mask
 else:bitmap[i//8]&=255^mask
changed=[];matched=set()
for cid,(_,name,off,typ) in rows.items():
 path=full(cid)
 if typ!=2:continue
 if rows[cid][0]==2 and name=='Install.txt':
  relative='Install.txt';data=('PokeFleet Desktop '+version+' - Apple Silicon\n\nStop tasks and quit the old app before updating.\nDrag PokeFleet Desktop.app onto Applications, replace, then eject this disk image.\nExisting settings and warehouse snapshots are retained.\nThis build is ad-hoc signed and is not Apple-notarized.\n').encode()
 elif '/'+app.name+'/' in path:
  relative=path.split('/'+app.name+'/',1)[1]
  if relative not in ['Contents/Info.plist','Contents/MacOS/PokeFleet Desktop','Contents/Resources/app.asar','Contents/_CodeSignature/CodeResources']:continue
  matched.add(relative)
  local=app/relative
  if local.is_symlink():data=str(local.readlink()).encode()
  else:
   assert local.is_file(),relative
   data=local.read_bytes()
 else:continue
 old=fork(cat,off+88)
 if readfork(old)==data:continue
 need=math.ceil(len(data)/bs);capacity=sum(n for _,n in old[1])
 if need<=capacity:
  # Release trailing extents when a replacement shrinks. Keep totalBlocks and
  # allocated extents consistent with the new fork length (including 7-Zip).
  ext=[];remaining=need
  for start,count in old[1]:
   keep=min(count,remaining)
   if keep:ext.append((start,keep));remaining-=keep
   for block_id in range(start+keep,start+count):mark(block_id,False)
  assert remaining==0
  ext += [(0,0)]*(8-len(ext));capacity=need
 else:
  ext=[(s,n) for s,n in old[1] if n]
  extra=need-capacity
  for block in range(blocks):
   if allocated(block):continue
   if ext and ext[-1][0]+ext[-1][1]==block:
    s,n=ext[-1];ext[-1]=(s,n+1)
   else:ext.append((block,1))
   mark(block,True);extra-=1
   if not extra:break
  assert not extra and len(ext)<=8,"Insufficient free HFS extents"
  ext+=[(0,0)]*(8-len(ext));capacity=need
 struct.pack_into('>QII',cat,off+88,len(data),0,capacity)
 for i,(s,n) in enumerate(ext):struct.pack_into('>II',cat,off+104+i*8,s,n)
 p32(cat,off+16,int(time.time())+2082844800);writefork((len(data),ext),data)
 changed.append((relative,len(data),hashlib.sha256(data).hexdigest()))
assert matched == {'Contents/Info.plist','Contents/MacOS/PokeFleet Desktop','Contents/Resources/app.asar','Contents/_CodeSignature/CodeResources'}, 'Template app name/path mismatch: required app files were not found'
# Root catalog key and thread contain the volume label, equal-length version change.
root_name=rows[2][1];new_name,count=re.subn(r'(?<=PokeFleet Desktop )\d+\.\d+\.\d+',version,root_name,count=1);assert count==1;old=root_name.encode('utf-16be');new=new_name.encode('utf-16be');assert len(old)==len(new);cat=cat.replace(old,new)
writefork(catfork,cat);writefork(allocation,bitmap);free=sum(not allocated(i) for i in range(blocks));p32(buf,1072,free);p32(buf,1092,u32(buf,1092)+1);p32(buf,1044,int(time.time())+2082844800)
buf[-1024:-512]=buf[1024:1536]
print('Updated HFS records:',changed,flush=True)
output=bytearray();master=bytearray();hfs_found=False
for entry in entries:
 block=bytearray(entry['Data']);assert block[:4]==b'mish';is_hfs=entry is hfs_entry;raw=buf if is_hfs else unpack(entry)
 if is_hfs:hfs_found=True
 start_offset=len(output);struct.pack_into('>Q',block,24,start_offset)
 runs=[];crc=zlib.crc32(raw)&0xffffffff
 # 1 MiB UDZO chunks, including explicit zero runs. All offsets relative to dataOffset.
 for at in range(0,len(raw),1048576):
  data=raw[at:at+1048576]
  if not any(data):runs.append((0,0,at//512,len(data)//512,0,0));continue
  packed=zlib.compress(data,6);runs.append((0x80000005,0,at//512,len(data)//512,len(output)-start_offset,len(packed)));output.extend(packed)
 runs.append((0xffffffff,0,len(raw)//512,0,0,0));p32(block,200,len(runs));block=block[:204]+b''.join(struct.pack('>IIQQQQ',*r) for r in runs)
 struct.pack_into('>III',block,64,2,32,crc);block[76:200]=bytes(124);entry['Data']=bytes(block);master.extend(struct.pack('>I',crc));print('Compressed',entry.get('Name'),len(raw),'CRC',hex(crc),flush=True)
assert hfs_found
xml=plistlib.dumps(plist,sort_keys=False);data_len=len(output);output.extend(xml)
# UDIF data fork, resource XML, data/master CRC. Preserve partition table and image ID.
struct.pack_into('>QQ',footer,24,0,data_len);struct.pack_into('>QQ',footer,216,data_len,len(xml));struct.pack_into('>III',footer,80,2,32,zlib.crc32(output[:data_len])&0xffffffff);footer[92:216]=bytes(124)
struct.pack_into('>III',footer,352,2,32,zlib.crc32(master)&0xffffffff);footer[364:488]=bytes(124);output.extend(footer);pathlib.Path(dest).write_bytes(output)
print('Created',dest,len(output),'bytes',flush=True)
