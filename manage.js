import { requestApi } from './api.js';
const el = id => document.getElementById(id);
let purpose, token;
function readLink() {
  const link = new URLSearchParams(location.hash.slice(1));
  purpose = link.get('purpose');
  token = link.get('token');
  if (token) history.replaceState(null,'',location.pathname);
}
readLink();
window.addEventListener('hashchange',() => { readLink(); init(); });
let owner;
let busy = false;
async function init() {
  for (const id of ['settings','retry','verify','reset','recovery','sendLink']) el(id).hidden = true;
  el('problem').textContent = '';
  try {
    const identity = await requestApi('identity');
    owner = identity.id;
    el('settings').hidden = !owner;
    el('sendLink').hidden = !owner || identity.verified || !identity.mailEnabled;
    el('reset').hidden = !(token && purpose === 'reset');
    el('verify').hidden = !(owner && token && purpose === 'verify');
    el('recovery').hidden = !identity.mailEnabled || !!token || !!owner;
    el('status').textContent = purpose === 'verify' && !owner ? 'Log in to the account that requested verification, then reopen your email link.' :
      !identity.mailEnabled && !token ? 'Email delivery is unavailable in this edition.' : !owner && !token ? 'Enter the email you verified on your account.' : '';
    el('accountName').textContent = identity.verified ? 'Email verified.' : 'Email ownership has not been verified.';
  } catch (error) {
    el('retry').hidden = error.status === 404 || error.status === 405;
    el('status').textContent = el('retry').hidden ? 'This edition supports guest listening. Accounts require the NexTune server.' : 'The account service is unavailable.';
  }
}
function action(id, run) {
  const control = el(id);
  control.addEventListener(control.matches('form') ? 'submit' : 'click', async event => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    el('problem').textContent = '';
    try { await run(control); }
    catch (error) { el('problem').textContent = error.message || 'Check your connection and try again.'; }
    finally { busy = false; }
  });
}
action('retry',init);
action('sendLink',async () => {
  await requestApi('verification',{},owner);
  el('status').textContent = 'Check your inbox for the latest verification link.';
});
action('verify',async () => {
  await requestApi('verify',{token},owner);
  el('verify').hidden = el('sendLink').hidden = true;
  el('accountName').textContent = 'Email verified.';
});
action('recovery',async form => {
  await requestApi('recovery',{email:form.elements.email.value});
  el('status').textContent = 'If this address has a verified account, a reset link will be sent.';
});
action('reset',async form => {
  await requestApi('reset',{token,password:form.elements.password.value});
  form.reset();
  location.replace('login.html');
});
action('erase',async () => {
  if (!confirm('Erase recent tracks, mood history and play counts on all devices?')) return;
  await requestApi('library',{type:'erase-history',userId:owner},owner);
  el('status').textContent = 'Listening history erased.';
});
action('download',async () => {
  const data = await requestApi('export',undefined,owner);
  const url = URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  const a = document.createElement('a'); a.href = url; a.download = 'nextune-account.json'; a.click();
  setTimeout(() => URL.revokeObjectURL(url),1000);
});
action('remove',async form => {
  await requestApi('delete-account',Object.fromEntries(new FormData(form)),owner);
  form.reset(); location.replace('./');
});
window.addEventListener('pageshow',e => { if (e.persisted) init(); });
init();
