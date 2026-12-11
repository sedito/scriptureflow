// Speaker-profile loading (main process + evaluation harness).
//
// A profile is a folder under profiles/<id>/ holding a profile.json manifest and the data files it
// names (a Whisper prompt, hot-words, ASR corrections, trigger phrases and verse priors). This
// module only reads those files from disk and builds the raw object that src/shared/speakerprofile.js
// turns into a usable Profile; it holds no speaker-specific data of its own.
const fs = require('fs');
const path = require('path');
const { createProfile } = require('../shared/speakerprofile.js');

// Where profiles live: bundled beside the app in a packaged build, at the repo root in development.
function profilesDir(resDir) {
  const candidates = [
    resDir && path.join(resDir, 'profiles'),
    path.join(__dirname, '..', '..', 'profiles')
  ].filter(Boolean);
  for (const d of candidates) { try { if (fs.existsSync(d)) return d; } catch { /* ignore */ } }
  return candidates[candidates.length - 1];
}

function readText(dir, name) { try { return fs.readFileSync(path.join(dir, name), 'utf8'); } catch { return ''; } }
function readJson(dir, name) { try { return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch { return null; } }

// The raw contents of one profile folder (everything createProfile() needs).
function loadRaw(dir) {
  const meta = readJson(dir, 'profile.json') || {};
  const files = meta.files || {};
  return {
    meta,
    dir,
    whisperPrompt: readText(dir, files.whisperPrompt || 'whisper_prompt.txt'),
    hotwords: readText(dir, files.hotwords || 'hotwords.txt'),
    corrections: readJson(dir, files.corrections || 'corrections.json') || {},
    triggers: readJson(dir, files.triggers || 'triggers.json') || {},
    priors: readJson(dir, files.priors || 'priors.json') || {}
  };
}

// List the installed profiles as {id, name, dir} (manifest only; cheap).
function list(baseDir) {
  let entries = [];
  try { entries = fs.readdirSync(baseDir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const dir = path.join(baseDir, e.name);
    if (!fs.existsSync(path.join(dir, 'profile.json'))) continue;
    const meta = readJson(dir, 'profile.json') || {};
    out.push({ id: meta.id || e.name, name: meta.name || e.name, dir });
  }
  return out;
}

// Load a profile by id from baseDir and return a ready Profile, or null.
function load(baseDir, id) {
  const found = list(baseDir).find(p => p.id === id);
  if (!found) return null;
  return createProfile(loadRaw(found.dir));
}

// A small holder for the active profile, used by the main process. `active` is null when detection
// is "no profile" (the app behaves exactly as before any profile existed).
class ProfileManager {
  constructor(resDir) {
    this.baseDir = profilesDir(resDir);
    this.active = null;
    this.activeId = null;
  }
  list() { return list(this.baseDir); }
  setActive(id) {
    if (!id) { this.active = null; this.activeId = null; return null; }
    const p = load(this.baseDir, id);
    this.active = p; this.activeId = p ? id : null;
    return p;
  }
  // Raw payload for the renderer (JSON-serialisable: the original file contents, parsed in the page).
  rawFor(id) {
    const found = list(this.baseDir).find(p => p.id === id);
    return found ? loadRaw(found.dir) : null;
  }
}

module.exports = { profilesDir, loadRaw, list, load, createProfile, ProfileManager };
