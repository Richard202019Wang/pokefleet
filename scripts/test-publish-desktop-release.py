import hashlib
import importlib.util
import json
import pathlib
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('publisher',pathlib.Path(__file__).with_name('publish-desktop-release.py'))
publisher=importlib.util.module_from_spec(spec);spec.loader.exec_module(publisher)

class PublicationTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.folder=pathlib.Path(self.temp.name);(self.folder/'assets').mkdir()
        self.names=['latest.yml','latest-mac.yml','PokeFleet Desktop-0.1.5.dmg']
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
        elif args[:2]==('release','view'):code=1;err='not found'
        elif args[:2]==('api','repos/'+publisher.REPOSITORY+'/releases/tags/v0.1.5'):
            if self.release:out=json.dumps({'assets':[{'name':n,'size':7} for n in self.uploaded]})
            else:code=1;err='HTTP 404'
        elif args[:2]==('release','create'):self.release=True
        elif args[:2]==('release','upload'):self.uploaded.append(pathlib.Path(args[3]).name)
        elif args[:2]==('release','edit'):self.assertEqual(set(self.uploaded),set(self.names))
        else:self.fail('Unexpected command '+str(args))
        return subprocess.CompletedProcess(args,code,out,err)
    def test_create_draft_upload_then_publish(self):
        with patch.object(publisher.shutil,'which',return_value='/test/gh'),patch.object(publisher,'gh',side_effect=self.mock_gh):publisher.publish(self.folder)
        self.assertEqual(self.calls[-1][:2],('release','edit'))
        self.assertIn('--public',next(c for c in self.calls if c[:2]==('repo','create')))
    def test_corruption_stops_before_any_github_call(self):
        (self.folder/'assets'/self.names[0]).write_bytes(b'bad')
        with patch.object(publisher.shutil,'which',return_value='/test/gh'),patch.object(publisher,'gh') as gh:
            with self.assertRaisesRegex(RuntimeError,'校验失败'):publisher.publish(self.folder)
            gh.assert_not_called()
    def test_upload_failure_keeps_release_draft(self):
        def broken(*args,**kwargs):
            if args[:2]==('release','upload'):raise RuntimeError('offline')
            return self.mock_gh(*args,**kwargs)
        with patch.object(publisher.shutil,'which',return_value='/test/gh'),patch.object(publisher,'gh',side_effect=broken):
            with self.assertRaisesRegex(RuntimeError,'offline'):publisher.publish(self.folder)
        self.assertFalse(any(c[:2]==('release','edit') for c in self.calls))

if __name__=='__main__':unittest.main()
