import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { validateItem } from '../lib/config.js';

const exe = 'D:\\Program Files\\Example\\example.exe';
const appId = 'Example.App_123!App';
const app = 'shell:AppsFolder\\' + appId;
const missing = 'D:\\missing.lnk';
const shortcut = 'D:\\My Shortcuts\\Example.lnk';
const folder = 'D:\\My Folder';
const targets = [exe, app, missing, shortcut, folder];
const item = { id: 'tools', name: 'Tools', kind: 'launch', targets };
assert.deepEqual(validateItem(item), []);
for (const invalid of [[], [''], [false], ['https://example.org'], ['shell:AppsFolder\\']]) {
  assert.notEqual(validateItem({ ...item, targets: invalid }).length, 0);
}

const actions = [];
const errors = [];
let exitCode;
const objects = {
  'Shell.Application': {
    NameSpace(name) {
      assert.equal(name, 'shell:AppsFolder');
      return { ParseName: (id) => ({ InvokeVerb: () => actions.push(['app', id]) }) };
    },
    ShellExecute(target, args, workingDir, verb) {
      assert.equal(args, '');
      assert.equal(verb, 'open');
      actions.push(['path', target, workingDir]);
    },
  },
  'Scripting.FileSystemObject': {
    FolderExists: (target) => target === folder,
    FileExists: (target) => [exe, shortcut].includes(target),
    GetParentFolderName: path.win32.dirname,
  },
};
const helper = readFileSync(new URL('../lib/windows-shell-open.js', import.meta.url), 'utf8');
vm.runInNewContext(helper, {
  ActiveXObject: function (name) { return objects[name]; },
  WScript: {
    Arguments: { length: targets.length, Item: (i) => targets[i] },
    Echo: (message) => errors.push(message),
    Quit: (code) => { exitCode = code; },
  },
});
assert.deepEqual(actions, [
  ['path', exe, path.win32.dirname(exe)],
  ['app', appId],
  ['path', shortcut, path.win32.dirname(shortcut)],
  ['path', folder, ''],
]);
assert.equal(exitCode, 1);
assert.deepEqual(errors, [missing + ': File or folder not found']);
console.log('Windows Shell 请求顺序、缺失目标处理和条目校验通过');
