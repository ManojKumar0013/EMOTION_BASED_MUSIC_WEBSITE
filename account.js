import { requestApi } from './api.js';

const deck = document.querySelector('.account-deck');
const events = typeof BroadcastChannel === 'function' ? new BroadcastChannel('nextune.account') : null;
let pending = false;
let view = 0;
let check = 0;
const el = id => document.getElementById(id);
const form = () => deck.querySelector('form[data-account]');

function concealPassword() {
  form().elements.password.type = 'password';
  el('showPassword').textContent = 'Show';
  el('showPassword').setAttribute('aria-label','Show password');
}
async function checkService() {
  const current = ++check;
  const submit = form().querySelector('[type=submit]');
  el('credentials').disabled = false;
  submit.disabled = true;
  el('retry').hidden = true;
  const recoveryLink = el('recoveryLink');
  const recoveryUnavailable = el('recoveryUnavailable');
  if (recoveryLink) recoveryLink.hidden = recoveryUnavailable.hidden = true;
  el('availability').textContent = 'Connecting to NexTune…';
  try {
    const identity = await requestApi('identity');
    if (current !== check) return;
    if (!identity || !Object.hasOwn(identity,'id')) throw Error();
    if (identity.id !== null) { location.replace('./'); return; }
    el('availability').textContent = '';
    submit.disabled = false;
    if (recoveryLink) {
      recoveryLink.hidden = !identity.mailEnabled;
      recoveryUnavailable.hidden = !!identity.mailEnabled;
    }
  } catch (error) {
    if (current !== check) return;
    const guest = error.status === 404 || error.status === 405;
    el('availability').textContent = guest
      ? 'This site offers guest listening. Open the server-hosted NexTune app to log in or create an account.'
      : 'The account service is unavailable. You can enter your details and retry the connection.';
    el('retry').hidden = false;
  }
}

async function switchForm(href,push) {
  const current = ++view;
  const target = new URL(href,location.href);
  try {
    const response = await fetch(target,{signal:AbortSignal.timeout(7000)});
    if (!response.ok) throw Error();
    const page = new DOMParser().parseFromString(await response.text(),'text/html');
    const next = page.querySelector('.account-deck');
    if (!next?.querySelector('form[data-account]')) throw Error();
    if (current !== view) return;
    ++check;
    if (push) history.pushState(null,'',target);
    deck.dataset.mode = next.dataset.mode;
    deck.querySelector('.auth-card').replaceWith(next.querySelector('.auth-card'));
    deck.querySelector('.switch-copy').replaceWith(next.querySelector('.switch-copy'));
    document.title = page.title;
    deck.classList.remove('switching');
    void deck.offsetWidth;
    deck.classList.add('switching');
    el('accountHeading').focus({preventScroll:true});
    await checkService();
  } catch {
    if (current === view) location.assign(target);
  }
}
deck.addEventListener('click',event => {
  const link = event.target.closest('a[data-switch]');
  if (link && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && event.button === 0) {
    event.preventDefault();
    if (!pending) switchForm(link.href,true);
  } else if (event.target.closest('#retry')) checkService();
  else if (event.target.closest('#showPassword')) {
    const password = form().elements.password;
    if (password.type === 'text') return concealPassword();
    password.type = 'text';
    el('showPassword').textContent = 'Hide';
    el('showPassword').setAttribute('aria-label','Hide password');
  }
});
window.addEventListener('popstate',() => {
  if (pending) location.reload();
  else switchForm(location.href,false);
});
deck.addEventListener('submit',async event => {
  event.preventDefault();
  const active = form();
  if (pending || active.querySelector('[type=submit]').disabled || !active.reportValidity()) return;
  ++view;
  ++check;
  const mode = active.dataset.account;
  const values = new FormData(active);
  const body = {email:values.get('email').trim(),password:values.get('password')};
  if (mode === 'signup') Object.assign(body,{name:values.get('name').trim(),langs:values.getAll('langs')});
  pending = true;
  el('credentials').disabled = true;
  el('formError').hidden = true;
  el('availability').textContent = mode === 'signup' ? 'Creating your account…' : 'Logging in…';
  let accepted = false;
  try {
    const result = await requestApi(mode,body);
    accepted = true;
    active.elements.password.value = '';
    concealPassword();
    const identity = await requestApi('identity');
    if (!result.user?.id || identity.id !== result.user.id) throw Error();
    events?.postMessage('changed');
    location.replace(mode === 'signup' && result.mailEnabled ? 'manage.html' : './');
  } catch (error) {
    el('availability').textContent = '';
    el('formError').textContent = accepted
      ? (mode === 'signup' ? 'Account created. ' : '')+'Check your connection, allow cookies, and log in again.'
      : error.status ? error.message : 'Check your connection and try logging in again.';
    el('formError').hidden = false;
    el('credentials').disabled = false;
    pending = false;
  }
});
events?.addEventListener('message',() => { if (!pending) checkService(); });
window.addEventListener('pagehide',() => { form().elements.password.value = ''; concealPassword(); });
window.addEventListener('pageshow',event => { if (event.persisted) {pending=false; checkService();} });
checkService();
