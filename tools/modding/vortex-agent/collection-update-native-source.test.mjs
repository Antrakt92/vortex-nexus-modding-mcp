import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const require = createRequire(import.meta.url);
const historicalRepo = process.env.VORTEX_EXTENSION_ADMISSION_REPO;
const compiler = process.env.VORTEX_TYPESCRIPT;
const collectionRoot = 'src/renderer/src/extensions/collections/';
const historicalCommits = [
  '41be6d4556568a605d6131b8c5ca90ff26dec6ac', // 2.9.1
  '0514276ed038745a059cf5230b289df6b576c87d', // 2.10.1
  '9c785f8ae3741def2421d6a1ed66cf52b1035414', // 2.11.0
];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// One Git process per file. Check each original blob independently before
// reusing the compiled text across the two isolated dialog models.
const compiled = new Map();
function compilePinnedSource({ts, repo, commits}, file, expectedHash) {
  const keys = commits.map(commit => `${commit}:${collectionRoot}${file}`);
  const data = execFileSync('git', ['-C', repo, 'cat-file', '--batch'], {
    input: keys.join('\n') + '\n',
  });
  let offset = 0, source;
  for (const key of keys) {
    const end = data.indexOf(10, offset);
    assert(end > offset);
    const header = /^([a-f0-9]{40}) blob (\d+)$/.exec(data.toString('ascii', offset, end));
    assert(header, key);
    const size = Number(header[2]);
    offset = end + 1;
    source = data.subarray(offset, offset + size);
    assert.equal(source.length, size);
    assert.equal(digest(source), expectedHash, key);
    offset += size;
    assert.equal(data[offset++], 10);
  }
  assert.equal(offset, data.length);
  const { outputText } = ts.transpileModule(source.toString('utf8'), {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  });
  return outputText;
}

function loadPinnedSource(source, file, expectedHash, imports) {
  const key = source.commits.join(',') + ':' + file + ':' + expectedHash;
  if (!compiled.has(key)) compiled.set(key, compilePinnedSource(source, file, expectedHash));
  const outputText = compiled.get(key);
  const exports = {};
  runInNewContext(outputText, {
    exports,
    require(specifier) {
      assert.ok(Object.hasOwn(imports, specifier), `Unexpected import: ${specifier}`);
      return imports[specifier];
    },
  }, { filename: file, timeout: 1000 });
  return exports;
}

function createNativeModel(source, adultContent) {
  class UserCanceled extends Error {}
  class ProcessCanceled extends Error {}
  const errors = { UserCanceled, ProcessCanceled };
  const game = 'cyberpunk2077';
  const oldModId = 'installed-fixture-r1';
  const slug = 'collection-fixture';
  const collection = { id: 17, name: 'Collection Fixture', slug, game: { domainName: game } };
  const revision = {
    id: 21,
    revisionNumber: 2,
    adultContent,
    collection,
    collectionChangelog: { description: 'Fixture changes', createdAt: '2026-11-28T10:00:00Z' },
    downloadLink: 'owned-fixture-download-link',
  };
  const loopback = 'http://127.0.0.1:1/fixture-r2.7z';
  const oldMod = { attributes: { name: collection.name } };
  const renderModName = mod => mod.attributes.name;
  const modal = { Header: 'header', Title: 'title', Body: 'body', Footer: 'footer' };
  const button = 'button';
  const dialog = loadPinnedSource(source, 'views/InstallDialog/InstallChangelogDialog.tsx',
    source.dialogHash, {
      react: {
        Component: class Component {},
        createElement: (type, props, ...children) => ({ type, props, children }),
        useCallback: fn => fn,
        useContext: () => ({}),
      },
      'react-bootstrap': { Button: button, Modal: modal, Media: { Left: 'left', Right: 'right' } },
      'react-i18next': { useTranslation: () => ({ t: label => label }) },
      ...(source.current ? { '@/ui/components/prose/markdown/Markdown': { Markdown: 'markdown' } }
        : { 'react-markdown': 'markdown', '../../../../util/opn': () => assert.fail('Unexpected browser access') }),
      'react-redux': { useSelector: () => 'en-US' },
      '../../../../contexts': {},
      '../../../../controls/FlexLayout': 'flex-layout',
      '../../../../controls/TooltipControls': { IconButton: 'icon-button' },
      '../../../../extensions/mod_management/util/modName': renderModName,
      '../../../../util/CustomErrors': errors,
      '../../../../util/makeReactive': state => state,
      '../../../../util/util': {},
      '../CollectionTile': 'collection-tile',
    });
  const handlers = loadPinnedSource(source, 'eventHandlers.ts',
    '7e2769980f6c7d44599829d4631ff022a181fd700e8dbc87deccc06af28b8a12', {
      path,
      '@vortex/shared': { unknownToError: error => error },
      bluebird: Promise,
      'node-7z': {},
      '../../actions': {},
      '../../extensions/analytics/mixpanel/modChangeAnalytics': {},
      '../../extensions/mod_management/util/modName': renderModName,
      '../../util/CustomErrors': errors,
      '../../util/fs': {},
      '../../util/getVortexPath': {},
      '../../util/selectors': { activeGameId: () => game },
      '../../util/util': {
        sanitizeFilename: name => name,
        toPromise: operation => new Promise((resolve, reject) => {
          operation((error, data) => error ? reject(error) : resolve(data));
        }),
      },
      './util/collectionUpdate': {},
      './util/deterministicReferenceTag': {},
      './util/readCollection': {},
      './util/transformCollection': {},
      './views/InstallDialog/InstallChangelogDialog': dialog,
    });

  const calls = [];
  const notifications = [];
  const downloadStopped = new ProcessCanceled('Model stops before any native download I/O');
  const api = {
    getState: () => ({ persistent: { mods: { [game]: { [oldModId]: oldMod } } } }),
    showErrorNotification: (...args) => notifications.push(args),
    async emitAndAwait(event, ...args) {
      calls.push(event);
      if (event === 'get-nexus-collection-revision') {
        assert.deepEqual(args, [slug, 2]);
        return [revision];
      }
      assert.equal(event, 'resolve-collection-url');
      assert.deepEqual(args, [revision.downloadLink]);
      return [[{ URI: loopback }]];
    },
    events: {
      emit(event, urls, metadata, filename, callback, install, options) {
        calls.push(event);
        assert.equal(event, 'start-download');
        assert.deepEqual(urls, [loopback]);
        assert.equal(metadata.game, game);
        assert.equal(metadata.source, 'nexus');
        assert.equal(metadata.nexus.ids.gameId, game);
        assert.equal(metadata.nexus.ids.collectionId, collection.id);
        assert.equal(metadata.nexus.ids.collectionSlug, slug);
        assert.equal(metadata.nexus.ids.revisionId, revision.id);
        assert.equal(metadata.nexus.ids.revisionNumber, revision.revisionNumber);
        assert.equal(metadata.nexus.revisionInfo, revision);
        assert.equal(filename, 'Collection Fixture-rev2.7z');
        assert.equal(install, 'never');
        assert.equal(options.allowInstall, false);
        callback(downloadStopped);
      },
    },
  };
  const onCollectionUpdate = handlers.onCollectionUpdate(api, { prepare: handler => handler() });
  const completion = new Promise((resolve, reject) => {
    onCollectionUpdate(game, slug, 2, 'nexus', oldModId, error => error ? reject(error) : resolve(error));
  });
  const rendered = new dialog.InstallChangelogDialog();
  const renderModal = () => {
    const element = rendered.render();
    return element.type(element.props);
  };
  return { calls, notifications, completion, renderModal, modal, button, downloadStopped };
}

function checkChangelog(source) {
  test(source.version + ' stock collection changelog distinguishes Later and Download Update before acquisition', {
    timeout: 5000,
    skip: source.repo && compiler ? false : 'Set ' + source.variable + ' and VORTEX_TYPESCRIPT',
  }, async t => {
    assert.equal(digest(readFileSync(compiler)), '3ae902c92cc44dace175c0e69e13a4b0899f6983c6121d76b9ab8dd5795e7675');
    const ts = require(compiler);
    for (const label of ['Later', 'Download Update']) {
      await t.test(label, async () => {
        const adultContent = label === 'Later';
        const model = createNativeModel({...source, ts}, adultContent);
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(model.calls, ['get-nexus-collection-revision']);
        const dialog = model.renderModal();
        assert.equal(dialog.type, model.modal);
        assert.equal(dialog.props.id, 'install-changelog-dialog');
        assert.equal(dialog.props.show, true);
        const body = dialog.children.find(element => element.type === model.modal.Body);
        const markdown = body.children.find(element => element.type === 'right').children
          .find(element => element.props.className === 'changelog-scroll').children[0];
        assert.equal(markdown.type, 'markdown');
        if (source.current) {
          assert.equal(markdown.props.isFromAdultContent, adultContent);
          assert.equal(markdown.props.markdown, 'Fixture changes');
        } else {
          assert.equal(markdown.children[0], 'Fixture changes');
        }
        const footer = dialog.children.find(element => element.type === model.modal.Footer);
        const choices = footer.children.filter(child => child.type === model.button);
        assert.deepEqual(choices.map(choice => choice.children[0]), ['Later', 'Download Update']);
        choices.find(choice => choice.children[0] === label).props.onClick();
        assert.equal(model.renderModal(), null);
        assert.equal(await model.completion, null);

        if (label === 'Later') {
          assert.deepEqual(model.calls, ['get-nexus-collection-revision']);
          assert.deepEqual(model.notifications, []);
        } else {
          assert.deepEqual(model.calls, ['get-nexus-collection-revision', 'resolve-collection-url', 'start-download']);
          assert.equal(model.notifications.length, 1);
          assert.equal(model.notifications[0][0], 'Failed to download collection');
          assert.equal(model.notifications[0][1], model.downloadStopped);
          assert.equal(model.notifications[0][2].warning, true);
          assert.equal(model.notifications[0][2].allowReport, false);
        }
      });
    }
  });
}

checkChangelog({
  version: '2.9.1–2.11.0', repo: historicalRepo, variable: 'VORTEX_EXTENSION_ADMISSION_REPO',
  commits: historicalCommits,
  dialogHash: '882e6bb4dbc44300806e9f1df7f1f23e4e5c4db692a02cf269af520722c3d063',
});
checkChangelog({
  version: '2.12.0', repo: process.env.VORTEX_212_SOURCE_REPO, variable: 'VORTEX_212_SOURCE_REPO',
  current: true, commits: ['a1de492abd5e1a6a93c3ff53fe042023e1537167'],
  dialogHash: '71d0b17de5a04b95a80a6db8b13ad7a86cbf697c6720f88ce8aefdebb0930531',
});
