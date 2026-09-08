#!/usr/bin/env python3
"""Publish a prepared, verified installer bundle using the owner's GitHub CLI login."""
import hashlib
import json
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

OWNER = 'Richard202019Wang'
REPOSITORY = OWNER + '/pokefleet-releases'

def gh(*args, check=True):
    result = subprocess.run(['gh', *args], text=True, capture_output=True)
    if check and result.returncode:
        raise RuntimeError(result.stderr.strip() or 'GitHub CLI operation failed')
    return result

def publish(directory):
    if not shutil.which('gh'):
        raise RuntimeError('请先安装 GitHub CLI：brew install gh，然后运行 gh auth login。')
    index = json.loads((directory / 'release-index.json').read_text())
    version = index['version']
    if not re.fullmatch(r'\d+\.\d+\.\d+', version) or index['repository'] != REPOSITORY:
        raise RuntimeError('发布配置不匹配')
    login = gh('api', 'user', '--jq', '.login').stdout.strip()
    if login.lower() != OWNER.lower():
        raise RuntimeError('请使用 ' + OWNER + ' 的 GitHub 账号登录 gh auth login。')
    if index.get('data_archives') and any(not (directory / 'assets' / name).is_file() for name in index['assets']):
        for archive_name in index['data_archives']:
            if pathlib.Path(archive_name).name != archive_name or '\\' in archive_name or not archive_name.endswith('.zip'):
                raise RuntimeError('无效的配套文件名')
            archive = next((p for p in (directory / archive_name, directory.parent / archive_name) if p.is_file()), None)
            if archive is None:
                raise RuntimeError('请将配套文件 ' + archive_name + ' 放到发布目录内或其上一级文件夹，再重新运行；无需解压配套文件。')
            print('正在读取并校验配套安装文件。', flush=True)
            (directory / 'assets').mkdir(exist_ok=True)
            with zipfile.ZipFile(archive) as bundle:
                for item in bundle.infolist():
                    name = item.filename
                    if pathlib.Path(name).name != name or '\\' in name or name not in index['assets']:
                        raise RuntimeError('配套包包含无效文件：' + name)
                    target = directory / 'assets' / name
                    if target.is_file():
                        continue  # every existing file is verified below
                    expected = index['assets'][name]
                    if item.file_size != expected['size']:
                        raise RuntimeError('配套文件大小不匹配：' + name)
                    temporary = None
                    try:
                        digest = hashlib.sha512()
                        with bundle.open(item) as source, tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as output:
                            temporary = pathlib.Path(output.name)
                            for block in iter(lambda: source.read(1024 * 1024), b''):
                                digest.update(block)
                                output.write(block)
                        if digest.hexdigest() != expected['sha512']:
                            raise RuntimeError('配套文件校验失败：' + name)
                        temporary.replace(target)
                    finally:
                        if temporary is not None:
                            temporary.unlink(missing_ok=True)
        if any(not (directory / 'assets' / name).is_file() for name in index['assets']):
            raise RuntimeError('发布包或配套文件不完整，请重新下载两份文件；本包无需从临时构建下载。')
    if any(not (directory / 'assets' / name).is_file() for name in index['assets']):
        run = index['source_run']
        commit = index.get('branch_commit', index['source_commit'])
        if not isinstance(run, int) or not re.fullmatch(r'[0-9a-f]{40}', commit):
            raise RuntimeError('构建来源不匹配')
        build = json.loads(gh('api', f'repos/{OWNER}/pokefleet/actions/runs/{run}').stdout)
        if build['head_sha'] != commit or build['status'] != 'completed' or build['conclusion'] != 'success':
            raise RuntimeError('指定构建尚未成功，不能发布')
        print('正在获取已验证的原生安装包，请等待下载完成。', flush=True)
        with tempfile.TemporaryDirectory(prefix='pf-release-') as temporary:
            gh('run', 'download', str(run), '--repo', OWNER + '/pokefleet', '--pattern', 'PokeFleet-Desktop-*', '--dir', temporary)
            (directory / 'assets').mkdir(exist_ok=True)
            for candidate in pathlib.Path(temporary).rglob('*'):
                safe_name = candidate.name.replace(' ', '-')
                if candidate.is_file() and safe_name in index['assets']:
                    digest = hashlib.sha512()
                    with candidate.open('rb') as stream:
                        for block in iter(lambda: stream.read(1024 * 1024), b''): digest.update(block)
                    if digest.hexdigest() != index['assets'][safe_name]['sha512']:
                        raise RuntimeError('构建文件校验不匹配：' + safe_name)
                    shutil.copyfile(candidate, directory / 'assets' / safe_name)
    assets = []
    for name, expected in index['assets'].items():
        if pathlib.Path(name).name != name or '\\' in name or name.startswith('.'):
            raise RuntimeError('无效的文件名')
        if not (name in ('latest.yml', 'latest-mac.yml') or
                (name.startswith('PokeFleet-Desktop') and version in name and name.endswith(('.exe', '.dmg', '.zip', '.blockmap')))):
            raise RuntimeError('不允许公开上传此文件：' + name)
        file = directory / 'assets' / name
        digest = hashlib.sha512()
        with file.open('rb') as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b''):
                digest.update(block)
        if file.stat().st_size != expected['size'] or digest.hexdigest() != expected['sha512']:
            raise RuntimeError('文件校验失败：' + name)
        assets.append(str(file))
    if not {'latest.yml', 'latest-mac.yml'}.issubset(index['assets']):
        raise RuntimeError('缺少更新清单')
    exists = gh('api', 'repos/' + REPOSITORY, check=False)
    if exists.returncode:
        if '404' not in exists.stderr:
            raise RuntimeError(exists.stderr.strip())
        gh('repo', 'create', REPOSITORY, '--public', '--add-readme', '--description', 'PokeFleet Desktop installers and update feeds')
    repo = json.loads(gh('api', 'repos/' + REPOSITORY).stdout)
    if repo['private'] or repo['full_name'].lower() != REPOSITORY.lower():
        raise RuntimeError('目标必须是指定的公开安装包仓库；脚本不会修改已有仓库的可见性。')
    tag = 'v' + version
    current = gh('release', 'view', tag, '--repo', REPOSITORY, '--json', 'isDraft', check=False)
    if current.returncode == 0:
        if not json.loads(current.stdout)['isDraft']:
            raise RuntimeError('此正式版本已发布，不能覆盖；请发布更高版本。')
    else:
        # A second API call distinguishes a missing tag from auth/network failures.
        probe = gh('api', 'repos/' + REPOSITORY + '/releases/tags/' + tag, check=False)
        if probe.returncode == 0 or '404' not in probe.stderr:
            raise RuntimeError('无法确认发布状态，请稍后重试。')
        gh('release', 'create', tag, '--repo', REPOSITORY, '--draft', '--title', 'PokeFleet Desktop ' + version,
           '--notes-file', str(directory / 'release-notes.md'))
    print('校验完成，正在上传安装包；中断后可重新运行续传。', flush=True)
    for asset in assets:
        gh('release', 'upload', tag, asset, '--repo', REPOSITORY, '--clobber')
    # Only expose the update feed after all selected assets were uploaded.
    # A draft does not necessarily have a tag ref yet. gh release view resolves
    # drafts by listing releases; the REST tags endpoint can return 404 here.
    release_id = json.loads(gh('release', 'view', tag, '--repo', REPOSITORY, '--json', 'databaseId').stdout)['databaseId']
    if not isinstance(release_id, int) or release_id < 1:
        raise RuntimeError('无效的草稿发布编号')
    remote = json.loads(gh('api', 'repos/' + REPOSITORY + '/releases/' + str(release_id)).stdout)
    expected_names = {pathlib.Path(a).name for a in assets}
    remote_names = {a['name'] for a in remote['assets']}
    if remote_names != expected_names:
        raise RuntimeError('草稿包含缺少或额外文件，请检查 Release 后再发布。')
    for asset in remote['assets']:
        if asset['size'] != index['assets'][asset['name']]['size']:
            raise RuntimeError('上传文件大小不匹配：' + asset['name'])
    gh('release', 'edit', tag, '--repo', REPOSITORY, '--draft=false', '--latest')
    print('发布成功：https://github.com/' + REPOSITORY + '/releases/tag/' + tag)

if __name__ == '__main__':
    try:
        publish(pathlib.Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else pathlib.Path(__file__).resolve().parent)
    except (RuntimeError, OSError, ValueError, KeyError, zipfile.BadZipFile) as error:
        print('尚未完成发布：' + str(error), file=sys.stderr)
        sys.exit(1)
