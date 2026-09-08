import hashlib
import importlib.util
import json
import pathlib
import subprocess
import tempfile
import unittest
import zipfile
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('publisher',pathlib.Path(__file__).with_name('publish-desktop-release.py'))
publisher=importlib.util.module_from_spec(spec);spec.loader.exec_module(publisher)

class PublicationTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.folder=pathlib.Path(self.temp.name);(self.folder/'assets').mkdir()
        self.names=['latest.yml','latest-mac.yml','PokeFleet-Desktop-0.1.5.dmg']
        self.index={'version':'0.1.5','repository':publisher.REPOSITORY,'assets':{}}
        for name in self.names:
            (self.folder/'assets'/name).write_bytes(b'fixture')
            self.index['assets'][name]={'sha512':hashlib.sha512(b'fixture').hexdigest(),'size':7}
        (self.folder/'release-index.json').write_text(json.dumps(self.index))
        (self.folder/'release-notes.md').write_text('Test')
        self.calls=[];self.created=False;self.release=False;self.uploaded=[]
    def mock_gh(self,*args,check=True):
        self.calls.append(args);out='';code=0;err=''
        if args[:2]==('api','user'):out=publisher.OWNER
        elif args==('api','repos/'+publisher.REPOSITORY):
            if self.created:out=json.dumps({'private':False,'full_name':publisher.REPOSITORY})
            else:code=1;err='HTTP 404'
        elif args[:2]==('repo','create'):self.created=True
        elif args[:2]==('release','view'):
            if not self.release:code=1;err='not found'
            elif args[-1]=='databaseId':out=json.dumps({'databaseId':123})
            else:out=json.dumps({'isDraft':True})
        elif args[:2]==('api','repos/'+publisher.REPOSITORY+'/releases/tags/v0.1.5'):
            code=1;err='HTTP 404'  # draft exists but the tag ref has not been created
        elif args[:2]==('api','repos/'+publisher.REPOSITORY+'/releases/123'):
            out=json.dumps({'assets':[{'name':n,'size':7} for n in self.uploaded]})
        elif args[:2]==('release','create'):self.release=True
        elif args[:2]==('release','upload'):self.uploaded.append(pathlib.Path(args[3]).name)
        elif args[:2]==('release','edit'):self.assertEqual(set(self.uploaded),set(self.names))
        else:self.fail('Unexpected command '+str(args))
        return subprocess.CompletedProcess(args,code,out,err)
    def test_create_draft_upload_then_publish(self):
        with patch.object(publisher.shutil,'which',return_value='/test/gh'),patch.object(publisher,'gh',side_effect=self.mock_gh):publisher.publish(self.folder)
        self.assertEqual(self.calls[-1][:2],('release','edit'))
        self.assertIn('--public',next(c for c in self.calls if c[:2]==('repo','create')))
    def test_corruption_stops_before_public_writes(self):
        (self.folder/'assets'/self.names[0]).write_bytes(b'bad')
        with patch.object(publisher.shutil,'which',return_value='/test/gh'),patch.object(publisher,'gh',return_value=subprocess.CompletedProcess([],0,publisher.OWNER,'')) as gh:
            with self.assertRaisesRegex(RuntimeError,'校验失败'):publisher.publish(self.folder)
            self.assertEqual(gh.call_count,1)  # identity check only; no public writes
    def test_upload_failure_keeps_release_draft(self):
        def broken(*args,**kwargs):
            if args[:2]==('release','upload'):raise RuntimeError('offline')
            return self.mock_gh(*args,**kwargs)
        with patch.object(publisher.shutil,'which',return_value='/test/gh'),patch.object(publisher,'gh',side_effect=broken):
            with self.assertRaisesRegex(RuntimeError,'offline'):publisher.publish(self.folder)
        self.assertFalse(any(c[:2]==('release','edit') for c in self.calls))

    def test_missing_assets_download_only_from_pinned_successful_build(self):
        self.index.update(source_run=123,source_commit='a'*40)
        (self.folder/'release-index.json').write_text(json.dumps(self.index))
        for name in self.names:(self.folder/'assets'/name).unlink()
        def download(*args,**kwargs):
            if args==('api',f'repos/{publisher.OWNER}/pokefleet/actions/runs/123'):
                return subprocess.CompletedProcess(args,0,json.dumps({'head_sha':'a'*40,'status':'completed','conclusion':'success'}),'')
            if args[:2]==('run','download'):
                root=pathlib.Path(args[-1])/'PokeFleet-Desktop-Example';root.mkdir()
                for name in self.names:(root/name.replace('PokeFleet-Desktop','PokeFleet Desktop')).write_bytes(b'fixture')
                return subprocess.CompletedProcess(args,0,'','')
            return self.mock_gh(*args,**kwargs)
        with patch.object(publisher.shutil,'which',return_value='/test/gh'),patch.object(publisher,'gh',side_effect=download):publisher.publish(self.folder)
        self.assertEqual(self.calls[-1][:2],('release','edit'))

    def companion(self, content=b'fixture', name=None):
        self.index['data_archives']=['PokeFleet-Assets.zip']
        (self.folder/'release-index.json').write_text(json.dumps(self.index))
        (self.folder/'assets'/self.names[-1]).unlink()
        with zipfile.ZipFile(self.folder/'PokeFleet-Assets.zip','w') as z:
            z.writestr(name or self.names[-1], content)

    def test_companion_bundle_publishes_without_ci_download(self):
        self.companion()
        with patch.object(publisher.shutil,'which',return_value='/test/gh'),patch.object(publisher,'gh',side_effect=self.mock_gh):publisher.publish(self.folder)
        self.assertEqual(self.calls[-1][:2],('release','edit'))
        self.assertEqual((self.folder/'assets'/self.names[-1]).read_bytes(),b'fixture')

    def test_invalid_companion_never_writes_release(self):
        for content,name,message in [(b'corrupt',None,'校验失败'),(b'fixture','../outside','无效文件')]:
            with self.subTest(message=message):
                (self.folder/'assets'/self.names[-1]).write_bytes(b'fixture')
                self.companion(content,name)
                with patch.object(publisher.shutil,'which',return_value='/test/gh'),patch.object(publisher,'gh',return_value=subprocess.CompletedProcess([],0,publisher.OWNER,'')) as gh:
                    with self.assertRaisesRegex(RuntimeError,message):publisher.publish(self.folder)
                    self.assertEqual(gh.call_count,1)
                self.assertFalse((self.folder/'assets'/self.names[-1]).exists())

if __name__=='__main__':unittest.main()
