// ============================================================
// Google Sign-In — real, verifiable identity for access control
// ============================================================
// Uses Google's own Identity Services library (loaded in index.html). A successful
// sign-in produces a short-lived, cryptographically signed token — Apps Script verifies
// this directly with Google on every request, so nobody can fake being someone else
// just by knowing the app's URL, unlike the old "anyone with the link" setup.
//
// GOOGLE_CLIENT_ID must exactly match the one in google-apps-script.gs's
// GOOGLE_CLIENT_ID constant — this is what proves a token was issued for OUR app.
//
// How an expired token is handled (and why):
// Google ID tokens only last about an hour. Before, the 10-second background sync
// called ensureToken(), and when the token had run out it threw the full-screen
// sign-in overlay over whatever was on screen — and signing back in re-ran the whole
// app's init(), which redrew the current view and wiped a half-typed entry (and
// started a second sync loop every time). Now:
//   • The token is renewed silently ~5 minutes BEFORE it expires, so normally the
//     user never notices anything.
//   • If the silent renewal can't produce a token, background work NEVER covers the
//     screen. Sync just pauses (shows Pending — everything is still saved on the
//     device) and a small banner with a Google sign-in button appears above the
//     page. Signing in from it resumes the session in place: no redraw, no re-init.
//   • The full-screen sign-in overlay is only used at startup (nothing is being typed
//     yet) and after an explicit Sign out.
const GOOGLE_CLIENT_ID = '374079870242-sf3snkj4k6pcd0k2aflj8j4agmeppgvu.apps.googleusercontent.com';

const Auth = {
  token: null,
  email: null,
  _tokenExpiry: 0,
  _onSignedIn: null,
  sessionExpired: false,      // true while the reconnect banner is up — drives the "Login expired" pill
  _initialized: false,
  _started: false,            // true once the app's init() has run — it must only ever run once
  _renewal: null,             // in-flight silent renewal (shared, so 6 sync calls don't fire 6 prompts)
  _credentialWaiters: [],
  _lastAttempt: 0,
  _backoffMs: 60000,          // spacing between silent attempts after a failure; grows to 10 min
  RENEW_AHEAD_MS: 5 * 60000,  // renew this long before expiry

  init(onSignedIn) {
    this._onSignedIn = onSignedIn;

    // Restore a cached token if it's still valid, so a page refresh doesn't force
    // signing in again every single time.
    const cached = localStorage.getItem('hb_auth_token');
    const cachedExpiry = parseInt(localStorage.getItem('hb_auth_expiry') || '0', 10);
    const cachedEmail = localStorage.getItem('hb_auth_email');
    if (cached && cachedExpiry > Date.now()) {
      this.token = cached;
      this.email = cachedEmail;
      this._tokenExpiry = cachedExpiry;
    }

    if (this.isTokenValid()) {
      this._start();
      return;
    }

    // Startup with an expired token (the usual "opened the app after a while" case).
    // Try a silent renewal first; only if that genuinely can't produce a token does the
    // full sign-in screen appear. Nothing is being typed yet, so a full screen is fine here.
    this._silentRenew({ force: true, showScreenIfPrompted: true }).then((ok) => {
      if (ok) this._start();
      else if (!this.isTokenValid()) this.showSignInScreen();
    });
  },

  // Runs the app exactly once, then keeps the token fresh in the background.
  _start() {
    this.hideSignInScreen();
    if (this._started) return;
    this._started = true;
    if (this._onSignedIn) this._onSignedIn();
    setInterval(() => this._keepAlive(), 60000);
    // Phones freeze timers while the app is in the background, so also check the
    // moment it comes back to the front.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this._keepAlive();
    });
  },

  _keepAlive() {
    if (!this._started || !navigator.onLine) return;
    if (this.token && this._tokenExpiry - Date.now() > this.RENEW_AHEAD_MS) return; // plenty of time left
    this._silentRenew().then((ok) => { if (!ok && !this.isTokenValid()) this.showBanner(); });
  },

  _whenGsiReady() {
    return new Promise((resolve) => {
      let attempt = 0;
      const check = () => {
        if (window.google && google.accounts && google.accounts.id) {
          if (!this._initialized) {
            google.accounts.id.initialize({
              client_id: GOOGLE_CLIENT_ID,
              callback: (response) => this._handleCredential(response),
              auto_select: true,          // lets a returning user be renewed without a click
              use_fedcm_for_prompt: true, // Google's current mechanism for One Tap in modern browsers
              cancel_on_tap_outside: false
            });
            this._initialized = true;
          }
          resolve(true);
        } else if (attempt++ < 20) {
          setTimeout(check, 250); // up to ~5 seconds waiting for the Google library to load
        } else {
          resolve(false);
        }
      };
      check();
    });
  },

  // Asks Google for a fresh token without user interaction. Resolves true if a valid
  // token is in hand afterwards. Never shows the full-screen overlay by itself (except
  // the startup path, which asks for it). Attempts are spaced out after failures so a
  // Google prompt card doesn't pop up every 10 seconds when renewal can't work.
  _silentRenew({ force = false, showScreenIfPrompted = false } = {}) {
    if (this._renewal) return this._renewal;
    if (!force && Date.now() - this._lastAttempt < this._backoffMs) {
      return Promise.resolve(this.isTokenValid());
    }
    this._lastAttempt = Date.now();

    this._renewal = this._whenGsiReady().then((ready) => new Promise((resolve) => {
      if (!ready) { resolve(false); return; }
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        this._credentialWaiters = this._credentialWaiters.filter((w) => w !== onCredential);
        clearTimeout(timer);
        resolve(ok);
      };
      const onCredential = () => finish(true);
      this._credentialWaiters.push(onCredential);
      // Safety net: if Google never reports back, don't hang the sync forever.
      const timer = setTimeout(() => finish(this.isTokenValid()), 15000);

      google.accounts.id.prompt((n) => {
        // Only "it's over" notices end the wait. The first notice is often just
        // "displayed", which arrives BEFORE any token — treating that as failure is
        // what used to make the sign-in screen appear even when renewal would work.
        const has = (fn) => typeof n[fn] === 'function' && n[fn]();
        if (showScreenIfPrompted && has('isDisplayed')) this.showSignInScreen();
        if (has('isNotDisplayed') || has('isSkippedMoment') || has('isDismissedMoment')) {
          // A credential can land a moment after the "dismissed" notice — give it a beat.
          setTimeout(() => finish(this.isTokenValid()), 600);
        }
      });
    })).then((ok) => {
      this._renewal = null;
      this._backoffMs = ok ? 60000 : Math.min(this._backoffMs * 2, 10 * 60000);
      return ok;
    });
    return this._renewal;
  },

  _handleCredential(response) {
    const token = response.credential;
    let payload;
    try { payload = this._decodeJwt(token); } catch (e) { return; }
    this.token = token;
    this.email = payload.email;
    this._tokenExpiry = payload.exp * 1000;
    this._backoffMs = 60000;
    localStorage.setItem('hb_auth_token', token);
    localStorage.setItem('hb_auth_expiry', String(this._tokenExpiry));
    localStorage.setItem('hb_auth_email', payload.email);
    this.hideSignInScreen();
    this.hideBanner();
    this._credentialWaiters.slice().forEach((w) => w());

    if (!this._started) {
      this._start();
    } else {
      // Already running — this was a renewal or a reconnect. Resume in place: push
      // anything that queued up while signed out, but do NOT redraw the screen
      // (a form may be half filled in). The regular poll handles redraws safely.
      if (typeof renderHeader === 'function') { try { renderHeader(); } catch (e) {} }
      if (typeof Sync !== 'undefined' && Sync.fullSync) Sync.fullSync().catch(() => {});
    }
  },

  _decodeJwt(token) {
    const base64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = decodeURIComponent(atob(base64).split('').map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join(''));
    return JSON.parse(json);
  },

  isTokenValid() {
    return !!this.token && this._tokenExpiry > Date.now() + 60000; // 1-minute safety buffer
  },

  // ---------- Full-screen sign-in (startup and after Sign out only) ----------
  showSignInScreen() {
    this.hideBanner();
    let overlay = document.getElementById('authOverlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'authOverlay';
      overlay.style.cssText = 'position:fixed;inset:0;background:var(--bg,#F7F3E9);z-index:9999;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:20px;padding:24px;text-align:center';
      overlay.innerHTML = `
        <p style="font-family:'Fraunces',serif;font-size:24px;font-weight:600;color:#2B2640;margin:0">Homebase</p>
        <p style="font-size:14px;color:#5B5568;max-width:280px;margin:0">Sign in with the Google account you were approved with to continue.</p>
        <div id="googleSignInBtn"></div>
      `;
      document.body.appendChild(overlay);
    }
    overlay.style.display = 'flex';
    this._renderGoogleButton('googleSignInBtn', { theme: 'filled_black', size: 'large', text: 'signin_with' }, true);
  },

  hideSignInScreen() {
    const overlay = document.getElementById('authOverlay');
    if (overlay) overlay.style.display = 'none';
  },

  // ---------- Non-blocking "session expired" banner ----------
  // Sits above everything (including the desktop form dialog) but covers only a strip
  // at the top — the page and any open form stay fully usable underneath it.
  showBanner() {
    const overlay = document.getElementById('authOverlay');
    if (overlay && overlay.style.display !== 'none') return; // full screen already up
    let banner = document.getElementById('authBanner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'authBanner';
      banner.setAttribute('role', 'status');
      banner.style.cssText = 'position:fixed;top:calc(10px + env(safe-area-inset-top));left:50%;transform:translateX(-50%);width:calc(100% - 24px);max-width:456px;z-index:500;display:flex;align-items:center;gap:10px;padding:10px 12px;background:#F5E3C4;border:1px solid #E3A94E;border-radius:14px;box-shadow:0 8px 24px rgba(43,38,64,0.12);font-size:12px;line-height:1.4;color:#6B4A12';
      banner.innerHTML = `
        <i class="ti ti-lock" style="font-size:18px;flex-shrink:0" aria-hidden="true"></i>
        <div style="flex:1;min-width:0">Your Google session expired. Keep working — your entries are saved and will sync once you reconnect.</div>
        <div id="authBannerBtn" style="flex-shrink:0"></div>
      `;
      document.body.appendChild(banner);
    }
    this.sessionExpired = true;
    this._refreshPill();
    if (banner.style.display === 'flex') return; // already showing, don't re-render the button
    banner.style.display = 'flex';
    this._renderGoogleButton('authBannerBtn', { theme: 'outline', size: 'small', text: 'signin', shape: 'pill' }, false);
  },

  hideBanner() {
    const banner = document.getElementById('authBanner');
    if (banner) banner.style.display = 'none';
    if (this.sessionExpired) { this.sessionExpired = false; this._refreshPill(); }
  },

  // Tapping the "Login expired" pill: bring the banner back into view (re-drawing its
  // Google button) and try one immediate silent renewal, skipping the back-off wait.
  reconnect() {
    const banner = document.getElementById('authBanner');
    if (banner) banner.style.display = 'none';
    this.showBanner();
    this._silentRenew({ force: true });
  },

  _refreshPill() {
    if (typeof renderSyncPill === 'function') { try { renderSyncPill(); } catch (e) {} }
  },

  // Google's own button always works, even when One Tap is in its cool-down period —
  // tapping it opens Google's account picker as a popup, leaving the page untouched.
  _renderGoogleButton(elId, options, alsoPrompt) {
    this._whenGsiReady().then((ready) => {
      const el = document.getElementById(elId);
      if (!el) return;
      if (!ready) {
        el.innerHTML = '<p style="font-size:12px;color:var(--red,#C9564F);margin:0">Couldn\'t load Google Sign-In — check your connection and reload.</p>';
        return;
      }
      el.innerHTML = '';
      google.accounts.id.renderButton(el, options);
      if (alsoPrompt) google.accounts.id.prompt(); // also offers One Tap if a Google session is active
    });
  },

  signOut() {
    this.token = null; this.email = null; this._tokenExpiry = 0;
    localStorage.removeItem('hb_auth_token');
    localStorage.removeItem('hb_auth_expiry');
    localStorage.removeItem('hb_auth_email');
    if (window.google && google.accounts && google.accounts.id) google.accounts.id.disableAutoSelect();
    this.showSignInScreen();
  },

  // Call before any sync request. Returns a valid token, silently renewing it via a
  // still-active Google session if possible. If that can't be done, it shows the small
  // reconnect banner (never the full-screen overlay) and returns null, which callers
  // treat the same as "not connected" — the change stays saved locally as pending.
  async ensureToken() {
    if (this.isTokenValid()) return this.token;
    const ok = await this._silentRenew();
    if (ok && this.isTokenValid()) return this.token;
    if (this._started) this.showBanner();
    return null;
  }
};
