// Windows Firewall and ScriptureFlow: other devices connect in to this PC for the NDI picture and the
// phone remote. Windows lets the NDI name be seen on the network but blocks the picture until
// ScriptureFlow is allowed in, so OBS on another PC shows the name with a black picture.
//   check()  -> {state, network, rules}   state: 'allowed' | 'blocked' | 'none' | 'other-network' | 'unknown'
//   allow()  -> runs elevated (one Windows permission prompt): removes this program's rules and adds one
//               inbound "allow" rule for every network type (church networks are often marked Public)
'use strict';
const { execFile } = require('child_process');

function ps(script, timeout) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { encoding: 'utf8', windowsHide: true, timeout: timeout || 20000 }, (err, out, errOut) => {
        if (err) { err.stderr = errOut; reject(err); } else resolve(out);
      });
  });
}

const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";

// rules: [{action:'Allow'|'Block', profile:'Any'|'Private, Public'…, enabled:true}], networks: ['Public', …]
function evaluate(rules, networks) {
  const on = (rules || []).filter(r => r.enabled !== false);
  const nets = (networks || []).filter(Boolean);
  const covers = (r, n) => /any/i.test(r.profile || '') || new RegExp(n, 'i').test(r.profile || '') ||
    (n === 'DomainAuthenticated' && /domain/i.test(r.profile || ''));
  if (!on.length) return 'none';
  const relevant = (r) => !nets.length || nets.some(n => covers(r, n));
  if (on.some(r => r.action === 'Block' && relevant(r))) return 'blocked';
  if (on.some(r => r.action === 'Allow' && relevant(r))) return 'allowed';
  return on.some(r => r.action === 'Allow') ? 'other-network' : 'blocked';
}

async function check(exe) {
  // Only Windows has a per-application inbound firewall rule to inspect. On macOS the application
  // firewall (if on) prompts the user to allow incoming connections the first time, so there is
  // nothing to read or change here.
  if (process.platform !== 'win32') return { state: 'na', network: '', rules: [] };
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
$rules = @(Get-NetFirewallApplicationFilter -Program ${q(exe)} | Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' } |
  ForEach-Object { [pscustomobject]@{ action = "$($_.Action)"; profile = "$($_.Profile)"; enabled = ("$($_.Enabled)" -eq 'True') } })
$nets = @(Get-NetConnectionProfile | ForEach-Object { "$($_.NetworkCategory)" })
[pscustomobject]@{ rules = $rules; networks = $nets } | ConvertTo-Json -Depth 4 -Compress`;
  try {
    const j = JSON.parse((await ps(script)).trim() || '{}');
    const rules = [].concat(j.rules || []), networks = [].concat(j.networks || []);
    return { state: evaluate(rules, networks), network: networks.join(', '), rules };
  } catch (e) {
    return { state: 'unknown', network: '', rules: [], error: e.message };
  }
}

async function allow(exe) {
  if (process.platform !== 'win32') return check(exe);
  const inner =`Get-NetFirewallApplicationFilter -Program ${q(exe)} -ErrorAction SilentlyContinue | Get-NetFirewallRule | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName 'ScriptureFlow' -Description 'NDI picture and phone remote' -Direction Inbound -Program ${q(exe)} -Action Allow -Profile Any | Out-Null`;
  const b64 = Buffer.from(inner, 'utf16le').toString('base64');
  // Start-Process -Verb RunAs shows the Windows permission prompt; "No" makes it throw
  await ps(`Start-Process powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${b64}'`, 120000);
  return check(exe);
}

module.exports = { check, allow, evaluate };
