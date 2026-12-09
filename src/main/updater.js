// Automatic updates with electron-updater, from a folder on a web server ("generic" provider:
// upload ScriptureFlow-Setup-<version>.exe, its .blockmap and latest.yml from the release folder).
// With "don't update on Sundays" (the default), nothing is checked, downloaded or installed on a
// Sunday, so a service never meets a new version; an update found earlier waits until Monday.
const { app } = require('electron');
const { EventEmitter } = require('events');

function isSunday(d) { return (d || new Date()).getDay() === 0; }

class Updater extends EventEmitter {
  constructor(opts) {
    super();
    this.isBusy = opts.isBusy || (() => false);
    this.config = { enabled: true, url: '', notSunday: true };
    this.state = 'idle';
    this.info = null;
    this.error = null;
    this.au = null;
  }

  updater() {
    if (this.au) return this.au;
    const { autoUpdater } = require('electron-updater');
    autoUpdater.logger = null;
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.on('checking-for-update', () => this.set('checking'));
    autoUpdater.on('update-not-available', () => this.set('current'));
    autoUpdater.on('update-available', (i) => { this.info = { version: i.version }; this.set('available'); this.maybeDownload(); });
    autoUpdater.on('download-progress', (p) => { this.progress = Math.round(p.percent || 0); this.set('downloading'); });
    autoUpdater.on('update-downloaded', (i) => { this.info = { version: i.version }; this.set('downloaded'); this.applyQuitRule(); });
    autoUpdater.on('error', (e) => { this.error = String(e && e.message || e).split('\n')[0].slice(0, 200); this.set('error'); });
    this.au = autoUpdater;
    return autoUpdater;
  }

  sundayBlocked() { return this.config.notSunday && isSunday(); }

  status() {
    return {
      state: this.state, version: app.getVersion(), available: this.info ? this.info.version : null,
      progress: this.progress || 0, error: this.error, sundayBlocked: this.sundayBlocked(),
      configured: !!this.config.url, packaged: app.isPackaged, enabled: !!this.config.enabled
    };
  }
  set(state) { this.state = state; this.emit('status', this.status()); }

  configure(cfg) {
    this.config = Object.assign({}, this.config, cfg || {});
    clearInterval(this.timer);
    if (this.canRun()) {
      this.updater().setFeedURL({ provider: 'generic', url: this.config.url.replace(/\/*$/, '/') });
      this.applyQuitRule();
      // check shortly after start, then every 6 hours (re-checking the Sunday rule each time)
      setTimeout(() => this.check(false), 20000);
      this.timer = setInterval(() => { this.applyQuitRule(); this.check(false); }, 6 * 3600 * 1000);
    }
    return this.status();
  }

  canRun() { return app.isPackaged && this.config.enabled && /^https?:\/\//i.test(this.config.url || ''); }

  // a downloaded update installs when ScriptureFlow closes, except on Sundays
  applyQuitRule() { if (this.au) this.au.autoInstallOnAppQuit = !this.sundayBlocked(); }

  async check(manual) {
    if (!app.isPackaged) { this.error = 'Updates only work in the installed app'; this.set('error'); return this.status(); }
    if (!/^https?:\/\//i.test(this.config.url || '')) { this.error = 'No update address set'; this.set('error'); return this.status(); }
    if (!manual && (!this.config.enabled || this.sundayBlocked())) { this.set(this.sundayBlocked() ? 'sunday' : 'idle'); return this.status(); }
    this.error = null;
    this.updater().setFeedURL({ provider: 'generic', url: this.config.url.replace(/\/*$/, '/') });
    try { await this.au.checkForUpdates(); } catch (e) { this.error = String(e.message || e).split('\n')[0]; this.set('error'); }
    return this.status();
  }

  maybeDownload() {
    if (this.sundayBlocked() || this.isBusy()) return;        // retried on the next check
    this.au.downloadUpdate().catch(e => { this.error = String(e.message || e).split('\n')[0]; this.set('error'); });
  }

  install() {
    if (this.state !== 'downloaded') throw new Error('No update has been downloaded');
    if (this.isBusy()) throw new Error('Stop recording and streaming first');
    this.au.quitAndInstall(false, true);
  }
}

module.exports = { Updater, isSunday };
