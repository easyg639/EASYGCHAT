let csrfToken = '';
const escapeText = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));

async function request(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.method ? { 'X-CSRF-Token': csrfToken } : {}),
      ...options.headers
    }
  });
  const result = await response.json();
  if (response.status === 401) return window.location.assign('/login');
  if (!response.ok) throw new Error(result.error || 'Request failed.');
  return result;
}

async function loadAdmin() {
  const current = await fetch('/api/auth/me');
  if (!current.ok) return window.location.assign('/login');
  const identity = await current.json();
  if (identity.user.role !== 'admin') return window.location.assign('/');
  csrfToken = identity.csrfToken;
  const [stats, members, recentMessages] = await Promise.all([
    request('/api/admin/stats'), request('/api/admin/users'), request('/api/admin/messages')
  ]);
  document.querySelector('#stats-grid').innerHTML = [
    ['Members', stats.totalMembers, 'All registered accounts'],
    ['Online', stats.onlineMembers, 'Members connected now'],
    ['Messages', stats.messages, 'Messages currently visible'],
    ['Blocked', stats.blockedMembers, 'Accounts without access']
  ].map(([label, count, detail]) => `<article class="stat-card"><span>${label}</span><strong>${count}</strong><small>${detail}</small></article>`).join('');
  document.querySelector('#users-table').innerHTML = members.users.map((user) => `
    <tr>
      <td><div class="table-member"><span class="avatar avatar-small">${escapeText(user.username[0].toUpperCase())}</span><strong>${escapeText(user.username)}</strong></div></td>
      <td>${escapeText(user.email)}</td><td><span class="role-badge">${escapeText(user.role)}</span></td>
      <td>${new Date(user.createdAt).toLocaleDateString()}</td>
      <td><span class="status-badge ${user.online ? '' : 'status-offline'}">${user.online ? 'Online' : 'Offline'}</span></td>
      <td><span class="status-badge ${user.blocked ? 'status-blocked' : ''}">${user.blocked ? 'Blocked' : 'Active'}</span></td>
      <td>${user.role === 'admin' ? '' : `<button class="button ${user.blocked ? 'button-quiet' : 'button-danger'} block-button" data-id="${user.id}">${user.blocked ? 'Unblock' : 'Block'}</button>`}</td>
    </tr>`).join('');
  document.querySelector('#messages-table').innerHTML = recentMessages.messages.map((message) => `
    <tr>
      <td>${escapeText(message.username)}</td>
      <td>${message.conversation === 'group' ? 'Community' : 'Direct message'}</td>
      <td class="admin-message-preview">${escapeText(message.body || message.fileName || 'Attachment')}</td>
      <td>${new Date(message.createdAt).toLocaleString()}</td>
      <td><button class="button button-danger delete-message-button" data-id="${message.id}">Delete</button></td>
    </tr>`).join('');
}

function toast(message) {
  const box = document.querySelector('#toast');
  box.textContent = message;
  box.classList.add('visible');
  window.setTimeout(() => box.classList.remove('visible'), 2600);
}

document.querySelector('#users-table').addEventListener('click', async (event) => {
  const button = event.target.closest('.block-button');
  if (!button) return;
  try {
    await request(`/api/admin/users/${button.dataset.id}/block`, { method: 'PATCH' });
    await loadAdmin();
    toast('Member access updated.');
  } catch (error) { toast(error.message); }
});
document.querySelector('#refresh-users').addEventListener('click', () => loadAdmin().catch((error) => toast(error.message)));
document.querySelector('#refresh-messages').addEventListener('click', () => loadAdmin().catch((error) => toast(error.message)));
document.querySelector('#messages-table').addEventListener('click', async (event) => {
  const button = event.target.closest('.delete-message-button');
  if (!button || !window.confirm('Delete this message for everyone?')) return;
  try {
    await request(`/api/admin/messages/${button.dataset.id}`, { method: 'DELETE' });
    await loadAdmin();
    toast('Message removed.');
  } catch (error) { toast(error.message); }
});

loadAdmin().catch((error) => toast(error.message));
