#!/usr/bin/env python3
"""Compare every application file/symlink in a DMG directly with the signed app.
Usage: verify-dmg-content.py final.dmg signed.app
Avoids extractor partial-write errors for large runtime files.
"""
import pathlib,struct,plistlib,zlib,sys,math,time,hashlib
source,app=sys.argv[1:];app=pathlib.Path(app)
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

count=0
for cid,(_,name,off,typ) in rows.items():
 path=full(cid)
 if typ!=2 or '/'+app.name+'/' not in path:continue
 relative=path.split('/'+app.name+'/',1)[1];target=app/relative
 data=readfork(fork(cat,off+88))
 expected=str(target.readlink()).encode() if target.is_symlink() else target.read_bytes()
 assert data==expected,relative
 count+=1
print('Final DMG: all',count,'application files and symlinks match signed app; partition CRCs verified')
