#!/usr/bin/env python3
"""Verify ad-hoc Mach-O code pages and bundle Info/resource hashes (not notarization)."""
import hashlib,plistlib,struct,pathlib,sys
app=pathlib.Path(sys.argv[1]);contents=app/'Contents';info=(contents/'Info.plist').read_bytes();meta=plistlib.loads(info);binary=(contents/'MacOS'/meta['CFBundleExecutable']).read_bytes();assert binary[:4]==b'\xcf\xfa\xed\xfe','Expected arm64 Mach-O 64-bit'
u32=lambda b,o:struct.unpack_from('<I',b,o)[0];be=lambda b,o:struct.unpack_from('>I',b,o)[0]
o=32;sig=None
for _ in range(u32(binary,16)):
 cmd,size=struct.unpack_from('<II',binary,o)
 if cmd==0x1d:offset,length=struct.unpack_from('<II',binary,o+8);sig=binary[offset:offset+length]
 o+=size
assert sig and be(sig,0)==0xfade0cc0
parts={}
for i in range(be(sig,8)):
 typ,offset=struct.unpack_from('>II',sig,12+8*i);parts[typ]=sig[offset:offset+be(sig,offset+4)]
codes=[p for p in parts.values() if be(p,0)==0xfade0c02];assert codes
resources=(contents/'_CodeSignature/CodeResources').read_bytes();manifest=plistlib.loads(resources)
for cd in codes:
 hs,ht,ps=cd[36],cd[37],cd[39];hashfn={1:hashlib.sha1,2:hashlib.sha256,3:hashlib.sha256,4:hashlib.sha384}[ht];digest=lambda b:hashfn(b).digest()[:hs]
 offset,special,pages,limit=be(cd,16),be(cd,24),be(cd,28),be(cd,32);size=1<<ps
 assert pages==(limit+size-1)//size
 for i in range(pages):assert digest(binary[i*size:min((i+1)*size,limit)])==cd[offset+i*hs:offset+(i+1)*hs],('Code page mismatch',i)
 for slot,data in {1:info,2:parts.get(2),3:resources,5:parts.get(5),7:parts.get(7)}.items():
  if slot<=special and data is not None:assert digest(data)==cd[offset-slot*hs:offset-(slot-1)*hs],('Special slot mismatch',slot)
 assert be(cd,12)&2,'Expected ad-hoc signature flag'
print('Mach-O code pages, Info.plist and CodeResources hashes match; ad-hoc signature')
count=0
for name,value in manifest.get('files2',{}).items():
 p=contents/name
 if 'hash2' in value:assert hashlib.sha256(p.read_bytes()).digest()==value['hash2'],name;count+=1
 if 'hash' in value:assert hashlib.sha1(p.read_bytes()).digest()==value['hash'],name
 if 'symlink' in value:assert p.is_symlink() and str(p.readlink())==value['symlink'],name
print('Verified resource hashes:',count,'version:',meta['CFBundleVersion'])
print('This does not verify Apple notarization, Gatekeeper or native installation.')
