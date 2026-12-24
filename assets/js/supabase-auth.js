/* HFD Supabase Auth integration. Public publishable key only; never place service-role keys here. */
(function () {
  'use strict';
  const config = window.HFD_SUPABASE_CONFIG;
  const toast = (message, type = 'info') => {
    if (window.toast) return window.toast(message, type);
    const node = document.querySelector('.toast');
    if (node) { node.textContent = message; node.classList.add('show'); window.clearTimeout(window.__hfdAuthToastTimer); window.__hfdAuthToastTimer = window.setTimeout(() => node.classList.remove('show'), 4500); }
    else console.warn('[HFD]', message);
  };
  const safeReturnTo = () => {
    const returnTo = new URLSearchParams(location.search).get('returnTo');
    return ['ai.html', 'hfd-designer.html', 'hfd-designer-photo.html', 'hfd-designer-floor-plan.html', 'admin.html'].includes(returnTo)
      ? returnTo
      : 'index.html';
  };
  const absolutePage = (page) => new URL(page, document.baseURI || location.href).href;
  const setBusy = (form, busy, label) => {
    const button = form.querySelector('button[type="submit"]');
    if (!button) return;
    if (busy) { button.dataset.originalText = button.textContent; button.disabled = true; button.textContent = label; }
    else { button.disabled = false; button.textContent = button.dataset.originalText || button.textContent; }
  };
  const showUser = async (client, user) => {
    if (!user) {
      localStorage.removeItem('hfd-current-user');
      document.querySelectorAll('[data-account-link]').forEach(a => { a.href = 'login.html'; a.setAttribute('aria-label', 'Login'); });
      return;
    }
    let profile = null;
    try {
      const result = await client.from('profiles').select('full_name, phone, role, avatar_url').eq('id', user.id).maybeSingle();
      if (!result.error) profile = result.data;
    } catch (_) {}
    const meta = user.user_metadata || {};
    const current = { id: user.id, name: (profile && profile.full_name) || meta.full_name || meta.name || user.email, email: user.email, phone: (profile && profile.phone) || meta.phone || '', role: (profile && profile.role) || 'customer' };
    localStorage.setItem('hfd-current-user', JSON.stringify(current));
    localStorage.removeItem('hfd-demo-account');
    document.querySelectorAll('[data-account-link]').forEach(a => { a.href = 'account.html'; a.setAttribute('aria-label', 'My account'); });
  };

  document.addEventListener('DOMContentLoaded', async function () {
    const loginForm = document.querySelector('#login-form');
    const registerForm = document.querySelector('#register-form');
    const socialButtons = document.querySelectorAll('[data-social-auth]');
    const logoutButton = document.querySelector('#logout-button');
    if (!loginForm && !registerForm && !socialButtons.length && !logoutButton) return;
    if (!config || !config.url || !config.publishableKey || !window.supabase || !window.supabase.createClient) {
      toast('HFD account service is not configured. Please try again later.');
      return;
    }
    const client = window.supabase.createClient(config.url, config.publishableKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });
    window.HFD_SUPABASE = client;
    const sessionResult = await client.auth.getSession();
    await showUser(client, sessionResult.data && sessionResult.data.session ? sessionResult.data.session.user : null);
    client.auth.onAuthStateChange((_event, session) => { showUser(client, session ? session.user : null); });
    if (logoutButton) logoutButton.addEventListener('click', async function (event) {
      event.preventDefault();
      const { error } = await client.auth.signOut();
      if (error) { toast(error.message || 'Could not sign out.'); return; }
      localStorage.removeItem('hfd-current-user');
      location.href = 'index.html';
    });

    if (registerForm) registerForm.addEventListener('submit', async function (event) {
      event.preventDefault(); event.stopImmediatePropagation();
      const data = Object.fromEntries(new FormData(registerForm).entries());
      setBusy(registerForm, true, 'Creating account…');
      try {
        const { data: result, error } = await client.auth.signUp({
          email: String(data.email).trim(), password: data.password,
          options: { data: { full_name: String(data.name).trim(), phone: String(data.phone || '').trim() }, emailRedirectTo: absolutePage('login.html?confirmed=1') }
        });
        if (error) throw error;
        if (result.session) {
          await client.from('profiles').update({ full_name: String(data.name).trim(), phone: String(data.phone || '').trim() }).eq('id', result.user.id);
          toast('Your HFD account has been created successfully.');
          location.href = safeReturnTo();
        } else {
          toast('Account created. Please check your email to confirm your account, then sign in.');
          registerForm.reset();
        }
      } catch (error) { toast(error.message || 'Could not create your account. Please try again.'); }
      finally { setBusy(registerForm, false); }
    }, true);

    if (loginForm) loginForm.addEventListener('submit', async function (event) {
      event.preventDefault(); event.stopImmediatePropagation();
      const data = Object.fromEntries(new FormData(loginForm).entries());
      setBusy(loginForm, true, 'Signing in…');
      try {
        const { data: result, error } = await client.auth.signInWithPassword({ email: String(data.email).trim(), password: data.password });
        if (error) throw error;
        // A normal sign-in must never reopen a previous password-recovery form.
        sessionStorage.removeItem('hfd-password-recovery');
        if (location.hash) history.replaceState(null, document.title, location.pathname + location.search);
        await showUser(client, result.user);
        toast('Signed in successfully. Welcome to HFD!');
        location.href = safeReturnTo();
      } catch (error) { toast(error.message || 'Sign in failed. Check your email and password.'); }
      finally { setBusy(loginForm, false); }
    }, true);

    document.addEventListener('click', async function (event) {
      const button = event.target.closest('[data-social-auth]');
      if (!button) return;
      event.preventDefault(); event.stopImmediatePropagation();
      const provider = button.getAttribute('data-social-auth');
      if (!['google', 'facebook'].includes(provider)) return;
      button.disabled = true;
      try {
        const { error } = await client.auth.signInWithOAuth({ provider, options: { redirectTo: absolutePage('login.html?returnTo=' + encodeURIComponent(safeReturnTo())) } });
        if (error) throw error;
      } catch (error) { toast(error.message || 'Social sign-in is not available yet.'); button.disabled = false; }
    }, true);
  });
})();
