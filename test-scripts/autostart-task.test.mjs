import test from 'node:test';
import assert from 'node:assert/strict';
import { autoStartTaskScript, AUTO_START_TASK } from '../lib/system.js';
test('logon task uses interactive limited user and battery-compatible settings', () => {
  const script = autoStartTaskScript();
  assert.equal(AUTO_START_TASK, 'Zen-Dock-Logon');
  for (const expected of ['-AtLogOn -User $user', '-LogonType Interactive -RunLevel Limited', '-AllowStartIfOnBatteries', '-DontStopIfGoingOnBatteries', '-WorkingDirectory', '--hidden', '-ExecutionTimeLimit ([TimeSpan]::Zero)']) assert.ok(script.includes(expected), expected);
  assert.ok(!script.includes('-Delay'));
});
