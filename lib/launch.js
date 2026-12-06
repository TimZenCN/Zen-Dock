import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { APPS_FOLDER_TARGET, DATA_ROOT } from './config.js';

const execute = promisify(execFile);
const helper = fileURLToPath(new URL('./windows-shell-open.js', import.meta.url));

export async function openTargets(targets) {
  if (process.platform !== 'win32') throw new Error('直接启动文件仅支持 Windows');
  const resolved = targets.map((target) => APPS_FOLDER_TARGET.test(target)
    ? target
    : path.resolve(DATA_ROOT, target));
  const host = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cscript.exe');
  try {
    await execute(host, ['//Nologo', '//U', helper, ...resolved], {
      windowsHide: true,
      encoding: 'utf16le',
    });
  } catch (error) {
    const detail = [error.stdout, error.stderr].map((output) => output?.trim()).filter(Boolean).join('；');
    throw new Error(`Windows 打开目标失败：${detail || error.code || error.message}`);
  }
  return targets;
}
