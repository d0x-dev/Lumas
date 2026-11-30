"""Refresh the offline directory from a checkout of github.com/openai/plugins.

Usage: python scripts/sync-plugin-catalog.py [--checkout PATH] [--codex-home PATH]
Requires Pillow for resizing publisher artwork. No provider credentials are used.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
import json
from pathlib import Path
import re
import subprocess
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen
from xml.etree import ElementTree

from PIL import Image, ImageOps


ROOT = Path(__file__).resolve().parents[1]
ICONS = ROOT / 'src/renderer/public/plugin-icons'
CATALOG = ROOT / 'src/renderer/catalog/plugins.json'
DOCS = 'https://developers.openai.com/codex/plugins/'
# These packages advertise specialized backends or workflows. Show their
# marketplace descriptions without offering a partial local installation.
DIRECTORY_ONLY = {'boltz-api-cli', 'ngs-analysis', 'life-science-research', 'codex-security',
                  'crowdstrike-falcon-foundry', 'crowdstrike-falcon-fusion'}
BRAND_ASSETS = {
    'adobe': 'https://www.adobe.com/favicon.ico',
    'aws-core': 'https://aws.amazon.com/favicon.ico',
    'consensus': 'https://consensus.app/favicon.svg',
    'higgsfield': 'https://higgsfield.ai/icon.png',
    'lovable': 'https://lovable.dev/favicon-96x96.png',
    'meet': 'https://fonts.gstatic.com/s/i/productlogos/meet_2020q4/v1/web-96dp/logo_meet_2020q4_color_2x_web_96dp.png',
}


def fetch(url):
    req = Request(url, headers={'User-Agent': 'Mozilla/5.0 LumasCatalog/1.0'})
    with urlopen(req, timeout=25) as response:
        data = response.read(16 * 1024 * 1024 + 1)
    if len(data) > 16 * 1024 * 1024:
        raise ValueError('Unexpected asset size at ' + url)
    return data


def artwork(plugin_id, data):
    if not re.fullmatch(r'[a-z0-9-]+', plugin_id):
        raise ValueError('Invalid plugin name ' + plugin_id)
    if data.lstrip().startswith(b'<'):
        svg = ElementTree.fromstring(data)
        if svg.tag.rsplit('}', 1)[-1] != 'svg':
            raise ValueError('Expected SVG for ' + plugin_id)
        filename = plugin_id + '.svg'
        (ICONS / filename).write_bytes(data)
    else:
        filename = plugin_id + '.png'
        with Image.open(BytesIO(data)) as source:
            image = ImageOps.exif_transpose(source).convert('RGBA')
            image.thumbnail((128, 128), Image.Resampling.LANCZOS)
            image.save(ICONS / filename, optimize=True)
    return './plugin-icons/' + filename


def repo_location(source, revision):
    if source['source'] == 'local':
        return 'openai/plugins', revision, source['path'].removeprefix('./')
    repo = urlsplit(source['url']).path.strip('/').removesuffix('.git')
    if not re.fullmatch(r'[\w.-]+/[\w.-]+', repo) or urlsplit(source['url']).hostname != 'github.com':
        raise ValueError('Unsupported external marketplace source')
    head = subprocess.check_output(['git', 'ls-remote', 'https://github.com/' + repo + '.git', 'HEAD'], text=True).split()[0]
    return repo, head, source.get('path', '').strip('/')


def server_presets(config):
    presets = []
    for name, item in config.get('mcpServers', {}).items():
        # Take only the public endpoint. OAuth registrations, headers, env and
        # templates can be specific to Codex and must never become defaults.
        address = item.get('url', '')
        parsed = urlsplit(address)
        if parsed.scheme == 'https' and parsed.hostname and not (parsed.username or parsed.password or parsed.query or parsed.fragment or '$' in address):
            presets.append({'name': name, 'transport': 'http', 'url': address})
        elif item.get('command') == 'npx' and item.get('args') == ['-y', 'xcodebuildmcp@latest', 'mcp']:
            presets.append({'name': name, 'transport': 'stdio', 'command': 'npx', 'args': item['args']})
        elif item.get('command') == 'uvx' and name == 'aws-mcp' and re.fullmatch(
            r'git\+https://github\.com/aws/mcp-proxy-for-aws@[a-f0-9]{40}', (item.get('args') or ['', ''])[1]
        ) and item['args'][2:] == ['mcp-proxy-for-aws', 'https://aws-mcp.us-east-1.api.aws/mcp', '--skip-auth', '--metadata', 'INSTALL_SOURCE=agent-toolkit-core']:
            presets.append({'name': name, 'transport': 'stdio', 'command': 'uvx', 'args': item['args']})
    return presets


def public_entry(listing, checkout, revision, marketplaces):
    plugin_id = listing['name']
    repo, head, folder = repo_location(listing['source'], revision)
    base = f'https://raw.githubusercontent.com/{repo}/{head}/' + (folder + '/' if folder else '')
    link = f'https://github.com/{repo}/tree/{head}' + ('/' + folder if folder else '')
    if repo == 'openai/plugins':
        directory = checkout / folder
        names = [p.relative_to(directory).as_posix() for p in directory.rglob('*') if p.is_file()]
        read = lambda key: (directory / key).read_bytes()
    else:
        tree = json.loads(fetch(f'https://api.github.com/repos/{repo}/git/trees/{head}?recursive=1'))
        if tree.get('truncated'):
            raise ValueError('Incomplete file listing for ' + repo)
        prefix = folder + '/' if folder else ''
        names = [i['path'].removeprefix(prefix) for i in tree['tree'] if i['type'] == 'blob' and i['path'].startswith(prefix)]
        read = lambda key: fetch(base + quote(key))
    manifest = json.loads(read('.codex-plugin/plugin.json'))
    interface = manifest.get('interface', {})
    asset = (interface.get('logo') or interface.get('composerIcon') or '').removeprefix('./')
    if asset in names:
        image = read(asset)
        icon_source = base + quote(asset)
    else:
        icon_source = BRAND_ASSETS[plugin_id]
        image = fetch(icon_source)
    icon = artwork(plugin_id, image)
    skills, servers = [], []
    if plugin_id not in DIRECTORY_ONLY:
        skill_dir = (manifest.get('skills') or 'skills').removeprefix('./').strip('/')
        for path in sorted(names):
            if re.fullmatch(re.escape(skill_dir) + r'/[^/]+/SKILL\.md', path):
                skills.append({'name': path.split('/')[-2], 'url': base + quote(path)})
        if '.mcp.json' in names:
            servers = server_presets(json.loads(read('.mcp.json')))
        if plugin_id == 'lovable' and not servers:
            servers = [{'name': 'lovable', 'transport': 'http', 'url': 'https://mcp.lovable.dev/mcp'}]
    license_text = ''
    for filename in ('LICENSE', 'LICENSE.txt', 'LICENSE.md', 'NOTICE', 'NOTICE.txt'):
        if filename in names:
            license_text += '\n' + read(filename).decode('utf-8', errors='replace').strip() + '\n'
    notice = f"{plugin_id}\nSource: {link}\nIcon: {icon_source}\nPublisher: {interface.get('developerName') or manifest.get('author', {}).get('name') or repo}\n"
    if plugin_id == 'lovable':
        notice += 'MCP endpoint documentation: https://docs.lovable.dev/integrations/lovable-mcp-server\n'
    if manifest.get('license'):
        notice += 'Declared plugin license: ' + manifest['license'] + '\n'
    entry = {'id': plugin_id, 'name': interface.get('displayName') or listing.get('interface', {}).get('displayName') or plugin_id,
             'category': listing.get('category') or interface.get('category') or 'Other',
             'description': interface.get('shortDescription') or manifest['description'].split('\n')[0],
             'icon': icon, 'source': link, 'marketplace': marketplaces[0], 'skills': skills, 'servers': servers}
    if 'openai-api-curated' in marketplaces:
        entry['apiMarketplace'] = 'openai-api-curated'
    return entry, notice + license_text


def runtime_entries(home):
    locations = sorted((home / '.tmp/bundled-marketplaces').glob('*/plugins/*/.codex-plugin/plugin.json'))
    locations += sorted((home / 'plugins/cache').glob('*/*/*/.codex-plugin/plugin.json'), reverse=True)
    seen = set()
    for path in locations:
        manifest = json.loads(path.read_bytes())
        interface = manifest.get('interface') or {}
        name = manifest['name']
        if name in seen or not interface.get('displayName'):
            continue
        seen.add(name)
        parts = path.relative_to(home).parts
        marketplace = parts[2]
        asset = interface.get('logo') or interface.get('composerIcon')
        if not asset:
            raise ValueError('Missing publisher icon for ' + name)
        yield ({
            'id': name, 'name': interface['displayName'], 'description': interface['shortDescription'],
            'category': 'Codex runtime', 'hostOnly': True, 'marketplace': marketplace,
            'icon': artwork(name, (path.parent.parent / asset).read_bytes()), 'source': DOCS, 'skills': [], 'servers': [],
        }, f"{name}\nIcon: {name}@{marketplace} {manifest.get('version', '')}, {asset}\nPublisher: OpenAI\nSource: {DOCS}\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--checkout', type=Path)
    parser.add_argument('--codex-home', type=Path, default=Path.home() / '.codex')
    args = parser.parse_args()
    checkout = (args.checkout or args.codex_home / '.tmp/plugins').resolve()
    revision = subprocess.check_output(['git', '-C', str(checkout), 'rev-parse', 'HEAD'], text=True).strip()
    sources = {}
    for filename in ['marketplace.json', 'api_marketplace.json']:
        index = json.loads((checkout / '.agents/plugins' / filename).read_bytes())
        for item in index['plugins']:
            sources.setdefault(item['name'], (item, []))[1].append(index['name'])
    ICONS.mkdir(parents=True, exist_ok=True)
    CATALOG.parent.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(lambda pair: public_entry(pair[0], checkout, revision, pair[1]), sources.values()))
    results.extend(runtime_entries(args.codex_home))
    results.append(({'id': 'meet', 'name': 'Google Meet', 'category': 'Productivity',
                     'description': 'Look up conference records and meeting times.', 'source': 'https://developers.google.com/workspace/meet/api/guides/overview',
                     'icon': artwork('meet', fetch(BRAND_ASSETS['meet'])), 'skills': [], 'servers': []},
                    'meet\nPublisher: Google\nIcon: ' + BRAND_ASSETS['meet'] + '\n'))
    results.sort(key=lambda pair: pair[0]['name'].casefold())
    if len({entry['id'] for entry, _ in results}) != len(results):
        raise ValueError('Duplicate plugin ID')
    CATALOG.write_text(json.dumps([entry for entry, _ in results], ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    notices = 'Plugin artwork identifies the respective publishers and products. All trademarks belong to their owners.\n\n'
    (ICONS / 'SOURCES.txt').write_text(notices + '\n'.join(notice for _, notice in results), encoding='utf-8')
    print(f'Wrote {len(results)} plugins from openai/plugins {revision} and the local Codex marketplaces.')


if __name__ == '__main__':
    main()
