"""Project observed Vortex 2.11 evidence into a held tracked-capture binding packet."""
import hashlib
import io
import json
import os
from pathlib import Path
import stat
import sys
import zipfile

TOOL = Path(__file__).resolve().parent
SCRATCH = TOOL.parents[2] / 'local-state'
HOST = Path('C:/Program Files/Vortex')


def require(ok, code):
    if not ok:
        raise ValueError(code)


def ordinary(p):
    require(p.is_absolute(), 'ABSOLUTE_BINDING_PATH_REQUIRED')
    for part in (*reversed(p.parents), p):
        s = part.lstat()
        require(not (getattr(s, 'st_file_attributes', 0) & 0x400 or stat.S_ISLNK(s.st_mode)),
                'BINDING_REPARSE_REFUSED')
    return s


def contents(p, limit):
    before = ordinary(p)
    require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and before.st_size <= limit,
            'BINDING_FILE_LIMIT_OR_ALIAS')
    stamp = lambda s: (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_nlink)
    with p.open('rb') as f:
        opened = os.fstat(f.fileno())
        require(stamp(opened) == stamp(before), 'BINDING_FILE_CHANGED')
        data = f.read(limit + 1)
        after_handle = os.fstat(f.fileno())
        require(len(data) == before.st_size and stamp(after_handle) == stamp(opened)
                and after_handle.st_ctime_ns == opened.st_ctime_ns, 'BINDING_FILE_CHANGED')
    # Windows path and handle queries report different ctime representations.
    after_path = ordinary(p)
    require(stamp(after_path) == stamp(before) and after_path.st_ctime_ns == before.st_ctime_ns,
            'BINDING_FILE_CHANGED')
    return data


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read(p, limit=8 * 1024 * 1024):
    return json.loads(contents(p, limit))


def pin(p, expected=None, limit=8 * 1024 * 1024):
    digest = sha(contents(p, limit))
    require(expected is None or digest == expected, 'SOURCE_PIN_CHANGED')
    return {'path': str(p), 'sha256': digest}


def resolve_extension_rows(rows, manifest, user_plugins, resident):
    known = {(entry['kind'], entry['folder']): entry['files'] for entry in manifest['extensions']}
    bundled = HOST / 'resources/app.asar.unpacked/bundledPlugins'
    roots = {'bundled': bundled, 'user': user_plugins}
    result = []
    observed = set()
    for row in rows:
        cell = row['dynamic']
        require(cell.get('present') is True and type(cell['value']) is bool, 'EXTENSION_KIND_UNAVAILABLE')
        if not cell['value']:
            continue
        require(row['path'].get('present') is True, 'DYNAMIC_EXTENSION_PATH_UNAVAILABLE')
        folder = Path(row['path']['value'])
        require(folder not in observed, 'DUPLICATE_DYNAMIC_EXTENSION')
        observed.add(folder)
        if folder == user_plugins / 'vortex-agent':
            refs = [{'path':'index.js','sha256':resident}]
        else:
            kind = next((name for name, root in roots.items() if folder.parent == root), None)
            refs = known.get((kind, folder.name))
        require(refs, 'DYNAMIC_EXTENSION_SOURCE_NOT_REVIEWED')
        result.append({'folder':str(folder),
                       'sources':[pin(folder/ref['path'],ref['sha256'],32*1024*1024) for ref in refs]})
    require(user_plugins / 'vortex-agent' in observed, 'RESIDENT_NOT_LOADED')
    return result


def unbound_controls(prepared, ready_map, tool_config, map_target):
    held = {**prepared, **tool_config, 'activationApproved':False, 'allActivationHold':True}
    info = {'name':'Tracked Nexus read capture', 'version':'1.0.0', 'author':'Local tooling'}
    ready = {'control':str(map_target), 'pluginPath':held['pluginPath'], 'purpose':held['purpose'],
             'preparedOnly':True, 'activationApproved':False, 'runtimeModules':len(held['modulePins']),
             'filesToCopy':ready_map, 'host':None}
    return held, info, ready


def prepare(kit, observed_path, ledger_path, archive, output):
    kit, observed_path, ledger_path, archive, output = (Path(os.path.abspath(p)) for p in (kit, observed_path, ledger_path, archive, output))
    require(output.is_relative_to(SCRATCH) and output != SCRATCH and not output.exists(),
            'NEW_BINDING_SCRATCH_REQUIRED')
    ordinary(output.parent)
    observed = read(observed_path)
    contract = read(kit/'TRACKED-CAPTURE-KIT.json')
    config = read(kit/'reviewed.prepared.json')
    ledger = read(ledger_path, 64*1024*1024)
    h = observed['health']
    context = {k:h[k] for k in ('gameId','profileId','gamePath','stagingPath','downloadPath','filesystemIds')}
    require(context['gameId']=='cyberpunk2077' and context['profileId']==contract['targetProfileId']
            and ledger['schema']=='root-current-physical-ledger/1' and ledger['health']==context,
            'DISK_BASELINE_CONTEXT_MISMATCH')
    require(observed['native']['appVersion']['value']=='2.11.0'
            and observed['native']['extensions']['complete'] is True
            and observed['native']['extensions']['pendingRemovalCount']==0
            and observed['native']['updater']['state']=='idle'
            and observed['activity']['nativeDialog']['count']==0
            and observed['activity']['collectionSession']['present'] is False
            and observed['quiet']['externalChanges']==observed['quiet']['activeDownloads']==observed['quiet']['installing']==0
            and observed['quiet']['automation']=={'install':False,'enable':False}
            and observed['local']['sourceAdmissionVerified'] is True
            and observed['local']['localArchiveInstallSupported'] is True, 'OBSERVED_NATIVE_STATE_NOT_QUIET')
    user_plugins = Path(os.environ['APPDATA'])/'Vortex/plugins'
    resident = read(user_plugins/'vortex-agent/provenance.json')['pluginSha256']
    manifest_path = TOOL/'stock-vortex-2.11.0-admission.json'
    manifest = read(manifest_path)
    rows = resolve_extension_rows(observed['native']['extensions']['loadedRows'],manifest,user_plugins,resident)
    require(len(rows)==observed['local']['reviewedDynamicExtensions'], 'DYNAMIC_EXTENSION_CENSUS_CHANGED')
    exe_pin = pin(HOST/'Vortex.exe',manifest['provenance']['vortexExeSha256'],300*1024*1024)
    asar_pin = pin(HOST/'resources/app.asar',manifest['appAsarSha256'],512*1024*1024)
    require(len(config['packages'])==1, 'ONE_TRACKED_PACKAGE_REQUIRED')
    package = config['packages'][0]
    download = observed['download']
    require(download['state']=='finished' and download['identityVerified'] is True
            and download['identityAmbiguous'] is False and 'installedModId' not in download
            and download['nexusModId']==package['nexusModId'] and download['nexusFileId']==package['nexusFileId']
            and download['size']==package['bytes'] and archive.parent==Path(context['downloadPath']),
            'TRACKED_ORIGINAL_IDENTITY_MISMATCH')
    payload = contents(archive,package['bytes'])
    require(len(payload)==package['bytes'] and sha(payload)==package['sha256'], 'ORIGINAL_ARCHIVE_BYTES_CHANGED')
    with zipfile.ZipFile(io.BytesIO(payload)) as zip_file:
        require(zip_file.testzip() is None, 'ORIGINAL_ARCHIVE_CRC_INVALID')
    require(sha(contents(archive,package['bytes']))==package['sha256'], 'ORIGINAL_ARCHIVE_CHANGED_DURING_CRC')
    candidate = archive.stem.strip()
    require(candidate==archive.stem and not any(ch in candidate for ch in '<>:\"/\\|?*'), 'REVIEW_INSTALL_NAME_DERIVATION')
    manifest_file = Path(context['gamePath'])/'vortex.deployment.json'
    pin(manifest_file,ledger['manifestSHA256'])
    source_pins={x['path']:x['sha256'] for x in [exe_pin,asar_pin,pin(TOOL/'guard.cjs'),pin(manifest_path)]}
    mapped_host_path = kit/'host.prepared.ps1'
    cfg, info, ready = unbound_controls(config, read(kit/'COPY-MAP.prepared.json'), {
        'health':context, 'expectedHostVersion':'2.11.0','guard':str(TOOL/'guard.cjs'), 'sourcePins':source_pins,
        'diskBaseline':pin(ledger_path,limit=64*1024*1024), 'manifestPath':str(manifest_file),
        'admissionFile':None,'admissionSHA256':None,'nativeTempPath':None,'nativeTempNodeId':None,
        'captureExpiresAtUTC':None,
        'pluginPath':str(user_plugins/f'tracked-capture-{package["nexusModId"]}-{package["nexusFileId"]}'),
        'packages':[{**package,'archive':str(archive),'requiredDownloadId':download['id'],
                     'expectedModId':candidate,'md5':hashlib.md5(payload,usedforsecurity=False).hexdigest(),
                     'crcVerified':True}]}, kit)
    # Own-local resident source admission supplies byte pins for the census;
    # it does not review the tracked helper's lookup or capture callback.
    admission={'newChangedSourceReviewComplete':False,'allDiskExtensions':rows,
               'observedResidentOwnLocalSourceAdmission':True,'trackedReadCaptureAdmissionGranted':False}
    packet={'status':'held', 'observedAtUTC':observed['observedAtUTC'],
        'readCaptureOnly':True,'approvalGranted':False,'materializationPermitted':False,
        'manifestPairs':len(ledger['records']),'settings':len(ledger['settings']),'loadedDynamicCount':len(rows),
        'trackedOwnerCandidate':candidate,
        'missingFields':['readNativeTempPathAndIdentity','trackedReadCaptureSourceAdmissionAndHostClosure',
            'freshToolsAndDeploymentActivityAndRootApproval','reviewBoundCaptureDeadline',
            'boundReadyMapAndReadOnlyEffectiveConfig'],
        'hostPathToPrepare':str(mapped_host_path)}
    output.mkdir()
    for name,value in [('BINDINGS-STATUS.json',packet),('SOURCE-ADMISSION.candidate.json',admission),
                       ('reviewed.held-candidate.json',cfg),('info.candidate.json',info),('READY.candidate.json',ready)]:
        with (output/name).open('x',encoding='utf-8',newline='\n') as f:
            json.dump(value,f,indent=2)
            f.write('\n')
    return packet


if __name__ == '__main__':
    if len(sys.argv) != 6:
        raise SystemExit('Usage: prepare-tracked-capture-bindings.py KIT NATIVE_OBSERVATION DISK_LEDGER ARCHIVE OUTPUT')
    print(json.dumps(prepare(*sys.argv[1:])))
