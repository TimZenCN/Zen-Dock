// 重复启动自动打开页面的规则自测：node test-scripts/auto-open.mjs
//
// 地址优先级必须稳定：runtime.url（日志抓到的真实地址，可能带 token）
// > item.url > 端口拼 127.0.0.1；三者都没有就返回 null，不能硬开一个页面。

import { webUrlOf } from '../lib/services.js';
import { normalizeConfig, validateConfig } from '../lib/config.js';

let pass = 0;
let fail = 0;

function t(name, got, want) {
  const ok = got === want;
  ok ? pass++ : fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : `  got=${got} want=${want}`}`);
}

t('runtime.url 优先', webUrlOf({ url: 'http://cfg:1/', port: 2 }, { url: 'http://real:9999/x?t=1' }), 'http://real:9999/x?t=1');
t('配置 url 次之', webUrlOf({ url: 'http://cfg:1/', port: 2 }, {}), 'http://cfg:1/');
t('端口拼回环地址', webUrlOf({ port: 8080 }), 'http://127.0.0.1:8080/');
t('都没有返回 null', webUrlOf({}), null);
t('runtime.url 为空串时回退配置', webUrlOf({ url: 'http://cfg:1/' }, { url: '' }), 'http://cfg:1/');

t('默认开启', normalizeConfig({}).settings.autoOpenOnDuplicate, true);
t('显式关闭保留', normalizeConfig({ settings: { autoOpenOnDuplicate: false } }).settings.autoOpenOnDuplicate, false);
t('显式关闭能通过校验', validateConfig(normalizeConfig({ settings: { autoOpenOnDuplicate: false } })).length, 0);
t(
  '非布尔值被校验拒绝',
  validateConfig(normalizeConfig({ settings: { autoOpenOnDuplicate: 'false' } })).some((e) =>
    e.includes('autoOpenOnDuplicate')
  ),
  true
);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
