const $ = (selector) => document.querySelector(selector);
const memberList = $('#member-list');
const messageList = $('#message-list');
const messageArea = $('#message-area');
const input = $('#message-input');
let currentUser;
let csrfToken;
let socket;
let conversation = 'group';
let conversationUser = null;
let replyTarget = null;
let searchMode = false;
let typingTimer;
let toastTimer;
const onlineUsers = new Set();
const knownMessages = new Map();
const reactionEmojis = ['👍', '❤️', '😂', '😮', '😢', '🎉'];

async function api(url, options = {}) {
  const headers = { ...options.headers };
  if (options.body instanceof FormData) {
    headers['X-CSRF-Token'] = csrfToken;
  } else if (options.body || options.method) {
    headers['X-CSRF-Token'] = csrfToken;
    if (options.body) headers['Content-Type'] = 'application/json';
  }
  const response = await fetch(url, { ...options, headers });
  const result = response.status === 204 ? {} : await response.json();
  if (response.status === 401) {
    window.location.assign('/login');
    throw new Error('Please sign in.');
  }
  if (!response.ok) throw new Error(result.error || 'Request failed.');
  return result;
}

function showToast(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('visible'), 2800);
}

function initials(name) {
  return name ? Array.from(name)[0].toUpperCase() : '?';
}

function currentConversationLabel() {
  return conversation === 'group' ? 'Community' : conversationUser.username;
}

function setConversation(nextConversation, user = null) {
  conversation = nextConversation;
  conversationUser = user;
  searchMode = false;
  $('#search-input').value = '';
  $('#conversation-title').textContent = currentConversationLabel();
  $('#header-icon').textContent = conversation === 'group' ? '#' : initials(user.username);
  $('#header-icon').classList.toggle('header-avatar', conversation !== 'group');
  $('#conversation-subtitle').textContent = conversation === 'group'
    ? 'A place for everyone'
    : `${onlineUsers.has(user.id) ? 'Online now' : 'Direct message'} · just between you two`;
  $('#welcome-card h1').innerHTML = conversation === 'group'
    ? 'Good conversations<br>start here.'
    : 'A private chat<br>starts here.';
  $('#welcome-card > p:not(.eyebrow)').textContent = conversation === 'group'
    ? 'Say hello to your community, or choose someone from the sidebar for a private chat.'
    : `Say hello to ${user.username} and start a private conversation.`;
  $('#say-hello').innerHTML = 'Say hello <span>→</span>';
  input.placeholder = `Message ${currentConversationLabel()}…`;
  document.querySelectorAll('.conversation').forEach((item) => item.classList.remove('active'));
  (conversation === 'group' ? $('#group-conversation') : memberList.querySelector(`[data-user-id="${user.id}"]`))
    ?.classList.add('active');
  memberList.closest('.sidebar').classList.remove('sidebar-open');
  $('#typing-indicator').textContent = '';
  clearReply();
  loadMessages();
}

function renderMessage(message) {
  knownMessages.set(message.id, message);
  const row = document.createElement('article');
  row.className = `message-row ${message.senderId === currentUser.id ? 'own-message' : ''}`;
  row.dataset.messageId = message.id;
  const avatar = document.createElement('div');
  avatar.className = 'avatar message-avatar';
  avatar.textContent = initials(message.username);
  const content = document.createElement('div');
  content.className = 'message-content';
  const meta = document.createElement('div');
  meta.className = 'message-meta';
  const name = document.createElement('strong');
  name.textContent = message.senderId === currentUser.id ? 'You' : message.username;
  const time = document.createElement('time');
  time.dateTime = message.createdAt;
  time.textContent = new Date(message.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  time.title = new Date(message.createdAt).toLocaleString();
  meta.append(name, time);
  content.append(meta);

  if (message.reply) {
    const quote = document.createElement('div');
    quote.className = 'quoted-message';
    const quoteName = document.createElement('strong');
    quoteName.textContent = message.reply.username;
    const quoteBody = document.createElement('span');
    quoteBody.textContent = message.reply.body || 'Attachment';
    quote.append(quoteName, quoteBody);
    content.append(quote);
  }

  const bubble = document.createElement('div');
  bubble.className = `message-bubble ${message.deletedAt ? 'deleted-bubble' : ''}`;
  if (message.deletedAt) {
    bubble.textContent = 'This message was deleted.';
  } else {
    if (message.body) {
      const body = document.createElement('p');
      body.textContent = message.body;
      bubble.append(body);
    }
    if (message.fileName) {
      const fileUrl = `/api/messages/file/${encodeURIComponent(message.fileName)}`;
      if (message.fileMime && message.fileMime.startsWith('image/')) {
        const image = document.createElement('img');
        image.src = fileUrl;
        image.alt = message.fileOriginalName || 'Shared image';
        image.loading = 'lazy';
        image.className = 'shared-image';
        bubble.append(image);
      } else {
        const link = document.createElement('a');
        link.className = 'file-card';
        link.href = fileUrl;
        link.textContent = `↧  ${message.fileOriginalName || 'Download attachment'} · ${formatBytes(message.fileSize)}`;
        link.setAttribute('download', '');
        bubble.append(link);
      }
    }
  }
  content.append(bubble);

  if (message.reactions && message.reactions.length) {
    const reactionRow = document.createElement('div');
    reactionRow.className = 'reaction-row';
    message.reactions.forEach((reaction) => {
      const button = document.createElement('button');
      button.className = `reaction-chip ${reaction.mine ? 'mine' : ''}`;
      button.dataset.emoji = reaction.emoji;
      button.title = `${reaction.count} reaction${reaction.count === 1 ? '' : 's'}`;
      button.textContent = `${reaction.emoji} ${reaction.count}`;
      reactionRow.append(button);
    });
    content.append(reactionRow);
  }
  const actions = document.createElement('div');
  actions.className = 'message-actions';
  const replyButton = document.createElement('button');
  replyButton.className = 'message-action';
  replyButton.dataset.action = 'reply';
  replyButton.textContent = '↶ Reply';
  actions.append(replyButton);
  if (!message.deletedAt) {
    const reactButton = document.createElement('button');
    reactButton.className = 'message-action';
    reactButton.dataset.action = 'react';
    reactButton.textContent = '☺ React';
    actions.append(reactButton);
    if (message.senderId === currentUser.id) {
      const deleteButton = document.createElement('button');
      deleteButton.className = 'message-action delete-action';
      deleteButton.dataset.action = 'delete';
      deleteButton.textContent = 'Delete';
      actions.append(deleteButton);
    }
  }
  content.append(actions);
  row.append(avatar, content);
  return row;
}

function renderMessages(messages, append = false) {
  if (!append) {
    messageList.replaceChildren();
    knownMessages.clear();
  }
  if (!append && messages.length === 0) {
    messageList.classList.add('hidden');
    $('#welcome-card').classList.remove('hidden');
    $('#message-input').disabled = false;
    $('#send-button').disabled = false;
    return;
  }
  const fragment = document.createDocumentFragment();
  messages.forEach((message) => fragment.append(renderMessage(message)));
  messageList.append(fragment);
  messageList.classList.remove('hidden');
  $('#welcome-card').classList.add('hidden');
  $('#message-input').disabled = false;
  $('#send-button').disabled = false;
  if (!append) scrollToBottom();
}

function scrollToBottom() {
  requestAnimationFrame(() => { messageArea.scrollTop = messageArea.scrollHeight; });
}

async function loadMessages() {
  try {
    const result = await api(`/api/messages?conversation=${encodeURIComponent(conversation)}`);
    if (!searchMode) renderMessages(result.messages);
  } catch (error) { showToast(error.message); }
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '';
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function clearReply() {
  replyTarget = null;
  $('#reply-preview').classList.add('hidden');
}

function startReply(message) {
  replyTarget = message;
  const snippet = message.body || message.fileOriginalName || 'Attachment';
  $('#reply-copy').textContent = `Replying to ${message.username}: ${snippet.slice(0, 100)}`;
  $('#reply-preview').classList.remove('hidden');
  input.focus();
}

function conversationId(userId) {
  return `dm:${Math.min(currentUser.id, userId)}:${Math.max(currentUser.id, userId)}`;
}

async function loadMembers() {
  const { users } = await api('/api/auth/members');
  memberList.replaceChildren();
  users.forEach((user) => {
    const button = document.createElement('button');
    button.className = 'conversation member-conversation';
    button.dataset.userId = user.id;
    const avatar = document.createElement('span');
    avatar.className = 'avatar avatar-small member-avatar';
    avatar.textContent = initials(user.username);
    const copy = document.createElement('span');
    copy.className = 'conversation-copy';
    const name = document.createElement('strong');
    name.textContent = user.username;
    const status = document.createElement('small');
    status.textContent = onlineUsers.has(user.id) ? 'Online' : 'Start a chat';
    const dot = document.createElement('span');
    dot.className = `presence-dot ${onlineUsers.has(user.id) ? 'is-online' : ''}`;
    copy.append(name, status);
    button.append(avatar, copy, dot);
    button.addEventListener('click', () => setConversation(conversationId(user.id), user));
    memberList.append(button);
  });
}

function handlePresence(update) {
  if (update.online) onlineUsers.add(update.userId);
  else onlineUsers.delete(update.userId);
  const button = memberList.querySelector(`[data-user-id="${update.userId}"]`);
  if (button) {
    button.querySelector('small').textContent = update.online ? 'Online' : 'Start a chat';
    button.querySelector('.presence-dot').classList.toggle('is-online', update.online);
  }
  if (conversationUser && conversationUser.id === update.userId) {
    $('#conversation-subtitle').textContent = `${update.online ? 'Online now' : 'Direct message'} · just between you two`;
  }
}

function toggleTheme() {
  const theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('easychat-theme', theme);
}

function showColorPicker(anchor) {
  const existing = document.querySelector('.color-picker');
  if (existing) return existing.remove();
  const picker = document.createElement('div');
  picker.className = 'color-picker';
  [
    { name: 'Violet', color: '#9c8bff', strong: '#8171f6' },
    { name: 'Ocean', color: '#63a8ff', strong: '#4388ed' },
    { name: 'Mint', color: '#62d6b1', strong: '#2bad88' },
    { name: 'Rose', color: '#ff8cb0', strong: '#e76791' }
  ].forEach((choice) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = choice.name;
    button.setAttribute('aria-label', `${choice.name} accent`);
    button.style.setProperty('--swatch', choice.color);
    button.addEventListener('click', () => {
      document.documentElement.style.setProperty('--accent', choice.color);
      document.documentElement.style.setProperty('--accent-strong', choice.strong);
      const rgb = choice.color.match(/[a-f\d]{2}/gi).map((part) => parseInt(part, 16));
      document.documentElement.style.setProperty('--accent-soft', `rgba(${rgb.join(', ')}, .13)`);
      localStorage.setItem('easychat-accent', choice.name);
      picker.remove();
    });
    picker.append(button);
  });
  anchor.parentElement.append(picker);
}

function showEmojiPicker(anchor) {
  const existing = document.querySelector('.emoji-picker');
  if (existing) return existing.remove();
  const picker = document.createElement('div');
  picker.className = 'emoji-picker';
  ['😀', '😄', '😂', '🥰', '👍', '❤️', '🎉', '🙏', '✨', '👀'].forEach((emoji) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = emoji;
    button.addEventListener('click', () => {
      input.value += emoji;
      input.focus();
      input.dispatchEvent(new Event('input'));
      picker.remove();
    });
    picker.append(button);
  });
  anchor.parentElement.append(picker);
}

async function searchMessages(query) {
  if (query.trim().length < 2) {
    searchMode = false;
    return loadMessages();
  }
  searchMode = true;
  try {
    const { messages } = await api(`/api/messages/search?q=${encodeURIComponent(query.trim())}`);
    messageList.replaceChildren();
    const heading = document.createElement('p');
    heading.className = 'search-results-label';
    heading.textContent = `${messages.length} matching message${messages.length === 1 ? '' : 's'}`;
    messageList.append(heading);
    messages.forEach((message) => {
      const result = renderMessage(message);
      result.classList.add('search-result');
      result.addEventListener('click', (event) => {
        if (event.target.closest('button')) return;
        const matchedConversation = message.conversation;
        if (matchedConversation !== conversation) {
          if (matchedConversation === 'group') setConversation('group');
          else {
            const userId = Number(matchedConversation.split(':').slice(1).find((id) => Number(id) !== currentUser.id));
            const user = [...memberList.querySelectorAll('[data-user-id]')].find((item) => Number(item.dataset.userId) === userId);
            if (user) user.click();
          }
        }
        window.setTimeout(() => {
          const target = messageList.querySelector(`[data-message-id="${message.id}"]`);
          target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          target?.classList.add('highlight-message');
        }, 300);
      });
      messageList.append(result);
    });
    messageList.classList.remove('hidden');
    $('#welcome-card').classList.add('hidden');
  } catch (error) { showToast(error.message); }
}

async function boot() {
  const response = await fetch('/api/auth/me');
  if (!response.ok) return window.location.assign('/login');
  const identity = await response.json();
  currentUser = identity.user;
  csrfToken = identity.csrfToken;
  $('#my-name').textContent = currentUser.username;
  $('#my-avatar').textContent = initials(currentUser.username);
  if (currentUser.role === 'admin') $('#admin-link').classList.remove('hidden');
  const savedTheme = localStorage.getItem('easychat-theme');
  if (savedTheme === 'light') document.documentElement.dataset.theme = 'light';
  const savedAccent = localStorage.getItem('easychat-accent');
  if (savedAccent) {
    const colorButton = [...document.querySelectorAll('#color-toggle')][0];
    colorButton.dataset.accent = savedAccent;
    const choices = { Violet: ['#9c8bff', '#8171f6'], Ocean: ['#63a8ff', '#4388ed'], Mint: ['#62d6b1', '#2bad88'], Rose: ['#ff8cb0', '#e76791'] };
    const selected = choices[savedAccent];
    if (selected) {
      document.documentElement.style.setProperty('--accent', selected[0]);
      document.documentElement.style.setProperty('--accent-strong', selected[1]);
      const rgb = selected[0].match(/[a-f\d]{2}/gi).map((part) => parseInt(part, 16));
      document.documentElement.style.setProperty('--accent-soft', `rgba(${rgb.join(', ')}, .13)`);
    }
  }
  socket = io({ transports: ['websocket', 'polling'] });
  socket.on('connect_error', () => showToast('Connection interrupted. Reconnecting…'));
  socket.on('presence:snapshot', (ids) => {
    ids.forEach((id) => onlineUsers.add(id));
    loadMembers().catch((error) => showToast(error.message));
  });
  socket.on('presence', handlePresence);
  socket.on('message:new', (message) => {
    if (message.conversation !== conversation || searchMode) return;
    if (knownMessages.has(message.id)) return;
    messageList.append(renderMessage(message));
    scrollToBottom();
  });
  socket.on('message:updated', (message) => {
    const old = messageList.querySelector(`[data-message-id="${message.id}"]`);
    if (old) old.replaceWith(renderMessage(message));
  });
  socket.on('message:deleted', ({ id }) => {
    const message = knownMessages.get(id);
    if (message) {
      message.deletedAt = true;
      message.body = '';
      message.reactions = [];
      messageList.querySelector(`[data-message-id="${id}"]`)?.replaceWith(renderMessage(message));
    }
  });
  socket.on('typing', ({ userId, username, conversation: typingConversation }) => {
    if (typingConversation !== conversation || userId === currentUser.id) return;
    $('#typing-indicator').textContent = `${username} is typing…`;
    clearTimeout(typingTimer);
    typingTimer = window.setTimeout(() => { $('#typing-indicator').textContent = ''; }, 1800);
  });
  socket.on('account:blocked', () => window.location.assign('/login'));
  await loadMembers();
  socket.emit('presence:request');
  await loadMessages();
}

$('#group-conversation').addEventListener('click', () => setConversation('group'));
$('#message-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const body = input.value.trim();
  if (!body || !socket || !socket.connected) return;
  socket.emit('message:send', {
    conversation,
    body,
    replyTo: replyTarget ? replyTarget.id : null
  }, (result) => {
    if (result && result.error) return showToast(result.error);
    input.value = '';
    clearReply();
    $('#send-button').disabled = true;
  });
});
input.addEventListener('input', () => {
  $('#send-button').disabled = input.value.trim().length === 0;
  if (input.value.trim() && socket) socket.emit('typing', { conversation });
});
$('#message-list').addEventListener('click', (event) => {
  const row = event.target.closest('.message-row');
  if (!row) return;
  const message = knownMessages.get(Number(row.dataset.messageId));
  if (!message) return;
  const action = event.target.closest('[data-action]')?.dataset.action;
  const reaction = event.target.closest('.reaction-chip');
  if (action === 'reply') startReply(message);
  else if (action === 'delete' && window.confirm('Delete this message?')) {
    socket.emit('message:delete', { messageId: message.id }, (result) => {
      if (result && result.error) showToast(result.error);
    });
  } else if (action === 'react') showEmojiPicker(event.target);
  else if (reaction) {
    socket.emit('reaction:toggle', { messageId: message.id, emoji: reaction.dataset.emoji }, (result) => {
      if (result && result.error) showToast(result.error);
    });
  }
});
document.addEventListener('click', (event) => {
  const button = event.target.closest('.emoji-picker button');
  if (button) return;
  if (!event.target.closest('.emoji-picker')) document.querySelector('.emoji-picker')?.remove();
});
$('#emoji-button').addEventListener('click', (event) => showEmojiPicker(event.currentTarget));
$('#cancel-reply').addEventListener('click', clearReply);
$('#say-hello').addEventListener('click', () => { input.focus(); input.value = 'Hello everyone! 👋'; input.dispatchEvent(new Event('input')); });
$('#file-input').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  if (file.size > 8 * 1024 * 1024) {
    event.target.value = '';
    return showToast('Files must be 8 MB or smaller.');
  }
  const data = new FormData();
  data.append('conversation', conversation);
  data.append('file', file);
  try {
    await api('/api/messages/upload', { method: 'POST', body: data });
    showToast('File shared.');
  } catch (error) { showToast(error.message); }
  event.target.value = '';
});
$('#search-input').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') searchMessages(event.currentTarget.value);
  if (event.key === 'Escape') {
    event.currentTarget.value = '';
    searchMode = false;
    loadMessages();
  }
});
$('#new-message').addEventListener('click', () => {
  memberList.querySelector('button')?.click();
  if (!memberList.children.length) showToast('Invite someone by sharing this site on your Wi-Fi.');
});
$('#theme-toggle').addEventListener('click', toggleTheme);
$('#theme-toggle-mobile').addEventListener('click', toggleTheme);
$('#color-toggle').addEventListener('click', (event) => showColorPicker(event.currentTarget));
$('#logout').addEventListener('click', async () => {
  try {
    await api('/api/auth/logout', { method: 'POST' });
    window.location.assign('/login');
  } catch (error) { showToast(error.message); }
});
$('#open-sidebar').addEventListener('click', () => $('#sidebar').classList.add('sidebar-open'));
$('#close-sidebar').addEventListener('click', () => $('#sidebar').classList.remove('sidebar-open'));
boot().catch(() => window.location.assign('/login'));
