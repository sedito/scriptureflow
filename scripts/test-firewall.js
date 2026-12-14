// Tests for the Windows Firewall verdict (src/main/firewall.js evaluate): node scripts/test-firewall.js
const { evaluate } = require('../src/main/firewall');
let pass = 0, fail = 0;
function t(name, rules, nets, want) {
  const got = evaluate(rules, nets);
  if (got === want) pass++; else { fail++; console.log('FAIL', name, 'want', want, 'got', got); }
}
const A = (profile, enabled = true) => ({ action: 'Allow', profile, enabled });
const B = (profile, enabled = true) => ({ action: 'Block', profile, enabled });
t('no rules', [], ['Public'], 'none');
t('allow any', [A('Any')], ['Public'], 'allowed');
t('allow private on public', [A('Private')], ['Public'], 'other-network');
t('allow private on private', [A('Private')], ['Private'], 'allowed');
t('block wins', [A('Private'), B('Public')], ['Public'], 'blocked');
t('block only', [B('Private, Public')], ['Private'], 'blocked');
t('domain', [A('Domain')], ['DomainAuthenticated'], 'allowed');
t('disabled rule ignored', [A('Any', false)], ['Public'], 'none');
t('block on other network only', [A('Any'), B('Public')], ['Private'], 'allowed');
t('no network known', [A('Private')], [], 'allowed');
t('two networks, one covered', [A('Private')], ['Private', 'Public'], 'allowed');
console.log(`firewall: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
