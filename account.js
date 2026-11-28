import { requestApi } from './api.js';

const form = document.querySelector('form[data-account]');
const mode = form.dataset.account;
const fields = document.querySelector('#credentials');
const status = document.querySelector('#availability');
const error = document.querySelector('#formError');
const retry = document.querySelector('#retry');
const password = form.elements.password;
const toggle = document.querySelector('#showPassword');
const events = typeof BroadcastChannel === 'function' ? new BroadcastChannel('nextune.account') : null;
let probing = false;
let submitting = false;

function concealPassword() {
  password.type = 'password';
  toggle.textContent = 'Show';
  toggle.setAttribute('aria-label', 'Show password');
}
function goHome() { location.replace('./'); }

async function checkService() {
  if (probing || submitting) return;
  probing = true;
  retry.hidden = true;
  fields.disabled = true;
  status.textContent = 'Connecting to NexTune…';
  try {
    const identity = await requestApi('identity');
    if (!identity || !Object.hasOwn(identity, 'id')) throw Error();
    if (identity.id !== null) { goHome(); return; }
    status.textContent = '';
    fields.disabled = false;
  } catch (e) {
    const guestOnly = e.status === 404 || e.status === 405;
    status.textContent = guestOnly
      ? 'This edition supports guest listening. Accounts require the NexTune server.'
      : 'The account service is unavailable. Retry or continue listening as a guest.';
    retry.hidden = guestOnly;
  } finally { probing = false; }
}

toggle.addEventListener('click', () => {
  if (password.type === 'text') return concealPassword();
  password.type = 'text';
  toggle.textContent = 'Hide';
  toggle.setAttribute('aria-label', 'Hide password');
});
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (fields.disabled || submitting || !form.reportValidity()) return;
  const values = new FormData(form);
  const body = { email: values.get('email').trim(), password: values.get('password') };
  if (mode === 'signup') Object.assign(body, { name: values.get('name').trim(), langs: values.getAll('langs') });
  fields.disabled = true;
  submitting = true;
  error.hidden = true;
  status.textContent = mode === 'signup' ? 'Creating your account…' : 'Logging in…';
  let accepted = false;
  try {
    const result = await requestApi(mode, body);
    accepted = true;
    password.value = '';
    concealPassword();
    const identity = await requestApi('identity');
    if (!result?.user?.id || identity.id !== result.user.id) {
      throw Error('Session cookie was unavailable.');
    }
    events?.postMessage('changed');
    if (mode === 'signup' && result.mailEnabled) location.replace('manage.html');
    else goHome();
  } catch (e) {
    status.textContent = '';
    if (accepted) {
      error.textContent = mode === 'signup'
        ? 'Your account was created, but your session could not be confirmed. Check your connection, allow cookies, then use the Log in link.'
        : 'Your session could not be confirmed. Check your connection, allow cookies, and log in again.';
    } else {
      error.textContent = e.status ? e.message : 'The request could not be confirmed. Check your connection and try logging in.';
    }
    error.hidden = false;
    submitting = false;
    fields.disabled = false;
  }
});
retry.addEventListener('click', checkService);
events?.addEventListener('message', checkService);
window.addEventListener('pagehide', () => {
  password.value = '';
  concealPassword();
});
window.addEventListener('pageshow', event => { if (event.persisted) checkService(); });
checkService();
