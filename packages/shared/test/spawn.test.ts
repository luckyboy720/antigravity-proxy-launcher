import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildSpawnInvocation } from '../src/launch/spawn.ts';

describe('buildSpawnInvocation', () => {
  const env = { ComSpec: 'C:\\Windows\\system32\\cmd.exe' } as NodeJS.ProcessEnv;

  it('.exe 直接执行，参数原样透传', () => {
    const inv = buildSpawnInvocation('C:\\App\\Antigravity.exe', ['--proxy-server=x'], env);
    assert.equal(inv.command, 'C:\\App\\Antigravity.exe');
    assert.deepEqual(inv.args, ['--proxy-server=x']);
    assert.equal(inv.windowsVerbatimArguments, false);
  });

  it('.cmd 改由 cmd.exe 执行，并原样传参', () => {
    const exe = 'C:\\Users\\x\\AppData\\Roaming\\Antigravity\\bin\\agy-node.cmd';
    const inv = buildSpawnInvocation(exe, ['--version'], env);
    assert.equal(inv.command, 'C:\\Windows\\system32\\cmd.exe');
    assert.deepEqual(inv.args, ['/d', '/c', `"${exe}" --version`]);
    // cmd.exe 不认 Node 默认的引号转义，必须置 true
    assert.equal(inv.windowsVerbatimArguments, true);
  });

  it('.CMD 大写后缀同样识别为批处理', () => {
    const inv = buildSpawnInvocation('C:\\App\\run.CMD', [], env);
    assert.equal(inv.args[0], '/d');
    assert.equal(inv.windowsVerbatimArguments, true);
  });

  it('.bat 也走 cmd.exe', () => {
    const inv = buildSpawnInvocation('C:\\App\\agentapi.bat', ['--x'], env);
    assert.equal(inv.args[0], '/d');
    assert.ok(String(inv.args[2]).includes('agentapi.bat'));
  });

  it('没有 ComSpec 时回退到 cmd.exe', () => {
    const inv = buildSpawnInvocation('C:\\App\\agy.cmd', [], {} as NodeJS.ProcessEnv);
    assert.equal(inv.command, 'cmd.exe');
  });

  it('无参数时批处理命令不带尾随空格', () => {
    const inv = buildSpawnInvocation('C:\\App\\agy.cmd', [], env);
    assert.equal(inv.args[2], '"C:\\App\\agy.cmd"');
  });
});
